# Plan 002: Any world, world creator, advisor

Builds on plan 001 (read it: stack, provider contract, strict-schema rule, apply-is-pure rule,
atomic store, origin checks all still apply). Only the deltas are below.

## Data shape v2 (src/schema.ts) — copy exactly

The nation-specific fields become generic. Strict-mode rules from plan 001 still hold (all
properties required, nullable not optional, LLM numbers loose and clamped in apply.ts).

```ts
Meter = { id: string; label: string; kind: "pct" | "signed" | "amount";
          value: number; unit: string /* "" or e.g. "bn €", "kg", "years" */; description: string }
  // pct: 0..100, delta clamp ±15 per turn
  // signed: -100..100, delta clamp ±15
  // amount: unbounded, delta not clamped (money, population, oxygen reserve)
Place = { id; name; x: 0..100; y: 0..100;
          status: "held" | "contested" | "hostile" | "neutral";   // held = the player's side controls it
          tension: 0..100; note: string }
Faction = unchanged (id, name, stance loyal|neutral|opposed|hostile, influence 0..100, agenda)
Character = unchanged (id, name, role, loyalty 0..100, mood, bio, memory[] last 12)
Relation = { name: string; score: -100..100; status: ally|friendly|neutral|tense|hostile|war }   // "country" renamed "name"
Thread, LogEntry, ChatMessage, GameOver = unchanged, except LogEntry.date is any non-empty string
AdvisorEntry = { question: string; answer: string; turn: number }

WorldState v2 = {
  version: 2; id; createdAt; updatedAt;
  scenarioId: string; scenarioTitle: string;
  setup: string;                 // what the player typed in the setup line ("" allowed)
  difficulty: "easy"|"normal"|"hard";
  worldTitle: string;            // e.g. "France, 2026" or "The Salt Crown: House Arvel"
  playerName: string;            // "" when the world has no named player character
  playerTitle: string;
  advisor: { name: string; title: string };
  turnUnit: "day"|"week"|"month"|"season"|"year";
  turn: number; date: string;    // date is free text set by the LLM ("2027-03", "Spring, Year 3 of Arvel", "Age 14 (2009)")
  meters: Meter[];               // 3 to 8
  places: Place[]; factions: Faction[]; cast: Character[]; relations: Relation[]; threads: Thread[];
  chronicle: string; log: LogEntry[]; chats: Record<string, ChatMessage[]>;
  advisorLog: AdvisorEntry[];    // keep last 30
  suggestions: string[]; gameOver: GameOver;
}
```

LLM schemas:

```ts
Genesis = { worldTitle; playerName; playerTitle; advisor: {name,title}; startDate: string;
            meters: Meter[]; places: Place[]; factions: Faction[]; cast: Character[]; relations: Relation[];
            threads: Thread[]; chronicle; openingNarrative; suggestions: string[] }
  // refine: meters 3..8, places >= 3, cast >= 4. factions and relations may be empty.

TurnResult = {
  narrative; events[]; newDate: string;                         // LLM advances the date by one turnUnit
  meterDeltas: { id: string; delta: number }[];                 // unknown id ignored
  newMeters: Meter[];                                           // rare; total capped at 8
  placeUpdates: { id; status: Place["status"]|null; tension: number|null; note: string|null }[];
  newPlaces: Place[];                                           // rare; total capped at 20
  factionUpdates, castUpdates, newCharacters: unchanged;
  relationUpdates: { name; score: number|null; status: ...|null }[];   // unknown name = add
  threadUpdates, messages, chronicle, suggestions, gameOver: unchanged
}

ChatReply = unchanged
AdvisorReply = { answer: string }   // 80 to 250 words, markdown allowed
```

## Migration (src/migrate.ts, pure)

`migrateSave(raw: unknown): WorldState` — if `version === 1`: stats → meters
(approval/stability/economy/security/diplomacy as pct with labels, treasury as amount with unit
"bn"), regions → places (control government→held, contested→contested, rebel→hostile,
foreign→neutral; unrest→tension), relations country→name, date kept, scenarioTitle "Nation today",
setup = country, worldTitle = `${country}`, playerName "", advisor {name:"Chief of Staff",
title:"Chief of Staff"} or the first cast member whose role contains "Chief of Staff",
turnUnit "month", advisorLog []. Then parse with WorldStateSchema v2. The store calls it on every
load, so saves migrate lazily and are written as v2 on the next save. Add a v1 fixture
(test/fixtures/save-v1.json) built from the v1 shape and a test.

## Scenarios

`ScenarioSchema` v2:

```ts
Scenario = { id: /^[a-z0-9-]+$/; title; tagline: string; turnUnit; custom: boolean;
             setupLabel: string; setupPlaceholder: string; setupRequired: boolean;
             brief; genesisGuidance; turnGuidance; chatGuidance; advisorGuidance }
```

- Built-ins in `scenarios/*.json`: rewrite `nation-today.json` to v2 (keep its brief, adapt guidance
  to meters/places; meters approval, stability, economy, security, diplomacy pct + treasury amount),
  and write `salt-crown.json`, `one-life.json`, `red-dust.json`. Each must be a strong, specific,
  original game-master brief (setting, tone, what meters exist and what they mean, how to place
  places on the 0..100 map, typical factions and cast, how hard to push, what makes a game over).
  One Life: places = the locations of the life (home town, school, city...), cast = family,
  friends, partners, colleagues; factions may be empty; gameOver on death, with an epilogue.
- Custom worlds: `data/scenarios/<id>.json` (gitignored data dir). Built from a template in
  `src/scenarios.ts`: `makeCustomScenario({title, premise, turnUnit, tone})` produces a Scenario with
  generic but good guidance and the premise embedded in the brief; id = slug(title) + "-" + 6 random
  hex chars. No LLM call at creation. Setup line for custom worlds: label "Anything to add?
  (optional)", not required.
- `listScenarios()` = built-ins (custom:false) then custom (custom:true), each as
  `{ id, title, tagline, turnUnit, custom, setupLabel, setupPlaceholder, setupRequired }`.
- `loadScenario(id)`: built-in dir first, then data/scenarios. Id validated by regex.

## Prompts

- System prompt per scenario (constant, cacheable) as before, generalised: meters/places wording.
- Turn prompt: as before (no log, no chats, memory trimmed to 5, last 3 turn entries), plus
  turnUnit and "return newDate advanced by one <turnUnit>".
- Advisor prompt: advisor identity, scenario.advisorGuidance, compact state (same as turn prompt),
  the last 5 advisor entries, the question. Answer: frank, specific, options with trade-offs.
  Advisor timeout 120 s.

## HTTP API changes

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | /api/scenarios | | ScenarioSummary[] |
| POST | /api/scenarios | `{ title: 1..80, premise: 1..2000, turnUnit, tone: 0..200 }` | ScenarioSummary |
| DELETE | /api/scenarios/:id | | `{ok:true}` (404 for built-ins or unknown) |
| GET | /api/saves | | `{ id, scenarioId, scenarioTitle, worldTitle, playerTitle, turn, date, updatedAt, gameOver }[]` |
| POST | /api/saves | `{ scenarioId, setup: 0..600, difficulty }` (400 if setupRequired and empty) | WorldState |
| POST | /api/saves/:id/advisor | `{ question: 1..2000 }` | WorldState (advisorLog appended; turn/date unchanged) |

Turn and chat endpoints unchanged. Advisor shares the per-save busy lock (409).

## Front end changes (public/)

- Home: "Worlds" grid of cards (title, tagline, "1 turn = a <unit>", custom badge + delete on
  custom). Clicking a card opens a start panel: the world's setup line (label/placeholder,
  required mark), difficulty, Start. A "Create a world" card opens the creator form (title,
  premise textarea with counter, turn length select, tone). Saves list shows world title,
  scenario, player title, turn, date; game-over saves marked.
- Play: header shows worldTitle, playerName/playerTitle, date, "turn N".
  Left column "Meters" renders state.meters generically: pct and signed as bars (signed bar centred),
  amount as a big number with unit; delta arrows as before (by meter id). Places map uses
  status colours (held teal, contested amber, hostile red, neutral slate) and tension ring; fix
  label overlap: nudge labels apart (simple iterative repulsion on label boxes, or alternate
  label above/below when two points are within 8 units). Factions/relations/threads hidden when empty.
- Advisor panel above Orders: advisor name and title, question input, Ask button (busy overlay
  "Your advisor is thinking… Ns"), and the history (newest first, collapsible, markdown-rendered
  with the same escape-first renderer).
- Existing escape rules apply to every LLM string, including meter labels and world titles.
