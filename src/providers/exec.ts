import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

/** spawn with an args array (no shell), prompt on stdin, kill on timeout. */
export function runCli(bin: string, args: string[], stdin: string, timeoutMs: number): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(bin, args, { cwd: llmCwd(), stdio: ["pipe", "pipe", "pipe"], env: process.env });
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
