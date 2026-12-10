// Handel Development CRM server for Render: password login, Postgres storage,
// photo storage and live updates to every open device (Server-Sent Events).
// The page itself is unchanged: claude-shim.js gives it the same save functions
// it uses on claude.ai, backed by this server.
const express = require("express");
const { Pool } = require("pg");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const { APP_PASSWORD, SESSION_SECRET, DATABASE_URL } = process.env;
const PORT = process.env.PORT || 3000;
if (!APP_PASSWORD || !SESSION_SECRET || !DATABASE_URL) {
  console.error("Missing settings: APP_PASSWORD, SESSION_SECRET and DATABASE_URL must all be set.");
  process.exit(1);
}

// Find the CRM page: public/index.html or index.html next to this file.
const PAGE = ["public/index.html", "index.html"].map((p) => path.join(__dirname, p)).find((p) => fs.existsSync(p));
if (!PAGE) { console.error("Could not find index.html"); process.exit(1); }
const SHIM = path.join(__dirname, "claude-shim.js");

const host = new URL(DATABASE_URL).hostname;
// Render's internal database address has no dots and needs no SSL; external addresses do.
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: host.includes(".") && host !== "127.0.0.1" ? { rejectUnauthorized: false } : false,
});
pool.on("error", (e) => console.error("Database connection error:", e.message));

/* ---------- login sessions: a signed cookie, valid 30 days ---------- */
const COOKIE = "crm_s", DAYS = 30;
const sign = (v) => crypto.createHmac("sha256", SESSION_SECRET).update(v).digest("hex");
const same = (a, b) => {
  const x = crypto.createHash("sha256").update(String(a)).digest();
  const y = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};
function readCookie(req, name) {
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return "";
}
function authed(req) {
  const [exp, sig] = readCookie(req, COOKIE).split(".");
  return !!exp && !!sig && Number(exp) > Date.now() && same(sig, sign(exp));
}

/* ---------- login attempt limit: 10 wrong passwords per address per 15 minutes ---------- */
const fails = new Map();
function blocked(ip) {
  const f = fails.get(ip);
  if (!f || f.until < Date.now()) { fails.delete(ip); return false; }
  return f.n >= 10;
}
function failed(ip) {
  const f = fails.get(ip);
  if (!f || f.until < Date.now()) fails.set(ip, { n: 1, until: Date.now() + 15 * 60e3 });
  else f.n++;
}

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set({ "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin" });
  next();
});

const loginPage = (msg = "") => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Handel Development CRM – log in</title>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0d0d;color:#f2f2f2;font:16px/1.5 system-ui,sans-serif;padding:16px}
form{background:light-dark(#fff,#161616);color:light-dark(#0d0d0d,#f2f2f2);border-radius:14px;border-top:6px solid #e64a19;padding:28px;width:min(380px,100%);display:flex;flex-direction:column;gap:12px}
h1{margin:0;font-size:28px;font-weight:300;line-height:1.1}h1 b{color:#e64a19;font-weight:700}input{font:16px system-ui;padding:10px 12px;min-height:44px;border-radius:9px;border:1px solid light-dark(#e0e0e0,#2c2c2c);background:transparent;color:inherit}
button{font:600 16px system-ui;min-height:44px;border-radius:10px;border:0;background:#e64a19;color:#fff;cursor:pointer}p{margin:0;color:#c0264f;font-size:14px}</style></head>
<body><form method="post" action="/login"><h1>Handel<br><b>Development</b></h1><label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="current-password" autofocus required>${msg ? `<p role="alert">${msg}</p>` : ""}<button type="submit">Log in</button></form></body></html>`;

app.get("/login", (req, res) => res.type("html").send(loginPage()));
app.post("/login", express.urlencoded({ extended: false, limit: "4kb" }), (req, res) => {
  const ip = req.ip;
  if (blocked(ip)) return res.status(429).type("html").send(loginPage("Too many tries. Wait 15 minutes and try again."));
  if (!same(req.body?.password || "", APP_PASSWORD)) {
    failed(ip);
    return res.status(401).type("html").send(loginPage("That password isn't right."));
  }
  fails.delete(ip);
  const exp = String(Date.now() + DAYS * 864e5);
  res.cookie(COOKIE, exp + "." + sign(exp), { httpOnly: true, sameSite: "lax", secure: req.secure, maxAge: DAYS * 864e5, path: "/" });
  res.redirect("/");
});
app.get("/logout", (req, res) => { res.clearCookie(COOKIE, { path: "/" }); res.redirect("/login"); });
app.get("/healthz", (req, res) => res.send("ok"));

// Everything below needs a login.
app.use((req, res, next) => {
  if (authed(req)) return next();
  if (req.path.startsWith("/api/") || req.path.startsWith("/_blob/")) return res.status(401).json({ error: "login required" });
  res.redirect("/login");
});

/* ---------- the page, with the save helper added before the page's own script ---------- */
app.get(["/", "/index.html"], (req, res) => {
  const html = fs.readFileSync(PAGE, "utf8").replace(/<head>/i, '<head>\n<script src="/claude-shim.js"></script>');
  res.set("Cache-Control", "no-store").type("html").send(html);
});
app.get("/claude-shim.js", (req, res) => res.set("Cache-Control", "no-store").type("js").sendFile(SHIM));

/* ---------- live updates ---------- */
const clients = new Set();
function broadcast(msg) {
  const s = "data: " + JSON.stringify(msg) + "\n\n";
  for (const c of clients) c.write(s);
}
app.get("/api/events", (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  res.write("retry: 3000\n\n");
  clients.add(res);
  const ping = setInterval(() => res.write(": ping\n\n"), 25e3);
  req.on("close", () => { clearInterval(ping); clients.delete(res); });
});

/* ---------- records: leads, buyers, tasks (any collection name the page uses) ---------- */
const json = express.json({ limit: "15mb" });
const okKind = (k) => /^[a-z][a-z0-9_-]{0,39}$/.test(k);
const okId = (id) => typeof id === "string" && id.length > 0 && id.length <= 120;

app.get("/api/all", async (req, res, next) => {
  try {
    const out = {};
    const { rows } = await pool.query("select kind, data from items");
    for (const r of rows) (out[r.kind] ||= []).push(r.data);
    res.set("Cache-Control", "no-store").json(out);
  } catch (e) { next(e); }
});

app.put("/api/items/:kind/:id", json, async (req, res, next) => {
  const { kind, id } = req.params, data = req.body;
  if (!okKind(kind) || !okId(id) || !data || typeof data !== "object" || Array.isArray(data)) return res.status(400).json({ error: "bad request" });
  try {
    await pool.query(
      "insert into items(kind, id, data, updated_at) values ($1, $2, $3::jsonb, now()) on conflict (kind, id) do update set data = excluded.data, updated_at = now()",
      [kind, id, JSON.stringify(data)]
    );
    broadcast({ op: "set", kind, items: [{ id, data }] });
    res.status(204).end();
  } catch (e) { next(e); }
});

app.delete("/api/items/:kind/:id", async (req, res, next) => {
  const { kind, id } = req.params;
  if (!okKind(kind) || !okId(id)) return res.status(400).json({ error: "bad request" });
  try {
    await pool.query("delete from items where kind = $1 and id = $2", [kind, id]);
    broadcast({ op: "del", kind, ids: [id] });
    res.status(204).end();
  } catch (e) { next(e); }
});

// Many at once (moving data saved in a browser before the login existed).
app.post("/api/items/:kind/bulk", json, async (req, res, next) => {
  const { kind } = req.params, arr = req.body;
  if (!okKind(kind) || !Array.isArray(arr) || arr.length > 20000 || !arr.every((o) => o && typeof o === "object" && okId(o.id)))
    return res.status(400).json({ error: "bad request" });
  const client = await pool.connect();
  try {
    await client.query("begin");
    for (let i = 0; i < arr.length; i += 500) {
      const chunk = arr.slice(i, i + 500), vals = [], params = [kind];
      chunk.forEach((o, j) => { vals.push(`($1, $${j * 2 + 2}, $${j * 2 + 3}::jsonb, now())`); params.push(o.id, JSON.stringify(o)); });
      await client.query(`insert into items(kind, id, data, updated_at) values ${vals.join(",")} on conflict (kind, id) do update set data = excluded.data, updated_at = now()`, params);
    }
    await client.query("commit");
    broadcast({ op: "set", kind, items: arr.map((o) => ({ id: o.id, data: o })) });
    res.status(204).end();
  } catch (e) {
    await client.query("rollback").catch(() => {});
    next(e);
  } finally { client.release(); }
});

/* ---------- photos, stored in the database ---------- */
const IMG = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
app.post("/api/photos", express.raw({ type: () => true, limit: "12mb" }), async (req, res, next) => {
  const mime = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (!IMG.has(mime)) return res.status(415).json({ error: "Use a JPEG, PNG, GIF or WebP photo." });
  if (!req.body?.length) return res.status(400).json({ error: "empty file" });
  const id = crypto.randomUUID();
  try {
    await pool.query("insert into photos(id, mime, data) values ($1, $2, $3)", [id, mime, req.body]);
    res.json({ id, url: "/_blob/" + id });
  } catch (e) { next(e); }
});
app.delete("/api/photos/:id", async (req, res, next) => {
  try { await pool.query("delete from photos where id = $1", [req.params.id]); res.status(204).end(); } catch (e) { next(e); }
});
app.get("/_blob/:id", async (req, res, next) => {
  try {
    const { rows } = await pool.query("select mime, data from photos where id = $1", [req.params.id]);
    if (!rows.length) return res.status(404).end();
    res.set({ "Content-Type": rows[0].mime, "Cache-Control": "private, max-age=31536000, immutable" }).send(rows[0].data);
  } catch (e) { next(e); }
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status || 500).json({ error: err.status === 413 ? "too large" : "server error" });
});

async function start() {
  await pool.query("create table if not exists items (kind text not null, id text not null, data jsonb not null, updated_at timestamptz not null default now(), primary key (kind, id))");
  await pool.query("create table if not exists photos (id text primary key, mime text not null, data bytea not null, created_at timestamptz not null default now())");
  app.listen(PORT, () => console.log("Handel Development CRM running on port " + PORT));
}
start().catch((e) => { console.error("Could not start:", e); process.exit(1); });
