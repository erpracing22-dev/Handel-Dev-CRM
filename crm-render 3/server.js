// Deal Desk CRM server: password login, JSON storage in Postgres, photo storage in Postgres.
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
const PASSWORD = process.env.APP_PASSWORD || '';
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const COLS = new Set(['leads', 'buyers', 'tasks']);
const DAY = 86400000;

if (!PASSWORD || PASSWORD.length < 8) {
  console.error('APP_PASSWORD must be set and at least 8 characters long.');
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set.');
  process.exit(1);
}

const local = /localhost|127\.0\.0\.1|\/tmp/.test(process.env.DATABASE_URL);
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: local || process.env.PGSSL === 'off' ? false : { rejectUnauthorized: false } });

async function migrate() {
  await pool.query(`CREATE TABLE IF NOT EXISTS docs (
    col text NOT NULL, id text NOT NULL, data jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (col, id))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS photos (
    id text PRIMARY KEY, mime text NOT NULL, bytes bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now())`);
}

// ---- sessions: signed cookie, no extra packages ----
const sign = v => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
function makeToken() { const exp = String(Date.now() + 30 * DAY); return exp + '.' + sign(exp); }
function validToken(t) {
  if (!t) return false; const [exp, sig] = t.split('.');
  if (!exp || !sig) return false;
  const good = sign(exp);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return false;
  return Number(exp) > Date.now();
}
function cookies(req) {
  const out = {}; (req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}
function samePassword(a) {
  const x = crypto.createHash('sha256').update(String(a || '')).digest();
  const y = crypto.createHash('sha256').update(PASSWORD).digest();
  return crypto.timingSafeEqual(x, y);
}

// ---- simple login rate limit ----
const tries = new Map();
function limited(ip) {
  const now = Date.now(); const t = (tries.get(ip) || []).filter(x => now - x < 15 * 60000);
  tries.set(ip, t); return t.length >= 10;
}

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({ 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' });
  next();
});

app.get('/healthz', (req, res) => res.send('ok'));
app.get('/robots.txt', (req, res) => res.type('text').send('User-agent: *\nDisallow: /\n'));

const loginPage = err => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Deal Desk · Sign in</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a2540;font:16px/1.5 system-ui,sans-serif;color:#0a2540}
form{background:#fff;padding:32px;border-radius:16px;width:min(360px,92vw);display:grid;gap:14px}h1{margin:0;font-weight:300;font-size:30px}h1 b{color:#ff5c8a;font-weight:700}
input{font:inherit;padding:12px;border:1px solid #d9e2ec;border-radius:10px}button{font:inherit;font-weight:600;padding:12px;border:0;border-radius:10px;background:#ff5c8a;color:#fff;cursor:pointer}.e{color:#c0264f;font-size:14px}</style></head>
<body><form method="post" action="/login"><h1>Deal <b>Desk</b></h1>${err ? `<div class="e">${err}</div>` : ''}<input type="password" name="password" placeholder="Password" autofocus required autocomplete="current-password"><button>Sign in</button></form></body></html>`;

app.get('/login', (req, res) => res.send(loginPage('')));
app.post('/login', express.urlencoded({ extended: false, limit: '10kb' }), (req, res) => {
  const ip = req.ip;
  if (limited(ip)) return res.status(429).send(loginPage('Too many tries. Wait 15 minutes.'));
  if (!samePassword(req.body.password)) { tries.get(ip).push(Date.now()); return res.status(401).send(loginPage('Wrong password.')); }
  tries.delete(ip);
  res.set('Set-Cookie', `dd_session=${makeToken()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${req.secure ? '; Secure' : ''}`);
  res.redirect('/');
});
app.post('/logout', (req, res) => { res.set('Set-Cookie', 'dd_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'); res.redirect('/login'); });

// everything below needs a valid session
app.use((req, res, next) => {
  if (validToken(cookies(req).dd_session)) return next();
  if (req.path.startsWith('/api/') || req.path.startsWith('/photos/')) return res.status(401).json({ error: 'signed out' });
  res.redirect('/login');
});

app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', maxAge: 0 }));

const ok = (col, id) => COLS.has(col) && /^[A-Za-z0-9_-]{1,80}$/.test(id);

app.get('/api/data', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT col, id, data FROM docs');
    const out = { leads: {}, buyers: {}, tasks: {} };
    rows.forEach(r => { if (out[r.col]) out[r.col][r.id] = r.data; });
    res.json(out);
  } catch (e) { next(e); }
});
app.put('/api/:col/:id', express.json({ limit: '2mb' }), async (req, res, next) => {
  const { col, id } = req.params; if (!ok(col, id)) return res.status(400).json({ error: 'bad path' });
  try {
    await pool.query(`INSERT INTO docs (col, id, data, updated_at) VALUES ($1, $2, $3, now())
      ON CONFLICT (col, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`, [col, id, req.body]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});
app.delete('/api/:col/:id', async (req, res, next) => {
  const { col, id } = req.params; if (!ok(col, id)) return res.status(400).json({ error: 'bad path' });
  try { await pool.query('DELETE FROM docs WHERE col = $1 AND id = $2', [col, id]); res.json({ ok: true }); } catch (e) { next(e); }
});

const IMG = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
app.post('/api/photos', express.raw({ type: () => true, limit: '12mb' }), async (req, res, next) => {
  const mime = (req.headers['content-type'] || '').split(';')[0];
  if (!IMG.has(mime)) return res.status(415).json({ error: 'Only JPEG, PNG, WebP or GIF images.' });
  if (!req.body || !req.body.length) return res.status(400).json({ error: 'empty file' });
  const id = 'P' + crypto.randomBytes(12).toString('hex');
  try { await pool.query('INSERT INTO photos (id, mime, bytes) VALUES ($1, $2, $3)', [id, mime, req.body]); res.json({ id, url: '/photos/' + id }); } catch (e) { next(e); }
});
app.get('/photos/:id', async (req, res, next) => {
  if (!/^P[a-f0-9]{24}$/.test(req.params.id)) return res.sendStatus(404);
  try {
    const { rows } = await pool.query('SELECT mime, bytes FROM photos WHERE id = $1', [req.params.id]);
    if (!rows.length) return res.sendStatus(404);
    res.set({ 'Content-Type': rows[0].mime, 'Cache-Control': 'private, max-age=31536000, immutable' }).send(rows[0].bytes);
  } catch (e) { next(e); }
});
app.delete('/api/photos/:id', async (req, res, next) => {
  try { await pool.query('DELETE FROM photos WHERE id = $1', [req.params.id]); res.json({ ok: true }); } catch (e) { next(e); }
});

// full backup (records only; photos stay in the database)
app.get('/api/backup', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT col, id, data FROM docs ORDER BY col, id');
    res.set('Content-Disposition', `attachment; filename="deal-desk-backup-${new Date().toISOString().slice(0, 10)}.json"`);
    res.json({ exportedAt: new Date().toISOString(), docs: rows });
  } catch (e) { next(e); }
});
app.post('/api/restore', express.json({ limit: '50mb' }), async (req, res, next) => {
  const docs = Array.isArray(req.body?.docs) ? req.body.docs : null;
  if (!docs) return res.status(400).json({ error: 'Not a Deal Desk backup file.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN'); let n = 0;
    for (const d of docs) {
      if (!ok(d.col, d.id) || typeof d.data !== 'object') continue;
      await client.query(`INSERT INTO docs (col, id, data) VALUES ($1, $2, $3)
        ON CONFLICT (col, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`, [d.col, d.id, d.data]); n++;
    }
    await client.query('COMMIT'); res.json({ restored: n });
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); next(e); } finally { client.release(); }
});

app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Server error' }); });

migrate().then(() => app.listen(PORT, () => console.log('Deal Desk running on port ' + PORT)))
  .catch(e => { console.error('Database setup failed:', e.message); process.exit(1); });
