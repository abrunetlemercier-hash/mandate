# Mandate

A local grand-strategy sim. You lead a real nation of today (type any country), you choose how much time each turn covers,
and every turn is played by an LLM: it writes what happens, moves the stats, plays foreign powers,
and voices a scheming cast of ministers, generals, rivals and journalists you can message at any time.
Original game, no hosted service, no API keys.

## Download

Get the app from **<https://mandate-game-cai.pages.dev>** or the [Releases page](https://github.com/abrunetlemercier-hash/mandate/releases/latest). No Terminal, no Node,
no git. You still need **one** subscription (Claude Pro/Max or ChatGPT Plus/Pro); the app installs and signs in the AI
tool for you from its **AI engine** menu.

| Your computer | Download |
|---|---|
| Mac with Apple silicon (M1 or newer) | `Mandate-<version>-arm64.dmg` |
| Mac with an Intel chip | `Mandate-<version>.dmg` |
| Windows | `Mandate-Setup-<version>.exe` |
| Linux | `Mandate-<version>.AppImage` |

The app is not signed yet, so your system asks you to confirm the first time you open it:

- **macOS:** open the `.dmg`, drag Mandate to Applications, and open it. macOS says it cannot verify the app: open
  **System Settings > Privacy & Security**, scroll down, click **Open Anyway** next to Mandate, and confirm.
  You only do this once.
- **Windows:** run the installer. If a blue "Windows protected your PC" box appears, click **More info**, then **Run anyway**.
- **Linux:** make the file executable (right-click > Properties > Allow executing, or `chmod +x Mandate-*.AppImage`),
  then double-click it.

Your saves and settings are stored in your user data folder (macOS `~/Library/Application Support/Mandate`,
Windows `%APPDATA%\Mandate`, Linux `~/.config/Mandate`), not inside the app, so a new version never touches them.
To update, download the new version and install it over the old one.

Prefer the command line? Use the installer below.

## Quick start

You need **one** of these subscriptions: Claude Pro/Max, or ChatGPT Plus/Pro. No API keys.

### One command (alternative to the download)

On macOS or Linux, paste this in a terminal:

```
curl -fsSL https://raw.githubusercontent.com/abrunetlemercier-hash/mandate/main/install.sh | bash
```

It downloads the game to `~/mandate`, installs Node 22 if you lack it (Homebrew, else nvm; never sudo), installs
the dependencies, creates a launcher (`~/Desktop/Mandate.command` on macOS, `mandate` and a menu entry on Linux),
then starts the game and opens <http://127.0.0.1:4317>. Run it again any time to update. `MANDATE_DIR=/some/path`
changes the folder; `MANDATE_NO_START=1` installs without starting.

Then, on the home screen, open the **AI engine** menu and click **Install and sign in** (or **Sign in**) for
Claude or Codex. It runs the install, opens your browser to log in, and shows a fallback link if the browser
does not open.

Windows is not covered by the script yet: use the manual install below.

### Manual install

1. **Install Node** from <https://nodejs.org> (version 22 or newer).
2. **Install one AI CLI and sign in to it.** The easy way: start the game (step 3), open the **AI engine** menu on
   the home screen and click **Install and sign in** (or **Sign in** if the tool is already installed). The manual
   commands below still work if you prefer, or if your system blocks global npm installs.
   - Claude: `npm install -g @anthropic-ai/claude-code` (or `curl -fsSL https://claude.ai/install.sh | bash`), then run `claude` once, log in, and type `/exit`.
   - ChatGPT: `npm install -g @openai/codex` (or `brew install codex`), then run `codex login`.
3. **Get and start the game.**
   ```
   git clone https://github.com/abrunetlemercier-hash/mandate && cd mandate && npm install && npm start
   ```
   Open <http://127.0.0.1:4317>.

Pick your engine in the **AI engine** menu on the home screen: each engine shows whether it is ready, has a
**Test connection** button, and shows the install steps if it is missing. The server binds to loopback only;
`PORT=4400 npm start` changes the port.

## How it talks to the LLM

Mandate has no API client. For every turn it runs an official CLI on your machine, in an empty working
directory with tools, MCP servers, settings and session persistence switched off, and reads back a JSON
object that is validated against a schema before anything is saved:

- **Claude** (default): `claude -p` on your Claude subscription (models: sonnet, opus, haiku).
- **Codex**: `codex exec` on your ChatGPT subscription (CLI default model, or type a model name).

Set the binary path with `CLAUDE_BIN` / `CODEX_BIN` if they are not on your `PATH`. `GET /api/engines` reports which CLIs are installed (cached 30 s); `POST /api/engines/test` makes one tiny real call.

**Subscription usage limits still apply.** There is no per-turn bill, but every new game, turn and chat
message is a real request against your plan's allowance (a turn takes roughly 20 to 60 seconds; a new game
about a minute). Opus and long sessions burn the allowance faster than Sonnet or Haiku. If you hit the
limit the turn fails with an error and your save is unchanged.

## Playing

- **New game**: a country and a difficulty (easy, normal, hard). The LLM builds the starting world from the
  country's real situation: stats, regions, factions, cast, foreign relations, open storylines.
- **End turn**: write orders in plain language (or click a suggestion). The turn covers the span you pick:
  1 week, 2 weeks (default), 1 month or 3 months. The game date is a day (`YYYY-MM-DD`) and advances
  exactly that span (months are calendar months, the day clamped to the month's end). Short spans have
  fewer events.
- **Fresh mandate and elections**: a new game starts at the beginning of your term, just after you won the
  last election (or took office by the country's real mechanism). `election` holds the next vote (type,
  date from the real constitutional calendar, how power is won) and the polls, which move every turn. In
  the six months before the vote the turns are campaign season. The turn that reaches the election date
  resolves it: the engine decides that before calling the LLM and the LLM must return a result (else the
  turn fails and the save is unchanged). A win starts a new term with a new date; a loss ends the game.
- **World stage**: every turn the world moves on its own: 2 to 5 world news items (other countries'
  elections, wars, deals, coups, disasters, markets), last 40 kept, each tagged with a country (ISO
  alpha-2) so the front end can pin it on the world map (`public/vendor/` holds the map data, served
  locally). Relations carry an ISO code and the office that speaks for that government.
- **Diplomacy**: message any country's government (`POST /api/saves/:id/diplomacy`, `{ iso2, text }`).
  The reply is voiced by that government's office (never a named real person), remembers the channel,
  can move the relation score by up to 10 points, and is free (no turn passes). Governments may also
  write to you first during a turn. A channel for a new country creates its relation.
- **Chat**: message anyone in the cast. Time does not advance; they remember the conversation and their
  loyalty can move.
- **Advisor**: the panel above Orders takes any question ("what are my three most urgent problems?") and
  returns a frank briefing from your Chief of Staff (or the cast member whose role matches): options,
  trade-offs, who will object. No turn passes and nothing in the world changes; the last 50 entries are
  saved with the game. **Review** (`mode: "review"`) critiques your drafted orders before you end the turn;
  answers with concrete recommendations carry `proposedOrders` ("Use as orders"); and after every turn
  the advisor adds a short unprompted turn brief.
- **Saves from earlier versions** (v1: `YYYY-MM` dates, no election) migrate on load, in memory
  (`src/migrate.ts`); the file is rewritten as v2 by the next turn. The first v2 turn fills the polls.
- Region labels on the map are placed so they do not overlap; a thin line links a moved label to its dot.
- The prompt stays the same size however long you play: the game keeps a rolling chronicle instead of
  sending the whole log.

## Settings and saves

Settings (engine, Claude model, Codex model) are edited in the AI engine menu and stored in `data/settings.json`.
Saves are plain JSON, one file per game, in `data/saves/<uuid>.json`, written atomically after every turn
and message. A failed or malformed LLM answer never changes a save. `data/` is gitignored; delete a game in
the UI or remove its file.

## Real data and credits

A new game fetches real figures once, caches them in `data/cache/` (30 days) and hands them to the genesis
prompt as ground truth; if a fetch fails the game starts without them (`src/realdata.ts`).

- Economy and demography: [World Bank Open Data](https://data.worldbank.org), licence CC BY 4.0 (GDP, GDP growth,
  inflation, unemployment, central government debt, population, military expenditure).
- Elections: [ParlGov](https://www.parlgov.org) `view_election.csv` (Doring and Manow), licence CC BY-SA
  (the country's last two parliamentary elections).

## Development

```
npm test          # node:test via tsx, fake provider only, no LLM calls
npm run typecheck # tsc --noEmit
```

Design: `specs/001-mandate/`, `specs/002-advisor-map/`, `specs/003-world-stage/`, `specs/004-speed-memory/` (spec, plan, tasks). The scenario brief (the game master's rules) is
`scenarios/nation-today.json`.

## License

[MIT](LICENSE). The vendored world-map data and `topojson-client` in `public/vendor/` keep their own ISC
licences (see the files there).
