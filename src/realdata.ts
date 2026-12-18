import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isoByName } from "./countries.ts";

/**
 * Real-world facts for a new game, from two open sources (credited in the README):
 *  - World Bank Open Data API (CC BY 4.0, no key): latest value of seven indicators.
 *  - ParlGov view_election.csv (CC BY-SA): the last two parliamentary elections.
 * Everything is best-effort: any failure yields less data (or null), never an error.
 */

export const CACHE_TTL_MS = 30 * 24 * 3600 * 1000;
export const FETCH_TIMEOUT_MS = 10_000;
export const PARLGOV_URL = "https://www.parlgov.org/data/parlgov-development_csv-utf-8/view_election.csv";

export const INDICATORS = [
  { code: "NY.GDP.MKTP.CD", key: "gdp", label: "GDP (current US$)" },
  { code: "NY.GDP.MKTP.KD.ZG", key: "gdpGrowth", label: "GDP growth (% a year)" },
  { code: "FP.CPI.TOTL.ZG", key: "inflation", label: "Inflation, consumer prices (% a year)" },
  { code: "SL.UEM.TOTL.ZS", key: "unemployment", label: "Unemployment (% of labour force)" },
  { code: "GC.DOD.TOTL.GD.ZS", key: "debt", label: "Central government debt (% of GDP)" },
  { code: "SP.POP.TOTL", key: "population", label: "Population" },
  { code: "MS.MIL.XPND.GD.ZS", key: "military", label: "Military expenditure (% of GDP)" },
] as const;

export interface IndicatorValue {
  key: string;
  label: string;
  value: number;
  year: string;
}
export interface ElectionRow {
  party: string;
  voteShare: number | null;
  seats: number | null;
}
export interface ElectionData {
  date: string;
  rows: ElectionRow[];
}
export interface RealData {
  iso2: string;
  fetchedAt: string;
  indicators: IndicatorValue[];
  elections: ElectionData[];
}

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
export interface RealDataOptions {
  fetch?: Fetch;
  cacheDir?: string;
  now?: number;
  timeoutMs?: number;
}

/** Latest non-empty value of a World Bank indicator response (`mrnev=1`), or null. Also returns the ISO3 code. */
export function parseWorldBank(json: unknown): { value: number; year: string; iso3: string } | null {
  if (!Array.isArray(json) || !Array.isArray(json[1])) return null;
  for (const row of json[1] as Record<string, unknown>[]) {
    if (row && typeof row.value === "number" && Number.isFinite(row.value)) {
      return { value: row.value, year: String(row.date ?? ""), iso3: typeof row.countryiso3code === "string" ? row.countryiso3code : "" };
    }
  }
  return null;
}

/** Minimal RFC 4180 CSV parser (quoted fields, doubled quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** The country's last `count` parliamentary elections from ParlGov's view_election.csv (ISO3 in country_name_short). */
export function parseParlGov(csv: string, iso3: string, count = 2): ElectionData[] {
  const rows = parseCsv(csv);
  const head = rows[0] ?? [];
  const ix = (n: string) => head.indexOf(n);
  const [cI, tI, dI, vI, sI, pI] = [ix("country_name_short"), ix("election_type"), ix("election_date"), ix("vote_share"), ix("seats"), ix("party_name_english")];
  if ([cI, tI, dI, vI, sI, pI].some((i) => i < 0)) return [];
  const byDate = new Map<string, ElectionRow[]>();
  for (const r of rows.slice(1)) {
    if (r[cI] !== iso3 || r[tI] !== "parliament" || !r[dI]) continue;
    const num = (s: string | undefined) => (s !== undefined && s !== "" && Number.isFinite(Number(s)) ? Number(s) : null);
    const list = byDate.get(r[dI]!) ?? [];
    list.push({ party: r[pI] ?? "", voteShare: num(r[vI]), seats: num(r[sI]) });
    byDate.set(r[dI]!, list);
  }
  return [...byDate.keys()]
    .sort()
    .slice(-count)
    .map((date) => ({
      date,
      rows: byDate.get(date)!.filter((x) => x.party).sort((a, b) => (b.voteShare ?? -1) - (a.voteShare ?? -1)).slice(0, 10),
    }));
}

async function readFresh(file: string, now: number): Promise<string | null> {
  try {
    const st = await stat(file);
    if (now - st.mtimeMs > CACHE_TTL_MS) return null;
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

async function writeCache(file: string, content: string) {
  try {
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(`${file}.tmp`, content, "utf8");
    await rename(`${file}.tmp`, file);
  } catch {
    // a cache that cannot be written is not an error
  }
}

async function get(f: Fetch, url: string, timeoutMs: number): Promise<string | null> {
  try {
    const res = await f(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}

/** Never throws. Returns null when the country is unknown or nothing at all could be fetched. */
export async function getRealData(country: string, opts: RealDataOptions = {}): Promise<RealData | null> {
  try {
    const iso2 = isoByName(country);
    if (!iso2 || !opts.cacheDir) return null;
    const now = opts.now ?? Date.now();
    const f = opts.fetch ?? (globalThis.fetch as unknown as Fetch);
    const timeout = opts.timeoutMs ?? FETCH_TIMEOUT_MS;
    const cacheFile = join(opts.cacheDir, `realdata-${iso2}.json`);
    const cached = await readFresh(cacheFile, now);
    if (cached) {
      try {
        return JSON.parse(cached) as RealData;
      } catch {
        // fall through and refetch
      }
    }
    const wb = await Promise.all(
      INDICATORS.map(async (ind) => {
        const body = await get(f, `https://api.worldbank.org/v2/country/${iso2}/indicator/${ind.code}?format=json&mrnev=1`, timeout);
        let parsed: ReturnType<typeof parseWorldBank> = null;
        try {
          parsed = body ? parseWorldBank(JSON.parse(body)) : null;
        } catch {
          parsed = null;
        }
        return { ind, parsed };
      }),
    );
    const indicators = wb.filter((x) => x.parsed).map((x) => ({ key: x.ind.key, label: x.ind.label, value: x.parsed!.value, year: x.parsed!.year }));
    const iso3 = wb.find((x) => x.parsed?.iso3)?.parsed?.iso3 ?? "";
    let elections: ElectionData[] = [];
    if (iso3) {
      const csvFile = join(opts.cacheDir, "parlgov-view_election.csv");
      let csv = await readFresh(csvFile, now);
      if (!csv) {
        csv = await get(f, PARLGOV_URL, timeout);
        if (csv) await writeCache(csvFile, csv);
      }
      if (csv) elections = parseParlGov(csv, iso3);
    }
    if (!indicators.length && !elections.length) return null;
    const data: RealData = { iso2, fetchedAt: new Date(now).toISOString(), indicators, elections };
    await writeCache(cacheFile, JSON.stringify(data));
    return data;
  } catch {
    return null;
  }
}

function fmt(key: string, v: number): string {
  if (key === "gdp") return `${(v / 1e9).toFixed(0)} billion US$`;
  if (key === "population") return `${(v / 1e6).toFixed(1)} million`;
  return v.toFixed(1);
}

/** The text block for the genesis prompt. Empty string when there is nothing. */
export function realDataBlock(d: RealData | null): string {
  if (!d) return "";
  const lines = ["# REAL DATA (use as ground truth)", "Open data fetched for this country (World Bank, CC BY 4.0; ParlGov, CC BY-SA). Anchor the stats, the treasury, the opening narrative and the chronicle on these numbers; do not contradict them."];
  for (const i of d.indicators) lines.push(`- ${i.label}: ${fmt(i.key, i.value)} (${i.year})`);
  for (const e of d.elections) {
    lines.push(`- Parliamentary election ${e.date}: ` + e.rows.map((r) => `${r.party} ${r.voteShare ?? "?"}%${r.seats !== null ? ` (${r.seats} seats)` : ""}`).join("; "));
  }
  return lines.join("\n");
}
