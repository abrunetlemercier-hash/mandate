import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toStrictJsonSchema } from "../schema.ts";
import { summarize } from "./claude.ts";
import { DEFAULT_TIMEOUT_MS, parseJsonLoose, runCli } from "./exec.ts";
import { LLMError, type GenerateRequest, type LLMProvider } from "./types.ts";

export class CodexCliProvider implements LLMProvider {
  name = "codex";
  constructor(private model: string = "") {}

  async generate<T>(req: GenerateRequest<T>): Promise<T> {
    const bin = process.env.CODEX_BIN || "codex";
    const dir = await mkdtemp(join(tmpdir(), "mandate-codex-"));
    try {
      const schemaFile = join(dir, "schema.json");
      const outFile = join(dir, "out.txt");
      await writeFile(schemaFile, JSON.stringify(toStrictJsonSchema(req.schema)));
      const args = ["exec", "--skip-git-repo-check", "--ephemeral", "-s", "read-only", "--output-schema", schemaFile, "-o", outFile];
      if (this.model) args.push("-m", this.model);
      args.push("-");
      const stdin = `# Instructions\n\n${req.system}\n\n# Task\n\n${req.prompt}\n`;
      const { stdout, stderr, code } = await runCli(bin, args, stdin, req.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      let text: string;
      try {
        text = await readFile(outFile, "utf8");
      } catch {
        throw new LLMError(`codex exited ${code} without writing output`, stderr || stdout);
      }
      let payload: unknown;
      try {
        payload = parseJsonLoose(text);
      } catch {
        throw new LLMError("codex returned output that is not JSON", text);
      }
      const parsed = req.schema.safeParse(payload);
      if (!parsed.success) {
        throw new LLMError(`${req.schemaName} failed validation: ${summarize(parsed.error.issues)}`, text);
      }
      return parsed.data;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
