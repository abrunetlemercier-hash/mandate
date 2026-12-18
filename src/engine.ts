import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applyAdvisor, applyChat, applyTurnResult, buildWorld } from "./apply.ts";
import { advisorPrompt, chatPrompt, genesisPrompt, systemPrompt, turnPrompt } from "./prompts.ts";
import type { LLMProvider } from "./providers/types.ts";
import {
  AdvisorReplySchema,
  ChatReplySchema,
  GenesisSchema,
  ScenarioSchema,
  TurnResultSchema,
  type Difficulty,
  type Scenario,
  type WorldState,
} from "./schema.ts";

export const DEFAULT_SCENARIO = "nation-today";
const GENESIS_TIMEOUT_MS = 240_000;

export class GameError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "GameError";
  }
}

export async function loadScenario(id: string = DEFAULT_SCENARIO): Promise<Scenario> {
  if (!/^[a-z0-9-]+$/.test(id)) throw new GameError(`bad scenario id: ${id}`);
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "scenarios");
  return ScenarioSchema.parse(JSON.parse(await readFile(join(root, `${id}.json`), "utf8")));
}

export async function newGame(
  provider: LLMProvider,
  sc: Scenario,
  input: { country: string; difficulty: Difficulty },
  now: Date = new Date(),
): Promise<WorldState> {
  const country = input.country.trim();
  const iso = now.toISOString();
  const g = await provider.generate({
    system: systemPrompt(sc),
    prompt: genesisPrompt(sc, country, input.difficulty, iso),
    schema: GenesisSchema,
    schemaName: "Genesis",
    timeoutMs: GENESIS_TIMEOUT_MS,
  });
  return buildWorld(g, {
    id: randomUUID(),
    scenarioId: sc.id,
    country,
    difficulty: input.difficulty,
    date: iso.slice(0, 7),
    now: iso,
  });
}

/** Returns a NEW state; the input is untouched, so a failed call leaves the caller's save as it was. */
export async function playTurn(provider: LLMProvider, sc: Scenario, state: WorldState, orders: string): Promise<WorldState> {
  if (state.gameOver.over) throw new GameError("this game is over", 409);
  const result = await provider.generate({
    system: systemPrompt(sc),
    prompt: turnPrompt(sc, state, orders),
    schema: TurnResultSchema,
    schemaName: "TurnResult",
  });
  const next = applyTurnResult(state, result);
  if (orders.trim()) next.log.push({ turn: next.turn, date: next.date, kind: "system", title: "Your orders", text: orders.trim() });
  return next;
}

export async function sendMessage(
  provider: LLMProvider,
  sc: Scenario,
  state: WorldState,
  characterId: string,
  text: string,
): Promise<WorldState> {
  const who = state.cast.find((c) => c.id === characterId);
  if (!who) throw new GameError(`unknown character: ${characterId}`, 404);
  const reply = await provider.generate({
    system: systemPrompt(sc),
    prompt: chatPrompt(sc, state, who, state.chats[characterId] ?? [], text),
    schema: ChatReplySchema,
    schemaName: "ChatReply",
    timeoutMs: 120_000,
  });
  return applyChat(state, characterId, text.trim(), reply);
}

/** Frank briefing from the player's adviser. No turn passes; returns a NEW state with the answer appended. */
export async function askAdvisor(provider: LLMProvider, sc: Scenario, state: WorldState, question: string): Promise<WorldState> {
  const q = question.trim();
  if (!q) throw new GameError("empty question");
  const reply = await provider.generate({
    system: systemPrompt(sc),
    prompt: advisorPrompt(sc, state, q),
    schema: AdvisorReplySchema,
    schemaName: "AdvisorReply",
    timeoutMs: 120_000,
  });
  return applyAdvisor(state, q, reply);
}
