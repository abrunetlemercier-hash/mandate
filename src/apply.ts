import {
  clamp,
  clampPct,
  clampScore,
  type AdvisorReply,
  type Character,
  type ChatReply,
  type Difficulty,
  type Genesis,
  type LogEntry,
  type Relation,
  type Thread,
  type TurnResult,
  type WorldState,
} from "./schema.ts";

export const MEMORY_KEEP = 12;
export const MAX_CAST = 24;
export const MAX_THREADS = 40;
const MAX_CHAT_KEEP = 200;

export function advanceDate(date: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`bad date ${date}`);
  let y = Number(m[1]);
  let mo = Number(m[2]) + 1;
  if (mo > 12) {
    mo = 1;
    y += 1;
  }
  return `${y}-${String(mo).padStart(2, "0")}`;
}

function pushMemory(memory: string[], note: string | null | undefined): string[] {
  const t = typeof note === "string" ? note.trim() : "";
  const next = t ? [...memory, t] : [...memory];
  return next.slice(-MEMORY_KEEP);
}

function uniqueById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const it of items) {
    if (seen.has(it.id)) continue;
    seen.add(it.id);
    out.push(it);
  }
  return out;
}

function cleanCharacter(c: Character): Character {
  return { ...c, loyalty: clampPct(c.loyalty), memory: (c.memory ?? []).slice(-MEMORY_KEEP) };
}

/** Turn a validated Genesis into a fresh WorldState (turn 0). Pure apart from the passed ids/dates. */
export function buildWorld(
  g: Genesis,
  meta: { id: string; scenarioId: string; country: string; difficulty: Difficulty; date: string; now: string },
): WorldState {
  const s = g.stats;
  return {
    version: 1,
    id: meta.id,
    createdAt: meta.now,
    updatedAt: meta.now,
    scenarioId: meta.scenarioId,
    country: meta.country,
    difficulty: meta.difficulty,
    playerTitle: g.playerTitle,
    turn: 0,
    date: meta.date,
    stats: {
      approval: clampPct(s.approval),
      stability: clampPct(s.stability),
      economy: clampPct(s.economy),
      security: clampPct(s.security),
      diplomacy: clampPct(s.diplomacy),
      treasury: Number.isFinite(s.treasury) ? s.treasury : 0,
    },
    regions: uniqueById(g.regions).map((r) => ({ ...r, x: clampPct(r.x), y: clampPct(r.y), unrest: clampPct(r.unrest) })),
    factions: uniqueById(g.factions).map((f) => ({ ...f, influence: clampPct(f.influence) })),
    cast: uniqueById(g.cast).slice(0, MAX_CAST).map((c) => cleanCharacter({ ...c, memory: [] })),
    relations: g.relations.map((r) => ({ ...r, score: clampScore(r.score) })),
    threads: uniqueById(g.threads),
    chronicle: g.chronicle,
    log: [
      { turn: 0, date: meta.date, kind: "turn", title: `${g.playerTitle}: the mandate begins`, text: g.openingNarrative },
    ],
    chats: {},
    suggestions: g.suggestions.slice(0, 5),
    advisorLog: [],
    gameOver: { over: false, reason: "" },
  };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Apply an LLM TurnResult to a state. Pure: never mutates `state`, never throws on odd values
 * (out-of-range numbers are clamped, unknown ids ignored or added as the plan says).
 */
export function applyTurnResult(state: WorldState, r: TurnResult, now: string = new Date().toISOString()): WorldState {
  const turn = state.turn + 1;
  const date = advanceDate(state.date);

  const d = r.statDeltas;
  const stats = {
    approval: clampPct(state.stats.approval + clamp(d.approval, -15, 15)),
    stability: clampPct(state.stats.stability + clamp(d.stability, -15, 15)),
    economy: clampPct(state.stats.economy + clamp(d.economy, -15, 15)),
    security: clampPct(state.stats.security + clamp(d.security, -15, 15)),
    diplomacy: clampPct(state.stats.diplomacy + clamp(d.diplomacy, -15, 15)),
    treasury: state.stats.treasury + (Number.isFinite(d.treasury) ? d.treasury : 0),
  };

  const regions = state.regions.map((reg) => {
    const u = r.regionUpdates.filter((x) => x.id === reg.id).at(-1);
    if (!u) return { ...reg };
    return {
      ...reg,
      control: u.control ?? reg.control,
      unrest: u.unrest === null || u.unrest === undefined ? reg.unrest : clampPct(u.unrest),
      note: u.note ?? reg.note,
    };
  });

  const factions = state.factions.map((f) => {
    const u = r.factionUpdates.filter((x) => x.id === f.id).at(-1);
    if (!u) return { ...f };
    return {
      ...f,
      stance: u.stance ?? f.stance,
      influence: u.influence === null || u.influence === undefined ? f.influence : clampPct(u.influence),
    };
  });

  let cast: Character[] = state.cast.map((c) => {
    let next: Character = { ...c, memory: [...c.memory] };
    for (const u of r.castUpdates.filter((x) => x.id === c.id)) {
      next = {
        ...next,
        loyalty: u.loyalty === null || u.loyalty === undefined ? next.loyalty : clampPct(u.loyalty),
        mood: u.mood ?? next.mood,
        memory: pushMemory(next.memory, u.memoryNote),
      };
    }
    return next;
  });
  for (const nc of r.newCharacters) {
    if (cast.length >= MAX_CAST) break;
    if (cast.some((c) => c.id === nc.id)) continue;
    cast.push(cleanCharacter(nc));
  }

  const relations: Relation[] = state.relations.map((x) => ({ ...x }));
  for (const u of r.relationUpdates) {
    const existing = relations.find((x) => same(x.country, u.country));
    if (existing) {
      if (u.score !== null && u.score !== undefined) existing.score = clampScore(u.score);
      if (u.status) existing.status = u.status;
    } else if (u.country.trim()) {
      relations.push({
        country: u.country.trim(),
        score: u.score === null || u.score === undefined ? 0 : clampScore(u.score),
        status: u.status ?? "neutral",
      });
    }
  }

  let threads: Thread[] = state.threads.map((t) => ({ ...t }));
  for (const u of r.threadUpdates) {
    const i = threads.findIndex((t) => t.id === u.id);
    if (i >= 0) threads[i] = { ...u };
    else threads.push({ ...u });
  }
  if (threads.length > MAX_THREADS) {
    // drop the oldest resolved threads first so the save and the prompt stay bounded
    let excess = threads.length - MAX_THREADS;
    threads = threads.filter((t) => {
      if (excess > 0 && t.status === "resolved") {
        excess -= 1;
        return false;
      }
      return true;
    });
  }

  const log: LogEntry[] = [
    ...state.log,
    { turn, date, kind: "turn", title: `${monthLabel(date)}`, text: r.narrative },
  ];
  for (const e of r.events) log.push({ turn, date, kind: "event", title: e.title, text: e.text });

  const chats: WorldState["chats"] = {};
  for (const [k, v] of Object.entries(state.chats)) chats[k] = v.map((m) => ({ ...m }));
  for (const m of r.messages.slice(0, 3)) {
    const who = cast.find((c) => c.id === m.characterId);
    if (!who || !m.text.trim()) continue;
    log.push({ turn, date, kind: "message", title: `${who.name} (${who.role})`, text: m.text });
    chats[who.id] = [...(chats[who.id] ?? []), { from: "character" as const, text: m.text, turn }].slice(-MAX_CHAT_KEEP);
  }

  return {
    ...state,
    updatedAt: now,
    turn,
    date,
    stats,
    regions,
    factions,
    cast,
    relations,
    threads,
    chronicle: r.chronicle.trim() ? r.chronicle : state.chronicle,
    log,
    chats,
    suggestions: r.suggestions.filter((s) => s.trim()).slice(0, 5),
    gameOver: { over: !!r.gameOver.over, reason: r.gameOver.reason },
  };
}

/** Apply a chat exchange: appends both lines, updates the character's memory and loyalty. Turn/date unchanged. */
export function applyChat(
  state: WorldState,
  characterId: string,
  playerText: string,
  reply: ChatReply,
  now: string = new Date().toISOString(),
): WorldState {
  const who = state.cast.find((c) => c.id === characterId);
  if (!who) throw new Error(`unknown character ${characterId}`);
  const cast = state.cast.map((c) =>
    c.id === characterId
      ? {
          ...c,
          loyalty: clampPct(c.loyalty + clamp(reply.loyaltyDelta, -10, 10)),
          memory: pushMemory(c.memory, reply.memoryNote),
        }
      : { ...c, memory: [...c.memory] },
  );
  const chats: WorldState["chats"] = {};
  for (const [k, v] of Object.entries(state.chats)) chats[k] = v.map((m) => ({ ...m }));
  chats[characterId] = [
    ...(chats[characterId] ?? []),
    { from: "player" as const, text: playerText, turn: state.turn },
    { from: "character" as const, text: reply.reply, turn: state.turn },
  ].slice(-MAX_CHAT_KEEP);
  return { ...state, updatedAt: now, cast, chats };
}

export const MAX_ADVISOR_KEEP = 30;

/** Appends an advisor answer. Turn and date untouched. Returns a new state. */
export function applyAdvisor(state: WorldState, question: string, reply: AdvisorReply, now: string = new Date().toISOString()): WorldState {
  const advisorLog = [...state.advisorLog.map((e) => ({ ...e })), { question, answer: reply.answer, turn: state.turn, date: state.date }].slice(-MAX_ADVISOR_KEEP);
  return { ...state, updatedAt: now, advisorLog };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export function monthLabel(date: string): string {
  const [y, m] = date.split("-");
  return `${MONTHS[Number(m) - 1] ?? m} ${y}`;
}
