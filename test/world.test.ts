import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { applyTurnResult, buildWorld } from "../src/apply.ts";
import { addMonths, advanceDate } from "../src/dates.ts";
import { askAdvisor, GameError, loadScenario, playTurn, sendDiplomacy, startDate } from "../src/engine.ts";
import { migrate } from "../src/migrate.ts";
import { FakeProvider, fakeElection, fakeGenesis, fakeTurn } from "../src/providers/fake.ts";
import { LLMError } from "../src/providers/types.ts";
import { GenesisSchema, TurnResultSchema } from "../src/schema.ts";
import { createApp } from "../src/server.ts";
import { Store } from "../src/store.ts";
import { deepFreeze, makeState, UUID } from "./helpers.ts";

const sc = await loadScenario();
const turn = (over: Record<string, unknown> = {}) => TurnResultSchema.parse(fakeTurn(over));
const near = (nextDate: string) => makeState({ date: "2030-08-20", election: { ...makeState().election, nextDate } });
const won = { held: true, won: true, summary: "A narrow win.", results: [{ party: "Government Party", pct: 38, isPlayer: true }, { party: "Opposition Party", pct: 35, isPlayer: false }], nextElection: null as unknown };

describe("span date math (SC2)", () => {
  it("week = 7 days, fortnight = 14 days", () => {
    assert.equal(advanceDate("2026-12-25", "week"), "2027-01-01");
    assert.equal(advanceDate("2026-12-25", "fortnight"), "2027-01-08");
  });
  it("month and quarter are calendar months with the day clamped", () => {
    assert.equal(advanceDate("2026-01-31", "month"), "2026-02-28");
    assert.equal(advanceDate("2028-01-31", "month"), "2028-02-29"); // leap year
    assert.equal(advanceDate("2026-11-30", "quarter"), "2027-02-28");
    assert.equal(advanceDate("2027-11-30", "quarter"), "2028-02-29");
    assert.equal(advanceDate("2026-12-15", "month"), "2027-01-15");
    assert.equal(advanceDate("2026-08-31", "month"), "2026-09-30");
    assert.equal(addMonths("2028-02-29", 12), "2029-02-28");
  });
  it("leap-day week math", () => {
    assert.equal(advanceDate("2028-02-24", "week"), "2028-03-02");
    assert.equal(advanceDate("2027-02-24", "week"), "2027-03-03");
  });
});

describe("elections (SC3)", () => {
  it("not crossed: the LLM cannot move nextDate, electionResult is ignored, polls update", () => {
    const s = near("2030-09-01"); // 2030-08-20 + 14d = 09-03 crosses; use week => 08-27 not crossed
    const out = applyTurnResult(
      s,
      turn({ pollChanges: [{ party: "Government Party", pct: 140, leader: null, isPlayer: null }], electionResult: { ...won, nextElection: fakeElection({ nextDate: "2031-01-01" }) } }),
      "week",
    );
    assert.equal(out.date, "2030-08-27");
    assert.equal(out.election.nextDate, "2030-09-01");
    assert.equal(out.election.polls[0]!.pct, 40); // 36 + the fortnight/week cap of 4
    assert.equal(out.lastElection, null);
    assert.ok(!out.log.some((e) => e.kind === "election"));
  });

  it("crossed + won: new term, new nextDate in the future, lastElection set", () => {
    const s = near("2030-09-01");
    const out = applyTurnResult(s, turn({ electionResult: { ...won, nextElection: fakeElection({ nextDate: "2034-09-01" }) } }), "fortnight");
    assert.equal(out.election.nextDate, "2034-09-01");
    assert.ok(out.election.nextDate > out.date);
    assert.deepEqual(out.lastElection, { date: "2030-09-01", won: true, summary: "A narrow win.", results: won.results });
    assert.equal(out.election.polls.length, 3, "fresh polls of the new term");
    assert.equal(out.gameOver.over, false);
    assert.ok(out.log.some((e) => e.kind === "election"));
  });

  it("crossed + won with a bad nextDate: old date + 4 years", () => {
    const out = applyTurnResult(near("2030-09-01"), turn({ electionResult: { ...won, nextElection: fakeElection({ nextDate: "2030-01-01" }) } }));
    assert.equal(out.election.nextDate, "2034-09-01");
  });

  it("crossed + lost: game over with the summary and a lastElection", () => {
    const out = applyTurnResult(near("2030-09-01"), turn({ electionResult: { ...won, won: false, summary: "Swept from office." } }));
    assert.deepEqual(out.gameOver, { over: true, reason: "Swept from office." });
    assert.equal(out.lastElection!.won, false);
  });

  it("crossed + missing or not held: LLMError, state unchanged", async () => {
    const s = deepFreeze(near("2030-09-01"));
    const before = JSON.stringify(s);
    for (const electionResult of [null, { ...won, held: false }]) {
      const p = new FakeProvider({ TurnResult: fakeTurn({ electionResult }) });
      await assert.rejects(playTurn(p, sc, s, "go", "fortnight"), LLMError);
      assert.match(p.lastPrompt, /THE ELECTION IS HELD THIS TURN on 2030-09-01/);
      assert.equal(JSON.stringify(s), before);
    }
    // same state, a span that does not reach the vote: no flag, no demand
    const p = new FakeProvider();
    const out = await playTurn(p, sc, s, "go", "week");
    assert.doesNotMatch(p.lastPrompt, /THE ELECTION IS HELD THIS TURN on/);
    assert.equal(out.election.nextDate, "2030-09-01");
  });

  it("campaign season within 183 days; span in the prompt; empty polls asked to be filled", async () => {
    const p = new FakeProvider();
    await playTurn(p, sc, makeState({ date: "2030-04-01", election: fakeElection({ polls: [] }) as any }), "", "month");
    assert.match(p.lastPrompt, /CAMPAIGN SEASON: the next election/);
    assert.match(p.lastPrompt, /Resolve exactly one month from 2030-04-01 to 2030-05-01/);
    assert.match(p.lastPrompt, /polls are empty/);
    const q = new FakeProvider();
    await playTurn(q, sc, makeState(), "", "quarter");
    assert.doesNotMatch(q.lastPrompt, /CAMPAIGN SEASON: the next election/);
    assert.match(q.lastPrompt, /three months from 2026-03-01 to 2026-06-01/);
  });
});

describe("world news, brief, diplomatic messages", () => {
  it("caps a turn at 5 items, the save at 40, logs each, resolves unknown iso from the name", () => {
    const items = Array.from({ length: 8 }, (_, i) => ({ iso2: i === 0 ? "xx" : "FR", country: i === 0 ? "Japan" : "France", headline: `H${i}`, text: "t", severity: "minor" as const }));
    let s = makeState();
    const out = applyTurnResult(s, turn({ worldNews: items }));
    assert.equal(out.worldNews.length, 5);
    assert.equal(out.worldNews[0]!.iso2, "JP");
    assert.equal(out.log.filter((e) => e.kind === "world").length, 5);
    for (let i = 0; i < 12; i++) s = applyTurnResult(s, turn({ worldNews: items }));
    assert.equal(s.worldNews.length, 40);
  });

  it("advisorBrief lands in advisorLog as kind brief", () => {
    const out = applyTurnResult(makeState(), turn({ advisorBrief: "Watch the budget." }));
    const e = out.advisorLog.at(-1)!;
    assert.deepEqual([e.kind, e.question, e.answer, e.proposedOrders], ["brief", "Turn brief", "Watch the budget.", null]);
    assert.equal(applyTurnResult(makeState(), turn({ advisorBrief: "  " })).advisorLog.length, 0);
  });

  it("foreign governments write first; unknown iso2 ignored", () => {
    const s = makeState();
    const out = applyTurnResult(s, turn({ diplomaticMessages: [{ iso2: "ZZ", text: "ghost" }, { iso2: "US", text: "A warning." }, { iso2: "RU", text: "A protest." }] }));
    assert.deepEqual(out.chats["dip:US"], [{ from: "character", text: "A warning.", turn: 1 }]);
    assert.ok(out.chats["dip:RU"]);
    assert.equal(out.chats["dip:ZZ"], undefined);
    assert.ok(out.log.some((e) => e.kind === "message" && e.text === "A warning."));
  });
});

describe("diplomacy (SC6)", () => {
  it("creates the channel for a new iso2, clamps the score to +-10, no time passes", async () => {
    const s = deepFreeze(makeState());
    const p = new FakeProvider({ DiplomacyReply: { reply: "We note your message.", scoreDelta: 99, note: "asked for a visit" } });
    const out = await sendDiplomacy(p, sc, s, "FR", "  Let us meet.  ");
    const fr = out.relations.find((r) => r.iso2 === "FR")!;
    assert.deepEqual([fr.country, fr.score, fr.status, fr.office, fr.notes], ["France", 10, "neutral", "Government of France", ["asked for a visit"]]);
    assert.equal(out.turn, s.turn);
    assert.equal(out.date, s.date);
    assert.equal(out.log.length, s.log.length);
    assert.deepEqual(out.chats["dip:FR"]!.map((m) => [m.from, m.text]), [["player", "Let us meet."], ["character", "We note your message."]]);
    assert.match(p.lastPrompt, /Government of France/);
    const down = await sendDiplomacy(new FakeProvider({ DiplomacyReply: { reply: "No.", scoreDelta: -99, note: null } }), sc, out, "FR", "again");
    assert.equal(down.relations.find((r) => r.iso2 === "FR")!.score, 0);
    assert.equal(down.relations.filter((r) => r.iso2 === "FR").length, 1);
  });

  it("existing relation keeps its office; own country and unknown codes refused", async () => {
    const s = makeState();
    const p = new FakeProvider();
    const out = await sendDiplomacy(p, sc, s, "US", "Hello");
    assert.equal(out.relations.find((r) => r.iso2 === "US")!.office, "Office of the Bigpower Government");
    assert.match(p.lastPrompt, /Office of the Bigpower Government/);
    await assert.rejects(sendDiplomacy(p, sc, s, "DE", "x"), GameError);
    await assert.rejects(sendDiplomacy(p, sc, s, "ZZ", "x"), GameError);
  });

  it("HTTP: endpoint validates and saves", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mandate-dip-"));
    const { server, store } = createApp({ store: new Store(dir), provider: () => new FakeProvider() });
    await store.init();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const call = async (path: string, body: unknown) => {
      const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: res.status, json: (await res.json()) as any };
    };
    try {
      const id = (await call("/api/saves", { country: "Testland", difficulty: "normal" })).json.id as string;
      assert.equal((await call(`/api/saves/${id}/diplomacy`, { iso2: "fr", text: "hi" })).status, 400);
      assert.equal((await call(`/api/saves/${id}/diplomacy`, { iso2: "FR", text: "" })).status, 400);
      const r = await call(`/api/saves/${id}/diplomacy`, { iso2: "FR", text: "hi" });
      assert.equal(r.status, 200);
      assert.equal(r.json.chats["dip:FR"].length, 2);
      assert.equal((await store.get(id))!.turn, 0);
      const t = await call(`/api/saves/${id}/turn`, { orders: "", span: "month" });
      assert.equal(t.json.date, "2027-01-01");
      assert.equal((await call(`/api/saves/${id}/turn`, { orders: "", span: "decade" })).status, 400);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("serves vendor json and js with the right content types", async () => {
    const { server } = createApp({ store: new Store(await mkdtemp(join(tmpdir(), "mandate-v-"))) });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const j = await fetch(base + "/vendor/iso.json");
      assert.equal(j.status, 200);
      assert.match(j.headers.get("content-type")!, /^application\/json/);
      const m = await fetch(base + "/vendor/countries-50m.json");
      assert.match(m.headers.get("content-type")!, /^application\/json/);
      await m.arrayBuffer();
      const js = await fetch(base + "/vendor/topojson-client.min.js");
      assert.match(js.headers.get("content-type")!, /^text\/javascript/);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("advisor review, proposedOrders", () => {
  it("review needs orders, puts them in the prompt, stores kind review + proposedOrders, no time passes", async () => {
    const s = deepFreeze(makeState());
    const p = new FakeProvider({ AdvisorReply: { answer: "Risky: unions will object.", proposedOrders: "Raise salaries 3%, phased." } });
    await assert.rejects(askAdvisor(p, sc, s, "", "review", "  "), GameError);
    const out = await askAdvisor(p, sc, s, "", "review", "Raise salaries 10%.");
    assert.match(p.lastPrompt, /Raise salaries 10%\./);
    assert.match(p.lastPrompt, /review/i);
    const e = out.advisorLog[0]!;
    assert.deepEqual([e.kind, e.question, e.proposedOrders], ["review", "Review my orders", "Raise salaries 3%, phased."]);
    assert.equal(out.turn, s.turn);
    const q = await askAdvisor(new FakeProvider(), sc, s, "What now?");
    assert.deepEqual([q.advisorLog[0]!.kind, q.advisorLog[0]!.proposedOrders], ["question", null]);
  });

  it("HTTP: review mode and defaults", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mandate-rev-"));
    const { server, store } = createApp({ store: new Store(dir), provider: () => new FakeProvider() });
    await store.init();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const call = async (path: string, body: unknown) => {
      const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: res.status, json: (await res.json()) as any };
    };
    try {
      const id = (await call("/api/saves", { country: "Testland", difficulty: "normal" })).json.id as string;
      assert.equal((await call(`/api/saves/${id}/advisor`, { question: "", mode: "review", orders: "" })).status, 400);
      const r = await call(`/api/saves/${id}/advisor`, { question: "", mode: "review", orders: "Do X" });
      assert.equal(r.status, 200);
      assert.equal(r.json.advisorLog[0].kind, "review");
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("genesis start date", () => {
  it("accepts a date from 120 days ago up to 6 years ahead, else today", () => {
    assert.equal(startDate("2026-11-03", "2026-12-18"), "2026-11-03");
    assert.equal(startDate("2027-05-14", "2026-12-18"), "2027-05-14");
    assert.equal(startDate("2032-12-18", "2026-12-18"), "2032-12-18");
    assert.equal(startDate("2032-12-19", "2026-12-18"), "2026-12-18");
    assert.equal(startDate("2020-01-01", "2026-12-18"), "2026-12-18");
    assert.equal(startDate("soon", "2026-12-18"), "2026-12-18");
    assert.equal(startDate("2026-02-30", "2026-12-18"), "2026-12-18");
  });
});

describe("election date backstop", () => {
  const meta = { id: UUID, scenarioId: "nation-today", country: "Testland", difficulty: "normal" as const, date: "2027-05-14", now: "2026-12-18T00:00:00.000Z" };
  const build = (nextDate: string, termYears = 5) =>
    buildWorld(GenesisSchema.parse({ ...fakeGenesis(), termYears, election: fakeElection({ nextDate }) }), meta);

  it("keeps a date at least 330 days after the start, without a log entry", () => {
    const w = build("2032-05-14");
    assert.equal(w.election.nextDate, "2032-05-14");
    assert.equal(w.log.some((l) => l.title === "Adjusted by rules"), false);
  });

  it("moves an invalid, past or too-near date to start + termYears and logs it", () => {
    for (const bad of ["soon", "2027-05-14", "2027-12-01"]) {
      const w = build(bad);
      assert.equal(w.election.nextDate, "2032-05-14", bad);
      const entry = w.log.find((l) => l.title === "Adjusted by rules");
      assert.ok(entry, bad);
      assert.equal(entry.kind, "system");
      assert.match(entry.text, /one full term/);
    }
  });

  it("clamps termYears to 1..7 and defaults to 4 when absurd", () => {
    assert.equal(build("soon", 40).election.nextDate, "2034-05-14");
    assert.equal(build("soon", 0).election.nextDate, "2028-05-14");
  });
});

describe("v1 -> v2 migration (SC8)", () => {
  const fixture = async () => JSON.parse(await readFile(join(import.meta.dirname, "fixtures", "v1-save.json"), "utf8"));

  it("migrates the committed v1 fixture, keeping all v1 data", async () => {
    const v1 = await fixture();
    assert.equal(v1.version, 1);
    const dir = await mkdtemp(join(tmpdir(), "mandate-mig-"));
    const store = new Store(dir);
    await store.init();
    const file = join(store.saves, `${UUID}.json`);
    await writeFile(file, JSON.stringify(v1));
    const s = (await store.get(UUID))!;
    assert.equal(s.version, 2);
    assert.equal(s.date, "2027-01-01");
    assert.equal(s.countryIso2, "DE");
    assert.deepEqual(s.election, { type: "Next national election", nextDate: "2029-01-01", system: "", polls: [] });
    assert.equal(s.lastElection, null);
    assert.deepEqual(s.worldNews, []);
    const fr = s.relations.find((r) => r.country === "France")!;
    assert.deepEqual([fr.iso2, fr.office, fr.notes], ["FR", "Government of France", []]);
    assert.equal(s.relations.find((r) => r.country === "United States")!.iso2, "US");
    assert.equal(s.relations.find((r) => r.country === "Atlantis")!.iso2, "");
    assert.equal(s.advisorLog[0]!.kind, "question");
    assert.equal(s.advisorLog[0]!.proposedOrders, null);
    assert.deepEqual([s.turn, s.stats, s.cast, s.chats, s.log, s.chronicle], [v1.turn, v1.stats, v1.cast, v1.chats, v1.log, v1.chronicle]);
    // loading does not rewrite or delete the file
    assert.equal(JSON.parse(await readFile(file, "utf8")).version, 1);
    assert.equal((await store.list()).length, 1);
    // and the migrated save plays: first v2 turn asks to fill the polls, a put writes v2
    const p = new FakeProvider();
    const next = await playTurn(p, sc, s, "go");
    assert.match(p.lastPrompt, /polls are empty/);
    assert.equal(next.date, "2027-01-15");
    assert.equal(next.election.polls.length, 1); // pollChanges adds the party named by the fake turn
    await store.put(next);
    assert.equal(JSON.parse(await readFile(file, "utf8")).version, 2);
  });

  it("is idempotent on v2 and leaves junk alone; pre-advisor v1 gets an empty log", async () => {
    const s = makeState();
    assert.deepEqual(migrate(s), s);
    assert.equal(migrate("x"), "x");
    const v1 = await fixture();
    delete v1.advisorLog;
    assert.deepEqual((migrate(v1) as any).advisorLog, []);
  });
});
