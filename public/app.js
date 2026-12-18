"use strict";
// Mandate front end. Vanilla JS. All LLM text goes through textContent or esc() before innerHTML.

const $ = (id) => document.getElementById(id);
const STAT_KEYS = ["approval", "stability", "economy", "security", "diplomacy"];
const CONTROL_COLOR = { government: "#3fb8a8", contested: "#e8a33d", rebel: "#e0605a", foreign: "#6f8fb8" };

const S = {
  state: null,          // current WorldState
  delta: null,          // last-turn stat deltas
  openChat: null,       // character id with open drawer
  selRegion: null,
  logFilter: "all",
  seen: {},             // characterId -> turn when its messages were seen
  busy: false,
  timer: null,
  draft: "",            // orders draft, survives re-renders
  advDraft: "",         // advisor question draft
};

// ---------- helpers ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "text") el.textContent = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
const clamp = (n, a, b) => Math.max(a, Math.min(b, Number(n) || 0));
const fmt = (n) => (Math.round(Number(n) * 10) / 10).toString();

// Markdown subset: escape first, then structure. Output is safe for innerHTML.
function inline(s) {
  return s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/(^|[^*])\*(?!\s)([^*]+?)\*(?!\*)/g, "$1<em>$2</em>");
}
function renderMarkdown(src) {
  const blocks = esc(src).replace(/\r\n?/g, "\n").split(/\n{2,}/);
  return blocks.map((b) => {
    const lines = b.split("\n").filter((l) => l.trim() !== "");
    if (!lines.length) return "";
    if (lines.every((l) => /^\s*[-*] /.test(l))) {
      return "<ul>" + lines.map((l) => "<li>" + inline(l.replace(/^\s*[-*] /, "")) + "</li>").join("") + "</ul>";
    }
    return "<p>" + lines.map((l) => inline(l.trim())).join("<br>") + "</p>";
  }).join("");
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

function showError(msg) { $("banner-text").textContent = msg; $("banner").hidden = false; }
function hideError() { $("banner").hidden = true; }
$("banner-close").addEventListener("click", hideError);

// Run a slow call under the busy overlay. Returns result or undefined on error.
async function withBusy(label, fn) {
  if (S.busy) return;
  S.busy = true; hideError();
  const t0 = Date.now();
  const tick = () => { $("busy-text").textContent = `${label}… ${Math.floor((Date.now() - t0) / 1000)}s`; };
  tick(); S.timer = setInterval(tick, 500);
  $("busy").hidden = false;
  document.querySelectorAll("button, input, select, textarea").forEach((e) => { e.dataset.wasDisabled = e.disabled ? "1" : ""; e.disabled = true; });
  try { return await fn(); }
  catch (e) { showError(e.message || String(e)); }
  finally {
    clearInterval(S.timer); S.busy = false; $("busy").hidden = true;
    document.querySelectorAll("button, input, select, textarea").forEach((e) => { if (!e.dataset.wasDisabled) e.disabled = false; });
  }
}

// ---------- routing ----------
window.addEventListener("hashchange", route);
async function route() {
  const m = location.hash.match(/^#\/play\/([\w-]+)/);
  closeDrawer();
  if (m) {
    if (!S.state || S.state.id !== m[1]) {
      S.state = null; S.delta = null; S.selRegion = null; S.seen = {}; S.draft = ""; S.advDraft = "";
      const st = await withBusy("Loading", () => api("GET", `/api/saves/${m[1]}`));
      if (!st) { location.hash = "#/"; return; }
      S.state = st;
    }
    renderPlay();
  } else {
    S.state = null;
    renderHome();
  }
}

// ---------- home ----------
async function renderHome() {
  $("topinfo").replaceChildren();
  const app = $("app");
  app.replaceChildren(h("p", { class: "dim" }, "Loading…"));
  let saves = [], settings = null;
  try { [saves, settings] = await Promise.all([api("GET", "/api/saves"), api("GET", "/api/settings")]); }
  catch (e) { showError(e.message); app.replaceChildren(); return; }

  const tbody = h("tbody");
  for (const s of saves) {
    tbody.append(h("tr", {},
      h("td", {}, h("b", {}, s.country), h("div", { class: "dim" }, s.playerTitle)),
      h("td", { class: "num" }, s.turn),
      h("td", { class: "num" }, s.date),
      h("td", { class: "num dim" }, new Date(s.updatedAt).toLocaleString()),
      h("td", { class: "act" },
        h("button", { onclick: () => { location.hash = `#/play/${s.id}`; } }, "Continue"),
        h("button", { class: "danger", onclick: async () => {
          if (!confirm(`Delete the ${s.country} save (turn ${s.turn})? This cannot be undone.`)) return;
          try { await api("DELETE", `/api/saves/${s.id}`); renderHome(); } catch (e) { showError(e.message); }
        } }, "Delete"))));
  }
  const savesCard = h("section", { class: "card saves" }, h("h2", {}, "Saved games"),
    saves.length
      ? h("table", {}, h("thead", {}, h("tr", {}, ["Country / title", "Turn", "Date", "Updated", ""].map((t) => h("th", {}, t)))), tbody)
      : h("p", { class: "dim" }, "No saves yet. Start a new game."));

  const country = h("input", { type: "text", maxlength: "60", required: true, placeholder: "France" });
  const diff = h("select", {}, ["easy", "normal", "hard"].map((d) => h("option", { value: d, selected: d === "normal" }, d)));
  const newForm = h("form", { class: "card", onsubmit: async (ev) => {
    ev.preventDefault();
    const c = country.value.trim(); if (!c) return;
    const st = await withBusy("The world is being drawn", () => api("POST", "/api/saves", { country: c, difficulty: diff.value }));
    if (st) { S.state = st; S.delta = null; location.hash = `#/play/${st.id}`; }
  } }, h("h2", {}, "New game"),
    h("label", {}, "Country"), country,
    h("label", {}, "Difficulty"), diff,
    h("p", { class: "dim" }, "Generating a world takes up to a minute or so."),
    h("button", { class: "primary", type: "submit" }, "Begin mandate"));

  const eng = h("select", {}, ["claude", "codex"].map((d) => h("option", { value: d, selected: d === settings.engine }, d)));
  const cm = h("select", {}, ["sonnet", "opus", "haiku"].map((d) => h("option", { value: d, selected: d === settings.claudeModel }, d)));
  const xm = h("input", { type: "text", value: settings.codexModel || "", placeholder: "blank = CLI default" });
  const setForm = h("form", { class: "card", onsubmit: async (ev) => {
    ev.preventDefault();
    try {
      await api("PUT", "/api/settings", { engine: eng.value, claudeModel: cm.value, codexModel: xm.value.trim() });
      hideError(); status.textContent = "Saved.";
    } catch (e) { showError(e.message); status.textContent = ""; }
  } }, h("h2", {}, "Settings"),
    h("label", {}, "Engine"), eng,
    h("label", {}, "Claude model"), cm,
    h("label", {}, "Codex model"), xm,
    h("p", {}, h("button", { type: "submit" }, "Save settings"), " "));
  const status = h("span", { class: "dim" }); setForm.lastChild.append(status);

  app.replaceChildren(h("div", { class: "home" },
    h("div", { class: "hero" }, h("h1", {}, "Mandate"), h("p", { class: "dim" }, "One month per turn. Lead a nation as it is today.")),
    savesCard, newForm, setForm));
}

// ---------- play ----------
function bar(value, cls) {
  return h("div", { class: "bar " + (cls || "") }, h("i", { style: `width:${clamp(value, 0, 100)}%` }));
}
function levelClass(v) { return v < 25 ? "bad" : v < 45 ? "warn" : ""; }
function deltaEl(d, digits = 0) {
  if (d == null) return null;
  if (d === 0) return h("span", { class: "delta flat" }, "–");
  const s = digits ? Math.abs(d).toFixed(digits).replace(/\.0+$/, "") : String(Math.abs(Math.round(d)));
  return h("span", { class: "delta " + (d > 0 ? "up" : "down") }, (d > 0 ? "▲ " : "▼ ") + s);
}
function section(title, ...kids) { return h("section", { class: "card" }, h("h2", {}, title), ...kids); }

function renderPlay() {
  const st = S.state; if (!st) return;
  $("topinfo").replaceChildren(
    h("span", {}, h("b", {}, st.playerTitle)), h("span", {}, "Turn ", h("b", {}, st.turn)),
    h("span", {}, st.date), h("span", {}, st.difficulty));

  // left
  const stats = section("Nation", ...STAT_KEYS.map((k) => h("div", { class: "stat" },
    h("div", { class: "row" }, h("span", {}, k), h("span", {}, h("span", { class: "val" }, fmt(st.stats[k])), deltaEl(S.delta && S.delta[k]))),
    bar(st.stats[k], levelClass(st.stats[k])))),
    h("div", { class: "stat" }, h("div", { class: "row" }, h("span", {}, "treasury (bn)"),
      h("span", {}, deltaEl(S.delta && S.delta.treasury, 1))),
      h("div", { class: "treasury" + (st.stats.treasury < 0 ? " neg" : "") }, fmt(st.stats.treasury))));
  const factions = section("Factions", st.factions.length ? st.factions.map((f) => h("div", { class: "item", title: f.agenda },
    h("div", { class: "head" }, h("span", { class: "name" }, f.name), h("span", { class: "tag " + f.stance }, f.stance)),
    bar(f.influence), h("div", { class: "sub" }, f.agenda))) : h("p", { class: "dim" }, "None."));
  const relations = section("Foreign relations", st.relations.map((r) => h("div", { class: "item" },
    h("div", { class: "head" }, h("span", { class: "name" }, r.country), h("span", {},
      h("span", { class: "mono dim" }, (r.score > 0 ? "+" : "") + Math.round(r.score) + " "), h("span", { class: "tag " + r.status }, r.status))),
    relBar(r.score))));
  const left = h("div", { class: "col" }, stats, factions, relations);

  // centre
  const centre = h("div", { class: "col" }, mapSection(st), narrativeSection(st), advisorSection(st), ordersSection(st));

  // right
  const threads = [...st.threads].sort((a, b) => (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1));
  const cast = section("Cast", st.cast.map((c) => {
    const unread = hasNewMessage(st, c.id);
    return h("button", { class: "cast-item", type: "button", onclick: () => openChat(c.id) },
      h("div", { class: "head" }, h("span", { class: "name" }, c.name, unread ? h("span", { class: "badge" }, "new") : null),
        h("span", { class: "mono dim" }, Math.round(c.loyalty))),
      h("div", { class: "sub" }, c.role + " · " + c.mood), bar(c.loyalty, levelClass(c.loyalty)));
  }));
  const thr = section("Storylines", threads.length ? threads.map((t) => h("div", { class: "item" },
    h("div", { class: "head" }, h("span", { class: "name" }, t.title), h("span", { class: "tag " + t.status }, t.status)),
    h("div", { class: "sub" }, t.summary))) : h("p", { class: "dim" }, "None."));
  const right = h("div", { class: "col" }, cast, thr);

  $("app").replaceChildren(h("div", { class: "play" }, left, centre, right, logSection(st)));
  if ($("orders")) $("orders").value = S.draft;
  if (S.openChat) renderDrawer();
  if (st.gameOver && st.gameOver.over) showGameOver(st.gameOver.reason);
}

function relBar(score) {
  const s = clamp(score, -100, 100);
  const w = Math.abs(s) / 2;
  const left = s >= 0 ? 50 : 50 - w;
  const col = s >= 0 ? "var(--teal)" : "var(--red)";
  return h("div", { class: "bar center" }, h("i", { style: `left:${left}%;width:${w}%;background:${col}` }));
}

function hasNewMessage(st, id) {
  if (S.seen[id] === st.turn) return false;
  const chat = st.chats && st.chats[id];
  if (!chat || !chat.length) return false;
  const last = chat[chat.length - 1];
  return last.from === "character" && last.turn === st.turn;
}

// Label de-overlap. Each label starts under its dot; if that spot collides with a placed label or any dot,
// candidate positions are tried in widening rings around the dot (below first), inside the 100x100 viewBox,
// and the first free one wins (least-overlap fallback). A thin leader line ties a far label to its dot.
// (A pure push-apart relaxation oscillated on dense corners, so this is a greedy ring search instead.)
const LABEL_CHAR_W = 1.62, LABEL_H = 3.4, DOT_R = 3.8, LABEL_PAD = 0.5;
function layoutLabels(regions) {
  const dots = regions.map((r) => ({ cx: clamp(r.x, 0, 100), cy: clamp(r.y, 0, 100) }));
  const placed = [];
  const out = [];
  const overlap = (a, b, pad) => {
    const ox = (a.w + b.w) / 2 + pad - Math.abs(a.x - b.x), oy = (LABEL_H + b.h) / 2 + pad - Math.abs(a.y - b.y);
    return ox > 0 && oy > 0 ? Math.min(ox, oy) : 0;
  };
  const cost = (c) => {
    let k = 0;
    for (const p of placed) k += overlap(c, p, LABEL_PAD) * 10;
    for (const d of dots) k += overlap(c, { x: d.cx, y: d.cy, w: 2 * DOT_R, h: 2 * DOT_R }, 0);
    return k;
  };
  regions.forEach((r, i) => {
    const { cx, cy } = dots[i];
    const w = Math.min(60, String(r.name).length * LABEL_CHAR_W + 1);
    const fit = (x, y) => ({ x: Math.max(w / 2 + 0.5, Math.min(100 - w / 2 - 0.5, x)), y: Math.max(LABEL_H / 2 + 0.5, Math.min(100 - LABEL_H / 2 - 0.5, y)), w, h: LABEL_H });
    let best = null, bestCost = Infinity;
    const home = fit(cx, cy + 7.2 > 97 ? cy - 7.2 : cy + 7.2);
    const tryAt = (c) => { const k = cost(c); if (k < bestCost) { best = c; bestCost = k; } return k === 0; };
    let done = tryAt(home);
    for (let rad = 7.5; !done && rad <= 75; rad += 2.5) {
      for (let step = 0; !done && step < 24; step++) {
        // start straight below, then alternate right/left around the circle
        const ang = Math.PI / 2 + (step % 2 ? 1 : -1) * Math.ceil(step / 2) * (Math.PI / 12);
        done = tryAt(fit(cx + Math.cos(ang) * rad * 1.6, cy + Math.sin(ang) * rad));
      }
    }
    placed.push(best);
    out.push({ cx, cy, w, x: best.x, y: best.y });
  });
  return out;
}

function mapSection(st) {
  const svgNS = "http://www.w3.org/2000/svg";
  const mk = (tag, attrs, text) => { const e = document.createElementNS(svgNS, tag); for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v); if (text != null) e.textContent = text; return e; };
  const svg = mk("svg", { viewBox: "0 0 100 100", class: "map", role: "img", "aria-label": "Regions map" });
  const note = h("div", { class: "regnote" });
  const showNote = (r) => {
    note.replaceChildren(r ? h("div", {}, h("h3", {}, r.name), h("p", {}, h("span", { class: "tag " + r.control }, r.control), " ",
      h("span", { class: "mono dim" }, "unrest " + Math.round(r.unrest))), h("p", {}, r.note)) : h("p", { class: "dim" }, "Select a region."));
  };
  const labels = layoutLabels(st.regions);
  st.regions.forEach((r, idx) => {
    const lb = labels[idx];
    const g = mk("g", { class: "reg" + (S.selRegion === r.id ? " sel" : ""), tabindex: "0" });
    const col = CONTROL_COLOR[r.control] || "#888";
    g.append(mk("title", {}, `${r.name} (${r.control}, unrest ${Math.round(r.unrest)}): ${r.note}`));
    g.append(mk("circle", { cx: clamp(r.x, 0, 100), cy: clamp(r.y, 0, 100), r: 5.2, fill: "none", stroke: "#e0605a", "stroke-width": 1.4, opacity: clamp(r.unrest, 0, 100) / 100 }));
    g.append(mk("circle", { class: "core", cx: clamp(r.x, 0, 100), cy: clamp(r.y, 0, 100), r: 3.4, fill: col, "fill-opacity": 0.85 }));
    // leader line when the label ended up far from its dot
    const nx = Math.max(lb.x - lb.w / 2, Math.min(lb.cx, lb.x + lb.w / 2)), ny = Math.max(lb.y - LABEL_H / 2, Math.min(lb.cy, lb.y + LABEL_H / 2));
    if (Math.hypot(nx - lb.cx, ny - lb.cy) > 6.5) g.append(mk("line", { class: "leader", x1: lb.cx, y1: lb.cy, x2: nx, y2: ny }));
    g.append(mk("text", { x: lb.x, y: lb.y, "text-anchor": "middle", "dominant-baseline": "central" }, r.name));
    const pick = () => { S.selRegion = r.id; svg.querySelectorAll(".reg").forEach((e) => e.classList.remove("sel")); g.classList.add("sel"); showNote(r); };
    g.addEventListener("click", pick);
    g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } });
    svg.append(g);
  });
  showNote(st.regions.find((r) => r.id === S.selRegion));
  const legend = h("div", { class: "legend" }, Object.entries(CONTROL_COLOR).map(([k, c]) => h("span", {}, h("i", { style: `background:${c}` }), k)),
    h("span", {}, "ring = unrest"));
  return section("Regions", h("div", { class: "mapwrap" }, h("div", {}, svg, legend), note));
}

function latestTurnEntry(st) {
  for (let i = st.log.length - 1; i >= 0; i--) if (st.log[i].kind === "turn") return st.log[i];
  return null;
}
function narrativeSection(st) {
  const entry = latestTurnEntry(st);
  const box = h("div", { class: "narr" });
  if (entry) box.innerHTML = renderMarkdown(entry.text); // escaped first, see renderMarkdown
  else box.append(h("p", { class: "dim" }, "No turns played yet."));
  const evs = entry ? st.log.filter((l) => l.kind === "event" && l.turn === entry.turn) : [];
  const parts = [box];
  if (evs.length) parts.push(h("div", { class: "events" }, evs.map((e) => h("div", { class: "ev" }, h("b", {}, e.title), h("div", {}, e.text)))));
  return section(entry ? `${entry.title || "Latest report"} · ${entry.date}` : "Briefing", ...parts);
}

function ordersSection(st) {
  const ta = h("textarea", { id: "orders", class: "orders", maxlength: "4000", placeholder: "Write your orders for the coming month…" });
  ta.addEventListener("input", () => { S.draft = ta.value; });
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); endTurn(); } });
  const over = st.gameOver && st.gameOver.over;
  const chips = h("div", { class: "chips" }, (st.suggestions || []).map((s) => h("button", { class: "chip", type: "button", title: s, onclick: () => {
    ta.value = ta.value.trim() ? ta.value.trimEnd() + "\n" + s : s; S.draft = ta.value; ta.focus();
  } }, s)));
  return section("Orders", chips, ta, h("div", { class: "actions" }, h("span", { class: "dim" }, "Ctrl/Cmd+Enter to submit"),
    h("button", { class: "primary", type: "button", disabled: over, onclick: endTurn }, "End turn")));
}

const ADVISOR_ROLE_RE = /chief of staff|cabinet|adviser|advisor/i;
function advisorSection(st) {
  const who = st.cast.find((c) => ADVISOR_ROLE_RE.test(c.role));
  const log = st.advisorLog || [];
  const ta = h("textarea", { id: "advisor-q", class: "advisor-q", maxlength: "2000", rows: "2", placeholder: "Ask your advisor: what are the options, the risks, who will object? No turn passes." });
  ta.addEventListener("input", () => { S.advDraft = ta.value; });
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); askAdvisor(); } });
  ta.value = S.advDraft;
  const hist = h("div", { class: "advisor-log" });
  for (const e of log.slice().reverse()) {
    const ans = h("div", { class: "narr" });
    ans.innerHTML = renderMarkdown(e.answer); // escaped first, see renderMarkdown
    hist.append(h("div", { class: "adv-entry" }, h("div", { class: "adv-q" }, h("small", { class: "dim" }, `T${e.turn} ${e.date}`), " ", e.question), ans));
  }
  return section("Advisor",
    h("div", { class: "sub dim" }, who ? `${who.name}, ${who.role}` : "Your Chief of Staff"),
    ta,
    h("div", { class: "actions" }, h("span", { class: "dim" }, "Time does not advance"), h("button", { class: "primary", type: "button", onclick: askAdvisor }, "Ask")),
    hist);
}

async function askAdvisor() {
  const st = S.state; if (!st || S.busy) return;
  const question = ($("advisor-q") ? $("advisor-q").value : S.advDraft).trim();
  if (!question) return;
  const next = await withBusy("Your advisor is thinking", () => api("POST", `/api/saves/${st.id}/advisor`, { question }));
  if (!next) return;
  S.state = next; S.advDraft = "";
  renderPlay();
}

async function endTurn() {
  const st = S.state; if (!st || S.busy || (st.gameOver && st.gameOver.over)) return;
  const orders = ($("orders") ? $("orders").value : S.draft).trim();
  const prev = { ...st.stats };
  const next = await withBusy("The world is turning", () => api("POST", `/api/saves/${st.id}/turn`, { orders }));
  if (!next) return;
  S.delta = {};
  for (const k of [...STAT_KEYS, "treasury"]) S.delta[k] = next.stats[k] - prev[k];
  S.state = next; S.draft = "";
  renderPlay();
}

function logSection(st) {
  const kinds = ["all", "turn", "event", "message", "system"];
  const list = h("div", { class: "logbox" });
  const fill = () => {
    const items = st.log.filter((l) => S.logFilter === "all" || l.kind === S.logFilter).slice().reverse();
    list.replaceChildren(...(items.length ? items.map((l) => h("div", { class: "le" },
      h("span", { class: "m" }, `T${l.turn} ${l.date}`), h("span", { class: "m k " + l.kind }, l.kind),
      h("span", {}, h("b", {}, l.title), l.title && l.text ? " — " : "", l.text))) : [h("p", { class: "dim" }, "Nothing here.")]));
  };
  const btns = kinds.map((k) => h("button", { type: "button", class: S.logFilter === k ? "on" : "", onclick: () => {
    S.logFilter = k; btns.forEach((b) => b.classList.toggle("on", b.textContent === k)); fill();
  } }, k));
  fill();
  const sec = section("Event log", h("div", { class: "filters" }, btns), list);
  sec.classList.add("log");
  return sec;
}

// ---------- chat drawer ----------
function openChat(id) {
  S.openChat = id; S.seen[id] = S.state.turn;
  renderPlay();
}
function charName(id) { const c = S.state.cast.find((x) => x.id === id); return c ? c.name : id; }
function closeDrawer() { S.openChat = null; $("drawer").hidden = true; $("drawer").replaceChildren(); }
function renderDrawer() {
  const st = S.state, c = st.cast.find((x) => x.id === S.openChat);
  if (!c) return closeDrawer();
  const msgs = h("div", { class: "msgs" }, ((st.chats && st.chats[c.id]) || []).map((m) =>
    h("div", { class: "msg " + m.from }, h("small", {}, (m.from === "player" ? "You" : c.name) + " · turn " + m.turn), m.text)));
  if (!msgs.childNodes.length) msgs.append(h("p", { class: "dim" }, "No messages yet. Time does not advance while you talk."));
  const input = h("input", { type: "text", maxlength: "2000", placeholder: `Message ${c.name}…` });
  const send = async () => {
    const text = input.value.trim(); if (!text) return;
    const next = await withBusy(`${c.name} is replying`, () => api("POST", `/api/saves/${st.id}/chat`, { characterId: c.id, text }));
    if (next) { S.state = next; S.seen[c.id] = next.turn; renderPlay(); }
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); send(); } });
  const d = $("drawer");
  d.replaceChildren(
    h("div", { class: "dh" }, h("div", {}, h("h3", {}, c.name), h("div", { class: "sub dim" }, c.role + " · " + c.mood + " · loyalty " + Math.round(c.loyalty)), h("div", { class: "sub dim" }, c.bio)),
      h("button", { type: "button", onclick: closeDrawer, "aria-label": "Close" }, "×")),
    msgs, h("div", { class: "df" }, input, h("button", { class: "primary", type: "button", onclick: send }, "Send")));
  d.hidden = false;
  msgs.scrollTop = msgs.scrollHeight;
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && S.openChat && !S.busy) closeDrawer(); });

// ---------- game over ----------
function showGameOver(reason) {
  const m = $("modal");
  m.replaceChildren(h("div", { class: "modal" }, h("h1", {}, "Mandate ended"), h("p", {}, reason || "The game is over."),
    h("button", { class: "primary", type: "button", onclick: () => { m.hidden = true; m.replaceChildren(); location.hash = "#/"; } }, "Back to home")));
  m.hidden = false;
}

route();
