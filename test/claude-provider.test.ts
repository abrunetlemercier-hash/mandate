import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { z } from "zod";
import { ClaudeCliProvider } from "../src/providers/claude.ts";
import { LLMError } from "../src/providers/types.ts";

const Schema = z.object({ a: z.string(), n: z.number() }).strict();
const dir = mkdtempSync(join(tmpdir(), "mandate-fakeclaude-"));

/** A fake `claude` binary: answers each call with the next scripted `result` and logs args + stdin. */
function fakeClaude(results: string[]) {
  const log = join(dir, `log-${Math.random().toString(36).slice(2)}.jsonl`);
  const script = join(dir, `claude-${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(script, `#!/usr/bin/env node
import { appendFileSync, readFileSync, existsSync, writeFileSync } from "node:fs";
const results = ${JSON.stringify(results)};
const log = ${JSON.stringify(log)};
let stdin = ""; process.stdin.on("data", (d) => (stdin += d));
process.stdin.on("end", () => {
  const n = existsSync(log) ? readFileSync(log, "utf8").split("\\n").filter(Boolean).length : 0;
  appendFileSync(log, JSON.stringify({ args: process.argv.slice(2), stdin }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: results[Math.min(n, results.length - 1)] }));
});
`);
  chmodSync(script, 0o755);
  const calls = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { args: string[]; stdin: string });
  return { bin: script, calls };
}

const saved = process.env.CLAUDE_BIN;
afterEach(() => {
  if (saved === undefined) delete process.env.CLAUDE_BIN;
  else process.env.CLAUDE_BIN = saved;
});
const req = { system: "SYS", prompt: "PROMPT", schema: Schema, schemaName: "Thing" };

describe("ClaudeCliProvider without --json-schema (spec 004 change 1)", () => {
  it("puts the schema in the system prompt, passes no --json-schema, and extracts fenced / prose-wrapped JSON", async () => {
    const f = fakeClaude(['Here you go:\n```json\n{"a":"x","n":2}\n```\nDone.']);
    process.env.CLAUDE_BIN = f.bin;
    const out = await new ClaudeCliProvider("sonnet").generate(req);
    assert.deepEqual(out, { a: "x", n: 2 });
    const [c] = f.calls();
    assert.ok(!c!.args.includes("--json-schema"));
    const sys = c!.args[c!.args.indexOf("--system-prompt") + 1]!;
    assert.ok(sys.startsWith("SYS") && sys.includes('"additionalProperties":false') && sys.includes('"required"'));
    assert.equal(c!.stdin, "PROMPT");
  });

  it("retries ONCE with the validation errors, then returns the corrected answer", async () => {
    const f = fakeClaude(['{"a":"x","n":"two"}', '{"a":"x","n":2}']);
    process.env.CLAUDE_BIN = f.bin;
    const out = await new ClaudeCliProvider().generate(req);
    assert.deepEqual(out, { a: "x", n: 2 });
    const calls = f.calls();
    assert.equal(calls.length, 2);
    assert.ok(calls[1]!.stdin.startsWith("PROMPT"));
    assert.ok(calls[1]!.stdin.includes("n:") && calls[1]!.stdin.includes("rejected"), "retry prompt carries the validation errors");
  });

  it("an unparseable first answer is also retried once", async () => {
    const f = fakeClaude(["I cannot do that", '{"a":"ok","n":1}']);
    process.env.CLAUDE_BIN = f.bin;
    assert.deepEqual(await new ClaudeCliProvider().generate(req), { a: "ok", n: 1 });
    assert.equal(f.calls().length, 2);
  });

  it("a second failure throws LLMError after exactly two calls", async () => {
    const f = fakeClaude(['{"a":1}', "still not json"]);
    process.env.CLAUDE_BIN = f.bin;
    await assert.rejects(() => new ClaudeCliProvider().generate(req), (e: unknown) => e instanceof LLMError && /after one retry/.test(e.message));
    assert.equal(f.calls().length, 2);
  });
});

describe("ClaudeCliProvider inside the desktop app (MANDATE_APP)", () => {
  it("passes the system prompt through a file, not the command line, and removes the file", async () => {
    const f = fakeClaude(['{"a":"x","n":2}']);
    process.env.CLAUDE_BIN = f.bin;
    process.env.MANDATE_APP = "1";
    try {
      await new ClaudeCliProvider("sonnet").generate(req);
    } finally {
      delete process.env.MANDATE_APP;
    }
    const [c] = f.calls();
    assert.ok(!c!.args.includes("--system-prompt"));
    const file = c!.args[c!.args.indexOf("--system-prompt-file") + 1]!;
    assert.ok(file.endsWith("system.txt"));
    assert.ok(!existsSync(file));
  });
});
