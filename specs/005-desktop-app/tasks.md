# 005 — Tasks
- [X] T1 Server bundle with esbuild (`build:server`), check `node dist/server.mjs` serves the game with MANDATE_DATA_DIR.
- [X] T2 Engine env support in engines.ts / exec.ts (npm via MANDATE_NPM_CLI, engines prefix, Windows command resolution, system-prompt-file if available) + tests. `npm start` unchanged.
- [X] T3 electron/main.cjs: single instance, free port, server child, node shim, PATH, loading/error page, external links, clean quit.
- [X] T4 electron-builder config, icon, `npm run app` / `npm run dist`; build the macOS dmg locally and run the packaged app.
- [X] T5 release.yml workflow.
- [X] T6 README Download section.
