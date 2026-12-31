# 005 — Mandate as a downloadable desktop game

## Intent
A player downloads one file from the GitHub Releases page, opens it, and plays Mandate in its own
window, with no Terminal, no Node and no git. Decided with Alex on 2026-12-31:
- Platforms: macOS (.dmg), Windows (installer .exe), Linux (.AppImage), built by GitHub Actions.
- Window: its own window (Electron), with a Dock/taskbar icon.
- Signing: unsigned for now. The download instructions explain the one-time "Open Anyway" (macOS)
  and "More info → Run anyway" (Windows) steps. Signing can be added later without other changes.

## Users
Friends of Alex and anyone who finds the public repo, many of them not developers.

## Non-goals
- Auto-update (a new version is a new download).
- Code signing and notarization.
- Changing the game itself, the browser/`npm start` flow, or `install.sh`.

## Success criteria
1. SC-1 Opening the app shows the game home page in its own window within 10 s; no Terminal opens
   and no browser opens.
2. SC-2 Saves and settings live in the per-user app data folder (not inside the app bundle), survive
   quitting and reopening the app, and an app update does not touch them.
3. SC-3 On a machine with no Node and no AI CLI, the AI engine menu's one-click "Install and sign in"
   works from inside the app (the app carries what it needs to install the CLIs).
4. SC-4 An AI CLI the player already installed (e.g. `claude` in ~/.local/bin or Homebrew) is found
   even though GUI apps on macOS/Linux do not inherit the shell PATH.
5. SC-5 Quitting the app (window close on Windows/Linux, Cmd+Q on macOS) stops the game server and any
   child processes; reopening works; two copies of the app do not run at once (second launch focuses
   the first window).
6. SC-6 Pushing a tag `v*` builds the three packages on GitHub Actions and attaches them to a GitHub
   Release.
7. SC-7 The README has a "Download" section at the top: which file to pick per OS and the first-open
   steps for an unsigned app. The one-command installer stays as the alternative.
8. SC-8 Existing tests pass; `npm start` and `install.sh` behave as before.
