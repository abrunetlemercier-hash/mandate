import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_SETTINGS, SettingsSchema, WorldStateSchema, type Settings, type WorldState } from "./schema.ts";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class BadIdError extends Error {
  constructor(id: string) {
    super(`invalid save id: ${id.slice(0, 40)}`);
    this.name = "BadIdError";
  }
}

export interface SaveSummary {
  id: string;
  country: string;
  playerTitle: string;
  turn: number;
  date: string;
  updatedAt: string;
}

export function defaultDataDir(): string {
  if (process.env.MANDATE_DATA_DIR) return resolve(process.env.MANDATE_DATA_DIR);
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "data");
}

async function writeAtomic(file: string, content: string) {
  const tmp = `${file}.tmp`;
  await writeFile(tmp, content, "utf8");
  await rename(tmp, file);
}

export class Store {
  readonly saves: string;
  readonly settingsFile: string;

  constructor(readonly dir: string = defaultDataDir()) {
    this.saves = join(dir, "saves");
    this.settingsFile = join(dir, "settings.json");
  }

  async init() {
    await mkdir(this.saves, { recursive: true });
    await mkdir(join(this.dir, "llm-cwd"), { recursive: true });
  }

  private path(id: string): string {
    if (!UUID_RE.test(id)) throw new BadIdError(id);
    return join(this.saves, `${id}.json`);
  }

  async put(state: WorldState): Promise<void> {
    const file = this.path(state.id);
    WorldStateSchema.parse(state); // never persist something we could not load back
    await this.init();
    await writeAtomic(file, JSON.stringify(state));
  }

  async get(id: string): Promise<WorldState | null> {
    const file = this.path(id);
    let raw: string;
    try {
      raw = await readFile(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    const data = JSON.parse(raw);
    // saves made before the advisor existed: backfill rather than loosen the schema
    if (data && typeof data === "object" && !Array.isArray(data) && !("advisorLog" in data)) data.advisorLog = [];
    return WorldStateSchema.parse(data);
  }

  async delete(id: string): Promise<boolean> {
    const file = this.path(id);
    try {
      await readFile(file);
    } catch {
      return false;
    }
    await rm(file, { force: true });
    return true;
  }

  async list(): Promise<SaveSummary[]> {
    let names: string[];
    try {
      names = await readdir(this.saves);
    } catch {
      return [];
    }
    const out: SaveSummary[] = [];
    for (const n of names) {
      if (!n.endsWith(".json")) continue;
      const id = n.slice(0, -5);
      if (!UUID_RE.test(id)) continue;
      try {
        const s = await this.get(id);
        if (s) out.push({ id: s.id, country: s.country, playerTitle: s.playerTitle, turn: s.turn, date: s.date, updatedAt: s.updatedAt });
      } catch {
        // unreadable or foreign file: skip, never crash the list
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getSettings(): Promise<Settings> {
    try {
      const parsed = SettingsSchema.safeParse(JSON.parse(await readFile(this.settingsFile, "utf8")));
      return parsed.success ? parsed.data : { ...DEFAULT_SETTINGS };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  async putSettings(s: Settings): Promise<Settings> {
    const valid = SettingsSchema.parse(s);
    await mkdir(this.dir, { recursive: true });
    await writeAtomic(this.settingsFile, JSON.stringify(valid, null, 2));
    return valid;
  }
}
