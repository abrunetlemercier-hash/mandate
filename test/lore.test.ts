import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyTurnResult } from "../src/apply.ts";
import { addLore, hasWord, LORE_BUDGET_CHARS, LORE_CAP, selectLore } from "../src/lore.ts";
import { loadScenario } from "../src/engine.ts";
import { migrate } from "../src/migrate.ts";
import { advisorPrompt, chatPrompt, compactState, systemPrompt, turnPrompt } from "../src/prompts.ts";
import { fakeTurn } from "../src/providers/fake.ts";
import { TurnResultSchema, WorldStateSchema } from "../src/schema.ts";
import { makeState } from "./helpers.ts";

const sc = await loadScenario();
const turn = (over: Record<string, unknown> = {}) => TurnResultSchema.parse(fakeTurn(over));
const entry = (id: string, keys: string[], text: string, t = 1) => ({ id, keys, text, turn: t });

describe("spec 004 change 3: lorebook", () => {
  it("matches keys as whole words, case-insensitive, Unicode-aware", () => {
    assert.ok(hasWord("the minister wendt spoke", "Wendt"));
    assert.ok(!hasWord("the wendtian line", "wendt"));
    assert.ok(hasWord("a visit to münchen today", "München"));
    assert.ok(hasWord("rail-link plans", "rail"));
    assert.ok(hasWord("the south (rail) plan", "south (rail)".replace(/[()]/g, "")) === false);
  });

  it("selects only entries whose key is in the trigger, newest first, within the budget", () => {
    const lore = [entry("a", ["wendt"], "old wendt fact", 1), entry("b", ["rail", "paris"], "rail deal", 5), entry("c", ["harbour"], "harbour secret", 9), entry("d", ["wendt"], "new wendt fact", 7)];
    assert.deepEqual(selectLore(lore, "Meet Wendt about the Rail plan").map((e) => e.id), ["b", "d", "a"].sort((x, y) => lore.find((e) => e.id === y)!.turn - lore.find((e) => e.id === x)!.turn));
    const big = Array.from({ length: 50 }, (_, i) => entry(`l${i}`, ["wendt"], "x".repeat(300), i));
    const hits = selectLore(big, "wendt");
    assert.ok(hits.reduce((n, e) => n + e.text.length + 8, 0) <= LORE_BUDGET_CHARS);
    assert.equal(hits[0]!.id, "l49", "newest first");
  });

  it("addLore: lowercases keys, caps 3 per turn, skips duplicates, caps the book at 200 dropping oldest single-key first", () => {
    const out = addLore([], Array.from({ length: 5 }, (_, i) => ({ keys: ["Wendt ", "RAIL"], text: `fact ${i}` })), 4);
    assert.equal(out.length, 3);
    assert.deepEqual(out[0]!.keys, ["wendt", "rail"]);
    assert.equal(addLore(out, [{ keys: ["x"], text: "FACT 0" }], 5).length, 3, "duplicate text skipped");
    let book = Array.from({ length: LORE_CAP }, (_, i) => entry(`o${i}`, i === 0 ? ["solo"] : ["a", "b"], `t${i}`, i + 1));
    book = addLore(book, [{ keys: ["new", "key"], text: "brand new" }], 300);
    assert.equal(book.length, LORE_CAP);
    assert.ok(!book.some((e) => e.id === "o0"), "oldest single-key entry dropped first");
    assert.ok(book.some((e) => e.text === "brand new"));
  });

  it("applyTurnResult appends loreAdd with the turn number", () => {
    const out = applyTurnResult(makeState(), turn({ loreAdd: [{ keys: ["Minister 2"], text: "Promised a raise to the unions." }] }));
    assert.deepEqual(out.lore.map((e) => [e.keys, e.text, e.turn]), [[["minister 2"], "Promised a raise to the unions.", 1]]);
    WorldStateSchema.parse(out);
  });

  it("migrate adds an empty lore to a v2 save without one", () => {
    const { lore, ...old } = makeState();
    void lore;
    const m = migrate(old) as { lore: unknown[] };
    assert.deepEqual(m.lore, []);
    WorldStateSchema.parse(m);
  });

  it("turn prompt injects matching lore only; chat and advisor prompts do too", () => {
    const s = makeState({ lore: [entry("l1", ["wendt"], "WENDT-SECRET-FACT"), entry("l2", ["harbour"], "HARBOUR-FACT")] });
    const p = turnPrompt(sc, s, "Summon Wendt to the palace.");
    assert.ok(p.includes("WENDT-SECRET-FACT") && !p.includes("HARBOUR-FACT"));
    assert.ok(!turnPrompt(sc, s, "Nothing.").includes("WENDT-SECRET-FACT"));
    assert.ok(chatPrompt(sc, s, s.cast[0]!, [], "what about wendt?").includes("WENDT-SECRET-FACT"));
    assert.ok(advisorPrompt(sc, s, "Should I trust the harbour board?").includes("HARBOUR-FACT"));
  });

  it("entities named in the trigger are sent in full, the rest as one compact line", () => {
    const base = makeState();
    const names = ["Anna Wendt", "Bruno Keller", "Clara Vogt", "Dieter Roth", "Emil Haas", "Frieda Lenz", "Gustav Pohl"];
    const s = {
      ...base,
      cast: base.cast.map((c, i) => ({ ...c, name: names[i]! })),
      regions: base.regions.map((r, i) => ({ ...r, name: `Bavaria${i}` })),
    };
    const c = compactState(s, "Meet Vogt and the Army about Bavaria1");
    assert.deepEqual(c.cast.full.map((x) => x.id), ["c3"]);
    assert.equal(c.cast.others.length, s.cast.length - 1);
    assert.ok(c.cast.others[0]!.startsWith("c1 | Anna Wendt |"));
    assert.deepEqual(c.factions.full.map((x) => x.id), ["f3"]);
    assert.deepEqual(c.regions.full.map((x) => x.id), ["r2"]);
    assert.ok(c.regions.others.length === s.regions.length - 1);
    assert.deepEqual(c.relations.full, []);
    assert.ok(compactState(s, "Bigpower is calling").relations.full.some((r) => r.country === "Bigpower"));
    assert.ok(!c.cast.others.join("").includes("Bio of minister"), "bios only for full entries");
    assert.ok(JSON.stringify(compactState(s, "")).length < JSON.stringify(compactState(s, "Wendt Keller Vogt Roth Haas Lenz Pohl")).length);
  });

  it("guidance lives in the per-call system prompt, not in the user prompt", () => {
    assert.ok(systemPrompt(sc, "turn").includes(sc.turnGuidance));
    assert.ok(!systemPrompt(sc, "chat").includes(sc.turnGuidance));
    assert.ok(!turnPrompt(sc, makeState(), "").includes(sc.turnGuidance.slice(0, 80)));
    assert.equal(systemPrompt(sc, "turn"), systemPrompt(sc, "turn"));
  });
});
