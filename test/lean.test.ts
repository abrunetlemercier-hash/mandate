import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyPollChanges, applyTurnResult } from "../src/apply.ts";
import { loadScenario } from "../src/engine.ts";
import { chronicleRewriteDue, turnPrompt } from "../src/prompts.ts";
import { fakeElection, fakeTurn } from "../src/providers/fake.ts";
import { TurnResultSchema } from "../src/schema.ts";
import { makeState } from "./helpers.ts";

const sc = await loadScenario();
const turn = (over: Record<string, unknown> = {}) => TurnResultSchema.parse(fakeTurn(over));

describe("spec 004 change 2: lean turn output", () => {
  it("pollChanges moves only the named parties (case-insensitive), clamps, adds new ones up to 6", () => {
    const e = fakeElection() as any;
    const out = applyPollChanges(e, [
      { party: "greens", pct: 13, leader: null, isPlayer: null },
      { party: "Pirates", pct: 4, leader: "P. Leader", isPlayer: false },
      { party: "Opposition Party", pct: 140, leader: null, isPlayer: null },
    ]);
    assert.equal(out.polls.find((p) => p.party === "Greens")!.pct, 13);
    assert.equal(out.polls.find((p) => p.party === "Government Party")!.pct, 36, "unmentioned party untouched");
    assert.equal(out.polls.find((p) => p.party === "Opposition Party")!.pct, 37, "capped at +4");
    assert.deepEqual(out.polls.find((p) => p.party === "Pirates"), { party: "Pirates", leader: "P. Leader", pct: 4, isPlayer: false });
    const many = applyPollChanges(e, Array.from({ length: 10 }, (_, i) => ({ party: `X${i}`, pct: 1, leader: null, isPlayer: null })));
    assert.equal(many.polls.length, 6);
    assert.equal(e.polls.length, 3, "input untouched");
  });

  it("election type, system and nextDate are never changed by a not-crossed turn", () => {
    const s = makeState();
    const out = applyTurnResult(s, turn());
    assert.deepEqual([out.election.type, out.election.nextDate, out.election.system], [s.election.type, s.election.nextDate, s.election.system]);
    assert.equal(out.election.polls[0]!.pct, 36.5);
  });

  it("chronicle: add is the default; a rewrite is requested every 8th turn and when the chronicle is long", () => {
    assert.equal(chronicleRewriteDue(makeState({ turn: 3 })), false);
    assert.equal(chronicleRewriteDue(makeState({ turn: 7 })), true); // plays turn 8
    assert.equal(chronicleRewriteDue(makeState({ turn: 4, chronicle: "x".repeat(3001) })), true);
    assert.match(turnPrompt(sc, makeState({ turn: 3 }), "", "month"), /chronicleAdd: 1 to 3 sentences[\s\S]*chronicleRewrite: null/);
    assert.match(turnPrompt(sc, makeState({ turn: 7 }), "", "month"), /CHRONICLE REWRITE DUE/);
  });

  it("the prompt states per-span worldNews counts and exactly 3 suggestions", () => {
    assert.match(turnPrompt(sc, makeState(), "", "week"), /worldNews: 1 to 3 items\. suggestions: exactly 3/);
    assert.match(turnPrompt(sc, makeState(), "", "quarter"), /worldNews: 2 to 4 items/);
  });
});
