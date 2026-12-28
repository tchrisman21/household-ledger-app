/* Opens Household Ledger from this device. This page holds no ledger data, no address and no names: the address and a key for
   this device arrive once, in a one-time link made inside the ledger itself, and are kept only in this browser. */
"use strict";
(function () {
  if (window.top !== window) { document.body.textContent = "Open Household Ledger directly, not inside another page."; return; }
  var $id = function (i) { return document.getElementById(i); }, show = function (which, msg) { ["wait", "link", "none"].forEach(function (k) { $id(k).hidden = k !== which; }); if (msg) $id("msg").textContent = msg; };
  var fail = function (t) { var e = $id("err"); if (e) e.textContent = t || ""; };

  // ── What's kept on this device ──
  var dbp = new Promise(function (yes, no) { var r = indexedDB.open("household-ledger", 1); r.onupgradeneeded = function () { r.result.createObjectStore("kv"); }; r.onsuccess = function () { yes(r.result); }; r.onerror = function () { no(r.error); }; });
  function kv(mode, f) { return dbp.then(function (db) { return new Promise(function (yes, no) { var t = db.transaction("kv", mode), q = f(t.objectStore("kv")); t.oncomplete = function () { yes(q && q.result); }; t.onerror = t.onabort = function () { no(t.error); }; }); }); }
  var get = function (k) { return kv("readonly", function (s) { return s.get(k); }); }, put = function (k, v) { return kv("readwrite", function (s) { return s.put(v, k); }); }, wipe = function () { return kv("readwrite", function (s) { return s.clear(); }); };
  var flag = function (on) { try { if (on) localStorage.setItem("hl.fast", "1"); else localStorage.removeItem("hl.fast"); } catch (e) { /* */ } };

  // ── Asking the ledger ──
  var conn = null, copy = null, gone = false;
  var OWN = /^[a-z0-9][a-z0-9-]{0,62}\.vercel\.app$/, SCRIPT = /^[A-Za-z0-9_-]{20,200}$/;   // the only two kinds of place a ledger can be
  function post(to, text) {   // plain text, no cookies: the key in the request is the only thing that identifies this device
    var own = OWN.test(to); if (!own && !SCRIPT.test(to)) return Promise.reject(new Error("That ledger address isn't right."));
    return fetch(own ? "https://" + to + "/api/ledger" : "https://script.google.com/macros/s/" + to + "/exec", { method: "POST", body: text, credentials: "omit", redirect: own ? "error" : "follow", referrerPolicy: "no-referrer" })
      .then(function (r) { if (!r.ok) throw new Error((own ? "Your server" : "Google") + " didn't answer (" + r.status + ")"); return r.text(); })
      .then(function (t) { try { return JSON.parse(t); } catch (e) { throw new Error((own ? "Your server" : "Google") + " didn't answer properly. Try again in a minute."); } });
  }
  var PIECE = 1e6;   // characters: small enough for your server even if every one takes three bytes
  function send(to, body) {
    var text = JSON.stringify(body); if (!OWN.test(to) || text.length <= PIECE) return post(to, text);
    delete body.device; text = JSON.stringify(body); var id = Math.random().toString(36).slice(2, 12), of = Math.ceil(text.length / PIECE);   // a big upload goes in pieces
    var next = function (n) { return post(to, JSON.stringify({ device: conn.token, chunk: { id: id, n: n, of: of, data: text.slice(n * PIECE, (n + 1) * PIECE) } })).then(function (j) { return n === of - 1 || j.error || j.denied || j.moved ? j : next(n + 1); }); };
    return next(0);
  }
  function ask(to, body, again) {
    var kept = again ? null : Object.assign({}, body);
    return send(to, body).then(function (j) {
      if (j.moved && kept && conn && (OWN.test(j.moved) || SCRIPT.test(j.moved))) { conn.to = j.moved; return put("conn", conn).then(function () { return ask(j.moved, kept, true); }); }   // the ledger itself says where it went
      if (j.denied) { disconnected(); throw new Error("This device isn't connected any more."); } if (j.error) throw new Error(j.error); if (j.moved) throw new Error("Your ledger is being moved. Try again in a minute."); return j.ok;
    });
  }
  var call = function (fn, arg) { return ask(conn.to, { device: conn.token, fn: fn, arg: arg }); };
  function disconnected() { if (gone) return; gone = true; flag(false); if (window.__fast.push.can()) window.__fast.push.off().catch(function () {}); wipe().catch(function () {}).then(function () { location.replace(location.pathname); }); }

  // The app talks to Google through google.script.run; here the same calls go through ask().
  var bootFromCopy = false;
  function answer(fn, arg) {
    if (fn === "bootData") {
      if (bootFromCopy) { bootFromCopy = false; return Promise.resolve(copy.data); }
      return call("boot").then(function (r) { copy = { data: r.data, state: r.state }; if (conn.keep) put("copy", copy).catch(function () {}); return r.data; });
    }
    return call(fn, arg);
  }
  window.google = { script: { get run() {
    var ok = function () {}, no = function () {}, p = new Proxy({}, { get: function (_, k) {
      if (k === "withSuccessHandler") return function (f) { ok = f; return p; };
      if (k === "withFailureHandler") return function (f) { no = f; return p; };
      return function (arg) { answer(k, arg).then(function (v) { ok(v); }, function (e) { no(e); }); };
    } });
    return p;
  } } };
  window.__fast = {
    keep: function () { return !!conn.keep; },
    setKeep: function (on) { conn.keep = !!on; return put("conn", conn).then(function () { return on ? saveCopy(true) : kv("readwrite", function (s) { return s.delete("copy"); }); }); },
    disconnect: function () { return call("off").catch(function () {}).then(disconnected); }
  };

  // ── The lock: this device's fingerprint, face or screen lock ──
  // Asked before anything is read from this device or fetched, and again after you've been away. The fingerprint never leaves the phone: the browser only says it was you.
  var here = location.hostname, seen = 0, asking = null, SS = { get: function (k) { try { return +sessionStorage.getItem(k) || 0; } catch (e) { return 0; } }, set: function (k, v) { try { sessionStorage.setItem(k, v); } catch (e) { /* */ } } };
  var rand = function (n) { return crypto.getRandomValues(new Uint8Array(n)); }, b64 = function (b) { return btoa(String.fromCharCode.apply(null, new Uint8Array(b))); }, un64 = function (t) { return Uint8Array.from(atob(t), function (c) { return c.charCodeAt(0); }); };
  var locks = function () { return !!(conn && conn.lock); }, wait = function () { return (conn.lock.after || 0) * 60000; }, active = function () { if (locks() && !$id("hlLock")) { seen = Date.now(); SS.set("hl.seen", seen); } };
  function canLock() { try { return window.PublicKeyCredential && PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable ? PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(function () { return false; }) : Promise.resolve(false); } catch (e) { return Promise.resolve(false); } }
  function itsYou() {   // one question at a time
    if (asking) return asking;
    asking = navigator.credentials.get({ publicKey: { challenge: rand(32), rpId: here, timeout: 60000, userVerification: "required", allowCredentials: [{ type: "public-key", id: un64(conn.lock.id), transports: ["internal"] }] } })
      .then(function (c) { if (!c || b64(c.rawId) !== conn.lock.id || !(new Uint8Array(c.response.authenticatorData)[32] & 4)) throw new Error("That didn't check out."); });   // 4: the person was checked, not only a tap
    var end = function () { asking = null; }; asking.then(end, end); return asking;
  }
  function cover() {
    if ($id("hlLock")) return $id("hlLock"); if (!$id("hlLockCss")) { var c = document.createElement("style"); c.id = "hlLockCss"; c.textContent = "html.hl-locked body>*:not(#hlLock){visibility:hidden!important}html.hl-locked{overflow:hidden}#hlLock{position:fixed;inset:0;z-index:2147483647;background:#1f3a5f;color:#fff;font:16px/1.45 system-ui,sans-serif;display:flex;align-items:center;justify-content:center;text-align:center;padding:24px;box-sizing:border-box}#hlLock img{width:88px;height:88px;border-radius:20px}#hlLock h1{font-size:22px;margin:14px 0 18px;color:#fff}#hlLock button{display:block;margin:0 auto;border:0;cursor:pointer;font:600 17px system-ui}#hlLock .go{background:#4caf78;color:#0b2415;border-radius:12px;padding:15px 30px;min-width:220px}#hlLock .alt{background:none;color:#d7e2ef;font-size:14px;padding:14px;margin-top:22px;text-decoration:underline}#hlLock p{min-height:1.4em;margin:14px auto 0;max-width:320px;color:#ffd2c9}#hlLock .q{color:#d7e2ef}"; document.head.appendChild(c); }
    var d = document.createElement("div"); d.id = "hlLock"; d.setAttribute("role", "dialog"); d.setAttribute("aria-label", "Household Ledger is locked"); d.innerHTML = '<div><img src="../icon-192.png" alt=""><h1>Household Ledger is locked</h1><button type="button" class="go">Unlock</button><p role="alert"></p><button type="button" class="alt">Can\u2019t unlock?</button></div>';
    document.documentElement.classList.add("hl-locked"); document.body.appendChild(d); return d;
  }
  function uncover() { var d = $id("hlLock"); if (d) d.remove(); document.documentElement.classList.remove("hl-locked"); }
  var locked = null;
  function lock() {   // finishes when you've unlocked it
    if (locked) return locked; var d = cover(), msg = d.querySelector("p"), go = d.querySelector(".go"), alt = d.querySelector(".alt");
    locked = new Promise(function (yes) {
      var tryIt = function (quiet) { go.disabled = true; msg.textContent = ""; return itsYou().then(function () { locked = null; uncover(); active(); yes(); }, function () { go.disabled = false; if (!quiet) msg.textContent = "Not unlocked. Tap Unlock to try again."; }); };
      go.onclick = function () { tryIt(false); };
      alt.onclick = function () {
        if (alt.dataset.sure) { alt.disabled = true; alt.textContent = "Removing\u2026"; call("off").catch(function () {}).then(disconnected); return; }
        alt.dataset.sure = 1; msg.className = "q"; msg.textContent = "You can take the ledger off this device and connect it again from your regular ledger. Nothing in your ledger is lost."; alt.textContent = "Take it off this device";
      };
      if (!document.hidden) tryIt(true); else document.addEventListener("visibilitychange", function once() { if (document.hidden) return; document.removeEventListener("visibilitychange", once); if (locked) tryIt(true); });
    });
    return locked;
  }
  function stillYou() { var t = Date.now(), upd = SS.get("hl.update"); SS.set("hl.update", 0); return t - upd < 20000 || (wait() > 0 && t - SS.get("hl.seen") < wait()); }   // reopening by itself for an update, or back within the time you chose
  function watchLock() {
    setInterval(function () { if (!document.hidden) active(); }, 5000);
    document.addEventListener("visibilitychange", function () {
      if (!locks() || locked || asking) return;
      if (document.hidden) { active(); cover(); return; }   // covered while it's away
      if (Date.now() - seen < wait()) { uncover(); active(); } else lock();
    });
  }
  var again = function () { if (locks() && !locked) SS.set("hl.update", Date.now()); location.reload(); };
  window.__fast.lock = {
    can: canLock, on: locks, after: function () { return locks() ? conn.lock.after || 0 : 0; },
    set: function (on) {
      if (!on) return (locks() ? itsYou() : Promise.resolve()).then(function () { delete conn.lock; return put("conn", conn); });
      return navigator.credentials.create({ publicKey: { rp: { id: here, name: "Household Ledger" }, user: { id: rand(16), name: "This device", displayName: "Household Ledger" }, challenge: rand(32), timeout: 60000, attestation: "none",
        pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }], authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged" } } })
        .then(function (c) { conn.lock = { id: b64(c.rawId), after: 1 }; return itsYou().then(function () { return put("conn", conn); }, function (e) { delete conn.lock; throw e; }); }).then(active);   // only on once it has opened it
    },
    setAfter: function (min) { if (!locks()) return Promise.resolve(); conn.lock.after = [0, 1, 5, 15].indexOf(+min) < 0 ? 1 : +min; return put("conn", conn); },
    now: function () { if (locks()) lock(); }
  };

  // ── Pop-up alerts on this device ──
  var worker = function () { return Promise.race([navigator.serviceWorker.ready, new Promise(function (_, no) { setTimeout(function () { no(new Error("The app isn't fully set up on this device yet. Close it, open it again, and try once more.")); }, 8000); })]); };
  var subNow = function () { return worker().then(function (w) { return w.pushManager.getSubscription(); }); };
  window.__fast.push = {
    can: function () { return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window; },
    state: function () { return Notification.permission; }, has: function () { return subNow().then(function (s) { return !!s; }, function () { return false; }); },
    on: function (getKey, tell) {
      return Notification.requestPermission().then(function (p) { if (p !== "granted") throw new Error("Notifications weren't allowed, so pop-ups stay off."); return Promise.all([getKey(), worker(), subNow()]); })
        .then(function (r) { return (r[2] ? r[2].unsubscribe() : Promise.resolve()).then(function () { return r[1].pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: r[0] }); }); })
        .then(function (s) { var j = s.toJSON(); return tell({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth }).catch(function (e) { return s.unsubscribe().then(function () { throw e; }); }); });
    },
    off: function () { return subNow().then(function (s) { return s && s.unsubscribe(); }); }
  };
  if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", function (e) { var u = e.data && e.data.go; if (typeof u === "string" && /^#\/[a-z]*$/.test(u)) location.hash = u; });

  // ── Running the app ──
  function runApp(app) {
    var doc = new DOMParser().parseFromString(app.html, "text/html"), scripts = Array.prototype.slice.call(doc.querySelectorAll("script"));
    if (!scripts.length || !doc.getElementById("main")) throw new Error("The app didn't download completely. Reload to try again.");
    scripts.forEach(function (s) { s.remove(); });
    $id("openerCss").remove(); document.body.className = "";
    doc.querySelectorAll("style").forEach(function (s) { document.head.appendChild(document.importNode(s, true)); });
    document.body.innerHTML = doc.body.innerHTML;
    scripts.forEach(function (s) { var n = document.createElement("script"); Array.prototype.forEach.call(s.attributes, function (a) { n.setAttribute(a.name, a.value); }); n.text = s.textContent; document.body.appendChild(n); });
  }
  /* global BOOT, BOOK, ST, pendingSaves, reloadBook, toast */
  function saveCopy(force) {   // keeps this device's copy in step with what's on screen
    if (!conn || !conn.keep || gone || typeof BOOT === "undefined" || !BOOT || pendingSaves()) return Promise.resolve();
    var mark = BOOT.version + "|" + JSON.stringify(ST).length; if (!force && saveCopy.mark === mark) return Promise.resolve(); saveCopy.mark = mark;
    var book = {}; Object.keys(BOOT.book).forEach(function (k) { book[k] = BOOK[k]; });
    copy = { data: JSON.stringify({ book: book, state: ST, env: BOOT.env, version: BOOT.version }), state: copy && copy.state };
    return put("copy", copy).catch(function () {});
  }
  function catchUp(app, usedCopy) {   // the saved copy is on screen; now see whether anything changed since
    if (typeof BOOT === "undefined" || !BOOT) return setTimeout(function () { catchUp(app, usedCopy); }, 150);
    return call("hello").then(function (h) {
      if (usedCopy && (h.version !== BOOT.version || h.state !== copy.state)) reloadBook(true).then(function () { saveCopy.mark = null; });
      return newer(h, app);
    }).catch(function () { /* offline: the copy stays on screen */ });
  }
  var ready = null, looked = Date.now();   // the newest version, once it's on this device
  function newer(h, app) {
    if (!h.build || h.build === app.build) return;
    return (ready === h.build ? Promise.resolve() : call("files").then(function (f) { return put("app", f).then(function () { ready = f.build; }); })).then(function () { if (!touched && !locked && quiet()) again(); else offer(); });
  }
  function quiet() { var m = $id("modal"); return !pendingSaves() && !(window.hlBusy && window.hlBusy()) && !(m && !m.classList.contains("hidden") && m.innerHTML); }
  function offer() {   // stays until it's used, so an update is never missed
    if ($id("hlNew")) return; var b = document.createElement("div"); b.id = "hlNew"; b.setAttribute("role", "status");
    b.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:calc(14px + env(safe-area-inset-bottom));z-index:99999;display:flex;gap:12px;align-items:center;background:#14532d;color:#fff;border-radius:12px;padding:10px 12px 10px 16px;font:14px system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.35);width:max-content;max-width:92vw";
    b.innerHTML = "<span>A new version is ready.</span><button type='button' style='border:0;border-radius:8px;padding:8px 14px;font:600 14px system-ui;background:#fff;color:#14532d;cursor:pointer'>Update now</button>";
    b.lastChild.onclick = function () { if (pendingSaves() || (window.hlBusy && window.hlBusy())) { toast("One moment, something is still saving."); return; } again(); }; document.body.appendChild(b);
  }
  function lookAgain(app) {   // an app left open for days still notices
    if (document.hidden) return; touched = false; if (Date.now() - looked < 60000 || typeof BOOT === "undefined" || !BOOT) return; looked = Date.now();
    call("hello").then(function (h) { return newer(h, app); }).catch(function () {});
  }
  var touched = false; ["pointerdown", "keydown"].forEach(function (n) { window.addEventListener(n, function () { touched = true; }, { passive: true }); });
  function open() {
    return Promise.all([get("app"), conn.keep ? get("copy") : null]).then(function (r) {
      var app = r[0]; copy = r[1] || null;
      if (!app) show("wait", "Getting your ledger ready. This is only slow the first time…");
      return (app ? Promise.resolve(app) : call("files").then(function (f) { return put("app", f).then(function () { return f; }); })).then(function (a) {
        var used = !!copy; bootFromCopy = used; runApp(a); setTimeout(function () { catchUp(a, used); }, 300);
        watchLock(); setInterval(saveCopy, 5000); document.addEventListener("visibilitychange", function () { lookAgain(a); }); document.addEventListener("visibilitychange", function () { if (document.hidden) saveCopy(); });
      });
    });
  }
  function guessName() { var u = navigator.userAgent; return /Android/.test(u) ? "Android phone" : /iPhone/.test(u) ? "iPhone" : /iPad/.test(u) ? "iPad" : /Windows/.test(u) ? "Windows computer" : /Mac/.test(u) ? "Mac" : "Computer"; }

  if ("serviceWorker" in navigator) navigator.serviceWorker.register("../sw.js").catch(function () {});
  window.addEventListener("hashchange", function () { if (/^#connect=/.test(location.hash)) location.reload(); });
  var m = /^#connect=([A-Za-z0-9_-]{20,200}|[a-z0-9-]{1,63}\.vercel\.app)\.([a-f0-9]{64})$/.exec(location.hash);
  if (m) {   // the part after # never leaves this browser, and it's cleared from the address right away
    history.replaceState(null, "", location.pathname); show("link"); $id("name").value = guessName();
    $id("link").onsubmit = function (e) {
      e.preventDefault(); fail(""); $id("go").disabled = true; $id("go").textContent = "Connecting…";
      ask(m[1], { pair: m[2], name: $id("name").value }).then(function (r) {
        conn = { to: m[1], token: r.token, keep: $id("keep").checked };
        return wipe().then(function () { return put("conn", conn); }).then(function () { flag(true); if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {}); show("wait", "Connected."); return open(); });
      }).catch(function (x) { $id("go") && ($id("go").disabled = false, $id("go").textContent = "Connect"); if ($id("link") && !conn) show("link"); fail(x.message); });
    };
    return;
  }
  get("conn").then(function (c) {
    conn = c; if (!c) { flag(false); return show("none"); }
    flag(true); if (locks() && !stillYou()) return lock().then(open); active(); return open();
  }).catch(function (e) { if ($id("wait")) { $id("wait").hidden = true; fail((navigator.onLine ? e.message : "You're offline, and there's no saved copy on this device.") + " "); var a = document.createElement("a"); a.href = "../?regular"; a.textContent = "Open my regular ledger"; $id("err").appendChild(a); } });
})();
