import { z } from "zod";
import { runCli } from "./providers/exec.ts";
import type { LLMProvider } from "./providers/types.ts";
import type { Settings } from "./schema.ts";

export type EngineId = "claude" | "codex";

export interface EngineInfo {
  id: EngineId;
  label: string;
  installed: boolean;
  version: string | null;
}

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

export function makeEngineDetector(probe: Probe = defaultProbe, now: () => number = Date.now) {
  let cache: { at: number; value: EngineInfo[] } | null = null;
  return async function detect(fresh = false): Promise<EngineInfo[]> {
    if (!fresh && cache && now() - cache.at < CACHE_MS) return cache.value;
    const value = await Promise.all(
      ENGINES.map(async (e): Promise<EngineInfo> => {
        const raw = await probe(e.bin());
        return { id: e.id, label: e.label, installed: raw !== null, version: raw === null ? null : versionOf(raw) };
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
