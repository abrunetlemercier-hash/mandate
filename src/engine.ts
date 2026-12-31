import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applyAdvisor, applyChat, applyDiplomacy, applyTurnResult, buildWorld } from "./apply.ts";
import { isIso2, nameByIso } from "./countries.ts";
import { addDays, addYears, isValidDate } from "./dates.ts";
import { advisorPrompt, chatPrompt, diplomacyPrompt, genesisPrompt, systemPrompt, turnPrompt } from "./prompts.ts";
import type { LLMProvider } from "./providers/types.ts";
import {
  AdvisorReplySchema,
  DiplomacyReplySchema,
  ChatReplySchema,
  GenesisSchema,
  ScenarioSchema,
  TurnResultSchema,
  type Difficulty,
  type Scenario,
  type Span,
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
  realData = "",
): Promise<WorldState> {
  const country = input.country.trim();
  const iso = now.toISOString();
  const g = await provider.generate({
    system: systemPrompt(sc, "genesis"),
    prompt: genesisPrompt(sc, country, input.difficulty, iso, realData),
    schema: GenesisSchema,
    schemaName: "Genesis",
    timeoutMs: GENESIS_TIMEOUT_MS,
  });
  return buildWorld(g, {
    id: randomUUID(),
    scenarioId: sc.id,
    country,
    difficulty: input.difficulty,
    date: startDate(g.startDate, iso.slice(0, 10)),
    now: iso,
  });
}

/** The LLM picks the inauguration day of a fresh term: a real date from 120 days ago up to 6 years ahead, else today. */
export function startDate(llm: string, today: string): string {
  return isValidDate(llm) && llm <= addYears(today, 6) && llm >= addDays(today, -120) ? llm : today;
}

/** Returns a NEW state; the input is untouched, so a failed call leaves the caller's save as it was. */
export async function playTurn(
  provider: LLMProvider,
  sc: Scenario,
  state: WorldState,
  orders: string,
  span: Span = "fortnight",
): Promise<WorldState> {
  if (state.gameOver.over) throw new GameError("this game is over", 409);
  const result = await provider.generate({
    system: systemPrompt(sc, "turn"),
    prompt: turnPrompt(sc, state, orders, span),
    schema: TurnResultSchema,
    schemaName: "TurnResult",
  });
  const next = applyTurnResult(state, result, span);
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
    system: systemPrompt(sc, "chat"),
    prompt: chatPrompt(sc, state, who, state.chats[characterId] ?? [], text),
    schema: ChatReplySchema,
    schemaName: "ChatReply",
    timeoutMs: 120_000,
  });
  return applyChat(state, characterId, text.trim(), reply);
}

/**
 * Frank briefing from the player's adviser (mode "question") or a critique of drafted orders (mode "review").
 * No turn passes; returns a NEW state with the answer appended.
 */
export async function askAdvisor(
  provider: LLMProvider,
  sc: Scenario,
  state: WorldState,
  question: string,
  mode: "question" | "review" = "question",
  orders = "",
  conversation = "",
): Promise<WorldState> {
  const q = question.trim();
  const o = orders.trim();
  if (mode === "review" ? !o : !q) throw new GameError(mode === "review" ? "no orders to review" : "empty question");
  const reply = await provider.generate({
    system: systemPrompt(sc, "advisor"),
    prompt: advisorPrompt(sc, state, q, mode, o, conversation),
    schema: AdvisorReplySchema,
    schemaName: "AdvisorReply",
    timeoutMs: 120_000,
  });
  return applyAdvisor(state, mode === "review" ? q || "Review my orders" : q, reply, mode, conversation || undefined);
}

/** A message to a foreign government. Free: no turn passes. Creates the channel's relation when new. */
export async function sendDiplomacy(provider: LLMProvider, sc: Scenario, state: WorldState, iso2: string, text: string): Promise<WorldState> {
  if (!isIso2(iso2)) throw new GameError(`unknown country code: ${iso2}`, 404);
  if (iso2 === state.countryIso2) throw new GameError("that is your own country");
  const t = text.trim();
  if (!t) throw new GameError("empty message");
  const name = nameByIso(iso2);
  const existing = state.relations.find((r) => r.iso2 === iso2);
  const rel = existing ?? { country: name, iso2, score: 0, status: "neutral" as const, office: `Government of ${name}`, notes: [] };
  const reply = await provider.generate({
    system: systemPrompt(sc, "diplomacy"),
    prompt: diplomacyPrompt(sc, state, rel, state.chats[`dip:${iso2}`] ?? [], t),
    schema: DiplomacyReplySchema,
    schemaName: "DiplomacyReply",
    timeoutMs: 120_000,
  });
  return applyDiplomacy(state, iso2, t, reply);
}
