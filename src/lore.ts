import type { Character, Faction, LoreEntry, Region, Relation, WorldState } from "./schema.ts";

export const LORE_CAP = 200;
export const LORE_PER_TURN = 3;
export const LORE_BUDGET_CHARS = 2500;
const LORE_TEXT_MAX = 400;
const KEY_MAX = 40;
const KEYS_MAX = 6;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when `needle` occurs in `haystackLower` as a whole word/phrase (case-insensitive, Unicode-aware). */
export function hasWord(haystackLower: string, needle: string): boolean {
  const n = needle.trim().toLowerCase();
  if (!n) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${escape(n)}(?![\\p{L}\\p{N}])`, "u").test(haystackLower);
}

/** Lorebook entries whose any key appears in the trigger text, newest first, within a character budget. */
export function selectLore(lore: LoreEntry[], trigger: string, budget = LORE_BUDGET_CHARS): LoreEntry[] {
  const t = trigger.toLowerCase();
  const out: LoreEntry[] = [];
  let used = 0;
  for (const e of [...lore].sort((a, b) => b.turn - a.turn)) {
    if (!e.keys.some((k) => hasWord(t, k))) continue;
    const cost = e.text.length + 8;
    if (used + cost > budget) continue;
    used += cost;
    out.push(e);
  }
  return out;
}

export function loreBlock(state: WorldState, trigger: string): string {
  const hits = selectLore(state.lore, trigger);
  return hits.length ? hits.map((e) => `- (turn ${e.turn}) ${e.text}`).join("\n") : "(nothing specific recalled)";
}

/** Clean what the model proposes: lowercase keys, bounded text, no duplicates of existing entries. */
export function addLore(lore: LoreEntry[], adds: { keys: string[]; text: string }[], turn: number): LoreEntry[] {
  const out = lore.map((e) => ({ ...e, keys: [...e.keys] }));
  let n = 0;
  for (const a of adds.slice(0, LORE_PER_TURN)) {
    const keys = [...new Set(a.keys.map((k) => k.trim().toLowerCase().slice(0, KEY_MAX)).filter(Boolean))].slice(0, KEYS_MAX);
    const text = a.text.trim().slice(0, LORE_TEXT_MAX);
    if (!keys.length || !text) continue;
    if (out.some((e) => e.text.toLowerCase() === text.toLowerCase())) continue;
    out.push({ id: `l-${turn}-${n++}`, keys, text, turn });
  }
  if (out.length > LORE_CAP) {
    // oldest low-value first: entries with a single key are least findable, so they go before multi-key ones
    const rank = [...out].sort((a, b) => Number(a.keys.length > 1) - Number(b.keys.length > 1) || a.turn - b.turn);
    const drop = new Set(rank.slice(0, out.length - LORE_CAP).map((e) => e.id));
    return out.filter((e) => !drop.has(e.id));
  }
  return out;
}

// --- entity triggering -----------------------------------------------------

function mentioned(trigger: string, name: string, byParts: boolean): boolean {
  if (hasWord(trigger, name)) return true;
  // people are referred to by surname ("Wendt" for "Katrin Wendt"): any name word of 4+ letters counts.
  // Places, factions and countries share generic words ("North", "Party"), so they need the full name.
  return byParts && name.split(/[\s,()/-]+/).some((w) => w.length >= 4 && hasWord(trigger, w));
}

export interface Split<T> {
  full: T[];
  others: string[];
}

function split<T>(items: T[], trigger: string, nameOf: (x: T) => string, line: (x: T) => string, byParts = false): Split<T> {
  const t = trigger.toLowerCase();
  const full: T[] = [];
  const others: string[] = [];
  for (const it of items) {
    if (mentioned(t, nameOf(it), byParts)) full.push(it);
    else others.push(line(it));
  }
  return { full, others };
}

export const characterLine = (c: Character) => `${c.id} | ${c.name} | ${c.role} | loyalty ${c.loyalty} | ${c.mood}`;
export const factionLine = (f: Faction) => `${f.id} | ${f.name} | ${f.stance} | influence ${f.influence}`;
export const regionLine = (r: Region) => `${r.id} | ${r.name} | ${r.control} | unrest ${r.unrest}`;
export const relationLine = (r: Relation) => `${r.iso2 || "--"} | ${r.country} | ${r.status} | score ${r.score}`;

export const splitCharacters = (cs: Character[], trigger: string) => split(cs, trigger, (c) => c.name, characterLine, true);
export const splitFactions = (fs: Faction[], trigger: string) => split(fs, trigger, (f) => f.name, factionLine);
export const splitRegions = (rs: Region[], trigger: string) => split(rs, trigger, (r) => r.name, regionLine);
export const splitRelations = (rs: Relation[], trigger: string) => split(rs, trigger, (r) => r.country, relationLine);
