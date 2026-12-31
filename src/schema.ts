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

const DATE = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
const SPAN = ["week", "fortnight", "month", "quarter"] as const;
export const SpanSchema = z.enum(SPAN);
export type Span = z.infer<typeof SpanSchema>;
const SEVERITY = ["minor", "major", "crisis"] as const;
export const SeveritySchema = z.enum(SEVERITY);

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
      iso2: ranged ? z.string().regex(/^([A-Z]{2})?$/) : z.string(),
      score,
      status: RelationStatusSchema,
      office: z.string(),
      notes: z.array(z.string()),
    })
    .strict();
  const Poll = z.object({ party: z.string(), leader: z.string(), pct, isPlayer: z.boolean() }).strict();
  const Election = z
    .object({
      type: z.string(),
      nextDate: ranged ? DATE : z.string(),
      system: z.string(),
      polls: ranged ? z.array(Poll).max(6) : z.array(Poll),
    })
    .strict();
  const ResultRow = z.object({ party: z.string(), pct, isPlayer: z.boolean() }).strict();
  return { Stats, Region, Faction, Character, Relation, Election, ResultRow };
}

const ranged = shapes(true);
const loose = shapes(false);

export const StatsSchema = ranged.Stats;
export const RegionSchema = ranged.Region;
export const FactionSchema = ranged.Faction;
export const CharacterSchema = ranged.Character;
export const RelationSchema = ranged.Relation;
export const ElectionSchema = ranged.Election;
export const PollSchema = ranged.Election.shape.polls.element;
export const ResultRowSchema = ranged.ResultRow;

export const WorldNewsSchema = z
  .object({
    turn: z.number().int(),
    date: z.string(),
    iso2: z.string(),
    country: z.string(),
    headline: z.string(),
    text: z.string(),
    severity: SeveritySchema,
  })
  .strict();

export const LastElectionSchema = z
  .object({ date: DATE, won: z.boolean(), summary: z.string(), results: z.array(ranged.ResultRow) })
  .strict();

/** The four fields every thread has, and the shape genesis returns. */
export const ThreadCoreSchema = z
  .object({
    id: z.string().min(1),
    title: z.string(),
    status: ThreadStatusSchema,
    summary: z.string(),
  })
  .strict();

export const ThreadOriginSchema = z.enum(["player", "world"]);

export const ThreadUpdateEntrySchema = z.object({ turn: z.number().int(), date: z.string(), text: z.string() }).strict();

/** A storyline as stored in the save (spec 006). */
export const ThreadSchema = ThreadCoreSchema.extend({
  origin: ThreadOriginSchema,
  owner: z.string().nullable(),
  nextStep: z.string(),
  updates: z.array(ThreadUpdateEntrySchema),
}).strict();

/** A storyline as the turn reply reports it: the new fields default so a thinner reply still parses. */
export const ThreadReportSchema = ThreadCoreSchema.extend({
  origin: ThreadOriginSchema.default("world"),
  owner: z.string().nullable().default(null),
  nextStep: z.string().default(""),
  update: z.string().default(""),
}).strict();

export const LogEntrySchema = z
  .object({
    turn: z.number().int(),
    date: z.string(),
    kind: z.enum(["turn", "event", "message", "system", "world", "election"]),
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
    kind: z.enum(["question", "review", "brief"]),
    proposedOrders: z.string().nullable(),
    // spec 006: entries sharing an id are one conversation with the advisor
    conversation: z.string(),
  })
  .strict();

export const LoreEntrySchema = z
  .object({ id: z.string(), keys: z.array(z.string()), text: z.string(), turn: z.number().int() })
  .strict();

export const GameOverSchema = z.object({ over: z.boolean(), reason: z.string() }).strict();

export const WorldStateSchema = z
  .object({
    version: z.literal(2),
    id: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    scenarioId: z.string(),
    country: z.string(),
    difficulty: DifficultySchema,
    playerTitle: z.string(),
    turn: z.number().int().min(0),
    date: DATE,
    countryIso2: z.string().regex(/^([A-Z]{2})?$/),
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
    election: ranged.Election,
    lastElection: LastElectionSchema.nullable(),
    worldNews: z.array(WorldNewsSchema),
    lore: z.array(LoreEntrySchema),
    gameOver: GameOverSchema,
  })
  .strict();

// ---------------------------------------------------------------------------
// LLM output schemas (loose numbers, strict objects)
// ---------------------------------------------------------------------------

export const GenesisSchema = z
  .object({
    playerTitle: z.string().min(1),
    countryIso2: z.string(),
    startDate: z.string(),
    termYears: z.number().int(),
    election: loose.Election,
    stats: loose.Stats,
    regions: z.array(loose.Region),
    factions: z.array(loose.Faction),
    cast: z.array(loose.Character),
    relations: z.array(loose.Relation),
    threads: z.array(ThreadCoreSchema),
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
          iso2: z.string().nullable(),
          score: z.number().nullable(),
          status: RelationStatusSchema.nullable(),
          office: z.string().nullable(),
          note: z.string().nullable(),
        })
        .strict(),
    ),
    threadUpdates: z.array(ThreadReportSchema),
    messages: z.array(z.object({ characterId: z.string(), text: z.string() }).strict()),
    loreAdd: z.array(z.object({ keys: z.array(z.string()), text: z.string() }).strict()),
    chronicleAdd: z.string(),
    chronicleRewrite: z.string().nullable(),
    suggestions: z.array(z.string()),
    worldNews: z
      .array(z.object({ iso2: z.string(), country: z.string(), headline: z.string(), text: z.string(), severity: SeveritySchema }).strict()),
    // Only parties whose number moved. leader/isPlayer are null for a party already in the polls.
    pollChanges: z.array(z.object({ party: z.string(), pct: z.number(), leader: z.string().nullable(), isPlayer: z.boolean().nullable() }).strict()),
    electionResult: z
      .object({
        held: z.boolean(),
        won: z.boolean(),
        summary: z.string(),
        results: z.array(loose.ResultRow),
        // the NEW term's election (date, system, fresh polls); only when won, else null
        nextElection: loose.Election.nullable(),
      })
      .strict()
      .nullable(),
    advisorBrief: z.string(),
    diplomaticMessages: z.array(z.object({ iso2: z.string(), text: z.string() }).strict()),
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

export const AdvisorReplySchema = z.object({ answer: z.string().min(1), proposedOrders: z.string().nullable() }).strict();

export const DiplomacyReplySchema = z
  .object({ reply: z.string().min(1), scoreDelta: z.number(), note: z.string().nullable() })
  .strict();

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
    diplomacyGuidance: z.string(),
  })
  .strict();

export type Stats = z.infer<typeof StatsSchema>;
export type Region = z.infer<typeof RegionSchema>;
export type Faction = z.infer<typeof FactionSchema>;
export type Character = z.infer<typeof CharacterSchema>;
export type Relation = z.infer<typeof RelationSchema>;
export type Thread = z.infer<typeof ThreadSchema>;
export type ThreadReport = z.infer<typeof ThreadReportSchema>;
export type LoreEntry = z.infer<typeof LoreEntrySchema>;
export type LogEntry = z.infer<typeof LogEntrySchema>;
export type ChatMessage = z.infer<typeof ChatMessageSchema>;
export type WorldState = z.infer<typeof WorldStateSchema>;
export type Genesis = z.infer<typeof GenesisSchema>;
export type TurnResult = z.infer<typeof TurnResultSchema>;
export type AdvisorEntry = z.infer<typeof AdvisorEntrySchema>;
export type AdvisorReply = z.infer<typeof AdvisorReplySchema>;
export type DiplomacyReply = z.infer<typeof DiplomacyReplySchema>;
export type Election = z.infer<typeof ElectionSchema>;
export type WorldNews = z.infer<typeof WorldNewsSchema>;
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
