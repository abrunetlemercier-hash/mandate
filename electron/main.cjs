// Desktop shell for Mandate. Plain CommonJS, no build step.
// It starts the game server (dist/server.mjs) as a child process using Electron itself as Node,
// waits until it answers, then shows it in a window. Saves live in the per-user app data folder.
"use strict";
const { app, BrowserWindow, shell } = require("electron");
const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const IS_WIN = process.platform === "win32";
const START_TIMEOUT_MS = 30_000;
const LOG_LINES = 60;

let win = null;
let server = null; // { child, port, log: string[], exited: boolean }
let quitting = false;

// ---------- helpers ----------

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function esc(t) {
  return String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

function page(title, body) {
  const html = `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font:15px system-ui,sans-serif;background:#12151c;color:#e8e6df;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
main{max-width:720px;padding:24px}h1{font-size:22px;margin:0 0 12px}pre{background:#0b0d12;padding:12px;border-radius:6px;white-space:pre-wrap;max-height:50vh;overflow:auto;font-size:12px}</style>
<main>${body}</main>`;
  return "data:text/html;charset=utf-8," + encodeURIComponent(html);
}

/** The user's login-shell PATH: GUI apps on macOS/Linux do not inherit it. Never throws. */
function loginShellPath() {
  if (IS_WIN) return Promise.resolve("");
  const shellBin = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
  return new Promise((resolve) => {
    // Fixed arguments; markers skip any noise a profile prints.
    execFile(shellBin, ["-ilc", 'printf "__MANDATE_PATH__%s__MANDATE_PATH__" "$PATH"'], { timeout: 3000, windowsHide: true }, (err, stdout) => {
      const m = !err && /__MANDATE_PATH__(.*?)__MANDATE_PATH__/s.exec(String(stdout));
      resolve(m ? m[1] : "");
    });
  });
}

function fallbackDirs() {
  const h = os.homedir();
  return [path.join(h, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", path.join(h, ".npm-global", "bin")];
}

/** `node` that runs Electron as Node, so CLIs with a `#!/usr/bin/env node` shebang work with no system Node. */
function writeNodeShim(binDir) {
  fs.mkdirSync(binDir, { recursive: true });
  if (IS_WIN) {
    fs.writeFileSync(path.join(binDir, "node.cmd"), `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" %*\r\n`);
    return;
  }
  const q = process.execPath.replace(/(["\\$`])/g, "\\$1");
  const file = path.join(binDir, "node");
  fs.writeFileSync(file, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${q}" "$@"\n`, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
}

function buildEnv(userData, port, shellPath) {
  const binDir = path.join(userData, "bin");
  const enginesDir = path.join(userData, "engines");
  const engineBin = IS_WIN ? enginesDir : path.join(enginesDir, "bin");
  const parts = [binDir, engineBin, ...shellPath.split(path.delimiter), ...(IS_WIN ? [] : fallbackDirs()), ...(process.env.PATH || "").split(path.delimiter)];
  const seen = new Set();
  const PATH = parts.filter((p) => p && !seen.has(p) && seen.add(p)).join(path.delimiter);
  return {
    ...process.env,
    PATH,
    ELECTRON_RUN_AS_NODE: "1",
    PORT: String(port),
    MANDATE_DATA_DIR: path.join(userData, "data"),
    MANDATE_APP: "1",
    MANDATE_NODE: process.execPath,
    MANDATE_NPM_CLI: path.join(ROOT, "node_modules", "npm", "bin", "npm-cli.js"),
    MANDATE_ENGINES_DIR: enginesDir,
  };
}

function ping(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/", timeout: 1500 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => { req.destroy(); resolve(false); });
  });
}

async function waitUntilUp(s) {
  const t0 = Date.now();
  while (Date.now() - t0 < START_TIMEOUT_MS) {
    if (s.exited) return false;
    if (await ping(s.port)) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

// ---------- server child ----------

async function startServer() {
  const userData = app.getPath("userData");
  fs.mkdirSync(path.join(userData, "data"), { recursive: true });
  writeNodeShim(path.join(userData, "bin"));
  const [port, shellPath] = await Promise.all([freePort(), loginShellPath()]);
  const s = { child: null, port, log: [], exited: false };
  const push = (d) => {
    for (const line of String(d).split(/\r?\n/)) if (line.trim()) s.log.push(line);
    if (s.log.length > LOG_LINES) s.log.splice(0, s.log.length - LOG_LINES);
  };
  // detached on Unix: own process group, so quitting can stop the server and the CLIs it started.
  const child = spawn(process.execPath, [path.join(ROOT, "dist", "server.mjs")], {
    cwd: userData,
    env: buildEnv(userData, port, shellPath),
    stdio: ["pipe", "pipe", "pipe"], // stdin stays open: the server exits when it closes (we died)
    detached: !IS_WIN,
    windowsHide: true,
  });
  s.child = child;
  child.stdout.on("data", push);
  child.stderr.on("data", push);
  child.on("error", (e) => { push(`could not start the server: ${e.message}`); s.exited = true; });
  child.on("exit", (code, sig) => {
    s.exited = true;
    push(`server exited (${sig || code})`);
    if (!quitting && win && !win.isDestroyed()) showError(s);
  });
  server = s;
  return s;
}

function stopServer() {
  const s = server;
  if (!s || !s.child || s.exited) return;
  const pid = s.child.pid;
  try {
    if (IS_WIN) {
      execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => {});
    } else {
      process.kill(-pid, "SIGTERM");
      setTimeout(() => { try { process.kill(-pid, "SIGKILL"); } catch {} }, 3000).unref();
    }
  } catch {
    try { s.child.kill("SIGKILL"); } catch {}
  }
}

// ---------- window ----------

function showError(s) {
  win.loadURL(page("Mandate", `<h1>The game could not start</h1><p>Quit Mandate and open it again. If this keeps happening, report the lines below.</p><pre>${esc(s.log.join("\n") || "(no output)")}</pre>`));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: "Mandate",
    backgroundColor: "#12151c",
    icon: path.join(ROOT, "build", "icon.png"),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  const external = (url) => {
    if (/^(https?:|mailto:)/i.test(url)) shell.openExternal(url);
  };
  win.webContents.setWindowOpenHandler(({ url }) => { external(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => {
    if (server && new URL(url).origin !== `http://127.0.0.1:${server.port}`) { e.preventDefault(); external(url); }
  });
  win.on("closed", () => { win = null; });
  win.loadURL(page("Mandate", "<h1>Starting Mandate…</h1>"));
}

async function boot() {
  createWindow();
  try {
    const s = server && !server.exited ? server : await startServer();
    if (!(await waitUntilUp(s))) { stopServer(); if (win) showError(s); return; }
    if (win) await win.loadURL(`http://127.0.0.1:${s.port}/`);
  } catch (e) {
    if (win) win.loadURL(page("Mandate", `<h1>The game could not start</h1><pre>${esc(e && e.stack || e)}</pre>`));
  }
}

// ---------- lifecycle ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(boot);
  app.on("activate", () => { if (!win) boot(); }); // macOS: Dock click after the window was closed
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
  app.on("before-quit", () => { quitting = true; stopServer(); });
  process.on("SIGTERM", () => app.quit());
}
