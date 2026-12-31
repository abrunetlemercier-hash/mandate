import { spawn } from "node:child_process";
import { z } from "zod";
import { llmCwd, resolveForSpawn, runCli } from "./providers/exec.ts";
import type { LLMProvider } from "./providers/types.ts";
import type { Settings } from "./schema.ts";

export type EngineId = "claude" | "codex";

export interface EngineInfo {
  id: EngineId;
  label: string;
  installed: boolean;
  version: string | null;
  /** null when not installed, or when the status call failed or timed out. */
  signedIn: boolean | null;
  job: EngineJob | null;
}

export type JobPhase = "installing" | "signing-in" | "done" | "failed";
export interface EngineJob {
  phase: JobPhase;
  message: string;
  loginUrl: string | null;
  /** The login asked for a pasted code and we can write to its stdin. */
  awaitingCode: boolean;
  log: string[];
}

/** Everything the installer may run. Fixed here; nothing from a request ever reaches a command line. */
const SPECS: Record<EngineId, { pkg: string; login: string[]; status: string[] }> = {
  claude: { pkg: "@anthropic-ai/claude-code", login: ["auth", "login", "--claudeai"], status: ["auth", "status", "--json"] },
  codex: { pkg: "@openai/codex", login: ["login"], status: ["login", "status"] },
};

export const ENGINES: { id: EngineId; label: string; bin: () => string }[] = [
  { id: "claude", label: "Claude (Claude Pro/Max subscription)", bin: () => process.env.CLAUDE_BIN || "claude" },
  { id: "codex", label: "ChatGPT (Codex CLI, ChatGPT Plus/Pro subscription)", bin: () => process.env.CODEX_BIN || "codex" },
];

export const CACHE_MS = 30_000;
const PROBE_TIMEOUT_MS = 5_000;
const TEST_TIMEOUT_MS = 60_000;

/** Runs `<bin> --version`; resolves the raw output, or null when the binary is missing or fails. No shell. */
export type Probe = (bin: string) => Promise<string | null>;

export const defaultProbe: Probe = async (bin) => {
  try {
    const r = await runCli(bin, ["--version"], "", PROBE_TIMEOUT_MS);
    return r.code === 0 ? r.stdout.trim() || r.stderr.trim() || "" : null;
  } catch {
    return null;
  }
};

function versionOf(raw: string): string | null {
  return /\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?/.exec(raw)?.[0] ?? null;
}

/** Runs the engine's sign-in status command. true/false when it answered, null when it could not run or timed out. */
export type StatusProbe = (engine: EngineId, bin: string) => Promise<boolean | null>;

export const defaultStatusProbe: StatusProbe = async (engine, bin) => {
  try {
    const r = await runCli(bin, SPECS[engine].status, "", PROBE_TIMEOUT_MS);
    if (engine === "codex") return r.code === 0 && /Logged in/i.test(r.stdout + r.stderr);
    const j = JSON.parse(r.stdout) as { loggedIn?: unknown };
    return typeof j.loggedIn === "boolean" ? j.loggedIn : null;
  } catch {
    return null;
  }
};

export function makeEngineDetector(probe: Probe = defaultProbe, now: () => number = Date.now, statusProbe: StatusProbe = defaultStatusProbe) {
  let cache: { at: number; value: EngineInfo[] } | null = null;
  return async function detect(fresh = false): Promise<EngineInfo[]> {
    if (!fresh && cache && now() - cache.at < CACHE_MS) return cache.value;
    const value = await Promise.all(
      ENGINES.map(async (e): Promise<EngineInfo> => {
        const raw = await probe(e.bin());
        const signedIn = raw === null ? null : await statusProbe(e.id, e.bin());
        return { id: e.id, label: e.label, installed: raw !== null, version: raw === null ? null : versionOf(raw), signedIn, job: null };
      }),
    );
    cache = { at: now(), value };
    return value;
  };
}

export function hintFor(engine: EngineId, message: string): string {
  const login = engine === "claude" ? "run `claude` once in a terminal, log in, then type /exit" : "run `codex login` in a terminal";
  if (/ENOENT|could not run|not found|command not found/i.test(message)) {
    return `${engine === "claude" ? "Claude" : "Codex"} is not installed (or not on your PATH). Follow the setup guide, then try again.`;
  }
  if (/log ?in|logged|sign ?in|auth|credential|unauthori[sz]ed|401|api key/i.test(message)) {
    return `Not signed in: ${login}.`;
  }
  if (/timed out/i.test(message)) return "The engine did not answer in time (timed out). Check your connection and plan limits, then try again.";
  return `The engine failed: ${message.slice(0, 200)}`;
}

const PingSchema = z.object({ ok: z.boolean() }).strict();

/** One tiny real call through the existing provider (fast model). Never throws. */
export async function testEngine(
  engine: EngineId,
  providerFor: (s: Settings) => LLMProvider,
): Promise<{ ok: true; secs: number } | { ok: false; error: string }> {
  const t0 = Date.now();
  try {
    const provider = providerFor({ engine, claudeModel: "haiku", codexModel: "" });
    await provider.generate({
      system: "You are a connectivity check. Reply with the JSON object requested.",
      prompt: 'Return {"ok": true}.',
      schema: PingSchema,
      schemaName: "ping",
      timeoutMs: TEST_TIMEOUT_MS,
    });
    return { ok: true, secs: Math.round((Date.now() - t0) / 100) / 10 };
  } catch (e) {
    return { ok: false, error: hintFor(engine, e instanceof Error ? e.message : String(e)) };
  }
}

// ---------- one-click install and sign-in ----------

export interface SpawnOpts {
  timeoutMs: number;
  /** Keep stdin open as a pipe (for `write`) instead of ignoring it. */
  stdin?: boolean;
  onData: (text: string) => void;
}
export interface Spawned {
  exit: Promise<{ code: number | null; error?: string }>;
  kill: () => void;
  /** Present only when spawned with `stdin: true`. */
  write?: (text: string) => void;
}
/** Starts a process (no shell, stdin ignored). Injected in tests so npm and the real CLIs never run. */
export type Spawner = (cmd: string, args: string[], opts: SpawnOpts) => Spawned;

/**
 * The install command. Inside the desktop app (MANDATE_NPM_CLI set) it runs the bundled npm with the app's
 * own Node into the app's engines folder, so no system Node or npm is needed. Otherwise: plain `npm`.
 */
export function installCommand(pkg: string, env: NodeJS.ProcessEnv = process.env): { cmd: string; args: string[] } {
  const cli = env.MANDATE_NPM_CLI;
  if (!cli) return { cmd: "npm", args: ["install", "-g", pkg] };
  const prefix = env.MANDATE_ENGINES_DIR ? ["--prefix", env.MANDATE_ENGINES_DIR] : [];
  return { cmd: env.MANDATE_NODE || process.execPath, args: [cli, "install", "-g", ...prefix, pkg] };
}

export const defaultSpawner: Spawner = (cmd0, args0, opts) => {
  let settle: (r: { code: number | null; error?: string }) => void = () => {};
  const exit = new Promise<{ code: number | null; error?: string }>((r) => (settle = r));
  let target: { cmd: string; args: string[] };
  try {
    target = resolveForSpawn(cmd0, args0);
  } catch (e) {
    settle({ code: null, error: e instanceof Error ? e.message : String(e) });
    return { exit, kill: () => {} };
  }
  const child = spawn(target.cmd, target.args, { cwd: llmCwd(), stdio: [opts.stdin ? "pipe" : "ignore", "pipe", "pipe"], env: process.env });
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
    settle({ code: null, error: `timed out after ${Math.round(opts.timeoutMs / 60_000)} min` });
  }, opts.timeoutMs);
  child.stdout!.on("data", (d) => opts.onData(String(d)));
  child.stderr!.on("data", (d) => opts.onData(String(d)));
  child.on("error", (e) => { clearTimeout(timer); settle({ code: null, error: e.message }); });
  child.on("close", (code) => { clearTimeout(timer); settle({ code }); });
  child.stdin?.on("error", () => {});
  return { exit, kill: () => { clearTimeout(timer); child.kill("SIGKILL"); }, write: child.stdin ? (t) => { child.stdin!.write(t); } : undefined };
};

const INSTALL_TIMEOUT_MS = 5 * 60_000;
const LOGIN_TIMEOUT_MS = 10 * 60_000;
const LOG_LINES = 20;
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

export class JobConflictError extends Error {}
export class NoSignInError extends Error {}

/** A pasted login code: one line, no control characters. */
export const LoginCodeSchema = z.string().trim().min(1).max(512).regex(/^[^\u0000-\u001f\u007f]+$/, "code must be a single line");

export function makeInstaller(spawner: Spawner, detect: (fresh?: boolean) => Promise<EngineInfo[]>) {
  const jobs = new Map<EngineId, EngineJob>();
  const live = new Set<Spawned>();
  const logins = new Map<EngineId, Spawned>();

  async function run(engine: EngineId, job: EngineJob) {
    const spec = SPECS[engine];
    const bin = ENGINES.find((e) => e.id === engine)!.bin();
    const name = engine === "claude" ? "Claude" : "Codex";
    let urlBuf = "";
    const push = (text: string, scanUrl: boolean) => {
      const clean = text.replace(ANSI, "").replace(/\r/g, "\n");
      for (const line of clean.split("\n")) if (line.trim()) job.log.push(line.trimEnd().slice(0, 300));
      if (job.log.length > LOG_LINES) job.log.splice(0, job.log.length - LOG_LINES);
      if (scanUrl && engine === "claude" && /paste.*code/i.test(job.log.join("\n") + "\n" + clean)) job.awaitingCode = true;
      if (scanUrl && !job.loginUrl) {
        urlBuf = (urlBuf + clean).slice(-4000);
        const m = /https:\/\/[^\s"'<>]+/.exec(urlBuf);
        if (m) job.loginUrl = m[0];
      }
    };
    const fail = (message: string) => { job.phase = "failed"; job.message = message; job.awaitingCode = false; };
    const exec = (cmd: string, args: string[], timeoutMs: number, scanUrl: boolean) => {
      const stdin = scanUrl && engine === "claude";
      const p = spawner(cmd, args, { timeoutMs, stdin, onData: (t) => push(t, scanUrl) });
      live.add(p);
      if (scanUrl) logins.set(engine, p);
      return p.exit.finally(() => { live.delete(p); if (logins.get(engine) === p) logins.delete(engine); });
    };
    try {
      let info = (await detect(true)).find((e) => e.id === engine)!;
      if (!info.installed) {
        job.phase = "installing";
        job.message = `Installing ${name} with npm (this can take a minute)…`;
        const ic = installCommand(spec.pkg);
        const r = await exec(ic.cmd, ic.args, INSTALL_TIMEOUT_MS, false);
        if (r.error && /ENOENT/.test(r.error)) return fail("npm was not found. Install Node from https://nodejs.org, then try again, or use the manual steps.");
        if (r.error) return fail(`The install failed: ${r.error}.`);
        if (r.code !== 0) {
          const out = job.log.join("\n");
          return fail(/EACCES|EPERM|permission denied/i.test(out)
            ? "Your system blocks global npm installs. Run the command in a terminal with sudo, or install Node with Homebrew/nvm."
            : "The install failed. See the output below, or use the manual steps.");
        }
        info = (await detect(true)).find((e) => e.id === engine)!;
        if (!info.installed) return fail(`${name} was installed but is not on your PATH. Open a new terminal or use the manual steps.`);
      }
      if (info.signedIn !== true) {
        job.phase = "signing-in";
        job.message = "Finish signing in in your browser. A window should open.";
        const r = await exec(bin, spec.login, LOGIN_TIMEOUT_MS, true);
        if (r.error) return fail(`Sign-in did not finish: ${r.error}.`);
        info = (await detect(true)).find((e) => e.id === engine)!;
        if (r.code !== 0 || info.signedIn === false) return fail("Sign-in did not finish. Click Sign in to try again, or use the manual steps.");
      }
      job.phase = "done";
      job.message = `${name} is ready.`;
      job.loginUrl = null;
      job.awaitingCode = false;
    } catch (e) {
      fail(`Unexpected error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return {
    start(engine: EngineId): void {
      const cur = jobs.get(engine);
      if (cur && (cur.phase === "installing" || cur.phase === "signing-in")) throw new JobConflictError(`${engine} is already being set up`);
      const job: EngineJob = { phase: "installing", message: "Checking…", loginUrl: null, awaitingCode: false, log: [] };
      jobs.set(engine, job);
      void run(engine, job);
    },
    sendCode(engine: EngineId, code: string): void {
      const p = logins.get(engine);
      if (jobs.get(engine)?.phase !== "signing-in" || !p?.write) throw new NoSignInError(`${engine} is not waiting for a sign-in code`);
      p.write(code + "\n");
    },
    job(engine: EngineId): EngineJob | null {
      const j = jobs.get(engine);
      return j ? { ...j, log: [...j.log] } : null;
    },
    killAll(): void {
      for (const p of live) p.kill();
      live.clear();
    },
  };
}
