import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { askAdvisor, GameError, loadScenario } from "../src/engine.ts";
import { advisorPrompt } from "../src/prompts.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import { createApp } from "../src/server.ts";
import { Store } from "../src/store.ts";
import { deepFreeze, makeState, UUID } from "./helpers.ts";

const sc = await loadScenario();

describe("advisor", () => {
  it("leaves turn and date unchanged, appends an entry, does not mutate the input", async () => {
    const s = deepFreeze(makeState());
    const p = new FakeProvider();
    const out = await askAdvisor(p, sc, s, "  What now?  ");
    assert.equal(out.turn, s.turn);
    assert.equal(out.date, s.date);
    assert.equal(out.advisorLog.length, 1);
    assert.equal(out.advisorLog[0]!.question, "What now?");
    assert.match(out.advisorLog[0]!.answer, /Advice/);
    assert.equal(s.advisorLog.length, 0);
    assert.match(p.lastPrompt, /What now\?/);
    await assert.rejects(askAdvisor(p, sc, s, "   "), GameError);
  });

  it("uses a cast member whose role matches, else a generic Chief of Staff", async () => {
    const s = makeState();
    assert.match(advisorPrompt(sc, s, "q"), /Chief of Staff/);
    const named = makeState({ cast: s.cast.map((c, i) => (i === 2 ? { ...c, role: "Chief of Staff" } : c)) });
    assert.match(advisorPrompt(sc, named, "q"), /Minister 3/);
  });

  it("caps advisorLog at 30, newest kept", async () => {
    let s = makeState();
    for (let i = 0; i < 33; i++) s = await askAdvisor(new FakeProvider(), sc, s, `q${i}`);
    assert.equal(s.advisorLog.length, 30);
    assert.equal(s.advisorLog[0]!.question, "q3");
    assert.equal(s.advisorLog[29]!.question, "q32");
  });

  it("prompt stays bounded: last 5 entries, long answers truncated, no log or chats", () => {
    const big = "x".repeat(50_000);
    const log = Array.from({ length: 30 }, (_, i) => ({ question: `question-${i}`, answer: big, turn: 0, date: "2026-03" }));
    const s = makeState({ advisorLog: log, chats: { c1: [{ from: "player", text: big, turn: 0 }] } });
    const prompt = advisorPrompt(sc, s, "now");
    assert.ok(prompt.length < 30_000, `prompt is ${prompt.length} chars`);
    assert.ok(prompt.includes("question-29") && prompt.includes("question-25"));
    assert.ok(!prompt.includes("question-24"));
    assert.ok(!prompt.includes("openingNarrative"));
  });

  it("old saves without advisorLog load with []", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mandate-adv-"));
    const store = new Store(dir);
    await store.init();
    const { advisorLog: _drop, ...old } = makeState();
    await writeFile(join(store.saves, `${UUID}.json`), JSON.stringify(old));
    const loaded = await store.get(UUID);
    assert.deepEqual(loaded!.advisorLog, []);
    assert.equal((await store.list()).length, 1);
  });

  it("HTTP: advisor endpoint saves the answer, validates input, shares the busy lock", async () => {
    const p = new FakeProvider();
    const dir = await mkdtemp(join(tmpdir(), "mandate-adv-http-"));
    const { server, store } = createApp({ store: new Store(dir), provider: () => p });
    await store.init();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const call = async (path: string, body: unknown) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: res.status, json: (await res.json()) as any };
    };
    try {
      const id = (await call("/api/saves", { country: "Testland", difficulty: "normal" })).json.id as string;
      assert.equal((await call(`/api/saves/${id}/advisor`, { question: "" })).status, 400);
      assert.equal((await call(`/api/saves/${id}/advisor`, { question: "x".repeat(2001) })).status, 400);
      const r = await call(`/api/saves/${id}/advisor`, { question: "Help?" });
      assert.equal(r.status, 200);
      assert.equal(r.json.turn, 0);
      assert.equal(r.json.advisorLog.length, 1);
      assert.equal((await store.get(id))!.advisorLog.length, 1);

      let release!: () => void;
      const gate = new Promise<void>((res) => (release = res));
      const orig = p.generate.bind(p);
      p.generate = (async (req: any) => {
        if (req.schemaName === "AdvisorReply") await gate;
        return orig(req);
      }) as typeof p.generate;
      const first = call(`/api/saves/${id}/advisor`, { question: "slow" });
      await new Promise((res) => setTimeout(res, 100));
      assert.equal((await call(`/api/saves/${id}/turn`, { orders: "" })).status, 409);
      release();
      assert.equal((await first).status, 200);
      const file = await readFile(join(store.saves, `${id}.json`), "utf8");
      assert.equal(JSON.parse(file).advisorLog.length, 2);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
