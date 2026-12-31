import { DELTA_LIMIT, turnWindow } from "./apply.ts";
import { loreBlock, splitCharacters, splitFactions, splitRegions, splitRelations } from "./lore.ts";
import { dateLabel, SPAN_LABEL } from "./dates.ts";
import type { Character, ChatMessage, Difficulty, Relation, Scenario, Span, Thread, WorldState } from "./schema.ts";

const TURN_MEMORY_NOTES = 5;
const RECENT_TURNS = 2;
const RECENT_TURN_CHARS = 1200;
const RECENT_RESOLVED_THREADS = 3;
const CHAT_LINES = 10;
const THREAD_UPDATES_SENT = 2;
const THREAD_UPDATE_CHARS = 110;
// SC-5: a world storyline's summary already carries its state; only the player's projects send their last updates
const REQUEST_MESSAGES = 6;
const REQUEST_CHARS = 200;
const ADVISOR_HISTORY = 5;
const CONVERSATION_TURNS = 8;
const CONVERSATION_ANSWER_CHARS = 700;
const ADVISOR_ANSWER_CHARS = 1500;
const NEWS_HEADLINES = 8;
const HEADLINE_CHARS = 160;
const RELATION_NOTES = 3;

export type PromptKind = "turn" | "chat" | "advisor" | "diplomacy" | "genesis";

/**
 * Constant per scenario and call type, so the CLIs can cache it. Nothing state-dependent goes in here.
 * The call type's guidance lives here (not in the user prompt) so it is cached instead of re-sent every call.
 */
export function systemPrompt(sc: Scenario, kind?: PromptKind): string {
  const guidance = kind ? ["", `# Guidance for this task`, sc[`${kind}Guidance` as const]] : [];
  return [
    "You are the game master of Mandate, a realistic present-day grand-strategy simulation. The human player leads a real nation; you play the whole rest of the world: the state, the economy, the rivals, the foreign powers, the press, the weather and every character the player deals with.",
    "",
    "You answer ONLY with a single JSON object matching the schema you are given: no prose outside it, no code fences, no commentary. All text values are plain strings (markdown allowed only inside narrative fields). Write in English.",
    "",
    "STATS (all 0..100 except treasury): approval = public and party support for the player; stability = order, institutional cohesion, absence of crisis; economy = growth, jobs, living standards, investor confidence; security = defence readiness, internal safety, intelligence grip; diplomacy = standing and room for manoeuvre abroad; treasury = net fiscal headroom in billions of the country's headline currency (negative = deficit pressure, may be any number). Region control: government, contested, rebel, foreign. Faction stance: loyal, neutral, opposed, hostile. Relation status: ally, friendly, neutral, tense, hostile, war.",
    "",
    "WORLD AND DATES. Dates are YYYY-MM-DD. Foreign countries are keyed by ISO 3166-1 alpha-2 code (upper case, e.g. DE, FR, US) wherever a field says iso2. Foreign governments speak as an office (e.g. 'Office of the German Chancellor'), never as a named real person.",
    "",
    "IDS RULE: whenever you refer to a region, faction, character or thread that already exists, use its id EXACTLY as given in the state. Never invent an id for an existing entity. Foreign relations are keyed by the exact country name given in the state.",
    "",
    sc.brief,
    ...guidance,
  ].join("\n");
}

function trimRelation(r: Relation): Relation {
  return { ...r, notes: r.notes.slice(-RELATION_NOTES) };
}

function trimCharacter(c: Character, notes: number): Character {
  return { ...c, memory: c.memory.slice(-notes) };
}

/** The text that decides which lore entries and which entities are sent in full: what the player and the last turn talk about. */
export function triggerText(state: WorldState, ...extra: string[]): string {
  const last = state.log.filter((e) => e.kind === "turn").at(-1)?.text ?? "";
  const titles = state.threads.filter((t) => t.status === "open").map((t) => t.title);
  return [...extra, last, ...titles].join("\n");
}

/** An open storyline as the model sees it: empty fields left out, only the last two updates. */
export function threadView(t: Thread) {
  const recent = (t.origin === "player" ? t.updates.slice(-THREAD_UPDATES_SENT) : []).map((u) => `T${u.turn}: ${u.text.slice(0, THREAD_UPDATE_CHARS)}`);
  return {
    id: t.id,
    title: t.title,
    summary: t.summary, // every thread here is open: the status is not repeated
    ...(t.origin === "player" ? { origin: "player" as const } : {}),
    ...(t.owner ? { owner: t.owner } : {}),
    ...(t.nextStep ? { nextStep: t.nextStep } : {}),
    ...(recent.length ? { recent } : {}),
  };
}

/** What the player asked cast members in chat since the last turn (the chat stamps the turn it happened in). */
export function chatRequests(state: WorldState): string[] {
  const out: string[] = [];
  for (const c of state.cast) {
    const msgs = (state.chats[c.id] ?? []).filter((m) => m.turn === state.turn);
    if (!msgs.some((m) => m.from === "player")) continue;
    for (const m of msgs) out.push(`${m.from === "player" ? state.playerTitle : `${c.name} (${c.id})`} to ${m.from === "player" ? `${c.name} (${c.id})` : state.playerTitle}: ${m.text.slice(0, REQUEST_CHARS)}`);
  }
  return out.slice(-REQUEST_MESSAGES);
}

/**
 * State view sent to the LLM: bounded regardless of game length. No log; chats only as the short requests block of the turn prompt.
 * Entities named in the trigger text go in full; every other entity is one compact line (id | name | key facts).
 */
export function compactState(state: WorldState, trigger = "") {
  const open = state.threads.filter((t) => t.status === "open");
  const resolved = state.threads.filter((t) => t.status === "resolved").slice(-RECENT_RESOLVED_THREADS);
  const cast = splitCharacters(state.cast, trigger);
  const factions = splitFactions(state.factions, trigger);
  const regions = splitRegions(state.regions, trigger);
  const relations = splitRelations(state.relations, trigger);
  return {
    country: state.country,
    playerTitle: state.playerTitle,
    difficulty: state.difficulty,
    turn: state.turn,
    date: state.date,
    stats: state.stats,
    regions: { full: regions.full, others: regions.others },
    factions: { full: factions.full, others: factions.others },
    cast: { full: cast.full.map((c) => trimCharacter(c, TURN_MEMORY_NOTES)), others: cast.others },
    countryIso2: state.countryIso2,
    relations: { full: relations.full.map(trimRelation), others: relations.others },
    election: state.election,
    lastElection: state.lastElection,
    openThreads: open.map(threadView),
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

export function recentWorldNews(state: WorldState) {
  return state.worldNews.slice(-NEWS_HEADLINES).map((n) => `${n.date} [${n.iso2 || "--"}] ${n.country}: ${n.headline.slice(0, HEADLINE_CHARS)}`);
}

/** Every CHRONICLE_REWRITE_EVERY turns, or when the stored chronicle is long, the model rewrites it instead of appending. */
export const CHRONICLE_REWRITE_EVERY = 8;
export const CHRONICLE_REWRITE_CHARS = 3000;
export function chronicleRewriteDue(state: WorldState): boolean {
  return (state.turn + 1) % CHRONICLE_REWRITE_EVERY === 0 || state.chronicle.length > CHRONICLE_REWRITE_CHARS;
}

const NEWS_COUNT: Record<Span, string> = { week: "1 to 3", fortnight: "1 to 3", month: "2 to 4", quarter: "2 to 4" };

export function turnPrompt(sc: Scenario, state: WorldState, orders: string, span: Span = "fortnight"): string {
  const { newDate, crossed, campaign } = turnWindow(state, span);
  const e = state.election;
  const electionLines = crossed
    ? [
        `THE ELECTION IS HELD THIS TURN on ${e.nextDate} (${e.type}). Resolve it in electionResult: held true, won true or false (weigh the polls, the stats, the player's record and the orders; be honest, a bad record loses), a one-paragraph summary of the night, and the final results with the player's party flagged isPlayer. If won, return nextElection with the NEW term's type, nextDate (per the real constitutional calendar), system and fresh polls (3 to 6 parties, the player's flagged isPlayer); if lost, nextElection is null and the game ends.`,
      ]
    : campaign
      ? [`CAMPAIGN SEASON: the next election (${e.type}) is on ${e.nextDate}, within six months. Campaign events, rallies, debates, defections, scandals and poll swings should shape the turn. electionResult must be null.`]
      : [`The next election (${e.type}) is on ${e.nextDate}, not yet in range. electionResult must be null.`];
  if (!e.polls.length) electionLines.push("The polls are empty: fill them through pollChanges (3 to 6 parties or candidates from the real situation and the current stats, each with leader and isPlayer set, the player's flagged isPlayer true).");
  const news = recentWorldNews(state);
  const trigger = triggerText(state, orders);
  // storylines from older saves (world, no history yet) get classified once: the model says which are the player's projects
  const unreviewed = state.threads.filter((t) => t.status === "open" && t.origin === "world" && t.updates.length === 0).map((t) => t.id);
  const requests = chatRequests(state);
  return [
    `# Task: resolve one turn (TurnResult)`,
    `The game is at ${dateLabel(state.date)} (${state.date}, turn ${state.turn}). Resolve exactly ${SPAN_LABEL[span]} from ${state.date} to ${newDate}: the turn you write covers that span (turn ${state.turn + 1}). Difficulty: ${state.difficulty}.`,
    "",
    `# Elections`,
    ...electionLines,
    "",
    `# Current world state (JSON). Entities in "full" are in play this turn; "others" are one line each (id | name | key facts): update them by id/country as usual`,
    JSON.stringify(compactState(state, trigger)),
    "",
    `# Remembered facts relevant to this turn (lorebook)`,
    loreBlock(state, trigger),
    "",
    `# What happened in the last turns (most recent last)`,
    JSON.stringify(recentTurns(state)),
    "",
    `# Recent world news, for continuity (most recent last)`,
    news.length ? news.join("\n") : "(none yet)",
    "",
    ...(requests.length
      ? [`# What the player asked cast members in private chat since the last turn (act on it or have them explain why not; a request they agreed to that takes more than one span opens a player storyline with that cast member as owner)`, requests.join("\n"), ""]
      : []),
    ...(unreviewed.length
      ? [`# Storylines to classify (ids: ${unreviewed.join(", ")}): they carry no origin yet. Return each one this turn with origin 'player' if the player's own orders started it (with its owner, a nextStep and an update), else origin 'world'.`, ""]
      : []),
    `# The player's orders for this span`,
    orders.trim() ? orders.trim() : "(none: the player gives no orders this span; the government runs on autopilot and events unfold on their own)",
    "",
    `# Size limits for this turn`,
    `worldNews: ${NEWS_COUNT[span]} items. suggestions: exactly 3. Each stat delta (not treasury) between -${DELTA_LIMIT[span]} and ${DELTA_LIMIT[span]}; poll moves at most ${span === "quarter" ? 8 : 4} points per party.`,
    chronicleRewriteDue(state)
      ? `CHRONICLE REWRITE DUE: set chronicleRewrite to the complete standalone summary of the whole game so far (at most 350 words, using the chronicle above plus this turn) and chronicleAdd to "".`
      : `chronicleAdd: 1 to 3 sentences about this turn. chronicleRewrite: null.`,
    "",
    "Return the TurnResult JSON object now: your whole reply is that object, starting with { (prose goes inside its string fields).",
  ].join("\n");
}

export function chatPrompt(sc: Scenario, state: WorldState, who: Character, history: ChatMessage[], text: string): string {
  const lines = history.slice(-CHAT_LINES).map((m) => `${m.from === "player" ? state.playerTitle : who.name}: ${m.text}`);
  return [
    `# Task: reply in character (ChatReply)`,
    `Date: ${dateLabel(state.date)} (turn ${state.turn}). The player, ${state.playerTitle}, is talking to you privately. Time does not advance.`,
    "",
    `# You are (JSON)`,
    JSON.stringify(who),
    "",
    `# Where the country stands`,
    state.chronicle,
    `Nation stats: ${JSON.stringify(state.stats)}`,
    "",
    `# Remembered facts (lorebook)`,
    loreBlock(state, [text, ...lines.slice(-3)].join("\n")),
    "",
    `# Your conversation so far (most recent last)`,
    lines.length ? lines.join("\n") : "(no earlier conversation)",
    "",
    `# The player now says`,
    text.trim(),
    "",
    "Return the ChatReply JSON object now: your whole reply is that object, starting with { (prose goes inside its string fields).",
  ].join("\n");
}

const ADVISOR_ROLE_RE = /chief of staff|cabinet|adviser|advisor/i;

/** The cast member who plays the advisor, or null (the prompt then uses a generic Chief of Staff). */
export function pickAdvisor(state: WorldState): Character | null {
  return state.cast.find((c) => ADVISOR_ROLE_RE.test(c.role)) ?? null;
}

export function advisorPrompt(
  sc: Scenario,
  state: WorldState,
  question: string,
  mode: "question" | "review" = "question",
  orders = "",
  conversation = "",
): string {
  const who = pickAdvisor(state);
  const thread = conversation ? state.advisorLog.filter((e) => e.conversation === conversation) : [];
  const history = state.advisorLog
    .filter((e) => e.kind !== "brief" && !(conversation && e.conversation === conversation))
    .slice(-ADVISOR_HISTORY)
    .map((e) => ({
      turn: e.turn,
      question: e.question.slice(0, 400),
      answer: e.answer.length > ADVISOR_ANSWER_CHARS ? e.answer.slice(0, ADVISOR_ANSWER_CHARS) + "..." : e.answer,
    }));
  const news = recentWorldNews(state);
  const trigger = triggerText(state, question, orders);
  const exchange = thread.slice(-CONVERSATION_TURNS).flatMap((e) => [
    `${state.playerTitle}: ${e.question.slice(0, 400)}`,
    `You: ${e.answer.length > CONVERSATION_ANSWER_CHARS ? e.answer.slice(0, CONVERSATION_ANSWER_CHARS) + "..." : e.answer}`,
  ]);
  const draft = orders.trim()
    ? [`# The player's draft orders right now (their own words: build on them, never rewrite them)`, orders.trim(), ""]
    : [];
  const proposalRule =
    "In proposedOrders put ONLY the order lines to add and the lines you would change (one order per line, imperative, ready to append to the draft). Never repeat or rewrite the player's draft lines that stay as they are; null when you propose no order.";
  const ask =
    mode === "review"
      ? [
          `# The player has drafted these orders and asks you to review them BEFORE ending the turn`,
          orders.trim(),
          question.trim() ? `\nThe player adds: ${question.trim()}` : "",
          "",
          "Critique them: risks, costs, who objects, what is missing. Put an improved, ready-to-paste version in proposedOrders.",
        ]
      : exchange.length
        ? [`# The conversation so far (most recent last)`, exchange.join("\n"), "", `# The player now replies`, question.trim(), "", "Answer the reply in the same conversation: take their objection or refinement on board.", proposalRule]
        : [`# The player asks`, question.trim(), "", proposalRule];
  return [
    `# Task: ${mode === "review" ? "review the draft orders" : "brief the player"} (AdvisorReply)`,
    `Date: ${dateLabel(state.date)} (turn ${state.turn}). The player, ${state.playerTitle}, ${mode === "review" ? "shows their adviser the orders they are about to give" : "asks their adviser a question"}. Time does not advance and nothing in the world changes.`,
    who ? `You are (JSON): ${JSON.stringify(trimCharacter(who, TURN_MEMORY_NOTES))}` : `You are the player's Chief of Staff (no named character: stay unnamed).`,
    "",
    `# Current world state (JSON). Entities in "full" are in play; "others" are one line each (id | name | key facts)`,
    JSON.stringify(compactState(state, trigger)),
    "",
    `# Remembered facts relevant to this question (lorebook)`,
    loreBlock(state, trigger),
    "",
    `# Recent world news`,
    news.length ? news.join("\n") : "(none yet)",
    "",
    `# Earlier questions to you (most recent last)`,
    history.length ? JSON.stringify(history) : "(none)",
    "",
    ...(mode === "review" ? [] : draft),
    ...ask,
    "",
    "Return the AdvisorReply JSON object now: your whole reply is that object, starting with { (prose goes inside its string fields).",
  ].join("\n");
}

const DIP_LINES = 10;

export function diplomacyPrompt(sc: Scenario, state: WorldState, rel: Relation, history: ChatMessage[], text: string): string {
  const lines = history.slice(-DIP_LINES).map((m) => `${m.from === "player" ? state.playerTitle : rel.office}: ${m.text}`);
  const news = state.worldNews.filter((n) => n.iso2 === rel.iso2).slice(-3).map((n) => `${n.date}: ${n.headline.slice(0, HEADLINE_CHARS)}`);
  return [
    `# Task: reply as a foreign government (DiplomacyReply)`,
    `Date: ${dateLabel(state.date)} (turn ${state.turn}). The player, ${state.playerTitle} of ${state.country}, sends a message to ${rel.country} (${rel.iso2}). You speak for: ${rel.office}. Time does not advance.`,
    "",
    `# The relation (JSON)`,
    JSON.stringify(trimRelation(rel)),
    "",
    `# Recent news about ${rel.country}`,
    news.length ? news.join("\n") : "(none)",
    "",
    `# Where ${state.country} stands`,
    state.chronicle,
    `Nation stats: ${JSON.stringify(state.stats)}`,
    "",
    `# Remembered facts (lorebook)`,
    loreBlock(state, [text, rel.country, ...lines.slice(-3)].join("\n")),
    "",
    `# The channel so far (most recent last)`,
    lines.length ? lines.join("\n") : "(no earlier exchange)",
    "",
    `# The player now writes`,
    text.trim(),
    "",
    "Return the DiplomacyReply JSON object now: your whole reply is that object, starting with { (prose goes inside its string fields).",
  ].join("\n");
}

export function genesisPrompt(sc: Scenario, country: string, difficulty: Difficulty, todayIso: string, realData = ""): string {
  const today = todayIso.slice(0, 10);
  return [
    `# Task: create the starting world (Genesis)`,
    `Country led by the player: ${country}`,
    `Difficulty: ${difficulty}`,
    `Today's real date: ${dateLabel(today)} (${today}). Use the real situation of the country as of this date. The player always starts a FRESH term: startDate (YYYY-MM-DD) is either the inauguration day of the term that began within the 120 days up to today, or a future inauguration day (see the guidance).`,
    ...(realData ? ["", realData] : []),
    "",
    "Return the Genesis JSON object now: your whole reply is that object, starting with { (prose goes inside its string fields).",
  ].join("\n");
}
