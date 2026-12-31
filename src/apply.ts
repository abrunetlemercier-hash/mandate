import { randomUUID } from "node:crypto";
import { cleanIso, isoByName, nameByIso } from "./countries.ts";
import { addMonths, addYears, advanceDate, dateLabel, daysBetween, isValidDate } from "./dates.ts";
import { addLore } from "./lore.ts";
import { LLMError } from "./providers/types.ts";
import {
  clamp,
  clampPct,
  clampScore,
  type AdvisorReply,
  type Character,
  type DiplomacyReply,
  type Election,
  type Span,
  type ChatReply,
  type Difficulty,
  type Genesis,
  type LogEntry,
  type Relation,
  type Thread,
  type TurnResult,
  type WorldState,
} from "./schema.ts";

export { advanceDate };
export const MEMORY_KEEP = 12;
export const MAX_WORLD_NEWS = 40;
export const MAX_NEWS_PER_TURN = 5;
export const MAX_RELATION_NOTES = 8;
export const MAX_RELATIONS = 40;
export const MAX_POLLS = 6;
export const MAX_CAST = 24;
export const MAX_THREADS = 40;
const MAX_CHAT_KEEP = 200;
export const MAX_THREAD_UPDATES = 8;
const MAX_UPDATE_CHARS = 300;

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
  const term = Number.isFinite(g.termYears) ? Math.min(7, Math.max(1, Math.round(g.termYears))) : 4;
  const valid = isValidDate(g.election.nextDate) && daysBetween(meta.date, g.election.nextDate) >= 330;
  const nextDate = valid ? g.election.nextDate : addYears(meta.date, term);
  const relations: Relation[] = [];
  for (const r of g.relations) {
    const iso2 = cleanIso(r.iso2) || isoByName(r.country);
    if (iso2 && relations.some((x) => x.iso2 === iso2)) continue;
    relations.push({
      country: r.country,
      iso2,
      score: clampScore(r.score),
      status: r.status,
      office: r.office.trim() || `Government of ${r.country}`,
      notes: r.notes.slice(-MAX_RELATION_NOTES),
    });
  }
  return {
    version: 2,
    id: meta.id,
    createdAt: meta.now,
    updatedAt: meta.now,
    scenarioId: meta.scenarioId,
    country: meta.country,
    difficulty: meta.difficulty,
    playerTitle: g.playerTitle,
    turn: 0,
    date: meta.date,
    countryIso2: cleanIso(g.countryIso2) || isoByName(meta.country),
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
    relations,
    threads: uniqueById(g.threads).map((t) => ({ ...t, origin: "world" as const, owner: null, nextStep: "", updates: [] })),
    chronicle: g.chronicle,
    log: [
      { turn: 0, date: meta.date, kind: "turn", title: `${g.playerTitle}: the mandate begins`, text: g.openingNarrative },
      ...(valid
        ? []
        : [{ turn: 0, date: meta.date, kind: "system" as const, title: "Adjusted by rules", text: `election date moved to ${nextDate}, one full term (${term} years) after the start` }]),
    ],
    chats: {},
    suggestions: g.suggestions.slice(0, 5),
    advisorLog: [],
    election: cleanElection(g.election, nextDate),
    lastElection: null,
    worldNews: [],
    lore: [],
    gameOver: { over: false, reason: "" },
  };
}

/** Merge the LLM's poll movements into the stored polls (only parties that moved are sent). */
export function applyPollChanges(e: Election, changes: TurnResult["pollChanges"], span: Span = "fortnight", notes: string[] = []): Election {
  const polls = e.polls.map((p) => ({ ...p }));
  const step = POLL_STEP_LIMIT[span];
  for (const c of changes) {
    const name = c.party.trim();
    if (!name) continue;
    const hit = polls.find((p) => same(p.party, name));
    if (hit) {
      const target = clampPct(c.pct);
      const next = clampPct(hit.pct + clamp(target - hit.pct, -step, step));
      if (Math.abs(next - target) > 1e-9) notes.push(`${hit.party} poll ${fmtN(target - hit.pct)} → ${fmtN(next - hit.pct)} (max ±${step})`);
      hit.pct = next;
    } else if (polls.length < MAX_POLLS) polls.push({ party: name, leader: c.leader?.trim() ?? "", pct: clampPct(c.pct), isPlayer: c.isPlayer === true });
  }
  return { ...e, polls };
}

function cleanElection(e: { type: string; system: string; polls: Election["polls"] }, nextDate: string): Election {
  return {
    type: e.type,
    nextDate,
    system: e.system,
    polls: e.polls.slice(0, MAX_POLLS).map((p) => ({ ...p, pct: clampPct(p.pct) })),
  };
}

/** The date the turn ends on, and whether it reaches the next election. The engine asks this BEFORE calling the LLM. */
export function turnWindow(state: WorldState, span: Span) {
  const newDate = advanceDate(state.date, span);
  const crossed = state.election.nextDate <= newDate;
  return { newDate, crossed, campaign: !crossed && daysBetween(newDate, state.election.nextDate) <= 183 };
}

/** Largest believable move of a 0..100 stat in one turn, by span (treasury is not clamped). */
export const DELTA_LIMIT: Record<Span, number> = { week: 5, fortnight: 8, month: 12, quarter: 15 };
export const RELATION_STEP_LIMIT = 20;
export const POLL_STEP_LIMIT: Record<Span, number> = { week: 4, fortnight: 4, month: 4, quarter: 8 };
export const GAMEOVER_STABILITY = 10;
export const GAMEOVER_REMOVAL_APPROVAL = 15;
const REMOVAL_RE = /impeach|remov|ousted|oust|no[- ]confidence|resign|forced (out|from)|deposed|dismiss|stripped of|recall|toppl|overthr|coup/i;

const fmtN = (n: number) => (Math.round(n * 10) / 10).toString();

export const CHRONICLE_MAX_CHARS = 4500;

/** chronicleRewrite replaces the story so far; otherwise chronicleAdd is appended. Hard-capped so a model that never rewrites cannot grow the prompt. */
export function nextChronicle(current: string, r: Pick<TurnResult, "chronicleAdd" | "chronicleRewrite">): string {
  const rewrite = r.chronicleRewrite?.trim();
  let out = rewrite ? rewrite : [current.trim(), r.chronicleAdd.trim()].filter(Boolean).join(" ");
  if (out.length > CHRONICLE_MAX_CHARS) {
    const cut = out.slice(out.length - CHRONICLE_MAX_CHARS);
    const dot = cut.indexOf(". ");
    out = dot >= 0 && dot < 600 ? cut.slice(dot + 2) : cut;
  }
  return out || current;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Apply an LLM TurnResult to a state. Pure: never mutates `state`, never throws on odd values
 * (out-of-range numbers are clamped, unknown ids ignored or added as the plan says).
 */
export function applyTurnResult(state: WorldState, r: TurnResult, span: Span = "fortnight", now: string = new Date().toISOString()): WorldState {
  const turn = state.turn + 1;
  const { newDate: date, crossed } = turnWindow(state, span);
  if (crossed && (!r.electionResult || !r.electionResult.held)) {
    throw new LLMError(`the election of ${state.election.nextDate} falls in this turn but the result did not resolve it (electionResult missing or not held)`, JSON.stringify(r.electionResult));
  }

  const notes: string[] = [];
  const limit = DELTA_LIMIT[span];
  const d = r.statDeltas;
  const move = (key: "approval" | "stability" | "economy" | "security" | "diplomacy") => {
    const raw = Number.isFinite(d[key]) ? d[key] : 0;
    const c = clamp(raw, -limit, limit);
    if (c !== raw) notes.push(`${key} ${raw > 0 ? "+" : ""}${fmtN(raw)} → ${c > 0 ? "+" : ""}${c} (max ±${limit} per ${span})`);
    return clampPct(state.stats[key] + c);
  };
  const stats = {
    approval: move("approval"),
    stability: move("stability"),
    economy: move("economy"),
    security: move("security"),
    diplomacy: move("diplomacy"),
    treasury: state.stats.treasury + (Number.isFinite(d.treasury) ? d.treasury : 0),
  };
  const unknown = (kind: string, ids: string[]) => {
    if (ids.length) notes.push(`ignored ${kind} update for unknown id ${[...new Set(ids)].join(", ")}`);
  };
  unknown("region", r.regionUpdates.filter((u) => !state.regions.some((x) => x.id === u.id)).map((u) => u.id));
  unknown("faction", r.factionUpdates.filter((u) => !state.factions.some((x) => x.id === u.id)).map((u) => u.id));
  unknown("character", r.castUpdates.filter((u) => !state.cast.some((x) => x.id === u.id)).map((u) => u.id));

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

  const relations: Relation[] = state.relations.map((x) => ({ ...x, notes: [...x.notes] }));
  for (const u of r.relationUpdates) {
    const code = cleanIso(u.iso2);
    const existing = (code ? relations.find((x) => x.iso2 === code) : undefined) ?? relations.find((x) => same(x.country, u.country));
    const note = typeof u.note === "string" ? u.note.trim() : "";
    if (existing) {
      if (u.score !== null && u.score !== undefined) {
        const target = clampScore(u.score);
        const next = clampScore(existing.score + clamp(target - existing.score, -RELATION_STEP_LIMIT, RELATION_STEP_LIMIT));
        if (next !== target) notes.push(`${existing.country} relation ${fmtN(target - existing.score)} → ${fmtN(next - existing.score)} (max ±${RELATION_STEP_LIMIT} per turn)`);
        existing.score = next;
      }
      if (u.status) existing.status = u.status;
      if (u.office && u.office.trim()) existing.office = u.office.trim();
      if (!existing.iso2 && (code || isoByName(existing.country))) existing.iso2 = code || isoByName(existing.country);
      if (note) existing.notes = [...existing.notes, note].slice(-MAX_RELATION_NOTES);
    } else if (u.country.trim() && relations.length < MAX_RELATIONS) {
      const iso2 = code || isoByName(u.country);
      if (!iso2) continue; // a new relation needs a country we can place on the map
      relations.push({
        country: u.country.trim(),
        iso2,
        score: u.score === null || u.score === undefined ? 0 : clampScore(u.score),
        status: u.status ?? "neutral",
        office: u.office?.trim() || `Government of ${u.country.trim()}`,
        notes: note ? [note] : [],
      });
    }
  }

  let threads: Thread[] = state.threads.map((t) => ({ ...t, updates: t.updates.map((x) => ({ ...x })) }));
  for (const u of r.threadUpdates) {
    const i = threads.findIndex((t) => t.id === u.id);
    const old = i >= 0 ? threads[i]! : undefined;
    const text = u.update.trim().slice(0, MAX_UPDATE_CHARS);
    const next: Thread = {
      id: u.id,
      title: u.title,
      status: u.status,
      summary: u.summary,
      origin: old && old.origin === "player" ? "player" : u.origin, // world may become player (a project the player started), never the reverse
      owner: u.owner && cast.some((c) => c.id === u.owner) ? u.owner : (old?.owner ?? null),
      nextStep: u.status === "resolved" ? "" : u.nextStep.trim(),
      updates: [...(old?.updates ?? []), ...(text ? [{ turn, date, text }] : [])].slice(-MAX_THREAD_UPDATES),
    };
    if (old) threads[i] = next;
    else threads.push(next);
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
    { turn, date, kind: "turn", title: dateLabel(date), text: r.narrative },
  ];
  for (const e of r.events) log.push({ turn, date, kind: "event", title: e.title, text: e.text });

  const chats: WorldState["chats"] = {};
  for (const [k, v] of Object.entries(state.chats)) chats[k] = v.map((m) => ({ ...m }));
  for (const m of r.messages.slice(0, 3)) {
    const who = cast.find((c) => c.id === m.characterId);
    if (!who) {
      notes.push(`dropped a message from ${m.characterId}, who is not in the cast`);
      continue;
    }
    if (!m.text.trim()) continue;
    log.push({ turn, date, kind: "message", title: `${who.name} (${who.role})`, text: m.text });
    chats[who.id] = [...(chats[who.id] ?? []), { from: "character" as const, text: m.text, turn }].slice(-MAX_CHAT_KEEP);
  }

  // world news: the world moves on its own
  const news = r.worldNews
    .filter((n) => n.headline.trim())
    .slice(0, MAX_NEWS_PER_TURN)
    .map((n) => {
      const iso2 = cleanIso(n.iso2) || isoByName(n.country);
      return { turn, date, iso2, country: n.country.trim() || nameByIso(iso2), headline: n.headline.trim(), text: n.text.trim(), severity: n.severity };
    });
  for (const n of news) log.push({ turn, date, kind: "world", title: `${n.country}: ${n.headline}`, text: n.text });
  const worldNews = [...state.worldNews, ...news].slice(-MAX_WORLD_NEWS);

  // foreign governments writing first
  const incoming = r.diplomaticMessages
    .map((m) => ({ m, code: cleanIso(m.iso2) }))
    .filter(({ m, code }) => code && m.text.trim() && relations.some((x) => x.iso2 === code)) // unknown country: ignored
    .slice(0, 2);
  for (const { m, code } of incoming) {
    const rel = relations.find((x) => x.iso2 === code)!;
    log.push({ turn, date, kind: "message", title: `${rel.country} (${rel.office})`, text: m.text });
    const key = `dip:${code}`;
    chats[key] = [...(chats[key] ?? []), { from: "character" as const, text: m.text, turn }].slice(-MAX_CHAT_KEEP);
  }

  // elections: the engine decided `crossed` before the LLM call; the LLM cannot move nextDate otherwise
  let election: Election = applyPollChanges(state.election, r.pollChanges, span, notes);
  let lastElection = state.lastElection;
  let gameOver = { over: !!r.gameOver.over, reason: r.gameOver.reason };
  let electionLost = false;
  if (crossed) {
    const res = r.electionResult!;
    const rows = res.results.slice(0, MAX_POLLS).map((x) => ({ party: x.party, pct: clampPct(x.pct), isPlayer: x.isPlayer }));
    lastElection = { date: state.election.nextDate, won: res.won, summary: res.summary, results: rows };
    log.push({ turn, date, kind: "election", title: res.won ? "Election won" : "Election lost", text: res.summary });
    if (res.won) {
      const ne = res.nextElection;
      let next = ne?.nextDate ?? "";
      if (!isValidDate(next) || next <= date) {
        next = addMonths(state.election.nextDate, 48);
        while (next <= date) next = addMonths(next, 48);
      }
      election = ne && ne.polls.length >= 3 ? { ...cleanElection(ne, next) } : { ...election, nextDate: next };
    } else {
      gameOver = { over: true, reason: res.summary };
      electionLost = true;
    }
  }

  if (gameOver.over && !electionLost) {
    const removal = REMOVAL_RE.test(gameOver.reason);
    if (stats.stability > GAMEOVER_STABILITY && !(removal && stats.approval <= GAMEOVER_REMOVAL_APPROVAL)) {
      notes.push(`game over ignored (stability ${stats.stability}, approval ${stats.approval}): "${gameOver.reason.slice(0, 120)}"`);
      gameOver = { over: false, reason: "" };
    }
  }
  if (notes.length) log.push({ turn, date, kind: "system", title: "Adjusted by rules", text: notes.join("; ") });

  const brief = r.advisorBrief.trim();
  const advisorLog = brief
    ? [...state.advisorLog.map((e) => ({ ...e })), { question: "Turn brief", answer: brief, turn, date, kind: "brief" as const, proposedOrders: null, conversation: `brief-${turn}` }].slice(-MAX_ADVISOR_KEEP)
    : state.advisorLog.map((e) => ({ ...e }));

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
    chronicle: nextChronicle(state.chronicle, r),
    log,
    chats,
    suggestions: r.suggestions.filter((s) => s.trim()).slice(0, 5),
    advisorLog,
    election,
    lastElection,
    worldNews,
    lore: addLore(state.lore, r.loreAdd, turn),
    gameOver,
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

export const MAX_ADVISOR_KEEP = 50;

/** Appends an advisor answer (question or review). Turn and date untouched. Returns a new state. */
export function applyAdvisor(
  state: WorldState,
  question: string,
  reply: AdvisorReply,
  kind: "question" | "review" = "question",
  conversation: string = randomUUID(),
  now: string = new Date().toISOString(),
): WorldState {
  const proposed = reply.proposedOrders?.trim() ? reply.proposedOrders.trim().slice(0, 4000) : null;
  const advisorLog = [
    ...state.advisorLog.map((e) => ({ ...e })),
    { question, answer: reply.answer, turn: state.turn, date: state.date, kind, proposedOrders: proposed, conversation },
  ].slice(-MAX_ADVISOR_KEEP);
  return { ...state, updatedAt: now, advisorLog };
}

/** A diplomatic exchange. Creates the channel's relation when missing; no time passes. */
export function applyDiplomacy(
  state: WorldState,
  iso2: string,
  playerText: string,
  reply: DiplomacyReply,
  now: string = new Date().toISOString(),
): WorldState {
  const relations: Relation[] = state.relations.map((x) => ({ ...x, notes: [...x.notes] }));
  let rel = relations.find((x) => x.iso2 === iso2);
  if (!rel) {
    const name = nameByIso(iso2);
    if (!name) throw new Error(`unknown country ${iso2}`);
    rel = { country: name, iso2, score: 0, status: "neutral", office: `Government of ${name}`, notes: [] };
    relations.push(rel);
  }
  rel.score = clampScore(rel.score + clamp(reply.scoreDelta, -10, 10));
  const note = reply.note?.trim();
  if (note) rel.notes = [...rel.notes, note].slice(-MAX_RELATION_NOTES);
  const chats: WorldState["chats"] = {};
  for (const [k, v] of Object.entries(state.chats)) chats[k] = v.map((m) => ({ ...m }));
  const key = `dip:${iso2}`;
  chats[key] = [
    ...(chats[key] ?? []),
    { from: "player" as const, text: playerText, turn: state.turn },
    { from: "character" as const, text: reply.reply, turn: state.turn },
  ].slice(-MAX_CHAT_KEEP);
  return { ...state, updatedAt: now, relations, chats };
}
