# Plan 003: World stage

Base: plans 001 and 002 (strict schemas, nullable not optional, loose LLM numbers clamped in a
pure apply.ts, atomic store, origin checks, escape-first rendering). Only deltas below.

## Data (src/schema.ts)

WorldState goes to `version: 2`. Changes:

```ts
date: string                      // YYYY-MM-DD (was YYYY-MM)
countryIso2: string               // player's country, ISO 3166-1 alpha-2 upper case, e.g. "DE"
Relation = { country: string; iso2: string /* alpha-2 upper, "" if none */; score; status;
             office: string;      // who speaks for it, e.g. "Office of the German Chancellor"
             notes: string[] }    // diplomatic memory, keep last 8
Election = { type: string;        // "Federal election (Bundestag)"
             nextDate: string;    // YYYY-MM-DD
             system: string;      // one line on how power is won
             polls: { party: string; leader: string; pct: number; isPlayer: boolean }[] }   // 3..6, pct 0..100
WorldNews = { turn: number; date: string; iso2: string; country: string; headline: string; text: string;
              severity: "minor" | "major" | "crisis" }
election: Election
lastElection: { date: string; won: boolean; summary: string; results: { party: string; pct: number; isPlayer: boolean }[] } | null
worldNews: WorldNews[]            // keep last 40
chats: Record<string, ChatMessage[]>   // cast keyed by character id (unchanged); diplomacy keyed "dip:<ISO2>"
AdvisorEntry = { question; answer; turn; date; kind: "question" | "review" | "brief"; proposedOrders: string | null }
LogEntry.kind adds "world" and "election"
```

Turn span: `Span = "week" | "fortnight" | "month" | "quarter"`.

### LLM schemas

- Genesis adds: `countryIso2`, `election: Election`, relations with `iso2`, `office`, `notes: []`.
  Genesis guidance: the game starts at the beginning of the player's term, just after they won
  the most recent election (or took office by the country's real mechanism); start date = a
  plausible inauguration/swearing-in day close to the real current date (may be in the near past);
  `election.nextDate` per the real constitutional term; polls reflect a fresh winner's honeymoon.
  Relations: 8 to 14 countries incl. neighbours, major powers, key partners; `iso2` mandatory.
- TurnResult adds:
  ```ts
  worldNews: { iso2: string; country: string; headline: string; text: string; severity: "minor"|"major"|"crisis" }[]  // 2..5
  election: Election                          // current view after this turn (polls updated; nextDate unchanged unless resolved)
  electionResult: { held: boolean; won: boolean; summary: string;
                    results: { party: string; pct: number; isPlayer: boolean }[] } | null
  advisorBrief: string                        // 40..90 words, unprompted
  diplomaticMessages: { iso2: string; text: string }[]   // 0..2 foreign governments writing first
  ```
  relationUpdates gain `iso2: string | null`, `office: string | null`, `note: string | null`.
- AdvisorReply = `{ answer: string; proposedOrders: string | null }` (proposedOrders = ready-to-paste
  orders text when the answer recommends concrete actions, else null).
- DiplomacyReply = `{ reply: string; scoreDelta: number /* clamp ±10 */; note: string | null }`.

## Rules (apply.ts, pure)

- `advanceDate(date, span)`: week +7 d, fortnight +14 d, month +1 calendar month, quarter +3 calendar
  months; when adding months clamp the day to the target month's last day. UTC date math only.
- Election: if `state.election.nextDate <= newDate` the turn "crosses" the election. The engine
  computes this BEFORE calling the LLM and tells the prompt "THE ELECTION IS HELD THIS TURN on
  <date>: resolve it in electionResult". When crossed:
  - `electionResult` null or `held: false` → the LLM failed the contract: throw LLMError (save
    unchanged, user retries).
  - won → `lastElection` set, `election` from result (its nextDate must be after newDate; if not,
    set nextDate = old nextDate + 4 years), log kind "election".
  - lost → `lastElection` set, `gameOver = { over: true, reason: summary }`, log "election".
  When not crossed: ignore any electionResult; take `election` polls/type/system from result but
  keep the stored nextDate (the LLM cannot move the election except via a held result).
  Poll pct clamped 0..100.
- World news: clamp to 5 items, append to worldNews (cap 40) and one log entry kind "world" each.
- Diplomatic messages: unknown iso2 ignored; append to `chats["dip:"+iso2]` as from "character";
  log kind "message" titled with the country.
- advisorBrief → advisorLog entry kind "brief" (question "Turn brief").
- Relation updates: key by iso2 when given, else by country name; unknown → add (requires iso2).
- Delta clamp unchanged (±15 per turn whatever the span).

## Migration (src/migrate.ts)

Load path: `migrate(raw)`. v1 → v2: date `YYYY-MM` → `YYYY-MM-01`; `countryIso2` from a static
name→ISO2 table (src/iso.ts, generated once and committed; fallback ""); relations get
`iso2` from the same table, `office: "Government of <country>"`, `notes: []`; `election` = { type:
"Next national election", nextDate: date + 2 years, system: "", polls: [] } (the first v2 turn
fills polls; the prompt says "if polls are empty, fill them from the real situation");
`lastElection: null`, `worldNews: []`; advisorLog entries get `kind: "question"`,
`proposedOrders: null`; `version: 2`. Test with a committed v1 fixture.

## Engine and API

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | /api/saves/:id/turn | `{ orders: 0..4000, span: Span }` (span default "fortnight") | WorldState |
| POST | /api/saves/:id/advisor | `{ question: 0..2000, mode: "question"|"review", orders: 0..4000 }` (review: question may be empty; orders required) | WorldState |
| POST | /api/saves/:id/diplomacy | `{ iso2: /^[A-Z]{2}$/, text: 1..2000 }` | WorldState |

- `diplomacy`: if no relation with that iso2 exists, create one (country name from src/iso.ts
  table, score 0, status neutral, office "Government of <name>") before the call. Prompt: the
  relation (incl. notes), the country's interests (LLM knowledge), the chronicle, player's stats,
  last 10 lines of that channel, the message. Voice the office, never impersonate a named real
  person. Reply ≤120 words.
- Review prompt: the drafted orders + compact state; answer = critique (risks, costs, who
  objects, what is missing) and a `proposedOrders` improved version.
- Turn prompt: adds span ("Resolve exactly <span> from <date> to <newDate>"), campaign-season
  flag when nextDate is within 183 days of newDate, the election-crossing flag, and the last 8
  world news headlines (bounded) so the world has continuity. Guidance: short spans have 0 to 2
  events and focus on the orders; long spans more.
- Bump turn prompt bounds test accordingly (SC7 of spec 001 must still hold).

## Front end

- ALREADY DONE (committed): `public/vendor/countries-50m.json` (world-atlas, ids = ISO numeric),
  `public/vendor/topojson-client.min.js` (global `topojson`), `public/vendor/iso.json`
  (alpha-2 → { numeric, name }) and `src/iso.ts` (same table as `ISO`). See public/vendor/README.md.
  Server must serve .json and .js from public/vendor with correct content types.
- Projection: implement Natural Earth I (or Equal Earth) forward projection in app.js (no d3);
  draw country paths into an SVG; antimeridian: skip/clip polygons crossing ±180 by splitting
  rings at large x jumps. Wheel zoom + drag pan via viewBox. Country fill: player gold; relation
  status palette (ally teal, friendly light teal, neutral slate, tense amber, hostile orange, war
  red pulsing); none: dark grey. Fill transitions 600 ms. News pins: circle at country centroid
  (largest polygon's centroid), severity colour, pulse animation; hover shows headline.
  Click country → side card (flag emoji from iso2 via regional indicators, relation, office,
  last news about it, "Open diplomatic channel").
- Tabs above the map: World | Home regions (existing regions map).
- News ticker under the header: this turn's world news headlines scrolling (pause on hover).
- Elections panel (left column): type, date, countdown ("in 3 years 2 months" / "in 14 days"),
  poll bars (player's party highlighted), "Campaign season" badge within 6 months. Results night
  modal when the last turn returned an election: bars animate from 0 to result, then "Re-elected"
  or "Defeated" (defeat flows into the game-over modal).
- Diplomacy panel (right column, above Cast): list of channels (flag, country, preview of last
  message, date), unread dot for messages that arrived this turn; "New channel" opens a country
  picker (search over iso.json). Chat drawer reused with the office as title.
- Orders box: span selector (1 week / 2 weeks / 1 month / 3 months, default 2 weeks, remembered
  in localStorage), "Review with advisor" button (sends draft orders), End turn.
- Advisor panel: history shows kind badges (Question / Review / Turn brief); "Use as orders"
  button on entries with proposedOrders (fills the textarea, scrolls to it, brief highlight).
  The latest turn brief also appears as a toast after the turn.
- Motion (CSS + small JS, all disabled under prefers-reduced-motion): narrative typewriter (fast,
  ~2 ms/char by paragraph, click to skip); meter numbers count up/down over 800 ms with green/red
  flash; header date flip; toasts slide in (incoming cast/diplomatic messages, advisor brief,
  world crisis) and stack, auto-dismiss 6 s; busy overlay with a rotating wireframe globe (SVG/CSS)
  and the seconds counter; map pins pulse; results-night bar animation.
