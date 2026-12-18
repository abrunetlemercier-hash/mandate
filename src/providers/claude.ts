import { toStrictJsonSchema } from "../schema.ts";
import { DEFAULT_TIMEOUT_MS, parseJsonLoose, runCli } from "./exec.ts";
import { LLMError, type GenerateRequest, type LLMProvider } from "./types.ts";

export class ClaudeCliProvider implements LLMProvider {
  name = "claude";
  constructor(private model: string = "sonnet") {}

  async generate<T>(req: GenerateRequest<T>): Promise<T> {
    const bin = process.env.CLAUDE_BIN || "claude";
    const jsonSchema = JSON.stringify(toStrictJsonSchema(req.schema));
    // No --bare: it skips the keychain and breaks subscription auth.
    const args = [
      "-p",
      "--output-format", "json",
      "--json-schema", jsonSchema,
      "--system-prompt", req.system,
      "--tools", "",
      "--strict-mcp-config",
      "--setting-sources", "",
      "--no-session-persistence",
      "--disable-slash-commands",
      "--model", this.model,
    ];
    const { stdout, stderr, code } = await runCli(bin, args, req.prompt, req.timeoutMs ?? DEFAULT_TIMEOUT_MS);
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
    let payload: unknown = envelope.structured_output;
    if (payload === undefined || payload === null) {
      try {
        payload = parseJsonLoose(String(envelope.result ?? ""));
      } catch {
        throw new LLMError("claude returned no structured output", stdout);
      }
    }
    const parsed = req.schema.safeParse(payload);
    if (!parsed.success) {
      throw new LLMError(`${req.schemaName} failed validation: ${summarize(parsed.error.issues)}`, JSON.stringify(payload));
    }
    return parsed.data;
  }
}

export function summarize(issues: { path: PropertyKey[]; message: string }[]): string {
  return issues
    .slice(0, 3)
    .map((i) => `${i.path.map(String).join(".") || "(root)"}: ${i.message}`)
    .join("; ");
}
