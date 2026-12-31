import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { applyAdvisor, applyChat, applyTurnResult, MAX_THREAD_UPDATES } from "../src/apply.ts";
import { askAdvisor, loadScenario, playTurn } from "../src/engine.ts";
import { migrate } from "../src/migrate.ts";
import { advisorPrompt, chatRequests, compactState, threadView, turnPrompt } from "../src/prompts.ts";
import { FakeProvider, fakeTurn } from "../src/providers/fake.ts";
import { createApp } from "../src/server.ts";
import { TurnResultSchema, WorldStateSchema, type Thread } from "../src/schema.ts";
import { Store } from "../src/store.ts";
import { makeState, UUID } from "./helpers.ts";

const sc = await loadScenario();
const turn = (over: Record<string, unknown>) => TurnResultSchema.parse(fakeTurn(over));
const report = (o: Record<string, unknown>) => ({ id: "t-rail", title: "Rail reform", status: "open", summary: "Under way", origin: "player", owner: "c2", nextStep: "Bill in committee next month", update: "Minister 2 says drafting is on track.", ...o });

describe("living storylines (A1-A3)", () => {
  it("opens a player thread with owner, next step and a first update; appends later updates, keeps origin", () => {
    let s = applyTurnResult(makeState(), turn({ threadUpdates: [report({})] }));
    const t = s.threads.find((x) => x.id === "t-rail")!;
    assert.equal(t.origin, "player");
    assert.equal(t.owner, "c2");
    assert.equal(t.nextStep, "Bill in committee next month");
    assert.deepEqual(t.updates.map((u) => u.turn), [1]);
    s = applyTurnResult(s, turn({ threadUpdates: [report({ origin: "world", owner: "nobody", update: "It slipped.", nextStep: "Vote in June" })] }));
    const t2 = s.threads.find((x) => x.id === "t-rail")!;
    assert.equal(t2.origin, "player", "origin is kept");
    assert.equal(t2.owner, "c2", "an unknown owner id keeps the previous owner");
    assert.equal(t2.updates.length, 2);
    assert.equal(t2.updates[1]!.text, "It slipped.");
    assert.equal(t2.nextStep, "Vote in June");
  });

  it("an empty update adds no history; history is capped; resolved clears the next step", () => {
    let s = makeState();
    for (let i = 0; i < MAX_THREAD_UPDATES + 3; i++) s = applyTurnResult(s, turn({ threadUpdates: [report({ update: `u${i}` })] }));
    assert.equal(s.threads.find((x) => x.id === "t-rail")!.updates.length, MAX_THREAD_UPDATES);
    assert.equal(s.threads.find((x) => x.id === "t-rail")!.updates.at(-1)!.text, `u${MAX_THREAD_UPDATES + 2}`);
    const n = s.threads.find((x) => x.id === "t-rail")!.updates.length;
    s = applyTurnResult(s, turn({ threadUpdates: [report({ update: "", status: "resolved" })] }));
    const t = s.threads.find((x) => x.id === "t-rail")!;
    assert.equal(t.updates.length, n);
    assert.equal(t.nextStep, "");
  });

  it("a world thread can be reclassified as the player's project, never back", () => {
    let s = applyTurnResult(makeState(), turn({ threadUpdates: [report({ origin: "world", owner: null })] }));
    assert.equal(s.threads.find((x) => x.id === "t-rail")!.origin, "world");
    s = applyTurnResult(s, turn({ threadUpdates: [report({ origin: "player" })] }));
    assert.equal(s.threads.find((x) => x.id === "t-rail")!.origin, "player");
    s = applyTurnResult(s, turn({ threadUpdates: [report({ origin: "world" })] }));
    assert.equal(s.threads.find((x) => x.id === "t-rail")!.origin, "player");
  });

  it("a thinner reply (old shape) still parses and defaults to a world thread", () => {
    const r = TurnResultSchema.parse(fakeTurn({ threadUpdates: [{ id: "t1", title: "T", status: "open", summary: "s" }] }));
    const s = applyTurnResult(makeState(), r);
    assert.equal(s.threads.find((x) => x.id === "t1")!.origin, "world");
  });

  it("genesis threads become world threads with empty history", () => {
    const s = makeState();
    assert.ok(s.threads.every((t) => t.origin === "world" && t.owner === null && t.nextStep === "" && t.updates.length === 0));
  });

  it("only the last two updates reach the model", () => {
    const t: Thread = { id: "a", title: "A", status: "open", summary: "s", origin: "player", owner: "c1", nextStep: "n", updates: [1, 2, 3, 4].map((i) => ({ turn: i, date: "2026-01-01", text: `u${i}` })) };
    assert.deepEqual(threadView(t).recent, ["T3: u3", "T4: u4"]);
    assert.equal(threadView({ ...t, origin: "world" }).recent, undefined);
    assert.equal(threadView({ ...t, origin: "world", owner: null, nextStep: "", updates: [] }).hasOwnProperty("origin"), false);
  });
});

describe("chat requests reach the turn (A5)", () => {
  it("includes this span's cast chat, bounded; absent when none", async () => {
    let s = makeState();
    assert.deepEqual(chatRequests(s), []);
    assert.doesNotMatch(turnPrompt(sc, s, ""), /private chat/);
    s = applyChat(s, "c2", "Please start the rail study " + "x".repeat(500), { reply: "Understood, I will.", memoryNote: null, loyaltyDelta: 0 });
    const lines = chatRequests(s);
    assert.equal(lines.length, 2);
    assert.ok(lines[0]!.length < 260);
    assert.match(lines[0]!, /Minister 2 \(c2\)/);
    const p = new FakeProvider();
    await playTurn(p, sc, s, "");
    assert.match(p.lastPrompt, /rail study/);
    // after the turn the exchange belongs to the past
    const after = await playTurn(new FakeProvider(), sc, s, "");
    assert.deepEqual(chatRequests(after), []);
    for (let i = 0; i < 10; i++) s = applyChat(s, "c3", `ask ${i}`, { reply: `ok ${i}`, memoryNote: null, loyaltyDelta: 0 });
    assert.equal(chatRequests(s).length, 6);
  });
});

describe("migration of storyline fields", () => {
  it("loads a v2 save written before spec 006", async () => {
    const old: any = JSON.parse(JSON.stringify(makeState()));
    old.threads = old.threads.map((t: any) => ({ id: t.id, title: t.title, status: t.status, summary: t.summary }));
    old.advisorLog = [
      { question: "a", answer: "b", turn: 0, date: "2026-03-01", kind: "question", proposedOrders: null },
      { question: "c", answer: "d", turn: 0, date: "2026-03-01", kind: "review", proposedOrders: "x" },
    ];
    assert.equal(WorldStateSchema.safeParse(old).success, false);
    const m = WorldStateSchema.parse(migrate(old));
    assert.equal(m.threads[0]!.origin, "world");
    assert.deepEqual(m.threads[0]!.updates, []);
    assert.deepEqual(m.advisorLog.map((e) => e.conversation), ["legacy-0", "legacy-1"]);
    assert.deepEqual(migrate(m), m, "idempotent");
    // through the store, from disk
    const dir = await mkdtemp(join(tmpdir(), "mandate-mig-"));
    const store = new Store(dir);
    await store.init();
    await writeFile(join(store.saves, `${UUID}.json`), JSON.stringify(old));
    const loaded = await store.get(UUID);
    assert.equal(loaded!.advisorLog[1]!.conversation, "legacy-1");
  });
});

describe("advisor conversations (C)", () => {
  it("a follow-up carries the whole exchange and the draft; proposals are additions", async () => {
    const p = new FakeProvider();
    let s = await askAdvisor(p, sc, makeState(), "How do I fund the rail plan?", "question", "Raise the fuel tax.");
    const conv = s.advisorLog[0]!.conversation;
    assert.match(p.lastPrompt, /Raise the fuel tax\./);
    assert.match(p.lastPrompt, /ONLY the order lines to add/);
    s = await askAdvisor(p, sc, s, "What if the unions object?", "question", "Raise the fuel tax.\nOpen rail talks.", conv);
    assert.equal(s.advisorLog[1]!.conversation, conv);
    assert.match(p.lastPrompt, /How do I fund the rail plan\?/);
    assert.match(p.lastPrompt, /Advice number 1/);
    assert.match(p.lastPrompt, /What if the unions object\?/);
    assert.match(p.lastPrompt, /Open rail talks\./);
    const fresh = await askAdvisor(p, sc, s, "Different topic", "question", "");
    assert.notEqual(fresh.advisorLog[2]!.conversation, conv);
  });

  it("review mode keeps asking for a full revised draft", () => {
    const pr = advisorPrompt(sc, makeState(), "", "review", "Cut taxes.");
    assert.match(pr, /improved, ready-to-paste version/);
    assert.doesNotMatch(pr, /ONLY the order lines to add/);
  });

  it("turn brief entries get their own conversation", () => {
    const s = applyTurnResult(makeState(), turn({}));
    assert.equal(s.advisorLog.at(-1)!.conversation, "brief-1");
    assert.equal(applyAdvisor(s, "q", { answer: "a", proposedOrders: null }).advisorLog.at(-1)!.conversation.length > 10, true);
  });
});

describe("prompt growth (SC-5)", () => {
  it("10 storylines with updates and owners add under 10% to the turn prompt", () => {
    const mk = (i: number): Thread => ({
      id: `t-${i}`,
      title: `Storyline number ${i}`,
      status: "open",
      summary: "The coalition argues over the scope of the reform while the ministry drafts the text and the unions threaten a walkout.",
      origin: i < 4 ? "player" : "world",
      owner: i < 4 ? "c2" : null,
      nextStep: i < 4 ? "Committee hearing in about three weeks" : "",
      updates: (i < 4 ? [1, 2, 3] : [2]).map((n) => ({ turn: n, date: "2026-03-01", text: "The ministry says the draft is two weeks late: the budget office wants costings first." })),
    });
    // a mid-game save: a long chronicle and two long turn reports, as in play
    const base = makeState();
    const report = (n: number) => ({ turn: n, date: "2026-03-01", kind: "turn" as const, title: "T", text: "The minister delivered a long account of the situation. ".repeat(22) });
    const rich = (txt: string, n: number) => txt.repeat(n);
    const s = makeState({
      cast: base.cast.map((c) => ({ ...c, bio: rich("Ambitious, loyal to the party, quietly keeps a ledger of favours owed. ", 4), memory: ["The president promised funding for the ministry.", "Was snubbed at the last cabinet dinner."] })),
      regions: base.regions.map((r) => ({ ...r, note: "A specific current issue with a number: 4.2% unemployment and a strike looming." })),
      factions: base.factions.map((f) => ({ ...f, agenda: "Wants a larger share of the budget and a seat at every table where reforms are drafted." })),
      worldNews: Array.from({ length: 8 }, (_, i) => ({ turn: 1, date: "2026-03-01", iso2: "FR", country: "France", headline: `Paris reshuffles its cabinet after budget row ${i}`, text: "x", severity: "minor" as const })),
      threads: Array.from({ length: 10 }, (_, i) => mk(i)), chronicle: "The mandate continues with many events. ".repeat(65), log: [...base.log, report(1), report(2)], turn: 2,
    });
    const after = turnPrompt(sc, s, "Raise teachers' salaries 5%.");
    const oldShape = JSON.stringify(s.threads.map((t) => ({ id: t.id, title: t.title, status: t.status, summary: t.summary })));
    const newShape = JSON.stringify(compactState(s).openThreads);
    const before = after.length - newShape.length + oldShape.length;
    console.log(`turn prompt on a 10-storyline save: before ${before} chars, after ${after.length} chars (+${(((after.length - before) / before) * 100).toFixed(1)}%)`);
    assert.ok(after.length <= before * 1.1, `${after.length} vs ${before}`);
  });
});

describe("HTTP: a player thread with an update", () => {
  it("shows up after a turn and gains a new update the next turn", async () => {
    const p = new FakeProvider({
      TurnResult: (_r: unknown, call: number) => fakeTurn({ threadUpdates: [report({ update: `Progress note ${call}` })] }),
    });
    const dir = await mkdtemp(join(tmpdir(), "mandate-story-http-"));
    const { server, store } = createApp({ store: new Store(dir), provider: () => p });
    await store.init();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const call = async (path: string, body: unknown) => (await (await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as any;
    try {
      const id = (await call("/api/saves", { country: "Testland", difficulty: "normal" })).id as string;
      const a = await call(`/api/saves/${id}/turn`, { orders: "Launch the rail reform", span: "month" });
      const t1 = a.threads.find((t: any) => t.id === "t-rail");
      assert.equal(t1.origin, "player");
      assert.equal(t1.updates.length, 1);
      const b = await call(`/api/saves/${id}/turn`, { orders: "", span: "month" });
      assert.equal(b.threads.find((t: any) => t.id === "t-rail").updates.length, 2);
      const adv = await call(`/api/saves/${id}/advisor`, { question: "Fund it?", orders: "Launch the rail reform" });
      const adv2 = await call(`/api/saves/${id}/advisor`, { question: "And the unions?", orders: "Launch the rail reform", conversation: adv.advisorLog.at(-1).conversation });
      assert.equal(adv2.advisorLog.at(-1).conversation, adv.advisorLog.at(-1).conversation);
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/saves/${id}/advisor`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: "x", conversation: "bad id!" }) })).status, 400);
    } finally {
      server.close();
    }
  });
});
