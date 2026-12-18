import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyTurnResult } from "../src/apply.ts";
import { fakeTurn } from "../src/providers/fake.ts";
import { TurnResultSchema, type Span } from "../src/schema.ts";
import { makeState } from "./helpers.ts";

const turn = (over: Record<string, unknown> = {}) => TurnResultSchema.parse(fakeTurn(over));
const deltas = (n: number) => ({ approval: n, stability: -n, economy: n, security: -n, diplomacy: n, treasury: -500 });
const sysNote = (s: ReturnType<typeof applyTurnResult>) => s.log.filter((e) => e.kind === "system").map((e) => e.text).join("\n");

describe("spec 004 change 4: plausibility rules", () => {
  it("stat deltas are clamped per span (week 5, fortnight 8, month 12, quarter 15); treasury is not", () => {
    const limits: [Span, number][] = [["week", 5], ["fortnight", 8], ["month", 12], ["quarter", 15]];
    for (const [span, lim] of limits) {
      const s = makeState({ stats: { approval: 50, stability: 50, economy: 50, security: 50, diplomacy: 50, treasury: 10 } });
      const out = applyTurnResult(s, turn({ statDeltas: deltas(40) }), span);
      assert.equal(out.stats.approval, 50 + lim, span);
      assert.equal(out.stats.stability, 50 - lim, span);
      assert.equal(out.stats.treasury, 10 - 500);
      assert.match(sysNote(out), /approval \+40 → \+\d+ \(max ±\d+ per /);
    }
  });

  it("an in-range turn adds no 'Adjusted by rules' entry", () => {
    const out = applyTurnResult(makeState(), turn());
    assert.ok(!out.log.some((e) => e.kind === "system"));
  });

  it("relation score moves at most 20 per turn and the clamp is logged", () => {
    const s = makeState();
    const out = applyTurnResult(s, turn({ relationUpdates: [{ country: "Bigpower", iso2: "US", score: 90, status: null, office: null, note: null }] }));
    const before = s.relations.find((r) => r.iso2 === "US")!.score;
    assert.equal(out.relations.find((r) => r.iso2 === "US")!.score, before + 20);
    assert.match(sysNote(out), /Bigpower relation/);
  });

  it("poll change per party is at most 4 (8 on a quarter) and logged", () => {
    const s = makeState();
    const ch = [{ party: "Greens", pct: 40, leader: null, isPlayer: null }];
    const f = applyTurnResult(s, turn({ pollChanges: ch }), "month");
    assert.equal(f.election.polls.find((p) => p.party === "Greens")!.pct, 19);
    assert.match(sysNote(f), /Greens poll/);
    const q = applyTurnResult(s, turn({ pollChanges: ch }), "quarter");
    assert.equal(q.election.polls.find((p) => p.party === "Greens")!.pct, 23);
  });

  it("unknown ids and messages from outside the cast are dropped and recorded", () => {
    const out = applyTurnResult(
      makeState(),
      turn({ regionUpdates: [{ id: "zz", control: null, unrest: 5, note: null }], messages: [{ characterId: "nobody", text: "psst" }] }),
    );
    const t = sysNote(out);
    assert.match(t, /unknown id zz/);
    assert.match(t, /message from nobody/);
    assert.ok(!out.log.some((e) => e.kind === "message"));
  });

  describe("gameOver", () => {
    const over = (reason: string) => ({ over: true, reason });
    it("is ignored on a healthy state and logged", () => {
      const out = applyTurnResult(makeState(), turn({ gameOver: over("Impeached by parliament") }));
      assert.deepEqual(out.gameOver, { over: false, reason: "" });
      assert.match(sysNote(out), /game over ignored/);
    });
    it("is accepted when stability is <= 10 after the turn", () => {
      const s = makeState({ stats: { ...makeState().stats, stability: 14 } });
      const out = applyTurnResult(s, turn({ statDeltas: { approval: 0, stability: -8, economy: 0, security: 0, diplomacy: 0, treasury: 0 }, gameOver: over("State collapse") }));
      assert.equal(out.stats.stability, 6);
      assert.equal(out.gameOver.over, true);
    });
    it("a removal from office needs approval <= 15", () => {
      const low = makeState({ stats: { ...makeState().stats, approval: 12 } });
      assert.equal(applyTurnResult(low, turn({ gameOver: over("Removed by a vote of no confidence") })).gameOver.over, true);
      const mid = makeState({ stats: { ...makeState().stats, approval: 30 } });
      assert.equal(applyTurnResult(mid, turn({ gameOver: over("Removed by a vote of no confidence") })).gameOver.over, false);
    });
    it("a lost election always ends the game", () => {
      const s = makeState({ date: "2030-08-20", election: { ...makeState().election, nextDate: "2030-09-01" } });
      const res = { held: true, won: false, summary: "Swept from office.", results: [], nextElection: null };
      const out = applyTurnResult(s, turn({ electionResult: res }));
      assert.deepEqual(out.gameOver, { over: true, reason: "Swept from office." });
    });
  });
});
