"use strict";
// Mandate front end. Vanilla JS. All LLM text goes through textContent or esc() before innerHTML.

const $ = (id) => document.getElementById(id);
const STAT_KEYS = ["approval", "stability", "economy", "security", "diplomacy"];
const CONTROL_COLOR = { government: "#3fb8a8", contested: "#e8a33d", rebel: "#e0605a", foreign: "#6f8fb8" };
const SPANS = [["week", "1 week"], ["fortnight", "2 weeks"], ["month", "1 month"], ["quarter", "3 months"]];
const STATUSES = ["ally", "friendly", "neutral", "tense", "hostile", "war"];
const SEVERITIES = ["minor", "major", "crisis"];
const SEV_COLOR = { minor: "#7fa6d6", major: "#f0b640", crisis: "#ff5a4d" };
const REDUCED = () => !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

function loadSpan() {
  try { const v = localStorage.getItem("mandate.span"); if (SPANS.some(([k]) => k === v)) return v; } catch { /* storage blocked */ }
  return "fortnight";
}

const S = {
  state: null,          // current WorldState
  delta: null,          // last-turn stat deltas
  prevStats: null,      // stats before the last turn (for count-up)
  prevPolls: null,      // party -> pct before the last turn
  openChat: null,       // chat id with open drawer: character id or "dip:<ISO2>"
  selRegion: null,
  selCountry: null,     // ISO2 of the selected country on the world map
  mapTab: "world",
  logFilter: "all",
  seen: {},             // chat id -> turn when its messages were seen
  busy: false,
  timer: null,
  draft: "",            // orders draft, survives re-renders
  advDraft: "",         // advisor question draft
  undo: null,           // {draft}: the orders draft before the last change made from the advisor
  replyTo: null,        // advisor conversation id whose reply box is open
  replyDraft: "",       // text typed in that reply box
  span: loadSpan(),
  typeNarr: false,      // type the narrative in on the next render
  flashAdv: false,      // highlight the newest advisor entry on the next render
  pendingResults: null, // lastElection to show as results night
  pendingToasts: [],
  pickerOpen: false, pickerQ: "",
  tickSig: null,
};
let POST = [];          // hooks run after the play DOM is inserted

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
const signed = (n) => (n > 0 ? "+" : "") + Math.round(n);
const oneOf = (v, list, dflt) => (list.includes(v) ? v : dflt);
const sevOf = (v) => oneOf(v, SEVERITIES, "minor");
const statusOf = (v) => oneOf(String(v || "").toLowerCase(), STATUSES, "neutral");
const prefersMotion = () => !REDUCED();
const trunc = (s, n) => { s = String(s ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
// Flag emoji from regional indicator letters. Anything that is not two A-Z letters gives "".
function flag(iso2) {
  const c = String(iso2 || "").toUpperCase();
  return /^[A-Z]{2}$/.test(c) ? String.fromCodePoint(0x1F1E6 + c.charCodeAt(0) - 65, 0x1F1E6 + c.charCodeAt(1) - 65) : "";
}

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

// ---------- motion helpers ----------
// Count a number element from `from` to `to` over `ms`, with a green/red flash. Instant under reduced motion.
function countTo(el, from, to, ms = 800, suffix = "") {
  const end = () => { el.textContent = fmt(to) + suffix; };
  if (!prefersMotion() || from === to || !isFinite(from) || !isFinite(to)) return end();
  el.classList.remove("flash-up", "flash-down"); void el.offsetWidth;
  el.classList.add(to > from ? "flash-up" : "flash-down");
  setTimeout(() => el.classList.remove("flash-up", "flash-down"), ms + 400);
  const t0 = performance.now();
  const step = (t) => {
    if (!el.isConnected) return;
    const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmt(from + (to - from) * e) + suffix;
    if (k < 1) requestAnimationFrame(step); else end();
  };
  requestAnimationFrame(step);
}

// Reveal the text nodes of a rendered block progressively (~2 ms per character). Click to skip.
function typewrite(box) {
  if (!prefersMotion()) return;
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const nodes = []; let n;
  while ((n = walker.nextNode())) nodes.push({ n, t: n.nodeValue });
  const total = nodes.reduce((a, x) => a + x.t.length, 0);
  if (total < 2) return;
  box.style.minHeight = box.offsetHeight + "px"; // no layout jump while it types
  nodes.forEach((x) => { x.n.nodeValue = ""; });
  let done = false;
  const finish = () => {
    if (done) return; done = true;
    nodes.forEach((x) => { x.n.nodeValue = x.t; });
    box.style.minHeight = ""; box.classList.remove("typing"); box.removeEventListener("click", finish);
  };
  box.classList.add("typing"); box.title = "Click to skip"; box.addEventListener("click", finish);
  const t0 = performance.now();
  const step = (t) => {
    if (done) return;
    if (!box.isConnected) { done = true; return; }
    let left = Math.floor((t - t0) / 2);
    if (left >= total) return finish();
    for (const x of nodes) { x.n.nodeValue = x.t.slice(0, Math.max(0, Math.min(x.t.length, left))); left -= x.t.length; }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function toast(title, text, opts = {}) {
  const box = $("toasts");
  const el = h("div", { class: "toast " + (opts.kind || "") + (opts.onclick ? " click" : ""), role: "status" },
    h("b", {}, title), h("div", {}, text));
  const dismiss = () => {
    if (!el.isConnected || el.classList.contains("out")) return;
    el.classList.add("out"); setTimeout(() => el.remove(), prefersMotion() ? 300 : 0);
  };
  el.addEventListener("click", () => { dismiss(); if (opts.onclick) opts.onclick(); });
  box.append(el);
  while (box.children.length > 4) box.firstChild.remove();
  setTimeout(dismiss, 6000);
}
function flushToasts() {
  const list = S.pendingToasts; S.pendingToasts = [];
  list.forEach((t, i) => setTimeout(() => toast(t.title, t.text, t.opts), prefersMotion() ? i * 350 : 0));
}

// ---------- routing ----------
window.addEventListener("hashchange", route);
async function route() {
  const m = location.hash.match(/^#\/play\/([\w-]+)/);
  closeDrawer();
  if (m) {
    if (!S.state || S.state.id !== m[1]) {
      S.state = null; S.delta = null; S.selRegion = null; S.selCountry = null; S.seen = {}; S.draft = ""; S.advDraft = "";
      S.prevStats = null; S.prevPolls = null; S.pendingResults = null; S.pendingToasts = []; S.tickSig = null; S.pickerOpen = false;
      resetWorldView();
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

// ---------- AI engine menu ----------
const GUIDES = {
  claude: {
    plan: "Needs a Claude Pro or Max plan.",
    steps: [
      ["1. Install", ["npm install -g @anthropic-ai/claude-code", "curl -fsSL https://claude.ai/install.sh | bash"]],
      ["2. Sign in", ["claude"], "Run it once in a terminal and log in, then type /exit."],
    ],
  },
  codex: {
    plan: "Needs a ChatGPT Plus or Pro plan.",
    steps: [
      ["1. Install", ["npm install -g @openai/codex", "brew install codex"]],
      ["2. Sign in", ["codex login"]],
    ],
  },
};

function copyBtn(text) {
  const b = h("button", { type: "button", class: "copy" }, "Copy");
  b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(text); b.textContent = "Copied"; } catch { b.textContent = "Select and copy"; }
    setTimeout(() => { b.textContent = "Copy"; }, 1500);
  });
  return b;
}

function engineGuide(id, recheck) {
  const g = GUIDES[id];
  const again = h("button", { type: "button" }, "Check again");
  again.addEventListener("click", async () => {
    again.disabled = true; again.textContent = "Checking…";
    try { await api("GET", "/api/engines?fresh=1"); } catch (e) { showError(e.message); }
    recheck();
  });
  return h("div", { class: "guide" },
    h("p", { class: "dim" }, g.plan),
    g.steps.map(([title, cmds, note]) => h("div", {},
      h("div", { class: "step" }, title, cmds.length > 1 ? " (either one)" : ""),
      cmds.map((c) => h("div", { class: "cmd" }, h("code", {}, c), copyBtn(c))),
      note ? h("p", { class: "dim" }, note) : null)),
    h("div", { class: "step" }, "3. ", again));
}

function engineMenu(settings, engines) {
  const status = h("span", { class: "dim" });
  const save = async (patch) => {
    Object.assign(settings, patch);
    try { await api("PUT", "/api/settings", { engine: settings.engine, claudeModel: settings.claudeModel, codexModel: settings.codexModel }); hideError(); status.textContent = "Saved."; }
    catch (e) { showError(e.message); status.textContent = ""; }
  };
  const cards = [];
  const mark = () => cards.forEach(([id, el]) => el.classList.toggle("selected", id === settings.engine));
  const list = engines.length ? engines : [{ id: "claude", label: "Claude (Claude Pro/Max subscription)", installed: false, version: null, signedIn: null, job: null }, { id: "codex", label: "ChatGPT (Codex CLI, ChatGPT Plus/Pro subscription)", installed: false, version: null, signedIn: null, job: null }];
  for (const e of list) {
    const result = h("span", { class: "dim", role: "status" });
    const test = h("button", { type: "button" }, "Test connection");
    test.addEventListener("click", async () => {
      test.disabled = true; result.className = "dim"; result.textContent = "Testing (up to a minute)…";
      try {
        const r = await api("POST", "/api/engines/test", { engine: e.id });
        result.className = r.ok ? "ok" : "bad";
        result.textContent = r.ok ? `Works (${r.secs}s).` : r.error;
      } catch (err) { result.className = "bad"; result.textContent = err.message; }
      test.disabled = false;
    });
    const model = e.id === "claude"
      ? h("select", { "aria-label": "Claude model", onchange: (ev) => save({ claudeModel: ev.target.value }) }, ["sonnet", "opus", "haiku"].map((d) => h("option", { value: d, selected: d === settings.claudeModel }, d)))
      : h("input", { type: "text", "aria-label": "Codex model", value: settings.codexModel || "", placeholder: "blank = CLI default", onchange: (ev) => save({ codexModel: ev.target.value.trim() }) });
    const jobBox = h("div", { class: "engine-job", role: "status", "aria-live": "polite" });
    const setup = h("button", { type: "button", class: "primary" }, e.installed ? "Sign in" : "Install and sign in");
    const manual = h("details", { class: "manual" }, h("summary", {}, e.installed ? "Manual sign-in" : "Manual install"), engineGuide(e.id, () => renderHome()));
    const needsSetup = !e.installed || e.signedIn === false;
    const codeIn = h("input", { type: "text", "aria-label": "Sign-in code", maxlength: "512", autocomplete: "off", placeholder: "Code" });
    const codeBtn = h("button", { type: "button" }, "Submit");
    codeBtn.addEventListener("click", async () => {
      const code = codeIn.value.trim();
      if (!code) return;
      codeBtn.disabled = true;
      try { await api("POST", "/api/engines/login-code", { engine: e.id, code }); codeIn.value = ""; codeBtn.textContent = "Sent"; }
      catch (err) { showError(err.message); }
      codeBtn.disabled = false;
    });
    const codeRow = h("div", { class: "engine-row" }, h("label", {}, "Got a code on the page? Paste it here"), codeIn, codeBtn);
    let lastSig = "";
    const paintJob = (job) => {
      const sig = JSON.stringify(job);
      if (sig === lastSig) return;
      lastSig = sig;
      const running = !!job && (job.phase === "installing" || job.phase === "signing-in");
      setup.disabled = running;
      jobBox.replaceChildren();
      if (!job || job.phase === "done") return;
      if (job.phase === "failed") manual.open = true;
      jobBox.append(...[
        h("div", { class: job.phase === "failed" ? "bad" : "" }, running ? h("span", { class: "spinner", "aria-hidden": "true" }) : null, job.message),
        job.loginUrl ? h("div", {}, h("a", { href: job.loginUrl, target: "_blank", rel: "noopener noreferrer" }, "Browser didn't open? Click here to sign in")) : null,
        job.phase === "signing-in" && job.awaitingCode ? codeRow : null,
        job.phase === "failed" && job.log.length ? h("pre", { class: "job-log" }, job.log.join("\n")) : null].filter(Boolean));
    };
    const poll = async () => {
      for (;;) {
        await new Promise((r) => setTimeout(r, 3000));
        if (!card.isConnected) return;
        let cur = null;
        try { cur = (await api("GET", "/api/engines?fresh=1")).find((x) => x.id === e.id); } catch { /* keep polling */ }
        if (!cur) continue;
        paintJob(cur.job);
        if (!cur.job || cur.job.phase === "done") { renderHome(); return; }
        if (cur.job.phase === "failed") return;
      }
    };
    setup.addEventListener("click", async () => {
      setup.disabled = true; hideError();
      try { await api("POST", "/api/engines/install", { engine: e.id }); }
      catch (err) { if (!/already being set up/.test(err.message)) { showError(err.message); setup.disabled = false; return; } }
      paintJob({ phase: "installing", message: "Starting…", loginUrl: null, awaitingCode: false, log: [] });
      poll();
    });
    const badge = !e.installed ? h("span", { class: "badge missing" }, "Not installed")
      : e.signedIn === false ? h("span", { class: "badge missing" }, "Not signed in")
      : h("span", { class: "badge ready" }, `Ready${e.version ? " v" + e.version : ""}`);
    const card = h("div", { class: "engine", role: "radio", tabindex: "0", "aria-checked": "false" },
      h("div", { class: "engine-head" }, h("b", {}, e.label), badge),
      h("div", { class: "engine-row" }, h("label", {}, "Model"), model),
      h("div", { class: "engine-row" }, test, result),
      needsSetup ? h("div", { class: "engine-row" }, setup) : null,
      jobBox,
      needsSetup ? manual : null);
    if (e.job) { paintJob(e.job); if (e.job.phase === "installing" || e.job.phase === "signing-in") queueMicrotask(poll); }
    const choose = () => { if (settings.engine !== e.id) { save({ engine: e.id }); mark(); card.setAttribute("aria-checked", "true"); cards.forEach(([i, c]) => c.setAttribute("aria-checked", String(i === e.id))); } };
    card.addEventListener("click", (ev) => { if (!ev.target.closest("button, input, select, a, code")) choose(); });
    card.addEventListener("keydown", (ev) => { if ((ev.key === "Enter" || ev.key === " ") && ev.target === card) { ev.preventDefault(); choose(); } });
    model.addEventListener("focus", choose);
    card.setAttribute("aria-checked", String(e.id === settings.engine));
    cards.push([e.id, card]);
  }
  mark();
  return h("section", { class: "card", id: "engine-menu" }, h("h2", {}, "AI engine"),
    h("p", { class: "dim" }, "Mandate plays every turn through one of these tools, using your own subscription. Click a card to choose it."),
    h("div", { role: "radiogroup", "aria-label": "AI engine", class: "engines" }, cards.map(([, c]) => c)), status);
}

// ---------- home ----------
async function renderHome() {
  $("topinfo").replaceChildren();
  $("ticker").hidden = true; S.tickSig = null;
  const app = $("app");
  app.replaceChildren(h("p", { class: "dim" }, "Loading…"));
  let saves = [], settings = null, engines = [];
  try {
    [saves, settings, engines] = await Promise.all([api("GET", "/api/saves"), api("GET", "/api/settings"), api("GET", "/api/engines").catch(() => [])]);
  }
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

  const menu = engineMenu(settings, engines);
  const picked = engines.find((e) => e.id === settings.engine);
  const anyReady = engines.some((e) => e.installed);
  const notice = !engines.length ? null
    : !anyReady ? h("section", { class: "card engine-warn" }, h("h2", {}, "Set up an AI engine to play"),
        h("p", {}, "Mandate needs one of two command-line tools, signed in to your subscription. Use the Install and sign in button in the AI engine menu below, or follow the manual steps."),
        h("div", { class: "engine-guides" }, engines.map((e) => engineGuide(e.id, () => renderHome()))))
    : picked && picked.installed && picked.signedIn === false ? h("div", { class: "engine-note" },
        `The selected engine, ${picked.label.split(" (")[0]}, is not signed in. Open the AI engine menu below and click Sign in. `,
        h("a", { href: "#engine-menu", onclick: (ev) => { ev.preventDefault(); menu.scrollIntoView({ behavior: REDUCED() ? "auto" : "smooth" }); } }, "Go to AI engine"))
    : picked && !picked.installed ? h("div", { class: "engine-note" },
        `The selected engine, ${picked.label.split(" (")[0]}, is not installed. Open the AI engine menu below and click Install and sign in, or pick the other one. `,
        h("a", { href: "#engine-menu", onclick: (ev) => { ev.preventDefault(); menu.scrollIntoView({ behavior: REDUCED() ? "auto" : "smooth" }); } }, "Go to AI engine"))
    : null;

  app.replaceChildren(h("div", { class: "home" },
    h("div", { class: "hero" }, h("h1", {}, "Mandate"), h("p", { class: "dim" }, "Lead a nation from the start of a fresh mandate. You choose how much time each turn covers.")),
    notice, savesCard, newForm, menu));
}

// ---------- world data and projection ----------
const ISO = {};              // iso2 -> { numeric, name }
const NUM2ISO = {};          // numeric id (string) -> iso2
const NAME2ISO = {};         // lower-case name -> iso2
const WM = {                 // world map, built once and kept across renders
  ready: false, promise: null, svg: null, land: null, pins: null, paths: new Map(), cls: new Map(),
  cent: new Map(), ll: new Map(), box: new Map(), aspect: 1.56, needHome: true, names: new Map(), base: null, vb: null, tip: null, moved: false, raf: 0, tween: 0,
};
const KPROJ = 200; // projection scale (units per radian)

// Natural Earth I (Savric 2011), forward only. lon/lat in degrees; y grows downwards.
function project(lon, lat) {
  const l = lon * Math.PI / 180, p = lat * Math.PI / 180, p2 = p * p, p4 = p2 * p2;
  const x = l * (0.8707 - 0.131979 * p2 + p4 * (-0.013791 + p4 * (0.003971 * p2 - 0.001529 * p4)));
  const y = p * (1.007226 + p2 * (0.015085 + p4 * (-0.044475 + 0.028874 * p2 - 0.005916 * p4)));
  return [x * KPROJ, -y * KPROJ];
}

// A ring's longitudes made continuous (no +-180 jumps). The ring may then stray past +-180, so it is also
// drawn shifted by 360 degrees (re-projected, since the projection is not translation invariant).
function unwrap(ring) {
  const out = []; let off = 0, prev = ring[0][0];
  for (const [lon, lat] of ring) {
    let L = lon + off;
    if (L - prev > 180) { off -= 360; L -= 360; } else if (prev - L > 180) { off += 360; L += 360; }
    prev = L; out.push([L, lat]);
  }
  return out;
}
function ringPath(pts, shift) {
  let d = "", lx = NaN, ly = NaN;
  for (const [lon, lat] of pts) {
    const [x, y] = project(lon + shift, lat);
    const rx = Math.round(x * 10) / 10, ry = Math.round(y * 10) / 10;
    if (rx === lx && ry === ly) continue;
    d += (d ? " " : "M") + rx + "," + ry; lx = rx; ly = ry;
  }
  return d + "Z";
}
function countryGeometry(feature) {
  const g = feature.geometry; if (!g) return null;
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
  let d = "", best = null, bestArea = -1, bestBox = null;
  for (const poly of polys) {
    poly.forEach((ring, ri) => {
      if (ring.length < 3) return;
      const pts = unwrap(ring);
      let minL = Infinity, maxL = -Infinity;
      for (const [L] of pts) { if (L < minL) minL = L; if (L > maxL) maxL = L; }
      d += ringPath(pts, 0);
      if (maxL > 180) d += ringPath(pts, -360);
      if (minL < -180) d += ringPath(pts, 360);
      if (ri === 0) { // largest outer ring gives the pin position
        let a = 0, cx = 0, cy = 0;
        for (let i = 0, n = pts.length; i < n; i++) {
          const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % n], c = x0 * y1 - x1 * y0;
          a += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
        }
        const area = Math.abs(a) / 2;
        if (area > bestArea && a !== 0) {
          bestArea = area; best = [cx / (3 * a), cy / (3 * a)];
          let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
          for (const [L, la] of pts) { const [px, py] = project(L, la); if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py; }
          bestBox = { x0, y0, x1, y1 };
        }
      }
    });
  }
  if (!d) return null;
  let cent = null, ll = null;
  if (best) { let lon = best[0]; while (lon > 180) lon -= 360; while (lon < -180) lon += 360; cent = project(lon, best[1]); ll = [lon, best[1]]; }
  return { d, cent, ll, box: bestBox };
}

function loadWorld() {
  if (!WM.promise) {
    const getJSON = (u) => fetch(u).then((r) => { if (!r.ok) throw new Error(`Could not load ${u} (${r.status})`); return r.json(); });
    WM.promise = Promise.all([getJSON("vendor/countries-50m.json"), getJSON("vendor/iso.json")]).then(([topo, iso]) => {
      if (!window.topojson) throw new Error("topojson-client missing");
      for (const [k, v] of Object.entries(iso)) { ISO[k] = v; NUM2ISO[v.numeric] = k; NAME2ISO[String(v.name).toLowerCase()] = k; }
      buildWorld(window.topojson.feature(topo, topo.objects.countries).features);
      WM.ready = true;
    }).catch((e) => { WM.promise = null; throw e; });
  }
  return WM.promise;
}

function buildWorld(features) {
  const NS = "http://www.w3.org/2000/svg";
  const mk = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v); return e; };
  const x0 = project(-180, 0)[0], x1 = project(180, 0)[0], y0 = project(0, 84)[1], y1 = project(0, -58)[1];
  const base = { x: x0 - 2, y: y0 - 2, w: x1 - x0 + 4, h: y1 - y0 + 4 };
  WM.base = base; WM.vb = { ...base };
  const svg = mk("svg", { viewBox: `${base.x} ${base.y} ${base.w} ${base.h}`, class: "wmap", role: "img", "aria-label": "World map" });
  svg.append(mk("rect", { class: "ocean", x: base.x - 4000, y: base.y - 4000, width: base.w + 8000, height: base.h + 8000 }));
  let g = "";
  for (let lon = -180; lon <= 180; lon += 30) { for (let lat = -58; lat <= 84; lat += 6) { const [x, y] = project(lon, lat); g += (lat === -58 ? "M" : "L") + x.toFixed(1) + "," + y.toFixed(1); } }
  for (let lat = -30; lat <= 60; lat += 30) { for (let lon = -180; lon <= 180; lon += 10) { const [x, y] = project(lon, lat); g += (lon === -180 ? "M" : "L") + x.toFixed(1) + "," + y.toFixed(1); } }
  svg.append(mk("path", { class: "grat", d: g }));
  const land = mk("g", { class: "land" });
  for (const f of features) {
    if (String(f.id) === "010") continue; // Antarctica: unreadable in this projection and irrelevant to the game
    const geo = countryGeometry(f); if (!geo) continue;
    const key = f.id != null ? String(f.id) : "x" + land.childNodes.length;
    const p = mk("path", { class: "c", d: geo.d, "data-k": key });
    land.append(p); WM.paths.set(key, p); WM.names.set(key, (f.properties && f.properties.name) || "");
    if (geo.cent) { WM.cent.set(key, geo.cent); WM.ll.set(key, geo.ll); if (geo.box) WM.box.set(key, geo.box); }
  }
  svg.append(land);
  WM.land = land;
  WM.pins = mk("g", { class: "pins" });
  svg.append(WM.pins);
  WM.svg = svg;
  wireWorldEvents(svg);
}

function resetWorldView() { WM.needHome = true; WM.home = null; }
function worldView() { // whole world, fitted to the panel's width and centred vertically
  const b = WM.base, w = b.w, h2 = w / WM.aspect;
  return { x: b.x, y: b.y + b.h / 2 - h2 / 2, w, h: h2 };
}
// Home view: the player's country plus partners within ~3,500 km, padded to at least 40x25 degrees.
function homeView(st) {
  const iso = ISO[st.countryIso2], key = iso && iso.numeric, box0 = key && WM.box.get(key);
  if (!box0) return worldView();
  let { x0, y0, x1, y1 } = box0;
  const me = WM.ll.get(key), rad = Math.PI / 180;
  const dist = (a, b) => 6371 * Math.acos(clamp(Math.sin(a[1] * rad) * Math.sin(b[1] * rad) + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.cos((a[0] - b[0]) * rad), -1, 1));
  for (const r of st.relations) {
    const ri = ISO[relIso(r)], rk = ri && ri.numeric, ll = rk && WM.ll.get(rk), c = rk && WM.cent.get(rk);
    if (!ll || !c || dist(me, ll) > 3500) continue;
    x0 = Math.min(x0, c[0]); x1 = Math.max(x1, c[0]); y0 = Math.min(y0, c[1]); y1 = Math.max(y1, c[1]);
  }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const minW = 40 * 0.8707 * rad * KPROJ, minH = 25 * 1.007 * rad * KPROJ; // 40 deg lon x 25 deg lat, in map units
  let w = Math.max((x1 - x0) * 1.25, minW), hh = Math.max((y1 - y0) * 1.25, minH);
  if (w / hh < WM.aspect) w = hh * WM.aspect; else hh = w / WM.aspect;
  return clampVB({ x: cx - w / 2, y: cy - hh / 2, w, h: hh });
}
function syncAspect() {
  if (!WM.svg) return;
  const r = WM.svg.getBoundingClientRect();
  if (r.width > 50 && r.height > 50) WM.aspect = r.width / r.height;
}

// ---------- zoom and pan (viewBox) ----------
function clampVB(v) {
  const b = WM.base;
  v.w = clamp(v.w, b.w / 18, b.w); v.h = v.w / WM.aspect;
  v.x = clamp(v.x, b.x, b.x + b.w - v.w);
  v.y = v.h >= b.h ? b.y + b.h / 2 - v.h / 2 : clamp(v.y, b.y, b.y + b.h - v.h);
  return v;
}
function applyVB() {
  if (!WM.svg) return;
  clampVB(WM.vb);
  WM.svg.setAttribute("viewBox", `${WM.vb.x} ${WM.vb.y} ${WM.vb.w} ${WM.vb.h}`);
  scalePins();
}
function scheduleVB() { if (!WM.raf) WM.raf = requestAnimationFrame(() => { WM.raf = 0; applyVB(); }); }
function tweenVB(target) {
  const to = clampVB({ ...target });
  if (!prefersMotion()) { WM.vb = to; return applyVB(); }
  const from = { ...WM.vb }, t0 = performance.now(), id = ++WM.tween;
  const step = (t) => {
    if (id !== WM.tween) return;
    const k = Math.min(1, (t - t0) / 450), e = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    WM.vb = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, w: from.w + (to.w - from.w) * e, h: from.h + (to.h - from.h) * e };
    applyVB();
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function zoomBy(factor, fx = .5, fy = .5) {
  const v = WM.vb, w = clamp(v.w * factor, WM.base.w / 18, WM.base.w), h2 = w / WM.aspect;
  tweenVB({ x: v.x + fx * v.w - fx * w, y: v.y + fy * v.h - fy * h2, w, h: h2 });
}
function scalePins() {
  if (!WM.pins) return;
  const px = WM.svg.getBoundingClientRect().width || 800, k = WM.vb.w / px;
  for (const p of WM.pins.childNodes) p.setAttribute("transform", `translate(${p.__x} ${p.__y}) scale(${k})`);
}
window.addEventListener("resize", () => { syncAspect(); applyVB(); });

function wireWorldEvents(svg) {
  svg.addEventListener("wheel", (e) => {
    e.preventDefault(); WM.tween++;
    const r = svg.getBoundingClientRect(), fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
    const w = clamp(WM.vb.w * Math.exp(clamp(e.deltaY, -120, 120) * 0.0016), WM.base.w / 18, WM.base.w), hh = w / WM.aspect;
    WM.vb = { x: WM.vb.x + fx * WM.vb.w - fx * w, y: WM.vb.y + fy * WM.vb.h - fy * hh, w, h: hh };
    scheduleVB();
  }, { passive: false });
  let drag = null;
  svg.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, vx: WM.vb.x, vy: WM.vb.y, id: e.pointerId, on: false }; WM.moved = false;
  });
  svg.addEventListener("pointermove", (e) => {
    if (drag && e.pointerId === drag.id) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.on && Math.hypot(dx, dy) > 4) { drag.on = true; WM.moved = true; WM.tween++; svg.setPointerCapture(e.pointerId); svg.classList.add("grab"); hideTip(); }
      if (drag.on) {
        const r = svg.getBoundingClientRect();
        WM.vb = { ...WM.vb, x: drag.vx - dx * WM.vb.w / r.width, y: drag.vy - dy * WM.vb.h / r.height };
        scheduleVB();
        return;
      }
    }
    hoverTip(e);
  });
  const end = (e) => { if (drag && e.pointerId === drag.id) { drag = null; svg.classList.remove("grab"); } };
  svg.addEventListener("pointerup", end); svg.addEventListener("pointercancel", end);
  svg.addEventListener("pointerleave", hideTip);
  svg.addEventListener("click", (e) => {
    if (WM.moved) { WM.moved = false; return; }
    const pin = e.target.closest && e.target.closest("g.pin");
    if (pin) return selectCountry(pin.__iso, false);
    const p = e.target.closest && e.target.closest("path.c");
    if (p) selectCountry(NUM2ISO[p.dataset.k] || null, false);
    else selectCountry(null);
  });
}

function hideTip() { if (WM.tip) WM.tip.hidden = true; }
function hoverTip(e) {
  const tip = WM.tip; if (!tip || !tip.parentNode) return;
  const pin = e.target.closest && e.target.closest("g.pin"), p = e.target.closest && e.target.closest("path.c");
  const lines = [];
  if (pin && pin.__news) { lines.push([flag(pin.__news.iso2) + " " + pin.__news.country, "tip-t"], [pin.__news.headline, "tip-h"]); }
  else if (p) {
    const iso = NUM2ISO[p.dataset.k], name = (iso && ISO[iso] && ISO[iso].name) || WM.names.get(p.dataset.k) || "";
    if (!name) return hideTip();
    const rel = iso && S.state ? relOf(S.state, iso) : null;
    lines.push([(iso ? flag(iso) + " " : "") + name, "tip-t"]);
    if (iso && S.state && iso === S.state.countryIso2) lines.push(["Your country", "tip-s"]);
    else if (rel) lines.push([`${statusOf(rel.status)} · ${signed(rel.score)}`, "tip-s"]);
  } else return hideTip();
  tip.replaceChildren(...lines.map(([t, c]) => h("div", { class: c }, t)));
  const r = tip.parentNode.getBoundingClientRect();
  tip.hidden = false;
  tip.style.left = Math.min(e.clientX - r.left + 14, r.width - tip.offsetWidth - 6) + "px";
  tip.style.top = Math.max(4, e.clientY - r.top - tip.offsetHeight - 10) + "px";
}

// ---------- world map: state -> view ----------
function relIso(r) { return /^[A-Z]{2}$/.test(r.iso2 || "") ? r.iso2 : (NAME2ISO[String(r.country || "").toLowerCase()] || ""); }
function relOf(st, iso) { return st.relations.find((r) => relIso(r) === iso) || null; }
function latestNews(st) {
  const all = st.worldNews || [];
  if (!all.length) return [];
  const t = all.some((n) => n.turn === st.turn) ? st.turn : Math.max(...all.map((n) => n.turn));
  return all.filter((n) => n.turn === t);
}

function updateWorld(st) {
  if (!WM.ready || !WM.svg) return;
  void WM.svg.getBoundingClientRect(); // style pass first, so the fill changes below transition
  const cls = new Map();
  for (const r of st.relations) { const iso = relIso(r); if (iso && ISO[iso]) cls.set(ISO[iso].numeric, "s-" + statusOf(r.status)); }
  const news = latestNews(st);
  const crisis = new Set(news.filter((n) => sevOf(n.severity) === "crisis" && ISO[n.iso2]).map((n) => ISO[n.iso2].numeric));
  const player = ISO[st.countryIso2] ? ISO[st.countryIso2].numeric : null;
  const sel = S.selCountry && ISO[S.selCountry] ? ISO[S.selCountry].numeric : null;
  for (const [k, p] of WM.paths) {
    let c = "c" + (k === player ? " s-player" : cls.has(k) ? " " + cls.get(k) : "");
    if (crisis.has(k)) c += " crisis";
    if (k === sel) c += " sel";
    if (WM.cls.get(k) !== c) { p.setAttribute("class", c); WM.cls.set(k, c); }
  }
  // news pins
  WM.pins.replaceChildren();
  const seen = new Map();
  for (const n of news) {
    const iso = String(n.iso2 || ""), key = ISO[iso] && ISO[iso].numeric, c = key && WM.cent.get(key);
    if (!c) continue;
    const i = seen.get(iso) || 0; seen.set(iso, i + 1);
    const sev = sevOf(n.severity), NS = "http://www.w3.org/2000/svg";
    const g = document.createElementNS(NS, "g");
    g.setAttribute("class", "pin " + sev);
    const ring = document.createElementNS(NS, "circle"); ring.setAttribute("class", "ring"); ring.setAttribute("r", sev === "crisis" ? 7 : 5.5);
    ring.style.stroke = SEV_COLOR[sev];
    const dot = document.createElementNS(NS, "circle"); dot.setAttribute("class", "dot"); dot.setAttribute("r", sev === "crisis" ? 5 : 4); dot.style.fill = SEV_COLOR[sev];
    const inner = document.createElementNS(NS, "g"); inner.append(ring, dot); g.append(inner);
    g.__iso = iso; g.__news = n;
    const ang = i * 2.4, off = i ? 16 : 0; // stack pins of one country side by side (screen px)
    inner.setAttribute("transform", `translate(${(Math.cos(ang) * off).toFixed(1)} ${(Math.sin(ang) * off).toFixed(1)})`);
    g.__x = c[0]; g.__y = c[1];
    WM.pins.append(g);
  }
  scalePins();
}

function selectCountry(iso, zoom) {
  S.selCountry = iso || null; // countries without an ISO code (disputed) have no card
  if (WM.ready && S.state) updateWorld(S.state);
  const slot = document.querySelector(".ccard-slot");
  if (slot) slot.replaceChildren(...(S.selCountry ? [countryCard(S.selCountry)] : []));
  if (zoom && iso && WM.ready && ISO[iso]) {
    const c = WM.cent.get(ISO[iso].numeric);
    if (c) { const w = Math.min(WM.vb.w, WM.base.w / 3.2), hh = w / WM.aspect; tweenVB({ x: c[0] - w / 2, y: c[1] - hh / 2, w, h: hh }); }
  }
}

function focusCountry(iso) {
  if (S.mapTab !== "world") { S.mapTab = "world"; S.selCountry = iso; renderPlay(); }
  else selectCountry(iso, true);
  const w = document.querySelector(".worldwrap"); if (w) w.scrollIntoView({ block: "nearest", behavior: prefersMotion() ? "smooth" : "auto" });
}

function countryCard(iso) {
  const st = S.state, name = (ISO[iso] && ISO[iso].name) || iso, rel = relOf(st, iso), mine = iso === st.countryIso2;
  const news = (st.worldNews || []).filter((n) => n.iso2 === iso).slice(-3).reverse();
  const card = h("div", { class: "ccard", role: "dialog", "aria-label": name },
    h("div", { class: "cc-h" }, h("span", { class: "cc-flag" }, flag(iso)), h("h3", {}, name),
      h("button", { type: "button", class: "x", "aria-label": "Close", onclick: () => selectCountry(null) }, "×")));
  if (mine) card.append(h("p", { class: "dim" }, "Your country."));
  else if (rel) {
    card.append(h("div", { class: "head" }, h("span", { class: "tag " + statusOf(rel.status) }, statusOf(rel.status)),
      h("span", { class: "mono dim" }, "relation " + signed(rel.score))), relBar(rel.score),
      rel.office ? h("div", { class: "sub" }, rel.office) : null);
    const note = rel.notes && rel.notes.length ? rel.notes[rel.notes.length - 1] : "";
    if (note) card.append(h("div", { class: "sub dim" }, trunc(note, 160)));
  } else card.append(h("p", { class: "dim" }, "No relations on record."));
  if (news.length) card.append(h("h4", {}, "Recent news"), ...news.map((n) => h("div", { class: "cc-news" },
    h("i", { style: `background:${SEV_COLOR[sevOf(n.severity)]}` }), h("div", {}, h("div", {}, n.headline), h("small", { class: "dim mono" }, n.date)))));
  if (!mine) card.append(h("button", { type: "button", class: "primary wide", onclick: () => openChat("dip:" + iso) }, "Open diplomatic channel"));
  return card;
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

function statsSection(st) {
  const prev = S.prevStats;
  const rows = STAT_KEYS.map((k) => {
    const cur = st.stats[k], from = prev && prev[k] != null ? prev[k] : cur;
    const val = h("span", { class: "val" }, fmt(from)), b = bar(from, levelClass(cur)), fill = b.firstChild;
    POST.push(() => { void fill.offsetWidth; fill.style.width = clamp(cur, 0, 100) + "%"; countTo(val, from, cur); });
    return h("div", { class: "stat" }, h("div", { class: "row" }, h("span", {}, k), h("span", {}, val, deltaEl(S.delta && S.delta[k]))), b);
  });
  const tFrom = prev && prev.treasury != null ? prev.treasury : st.stats.treasury;
  const tval = h("div", { class: "treasury" + (st.stats.treasury < 0 ? " neg" : "") }, fmt(tFrom));
  POST.push(() => countTo(tval, tFrom, st.stats.treasury));
  return section("Nation", ...rows, h("div", { class: "stat" }, h("div", { class: "row" }, h("span", {}, "treasury (bn)"),
    h("span", {}, deltaEl(S.delta && S.delta.treasury, 1))), tval));
}

// "in 14 days" / "in 3 years 2 months", from two YYYY-MM-DD strings.
function dayDiff(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 864e5); }
function countdown(from, to) {
  const days = dayDiff(from, to);
  if (!isFinite(days)) return "";
  if (days < 0) return "overdue";
  if (days === 0) return "today";
  if (days <= 60) return `in ${days} day${days === 1 ? "" : "s"}`;
  const A = new Date(Date.parse(from)), B = new Date(Date.parse(to));
  let months = (B.getUTCFullYear() - A.getUTCFullYear()) * 12 + B.getUTCMonth() - A.getUTCMonth();
  if (B.getUTCDate() < A.getUTCDate()) months--;
  const y = Math.floor(months / 12), m = months % 12, parts = [];
  if (y) parts.push(`${y} year${y === 1 ? "" : "s"}`);
  if (m) parts.push(`${m} month${m === 1 ? "" : "s"}`);
  return "in " + (parts.join(" ") || "under 2 months");
}

function electionSection(st) {
  const el = st.election;
  if (!el) return null;
  const days = dayDiff(st.date, el.nextDate), campaign = isFinite(days) && days >= 0 && days <= 183;
  const polls = (el.polls || []).slice().sort((a, b) => (b.isPlayer ? 1 : 0) - (a.isPlayer ? 1 : 0) || b.pct - a.pct);
  const rows = polls.map((p) => {
    const cur = clamp(p.pct, 0, 100), from = S.prevPolls && S.prevPolls[p.party] != null ? clamp(S.prevPolls[p.party], 0, 100) : cur;
    const num = h("span", { class: "mono" }, fmt(from) + "%"), b = h("div", { class: "bar poll" + (p.isPlayer ? " player" : "") }, h("i", { style: `width:${from}%` }));
    POST.push(() => { void b.firstChild.offsetWidth; b.firstChild.style.width = cur + "%"; countTo(num, from, cur, 800, "%"); });
    return h("div", { class: "poll-row" + (p.isPlayer ? " me" : "") },
      h("div", { class: "head" }, h("span", { class: "name" }, p.party, p.leader ? h("small", { class: "dim" }, " " + p.leader) : null), num), b);
  });
  const sec = section("Election", h("div", { class: "head" }, h("b", {}, el.type || "Next election"),
    campaign ? h("span", { class: "badge camp" }, "Campaign season") : null),
    h("div", { class: "elec-when" }, h("span", { class: "mono" }, el.nextDate), h("span", { class: "count" }, countdown(st.date, el.nextDate))),
    el.system ? h("div", { class: "sub dim" }, el.system) : null,
    h("div", { class: "polls" }, rows.length ? rows : h("p", { class: "dim" }, "No polls yet. The next turn will fill them.")),
    st.lastElection ? h("div", { class: "sub dim" }, `Last election ${st.lastElection.date}: ${st.lastElection.won ? "won" : "lost"}`) : null);
  sec.classList.add("elec");
  return sec;
}

function diplomacySection(st) {
  const ids = Object.keys(st.chats || {}).filter((k) => /^dip:[A-Z]{2}$/.test(k) && (st.chats[k] || []).length);
  const dateOf = (turn) => { const e = st.log.find((l) => l.turn === turn); return e ? e.date : "T" + turn; };
  const items = ids.map((id, idx) => { const msgs = st.chats[id], last = msgs[msgs.length - 1]; return { id, idx, last }; })
    .sort((a, b) => (b.last.turn - a.last.turn) || (b.idx - a.idx));
  const list = h("div", { class: "dip-list" }, items.length ? items.map(({ id, last }) => {
    const iso = id.slice(4), rel = relOf(st, iso), name = rel ? rel.country : (ISO[iso] ? ISO[iso].name : iso);
    return h("button", { class: "dip-item", type: "button", onclick: () => openChat(id) },
      h("span", { class: "dflag" }, flag(iso)),
      h("span", { class: "dmain" }, h("span", { class: "head" }, h("span", { class: "name" }, name, hasNewMessage(st, id) ? h("i", { class: "udot", title: "New message" }) : null),
        h("span", { class: "mono dim" }, last.date || dateOf(last.turn))),
        h("span", { class: "sub" }, (last.from === "player" ? "You: " : "") + trunc(last.text, 70))));
  }) : h("p", { class: "dim" }, "No channels yet. Open one with New channel."));
  const sec = section("Diplomacy", h("div", { class: "dip-top" },
    h("button", { type: "button", onclick: () => { S.pickerOpen = !S.pickerOpen; S.pickerQ = ""; renderPlay(); if (S.pickerOpen) { const i = $("picker-q"); if (i) i.focus(); } } }, S.pickerOpen ? "Cancel" : "New channel")),
    S.pickerOpen ? picker(st) : null, list);
  sec.classList.add("dip");
  return sec;
}

function picker(st) {
  const box = h("div", { class: "picker" });
  const input = h("input", { type: "text", id: "picker-q", placeholder: "Search a country…", value: S.pickerQ, autocomplete: "off", "aria-label": "Search countries" });
  const ul = h("div", { class: "pick-list" });
  const fill = () => {
    if (!WM.ready) { ul.replaceChildren(h("p", { class: "dim" }, "Loading countries…")); return; }
    const q = S.pickerQ.trim().toLowerCase();
    const have = new Set(Object.keys(st.chats || {}));
    const rows = Object.entries(ISO).filter(([k, v]) => k !== st.countryIso2 && (!q || v.name.toLowerCase().includes(q) || k.toLowerCase() === q))
      .sort((a, b) => a[1].name.localeCompare(b[1].name)).slice(0, 80);
    ul.replaceChildren(...(rows.length ? rows.map(([k, v]) => h("button", { type: "button", class: "pick", onclick: () => { S.pickerOpen = false; openChat("dip:" + k); } },
      h("span", { class: "dflag" }, flag(k)), h("span", { class: "name" }, v.name), have.has("dip:" + k) ? h("small", { class: "dim" }, "open") : null)) : [h("p", { class: "dim" }, "No match.")]));
  };
  input.addEventListener("input", () => { S.pickerQ = input.value; fill(); });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { const f = ul.querySelector(".pick"); if (f) f.click(); } if (e.key === "Escape") { S.pickerOpen = false; renderPlay(); } });
  fill();
  if (!WM.ready) loadWorld().then(() => { if (ul.isConnected) fill(); }).catch(() => {});
  box.append(input, ul);
  return box;
}

function renderPlay() {
  const st = S.state; if (!st) return;
  POST = [];
  const dateChanged = S.shownDate && S.shownDate !== st.date;
  S.shownDate = st.date;
  $("topinfo").replaceChildren(
    h("span", {}, h("b", {}, st.playerTitle)), h("span", {}, "Turn ", h("b", {}, st.turn)),
    h("span", { class: "date" + (dateChanged && prefersMotion() ? " flip" : "") }, st.date), h("span", {}, st.difficulty));
  renderTicker(st);

  // left
  const factions = section("Factions", st.factions.length ? st.factions.map((f) => h("div", { class: "item", title: f.agenda },
    h("div", { class: "head" }, h("span", { class: "name" }, f.name), h("span", { class: "tag " + f.stance }, f.stance)),
    bar(f.influence), h("div", { class: "sub" }, f.agenda))) : h("p", { class: "dim" }, "None."));
  const relations = section("Foreign relations", st.relations.map((r) => h("div", { class: "item" },
    h("div", { class: "head" }, h("span", { class: "name" }, flag(relIso(r)) + " " + r.country), h("span", {},
      h("span", { class: "mono dim" }, (r.score > 0 ? "+" : "") + Math.round(r.score) + " "), h("span", { class: "tag " + statusOf(r.status) }, statusOf(r.status)))),
    relBar(r.score))));
  const left = h("div", { class: "col" }, electionSection(st), statsSection(st), factions, relations);

  // centre
  const centre = h("div", { class: "col" }, mapSection(st), narrativeSection(st), ordersSection(st), advisorSection(st));

  // right
  const cast = section("Cast", st.cast.map((c) => {
    const unread = hasNewMessage(st, c.id);
    return h("button", { class: "cast-item", type: "button", onclick: () => openChat(c.id) },
      h("div", { class: "head" }, h("span", { class: "name" }, c.name, unread ? h("span", { class: "badge" }, "new") : null),
        h("span", { class: "mono dim" }, Math.round(c.loyalty))),
      h("div", { class: "sub" }, c.role + " · " + c.mood), bar(c.loyalty, levelClass(c.loyalty)));
  }));
  const thr = storylinesSection(st);
  const right = h("div", { class: "col" }, diplomacySection(st), cast, thr);

  $("app").replaceChildren(h("div", { class: "play" }, left, centre, right, logSection(st)));
  if ($("orders")) $("orders").value = S.draft;
  POST.forEach((fn) => fn()); POST = [];
  S.prevStats = null; S.prevPolls = null; S.typeNarr = false;
  if (S.flashAdv) { S.flashAdv = false; const f = document.querySelector(".conv[open] .adv-entry:last-of-type"); if (f) f.classList.add("flash"); }
  if (S.openChat) renderDrawer();
  const modalOpen = !$("modal").hidden;
  if (S.pendingResults && !modalOpen) {
    const lastE = S.pendingResults; S.pendingResults = null;
    showResults(lastE, () => { flushToasts(); if (st.gameOver && st.gameOver.over) showGameOver(st.gameOver.reason); });
  } else if (st.gameOver && st.gameOver.over && !modalOpen) { showGameOver(st.gameOver.reason); }
  else if (!modalOpen && S.pendingToasts.length) flushToasts();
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

// ---------- ticker ----------
const threadRank = (t) => (t.status !== "open" ? 2 : t.origin === "player" ? 0 : 1);
function storylinesSection(st) {
  const threads = [...(st.threads || [])].map((t, i) => [t, i]).sort((a, b) => threadRank(a[0]) - threadRank(b[0]) || a[1] - b[1]).map((x) => x[0]);
  const nameOf = (id) => { const c = st.cast.find((x) => x.id === id); return c ? c.name : ""; };
  const item = (t) => {
    const ups = t.updates || [];
    const latest = ups[ups.length - 1];
    const owner = t.owner ? nameOf(t.owner) : "";
    const mine = t.origin === "player";
    return h("div", { class: "item story" + (mine ? " mine" : "") },
      h("div", { class: "head" }, h("span", { class: "name" }, t.title, mine ? h("span", { class: "tag yours" }, "your project") : null), h("span", { class: "tag " + oneOf(t.status, ["open", "resolved"], "open") }, t.status)),
      owner ? h("div", { class: "sub" }, "Owner: " + owner) : null,
      h("div", { class: "sub" }, t.summary),
      t.status === "open" && t.nextStep ? h("div", { class: "next" }, h("b", {}, "Next: "), t.nextStep) : null,
      latest ? h("div", { class: "latest" }, h("span", { class: "dim mono" }, `T${latest.turn} `), latest.text, latest.turn === st.turn && st.turn > 0 ? h("span", { class: "badge" }, "new") : null) : null,
      ups.length > 1 ? h("details", { class: "history" }, h("summary", {}, `History (${ups.length - 1} earlier)`),
        ups.slice(0, -1).reverse().map((u) => h("div", { class: "sub" }, h("span", { class: "mono" }, `T${u.turn} `), u.text))) : null);
  };
  return section("Storylines", threads.length ? threads.map(item) : h("p", { class: "dim" }, "None."));
}

function renderTicker(st) {
  const tk = $("ticker"), news = latestNews(st);
  if (!news.length) { tk.hidden = true; S.tickSig = null; return; }
  const sig = st.id + "|" + news.map((n) => n.headline).join("|");
  tk.hidden = false;
  if (sig === S.tickSig) return;
  S.tickSig = sig;
  const one = (cls) => h("div", { class: "tick-set " + cls, "aria-hidden": cls ? "true" : null }, news.map((n) =>
    h("button", { type: "button", class: "tick-item " + sevOf(n.severity), onclick: () => focusCountry(n.iso2), tabindex: cls ? "-1" : null },
      h("i", {}), h("span", { class: "tk-c" }, flag(n.iso2) + " " + n.country), h("span", {}, n.headline))));
  const chars = news.reduce((a, n) => a + n.headline.length + n.country.length + 6, 0);
  const track = h("div", { class: "tick-track" }, one(""), one("dup"));
  track.style.setProperty("--dur", Math.max(24, Math.round(chars * 0.26)) + "s");
  tk.replaceChildren(h("span", { class: "tick-label" }, "World"), h("div", { class: "tick-view" }, track));
}

// ---------- map section ----------
function regionsMap(st) {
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
  return h("div", { class: "mapwrap" }, h("div", {}, svg, legend), note);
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

function worldLegend() {
  const items = [["s-player", "You"], ["s-ally", "Ally"], ["s-friendly", "Friendly"], ["s-neutral", "Neutral"], ["s-tense", "Tense"], ["s-hostile", "Hostile"], ["s-war", "War"], ["", "No relation"]];
  return h("div", { class: "legend" }, items.map(([c, t]) => h("span", {}, h("i", { class: "sw " + c }), t)),
    h("span", {}, h("i", { class: "sw pinsw" }), "News"));
}

function worldBody(st) {
  const wrap = h("div", { class: "worldwrap" });
  const mount = () => {
    const ctl = h("div", { class: "zoomctl" },
      h("button", { type: "button", "aria-label": "Zoom in", onclick: () => zoomBy(1 / 1.7) }, "+"),
      h("button", { type: "button", "aria-label": "Zoom out", onclick: () => zoomBy(1.7) }, "−"),
      h("button", { type: "button", "aria-label": "Home view", title: "Back to your region", onclick: () => tweenVB(homeView(S.state)) }, "⟲"),
      h("button", { type: "button", class: "txt", title: "Show the whole world", onclick: () => tweenVB(worldView()) }, "Whole world"));
    WM.tip = h("div", { class: "wtip", hidden: true });
    wrap.replaceChildren(WM.svg, ctl, WM.tip, h("div", { class: "ccard-slot" }, S.selCountry ? countryCard(S.selCountry) : null));
    syncAspect();
    if (WM.needHome) { WM.needHome = false; WM.vb = homeView(S.state || st); applyVB(); }
    updateWorld(S.state || st);
  };
  if (WM.ready) POST.push(mount);
  else {
    wrap.append(h("div", { class: "mapload dim" }, "Drawing the world…"));
    loadWorld().then(() => { if (wrap.isConnected) { mount(); } }).catch((e) => wrap.replaceChildren(h("p", { class: "dim" }, "Map unavailable: " + e.message)));
  }
  return h("div", {}, wrap, worldLegend());
}

function mapSection(st) {
  const body = h("div", { class: "mapbody" });
  const show = () => {
    body.replaceChildren(S.mapTab === "world" ? worldBody(st) : regionsMap(st));
    const run = POST; POST = []; run.forEach((fn) => fn());
  };
  const tabs = h("div", { class: "tabs", role: "tablist" }, [["world", "World"], ["regions", "Home regions"]].map(([k, t]) =>
    h("button", { type: "button", role: "tab", class: "tab" + (S.mapTab === k ? " on" : ""), "aria-selected": S.mapTab === k ? "true" : "false", onclick: (ev) => {
      S.mapTab = k; hideTip(); ev.currentTarget.parentNode.querySelectorAll(".tab").forEach((b) => { const on = b === ev.currentTarget; b.classList.toggle("on", on); b.setAttribute("aria-selected", on ? "true" : "false"); });
      show();
    } }, t)));
  // build now; the world body mounts its (persistent) svg after the section is in the DOM
  body.replaceChildren(S.mapTab === "world" ? worldBody(st) : regionsMap(st));
  const sec = h("section", { class: "card mapcard" }, h("div", { class: "maptop" }, h("h2", {}, "Map"), tabs), body);
  return sec;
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
  if (entry && S.typeNarr) POST.push(() => typewrite(box));
  const evs = entry ? st.log.filter((l) => (l.kind === "event" || l.kind === "world") && l.turn === entry.turn) : [];
  const parts = [box];
  if (evs.length) parts.push(h("div", { class: "events" }, evs.map((e) => h("div", { class: "ev" }, h("b", {}, e.title), h("div", {}, e.text)))));
  return section(entry ? `${entry.title || "Latest report"} · ${entry.date}` : "Briefing", ...parts);
}

function ordersSection(st) {
  const ta = h("textarea", { id: "orders", class: "orders", maxlength: "4000", placeholder: "Write your orders for the coming period…" });
  ta.addEventListener("input", () => { S.draft = ta.value; setUndo(null); });
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); endTurn(); } });
  const over = st.gameOver && st.gameOver.over;
  const chips = h("div", { class: "chips" }, (st.suggestions || []).map((s) => h("button", { class: "chip", type: "button", title: s, onclick: () => {
    ta.value = ta.value.trim() ? ta.value.trimEnd() + "\n" + s : s; S.draft = ta.value; ta.focus();
  } }, s)));
  const spanSel = h("select", { id: "span", "aria-label": "Turn length", onchange: (e) => { S.span = e.target.value; try { localStorage.setItem("mandate.span", S.span); } catch { /* ignore */ } } },
    SPANS.map(([k, t]) => h("option", { value: k, selected: k === S.span }, t)));
  const undo = h("button", { id: "undo-orders", class: "undo", type: "button", hidden: !S.undo, title: "Put your orders back exactly as they were before the advisor's change", onclick: undoOrders }, "Undo");
  return section("Orders", chips, ta, h("div", { class: "undo-row" }, undo), h("div", { class: "actions" },
    h("label", { class: "span-l" }, "Advance", spanSel),
    h("span", { class: "grow" }),
    h("button", { type: "button", disabled: over, onclick: reviewOrders, title: "Your advisor critiques the draft before you commit" }, "Review with advisor"),
    h("button", { class: "primary", type: "button", disabled: over, onclick: endTurn }, "End turn")),
    h("div", { class: "dim sub" }, "Ctrl/Cmd+Enter to submit"));
}

const ADVISOR_ROLE_RE = /chief of staff|cabinet|adviser|advisor/i;
const KIND_LABEL = { question: "Question", review: "Review", brief: "Turn brief" };

/** Advisor entries grouped by conversation, the most recently active first; entries stay in the order they were asked. */
function advisorConversations(log) {
  const byId = new Map();
  log.forEach((e, i) => {
    const id = e.conversation || `legacy-${i}`;
    if (!byId.has(id)) byId.set(id, { id, entries: [], last: i });
    const c = byId.get(id); c.entries.push(e); c.last = i;
  });
  return [...byId.values()].sort((a, b) => b.last - a.last);
}

function advisorSection(st) {
  const who = st.cast.find((c) => ADVISOR_ROLE_RE.test(c.role));
  const ta = h("textarea", { id: "advisor-q", class: "advisor-q", maxlength: "2000", rows: "2", placeholder: "New question for your advisor: what are the options, the risks, who will object? No turn passes." });
  ta.addEventListener("input", () => { S.advDraft = ta.value; });
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); askAdvisor(); } });
  ta.value = S.advDraft;
  const hist = h("div", { class: "advisor-log" });
  advisorConversations(st.advisorLog || []).forEach((conv, idx) => hist.append(conversationView(conv, idx === 0)));
  const sec = section("Advisor",
    h("div", { class: "sub dim" }, who ? `${who.name}, ${who.role}` : "Your Chief of Staff"),
    ta,
    h("div", { class: "actions" }, h("span", { class: "dim" }, "Time does not advance"), h("button", { class: "primary", type: "button", onclick: () => askAdvisor() }, "New question")),
    hist);
  sec.id = "advisor-sec";
  return sec;
}

function conversationView(conv, newest) {
  const first = conv.entries[0];
  const kindOf = (e) => oneOf(e.kind, Object.keys(KIND_LABEL), "question");
  const title = (e) => e.question || (kindOf(e) === "review" ? "Review of your draft orders" : kindOf(e) === "brief" ? "Turn brief" : "");
  const entries = conv.entries.map((e, i) => {
    const kind = kindOf(e);
    const ans = h("div", { class: "narr" });
    ans.innerHTML = renderMarkdown(e.answer); // escaped first, see renderMarkdown
    return h("div", { class: "adv-entry " + kind + (i > 0 ? " follow" : "") },
      h("div", { class: "adv-q" }, h("span", { class: "kind " + kind }, i > 0 ? "Reply" : KIND_LABEL[kind]), " ",
        h("small", { class: "dim" }, `T${e.turn} ${e.date}`), " ", kind === "brief" ? null : title(e)), ans,
      e.proposedOrders ? h("div", { class: "adv-proposal" },
        h("pre", { class: "proposal" }, e.proposedOrders),
        h("button", { type: "button", class: "use", onclick: () => changeOrders(e.proposedOrders, "add"), title: "Append these lines to your orders; nothing you wrote is removed" }, "Add to orders"),
        kind === "review" ? h("button", { type: "button", class: "use alt", onclick: () => changeOrders(e.proposedOrders, "replace"), title: "Swap your draft for this revised version (you can undo)" }, "Replace my draft") : null) : null);
  });
  const replying = S.replyTo === conv.id;
  const reply = replying
    ? (() => {
        const rt = h("textarea", { id: "advisor-reply", class: "advisor-q", maxlength: "2000", rows: "2", placeholder: "Answer your advisor: push back, ask for another option, refine the orders…" });
        rt.value = S.replyDraft;
        rt.addEventListener("input", () => { S.replyDraft = rt.value; });
        rt.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); askAdvisor(conv.id); } });
        POST.push(() => rt.focus({ preventScroll: true }));
        return h("div", { class: "reply-box" }, rt, h("div", { class: "actions" },
          h("button", { type: "button", onclick: () => { S.replyTo = null; renderPlay(); } }, "Cancel"),
          h("button", { class: "primary", type: "button", onclick: () => askAdvisor(conv.id) }, "Send reply")));
      })()
    : h("button", { type: "button", class: "reply", onclick: () => { S.replyTo = conv.id; S.replyDraft = ""; renderPlay(); } }, "Reply");
  const body = h("div", { class: "conv-body" }, entries, reply);
  return h("details", { class: "conv", open: newest || replying }, h("summary", {}, h("span", { class: "kind " + kindOf(first) }, KIND_LABEL[kindOf(first)]), " ",
    trunc(title(first), 70), conv.entries.length > 1 ? h("small", { class: "dim" }, `  · ${conv.entries.length} messages`) : null), body);
}

/** Lines of `proposed` that are not already a line of `draft` (compared trimmed), appended on new lines. Never removes anything. */
function mergeOrders(draft, proposed) {
  const have = new Set(draft.split("\n").map((l) => l.trim()).filter(Boolean));
  const add = [];
  for (const raw of String(proposed).split("\n")) {
    const l = raw.trim();
    if (!l || have.has(l)) continue;
    have.add(l); add.push(raw.trimEnd());
  }
  if (!add.length) return draft;
  return draft.trim() ? draft.replace(/\s+$/, "") + "\n" + add.join("\n") : add.join("\n");
}

function setUndo(prev) {
  S.undo = prev == null ? null : { draft: prev };
  const b = $("undo-orders"); if (b) b.hidden = !S.undo;
}

function changeOrders(text, how) {
  const ta = $("orders"); if (!ta) return;
  const prev = ta.value;
  const next = how === "replace" ? String(text) : mergeOrders(prev, text);
  if (next === prev) { toast("Already in your orders", "Every line of that proposal is already in your draft."); return; }
  ta.value = next; S.draft = next; setUndo(prev);
  ta.scrollIntoView({ block: "center", behavior: prefersMotion() ? "smooth" : "auto" });
  ta.focus({ preventScroll: true });
  ta.classList.remove("flash"); void ta.offsetWidth; ta.classList.add("flash");
  setTimeout(() => ta.classList.remove("flash"), 1600);
}

function undoOrders() {
  if (!S.undo) return;
  const ta = $("orders"); if (!ta) return;
  ta.value = S.undo.draft; S.draft = S.undo.draft; setUndo(null);
  ta.focus({ preventScroll: true });
}

async function askAdvisor(conversation) {
  const st = S.state; if (!st || S.busy) return;
  const reply = typeof conversation === "string";
  const box = $(reply ? "advisor-reply" : "advisor-q");
  const question = (box ? box.value : reply ? S.replyDraft : S.advDraft).trim();
  if (!question) return;
  const orders = ($("orders") ? $("orders").value : S.draft).trim();
  S.draft = $("orders") ? $("orders").value : S.draft;
  const body = { question, mode: "question", orders };
  if (reply) body.conversation = conversation;
  const next = await withBusy("Your advisor is thinking", () => api("POST", `/api/saves/${st.id}/advisor`, body));
  if (!next) return;
  S.state = next; S.flashAdv = true;
  if (reply) { S.replyTo = null; S.replyDraft = ""; } else S.advDraft = "";
  renderPlay();
}

async function reviewOrders() {
  const st = S.state; if (!st || S.busy) return;
  const orders = ($("orders") ? $("orders").value : S.draft).trim();
  if (!orders) { showError("Write draft orders first, then ask your advisor to review them."); return; }
  S.draft = orders;
  const next = await withBusy("Your advisor is reviewing your orders", () => api("POST", `/api/saves/${st.id}/advisor`, { mode: "review", question: "", orders }));
  if (!next) return;
  S.state = next; S.flashAdv = true;
  renderPlay();
  const sec = $("advisor-sec"); if (sec) sec.scrollIntoView({ block: "nearest", behavior: prefersMotion() ? "smooth" : "auto" });
}

async function endTurn() {
  const st = S.state; if (!st || S.busy || (st.gameOver && st.gameOver.over)) return;
  const orders = ($("orders") ? $("orders").value : S.draft).trim();
  const span = $("span") ? $("span").value : S.span;
  const prev = { ...st.stats };
  const prevPolls = {}; for (const p of (st.election && st.election.polls) || []) prevPolls[p.party] = p.pct;
  const prevElec = st.lastElection ? st.lastElection.date : null;
  const next = await withBusy("The world is turning", () => api("POST", `/api/saves/${st.id}/turn`, { orders, span }));
  if (!next) return;
  S.delta = {};
  for (const k of [...STAT_KEYS, "treasury"]) S.delta[k] = next.stats[k] - prev[k];
  S.state = next; S.draft = ""; S.undo = null; S.replyTo = null; S.prevStats = prev; S.prevPolls = prevPolls; S.typeNarr = true;
  S.pendingResults = next.lastElection && next.lastElection.date !== prevElec ? next.lastElection : null;
  S.pendingToasts = turnToasts(next);
  renderPlay();
}

function turnToasts(st) {
  const out = [];
  const brief = (st.advisorLog || []).slice().reverse().find((e) => e.kind === "brief" && e.turn === st.turn);
  if (brief) out.push({ title: "Advisor brief", text: trunc(brief.answer, 240), opts: { kind: "brief", onclick: () => { const s = $("advisor-sec"); if (s) s.scrollIntoView({ block: "nearest", behavior: "smooth" }); } } });
  for (const n of (st.worldNews || []).filter((x) => x.turn === st.turn && sevOf(x.severity) === "crisis").slice(0, 2)) {
    out.push({ title: `Crisis · ${flag(n.iso2)} ${n.country}`, text: n.headline, opts: { kind: "crisis", onclick: () => focusCountry(n.iso2) } });
  }
  for (const id of Object.keys(st.chats || {})) {
    if (!hasNewMessage(st, id)) continue;
    const meta = chatMeta(id); if (!meta) continue;
    const last = st.chats[id][st.chats[id].length - 1];
    out.push({ title: meta.title, text: trunc(last.text, 140), opts: { kind: "msg", onclick: () => openChat(id) } });
  }
  return out;
}

function logSection(st) {
  const kinds = ["all", "turn", "event", "world", "election", "message", "system"];
  const list = h("div", { class: "logbox" });
  const fill = () => {
    const items = st.log.filter((l) => S.logFilter === "all" || l.kind === S.logFilter).slice().reverse();
    list.replaceChildren(...(items.length ? items.map((l) => h("div", { class: "le" },
      h("span", { class: "m" }, `T${l.turn} ${l.date}`), h("span", { class: "m k " + oneOf(l.kind, kinds, "") }, l.kind),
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

// ---------- chat drawer (cast characters and "dip:<ISO2>" government channels) ----------
function openChat(id) {
  S.openChat = id; S.seen[id] = S.state.turn;
  renderPlay();
}
function chatMeta(id) {
  const st = S.state;
  if (/^dip:[A-Z]{2}$/.test(id)) {
    const iso = id.slice(4), rel = relOf(st, iso), name = rel ? rel.country : ISO[iso] ? ISO[iso].name : iso;
    const note = rel && rel.notes && rel.notes.length ? rel.notes[rel.notes.length - 1] : "";
    return { kind: "dip", iso, title: (flag(iso) + " " + (rel && rel.office ? rel.office : "Government of " + name)).trim(),
      who: rel && rel.office ? rel.office : "Government of " + name,
      sub: rel ? `${name} · ${statusOf(rel.status)} · relation ${signed(rel.score)}` : `${name} · no relation on record`,
      bio: note, free: "No messages yet. Messages are free: time does not advance." };
  }
  const c = st.cast.find((x) => x.id === id);
  return c ? { kind: "cast", title: c.name, who: c.name, sub: c.role + " · " + c.mood + " · loyalty " + Math.round(c.loyalty), bio: c.bio,
    free: "No messages yet. Time does not advance while you talk." } : null;
}
function closeDrawer() { S.openChat = null; $("drawer").hidden = true; $("drawer").replaceChildren(); }
function renderDrawer() {
  const st = S.state, meta = S.openChat ? chatMeta(S.openChat) : null;
  if (!meta) return closeDrawer();
  const id = S.openChat;
  const msgs = h("div", { class: "msgs" }, ((st.chats && st.chats[id]) || []).map((m) =>
    h("div", { class: "msg " + (m.from === "player" ? "player" : "character") }, h("small", {}, (m.from === "player" ? "You" : meta.who) + " · turn " + m.turn), m.text)));
  if (!msgs.childNodes.length) msgs.append(h("p", { class: "dim" }, meta.free));
  const input = h("input", { type: "text", maxlength: "2000", placeholder: `Message ${meta.who}…` });
  const send = async () => {
    const text = input.value.trim(); if (!text) return;
    const next = await withBusy(`${meta.who} is replying`, () => meta.kind === "dip"
      ? api("POST", `/api/saves/${st.id}/diplomacy`, { iso2: meta.iso, text })
      : api("POST", `/api/saves/${st.id}/chat`, { characterId: id, text }));
    if (next) { S.state = next; S.seen[id] = next.turn; renderPlay(); }
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); send(); } });
  const d = $("drawer");
  d.replaceChildren(
    h("div", { class: "dh" }, h("div", {}, h("h3", {}, meta.title), h("div", { class: "sub dim" }, meta.sub), meta.bio ? h("div", { class: "sub dim" }, meta.bio) : null),
      h("button", { type: "button", onclick: closeDrawer, "aria-label": "Close" }, "×")),
    msgs, h("div", { class: "df" }, input, h("button", { class: "primary", type: "button", onclick: send }, "Send")));
  d.hidden = false;
  msgs.scrollTop = msgs.scrollHeight;
}
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || S.busy) return;
  if (S.openChat) closeDrawer(); else if (S.selCountry) selectCountry(null);
});

// ---------- results night and game over ----------
function showResults(le, done) {
  const m = $("modal"), won = !!le.won, mo = prefersMotion();
  const results = (le.results || []).slice().sort((a, b) => b.pct - a.pct);
  const rows = results.map((r) => {
    const pct = clamp(r.pct, 0, 100), num = h("span", { class: "mono" }, mo ? "0%" : fmt(pct) + "%");
    const fill = h("i", { style: `width:${mo ? 0 : pct}%` });
    return { r, pct, num, fill, el: h("div", { class: "res-row" + (r.isPlayer ? " me" : "") },
      h("div", { class: "head" }, h("span", { class: "name" }, r.party), num), h("div", { class: "bar poll" + (r.isPlayer ? " player" : "") }, fill)) };
  });
  const verdict = h("div", { class: "verdict " + (won ? "won" : "lost") + (mo ? "" : " pre") }, won ? "Re-elected" : "Defeated");
  const summary = h("p", { class: "res-sum" + (mo ? " pre" : "") }, le.summary || "");
  const btn = h("button", { class: "primary", type: "button", onclick: close }, won ? "Continue" : "See what follows");
  const box = h("div", { class: "modal results " + (won ? "won" : "lost") },
    h("div", { class: "night" }, "Election night"), h("small", { class: "dim mono" }, le.date || ""),
    h("div", { class: "res-list" }, rows.map((x) => x.el)), summary, verdict, h("div", { class: "res-act" }, btn));
  let closed = false, timers = [];
  function reveal() { verdict.classList.remove("pre"); summary.classList.remove("pre"); }
  function close() { if (closed) return; closed = true; timers.forEach(clearTimeout); m.hidden = true; m.replaceChildren(); done(); }
  m.replaceChildren(box); m.hidden = false;
  if (mo) {
    const SKIP = () => { timers.forEach(clearTimeout); rows.forEach((x) => { x.fill.style.width = x.pct + "%"; x.num.textContent = fmt(x.pct) + "%"; }); reveal(); };
    box.addEventListener("click", (e) => { if (e.target === btn) return; SKIP(); });
    rows.forEach((x, i) => {
      timers.push(setTimeout(() => { x.fill.style.width = x.pct + "%"; countTo(x.num, 0, x.pct, 1500, "%"); }, 500 + i * 350));
    });
    timers.push(setTimeout(() => { reveal(); if (won) confetti(box); }, 700 + rows.length * 350 + 1500));
  }
}
function confetti(box) {
  const cols = ["#e8a33d", "#ffd45e", "#3fb8a8", "#d6dde4"], layer = h("div", { class: "confetti", "aria-hidden": "true" });
  for (let i = 0; i < 34; i++) {
    const p = h("i", {}); p.style.cssText = `left:${(Math.random() * 100).toFixed(1)}%;background:${cols[i % cols.length]};animation-delay:${(Math.random() * 0.5).toFixed(2)}s;animation-duration:${(1.6 + Math.random() * 1.4).toFixed(2)}s;transform:rotate(${Math.round(Math.random() * 360)}deg)`;
    layer.append(p);
  }
  box.append(layer); setTimeout(() => layer.remove(), 3600);
}

function showGameOver(reason) {
  const m = $("modal");
  m.replaceChildren(h("div", { class: "modal" }, h("h1", {}, "Mandate ended"), h("p", {}, reason || "The game is over."),
    h("button", { class: "primary", type: "button", onclick: () => { m.hidden = true; m.replaceChildren(); location.hash = "#/"; } }, "Back to home")));
  m.hidden = false;
}

// The world data is needed by the picker, tooltips and the map: start fetching it at once.
loadWorld().then(() => { if (S.state) renderPlay(); }).catch(() => { /* the map body reports its own failure */ });
route();
