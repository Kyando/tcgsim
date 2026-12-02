// Static build only (GitHub Pages): runs the Python engine in the browser with Pyodide and gives app.js the same
// API the local server has. Card data and images come from pokemontcg.io and are kept in the browser, never
// shipped with the site.
"use strict";

(() => {
  const PYODIDE = "https://cdn.jsdelivr.net/pyodide/v0.29.0/full/";
  const CARD_API = "https://api.pokemontcg.io/v2/cards";
  const VERSION = window.TCGSIM_STATIC?.version || "dev";
  let py = null;
  let syncTimer = null;

  // ---- loading overlay ----
  const overlay = document.createElement("div");
  overlay.id = "boot";
  overlay.innerHTML = `<div class="box"><h2>tcgsim</h2><div id="boot-msg">Starting…</div>
    <div class="muted" style="font-size:12px;margin-top:8px">The first visit downloads the game engine (~10 MB). After that it loads from this device.</div></div>`;
  document.addEventListener("DOMContentLoaded", () => document.body.appendChild(overlay));
  const say = (m) => { const el = document.getElementById("boot-msg"); if (el) el.textContent = m; };

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch((e) => console.warn("service worker:", e));
  }

  const loadScript = (src) => new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = src; s.onload = res; s.onerror = () => rej(new Error("couldn't load " + src));
    document.head.appendChild(s);
  });

  const syncfs = (populate) => new Promise((res, rej) => py.FS.syncfs(populate, (e) => (e ? rej(e) : res())));
  function saveSoon() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => syncfs(false).catch((e) => console.warn("save:", e)), 300);
  }

  async function boot() {
    say("Loading the Python runtime…");
    await loadScript(PYODIDE + "pyodide.js");
    py = await window.loadPyodide({ indexURL: PYODIDE });
    say("Opening your saved decks and games…");
    py.FS.mkdirTree("/persist");
    py.FS.mount(py.FS.filesystems.IDBFS, {}, "/persist");
    await syncfs(true);
    say("Loading the game engine…");
    const zip = await (await fetch(`tcgsim.zip?v=${encodeURIComponent(VERSION)}`)).arrayBuffer();
    py.unpackArchive(zip, "zip", { extractDir: "/home/pyodide/pkg" });
    py.runPython(`
import os, sys
sys.path.insert(0, "/home/pyodide/pkg")
os.environ["TCGSIM_DATA"] = "/persist"
from tcgsim.webapp import handle
`);
    const handle = py.globals.get("handle");
    window.tcgsimBackend = async (method, url, body) => {
      const out = JSON.parse(handle(method, url, body === undefined || body === null ? null : JSON.stringify(body)));
      if (method !== "GET") saveSoon();
      if (!out.ok) throw new Error(out.error || `error ${out.status}`);
      return out.data;
    };
    say("Adding the built-in decks…");
    await seedBuiltins().catch((e) => console.warn("built-in decks:", e));
    overlay.remove();
  }

  // ---- built-in decks and sample replays (builtin.json, made by tools/build_web.py) ----
  // Each item is added once. One the player deleted stays deleted (until "Restore"); sample replays are refreshed
  // on a new deploy, since they're recorded with that deploy's engine.
  const SEEN = "tcgsim.builtin.seen", SEEN_VERSION = "tcgsim.builtin.version";
  async function seedBuiltins(restore = false) {
    const b = await (await fetch(`builtin.json?v=${encodeURIComponent(VERSION)}`)).json();
    const call = window.tcgsimBackend;
    const seen = new Set(restore ? [] : JSON.parse(localStorage.getItem(SEEN) || "[]"));
    const newDeploy = localStorage.getItem(SEEN_VERSION) !== VERSION;
    const have = new Set((await call("GET", "/api/replays")).map((r) => r.file));
    for (const d of b.decks) {
      if (!seen.has(d.id)) await call("POST", "/api/decks", { name: d.name, text: d.text });
      seen.add(d.id);
    }
    for (const r of b.replays) {
      if (!seen.has(r.id) || (newDeploy && have.has(r.file))) await call("POST", "/api/replays", { name: r.file, text: r.text });
      seen.add(r.id);
    }
    localStorage.setItem(SEEN, JSON.stringify([...seen]));
    localStorage.setItem(SEEN_VERSION, VERSION);
    await syncfs(false);
  }
  window.tcgsimRestoreBuiltins = () => seedBuiltins(true);

  // ---- card data: fetched once from pokemontcg.io, then kept on this device ----
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function query(q, tries = 8) {
    for (let a = 0; a < tries; a++) {
      try {
        const r = await fetch(`${CARD_API}?q=${encodeURIComponent(q)}`);
        if (r.ok) return (await r.json()).data;
      } catch { /* the API often fails transiently; retry */ }
      await sleep(700 * (a + 1));
    }
    throw new Error("pokemontcg.io didn't answer; try again in a minute");
  }
  const cardPath = (c) => `/persist/cards/${c.set}-${c.number}.json`;
  const have = (c) => { try { py.FS.stat(cardPath(c)); return true; } catch { return false; } };
  const LEGAL_MARKS = new Set(["G", "H", "I", "J", "K"]);

  // Fetch the records for cards (from /api/decks/keys) that aren't on this device yet. Returns the ones not found.
  window.tcgsimEnsureCards = async (cards, progress = () => {}) => {
    const todo = cards.filter((c) => !have(c));
    const bySet = {};
    for (const c of todo) (bySet[c.set] ||= []).push(c);
    const missing = [];
    let done = 0;
    progress(`Card data: 0 / ${todo.length}`);
    const oneSet = async ([set, list]) => {
      const nums = list.map((c) => `number:${c.number}`).join(" OR ");
      let hits = [];
      try { hits = await query(`set.ptcgoCode:${set} (${nums})`); } catch { hits = []; }
      for (const c of list) {
        let rec = hits.find((h) => h.number === c.number);
        if (!rec) { // newer sets may lack ptcgoCode: exact name + number, current regulation marks
          const cand = await query(`name:"${c.name.replace(/"/g, "")}" number:${c.number}`).catch(() => []);
          rec = cand.find((h) => LEGAL_MARKS.has(h.regulationMark));
        }
        if (rec) py.FS.writeFile(cardPath(c), JSON.stringify(rec));
        else missing.push(c);
        done++;
        progress(`Card data: ${done} / ${todo.length}`);
      }
    };
    await Promise.all(Object.entries(bySet).map(oneSet));
    await syncfs(false);
    return missing;
  };

  // Download card images ahead of a game, so nothing has to load mid-match (the service worker keeps them).
  window.tcgsimWarmImages = async (urls) => {
    const list = [...new Set(urls.filter(Boolean))];
    await Promise.all(list.map((u) => fetch(u, { mode: "cors", credentials: "omit" }).catch(() => null)));
  };

  window.tcgsimReady = new Promise((res, rej) => {
    document.addEventListener("DOMContentLoaded", () => boot().then(res, (e) => { say("Couldn't start: " + e.message); rej(e); }));
  });
})();
