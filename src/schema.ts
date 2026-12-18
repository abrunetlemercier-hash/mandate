import { z } from "zod";

// ---------------------------------------------------------------------------
// Shapes. Two flavours of every numeric field:
//  - ranged  (WorldState, what we persist and trust)
//  - loose   (what the LLM returns; clamped by apply.ts so odd values never fail a turn)
// Strict-mode compatible for Codex --output-schema: every property required,
// no optionals (use nullable), additionalProperties false (via .strict()).
// ---------------------------------------------------------------------------

const CONTROL = ["government", "contested", "rebel", "foreign"] as const;
const STANCE = ["loyal", "neutral", "opposed", "hostile"] as const;
const RELATION_STATUS = ["ally", "friendly", "neutral", "tense", "hostile", "war"] as const;
const THREAD_STATUS = ["open", "resolved"] as const;
const DIFFICULTY = ["easy", "normal", "hard"] as const;

export const ControlSchema = z.enum(CONTROL);
export const StanceSchema = z.enum(STANCE);
export const RelationStatusSchema = z.enum(RELATION_STATUS);
export const ThreadStatusSchema = z.enum(THREAD_STATUS);
export const DifficultySchema = z.enum(DIFFICULTY);

function shapes(ranged: boolean) {
  const pct = ranged ? z.number().min(0).max(100) : z.number();
  const score = ranged ? z.number().min(-100).max(100) : z.number();
  const coord = pct;
  const Stats = z
    .object({
      approval: pct,
      stability: pct,
      economy: pct,
      security: pct,
      diplomacy: pct,
      treasury: z.number(),
    })
    .strict();
  const Region = z
    .object({
      id: z.string().min(1),
      name: z.string().min(1),
      x: coord,
      y: coord,
      control: ControlSchema,
      unrest: pct,
      note: z.string(),
    })
    .strict();
  const Faction = z
    .object({
      id: z.string().min(1),
      name: z.string().min(1),
      stance: StanceSchema,
      influence: pct,
      agenda: z.string(),
    })
    .strict();
  const Character = z
    .object({
      id: z.string().min(1),
      name: z.string().min(1),
      role: z.string(),
      loyalty: pct,
      mood: z.string(),
      bio: z.string(),
      memory: z.array(z.string()),
    })
    .strict();
  const Relation = z
    .object({
      country: z.string().min(1),
      score,
      status: RelationStatusSchema,
    })
    .strict();
  return { Stats, Region, Faction, Character, Relation };
}

const ranged = shapes(true);
const loose = shapes(false);

export const StatsSchema = ranged.Stats;
export const RegionSchema = ranged.Region;
export const FactionSchema = ranged.Faction;
export const CharacterSchema = ranged.Character;
export const RelationSchema = ranged.Relation;

export const ThreadSchema = z
  .object({
    id: z.string().min(1),
    title: z.string(),
    status: ThreadStatusSchema,
    summary: z.string(),
  })
  .strict();

export const LogEntrySchema = z
  .object({
    turn: z.number().int(),
    date: z.string(),
    kind: z.enum(["turn", "event", "message", "system"]),
    title: z.string(),
    text: z.string(),
  })
  .strict();

export const ChatMessageSchema = z
  .object({
    from: z.enum(["player", "character"]),
    text: z.string(),
    turn: z.number().int(),
  })
  .strict();

export const AdvisorEntrySchema = z
  .object({
    question: z.string(),
    answer: z.string(),
    turn: z.number().int(),
    date: z.string(),
  })
  .strict();

export const GameOverSchema = z.object({ over: z.boolean(), reason: z.string() }).strict();

export const WorldStateSchema = z
  .object({
    version: z.literal(1),
    id: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    scenarioId: z.string(),
    country: z.string(),
    difficulty: DifficultySchema,
    playerTitle: z.string(),
    turn: z.number().int().min(0),
    date: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    stats: ranged.Stats,
    regions: z.array(ranged.Region),
    factions: z.array(ranged.Faction),
    cast: z.array(ranged.Character),
    relations: z.array(ranged.Relation),
    threads: z.array(ThreadSchema),
    chronicle: z.string(),
    log: z.array(LogEntrySchema),
    chats: z.record(z.string(), z.array(ChatMessageSchema)),
    suggestions: z.array(z.string()),
    advisorLog: z.array(AdvisorEntrySchema),
    gameOver: GameOverSchema,
  })
  .strict();

// ---------------------------------------------------------------------------
// LLM output schemas (loose numbers, strict objects)
// ---------------------------------------------------------------------------

export const GenesisSchema = z
  .object({
    playerTitle: z.string().min(1),
    stats: loose.Stats,
    regions: z.array(loose.Region),
    factions: z.array(loose.Faction),
    cast: z.array(loose.Character),
    relations: z.array(loose.Relation),
    threads: z.array(ThreadSchema),
    chronicle: z.string().min(1),
    openingNarrative: z.string().min(1),
    suggestions: z.array(z.string()),
  })
  .strict()
  .refine((g) => g.regions.length >= 6, "genesis needs at least 6 regions")
  .refine((g) => g.factions.length >= 2, "genesis needs at least 2 factions")
  .refine((g) => g.cast.length >= 4, "genesis needs at least 4 cast characters")
  .refine((g) => g.relations.length >= 3, "genesis needs at least 3 foreign relations");

export const TurnResultSchema = z
  .object({
    narrative: z.string().min(1),
    events: z.array(z.object({ title: z.string(), text: z.string() }).strict()),
    statDeltas: z
      .object({
        approval: z.number(),
        stability: z.number(),
        economy: z.number(),
        security: z.number(),
        diplomacy: z.number(),
        treasury: z.number(),
      })
      .strict(),
    regionUpdates: z.array(
      z
        .object({
          id: z.string(),
          control: ControlSchema.nullable(),
          unrest: z.number().nullable(),
          note: z.string().nullable(),
        })
        .strict(),
    ),
    factionUpdates: z.array(
      z
        .object({
          id: z.string(),
          stance: StanceSchema.nullable(),
          influence: z.number().nullable(),
        })
        .strict(),
    ),
    castUpdates: z.array(
      z
        .object({
          id: z.string(),
          loyalty: z.number().nullable(),
          mood: z.string().nullable(),
          memoryNote: z.string().nullable(),
        })
        .strict(),
    ),
    newCharacters: z.array(loose.Character),
    relationUpdates: z.array(
      z
        .object({
          country: z.string(),
          score: z.number().nullable(),
          status: RelationStatusSchema.nullable(),
        })
        .strict(),
    ),
    threadUpdates: z.array(ThreadSchema),
    messages: z.array(z.object({ characterId: z.string(), text: z.string() }).strict()),
    chronicle: z.string(),
    suggestions: z.array(z.string()),
    gameOver: GameOverSchema,
  })
  .strict();

export const ChatReplySchema = z
  .object({
    reply: z.string().min(1),
    memoryNote: z.string().nullable(),
    loyaltyDelta: z.number(),
  })
  .strict();

export const AdvisorReplySchema = z.object({ answer: z.string().min(1) }).strict();

export const SettingsSchema = z
  .object({
    engine: z.enum(["claude", "codex"]),
    claudeModel: z.enum(["sonnet", "opus", "haiku"]),
    codexModel: z.string().max(100).regex(/^[A-Za-z0-9._:\/-]*$/),
  })
  .strict();

export const ScenarioSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    title: z.string(),
    turnLength: z.literal("month"),
    startDate: z.literal("today"),
    brief: z.string(),
    genesisGuidance: z.string(),
    turnGuidance: z.string(),
    chatGuidance: z.string(),
    advisorGuidance: z.string(),
  })
  .strict();

export type Stats = z.infer<typeof StatsSchema>;
export type Region = z.infer<typeof RegionSchema>;
export type Faction = z.infer<typeof FactionSchema>;
export type Character = z.infer<typeof CharacterSchema>;
export type Relation = z.infer<typeof RelationSchema>;
export type Thread = z.infer<typeof ThreadSchema>;
export type LogEntry = z.infer<typeof LogEntrySchema>;
export type ChatMessage = z.infer<typeof ChatMessageSchema>;
export type WorldState = z.infer<typeof WorldStateSchema>;
export type Genesis = z.infer<typeof GenesisSchema>;
export type TurnResult = z.infer<typeof TurnResultSchema>;
export type AdvisorEntry = z.infer<typeof AdvisorEntrySchema>;
export type AdvisorReply = z.infer<typeof AdvisorReplySchema>;
export type ChatReply = z.infer<typeof ChatReplySchema>;
export type Settings = z.infer<typeof SettingsSchema>;
export type Scenario = z.infer<typeof ScenarioSchema>;
export type Difficulty = z.infer<typeof DifficultySchema>;

export const DEFAULT_SETTINGS: Settings = { engine: "claude", claudeModel: "sonnet", codexModel: "" };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function clamp(n: number, lo: number, hi: number): number {
  const v = typeof n === "number" && Number.isFinite(n) ? n : 0;
  return Math.min(hi, Math.max(lo, v));
}

export const clampPct = (n: number) => clamp(n, 0, 100);
export const clampScore = (n: number) => clamp(n, -100, 100);

/**
 * JSON Schema for the CLIs. Guarantees OpenAI strict-mode shape: every object lists all its
 * properties in `required` and sets `additionalProperties: false`. Unsupported keywords that
 * strict mode rejects are dropped (we clamp/validate with zod at the boundary anyway).
 */
export function toStrictJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const raw = z.toJSONSchema(schema, { target: "draft-7", io: "output" }) as Record<string, unknown>;
  const DROP = new Set(["$schema", "minLength", "maxLength", "pattern", "format", "minimum", "maximum", "minItems", "maxItems", "default"]);
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (DROP.has(k)) continue;
        out[k] = k === "properties" ? walkProps(v as Record<string, unknown>) : walk(v);
      }
      if (out.type === "object" && out.properties) {
        out.required = Object.keys(out.properties as object);
        out.additionalProperties = false;
      }
      return out;
    }
    return node;
  };
  const walkProps = (p: Record<string, unknown>) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, walk(v)]));
  return walk(raw) as Record<string, unknown>;
}
