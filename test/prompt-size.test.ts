import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyTurnResult } from "../src/apply.ts";
import { loadScenario } from "../src/engine.ts";
import { chatPrompt, systemPrompt, turnPrompt } from "../src/prompts.ts";
import { FakeProvider, fakeTurn } from "../src/providers/fake.ts";
import { TurnResultSchema } from "../src/schema.ts";
import { playTurn } from "../src/engine.ts";
import { makeState } from "./helpers.ts";

const sc = await loadScenario();
const LONG = "The minister delivered a long and winding account of the situation. ".repeat(40);

describe("SC7: prompt size stays bounded", () => {
  it("turn prompt at turn 200 is within 1.5x of the prompt at turn 5", async () => {
    const p = new FakeProvider();
    let s = makeState({ election: { ...makeState().election, nextDate: "2090-01-01" } });
    let size5 = 0;
    for (let i = 1; i <= 200; i++) {
      if (i === 5) {
        // the prompt sent to play turn 5 is built from the state after 4 turns
        size5 = turnPrompt(sc, s, "Raise teachers' salaries 5%.").length;
      }
      s = applyTurnResult(
        s,
        TurnResultSchema.parse(
          fakeTurn({
            narrative: LONG,
            events: [1, 2, 3, 4].map((n) => ({ title: `Event ${n}`, text: LONG })),
            castUpdates: [{ id: "c1", loyalty: 50, mood: "tense", memoryNote: `memory ${i}: ${"detail ".repeat(10)}` }],
            threadUpdates: [{ id: `t-${i}`, title: `Thread ${i}`, status: "resolved", summary: "wrapped up after a long fight" }],
            messages: [{ characterId: "c2", text: LONG }],
            worldNews: [1, 2, 3, 4, 5].map((n) => ({ iso2: "FR", country: "France", headline: `Headline ${i}-${n} ${LONG}`, text: LONG, severity: "minor" })),
            advisorBrief: LONG,
            diplomaticMessages: [{ iso2: "US", text: LONG }],
            relationUpdates: [{ country: "France", iso2: "FR", score: 10, status: null, office: null, note: `note ${i} ${LONG}` }],
            chronicleAdd: "Chronicle. ".repeat(20),
          }),
        ),
      );
    }
    assert.equal(s.turn, 200);
    assert.ok(s.log.length >= 200, "log must be big for this test to mean anything");
    assert.ok(JSON.stringify(s.chats).length > 50_000);
    const size200 = turnPrompt(sc, s, "Raise teachers' salaries 5%.").length;
    assert.ok(size5 > 0);
    assert.ok(size200 <= size5 * 1.5, `turn 200 prompt ${size200} vs turn 5 ${size5}`);
    // the real path through the engine sends the same bounded prompt
    await playTurn(p, sc, s, "Raise teachers' salaries 5%.");
    assert.ok(p.lastPrompt.length <= size5 * 1.5);
    assert.ok(!p.lastPrompt.includes("memory 1:"), "old memory notes must not be sent");
    assert.ok(s.worldNews.length === 40 && s.relations.length <= 40);
    assert.ok(!p.lastPrompt.includes("Headline 1-1"), "old world news must not be sent");
  });

  it("chat prompt stays bounded too, and the system prompt does not depend on state", () => {
    const s = makeState();
    const who = s.cast[0]!;
    const hist = (n: number) => Array.from({ length: n }, (_, i) => ({ from: (i % 2 ? "character" : "player") as "player" | "character", text: `line ${i} ${"x".repeat(100)}`, turn: 1 }));
    const a = chatPrompt(sc, s, who, hist(12), "hi").length;
    const b = chatPrompt(sc, s, who, hist(500), "hi").length;
    assert.ok(b <= a * 1.5);
    assert.equal(systemPrompt(sc, "turn"), systemPrompt(sc, "turn"));
  });
});
