# Plan 001: Mandate

## Stack

Node 25 + TypeScript run by `tsx` (no build step). Dependencies: `zod@4` (one schema source for
validation and for the JSON Schema passed to the CLIs, via `z.toJSONSchema`), `tsx`,
`typescript`. HTTP is `node:http` (no framework). Front end is vanilla HTML/CSS/JS in `public/`,
no bundler. Tests use `node:test` via `tsx --test`.

## Layout

```
package.json          scripts: start (tsx src/server.ts), test (tsx --test test/*.test.ts), typecheck (tsc --noEmit)
tsconfig.json         strict, module nodenext, noEmit
src/
  schema.ts           zod schemas + inferred types (the contract below), clamp helpers
  providers/
    types.ts          LLMProvider interface
    claude.ts         ClaudeCliProvider
    codex.ts          CodexCliProvider
    fake.ts           FakeProvider (deterministic, for tests)
    index.ts          makeProvider(settings)
  prompts.ts          system prompts and prompt builders (pure functions)
  engine.ts           newGame, playTurn, sendMessage (pure-ish: take provider + state, return new state)
  apply.ts            applyTurnResult(state, result) -> state  (pure, clamps, never throws on odd LLM values)
  store.ts            saves on disk (data/saves/<id>.json), settings (data/settings.json), atomic writes
  server.ts           HTTP API + static files, binds 127.0.0.1:4317 (PORT env overrides port only)
scenarios/
  nation-today.json   the first scenario (prompt text, turn length, start date rule)
public/
  index.html, app.js, styles.css
test/
  apply.test.ts, engine.test.ts, store.test.ts, prompt-size.test.ts
data/                 gitignored
```

## Data shape (src/schema.ts) — copy exactly

All LLM-facing schemas must be **strict-compatible** for Codex `--output-schema` (OpenAI strict
mode): every object property listed in `required`, `additionalProperties: false`, no optional
fields: use `.nullable()` instead of `.optional()`. Build them with `z.object({...}).strict()`.
Check the generated JSON Schema has `additionalProperties: false` and full `required` on every
object; if `z.toJSONSchema` output does not, post-process it in a `toStrictJsonSchema()` helper.

```ts
Stats = { approval, stability, economy, security, diplomacy: number 0..100; treasury: number (billions, may be negative) }
Region = { id: string; name: string; x: number 0..100; y: number 0..100; control: "government"|"contested"|"rebel"|"foreign"; unrest: 0..100; note: string }
Faction = { id; name; stance: "loyal"|"neutral"|"opposed"|"hostile"; influence: 0..100; agenda: string }
Character = { id; name; role: string; loyalty: 0..100; mood: string; bio: string; memory: string[] }   // memory: short notes, keep last 12
Relation = { country: string; score: -100..100; status: "ally"|"friendly"|"neutral"|"tense"|"hostile"|"war" }
Thread = { id; title: string; status: "open"|"resolved"; summary: string }
LogEntry = { turn: number; date: string /* YYYY-MM */; kind: "turn"|"event"|"message"|"system"; title: string; text: string }
ChatMessage = { from: "player"|"character"; text: string; turn: number }

WorldState = {
  version: 1; id: string; createdAt: string; updatedAt: string;
  scenarioId: string; country: string; difficulty: "easy"|"normal"|"hard";
  playerTitle: string;   // e.g. "President of France"
  turn: number;          // 0 at start
  date: string;          // YYYY-MM
  stats: Stats; regions: Region[]; factions: Faction[]; cast: Character[];
  relations: Relation[]; threads: Thread[];
  chronicle: string;     // rolling summary of the whole game, <= ~400 words, rewritten by the LLM each turn
  log: LogEntry[];       // full log, kept in the save for the UI, NEVER sent whole to the LLM
  chats: Record<characterId, ChatMessage[]>;
  suggestions: string[]; // 3 to 5 suggested actions for next turn
  gameOver: { over: boolean; reason: string };
}
```

LLM output schemas:

```ts
Genesis = { playerTitle; stats: Stats; regions: Region[]; factions: Faction[]; cast: Character[] /* memory: [] */;
            relations: Relation[]; threads: Thread[]; chronicle: string; openingNarrative: string; suggestions: string[] }

TurnResult = {
  narrative: string;                 // 150-400 words, second person, markdown allowed
  events: { title: string; text: string }[];         // 1 to 4
  statDeltas: { approval; stability; economy; security; diplomacy; treasury: number };  // each -15..15, treasury any
  regionUpdates: { id: string; control: Region["control"] | null; unrest: number | null; note: string | null }[];
  factionUpdates: { id: string; stance: Faction["stance"] | null; influence: number | null }[];
  castUpdates: { id: string; loyalty: number | null; mood: string | null; memoryNote: string | null }[];
  newCharacters: Character[];        // usually empty
  relationUpdates: { country: string; score: number | null; status: Relation["status"] | null }[];  // unknown country = add
  threadUpdates: { id: string; title: string; status: Thread["status"]; summary: string }[];        // unknown id = add
  messages: { characterId: string; text: string }[]; // unsolicited texts from cast to the player, 0 to 3
  chronicle: string;                 // the full updated rolling summary
  suggestions: string[];             // 3 to 5
  gameOver: { over: boolean; reason: string };
}

ChatReply = { reply: string; memoryNote: string | null; loyaltyDelta: number /* -10..10 */ }
```

## Rules in apply.ts (one place, pure)

- Clamp every 0..100 field, relation score to -100..100, stat deltas to -15..15 (treasury
  delta not clamped). Unknown region/faction/cast ids in updates are ignored. Unknown relation
  country or thread id is added. Character memory keeps the last 12 notes.
- turn += 1; date advances one month (YYYY-MM, December rolls the year).
- Append log entries: one `turn` entry (narrative), one per event, one `message` per cast
  message; cast messages also append to `chats[characterId]` as `from: "character"`.
- Set chronicle, suggestions, gameOver from the result. updatedAt = now.
- Returns a new object; never mutates the input.

## Prompts (prompts.ts)

- System prompt (constant per scenario, so the CLIs can cache it): role "game master of a
  realistic present-day grand-strategy simulation", rules: plausible consequences, actions have
  costs, characters have their own agendas and can lie, difficulty scales how hard luck and
  rivals push, never break character, stats meaning, the ids rule (use existing ids exactly).
- Turn prompt: compact JSON of state **without `log` and `chats`**, with each character's memory
  trimmed to the last 5 notes, plus the last 3 log entries of kind `turn`, plus the player's orders,
  plus "Advance one month. Return TurnResult." This keeps the prompt bounded (SC7).
- Chat prompt: the character (full), the chronicle, nation stats, last 10 chat lines with
  that character, the player's message. Answer in character, short (≤120 words).
- Genesis prompt: scenario text + country + difficulty + today's real date as start date.

## Provider contract (src/providers/types.ts)

```ts
export interface LLMProvider {
  name: string;
  generate<T>(req: { system: string; prompt: string; schema: z.ZodType<T>; schemaName: string; timeoutMs?: number }): Promise<T>;
}
```

- Both CLI providers: `child_process.spawn` with an args array (never a shell string), prompt
  sent on **stdin**, cwd = an empty dir `data/llm-cwd/` (created on start), default timeout 180 s,
  kill on timeout. Parse output, then `schema.parse()` at the boundary; on failure throw
  `LLMError` with a short message and the first 500 chars of raw output.
- Claude: `claude -p --output-format json --json-schema <strict json schema string>
  --system-prompt <system> --tools "" --strict-mcp-config --setting-sources "" --no-session-persistence
  --disable-slash-commands --model <model>`. Read `structured_output` from the JSON; if missing, try
  `JSON.parse(result)`. `is_error: true` → LLMError. Do NOT use `--bare` (it skips keychain, breaks
  subscription auth).
- Codex: write the strict JSON schema to a temp file, `codex exec --skip-git-repo-check --ephemeral
  -s read-only --output-schema <file> -o <outfile> [-m <model>] -` with system + prompt joined
  on stdin (system first, under a "# Instructions" heading). Read and parse `<outfile>`.
- Fake: returns deterministic, schema-valid objects (genesis with 10 regions etc.); records the
  last prompt it received (for SC7).
- Binary path overridable with env `CLAUDE_BIN`, `CODEX_BIN`.

## Settings

`{ engine: "claude"|"codex"; claudeModel: "sonnet"|"opus"|"haiku"; codexModel: string /* "" = CLI default */ }`,
default `{ engine: "claude", claudeModel: "sonnet", codexModel: "" }`, in `data/settings.json`.

## HTTP API (server.ts) — JSON in/out, errors `{ error: string }` with 4xx/5xx

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | /api/settings | | Settings |
| PUT | /api/settings | Settings (validated) | Settings |
| GET | /api/saves | | `{ id, country, playerTitle, turn, date, updatedAt }[]` newest first |
| POST | /api/saves | `{ country: string(1..60), difficulty }` | WorldState (runs genesis) |
| GET | /api/saves/:id | | WorldState |
| DELETE | /api/saves/:id | | `{ ok: true }` |
| POST | /api/saves/:id/turn | `{ orders: string(0..4000) }` | WorldState |
| POST | /api/saves/:id/chat | `{ characterId, text: string(1..2000) }` | WorldState |

- Save ids: `crypto.randomUUID()`; validate `:id` against a UUID regex before touching disk.
- One in-flight LLM request per save (409 if busy). Body limit 64 KB.
- Static: serve `public/` with correct content types; no directory traversal.
- Store: write to `<file>.tmp` then `rename` (atomic). Save only after a successful apply (SC4).

## Front end (public/)

One page, two views. **Home**: list of saves (continue, delete), new-game form (country,
difficulty), settings (engine, model). **Play**: left column nation stats (bar + value + last
delta), factions, relations; centre the regions map (SVG 100x100 viewBox: circles at x,y sized
by nothing special, coloured by control, ring opacity by unrest, label name, hover note) above
the latest narrative (render simple markdown: paragraphs, bold, italics, lists) and the orders
textarea with suggestion chips and an "End turn" button; right column the cast (loyalty bar, mood,
click to open a chat drawer) and open threads; bottom a scrollable event log. A spinner/overlay
with elapsed seconds while a request runs; errors shown in a dismissible banner. Dark, legible,
original look (no imitation of any existing product). Escape all LLM text before inserting
into the DOM (no `innerHTML` with raw LLM text except after the escape-then-markdown function).
