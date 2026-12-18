import { summarize } from "./claude.ts";
import { LLMError, type GenerateRequest, type LLMProvider } from "./types.ts";

type Responder = unknown | ((req: GenerateRequest<unknown>, call: number) => unknown);

/** Deterministic provider for tests. Output is validated by the caller's schema, like the real ones. */
export class FakeProvider implements LLMProvider {
  name = "fake";
  lastPrompt = "";
  lastSystem = "";
  calls = 0;
  prompts: { schemaName: string; prompt: string }[] = [];
  /** Override the response for a schemaName (value or function). Return a non-object to simulate garbage. */
  overrides: Record<string, Responder> = {};

  constructor(overrides: Record<string, Responder> = {}) {
    this.overrides = overrides;
  }

  async generate<T>(req: GenerateRequest<T>): Promise<T> {
    this.calls += 1;
    this.lastPrompt = req.prompt;
    this.lastSystem = req.system;
    this.prompts.push({ schemaName: req.schemaName, prompt: req.prompt });
    const o = this.overrides[req.schemaName];
    const payload = o === undefined ? defaultFor(req.schemaName, this.calls) : typeof o === "function" ? (o as Function)(req, this.calls) : o;
    const parsed = req.schema.safeParse(payload);
    if (!parsed.success) {
      throw new LLMError(`${req.schemaName} failed validation: ${summarize(parsed.error.issues)}`, JSON.stringify(payload) ?? String(payload));
    }
    return parsed.data;
  }
}

export function fakeGenesis() {
  const regions = Array.from({ length: 10 }, (_, i) => ({
    id: `r${i + 1}`,
    name: `Region ${i + 1}`,
    x: 10 + ((i * 9) % 80),
    y: 10 + ((i * 17) % 80),
    control: "government" as const,
    unrest: 20 + i,
    note: `Note for region ${i + 1}`,
  }));
  const factions = ["Unions", "Industrialists", "Army", "Opposition"].map((name, i) => ({
    id: `f${i + 1}`,
    name,
    stance: "neutral" as const,
    influence: 40 + i * 5,
    agenda: `${name} want their share`,
  }));
  const cast = Array.from({ length: 7 }, (_, i) => ({
    id: `c${i + 1}`,
    name: `Minister ${i + 1}`,
    role: `Role ${i + 1}`,
    loyalty: 50 + i,
    mood: "wary",
    bio: `Bio of minister ${i + 1}`,
    memory: [] as string[],
  }));
  const relations = [
    ["Neighbourland", "BE"],
    ["Bigpower", "US"],
    ["Tradeland", "NL"],
    ["Farland", "JP"],
    ["Oilstate", "NO"],
    ["Smallbloc", "LU"],
    ["Rival", "RU"],
  ].map(([country, iso2], i) => ({
    country: country!,
    iso2: iso2!,
    score: i * 10 - 30,
    status: "neutral" as const,
    office: `Office of the ${country} Government`,
    notes: [] as string[],
  }));
  const threads = [1, 2, 3].map((i) => ({ id: `t${i}`, title: `Storyline ${i}`, status: "open" as const, summary: `Summary ${i}` }));
  return {
    playerTitle: "President of Testland",
    countryIso2: "DE",
    startDate: "2026-12-01",
    termYears: 4,
    election: fakeElection(),
    stats: { approval: 55, stability: 60, economy: 50, security: 65, diplomacy: 45, treasury: 12 },
    regions,
    factions,
    cast,
    relations,
    threads,
    chronicle: "Testland starts its mandate.",
    openingNarrative: "You take office in Testland.",
    suggestions: ["Address the nation", "Meet the cabinet", "Audit the budget"],
  };
}

export function fakeElection(over: Record<string, unknown> = {}) {
  return {
    type: "General election",
    nextDate: "2030-09-01",
    system: "Parliament elected by proportional vote.",
    polls: [
      { party: "Government Party", leader: "Fictional Leader", pct: 36, isPlayer: true },
      { party: "Opposition Party", leader: "Rival Leader", pct: 33, isPlayer: false },
      { party: "Greens", leader: "Green Leader", pct: 15, isPlayer: false },
    ],
    ...over,
  };
}

export function fakeTurn(over: Record<string, unknown> = {}) {
  return {
    narrative: "A quiet month passes in Testland.",
    events: [{ title: "Budget talks", text: "The cabinet argues about the budget." }],
    statDeltas: { approval: 1, stability: 0, economy: 2, security: 0, diplomacy: -1, treasury: -0.5 },
    regionUpdates: [],
    factionUpdates: [],
    castUpdates: [],
    newCharacters: [],
    relationUpdates: [],
    threadUpdates: [],
    messages: [],
    worldNews: [
      { iso2: "FR", country: "France", headline: "Paris reshuffles its cabinet", text: "A government reshuffle follows a budget row.", severity: "minor" },
      { iso2: "US", country: "United States", headline: "Markets wobble on tariff talk", text: "Equities fall two percent in a day.", severity: "major" },
    ],
    loreAdd: [],
    pollChanges: [{ party: "Government Party", pct: 36.5, leader: null, isPlayer: null }],
    electionResult: null,
    advisorBrief: "Approval is steady and the economy is edging up. Watch the budget talks: the unions are restless and the treasury is thin.",
    diplomaticMessages: [],
    chronicleAdd: "Testland continues its mandate.",
    chronicleRewrite: null,
    suggestions: ["Continue", "Reshuffle", "Travel"],
    gameOver: { over: false, reason: "" },
    ...over,
  };
}

function defaultFor(schemaName: string, call: number): unknown {
  if (schemaName === "Genesis") return fakeGenesis();
  if (schemaName === "TurnResult") return fakeTurn();
  if (schemaName === "ChatReply") return { reply: `Reply number ${call}.`, memoryNote: "The president spoke to me.", loyaltyDelta: 1 };
  if (schemaName === "AdvisorReply") return { answer: `Advice number ${call}: **hold** the line.`, proposedOrders: null };
  if (schemaName === "DiplomacyReply") return { reply: `Message ${call} from the office: we take note.`, scoreDelta: 2, note: "The player reached out." };
  return {};
}
