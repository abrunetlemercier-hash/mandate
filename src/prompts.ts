import type { Character, ChatMessage, Difficulty, Scenario, WorldState } from "./schema.ts";
import { advanceDate, monthLabel } from "./apply.ts";

const TURN_MEMORY_NOTES = 5;
const RECENT_TURNS = 3;
const RECENT_TURN_CHARS = 1400;
const RECENT_RESOLVED_THREADS = 3;
const CHAT_LINES = 10;
const ADVISOR_HISTORY = 5;
const ADVISOR_ANSWER_CHARS = 1500;

/** Constant per scenario, so the CLIs can cache it. Nothing state-dependent goes in here. */
export function systemPrompt(sc: Scenario): string {
  return [
    "You are the game master of Mandate, a realistic present-day grand-strategy simulation. The human player leads a real nation; you play the whole rest of the world: the state, the economy, the rivals, the foreign powers, the press, the weather and every character the player deals with.",
    "",
    "You answer ONLY with a single JSON object matching the schema you are given: no prose outside it, no code fences, no commentary. All text values are plain strings (markdown allowed only inside narrative fields). Write in English.",
    "",
    "STATS (all 0..100 except treasury): approval = public and party support for the player; stability = order, institutional cohesion, absence of crisis; economy = growth, jobs, living standards, investor confidence; security = defence readiness, internal safety, intelligence grip; diplomacy = standing and room for manoeuvre abroad; treasury = net fiscal headroom in billions of the country's headline currency (negative = deficit pressure, may be any number). Region control: government, contested, rebel, foreign. Faction stance: loyal, neutral, opposed, hostile. Relation status: ally, friendly, neutral, tense, hostile, war.",
    "",
    "IDS RULE: whenever you refer to a region, faction, character or thread that already exists, use its id EXACTLY as given in the state. Never invent an id for an existing entity. Foreign relations are keyed by the exact country name given in the state.",
    "",
    sc.brief,
  ].join("\n");
}

function trimCharacter(c: Character, notes: number): Character {
  return { ...c, memory: c.memory.slice(-notes) };
}

/** State view sent to the LLM each turn: bounded regardless of game length. No log, no chats. */
export function compactState(state: WorldState) {
  const open = state.threads.filter((t) => t.status === "open");
  const resolved = state.threads.filter((t) => t.status === "resolved").slice(-RECENT_RESOLVED_THREADS);
  return {
    country: state.country,
    playerTitle: state.playerTitle,
    difficulty: state.difficulty,
    turn: state.turn,
    date: state.date,
    stats: state.stats,
    regions: state.regions,
    factions: state.factions,
    cast: state.cast.map((c) => trimCharacter(c, TURN_MEMORY_NOTES)),
    relations: state.relations,
    openThreads: open,
    recentlyResolvedThreads: resolved.map((t) => ({ id: t.id, title: t.title, summary: t.summary })),
    chronicle: state.chronicle,
  };
}

export function recentTurns(state: WorldState) {
  return state.log
    .filter((e) => e.kind === "turn")
    .slice(-RECENT_TURNS)
    .map((e) => ({ turn: e.turn, date: e.date, text: e.text.length > RECENT_TURN_CHARS ? e.text.slice(0, RECENT_TURN_CHARS) + "..." : e.text }));
}

export function turnPrompt(sc: Scenario, state: WorldState, orders: string): string {
  const next = advanceDate(state.date);
  return [
    `# Task: resolve one turn (TurnResult)`,
    `The game is at ${monthLabel(state.date)} (turn ${state.turn}). Advance one month: the turn you write covers ${monthLabel(next)} (turn ${state.turn + 1}). Difficulty: ${state.difficulty}.`,
    "",
    `# Current world state (JSON)`,
    JSON.stringify(compactState(state)),
    "",
    `# What happened in the last turns (most recent last)`,
    JSON.stringify(recentTurns(state)),
    "",
    `# The player's orders for this month`,
    orders.trim() ? orders.trim() : "(none: the player gives no orders this month; the government runs on autopilot and events unfold on their own)",
    "",
    `# Guidance`,
    sc.turnGuidance,
    "",
    "Return the TurnResult JSON now.",
  ].join("\n");
}

export function chatPrompt(sc: Scenario, state: WorldState, who: Character, history: ChatMessage[], text: string): string {
  const lines = history.slice(-CHAT_LINES).map((m) => `${m.from === "player" ? state.playerTitle : who.name}: ${m.text}`);
  return [
    `# Task: reply in character (ChatReply)`,
    `Date: ${monthLabel(state.date)} (turn ${state.turn}). The player, ${state.playerTitle}, is talking to you privately. Time does not advance.`,
    "",
    `# You are (JSON)`,
    JSON.stringify(who),
    "",
    `# Where the country stands`,
    state.chronicle,
    `Nation stats: ${JSON.stringify(state.stats)}`,
    "",
    `# Your conversation so far (most recent last)`,
    lines.length ? lines.join("\n") : "(no earlier conversation)",
    "",
    `# The player now says`,
    text.trim(),
    "",
    `# Guidance`,
    sc.chatGuidance,
    "",
    "Return the ChatReply JSON now.",
  ].join("\n");
}

const ADVISOR_ROLE_RE = /chief of staff|cabinet|adviser|advisor/i;

/** The cast member who plays the advisor, or null (the prompt then uses a generic Chief of Staff). */
export function pickAdvisor(state: WorldState): Character | null {
  return state.cast.find((c) => ADVISOR_ROLE_RE.test(c.role)) ?? null;
}

export function advisorPrompt(sc: Scenario, state: WorldState, question: string): string {
  const who = pickAdvisor(state);
  const history = state.advisorLog.slice(-ADVISOR_HISTORY).map((e) => ({
    turn: e.turn,
    question: e.question,
    answer: e.answer.length > ADVISOR_ANSWER_CHARS ? e.answer.slice(0, ADVISOR_ANSWER_CHARS) + "..." : e.answer,
  }));
  return [
    `# Task: brief the player (AdvisorReply)`,
    `Date: ${monthLabel(state.date)} (turn ${state.turn}). The player, ${state.playerTitle}, asks their adviser a question. Time does not advance and nothing in the world changes.`,
    who ? `You are (JSON): ${JSON.stringify(trimCharacter(who, TURN_MEMORY_NOTES))}` : `You are the player's Chief of Staff (no named character: stay unnamed).`,
    "",
    `# Current world state (JSON)`,
    JSON.stringify(compactState(state)),
    "",
    `# Earlier questions to you (most recent last)`,
    history.length ? JSON.stringify(history) : "(none)",
    "",
    `# The player asks`,
    question.trim(),
    "",
    `# Guidance`,
    sc.advisorGuidance,
    "",
    "Return the AdvisorReply JSON now.",
  ].join("\n");
}

export function genesisPrompt(sc: Scenario, country: string, difficulty: Difficulty, todayIso: string): string {
  const start = todayIso.slice(0, 7);
  return [
    `# Task: create the starting world (Genesis)`,
    `Country led by the player: ${country}`,
    `Difficulty: ${difficulty}`,
    `Start date: ${monthLabel(start)} (${start}); use the real situation of the country as of this date.`,
    "",
    `# Guidance`,
    sc.genesisGuidance,
    "",
    "Return the Genesis JSON now.",
  ].join("\n");
}
