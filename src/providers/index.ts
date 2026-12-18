import type { Settings } from "../schema.ts";
import { ClaudeCliProvider } from "./claude.ts";
import { CodexCliProvider } from "./codex.ts";
import type { LLMProvider } from "./types.ts";

export function makeProvider(s: Settings): LLMProvider {
  return s.engine === "codex" ? new CodexCliProvider(s.codexModel) : new ClaudeCliProvider(s.claudeModel);
}

export type { LLMProvider } from "./types.ts";
export { LLMError } from "./types.ts";
