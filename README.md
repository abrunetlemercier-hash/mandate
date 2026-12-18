# Mandate

A local grand-strategy sim. You lead a real nation of today (type any country), one month per turn,
and every turn is played by an LLM: it writes what happens, moves the stats, plays foreign powers,
and voices a scheming cast of ministers, generals, rivals and journalists you can message at any time.
Original game, no hosted service, no API keys.

## Run it

```
npm install
npm start
```

Then open <http://127.0.0.1:4317>. The server binds to loopback only. `PORT=4400 npm start` changes the port.

Requirements: Node 22+ (developed on 25), and at least one of the CLIs below, already logged in.

## How it talks to the LLM

Mandate has no API client. For every turn it runs an official CLI on your machine, in an empty working
directory with tools, MCP servers, settings and session persistence switched off, and reads back a JSON
object that is validated against a schema before anything is saved:

- **Claude** (default): `claude -p` on your Claude subscription (models: sonnet, opus, haiku).
- **Codex**: `codex exec` on your ChatGPT subscription (CLI default model, or type a model name).

Set the binary path with `CLAUDE_BIN` / `CODEX_BIN` if they are not on your `PATH`.

**Subscription usage limits still apply.** There is no per-turn bill, but every new game, turn and chat
message is a real request against your plan's allowance (a turn takes roughly 20 to 60 seconds; a new game
about a minute). Opus and long sessions burn the allowance faster than Sonnet or Haiku. If you hit the
limit the turn fails with an error and your save is unchanged.

## Playing

- **New game**: a country and a difficulty (easy, normal, hard). The LLM builds the starting world from the
  country's real situation: stats, regions, factions, cast, foreign relations, open storylines.
- **End turn**: write orders in plain language (or click a suggestion). One month passes.
- **Chat**: message anyone in the cast. Time does not advance; they remember the conversation and their
  loyalty can move.
- **Advisor**: the panel above Orders takes any question ("what are my three most urgent problems?") and
  returns a frank briefing from your Chief of Staff (or the cast member whose role matches): options,
  trade-offs, who will object. No turn passes and nothing in the world changes; the last 30 answers are
  saved with the game. Older saves without advisor history load as before.
- Region labels on the map are placed so they do not overlap; a thin line links a moved label to its dot.
- The prompt stays the same size however long you play: the game keeps a rolling chronicle instead of
  sending the whole log.

## Settings and saves

Settings (engine, Claude model, Codex model) are edited in the UI and stored in `data/settings.json`.
Saves are plain JSON, one file per game, in `data/saves/<uuid>.json`, written atomically after every turn
and message. A failed or malformed LLM answer never changes a save. `data/` is gitignored; delete a game in
the UI or remove its file.

## Development

```
npm test          # node:test via tsx, fake provider only, no LLM calls
npm run typecheck # tsc --noEmit
```

Design: `specs/001-mandate/` (spec, plan, tasks). The scenario brief (the game master's rules) is
`scenarios/nation-today.json`.
