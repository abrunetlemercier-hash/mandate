import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyChat, applyTurnResult } from "../src/apply.ts";
import { fakeTurn } from "../src/providers/fake.ts";
import { TurnResultSchema, toStrictJsonSchema, GenesisSchema, ChatReplySchema } from "../src/schema.ts";
import { deepFreeze, makeState } from "./helpers.ts";

const turn = (over: Record<string, unknown> = {}) => TurnResultSchema.parse(fakeTurn(over));

describe("applyTurnResult", () => {
  it("clamps stat deltas to the span limit (fortnight 8) and stats to 0..100, treasury unbounded", () => {
    const s = makeState();
    const out = applyTurnResult(
      s,
      turn({ statDeltas: { approval: 99, stability: -99, economy: 8, security: -8, diplomacy: 0, treasury: -250 } }),
    );
    assert.equal(out.stats.approval, 63); // 55 + 8
    assert.equal(out.stats.stability, 52); // 60 - 8
    assert.equal(out.stats.treasury, 12 - 250);
    const high = applyTurnResult(
      makeState({ stats: { ...s.stats, approval: 95, stability: 5 } }),
      turn({ statDeltas: { approval: 8, stability: -8, economy: 0, security: 0, diplomacy: 0, treasury: 0 } }),
    );
    assert.equal(high.stats.approval, 100);
    assert.equal(high.stats.stability, 0);
  });

  it("clamps absolute values from updates and ignores unknown region/faction/cast ids", () => {
    const s = makeState();
    const out = applyTurnResult(
      s,
      turn({
        regionUpdates: [
          { id: "r1", control: "rebel", unrest: 500, note: "burning" },
          { id: "nope", control: "foreign", unrest: 1, note: "ghost" },
        ],
        factionUpdates: [
          { id: "f1", stance: "hostile", influence: -20 },
          { id: "ghost", stance: "loyal", influence: 10 },
        ],
        castUpdates: [
          { id: "c1", loyalty: 250, mood: "ecstatic", memoryNote: "player promised a raise" },
          { id: "ghost", loyalty: 1, mood: "x", memoryNote: "x" },
        ],
        relationUpdates: [{ country: "neighbourland", iso2: null, score: -400, status: "war", office: null, note: null }],
      }),
    );
    assert.equal(out.regions.find((r) => r.id === "r1")!.unrest, 100);
    assert.equal(out.regions.find((r) => r.id === "r1")!.control, "rebel");
    assert.equal(out.regions.length, s.regions.length);
    assert.equal(out.factions.find((f) => f.id === "f1")!.influence, 0);
    assert.equal(out.factions.length, s.factions.length);
    const c1 = out.cast.find((c) => c.id === "c1")!;
    assert.equal(c1.loyalty, 100);
    assert.deepEqual(c1.memory, ["player promised a raise"]);
    assert.equal(out.cast.length, s.cast.length);
    const rel = out.relations.find((r) => r.country === "Neighbourland")!;
    assert.equal(rel.score, -50); // -30 moved at most 20 per turn
    assert.equal(rel.status, "war");
    assert.equal(out.relations.length, s.relations.length);
  });

  it("null update fields keep existing values", () => {
    const s = makeState();
    const out = applyTurnResult(s, turn({ regionUpdates: [{ id: "r2", control: null, unrest: null, note: null }] }));
    assert.deepEqual(out.regions.find((r) => r.id === "r2"), s.regions.find((r) => r.id === "r2"));
  });

  it("adds unknown relation countries and unknown thread ids; updates known ones", () => {
    const s = makeState();
    const out = applyTurnResult(
      s,
      turn({
        relationUpdates: [
          { country: "Newia", iso2: "NZ", score: 30, status: "friendly", office: null, note: null },
          { country: "Fresh", iso2: "AU", score: null, status: null, office: null, note: "hello" },
          { country: "Nowhere", iso2: null, score: 5, status: null, office: null, note: null },
        ],
        threadUpdates: [
          { id: "t1", title: "Storyline 1", status: "resolved", summary: "done" },
          { id: "t-new", title: "Fresh storyline", status: "open", summary: "begins" },
        ],
      }),
    );
    assert.equal(out.relations.find((r) => r.country === "Newia")!.score, 30);
    assert.deepEqual(out.relations.find((r) => r.country === "Fresh"), { country: "Fresh", iso2: "AU", score: 0, status: "neutral", office: "Government of Fresh", notes: ["hello"] });
    assert.equal(out.threads.find((t) => t.id === "t1")!.status, "resolved");
    assert.equal(out.threads.find((t) => t.id === "t-new")!.summary, "begins");
    assert.equal(out.threads.length, s.threads.length + 1);
    assert.ok(!out.relations.some((r) => r.country === "Nowhere"), "a new relation without a placeable iso2 is ignored");
  });

  it("keeps only the last 12 memory notes", () => {
    let s = makeState();
    for (let i = 0; i < 15; i++) {
      s = applyTurnResult(s, turn({ castUpdates: [{ id: "c1", loyalty: null, mood: null, memoryNote: `note ${i}` }] }));
    }
    const mem = s.cast.find((c) => c.id === "c1")!.memory;
    assert.equal(mem.length, 12);
    assert.equal(mem[0], "note 3");
    assert.equal(mem[11], "note 14");
  });

  it("advances the turn and the date by the span, rolling over December", () => {
    const s = makeState({ date: "2026-12-20", turn: 4 });
    const out = applyTurnResult(s, turn(), "month");
    assert.equal(out.turn, 5);
    assert.equal(out.date, "2027-01-20");
    assert.equal(applyTurnResult(s, turn()).date, "2027-01-03"); // default: two weeks
  });

  it("logs the turn, each event and each valid cast message; messages land in chats", () => {
    const s = makeState();
    const out = applyTurnResult(
      s,
      turn({
        events: [{ title: "A", text: "a" }, { title: "B", text: "b" }],
        messages: [{ characterId: "c2", text: "Boss, we need to talk." }, { characterId: "ghost", text: "ignored" }],
      }),
    );
    const added = out.log.slice(s.log.length);
    assert.deepEqual(added.map((e) => e.kind), ["turn", "event", "event", "message", "world", "world", "system"]);
    assert.match(added.at(-1)!.text, /^dropped a message from ghost/);
    assert.ok(added.every((e) => e.turn === 1 && e.date === "2026-03-15"));
    assert.deepEqual(out.chats.c2, [{ from: "character", text: "Boss, we need to talk.", turn: 1 }]);
    assert.equal(out.chats.ghost, undefined);
  });

  it("chronicleAdd appends, chronicleRewrite replaces, blank add keeps the old; suggestions (max 5), gameOver", () => {
    const s = makeState();
    const out = applyTurnResult(makeState({ stats: { ...s.stats, stability: 8 } }), turn({ chronicleAdd: "New sentence.", suggestions: ["a", "b", "c", "d", "e", "f", "g"], gameOver: { over: true, reason: "Coup" } }));
    assert.equal(out.chronicle, `${s.chronicle} New sentence.`);
    assert.equal(applyTurnResult(s, turn({ chronicleAdd: "", chronicleRewrite: "Fresh summary." })).chronicle, "Fresh summary.");
    assert.equal(out.suggestions.length, 5);
    assert.deepEqual(out.gameOver, { over: true, reason: "Coup" });
    assert.equal(applyTurnResult(s, turn({ chronicleAdd: "  " })).chronicle, s.chronicle);
    const long = applyTurnResult(makeState({ chronicle: "Old sentence here. ".repeat(600) }), turn({ chronicleAdd: "Tail." }));
    assert.ok(long.chronicle.length <= 4500 && long.chronicle.endsWith("Tail."), "hard cap keeps the newest text");
  });

  it("never mutates its input (deep-frozen state does not throw) and returns a new object", () => {
    const s = deepFreeze(makeState());
    const before = JSON.stringify(s);
    const out = applyTurnResult(
      s,
      turn({
        castUpdates: [{ id: "c1", loyalty: 10, mood: "m", memoryNote: "n" }],
        regionUpdates: [{ id: "r1", control: "contested", unrest: 50, note: "x" }],
        relationUpdates: [{ country: "Bigpower", iso2: null, score: 5, status: "tense", office: null, note: null }],
        messages: [{ characterId: "c1", text: "hi" }],
        threadUpdates: [{ id: "t1", title: "T", status: "resolved", summary: "s" }],
      }),
    );
    assert.notEqual(out, s);
    assert.equal(JSON.stringify(s), before);
  });
});

describe("applyChat", () => {
  it("appends both lines, adjusts loyalty (clamped to +-10) and memory; turn and date unchanged", () => {
    const s = deepFreeze(makeState());
    const out = applyChat(s, "c3", "Where do we stand?", { reply: "Badly.", memoryNote: "asked about the situation", loyaltyDelta: 99 });
    assert.equal(out.turn, s.turn);
    assert.equal(out.date, s.date);
    assert.equal(out.cast.find((c) => c.id === "c3")!.loyalty, s.cast.find((c) => c.id === "c3")!.loyalty + 10);
    assert.deepEqual(out.chats.c3!.map((m) => m.from), ["player", "character"]);
    assert.deepEqual(out.cast.find((c) => c.id === "c3")!.memory, ["asked about the situation"]);
  });
});

describe("strict JSON schemas (Codex/OpenAI strict mode)", () => {
  const check = (node: unknown, path: string) => {
    if (Array.isArray(node)) return node.forEach((n, i) => check(n, `${path}[${i}]`));
    if (!node || typeof node !== "object") return;
    const o = node as Record<string, unknown>;
    if (o.type === "object" && o.properties) {
      assert.equal(o.additionalProperties, false, `${path} additionalProperties`);
      assert.deepEqual([...(o.required as string[])].sort(), Object.keys(o.properties as object).sort(), `${path} required`);
    }
    for (const [k, v] of Object.entries(o)) check(v, `${path}.${k}`);
  };
  for (const [name, schema] of [["Genesis", GenesisSchema], ["TurnResult", TurnResultSchema], ["ChatReply", ChatReplySchema]] as const) {
    it(`${name}: every object is closed with all properties required`, () => {
      const js = toStrictJsonSchema(schema);
      assert.equal(js.type, "object");
      check(js, name);
    });
  }
});
