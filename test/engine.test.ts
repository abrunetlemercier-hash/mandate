import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { newGame, playTurn, sendMessage, loadScenario, GameError } from "../src/engine.ts";
import { FakeProvider, fakeTurn } from "../src/providers/fake.ts";
import { LLMError } from "../src/providers/types.ts";
import { createApp } from "../src/server.ts";
import { Store } from "../src/store.ts";
import { deepFreeze, makeState } from "./helpers.ts";

const sc = await loadScenario();

describe("engine", () => {
  it("newGame builds a valid turn-0 world from the genesis (SC9: fake provider)", async () => {
    const p = new FakeProvider();
    const w = await newGame(p, sc, { country: " Testland ", difficulty: "hard" }, new Date("2026-12-18T10:00:00Z"));
    assert.equal(w.country, "Testland");
    assert.equal(w.difficulty, "hard");
    assert.equal(w.turn, 0);
    assert.equal(w.date, "2026-12-01"); // the genesis startDate, within 120 days of today
    assert.equal(w.countryIso2, "DE");
    assert.equal(w.election.nextDate, "2030-09-01");
    assert.equal(w.regions.length, 10);
    assert.match(w.id, /^[0-9a-f-]{36}$/);
    assert.match(p.lastPrompt, /Testland/);
    assert.match(p.lastPrompt, /2026-12-18/);
  });

  it("SC3: a turn with orders applies deltas, keeps stats in range and puts the orders in the prompt", async () => {
    const p = new FakeProvider({ TurnResult: fakeTurn({ statDeltas: { approval: 400, stability: -400, economy: 3, security: 0, diplomacy: 0, treasury: 5 } }) });
    const s = makeState();
    const out = await playTurn(p, sc, s, "Raise teachers' salaries 5%.");
    assert.match(p.lastPrompt, /Raise teachers' salaries 5%\./);
    assert.equal(out.turn, 1);
    for (const k of ["approval", "stability", "economy", "security", "diplomacy"] as const) {
      assert.ok(out.stats[k] >= 0 && out.stats[k] <= 100);
    }
    assert.equal(out.stats.approval, 63); // clamped to the fortnight limit (8)
    assert.ok(out.log.some((e) => e.kind === "system" && e.text.includes("teachers")));
    assert.equal(s.turn, 0);
  });

  it("SC4: malformed provider output throws and leaves the input state unchanged", async () => {
    const s = deepFreeze(makeState());
    const before = JSON.stringify(s);
    for (const bad of ["not json at all", { narrative: "missing everything" }, { ...fakeTurn(), extra: 1 }, { ...fakeTurn(), statDeltas: "up" }, null]) {
      const p = new FakeProvider({ TurnResult: bad });
      await assert.rejects(playTurn(p, sc, s, "orders"), LLMError);
      assert.equal(JSON.stringify(s), before);
    }
  });

  it("SC5: a chat reply does not advance the turn or the date", async () => {
    const s = makeState();
    const out = await sendMessage(new FakeProvider(), sc, s, "c1", "What do you think?");
    assert.equal(out.turn, s.turn);
    assert.equal(out.date, s.date);
    assert.equal(out.chats.c1!.length, 2);
    assert.equal(out.log.length, s.log.length);
    await assert.rejects(sendMessage(new FakeProvider(), sc, s, "ghost", "hi"), GameError);
  });

  it("a finished game refuses new turns", async () => {
    const s = makeState({ gameOver: { over: true, reason: "Coup" } });
    await assert.rejects(playTurn(new FakeProvider(), sc, s, ""), GameError);
  });
});

describe("HTTP API with the fake provider", () => {
  async function boot(provider = new FakeProvider()) {
    const dir = await mkdtemp(join(tmpdir(), "mandate-http-"));
    const { server, store } = createApp({ store: new Store(dir), provider: () => provider });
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
    return { call, dir, store, close: () => new Promise<void>((r) => server.close(() => r())) };
  }

  it("SC1/SC6: create, list, load, turn, chat, delete, restart-survival", async () => {
    const t = await boot();
    try {
      assert.deepEqual((await t.call("GET", "/api/saves")).json, []);
      const created = await t.call("POST", "/api/saves", { country: "Testland", difficulty: "normal" });
      assert.equal(created.status, 200);
      const id = created.json.id as string;
      assert.equal((await t.call("GET", "/api/saves")).json[0].id, id);
      const turn = await t.call("POST", `/api/saves/${id}/turn`, { orders: "Do something" });
      assert.equal(turn.json.turn, 1);
      const chat = await t.call("POST", `/api/saves/${id}/chat`, { characterId: "c1", text: "Hello" });
      assert.equal(chat.json.turn, 1);
      assert.equal(chat.json.chats.c1.length, 2);
      // a fresh Store over the same directory sees the saves (survives restart)
      assert.equal((await new Store(t.dir).get(id))!.turn, 1);
      assert.equal((await t.call("DELETE", `/api/saves/${id}`)).json.ok, true);
      assert.equal((await t.call("GET", `/api/saves/${id}`)).status, 404);
    } finally {
      await t.close();
    }
  });

  it("SC4 over HTTP: a malformed turn returns an error and the save file is byte-identical", async () => {
    const p = new FakeProvider();
    const t = await boot(p);
    try {
      const id = (await t.call("POST", "/api/saves", { country: "Testland", difficulty: "easy" })).json.id as string;
      const file = join(t.store.saves, `${id}.json`);
      const before = await readFile(file, "utf8");
      p.overrides.TurnResult = { narrative: "broken" };
      const r = await t.call("POST", `/api/saves/${id}/turn`, { orders: "x" });
      assert.equal(r.status, 502);
      assert.match(r.json.error, /unchanged/);
      assert.equal(await readFile(file, "utf8"), before);
    } finally {
      await t.close();
    }
  });

  it("validates input, rejects bad ids, cross-origin writes", async () => {
    const t = await boot();
    try {
      assert.equal((await t.call("POST", "/api/saves", { country: "", difficulty: "normal" })).status, 400);
      assert.equal((await t.call("POST", "/api/saves", { country: "X", difficulty: "insane" })).status, 400);
      assert.equal((await t.call("GET", "/api/saves/..%2F..%2Fetc%2Fpasswd")).status, 400);
      assert.equal((await t.call("GET", "/api/saves/not-a-uuid")).status, 400);
      assert.equal((await t.call("GET", "/api/saves/123e4567-e89b-42d3-a456-426614174000")).status, 404);
      assert.equal((await t.call("POST", "/api/saves", { country: "X", difficulty: "normal" }, { origin: "http://evil.example" })).status, 403);
      assert.equal((await t.call("PUT", "/api/settings", { engine: "gpt", claudeModel: "sonnet", codexModel: "" })).status, 400);
      const ok = await t.call("PUT", "/api/settings", { engine: "codex", claudeModel: "opus", codexModel: "" });
      assert.equal(ok.json.engine, "codex");
      assert.equal((await t.call("GET", "/api/settings")).json.claudeModel, "opus");
      assert.equal((await t.call("GET", "/../package.json")).status, 404);
      assert.equal((await t.call("GET", "/%2e%2e/package.json")).status, 404);
    } finally {
      await t.close();
    }
  });

  it("returns 409 when a save already has a request in flight", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const p = new FakeProvider();
    const t = await boot(p);
    try {
      const id = (await t.call("POST", "/api/saves", { country: "Testland", difficulty: "normal" })).json.id as string;
      const orig = p.generate.bind(p);
      p.generate = (async (req: any) => {
        if (req.schemaName === "TurnResult") await gate;
        return orig(req);
      }) as typeof p.generate;
      const first = t.call("POST", `/api/saves/${id}/turn`, { orders: "a" });
      await new Promise((r) => setTimeout(r, 100));
      assert.equal((await t.call("POST", `/api/saves/${id}/turn`, { orders: "b" })).status, 409);
      release();
      assert.equal((await first).status, 200);
    } finally {
      await t.close();
    }
  });
});
