import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toStrictJsonSchema } from "../schema.ts";
import { DEFAULT_TIMEOUT_MS, parseJsonLoose, runCli } from "./exec.ts";
import { LLMError, type GenerateRequest, type LLMProvider } from "./types.ts";

/**
 * Why no --json-schema: with it, Claude Code emits the JSON as a StructuredOutput tool call and then
 * writes it a second time as the final text (3 internal turns, output generated twice). We put the
 * schema in the system prompt instead (constant per call type, so it caches), read the JSON from
 * `result`, and validate with zod ourselves. See specs/004-speed-memory.
 */
export function outputInstruction(schemaJson: string): string {
  return [
    "",
    "OUTPUT FORMAT: your whole reply is ONE JSON object, starting with { and ending with }: no code fences, no prose before or after (any answer, advice or narrative text goes INSIDE its string fields). It must validate against this JSON Schema (every property is required; use null where a value is nullable; no extra properties):",
    schemaJson,
  ].join("\n");
}

export class ClaudeCliProvider implements LLMProvider {
  name = "claude";
  constructor(private model: string = "sonnet") {}

  async generate<T>(req: GenerateRequest<T>): Promise<T> {
    const system = req.system + outputInstruction(JSON.stringify(toStrictJsonSchema(req.schema)));
    const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const first = await this.call(system, req.prompt, timeoutMs);
    const attempt = check(req, first);
    if (attempt.ok) return attempt.data;
    // ONE retry: tell the model what was wrong with its own answer.
    const retryPrompt = [
      req.prompt,
      "",
      "# Your previous answer was rejected",
      `Problem: ${attempt.problem}`,
      "Your previous answer (do not repeat the mistake):",
      first.slice(0, 30_000),
      "",
      `Return the complete corrected ${req.schemaName} JSON object now, nothing else.`,
    ].join("\n");
    const second = await this.call(system, retryPrompt, timeoutMs);
    const again = check(req, second);
    if (again.ok) return again.data;
    throw new LLMError(`${req.schemaName} failed after one retry: ${again.problem}`, second);
  }

  /** One CLI call; returns the model's final text. Throws LLMError on CLI-level failure. */
  private async call(system: string, prompt: string, timeoutMs: number): Promise<string> {
    const bin = process.env.CLAUDE_BIN || "claude";
    // No --bare: it skips the keychain and breaks subscription auth.
    // Inside the desktop app the system prompt goes through a file: Windows caps a command line at ~32 KB.
    const viaFile = Boolean(process.env.MANDATE_APP);
    const dir = viaFile ? await mkdtemp(join(tmpdir(), "mandate-claude-")) : null;
    try {
      const promptFile = dir ? join(dir, "system.txt") : null;
      if (promptFile) await writeFile(promptFile, system, "utf8");
      return await this.run(bin, promptFile ? ["--system-prompt-file", promptFile] : ["--system-prompt", system], prompt, timeoutMs);
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  }

  private async run(bin: string, systemArgs: string[], prompt: string, timeoutMs: number): Promise<string> {
    const args = [
      "-p",
      "--output-format", "json",
      ...systemArgs,
      "--tools", "",
      "--strict-mcp-config",
      "--setting-sources", "",
      "--no-session-persistence",
      "--disable-slash-commands",
      "--model", this.model,
    ];
    const { stdout, stderr, code } = await runCli(bin, args, prompt, timeoutMs);
    let envelope: Record<string, unknown>;
    try {
      envelope = JSON.parse(stdout) as Record<string, unknown>;
    } catch {
      throw new LLMError(`claude exited ${code} with unreadable output`, stdout || stderr);
    }
    if (envelope.is_error === true || code !== 0) {
      const msg = typeof envelope.result === "string" ? envelope.result : stderr;
      throw new LLMError(`claude reported an error: ${msg.slice(0, 200)}`, stdout);
    }
    return String(envelope.result ?? "");
  }
}

function check<T>(req: GenerateRequest<T>, text: string): { ok: true; data: T } | { ok: false; problem: string } {
  let payload: unknown;
  try {
    payload = parseJsonLoose(text);
  } catch {
    return { ok: false, problem: "the answer was not a parseable JSON object" };
  }
  const parsed = req.schema.safeParse(payload);
  if (!parsed.success) return { ok: false, problem: summarize(parsed.error.issues, 8) };
  return { ok: true, data: parsed.data };
}

export function summarize(issues: { path: PropertyKey[]; message: string }[], max = 3): string {
  return issues
    .slice(0, max)
    .map((i) => `${i.path.map(String).join(".") || "(root)"}: ${i.message}`)
    .join("; ");
}
