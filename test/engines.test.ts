import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { LLMError } from "../src/providers/types.ts";
import type { LLMProvider } from "../src/providers/types.ts";
import type { Settings } from "../src/schema.ts";
import { Store } from "../src/store.ts";
import { createApp } from "../src/server.ts";

async function boot(opts: { probe?: (bin: string) => Promise<string | null>; statusProbe?: (engine: string, bin: string) => Promise<boolean | null>; provider?: (s: Settings) => LLMProvider; now?: () => number } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "mandate-engines-"));
  const { server, store } = createApp({ store: new Store(dir), statusProbe: async () => true, ...opts });
  await store.init();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as any };
  };
  const rawGet = (path: string, host: string) =>
    new Promise<number>((resolve, reject) => {
      const rq = httpRequest({ host: "127.0.0.1", port, path, headers: { host } }, (r) => { r.resume(); resolve(r.statusCode ?? 0); });
      rq.on("error", reject);
      rq.end();
    });
  return { call, rawGet, close: () => new Promise<void>((r) => server.close(() => r())) };
}

describe("GET /api/engines", () => {
  it("reports installed engines with versions and labels, and not-installed ones", async () => {
    const bins: string[] = [];
    const t = await boot({ probe: async (bin) => { bins.push(bin); return bin.includes("claude") ? "2.1.4 (Claude Code)" : null; } });
    try {
      const r = await t.call("GET", "/api/engines");
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, [
        { id: "claude", label: "Claude (Claude Pro/Max subscription)", installed: true, version: "2.1.4", signedIn: true, job: null },
        { id: "codex", label: "ChatGPT (Codex CLI, ChatGPT Plus/Pro subscription)", installed: false, version: null, signedIn: null, job: null },
      ]);
    } finally { await t.close(); }
  });

  it("reports signedIn false, and null when the status call fails", async () => {
    const t = await boot({ probe: async () => "1.0.0", statusProbe: async (engine) => (engine === "claude" ? false : null) });
    try {
      const r = await t.call("GET", "/api/engines");
      assert.deepEqual(r.json.map((e: any) => e.signedIn), [false, null]);
    } finally { await t.close(); }
  });

  it("caches for 30 s, and ?fresh=1 bypasses the cache", async () => {
    let n = 0;
    let clock = 1_000;
    const t = await boot({ probe: async () => { n++; return "1.0.0"; }, now: () => clock });
    try {
      await t.call("GET", "/api/engines");
      await t.call("GET", "/api/engines");
      assert.equal(n, 2); // one probe per engine, second call served from cache
      clock += 29_000;
      await t.call("GET", "/api/engines");
      assert.equal(n, 2);
      await t.call("GET", "/api/engines?fresh=1");
      assert.equal(n, 4);
      clock += 31_000;
      await t.call("GET", "/api/engines");
      assert.equal(n, 6);
    } finally { await t.close(); }
  });

  it("refuses a foreign Host", async () => {
    const t = await boot({ probe: async () => null });
    try {
      assert.equal(await t.rawGet("/api/engines", "evil.example"), 403);
    } finally { await t.close(); }
  });
});

describe("POST /api/engines/test", () => {
  const okProvider: LLMProvider = { name: "fake", generate: async () => ({ ok: true }) as never };
  const failing = (msg: string): LLMProvider => ({ name: "fake", generate: async () => { throw new LLMError(msg); } });

  it("returns ok and elapsed seconds on success, using the fast model", async () => {
    let seen: any;
    const t = await boot({ provider: (s) => { seen = s; return okProvider; } });
    try {
      const r = await t.call("POST", "/api/engines/test", { engine: "claude" });
      assert.equal(r.status, 200);
      assert.equal(r.json.ok, true);
      assert.equal(typeof r.json.secs, "number");
      assert.equal(seen.engine, "claude");
      assert.equal(seen.claudeModel, "haiku");
      await t.call("POST", "/api/engines/test", { engine: "codex" });
      assert.equal(seen.engine, "codex");
      assert.equal(seen.codexModel, "");
    } finally { await t.close(); }
  });

  it("gives plain-language hints", async () => {
    const cases: [string, string, RegExp][] = [
      ["claude", "could not run claude: spawn claude ENOENT", /not installed/i],
      ["claude", "claude reported an error: Invalid API key. Please run /login", /run `claude` once/],
      ["codex", "codex exited 1 without writing output: not logged in", /codex login/],
      ["codex", "codex timed out after 60s", /timed out/i],
      ["codex", "something odd", /something odd/],
    ];
    for (const [engine, msg, re] of cases) {
      const t = await boot({ provider: () => failing(msg) });
      try {
        const r = await t.call("POST", "/api/engines/test", { engine });
        assert.equal(r.status, 200);
        assert.equal(r.json.ok, false);
        assert.match(r.json.error, re);
      } finally { await t.close(); }
    }
  });

  it("rejects an unknown engine and a cross-origin call", async () => {
    const t = await boot({ provider: () => okProvider });
    try {
      assert.equal((await t.call("POST", "/api/engines/test", { engine: "gpt" })).status, 400);
      assert.equal((await t.call("POST", "/api/engines/test", { engine: "claude" }, { origin: "http://evil.example" })).status, 403);
      assert.equal((await t.call("GET", "/api/engines/test")).status, 405);
    } finally { await t.close(); }
  });
});
