// Gives the CRM page the same save functions it uses on claude.ai (claude.use("db") and
// claude.use("assets")), backed by this app's own server and database, with live updates.
(function () {
  if (window.claude) return; // on claude.ai the real ones are used
  var caches = {}, subs = {}, ready = null, es = null;
  var enc = encodeURIComponent;

  function req(method, url, body, type) {
    var opts = { method: method, credentials: "same-origin", headers: {} };
    if (body !== undefined) {
      opts.headers["Content-Type"] = type || "application/json";
      opts.body = type ? body : JSON.stringify(body);
    }
    return fetch(url, opts).then(function (r) {
      if (r.status === 401) { location.href = "/login"; throw new Error("Please log in again"); }
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.error || "HTTP " + r.status); });
      return r.status === 204 ? null : r.json();
    });
  }
  function snap(c) {
    var docs = Object.keys(caches[c] || {}).map(function (id) { var v = caches[c][id]; return { id: id, exists: true, data: function () { return v; } }; });
    return { docs: docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false } };
  }
  var pending = {};
  function emit(c) { // redraw at most every 50 ms, so a big import doesn't redraw thousands of times
    if (pending[c]) return;
    pending[c] = setTimeout(function () {
      delete pending[c];
      (subs[c] || []).slice().forEach(function (s) { try { s.cb(snap(c)); } catch (e) { console.error(e); } });
    }, 50);
  }
  function fill(all) {
    caches = {};
    Object.keys(all || {}).forEach(function (k) {
      caches[k] = {};
      all[k].forEach(function (v) { if (v && v.id) caches[k][v.id] = v; });
    });
  }
  function listen() {
    var first = true;
    es = new EventSource("/api/events");
    es.onopen = function () {
      if (first) { first = false; return; }
      // Reconnected after a drop: catch up on anything missed.
      req("GET", "/api/all").then(function (all) { fill(all); Object.keys(subs).forEach(emit); }).catch(function () {});
    };
    es.onmessage = function (e) {
      var m; try { m = JSON.parse(e.data); } catch (x) { return; }
      var c = m.kind; if (!c) return;
      var box = caches[c] = caches[c] || {};
      if (m.op === "set") (m.items || []).forEach(function (it) { box[it.id] = it.data; });
      if (m.op === "del") (m.ids || []).forEach(function (id) { delete box[id]; });
      emit(c);
    };
  }
  function load() {
    return ready = ready || req("GET", "/api/all").then(function (all) { fill(all); listen(); offerMove(); });
  }

  var db = {
    collection: function (c) {
      return {
        doc: function (id) {
          return {
            set: function (o) {
              var d = JSON.parse(JSON.stringify(o)); d.id = id;
              return req("PUT", "/api/items/" + enc(c) + "/" + enc(id), d).then(function () { (caches[c] = caches[c] || {})[id] = d; emit(c); });
            },
            delete: function () {
              return req("DELETE", "/api/items/" + enc(c) + "/" + enc(id)).then(function () { if (caches[c]) delete caches[c][id]; emit(c); });
            },
            get: function () { var v = (caches[c] || {})[id]; return Promise.resolve({ id: id, exists: !!v, data: function () { return v; } }); },
          };
        },
        onSnapshot: function (cb, err) {
          var s = { cb: cb, err: err };
          (subs[c] = subs[c] || []).push(s);
          load().then(function () { cb(snap(c)); }, function (e) { if (err) err(e); });
          return function () { subs[c] = (subs[c] || []).filter(function (x) { return x !== s; }); };
        },
        get: function () { return load().then(function () { return snap(c); }); },
      };
    },
  };
  var assets = {
    upload: function (file) { return req("POST", "/api/photos", file, file.type || "application/octet-stream"); },
    delete: function (id) { return req("DELETE", "/api/photos/" + enc(id)); },
  };
  window.claude = {
    use: function (name) {
      if (name === "db") return load().then(function () { return db; });
      if (name === "assets") return Promise.resolve(assets);
      return Promise.resolve(null);
    },
  };

  // Data typed into this page in a browser before the login existed lives in that
  // browser only (keys dd-leads, dd-buyers, dd-tasks). Offer to move it online once.
  function offerMove() {
    var cols = ["leads", "buyers", "tasks"], found = {}, n = 0, leads = 0;
    cols.forEach(function (c) {
      var o = null; try { o = JSON.parse(localStorage.getItem("dd-" + c) || "null"); } catch (e) {}
      var items = o && typeof o === "object" ? Object.keys(o).map(function (k) { return o[k]; }).filter(function (v) { return v && v.id && !(caches[c] || {})[v.id]; }) : [];
      if (items.length) { found[c] = items; n += items.length; if (c === "leads") leads = items.length; }
    });
    if (!n) return;
    var show = function () {
      var bar = document.createElement("div");
      bar.setAttribute("role", "status");
      bar.style.cssText = "position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:80;background:#0d0d0d;color:#fff;border-radius:12px;padding:12px 14px;display:flex;flex-wrap:wrap;gap:10px;align-items:center;max-width:calc(100% - 32px);font:15px/1.4 system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.35)";
      var t = document.createElement("span");
      t.textContent = "This browser has " + (leads ? leads + " lead" + (leads === 1 ? "" : "s") : n + " item" + (n === 1 ? "" : "s")) + " saved from before you had a login.";
      var go = document.createElement("button"), no = document.createElement("button");
      go.textContent = "Move them online"; no.textContent = "Not now";
      [go, no].forEach(function (b) { b.type = "button"; b.style.cssText = "min-height:40px;padding:0 14px;border-radius:9px;border:1px solid #3a3a3a;background:#1f1f1f;color:#fff;font:600 14px system-ui;cursor:pointer"; });
      go.style.background = "#e64a19"; go.style.borderColor = "#e64a19";
      no.onclick = function () { bar.remove(); };
      go.onclick = function () {
        go.disabled = true; go.textContent = "Moving…";
        Promise.all(Object.keys(found).map(function (c) {
          return req("POST", "/api/items/" + c + "/bulk", found[c]).then(function () {
            found[c].forEach(function (v) { (caches[c] = caches[c] || {})[v.id] = v; }); emit(c);
            try { localStorage.removeItem("dd-" + c); } catch (e) {}
          });
        })).then(function () { t.textContent = "Moved. They're in your online CRM now."; go.remove(); no.textContent = "Close"; },
          function (e) { go.disabled = false; go.textContent = "Try again"; t.textContent = "Couldn't move them: " + e.message; });
      };
      bar.append(t, go, no);
      document.body.appendChild(bar);
    };
    if (document.body) show(); else document.addEventListener("DOMContentLoaded", show);
  }

  // A log out link at the bottom of the sidebar.
  document.addEventListener("DOMContentLoaded", function () {
    var side = document.getElementById("side");
    if (!side) return;
    var a = document.createElement("a");
    a.className = "nav"; a.href = "/logout"; a.textContent = "Log out";
    side.appendChild(a);
  });
})();
