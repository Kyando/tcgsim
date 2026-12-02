// tcgsim UI. Renders engine views and sends back option indices; it never computes rules itself.
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const h = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };

const S = {
  meta: null, mode: null, cards: [], inst: [], names: [], img: {},
  // practice game
  sid: null, seat: 0, frames: [], queue: [], busy: false, saved: null,
  // replay
  rep: null, pos: 0, playing: false, timer: null, viewer: null, bottom: 0, watchId: null,
  // interaction
  frame: null, sel: null, picks: [], sheetKind: null, prevDmg: {}, speed: 650,
};

// The static build (GitHub Pages) runs the engine in the browser: web/boot.js provides the same API there.
const STATIC = !!window.TCGSIM_STATIC;

async function api(method, url, body) {
  if (window.tcgsimBackend) return window.tcgsimBackend(method, url, body);
  const r = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) { let m = r.statusText; try { m = (await r.json()).detail || m; } catch { /* not json */ } throw new Error(m); }
  return (r.headers.get("content-type") || "").includes("json") ? r.json() : r.text();
}

// ------------------------------------------------------------------------------------------------------------------
// Home
// ------------------------------------------------------------------------------------------------------------------

async function loadHome() {
  S.meta = await api("GET", "/api/meta");
  renderDecks();
  const playable = S.meta.decks.filter((d) => !d.problems.length);
  const deckOpts = playable.map((d) => `<option value="${esc(d.file)}" title="${esc(d.source)}">${esc(d.title + (d.place ? " · " + d.place : ""))}</option>`).join("");
  const botOpts = S.meta.bots.map((b) => `<option ${b === "heuristic" ? "selected" : ""}>${esc(b)}</option>`).join("");
  for (const id of ["p-you", "p-opp", "w-a", "w-b"]) $("#" + id).innerHTML = deckOpts;
  for (const id of ["p-bot", "w-bot-a", "w-bot-b"]) $("#" + id).innerHTML = botOpts;
  if (playable.length > 1) { $("#p-opp").selectedIndex = 1; $("#w-b").selectedIndex = 1; }
  for (const id of ["p-start", "w-start"]) $("#" + id).disabled = !playable.length;
  if (STATIC) { $("#r-hint").textContent = "Saved on this device. Practice games save themselves at the end; use Download to keep a copy."; }
  await loadReplays();
  await checkResume();
  if (STATIC) fetchMissingCards();
}

// Static build: card data comes from pokemontcg.io the first time a deck is used, then stays on this device.
async function fetchMissingCards(manual = false) {
  if (S.fetchingCards || (S.cardsTried && !manual)) return;
  const needs = await api("GET", "/api/decks/needs");
  const box = $("#home-msg");
  if (!needs.length) { box.hidden = true; return; }
  S.fetchingCards = S.cardsTried = true;
  renderDecks();
  box.hidden = false;
  box.textContent = "Getting card data for your decks from pokemontcg.io (first time only, about a minute)…";
  try {
    const missing = await window.tcgsimEnsureCards(needs, (m) => { box.textContent = `Getting card data from pokemontcg.io (first time only): ${m.replace("Card data: ", "")} cards`; });
    S.fetchingCards = false;
    if (missing.length) {
      box.innerHTML = `pokemontcg.io didn't answer for ${missing.length} card(s) (${esc(missing.slice(0, 4).map((c) => `${c.name} ${c.set} ${c.number}`).join(", "))}${missing.length > 4 ? "…" : ""}). It's often flaky. <button class="small">Try again</button>`;
      $("button", box).onclick = () => fetchMissingCards(true);
    } else box.hidden = true;
  } catch (e) {
    S.fetchingCards = false;
    box.innerHTML = `${esc(e.message)} <button class="small">Try again</button>`;
    $("button", box).onclick = () => fetchMissingCards(true);
  }
  await loadHome();
}

// Phones often reload a tab after you switch apps: the game lives on the server, so pick it back up.
async function fetchOpenGame() {
  const sid = localStorage.getItem("tcgsim.sid");
  if (!sid) return null;
  try {
    const r = await api("GET", `/api/play/${encodeURIComponent(sid)}`);
    if (r.frames[r.frames.length - 1].view.done) { localStorage.removeItem("tcgsim.sid"); return null; }
    return r;
  } catch { localStorage.removeItem("tcgsim.sid"); return null; }
}

async function checkResume() {
  const r = await fetchOpenGame();
  $("#p-resume").hidden = !r;
  if (r && !S.resumeChecked) { S.resumeChecked = true; await resumeGame(r); }
  S.resumeChecked = true;
}

async function resumeGame(r) {
  r = r || await fetchOpenGame();
  if (!r) { $("#p-resume").hidden = true; return; }
  await enterGame("play", r);
  S.sid = r.id; S.seat = r.seat; S.frames = []; S.saved = r.saved;
  receive(r.frames, true);
}

// ---- decklists: paste a PTCG Live / Limitless export; the static build fetches the card data it needs ----
function renderDecks() {
  const ul = $("#d-list");
  ul.innerHTML = S.meta.decks.length ? "" : `<li class="muted">No decklists yet. Paste one below.</li>`;
  for (const d of S.meta.decks) {
    const li = h(`<li><div><b>${esc(d.title)}</b> <span class="muted">${esc(d.place)}</span></div>
      <div class="meta">${d.size} cards · ${d.problems.length && d.problems.every((p) => p.startsWith("no card data")) ? `<span class="muted">${S.fetchingCards ? "getting card data…" : `card data missing for ${d.problems.length} card(s)`}</span>` : d.problems.length ? `<span class="loss">can't be played: ${esc(d.problems.slice(0, 3).join("; "))}${d.problems.length > 3 ? "…" : ""}</span>` : '<span class="win">ready</span>'}
      ${S.meta.deck_edits ? `<button class="small del">Delete</button>` : ""}</div></li>`);
    const del = $(".del", li);
    if (del) del.onclick = async () => { if (confirm(`Delete ${d.title}?`)) { await api("DELETE", `/api/decks/${encodeURIComponent(d.file)}`); loadHome(); } };
    ul.appendChild(li);
  }
  $("#d-add").hidden = !S.meta.deck_edits;
  $("#d-restore").hidden = !window.tcgsimRestoreBuiltins;
}

async function addDeck() {
  const text = $("#d-text").value.trim(), name = $("#d-name").value.trim();
  const msg = $("#d-msg");
  if (!text) { msg.textContent = "Paste a decklist first."; return; }
  const btn = $("#d-save"); btn.disabled = true;
  try {
    msg.textContent = "Reading the list…";
    const keys = await api("POST", "/api/decks/keys", { text });
    if (window.tcgsimEnsureCards) {
      const missing = await window.tcgsimEnsureCards(keys.cards, (m) => { msg.textContent = m; });
      if (missing.length) msg.textContent = `No card data found for: ${missing.map((c) => `${c.name} ${c.set} ${c.number}`).join(", ")}`;
    }
    const r = await api("POST", "/api/decks", { name: name || "My deck", text });
    if (!r.problems.length) { $("#d-text").value = ""; $("#d-name").value = ""; }
    msg.textContent = r.problems.length ? `Saved, but it can't be played yet: ${r.problems.join("; ")}` : "Saved.";
    await loadHome();
  } catch (e) { msg.textContent = e.message; } finally { btn.disabled = false; }
}

async function loadReplays() {
  const list = await api("GET", "/api/replays");
  const ul = $("#r-list");
  ul.innerHTML = list.length ? "" : `<li class="muted">No replays yet.</li>`;
  for (const r of list) {
    const res = r.winner === null ? "unfinished" : r.winner === 2 ? `draw (${r.end_reason})` : `${r.names[r.winner].split(" (")[0]} won (${r.end_reason})`;
    const li = h(`<li><div>${esc(r.names[0])} <span class="muted">vs</span> ${esc(r.names[1])}</div>
      <div class="meta">${esc(r.created)} · ${esc(res)} · ${r.decisions} decisions ${r.note ? "· " + esc(r.note) : ""}</div></li>`);
    li.onclick = (e) => { if (!e.target.closest("button")) openReplayFile(r.file); };
    const tools = h(`<div class="meta"><button class="small dl">Download</button> <button class="small del">Delete</button></div>`);
    $(".dl", tools).onclick = async () => {
      const text = await api("GET", `/api/replays/${encodeURIComponent(r.file)}/raw`);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      a.download = r.file; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    };
    $(".del", tools).onclick = async () => { if (confirm("Delete this replay?")) { await api("DELETE", `/api/replays/${encodeURIComponent(r.file)}`); loadReplays(); } };
    li.appendChild(tools);
    ul.appendChild(li);
  }
}

function seedVal(id) { const v = $(id).value.trim(); return v === "" ? null : parseInt(v, 10); }

async function startPlay() {
  const btn = $("#p-start"); btn.disabled = true;
  try {
    const r = await api("POST", "/api/play", { you: $("#p-you").value, opp: $("#p-opp").value, bot: $("#p-bot").value, seed: seedVal("#p-seed") });
    await enterGame("play", r);
    S.sid = r.id; S.seat = r.seat; S.frames = []; S.saved = null;
    localStorage.setItem("tcgsim.sid", r.id);
    receive(r.frames);
  } catch (e) { alert(e.message); } finally { btn.disabled = false; }
}

async function startWatch() {
  const btn = $("#w-start"); btn.disabled = true;
  try {
    const r = await api("POST", "/api/watch", { a: $("#w-a").value, b: $("#w-b").value, bot_a: $("#w-bot-a").value, bot_b: $("#w-bot-b").value, seed: seedVal("#w-seed") });
    S.watchId = r.id;
    await openReplay(r);
  } catch (e) { alert(e.message); } finally { btn.disabled = false; }
}

async function openReplayFile(file) {
  try { S.watchId = null; await openReplay(await api("GET", `/api/replays/${encodeURIComponent(file)}`)); }
  catch (e) { alert(e.message); }
}

async function enterGame(mode, data) {
  S.mode = mode; S.cards = data.cards; S.inst = data.inst; S.names = data.names;
  S.sel = null; S.picks = []; S.prevDmg = {}; S.queue = []; S.busy = false;
  closeSheet(); $("#banner").hidden = true; $("#log-list").innerHTML = "";
  await probeImages();
  $("#home").hidden = true; $("#game").hidden = false;
  $("#game").classList.toggle("mode-replay", mode === "replay");
  sizeBoard();
}

function goHome() {
  stopPlaying();
  $("#game").hidden = true; $("#home").hidden = false; $("#banner").hidden = true; closeSheet();
  loadReplays(); checkResume();
}

// Which cards have a local image (card_scanner's catalog) comes from the server; missing ones get a text face.
async function probeImages() {
  for (const c of S.cards) S.img[c.key] = c.img || null;
  // static build: fetch every image of both decks now, so none has to load mid-match (the service worker keeps them)
  if (window.tcgsimWarmImages) window.tcgsimWarmImages(S.cards.map((c) => c.img));
}
const imgUrl = (c) => S.img[c.key];

// ------------------------------------------------------------------------------------------------------------------
// Card rendering
// ------------------------------------------------------------------------------------------------------------------

const defOf = (id) => S.cards[S.inst[id]];
const keyOf = (id) => defOf(id).key;
const TYPE_LETTER = { Grass: "G", Fire: "R", Water: "W", Lightning: "L", Psychic: "P", Fighting: "F", Darkness: "D", Metal: "M", Colorless: "C", Dragon: "N", Fairy: "Y" };
const pip = (t) => `<span class="pip" style="background:var(--t-${esc(t)}, #777)" title="${esc(t)}">${TYPE_LETTER[t] || "?"}</span>`;

function faceHtml(id) {
  const c = defOf(id);
  if (S.img[c.key]) return `<div class="face" style="background-image:url('${imgUrl(c)}')"></div>`;
  if (c.supertype === "Energy") {
    const t = c.energy_type;
    return `<div class="face"><div class="tface energy" style="background:var(--t-${esc(t)}, #667)">${t ? pip(t) : ""}<div>${esc(c.name)}</div></div></div>`;
  }
  if (c.supertype === "Trainer") {
    return `<div class="face"><div class="tface"><div class="nm">${esc(c.name)}</div><div class="sub">${esc(c.kind || "Trainer")}</div>
      <div class="band" style="background:#8a9aa8"></div><div class="atk">${esc((c.rules || [])[0] || "").slice(0, 90)}</div></div></div>`;
  }
  const t = (c.types || [])[0];
  return `<div class="face"><div class="tface"><div class="nm">${esc(c.name)}</div><div class="sub">${esc(c.stage || "")} · HP ${c.hp}</div>
    <div class="band" style="background:var(--t-${esc(t)}, #888)"></div>
    ${(c.abilities || []).map((a) => `<div class="atk">◆ ${esc(a.name)}</div>`).join("")}
    ${(c.attacks || []).map((a) => `<div class="atk">${esc(a.name)} ${a.damage || ""}</div>`).join("")}</div></div>`;
}

function cardEl(id, cls = "") {
  const el = h(`<div class="card ${cls}" data-card="${id}">${faceHtml(id)}</div>`);
  el.title = defOf(id).name;
  return el;
}

function slotEl(s, owner) {
  const c = defOf(s.top);
  const cls = [s.special || ""].join(" ");
  const el = cardEl(s.top, cls);
  el.dataset.uid = s.uid; el.dataset.owner = owner;
  const low = s.hp_left <= Math.max(30, s.hp * 0.25);
  el.insertAdjacentHTML("beforeend", `<span class="badge hp ${low ? "low" : ""}">${s.hp_left}</span>`);
  if (s.damage > 0) el.insertAdjacentHTML("beforeend", `<span class="badge dmg">${s.damage}</span>`);
  if (s.energy.length) {
    el.insertAdjacentHTML("beforeend", `<div class="pips">${s.energy.map((e) => { const d = defOf(e); return pip(d.energy_type || "Colorless"); }).join("")}</div>`);
  }
  if (s.tool !== null) el.insertAdjacentHTML("beforeend", `<span class="tooltab">${esc(defOf(s.tool).name)}</span>`);
  const marks = [];
  if (s.poisoned) marks.push(`<span class="psn">PSN</span>`);
  if (s.burned) marks.push(`<span class="brn">BRN</span>`);
  if (s.special) marks.push(`<span class="cnd">${esc(s.special.toUpperCase())}</span>`);
  if (marks.length) el.insertAdjacentHTML("beforeend", `<div class="marks">${marks.join("")}</div>`);
  if (c.ex || c.mega) el.insertAdjacentHTML("beforeend", `<span class="tag" title="Prize cards when Knocked Out">${c.mega ? "MEGA" : "ex"}·${c.prize_value}</span>`);
  // damage feedback when stepping forward
  const before = S.prevDmg[s.uid];
  if (S.animate && before !== undefined && before !== s.damage) {
    const diff = s.damage - before;
    if (diff > 0) el.classList.add("hit");
    el.insertAdjacentHTML("beforeend", `<span class="float" style="${diff < 0 ? "color:#bbf7d0" : ""}">${diff > 0 ? "-" : "+"}${Math.abs(diff)}</span>`);
  }
  S.newDmg[s.uid] = s.damage;
  return el;
}

// ------------------------------------------------------------------------------------------------------------------
// Board
// ------------------------------------------------------------------------------------------------------------------

function bottomSeat() { return S.mode === "play" ? S.seat : S.bottom; }
function handVisible(p) {
  if (p.hand === null) return false;
  return S.mode === "play" || S.viewer === null || S.viewer === p.idx;
}
function myDecision() {
  const v = S.frame?.view;
  if (S.mode !== "play" || !v || v.done || S.busy || S.queue.length) return null;
  const d = v.decision;
  return d && d.player === S.seat ? d : null;
}

function render(frame, animate = false) {
  S.frame = frame; S.animate = animate; S.newDmg = {};
  const v = frame.view;
  const b = bottomSeat();
  renderSide($("#side-top"), v.players[1 - b], false, v);
  renderSide($("#side-bottom"), v.players[b], true, v);
  renderMid(v);
  renderHand(v.players[b]);
  renderControls();
  S.prevDmg = S.newDmg;
  applyHighlights();
  fitBoard();
}

// Shrink cards until the board fits the screen (the estimate in sizeBoard can't know wrapped status bars etc.).
function fitBoard() {
  const board = $("#board");
  let cw = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--cw"), 10);
  for (let i = 0; i < 40 && board.scrollHeight > board.clientHeight + 1 && cw > 44; i++) {
    cw -= 3;
    document.documentElement.style.setProperty("--cw", `${cw}px`);
  }
}

function renderSide(el, p, mine, v) {
  const name = S.names[p.idx] || `Player ${p.idx + 1}`;
  const isTurn = !v.setup && v.current === p.idx && !v.done;
  const flags = isTurn ? [["Supporter", p.supporter_played], ["Energy", p.energy_attached], ["Retreat", p.retreated]]
    .map(([n, used]) => `<span class="flag ${used ? "used" : ""}" title="${n} ${used ? "already used" : "still available"} this turn">${n}</span>`).join("") : "";
  const prizes = "◆".repeat(p.prize_count) + "◇".repeat(Math.max(0, 6 - p.prize_count));
  el.innerHTML = "";
  el.appendChild(h(`<div class="status">
    <span class="who">${isTurn ? '<span class="turnmark">▶</span> ' : ""}${esc(name)}</span>
    <span class="chip hand-chip" title="Cards in hand">✋ ${p.hand_count}</span>
    <span class="chip pc deck-chip" title="Cards in deck">Deck ${p.deck_count}</span>
    <span class="chip pc discard-chip" title="Discard pile">Discard ${p.discard.length}</span>
    ${p.lost.length ? `<span class="chip lost-chip">Lost ${p.lost.length}</span>` : ""}
    <span class="prizepips prize-chip" title="Prize cards left: ${p.prize_count}">${prizes}</span>
    ${p.item_locked ? '<span class="flag" title="Can\'t play Item cards this turn">Item lock</span>' : ""}
    ${flags}</div>`));
  const field = h(`<div class="field"><div class="prizes" title="Prize cards: ${p.prize_count}"></div><div class="rows"></div><div class="piles"></div></div>`);
  const pz = $(".prizes", field);
  for (let i = 0; i < 6; i++) pz.appendChild(h(i < p.prize_count ? `<div class="back"></div>` : `<div style="aspect-ratio:63/88"></div>`));
  const rows = $(".rows", field);
  const bench = h(`<div class="bench"></div>`);
  p.bench.forEach((s) => bench.appendChild(slotEl(s, p.idx)));
  for (let i = p.bench.length; i < p.bench_max; i++) bench.appendChild(h(`<div class="empty"></div>`));
  const act = h(`<div class="active-row"></div>`);
  act.appendChild(p.active ? slotEl(p.active, p.idx) : h(`<div class="empty"></div>`));
  rows.append(bench, act);
  const piles = $(".piles", field);
  piles.appendChild(h(`<div class="pile ${p.deck_count ? "back" : "emptypile"} deck-pile" title="Deck"><span class="count">${p.deck_count}</span></div>`));
  const top = p.discard[p.discard.length - 1];
  const dp = h(`<div class="pile ${top === undefined ? "emptypile" : ""} discard-pile" title="Discard pile"><span class="count">${p.discard.length}</span></div>`);
  if (top !== undefined) { const ce = cardEl(top); ce.style.setProperty("--w", "100%"); ce.style.width = "100%"; dp.prepend(ce); }
  piles.appendChild(dp);
  if (!mine) {
    const oh = h(`<div class="oppHand"></div>`);
    if (handVisible(p)) p.hand.forEach((c) => { const ce = cardEl(c); ce.style.setProperty("--w", "calc(var(--bw) * .55)"); oh.appendChild(ce); });
    else for (let i = 0; i < Math.min(p.hand_count, 12); i++) oh.appendChild(h(`<div class="back"></div>`));
    el.appendChild(oh);
  }
  el.appendChild(field);
  // zone viewers
  const zone = (title, ids, hidden) => () => openZone(title, ids, hidden);
  $(".discard-chip", el).onclick = dp.onclick = zone(`${name}: discard pile`, p.discard);
  $(".hand-chip", el).onclick = zone(`${name}: hand`, handVisible(p) ? p.hand : null, p.hand_count);
  const prizeView = zone(`${name}: Prize cards`, p.prizes, p.prize_count);
  $(".prize-chip", el).onclick = pz.onclick = prizeView;
  const lc = $(".lost-chip", el); if (lc) lc.onclick = zone(`${name}: Lost Zone`, p.lost);
}

function renderMid(v) {
  const st = $("#stadium");
  st.innerHTML = v.stadium !== null ? `<span class="chip" title="Played by ${esc(S.names[v.stadium_owner])}">🏟 ${esc(defOf(v.stadium).name)}</span>` : "";
  if (v.stadium !== null) st.firstChild.onclick = () => openDetail(v.stadium);
  let txt;
  if (v.done) txt = v.winner === 2 ? `<b>Draw</b> (${esc(v.end_reason)})` : `<b>${esc(S.names[v.winner])} wins</b> (${esc(v.end_reason)})`;
  else if (v.setup) txt = "<b>Setup</b>";
  else txt = `<b>Turn ${v.turn}</b> · ${esc(S.names[v.current])}`;
  if (!v.done && S.mode === "play") {
    const d = myDecision();
    if (d) txt += ` · <b>${esc(d.context === "MAIN" ? "Your move" : d.prompt)}</b>`;
    else if (S.busy || S.queue.length || v.waiting_for !== S.seat) txt += " · bot is playing…";
  }
  if (S.mode === "replay" && !v.done && v.decision) {
    const d = v.decision;
    txt += ` · ${esc(S.names[d.player].split(" (")[0])}: ${esc(d.context === "MAIN" ? "main phase" : d.prompt)}`;
  }
  if (v.tiebreaker) txt += " · tiebreaker game";
  $("#phase").innerHTML = txt;
}

function renderHand(p) {
  const el = $("#hand");
  const keep = el.scrollLeft;
  el.innerHTML = "";
  if (!handVisible(p)) {
    for (let i = 0; i < p.hand_count; i++) el.appendChild(h(`<div class="card back"><div class="face"></div></div>`));
  } else {
    p.hand.forEach((c) => el.appendChild(cardEl(c)));
  }
  el.scrollLeft = keep;
}

function renderControls() {
  const el = $("#controls");
  el.innerHTML = "";
  if (S.mode === "play") {
    const d = myDecision();
    const row = h(`<div class="row"></div>`);
    const undo = h(`<button title="Take back your last choice">↶ Undo</button>`);
    undo.disabled = !!S.busy || !!S.queue.length || !S.frames.length;
    undo.onclick = doUndo;
    row.appendChild(undo);
    if (d && d.context === "MAIN") {
      const all = h(`<button title="Every legal action">Actions</button>`);
      all.onclick = () => openActions();
      row.appendChild(all);
      const end = d.options.findIndex((o) => o.kind === "end");
      const eb = h(`<button class="primary">End turn</button>`);
      eb.onclick = () => submit([end]);
      row.appendChild(eb);
    } else if (d) {
      const ch = h(`<button class="primary">Choose…</button>`);
      ch.onclick = () => openDecision(d);
      row.appendChild(ch);
    }
    el.appendChild(row);
    const sp = h(`<label class="muted" style="font-size:12px">Bot speed <select style="width:auto">
      <option value="0">instant</option><option value="350">fast</option><option value="650">normal</option><option value="1200">slow</option></select></label>`);
    $("select", sp).value = String(S.speed);
    $("select", sp).onchange = (e) => { S.speed = +e.target.value; };
    el.appendChild(sp);
  } else {
    renderTransport(el);
  }
}

// ------------------------------------------------------------------------------------------------------------------
// Practice game: receiving frames, bot moves one at a time
// ------------------------------------------------------------------------------------------------------------------

function receive(frames, reset = false) {
  if (reset) { S.frames = []; $("#log-list").innerHTML = ""; S.prevDmg = {}; }
  const [first, ...rest] = frames;
  showFrame(first, false);
  S.queue.push(...rest);
  pump();
}

function showFrame(f, animate) {
  S.frames.push(f);
  appendLog(f.events, S.frames.length - 1);
  render(f, animate);
  if (f.by !== null && f.by !== S.seat && f.chose.length) toast(`${S.names[f.by].split(" (")[0]}: ${f.asked ? f.asked + " → " : ""}${f.chose.join(", ")}`);
}

function pump() {
  if (!S.queue.length) {
    render(S.frame);
    const d = myDecision();
    if (d && d.context !== "MAIN") openDecision(d);
    else if (S.sheetKind === "decision") closeSheet();
    if (S.frame.view.done) gameOver();
    return;
  }
  const f = S.queue.shift();
  const delay = S.speed;
  setTimeout(() => { showFrame(f, true); pump(); }, delay);
}

async function submit(choice) {
  if (S.mode !== "play" || S.busy) return;
  S.busy = true; S.sel = null; S.picks = []; closeSheet(); render(S.frame);
  try {
    const r = await api("POST", `/api/play/${S.sid}/choose`, { choice });
    if (r.saved) S.saved = r.saved;
    S.busy = false;
    receive(r.frames);
  } catch (e) {
    S.busy = false; render(S.frame); toast(e.message, 3000);
  }
}

async function doUndo() {
  if (S.busy) return;
  S.busy = true;
  try {
    const r = await api("POST", `/api/play/${S.sid}/undo`);
    S.busy = false; S.sel = null; S.picks = []; closeSheet();
    receive(r.frames, true);
    toast("Took back your last choice");
  } catch (e) { S.busy = false; toast(e.message, 2500); }
}

async function gameOver() {
  const v = S.frame.view;
  localStorage.removeItem("tcgsim.sid");
  if (!S.saved) { try { S.saved = (await api("POST", `/api/play/${S.sid}/save`)).file; } catch { /* keep going */ } }
  const won = v.winner === S.seat, draw = v.winner === 2;
  const b = $("#banner");
  b.innerHTML = `<div class="box"><h2 class="${draw ? "" : won ? "win" : "loss"}">${draw ? "Draw" : won ? "You win" : "You lose"}</h2>
    <div class="muted">${esc(v.end_reason)} · turn ${v.turn}</div>
    <div class="row"><button id="g-review" class="primary">Review the replay</button><button id="g-new">New game</button><button id="g-board">Look at the board</button></div></div>`;
  b.hidden = false;
  $("#g-review").onclick = () => { b.hidden = true; if (S.saved) openReplayFile(S.saved); };
  $("#g-new").onclick = () => { b.hidden = true; goHome(); };
  $("#g-board").onclick = () => { b.hidden = true; };
}

// ------------------------------------------------------------------------------------------------------------------
// Interaction: highlights and taps
// ------------------------------------------------------------------------------------------------------------------

function optionsForHandCard(d, card) {
  const k = keyOf(card);
  return d.options.map((o, i) => [o, i]).filter(([o]) => o.card !== null && o.card !== undefined && S.inst[o.card] !== undefined && keyOf(o.card) === k);
}
function optionsForSlot(d, uid) {
  const v = S.frame.view, me = v.players[S.seat];
  const isActive = me.active && me.active.uid === uid;
  return d.options.map((o, i) => [o, i]).filter(([o]) =>
    (o.kind === "ability" && o.target === uid) || (isActive && (o.kind === "attack" || o.kind === "retreat")));
}

function applyHighlights() {
  document.querySelectorAll(".playable,.target,.picked,.selected").forEach((e) => e.classList.remove("playable", "target", "picked", "selected"));
  const d = myDecision();
  if (!d) return;
  if (d.context === "MAIN") {
    document.querySelectorAll("#hand .card[data-card]").forEach((el) => {
      if (optionsForHandCard(d, +el.dataset.card).length) el.classList.add("playable");
    });
    document.querySelectorAll(".card[data-uid]").forEach((el) => {
      if (+el.dataset.owner === S.seat && optionsForSlot(d, +el.dataset.uid).length) el.classList.add("playable");
    });
    if (S.sel?.type === "hand") {
      const sel = document.querySelector(`#hand .card[data-card="${S.sel.card}"]`);
      if (sel) sel.classList.add("selected");
      for (const [o] of optionsForHandCard(d, S.sel.card)) {
        if (o.target !== null) document.querySelector(`.card[data-uid="${o.target}"]`)?.classList.add("target");
      }
    }
    return;
  }
  // Other decisions: options that are on the board can be tapped there too.
  d.options.forEach((o, i) => {
    let el = null;
    if (o.target !== null) el = document.querySelector(`.card[data-uid="${o.target}"]`);
    else if (o.card !== null) el = document.querySelector(`#hand .card[data-card="${o.card}"]`) || document.querySelector(`.card[data-card="${o.card}"]:not(.tile .card)`);
    if (el) el.classList.add(S.picks.includes(i) ? "picked" : "target");
  });
}

function onBoardClick(ev) {
  const cardEl_ = ev.target.closest(".card");
  if (!cardEl_ || !$("#board").contains(cardEl_)) return;
  if (cardEl_.classList.contains("back")) return;
  const d = myDecision();
  const uid = cardEl_.dataset.uid ? +cardEl_.dataset.uid : null;
  const card = cardEl_.dataset.card ? +cardEl_.dataset.card : null;
  const inHand = !!cardEl_.closest("#hand");
  if (d && d.context !== "MAIN") {
    const i = d.options.findIndex((o) => (uid !== null && o.target === uid) || (uid === null && card !== null && o.card === card));
    if (i >= 0) { togglePick(d, i); return; }
    openDetail(card, uid);
    return;
  }
  if (d && d.context === "MAIN") {
    if (S.sel?.type === "hand" && uid !== null) {
      const hit = optionsForHandCard(d, S.sel.card).find(([o]) => o.target === uid);
      if (hit) { submit([hit[1]]); return; }
    }
    if (inHand) {
      S.sel = { type: "hand", card };
      applyHighlights();
      openCardActions(d, card, null);
      return;
    }
    if (uid !== null && +cardEl_.dataset.owner === S.seat) {
      S.sel = null; applyHighlights();
      openCardActions(d, card, uid);
      return;
    }
  }
  S.sel = null; applyHighlights();
  openDetail(card, uid);
}

function togglePick(d, i) {
  if (d.repeat) { S.picks.push(i); }
  else if (d.max === 1) { if (d.min <= 1) { submit([i]); return; } }
  else {
    const at = S.picks.indexOf(i);
    if (at >= 0) S.picks.splice(at, 1);
    else if (S.picks.length < d.max) S.picks.push(i);
  }
  openDecision(d);
  applyHighlights();
}

// ------------------------------------------------------------------------------------------------------------------
// Sheets: decisions, card actions, details, zones
// ------------------------------------------------------------------------------------------------------------------

function openSheet(title, body, kind) {
  $("#sheet-title").textContent = title;
  const b = $("#sheet-body"); b.innerHTML = ""; b.appendChild(body);
  $("#sheet").hidden = false; $("#sheet-restore").hidden = true;
  S.sheetKind = kind;
}
function closeSheet() { $("#sheet").hidden = true; $("#sheet-restore").hidden = true; S.sheetKind = null; }

function slotOf(uid) {
  for (const p of S.frame.view.players) for (const s of [p.active, ...p.bench]) if (s && s.uid === uid) return [p, s];
  return [null, null];
}

function detailHtml(card, uid) {
  const c = defOf(card);
  const [p, s] = uid !== null && uid !== undefined ? slotOf(uid) : [null, null];
  const lines = [];
  if (c.supertype === "Pokémon" || c.hp) {
    lines.push(`<div class="line">${esc((c.subtypes || []).join(" · "))}${c.evolves_from ? ` · evolves from ${esc(c.evolves_from)}` : ""}</div>`);
    lines.push(`<div class="line">HP ${s ? `${s.hp_left} / ${s.hp}` : c.hp} · ${(c.types || []).map(pip).join("")}
      ${c.weaknesses?.length ? ` · weak ${c.weaknesses.map(pip).join("")} ×2` : ""}${c.resistances?.length ? ` · resist ${c.resistances.map(pip).join("")} −30` : ""}
      · retreat ${s ? s.retreat : c.retreat}</div>`);
    if (c.ex || c.mega) lines.push(`<div class="line">Gives ${c.prize_value} Prize cards when Knocked Out</div>`);
    for (const a of c.abilities || []) lines.push(`<div class="atkrow"><b>Ability: ${esc(a.name)}</b><div class="t">${esc(a.text)}</div></div>`);
    for (const a of c.attacks || []) {
      lines.push(`<div class="atkrow"><span class="costs">${a.cost.map(pip).join("")}</span><b>${esc(a.name)}</b> ${a.damage ? `<b>${a.damage}</b>` : ""}
        ${a.text ? `<div class="t">${esc(a.text)}</div>` : ""}</div>`);
    }
  } else {
    lines.push(`<div class="line">${esc(c.supertype)}${c.kind ? " · " + esc(c.kind) : ""}${c.ace_spec ? " · ACE SPEC" : ""}</div>`);
  }
  for (const r of c.rules || []) lines.push(`<div class="atkrow t muted">${esc(r)}</div>`);
  if (s) {
    lines.push(`<div class="section-title">In play</div>`);
    if (s.cards.length > 1) lines.push(`<div class="line">Evolution: ${s.cards.map((x) => esc(defOf(x).name)).join(" → ")}</div>`);
    lines.push(`<div class="line">Damage ${s.damage}${s.special ? ` · ${esc(s.special)}` : ""}${s.poisoned ? " · poisoned" : ""}${s.burned ? " · burned" : ""}</div>`);
    if (s.energy.length) lines.push(`<div class="line">Energy: ${s.energy.map((e) => esc(defOf(e).name)).join(", ")}</div>`);
    if (s.tool !== null) lines.push(`<div class="line">Tool: ${esc(defOf(s.tool).name)}</div>`);
    if (s.new) lines.push(`<div class="line">Came into play or evolved this turn</div>`);
  }
  return `<div class="detail"><div class="cardslot"></div><div class="txt"><h3>${esc(c.name)}</h3>${lines.join("")}
    <div class="muted" style="font-size:11px;margin-top:8px">${esc(c.key)}</div></div></div>`;
}

function detailNode(card, uid) {
  const n = h(`<div>${detailHtml(card, uid)}</div>`);
  const ce = cardEl(card); ce.style.cursor = "default";
  $(".cardslot", n).appendChild(ce);
  return n;
}

function openDetail(card, uid) {
  if (card === null || card === undefined) return;
  openSheet(defOf(card).name, detailNode(card, uid), "detail");
}

function optionButtons(list) {
  const box = h(`<div class="opts"></div>`);
  for (const [o, i] of list) {
    const b = h(`<button class="${o.kind === "end" ? "end" : ""}">${esc(o.label)}</button>`);
    b.onclick = () => submit([i]);
    box.appendChild(b);
  }
  return box;
}

function openCardActions(d, card, uid) {
  const list = uid === null ? optionsForHandCard(d, card) : optionsForSlot(d, uid);
  const body = h(`<div></div>`);
  if (list.length) {
    const hint = list.some(([o]) => o.target !== null) && uid === null ? `<div class="muted">Tap a highlighted Pokémon, or pick below.</div>` : "";
    body.appendChild(h(`<div>${hint}</div>`));
    body.appendChild(optionButtons(list));
  } else if (uid === null) {
    body.appendChild(h(`<div class="muted">Nothing to do with this card right now.</div>`));
  }
  // unusable attacks, with why
  if (uid !== null) {
    const v = S.frame.view, me = v.players[S.seat];
    if (me.active && me.active.uid === uid) {
      const c = defOf(card);
      const can = new Set(list.filter(([o]) => o.kind === "attack").map(([o]) => o.value));
      const no = (c.attacks || []).map((a, i) => [a, i]).filter(([, i]) => !can.has(i));
      if (no.length) {
        const why = v.turn === 1 ? "no attacks on the first turn" : me.active.special === "asleep" || me.active.special === "paralyzed" ? `${me.active.special}` : "not enough Energy or blocked";
        body.appendChild(h(`<div class="muted">${no.map(([a]) => esc(a.name)).join(", ")}: ${esc(why)}</div>`));
      }
    }
  }
  // Keep the sheet short when there is something to do, so the highlighted targets on the board stay visible.
  if (!list.length || sidePanel()) body.appendChild(detailNode(card, uid));
  else {
    const more = h(`<button class="small">Card details</button>`);
    more.onclick = () => { more.replaceWith(detailNode(card, uid)); };
    body.appendChild(more);
  }
  openSheet(defOf(card).name, body, "actions");
}

const sidePanel = () => window.matchMedia("(min-width: 1100px) and (orientation: landscape)").matches;

function openActions() {
  const d = myDecision();
  if (!d) return;
  openSheet("All legal actions", optionButtons(d.options.map((o, i) => [o, i])), "actions");
}

function openDecision(d) {
  const body = h(`<div><div class="prompt">${esc(d.prompt)}<span class="ctx">${esc(d.context)}</span></div></div>`);
  const pickedCount = S.picks.length;
  const need = d.min === d.max ? `${d.min}` : `${d.min}–${d.max}`;
  const anyCards = d.options.some((o) => o.card !== null && o.kind === "card");
  if (d.repeat) {
    const box = h(`<div></div>`);
    d.options.forEach((o, i) => {
      const n = S.picks.filter((x) => x === i).length;
      const row = h(`<div class="stepper"><button>−</button><span class="n">${n}</span><button>+</button><span>${esc(o.label)}</span></div>`);
      const [minus, plus] = row.querySelectorAll("button");
      minus.disabled = n === 0; plus.disabled = S.picks.length >= d.max;
      minus.onclick = () => { S.picks.splice(S.picks.lastIndexOf(i), 1); openDecision(d); applyHighlights(); };
      plus.onclick = () => { S.picks.push(i); openDecision(d); applyHighlights(); };
      box.appendChild(row);
    });
    body.appendChild(box);
  } else if (anyCards) {
    const tiles = h(`<div class="tiles"></div>`);
    const order = d.options.map((o, i) => [o, i]).sort((a, b) => a[0].label.localeCompare(b[0].label));
    order.forEach(([o, i]) => {
      const t = h(`<div class="tile"></div>`);
      const ce = cardEl(o.card, S.picks.includes(i) ? "picked" : "");
      ce.onclick = () => togglePick(d, i);
      t.appendChild(ce);
      t.appendChild(h(`<span>${esc(o.label)}</span>`));
      tiles.appendChild(t);
    });
    body.appendChild(tiles);
  } else {
    const box = h(`<div class="opts"></div>`);
    d.options.forEach((o, i) => {
      const b = h(`<button>${S.picks.includes(i) ? "✓ " : ""}${esc(o.label)}</button>`);
      b.onclick = () => togglePick(d, i);
      box.appendChild(b);
    });
    body.appendChild(box);
  }
  const single = !d.repeat && d.max === 1 && d.min <= 1;
  if (!single || d.min === 0) {
    const row = h(`<div class="confirm-row"><span class="count">${single ? "" : `Picked ${pickedCount} (need ${need})`}</span></div>`);
    if (!single) {
      const clr = h(`<button>Clear</button>`); clr.onclick = () => { S.picks = []; openDecision(d); applyHighlights(); };
      row.appendChild(clr);
    }
    const ok = h(`<button class="primary">${single ? "Choose none" : "Confirm"}</button>`);
    ok.disabled = !single && !(pickedCount >= d.min && pickedCount <= d.max);
    ok.onclick = () => submit(single ? [] : S.picks.slice());
    row.appendChild(ok);
    body.appendChild(row);
  }
  if (d.source !== null && d.source !== undefined) body.appendChild(h(`<div class="muted" style="margin-top:6px">From: ${esc(defOf(d.source).name)}</div>`));
  openSheet(d.context === "SETUP_ACTIVE" ? "Setup" : "Your choice", body, "decision");
}

function openZone(title, ids, hiddenCount) {
  const body = h(`<div></div>`);
  if (ids === null || ids === undefined) {
    body.appendChild(h(`<div class="muted">${hiddenCount ?? 0} face-down card${hiddenCount === 1 ? "" : "s"}.</div>`));
  } else if (!ids.length) {
    body.appendChild(h(`<div class="muted">Empty.</div>`));
  } else {
    const tiles = h(`<div class="tiles"></div>`);
    [...ids].reverse().forEach((c) => {
      const t = h(`<div class="tile"></div>`);
      const ce = cardEl(c); ce.onclick = () => openDetail(c);
      t.appendChild(ce); tiles.appendChild(t);
    });
    body.appendChild(tiles);
  }
  openSheet(title, body, "zone");
}

// ------------------------------------------------------------------------------------------------------------------
// Log and toast
// ------------------------------------------------------------------------------------------------------------------

function appendLog(events, f) {
  const ol = $("#log-list");
  for (const e of events) {
    const li = document.createElement("li");
    li.textContent = e.text;
    li.className = `${e.kind === "turn" ? "turn" : ""} ${e.kind === "ko" || e.kind === "end" ? e.kind : ""} ${e.player === 0 || e.player === 1 ? "p" + e.player : ""}`;
    li.dataset.f = f;
    ol.appendChild(li);
  }
  if (S.mode === "play") ol.scrollTop = ol.scrollHeight;
}

let toastTimer = null;
function toast(msg, ms = 1600) {
  const t = $("#toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), ms);
}

// ------------------------------------------------------------------------------------------------------------------
// Replay viewer
// ------------------------------------------------------------------------------------------------------------------

async function openReplay(r) {
  await enterGame("replay", r);
  S.rep = r; S.pos = 0; S.viewer = null; S.bottom = 0;
  r.frames.forEach((f, i) => appendLog(f.events, i));
  if (r.problems?.length) toast("Replay doesn't match the current engine: " + r.problems.join("; "), 6000);
  seek(0);
}

function seek(i, animate = false) {
  const n = S.rep.frames.length;
  S.pos = Math.max(0, Math.min(n - 1, i));
  if (!animate) S.prevDmg = {};
  render(S.rep.frames[S.pos], animate);
  document.querySelectorAll("#log-list li").forEach((li) => {
    const f = +li.dataset.f;
    li.classList.toggle("future", f > S.pos);
    li.classList.toggle("now", f === S.pos);
  });
  const now = document.querySelector("#log-list li.now") || [...document.querySelectorAll("#log-list li:not(.future)")].pop();
  if (now) now.scrollIntoView({ block: "nearest" });
  if (S.pos === n - 1) stopPlaying();
}

function turnStart(dir) {
  const fr = S.rep.frames;
  let i = S.pos;
  const t = fr[i].turn;
  if (dir > 0) { while (i < fr.length - 1 && fr[i].turn === t) i++; }
  else {
    while (i > 0 && fr[i - 1].turn === t) i--;
    if (i === S.pos && i > 0) { const t2 = fr[i - 1].turn; i--; while (i > 0 && fr[i - 1].turn === t2) i--; }
  }
  seek(i);
}

function stopPlaying() { S.playing = false; clearTimeout(S.timer); }
function playLoop() {
  if (!S.playing) return;
  if (S.pos >= S.rep.frames.length - 1) { stopPlaying(); renderControls(); return; }
  seek(S.pos + 1, true);
  S.timer = setTimeout(playLoop, S.speed);
}

function renderTransport(el) {
  const fr = S.rep.frames, f = fr[S.pos], next = fr[S.pos + 1];
  const box = h(`<div class="transport">
    <button data-a="pt" title="Previous turn">⏮</button><button data-a="ps" title="Step back (←)">◀</button>
    <button data-a="pl" class="primary" title="Play / pause (space)">${S.playing ? "⏸" : "▶"}</button>
    <button data-a="ns" title="Step forward (→)">▶|</button><button data-a="nt" title="Next turn">⏭</button>
    <span class="pos">${S.pos + 1} / ${fr.length}</span>
    <input type="range" min="0" max="${fr.length - 1}" value="${S.pos}">
    <select data-a="speed" title="Playback speed"><option value="1200">slow</option><option value="650">normal</option><option value="250">fast</option></select>
    <select data-a="view" title="Whose hidden cards to show"><option value="all">show all cards</option>
      <option value="0">${esc(S.names[0].split(" (")[0])}'s view</option><option value="1">${esc(S.names[1].split(" (")[0])}'s view</option></select>
    <button data-a="flip" title="Swap sides">⇅</button>
    ${S.watchId ? '<button data-a="save" title="Save to replays/">Save</button>' : ""}
  </div>`);
  const chosen = next && next.chose.length ? `${esc(S.names[next.by].split(" (")[0])} chooses: ${next.asked ? esc(next.asked) + " → " : ""}${esc(next.chose.join(", "))}` : f.view.done ? "Game over" : "";
  el.appendChild(h(`<div class="chosen">${chosen}</div>`));
  el.appendChild(box);
  $("[data-a=speed]", box).value = String([1200, 650, 250].includes(S.speed) ? S.speed : 650);
  $("[data-a=view]", box).value = S.viewer === null ? "all" : String(S.viewer);
  box.onclick = async (e) => {
    const a = e.target.closest("button")?.dataset.a;
    if (!a) return;
    if (a === "pt") turnStart(-1);
    else if (a === "nt") turnStart(1);
    else if (a === "ps") { stopPlaying(); seek(S.pos - 1); }
    else if (a === "ns") { stopPlaying(); seek(S.pos + 1, true); }
    else if (a === "pl") { S.playing = !S.playing; if (S.playing) playLoop(); else stopPlaying(); renderControls(); }
    else if (a === "flip") { S.bottom = 1 - S.bottom; seek(S.pos); }
    else if (a === "save") { try { toast("Saved as " + (await api("POST", `/api/watch/${S.watchId}/save`)).file, 2500); } catch (er) { toast(er.message); } }
  };
  $("input[type=range]", box).oninput = (e) => { stopPlaying(); seek(+e.target.value); };
  $("[data-a=speed]", box).onchange = (e) => { S.speed = +e.target.value; };
  $("[data-a=view]", box).onchange = (e) => { S.viewer = e.target.value === "all" ? null : +e.target.value; if (S.viewer !== null) S.bottom = S.viewer; seek(S.pos); };
}

// ------------------------------------------------------------------------------------------------------------------
// Sizing: card width from the viewport, so nothing is laid out in fixed pixels
// ------------------------------------------------------------------------------------------------------------------

function sizeBoard() {
  const board = $("#board");
  const W = board.clientWidth, H = board.clientHeight;
  if (!W || !H) return;
  const portrait = window.innerHeight > window.innerWidth;
  const stack = 1.4 * (2 + 2 * 0.78 + 0.8); // two actives, two benches, the hand (in card widths)
  let cw;
  if (portrait) {
    const fixed = 2 * 28 + 44 + 56 + 34;
    cw = Math.min((H - fixed) / stack, (W - 16 - 4 * 6) / (5 * 0.78));
  } else {
    const fixed = 2 * 28 + 44 + 40;
    cw = Math.min((H - fixed) / stack, (W - 80) / (0.78 * 6.9));
  }
  document.documentElement.style.setProperty("--cw", `${Math.max(44, Math.min(200, Math.floor(cw)))}px`);
}

// ------------------------------------------------------------------------------------------------------------------
// Wiring
// ------------------------------------------------------------------------------------------------------------------

window.addEventListener("resize", () => { sizeBoard(); if (S.frame) fitBoard(); });
$("#board").addEventListener("click", onBoardClick);
$("#p-start").onclick = startPlay;
$("#d-save").onclick = addDeck;
$("#d-restore").onclick = async () => {
  if (!confirm("Add the built-in decks and sample games back? Your own decks and replays stay.")) return;
  await window.tcgsimRestoreBuiltins(); S.cardsTried = false; loadHome();
};
$("#r-import").onchange = async (e) => {
  for (const f of e.target.files) {
    try { await api("POST", "/api/replays", { text: await f.text(), name: f.name }); } catch (er) { alert(`${f.name}: ${er.message}`); }
  }
  e.target.value = ""; loadReplays();
};
$("#p-resume").onclick = () => resumeGame();
$("#w-start").onclick = startWatch;
$("#r-refresh").onclick = loadReplays;
$("#b-home").onclick = goHome;
$("#b-log").onclick = () => $("#log").classList.toggle("open");
$("#b-log-close").onclick = () => $("#log").classList.remove("open");
$("#sheet-close").onclick = () => { closeSheet(); S.sel = null; applyHighlights(); };
$("#sheet-min").onclick = () => { $("#sheet").hidden = true; $("#sheet-restore").hidden = false; };
$("#sheet-restore").onclick = () => { $("#sheet").hidden = false; $("#sheet-restore").hidden = true; };
$("#log-list").addEventListener("click", (e) => {
  const li = e.target.closest("li");
  if (li && S.mode === "replay") { stopPlaying(); seek(+li.dataset.f); renderControls(); }
});
document.addEventListener("keydown", (e) => {
  if (S.mode !== "replay" || $("#game").hidden || e.target.matches("input,select")) return;
  if (e.key === "ArrowRight") { stopPlaying(); seek(S.pos + 1, true); }
  else if (e.key === "ArrowLeft") { stopPlaying(); seek(S.pos - 1); }
  else if (e.key === " ") { e.preventDefault(); S.playing = !S.playing; if (S.playing) playLoop(); else stopPlaying(); renderControls(); }
});

(window.tcgsimReady || Promise.resolve()).then(loadHome).catch((e) => { document.body.insertAdjacentHTML("afterbegin", `<p style="color:#f88;padding:10px">${esc(e.message)}</p>`); });
