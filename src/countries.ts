import { ISO } from "./iso.ts";

const ALIASES: Record<string, string> = {
  usa: "US", "united states": "US", america: "US", "the united states": "US", us: "US",
  uk: "GB", britain: "GB", "great britain": "GB", england: "GB",
  russia: "RU", "south korea": "KR", "republic of korea": "KR", "north korea": "KP",
  czechia: "CZ", "czech republic": "CZ", turkey: "TR", turkiye: "TR", iran: "IR", syria: "SY",
  taiwan: "TW", palestine: "PS", "ivory coast": "CI", "cote d'ivoire": "CI", "côte d'ivoire": "CI",
  "north macedonia": "MK", macedonia: "MK", moldova: "MD", laos: "LA", "dr congo": "CD", drc: "CD",
  "democratic republic of congo": "CD", "european union": "EU", holland: "NL", burma: "MM",
  "cape verde": "CV", "eswatini": "SZ", swaziland: "SZ", "uae": "AE", "vatican": "VA",
};

const norm = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const BY_NAME = new Map<string, string>();
for (const [code, v] of Object.entries(ISO)) BY_NAME.set(norm(v.name), code);

export function isIso2(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(ISO, code);
}

/** Alpha-2 for a country name (exact, accent-insensitive, or a common alias); "" when unknown. */
export function isoByName(name: string): string {
  const n = norm(name);
  if (!n) return "";
  const a = ALIASES[n];
  if (a && isIso2(a)) return a;
  return BY_NAME.get(n) ?? "";
}

export function nameByIso(code: string): string {
  return ISO[code]?.name ?? "";
}

/** Normalise an LLM-given code (any case) to a known upper-case alpha-2, else "". */
export function cleanIso(code: string | null | undefined): string {
  const c = (code ?? "").trim().toUpperCase();
  return isIso2(c) ? c : "";
}
