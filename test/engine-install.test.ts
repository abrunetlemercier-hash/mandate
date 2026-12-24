import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Store } from "../src/store.ts";
import { createApp } from "../src/server.ts";
import type { Spawner } from "../src/engines.ts";

type Call = { cmd: string; args: string[] };

/** A fake machine: tracks installed/signed-in state, and scripts what npm and the login commands do. */
function machine(o: { installed?: boolean; signedIn?: boolean; npm?: "ok" | "eacces" | "missing"; loginUrl?: string; loginExit?: number } = {}) {
  const st = { installed: o.installed ?? false, signedIn: o.signedIn ?? false };
  const calls: Call[] = [];
  const kills: string[] = [];
  const stdinWrites: string[] = [];
  const stdinFlags: boolean[] = [];
  let releaseLogin: () => void = () => {};
  const spawner: Spawner = (cmd, args, opts) => {
    calls.push({ cmd, args });
    if (cmd !== "npm") stdinFlags.push(!!opts.stdin);
    let kill = () => {};
    const exit = new Promise<{ code: number | null; error?: string }>((resolve) => {
      kill = () => { kills.push(cmd); resolve({ code: null, error: "killed" }); };
      if (cmd === "npm") {
        if (o.npm === "missing") return resolve({ code: null, error: "spawn npm ENOENT" });
        if (o.npm === "eacces") {
          opts.onData("npm ERR! code EACCES\nnpm ERR! syscall mkdir\n");
          return resolve({ code: 243 });
        }
        opts.onData("added 1 package\n");
        st.installed = true;
        return resolve({ code: 0 });
      }
      opts.onData(`Opening browser. If it does not open visit ${o.loginUrl ?? "https://example.test/login?x=1"} to continue\nPaste code here if prompted > `);
      releaseLogin = () => { st.signedIn = (o.loginExit ?? 0) === 0; resolve({ code: o.loginExit ?? 0 }); };
    });
    return { exit, kill, write: opts.stdin ? (t: string) => { stdinWrites.push(t); } : undefined };
  };
  return { st, calls, kills, stdinWrites, stdinFlags, spawner, finishLogin: () => releaseLogin() };
}

async function boot(m: ReturnType<typeof machine>) {
  const dir = await mkdtemp(join(tmpdir(), "mandate-install-"));
  const { server, store, killJobs } = createApp({
    store: new Store(dir),
    probe: async () => (m.st.installed ? "1.2.3" : null),
    statusProbe: async () => (m.st.installed ? m.st.signedIn : null),
    spawner: m.spawner,
  });
  await store.init();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as any };
  };
  const engine = async (id: string) => (await call("GET", "/api/engines?fresh=1")).json.find((e: any) => e.id === id);
  const until = async (id: string, pred: (e: any) => boolean) => {
    for (let i = 0; i < 200; i++) {
      const e = await engine(id);
      if (pred(e)) return e;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("timed out waiting for job state");
  };
  return { call, engine, until, killJobs, close: () => new Promise<void>((r) => server.close(() => r())) };
}

describe("POST /api/engines/install", () => {
  it("installs, signs in, and finishes (npm args come from a fixed map)", async () => {
    const m = machine();
    const t = await boot(m);
    try {
      const r = await t.call("POST", "/api/engines/install", { engine: "claude" });
      assert.equal(r.status, 200);
      const e = await t.until("claude", (x) => x.job?.phase === "signing-in");
      assert.equal(e.installed, true);
      assert.equal(e.job.loginUrl, "https://example.test/login?x=1");
      assert.ok(e.job.log.length > 0);
      assert.deepEqual(m.calls[0], { cmd: "npm", args: ["install", "-g", "@anthropic-ai/claude-code"] });
      assert.deepEqual(m.calls[1], { cmd: "claude", args: ["auth", "login", "--claudeai"] });
      m.finishLogin();
      const done = await t.until("claude", (x) => x.job?.phase === "done");
      assert.equal(done.signedIn, true);
    } finally { await t.close(); }
  });

  it("uses the codex package and login command", async () => {
    const m = machine();
    const t = await boot(m);
    try {
      await t.call("POST", "/api/engines/install", { engine: "codex" });
      await t.until("codex", (x) => x.job?.phase === "signing-in");
      assert.deepEqual(m.calls[0], { cmd: "npm", args: ["install", "-g", "@openai/codex"] });
      assert.deepEqual(m.calls[1], { cmd: "codex", args: ["login"] });
      m.finishLogin();
      await t.until("codex", (x) => x.job?.phase === "done");
    } finally { await t.close(); }
  });

  it("skips npm when the engine is already installed", async () => {
    const m = machine({ installed: true, signedIn: false });
    const t = await boot(m);
    try {
      await t.call("POST", "/api/engines/install", { engine: "claude" });
      await t.until("claude", (x) => x.job?.phase === "signing-in");
      assert.ok(m.calls.every((c) => c.cmd !== "npm"));
      m.finishLogin();
      await t.until("claude", (x) => x.job?.phase === "done");
    } finally { await t.close(); }
  });

  it("fails with a plain hint on EACCES", async () => {
    const m = machine({ npm: "eacces" });
    const t = await boot(m);
    try {
      await t.call("POST", "/api/engines/install", { engine: "claude" });
      const e = await t.until("claude", (x) => x.job?.phase === "failed");
      assert.match(e.job.message, /blocks global npm installs/);
      assert.match(e.job.message, /sudo/);
      assert.ok(e.job.log.some((l: string) => l.includes("EACCES")));
      assert.equal(m.calls.length, 1);
    } finally { await t.close(); }
  });

  it("says so when npm itself is missing", async () => {
    const m = machine({ npm: "missing" });
    const t = await boot(m);
    try {
      await t.call("POST", "/api/engines/install", { engine: "codex" });
      const e = await t.until("codex", (x) => x.job?.phase === "failed");
      assert.match(e.job.message, /npm/i);
      assert.match(e.job.message, /not found|Node/i);
    } finally { await t.close(); }
  });

  it("fails when sign-in ends without a login", async () => {
    const m = machine({ installed: true, loginExit: 1 });
    const t = await boot(m);
    try {
      await t.call("POST", "/api/engines/install", { engine: "claude" });
      await t.until("claude", (x) => x.job?.phase === "signing-in");
      m.finishLogin();
      const e = await t.until("claude", (x) => x.job?.phase === "failed");
      assert.match(e.job.message, /sign/i);
    } finally { await t.close(); }
  });

  it("returns 409 while a job runs for that engine, but allows the other engine", async () => {
    const m = machine({ installed: true });
    const t = await boot(m);
    try {
      assert.equal((await t.call("POST", "/api/engines/install", { engine: "claude" })).status, 200);
      await t.until("claude", (x) => x.job?.phase === "signing-in");
      assert.equal((await t.call("POST", "/api/engines/install", { engine: "claude" })).status, 409);
      assert.equal((await t.call("POST", "/api/engines/install", { engine: "codex" })).status, 200);
      m.finishLogin();
    } finally { await t.close(); }
  });

  it("cannot be told what to run", async () => {
    const m = machine();
    const t = await boot(m);
    try {
      assert.equal((await t.call("POST", "/api/engines/install", { engine: "claude", package: "evil" })).status, 400);
      assert.equal((await t.call("POST", "/api/engines/install", { engine: "claude; rm -rf /" })).status, 400);
      assert.equal((await t.call("POST", "/api/engines/install", { engine: "claude", command: "x" })).status, 400);
      assert.equal((await t.call("POST", "/api/engines/install", {})).status, 400);
      assert.equal((await t.call("GET", "/api/engines/install")).status, 405);
      assert.equal(m.calls.length, 0);
    } finally { await t.close(); }
  });

  it("kills running children on shutdown", async () => {
    const m = machine({ installed: true });
    const t = await boot(m);
    try {
      await t.call("POST", "/api/engines/install", { engine: "claude" });
      await t.until("claude", (x) => x.job?.phase === "signing-in");
      t.killJobs();
      assert.deepEqual(m.kills, ["claude"]);
    } finally { await t.close(); }
  });

  it("forwards a pasted code to the Claude login stdin and shows the field only then", async () => {
    const m = machine({ installed: true });
    const t = await boot(m);
    try {
      await t.call("POST", "/api/engines/install", { engine: "claude" });
      const e = await t.until("claude", (x) => x.job?.phase === "signing-in" && x.job.awaitingCode);
      assert.equal(e.job.awaitingCode, true);
      assert.deepEqual(m.stdinFlags, [true]);
      const r = await t.call("POST", "/api/engines/login-code", { engine: "claude", code: "  abc-123#xyz  " });
      assert.equal(r.status, 200);
      assert.deepEqual(m.stdinWrites, ["abc-123#xyz\n"]);
      m.finishLogin();
      await t.until("claude", (x) => x.job?.phase === "done");
    } finally { await t.close(); }
  });

  it("does not pipe stdin for codex, so no code field and no code accepted", async () => {
    const m = machine({ installed: true });
    const t = await boot(m);
    try {
      await t.call("POST", "/api/engines/install", { engine: "codex" });
      const e = await t.until("codex", (x) => x.job?.phase === "signing-in");
      assert.equal(e.job.awaitingCode, false);
      assert.deepEqual(m.stdinFlags, [false]);
      assert.equal((await t.call("POST", "/api/engines/login-code", { engine: "codex", code: "abc" })).status, 409);
      m.finishLogin();
    } finally { await t.close(); }
  });

  it("rejects a code when no sign-in is running", async () => {
    const m = machine();
    const t = await boot(m);
    try {
      assert.equal((await t.call("POST", "/api/engines/login-code", { engine: "claude", code: "abc" })).status, 409);
      assert.deepEqual(m.stdinWrites, []);
    } finally { await t.close(); }
  });

  it("rejects invalid codes", async () => {
    const m = machine({ installed: true });
    const t = await boot(m);
    try {
      await t.call("POST", "/api/engines/install", { engine: "claude" });
      await t.until("claude", (x) => x.job?.phase === "signing-in");
      for (const code of ["", "   ", "a\nb", "a\rb", "a\u0000b", "x".repeat(513), 5, null]) {
        assert.equal((await t.call("POST", "/api/engines/login-code", { engine: "claude", code })).status, 400, JSON.stringify(code));
      }
      assert.equal((await t.call("POST", "/api/engines/login-code", { engine: "claude", code: "ok", extra: 1 })).status, 400);
      assert.equal((await t.call("GET", "/api/engines/login-code")).status, 405);
      assert.deepEqual(m.stdinWrites, []);
      m.finishLogin();
    } finally { await t.close(); }
  });
});
