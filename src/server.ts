import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z, ZodError } from "zod";
import { JobConflictError, LoginCodeSchema, NoSignInError, defaultSpawner, makeEngineDetector, makeInstaller, testEngine, type Probe, type Spawner, type StatusProbe } from "./engines.ts";
import { GameError, askAdvisor, loadScenario, newGame, playTurn, sendDiplomacy, sendMessage } from "./engine.ts";
import { LLMError } from "./providers/types.ts";
import type { LLMProvider } from "./providers/types.ts";
import { makeProvider } from "./providers/index.ts";
import { getRealData, realDataBlock } from "./realdata.ts";
import type { WorldState } from "./schema.ts";
import { DifficultySchema, SettingsSchema, SpanSchema, type Settings } from "./schema.ts";
import { BadIdError, Store } from "./store.ts";

const HOST = "127.0.0.1";
const BODY_LIMIT = 64 * 1024;
const PUBLIC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "public");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const NewGameBody = z.object({ country: z.string().trim().min(1).max(60), difficulty: DifficultySchema }).strict();
const TurnBody = z.object({ orders: z.string().max(4000), span: SpanSchema.default("fortnight") }).strict();
const AdvisorBody = z
  .object({
    question: z.string().trim().max(2000).default(""),
    mode: z.enum(["question", "review"]).default("question"),
    orders: z.string().max(4000).default(""),
    conversation: z.string().max(80).regex(/^[A-Za-z0-9_-]+$/).optional(),
  })
  .strict();
const DiplomacyBody = z.object({ iso2: z.string().regex(/^[A-Z]{2}$/), text: z.string().trim().min(1).max(2000) }).strict();
const EngineTestBody = z.object({ engine: z.enum(["claude", "codex"]) }).strict();
const LoginCodeBody = z.object({ engine: z.enum(["claude", "codex"]), code: LoginCodeSchema }).strict();
const ChatBody = z.object({ characterId: z.string().min(1).max(100), text: z.string().trim().min(1).max(2000) }).strict();

function send(res: ServerResponse, status: number, body: unknown) {
  const data = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "content-length": Buffer.byteLength(data) });
  res.end(data);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > BODY_LIMIT) throw new HttpError(413, "request body too large (64 KB max)");
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "body is not valid JSON");
  }
}

function parseBody<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new HttpError(400, `invalid request: ${i?.path.join(".") || "body"}: ${i?.message}`);
  }
  return r.data;
}

export interface ServerOptions {
  store?: Store;
  /** Test hook: use this provider instead of the one chosen in settings. */
  provider?: (s: Settings) => LLMProvider;
  /** Test hook: replaces the World Bank / ParlGov fetch. Returns the REAL DATA prompt block ('' for none). */
  realData?: (country: string) => Promise<string>;
  /** Test hook: replaces `<bin> --version` for the engine check (returns the raw output, or null if not installed). */
  probe?: Probe;
  /** Test hook: replaces the sign-in status command (true/false, or null when it could not run). */
  statusProbe?: StatusProbe;
  /** Test hook: replaces the process spawner used by the one-click install and sign-in. */
  spawner?: Spawner;
  /** Test hook: clock for the 30 s engine-check cache. */
  now?: () => number;
}

export function createApp(opts: ServerOptions = {}): { server: Server; store: Store; killJobs: () => void } {
  const store = opts.store ?? new Store();
  const providerFor = opts.provider ?? makeProvider;
  const busy = new Set<string>();
  const detectEngines = makeEngineDetector(opts.probe, opts.now, opts.statusProbe);
  const installer = makeInstaller(opts.spawner ?? defaultSpawner, detectEngines);

  async function api(req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams) {
    const method = req.method ?? "GET";
    if (path === "/api/engines") {
      if (method !== "GET") throw new HttpError(405, "method not allowed");
      const list = await detectEngines(query.get("fresh") === "1");
      return send(res, 200, list.map((e) => ({ ...e, job: installer.job(e.id) })));
    }
    if (path === "/api/engines/login-code") {
      if (method !== "POST") throw new HttpError(405, "method not allowed");
      const body = parseBody(LoginCodeBody, await readJson(req));
      try {
        installer.sendCode(body.engine, body.code);
      } catch (e) {
        if (e instanceof NoSignInError) throw new HttpError(409, "no sign-in is waiting for a code");
        throw e;
      }
      return send(res, 200, { ok: true });
    }
    if (path === "/api/engines/install") {
      if (method !== "POST") throw new HttpError(405, "method not allowed");
      const body = parseBody(EngineTestBody, await readJson(req));
      try {
        installer.start(body.engine);
      } catch (e) {
        if (e instanceof JobConflictError) throw new HttpError(409, "this engine is already being set up");
        throw e;
      }
      return send(res, 200, { ok: true });
    }
    if (path === "/api/engines/test") {
      if (method !== "POST") throw new HttpError(405, "method not allowed");
      const body = parseBody(EngineTestBody, await readJson(req));
      return send(res, 200, await testEngine(body.engine, providerFor));
    }
    if (path === "/api/settings") {
      if (method === "GET") return send(res, 200, await store.getSettings());
      if (method === "PUT") return send(res, 200, await store.putSettings(parseBody(SettingsSchema, await readJson(req))));
      throw new HttpError(405, "method not allowed");
    }
    if (path === "/api/saves") {
      if (method === "GET") return send(res, 200, await store.list());
      if (method === "POST") {
        const body = parseBody(NewGameBody, await readJson(req));
        const sc = await loadScenario();
        const real = opts.realData ? await opts.realData(body.country) : realDataBlock(await getRealData(body.country, { cacheDir: join(store.dir, "cache") }));
        const state = await newGame(providerFor(await store.getSettings()), sc, body, new Date(), real);
        await store.put(state);
        return send(res, 200, state);
      }
      throw new HttpError(405, "method not allowed");
    }
    const m = /^\/api\/saves\/([^/]+)(?:\/(turn|chat|advisor|diplomacy))?$/.exec(path);
    if (!m) throw new HttpError(404, "not found");
    const id = m[1]!;
    const action = m[2];
    if (!action) {
      if (method === "GET") {
        const s = await store.get(id);
        if (!s) throw new HttpError(404, "save not found");
        return send(res, 200, s);
      }
      if (method === "DELETE") {
        if (busy.has(id)) throw new HttpError(409, "this save is busy with a request");
        if (!(await store.delete(id))) throw new HttpError(404, "save not found");
        return send(res, 200, { ok: true });
      }
      throw new HttpError(405, "method not allowed");
    }
    if (method !== "POST") throw new HttpError(405, "method not allowed");
    const raw = await readJson(req);
    const body =
      action === "turn"
        ? parseBody(TurnBody, raw)
        : action === "advisor"
          ? parseBody(AdvisorBody, raw)
          : action === "diplomacy"
            ? parseBody(DiplomacyBody, raw)
            : parseBody(ChatBody, raw);
    if (busy.has(id)) throw new HttpError(409, "this save is busy with another request");
    busy.add(id);
    try {
      const state = await store.get(id);
      if (!state) throw new HttpError(404, "save not found");
      const sc = await loadScenario(state.scenarioId);
      const provider = providerFor(await store.getSettings());
      // engine returns a new state; the save is only replaced after success (SC4)
      let next: WorldState;
      if (action === "turn") {
        const b = body as z.infer<typeof TurnBody>;
        next = await playTurn(provider, sc, state, b.orders, b.span);
      } else if (action === "advisor") {
        const b = body as z.infer<typeof AdvisorBody>;
        next = await askAdvisor(provider, sc, state, b.question, b.mode, b.orders, b.conversation);
      } else if (action === "diplomacy") {
        const b = body as z.infer<typeof DiplomacyBody>;
        next = await sendDiplomacy(provider, sc, state, b.iso2, b.text);
      } else {
        const b = body as z.infer<typeof ChatBody>;
        next = await sendMessage(provider, sc, state, b.characterId, b.text);
      }
      await store.put(next);
      return send(res, 200, next);
    } finally {
      busy.delete(id);
    }
  }

  async function serveStatic(res: ServerResponse, path: string) {
    let rel: string;
    try {
      rel = decodeURIComponent(path);
    } catch {
      throw new HttpError(400, "bad path");
    }
    if (rel.includes("\0")) throw new HttpError(400, "bad path");
    if (rel === "/" || rel === "") rel = "/index.html";
    const file = resolve(PUBLIC_DIR, "." + rel);
    if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + sep)) throw new HttpError(404, "not found");
    try {
      const st = await stat(file);
      if (!st.isFile()) throw new Error("not a file");
      const data = await readFile(file);
      res.writeHead(200, {
        "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream",
        "cache-control": "no-cache",
        "content-length": data.length,
      });
      res.end(data);
    } catch {
      throw new HttpError(404, "not found");
    }
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const method = req.method ?? "GET";
      // DNS-rebinding and cross-site protection: only loopback hosts, and mutating calls only from our own origin.
      const host = (req.headers.host ?? "").replace(/:\d+$/, "");
      if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") throw new HttpError(403, "forbidden host");
      if (method !== "GET" && method !== "HEAD") {
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, "cross-origin request refused");
      }
      if (url.pathname.startsWith("/api/")) return await api(req, res, url.pathname, url.searchParams);
      if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method not allowed");
      return await serveStatic(res, url.pathname);
    } catch (e) {
      const { status, message } = describe(e);
      if (!res.headersSent) send(res, status, { error: message });
      else res.end();
    }
  });
  server.on("close", () => installer.killAll());
  return { server, store, killJobs: () => installer.killAll() };
}

function describe(e: unknown): { status: number; message: string } {
  if (e instanceof HttpError) return { status: e.status, message: e.message };
  if (e instanceof GameError) return { status: e.status, message: e.message };
  if (e instanceof BadIdError) return { status: 400, message: e.message };
  if (e instanceof LLMError) return { status: 502, message: `The model did not return a usable result (your save is unchanged): ${e.message}` };
  if (e instanceof ZodError) return { status: 500, message: `internal validation error: ${e.issues[0]?.message}` };
  console.error(e);
  return { status: 500, message: "internal error" };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT) || 4317;
  const { server, store, killJobs } = createApp();
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { killJobs(); process.exit(0); });
  if (process.env.MANDATE_APP) {
    // Desktop app: our parent holds stdin open; if it dies without stopping us, stop.
    process.stdin.on("close", () => { killJobs(); process.exit(0); });
    process.stdin.resume();
  }
  await store.init();
  server.requestTimeout = 0; // LLM calls are slow; the providers enforce their own timeouts
  server.listen(port, HOST, () => console.log(`Mandate listening on http://${HOST}:${port}`));
}
