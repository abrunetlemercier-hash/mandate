import type { z } from "zod";

export class LLMError extends Error {
  raw: string;
  constructor(message: string, raw = "") {
    super(message);
    this.name = "LLMError";
    this.raw = raw.slice(0, 500);
  }
}

export interface GenerateRequest<T> {
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  schemaName: string;
  timeoutMs?: number;
}

export interface LLMProvider {
  name: string;
  generate<T>(req: GenerateRequest<T>): Promise<T>;
}
