# 005 — Plan

## Shape
- `electron/main.cjs` (plain JS, no build step): single-instance lock; on ready, resolves the data dir
  `app.getPath("userData")`, picks a free localhost port, spawns the bundled server as a child process
  with `process.execPath` and `ELECTRON_RUN_AS_NODE=1`, env `PORT`, `MANDATE_DATA_DIR`,
  `MANDATE_APP=1`, the engine env below; waits for HTTP 200 then loads `http://127.0.0.1:<port>/`
  in a BrowserWindow (contextIsolation on, nodeIntegration off, no preload needed). External links
  (sign-in URLs, GitHub) open in the default browser via `shell.openExternal`, never in the window.
  Shows a small loading page while waiting and an error page with the server log tail if the server
  does not start. On quit, kills the server child (and its children).
- Server bundle: `esbuild src/server.ts --bundle --platform=node --format=esm --outfile=dist/server.mjs`
  (zod bundled in). `dist/` sits beside `public/` and `scenarios/`, so the existing
  `import.meta.url` + `..` path lookups keep working. Script: `npm run build:server`.
- Engines inside the app (`src/engines.ts`, `src/providers/exec.ts`), active only when env says so,
  so `npm start` behaves exactly as today:
  - `MANDATE_NPM_CLI`: path to the bundled `npm/bin/npm-cli.js`. When set, install runs
    `<MANDATE_NODE> <npm-cli.js> install -g --prefix <MANDATE_ENGINES_DIR> <pkg>` (no system npm needed).
  - `MANDATE_NODE` + `MANDATE_ENGINES_DIR` (`<userData>/engines`).
  - main.cjs writes a `node` shim (`<userData>/bin/node`, and `node.cmd` on Windows) that runs
    Electron as Node (`ELECTRON_RUN_AS_NODE=1 exec "<execPath>" "$@"`), so CLIs with a
    `#!/usr/bin/env node` shebang run with no system Node.
  - PATH given to the server = `<userData>/bin` + engines bin dir + the user's login-shell PATH
    (macOS/Linux: `$SHELL -ilc 'printf %s "$PATH"'` with a 3 s timeout, fallback to the common dirs
    `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.npm-global/bin`) + the inherited PATH.
  - Windows: never spawn a `.cmd`/`.bat` through a shell (args include the long system prompt). Resolve a
    bare command to an `.exe` on PATH, or to the npm package's JS bin (read from the `.cmd` shim's
    target or `node_modules/<pkg>/package.json` `bin`) and run it with `MANDATE_NODE`. If the Claude
    CLI offers a system-prompt-file flag, use it on every OS to stay under command-line length limits.
- Packaging: electron-builder config in `package.json` `build`: appId `io.github.abrunetlemercier-hash.mandate`,
  productName `Mandate`; files `dist/**`, `public/**`, `scenarios/**`, `electron/**`, the `npm` package;
  mac `dmg` (arm64 + x64), ad-hoc signed so Apple-silicon Macs show "Open Anyway" and not "damaged";
  win `nsis` (per-user, no admin); linux `AppImage`. Icon: an original icon in `build/icon.png` (1024²).
  Scripts: `npm run app` (dev: build server, launch Electron), `npm run dist` (local package).
- CI: `.github/workflows/release.yml` on tag `v*`: matrix macos-latest / windows-latest / ubuntu-latest,
  `npm ci`, `npm test`, `npm run dist -- --publish always` with `GH_TOKEN`, assets on the Release.
- README: "Download" section first.

## Risks
- Electron's bundled Node must be ≥ 22 (pick a current Electron).
- Windows paths are untestable here: unit-test the command resolution; declare the gap.
