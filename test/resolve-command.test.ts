import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { installCommand } from "../src/engines.ts";
import { resolveCommand, type ResolveDeps } from "../src/providers/exec.ts";

/** A fake Windows disk: path -> file text. */
function deps(files: Record<string, string>, over: Partial<ResolveDeps> = {}): ResolveDeps {
  return {
    platform: "win32",
    pathVar: "C:\\Eng;C:\\Tools",
    exists: (p) => p in files,
    read: (p) => files[p] ?? null,
    node: "C:\\App\\Mandate.exe",
    ...over,
  };
}

const CODEX_SHIM = `@ECHO off
GOTO start
:start
SET "_prog=node"
endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*
`;

describe("resolveCommand (Windows)", () => {
  it("runs a path to a .js/.mjs script with the Node runtime", () => {
    assert.deepEqual(resolveCommand("C:\\t\\fake.mjs", ["-p"], deps({})), { cmd: "C:\\App\\Mandate.exe", args: ["C:\\t\\fake.mjs", "-p"] });
  });
  it("leaves other platforms alone", () => {
    assert.deepEqual(resolveCommand("claude", ["-p"], deps({}, { platform: "darwin" })), { cmd: "claude", args: ["-p"] });
  });

  it("uses an .exe found on PATH directly", () => {
    const r = resolveCommand("claude", ["-p", "x"], deps({ "C:\\Tools\\claude.exe": "" }));
    assert.deepEqual(r, { cmd: "C:\\Tools\\claude.exe", args: ["-p", "x"] });
  });

  it("prefers the first PATH directory, and .exe over .cmd in the same directory", () => {
    const r = resolveCommand("codex", [], deps({ "C:\\Eng\\codex.cmd": "", "C:\\Eng\\codex.exe": "", "C:\\Tools\\codex.exe": "" }));
    assert.equal(r.cmd, "C:\\Eng\\codex.exe");
  });

  it("never runs a .cmd: it runs the JS entry named in the shim with the app's node", () => {
    const js = "C:\\Eng\\node_modules\\@openai\\codex\\bin\\codex.js";
    const r = resolveCommand("codex", ["exec", "-"], deps({ "C:\\Eng\\codex.cmd": CODEX_SHIM, [js]: "" }));
    assert.deepEqual(r, { cmd: "C:\\App\\Mandate.exe", args: [js, "exec", "-"] });
  });

  it("falls back to the package's package.json bin when the shim cannot be parsed", () => {
    const js = "C:\\Eng\\node_modules\\@anthropic-ai\\claude-code\\cli.js";
    const pkg = JSON.stringify({ bin: { claude: "cli.js" } });
    const r = resolveCommand("claude", ["-p"], deps({
      "C:\\Eng\\claude.cmd": "@echo something unexpected",
      "C:\\Eng\\node_modules\\@anthropic-ai\\claude-code\\package.json": pkg,
      [js]: "",
    }));
    assert.deepEqual(r, { cmd: "C:\\App\\Mandate.exe", args: [js, "-p"] });
  });

  it("runs a native .exe that the package's bin points to without node", () => {
    const exe = "C:\\Eng\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe";
    const pkg = JSON.stringify({ bin: "bin/claude.exe" });
    const r = resolveCommand("claude", ["-p"], deps({
      "C:\\Eng\\claude.cmd": "",
      "C:\\Eng\\node_modules\\@anthropic-ai\\claude-code\\package.json": pkg,
      [exe]: "",
    }));
    assert.deepEqual(r, { cmd: exe, args: ["-p"] });
  });

  it("returns the bare command when nothing is found (spawn reports ENOENT)", () => {
    assert.deepEqual(resolveCommand("claude", ["-p"], deps({})), { cmd: "claude", args: ["-p"] });
  });

  it("handles an absolute path given without extension", () => {
    const r = resolveCommand("C:\\Tools\\claude", [], deps({ "C:\\Tools\\claude.exe": "" }));
    assert.equal(r.cmd, "C:\\Tools\\claude.exe");
  });

  it("throws when a JS entry point needs node and none is configured", () => {
    const js = "C:\\Eng\\node_modules\\@openai\\codex\\bin\\codex.js";
    assert.throws(() => resolveCommand("codex", [], deps({ "C:\\Eng\\codex.cmd": CODEX_SHIM, [js]: "" }, { node: undefined })), /no Node runtime/);
  });
});

describe("installCommand", () => {
  it("is plain npm outside the desktop app", () => {
    assert.deepEqual(installCommand("@openai/codex", {}), { cmd: "npm", args: ["install", "-g", "@openai/codex"] });
  });
  it("runs the bundled npm with the app's node into the engines folder inside the app", () => {
    const env = { MANDATE_NPM_CLI: "/app/npm-cli.js", MANDATE_NODE: "/app/Mandate", MANDATE_ENGINES_DIR: "/data/engines" };
    assert.deepEqual(installCommand("@openai/codex", env), { cmd: "/app/Mandate", args: ["/app/npm-cli.js", "install", "-g", "--prefix", "/data/engines", "@openai/codex"] });
  });
});
