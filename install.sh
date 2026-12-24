#!/usr/bin/env bash
# Mandate installer for macOS and Linux. No sudo, safe to run again.
#   curl -fsSL https://raw.githubusercontent.com/abrunetlemercier-hash/mandate/main/install.sh | bash
# Env overrides: MANDATE_DIR, MANDATE_REPO, MANDATE_BRANCH, MANDATE_NO_START=1
set -euo pipefail

# Everything runs inside main, called on the last line, so a download cut short by curl | bash runs nothing.
main() {
DIR="${MANDATE_DIR:-$HOME/mandate}"
REPO="${MANDATE_REPO:-https://github.com/abrunetlemercier-hash/mandate.git}"
BRANCH="${MANDATE_BRANCH:-main}"
TARBALL="https://github.com/abrunetlemercier-hash/mandate/archive/refs/heads/${BRANCH}.tar.gz"
NVM_VERSION="v0.40.3"
PORT_DEFAULT=4317

say() { printf '\n==> %s\n' "$*"; }
die() { printf '\nError: %s\n' "$*" >&2; exit 1; }

case "$(uname -s)" in
  Darwin) OS=mac ;;
  Linux) OS=linux ;;
  *) die "This script covers macOS and Linux. On Windows, follow the manual steps in the README." ;;
esac
command -v curl >/dev/null 2>&1 || die "curl is required."

# 1. Get the game ------------------------------------------------------------
is_game_dir() { [ -f "$1/package.json" ] && grep -q '"name": *"mandate"' "$1/package.json"; }

say "Getting Mandate into $DIR"
if [ -d "$DIR/.git" ] && is_game_dir "$DIR"; then
  if command -v git >/dev/null 2>&1; then
    git -C "$DIR" pull --ff-only || die "Could not update $DIR (local changes?). Fix it or set MANDATE_DIR elsewhere."
  else
    echo "git is not installed; keeping the existing copy."
  fi
elif [ -d "$DIR" ] && [ -n "$(ls -A "$DIR")" ]; then
  if is_game_dir "$DIR"; then
    say "Existing copy without git; refreshing it from the tarball (data/ is kept)."
    curl -fsSL "$TARBALL" | tar -xz --strip-components=1 -C "$DIR"
  else
    die "$DIR exists, is not empty and is not Mandate. Set MANDATE_DIR to another folder."
  fi
else
  mkdir -p "$DIR"
  if command -v git >/dev/null 2>&1; then
    git clone --branch "$BRANCH" "$REPO" "$DIR"
  else
    echo "git is not installed; downloading the tarball instead."
    curl -fsSL "$TARBALL" | tar -xz --strip-components=1 -C "$DIR"
  fi
fi
is_game_dir "$DIR" || die "$DIR does not look like Mandate after download."

# 2. Node 22+ ----------------------------------------------------------------
node_ok() { command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ]; }

load_nvm() {
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  # nvm.sh is not written for set -eu
  set +eu
  # shellcheck disable=SC1091
  [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
  set -eu
}

if node_ok; then
  say "Node $(node -v) found."
else
  say "Node 22 or newer is needed."
  if [ "$OS" = mac ] && command -v brew >/dev/null 2>&1; then
    echo "Installing Node with Homebrew."
    brew install node
    hash -r
  fi
  if ! node_ok; then
    load_nvm
    if ! command -v nvm >/dev/null 2>&1; then
      echo "Installing nvm $NVM_VERSION (Node version manager) in your home folder."
      curl -fsSL "https://raw.githubusercontent.com/nvm-sh/nvm/${NVM_VERSION}/install.sh" | PROFILE=/dev/null bash
      load_nvm
    fi
    command -v nvm >/dev/null 2>&1 || die "nvm did not load. Install Node 22 from https://nodejs.org and run this again."
    echo "Installing Node 22 with nvm."
    set +eu; nvm install 22; nvm use 22 >/dev/null; set -eu
  fi
  node_ok || die "Node 22 or newer is still missing. Install it from https://nodejs.org and run this again."
  echo "Node $(node -v) ready."
fi

# 3. Dependencies ------------------------------------------------------------
say "Installing dependencies"
cd "$DIR"
if [ -f package-lock.json ]; then npm ci; else npm install; fi

# 4. Launcher ----------------------------------------------------------------
START="$DIR/scripts/start-and-open.sh"
chmod +x "$START"
NVM_LINE='[ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ] && . "${NVM_DIR:-$HOME/.nvm}/nvm.sh"'

if [ "$OS" = mac ]; then
  if [ -d "$HOME/Desktop" ]; then
    say "Creating the launcher $HOME/Desktop/Mandate.command"
    cat > "$HOME/Desktop/Mandate.command" <<LAUNCH
#!/usr/bin/env bash
cd "$DIR" || exit 1
$NVM_LINE
exec "$START"
LAUNCH
    chmod +x "$HOME/Desktop/Mandate.command"
  else
    echo "No Desktop folder; skipping the Desktop launcher."
  fi
else
  say "Creating the launcher $HOME/.local/bin/mandate"
  mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications"
  cat > "$HOME/.local/bin/mandate" <<LAUNCH
#!/usr/bin/env bash
cd "$DIR" || exit 1
$NVM_LINE
exec "$START"
LAUNCH
  chmod +x "$HOME/.local/bin/mandate"
  cat > "$HOME/.local/share/applications/mandate.desktop" <<ENTRY
[Desktop Entry]
Type=Application
Name=Mandate
Comment=Grand-strategy sim played by an LLM
Exec=$HOME/.local/bin/mandate
Terminal=true
Categories=Game;
ENTRY
  case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) echo "Add $HOME/.local/bin to your PATH to type 'mandate' in a terminal." ;; esac
fi

# 5. Start -------------------------------------------------------------------
if [ "${MANDATE_NO_START:-}" = "1" ]; then
  say "Installed. Start it any time with the launcher, or: $START"
  exit 0
fi

say "Starting Mandate. Your browser opens on the home page; use the AI engine menu there to install and sign in to Claude or Codex. Press Ctrl+C here to stop the game."
exec "$START"
}

main "$@"
