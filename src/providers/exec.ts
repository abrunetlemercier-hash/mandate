import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { LLMError } from "./types.ts";

export const DEFAULT_TIMEOUT_MS = 180_000;

/** Empty working directory for the CLIs so they never see (or edit) the project. */
export function llmCwd(): string {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const dir = join(process.env.MANDATE_DATA_DIR ? resolve(process.env.MANDATE_DATA_DIR) : join(root, "data"), "llm-cwd");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** What the Windows resolver needs from the outside world; faked in tests. */
export interface ResolveDeps {
  platform: string;
  /** The PATH value (`;`-separated on Windows). */
  pathVar: string;
  exists: (path: string) => boolean;
  /** File text, or null when unreadable. */
  read: (path: string) => string | null;
  /** The Node-compatible runtime for JS entry points (the app's MANDATE_NODE). */
  node: string | undefined;
}

/** Package that provides each engine command, for the case where the `.cmd` shim cannot be parsed. */
const PACKAGE_OF: Record<string, string> = { claude: "@anthropic-ai/claude-code", codex: "@openai/codex" };

/**
 * Windows only: a bare command is never handed to a shell (arguments include a long system prompt, and
 * `.cmd` files need cmd.exe). Resolve it to an `.exe` on PATH, or to the JS entry point behind an npm
 * `.cmd` shim, run with `deps.node`. Other platforms: unchanged. Pure; throws only when a JS entry point
 * is found and there is no node to run it.
 */
export function resolveCommand(bin: string, args: string[], deps: ResolveDeps): { cmd: string; args: string[] } {
  if (deps.platform !== "win32") return { cmd: bin, args };
  const p = win32;
  if (/\.[cm]?js$/i.test(bin)) {
    if (!deps.node) throw new Error(`${bin} is a Node script and no Node runtime is configured`);
    return { cmd: deps.node, args: [bin, ...args] };
  }
  const hasExt = /\.(exe|com|cmd|bat)$/i.test(bin);
  const dirs = /[\\/:]/.test(bin) ? [""] : deps.pathVar.split(";").map((d) => d.trim().replace(/^"|"$/g, "")).filter(Boolean);
  const names = hasExt ? [bin] : [`${bin}.exe`, `${bin}.cmd`];
  let found: string | null = null;
  outer: for (const d of dirs) for (const n of names) {
    const f = d ? p.join(d, n) : n;
    if (deps.exists(f)) { found = f; break outer; }
  }
  if (!found) return { cmd: bin, args };
  if (/\.(exe|com)$/i.test(found)) return { cmd: found, args };
  const entry = entryOfShim(found, p.basename(bin).replace(/\.(exe|com|cmd|bat)$/i, ""), deps);
  if (!entry) return { cmd: found, args }; // unknown shim: let spawn fail visibly rather than guess
  if (/\.exe$/i.test(entry)) return { cmd: entry, args };
  if (!deps.node) throw new Error(`${bin} is a Node script and no Node runtime is configured`);
  return { cmd: deps.node, args: [entry, ...args] };
}

/** The JS/exe file an npm `.cmd` shim launches: parsed from the shim, else from the package's `bin`. */
function entryOfShim(cmdFile: string, name: string, deps: ResolveDeps): string | null {
  const p = win32;
  const dir = p.dirname(cmdFile);
  const text = deps.read(cmdFile);
  const m = text && /"%~?dp0%?\\([^"]+\.(?:[cm]?js|exe))"/i.exec(text);
  if (m?.[1]) {
    const f = p.join(dir, m[1]);
    if (deps.exists(f)) return f;
  }
  const pkg = PACKAGE_OF[name];
  if (!pkg) return null;
  const pkgDir = p.join(dir, "node_modules", ...pkg.split("/"));
  const raw = deps.read(p.join(pkgDir, "package.json"));
  if (!raw) return null;
  try {
    const bin = (JSON.parse(raw) as { bin?: string | Record<string, string> }).bin;
    const rel = typeof bin === "string" ? bin : bin?.[name];
    const f = rel ? p.join(pkgDir, rel) : null;
    return f && deps.exists(f) ? f : null;
  } catch {
    return null;
  }
}

function realDeps(): ResolveDeps {
  return {
    platform: process.platform,
    pathVar: process.env.PATH ?? process.env.Path ?? "",
    exists: (f) => existsSync(f),
    read: (f) => { try { return readFileSync(f, "utf8"); } catch { return null; } },
    node: process.env.MANDATE_NODE || process.execPath,
  };
}

/** `resolveCommand` against the real filesystem and environment. */
export function resolveForSpawn(bin: string, args: string[]): { cmd: string; args: string[] } {
  return resolveCommand(bin, args, realDeps());
}

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

/** spawn with an args array (no shell), prompt on stdin, kill on timeout. */
export function runCli(bin: string, args: string[], stdin: string, timeoutMs: number): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    let target: { cmd: string; args: string[] };
    try {
      target = resolveForSpawn(bin, args);
    } catch (e) {
      reject(new LLMError(`could not run ${bin}: ${e instanceof Error ? e.message : String(e)}`));
      return;
    }
    const child = spawn(target.cmd, target.args, { cwd: llmCwd(), stdio: ["pipe", "pipe", "pipe"], env: process.env });
    let stdout = "";
    let stderr = "";
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      child.kill("SIGKILL");
      reject(new LLMError(`${bin} timed out after ${Math.round(timeoutMs / 1000)}s`, stdout || stderr));
    }, timeoutMs);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new LLMError(`could not run ${bin}: ${e.message}`));
    });
    child.on("close", (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolvePromise({ stdout, stderr, code });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
  });
}

/** Extract a JSON object from text that may be wrapped in a markdown fence or prose. */
export function parseJsonLoose(text: string): unknown {
  const t = text.trim();
  try {
    return JSON.parse(t);
  } catch {
    const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(t);
    if (fence?.[1]) return JSON.parse(fence[1]);
    const a = t.indexOf("{");
    const b = t.lastIndexOf("}");
    if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
    throw new Error("no JSON found");
  }
}
