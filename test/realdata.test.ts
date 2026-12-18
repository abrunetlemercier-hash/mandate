import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { loadScenario, newGame } from "../src/engine.ts";
import { FakeProvider } from "../src/providers/fake.ts";
import { CACHE_TTL_MS, getRealData, parseCsv, parseParlGov, parseWorldBank, PARLGOV_URL, realDataBlock } from "../src/realdata.ts";

const fx = (n: string) => readFile(join(import.meta.dirname, "fixtures", n), "utf8");
const growth = await fx("worldbank-gdp-growth-de.json");
const csv = await fx("parlgov-excerpt.csv");
const sc = await loadScenario();

/** A fetch that serves fixtures only (no network) and records every URL. */
function fixtureFetch(over: Record<string, () => string | Error> = {}) {
  const urls: string[] = [];
  const f = async (url: string) => {
    urls.push(url);
    const key = Object.keys(over).find((k) => url.includes(k));
    if (key) {
      const r = over[key]!();
      if (r instanceof Error) throw r;
      return { ok: true, status: 200, text: async () => r };
    }
    if (url === PARLGOV_URL) return { ok: true, status: 200, text: async () => csv };
    return { ok: true, status: 200, text: async () => growth };
  };
  return { f, urls };
}

describe("spec 004 change 5: real data", () => {
  it("parseWorldBank takes the latest non-empty value and the ISO3 code; junk gives null", () => {
    assert.deepEqual(parseWorldBank(JSON.parse(growth)), { value: 0.228942151650855, year: "2025", iso3: "DEU" });
    assert.equal(parseWorldBank([{}, [{ value: null }]]), null);
    assert.equal(parseWorldBank("nope"), null);
  });

  it("parseCsv handles quotes, doubled quotes and CRLF", () => {
    assert.deepEqual(parseCsv('a,b\r\n"x,1","he said ""hi"""\r\n'), [["a", "b"], ["x,1", 'he said "hi"']]);
  });

  it("parseParlGov returns the last 2 parliamentary elections of the country, biggest party first", () => {
    const e = parseParlGov(csv, "DEU");
    assert.deepEqual(e.map((x) => x.date), ["2017-09-24", "2021-09-26"]);
    assert.equal(e[1]!.rows[0]!.party, "Social Democratic Party of Germany");
    assert.ok(e[1]!.rows[0]!.voteShare! > 20 && e[1]!.rows[0]!.seats! > 100);
    assert.deepEqual(parseParlGov(csv, "FRA"), []);
    assert.deepEqual(parseParlGov("not,a,csv\n1,2,3", "DEU"), []);
  });

  it("getRealData assembles indicators + elections, caches both, and the second call makes no request", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mandate-rd-"));
    const a = fixtureFetch();
    const d = await getRealData("Germany", { fetch: a.f, cacheDir: dir });
    assert.ok(d && d.iso2 === "DE" && d.indicators.length === 7 && d.elections.length === 2);
    assert.equal(a.urls.filter((u) => u.includes("worldbank")).length, 7);
    assert.equal(a.urls.filter((u) => u === PARLGOV_URL).length, 1);
    assert.deepEqual((await readdir(dir)).sort(), ["parlgov-view_election.csv", "realdata-DE.json"]);
    const b = fixtureFetch();
    assert.deepEqual(await getRealData("Germany", { fetch: b.f, cacheDir: dir }), d);
    assert.equal(b.urls.length, 0);
  });

  it("a stale cache (older than 30 days) is refetched", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mandate-rd-"));
    await getRealData("Germany", { fetch: fixtureFetch().f, cacheDir: dir });
    const old = new Date(Date.now() - CACHE_TTL_MS - 86_400_000);
    for (const n of await readdir(dir)) await utimes(join(dir, n), old, old);
    const c = fixtureFetch();
    await getRealData("Germany", { fetch: c.f, cacheDir: dir });
    assert.ok(c.urls.length > 0);
  });

  it("never throws: network errors, bad JSON, unknown country, no cache dir", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mandate-rd-"));
    const boom = async () => {
      throw new Error("offline");
    };
    assert.equal(await getRealData("Germany", { fetch: boom, cacheDir: dir }), null);
    assert.equal(await getRealData("Testland", { fetch: boom, cacheDir: dir }), null);
    assert.equal(await getRealData("Germany", { fetch: boom }), null);
    const partial = fixtureFetch({ "parlgov.org": () => new Error("timeout"), "NY.GDP.MKTP.CD": () => "{not json" });
    const d = await getRealData("Germany", { fetch: partial.f, cacheDir: await mkdtemp(join(tmpdir(), "mandate-rd-")) });
    assert.ok(d && d.indicators.length === 6 && d.elections.length === 0, "what works is kept");
  });

  it("the block lists the facts; genesis passes it to the prompt and still works with none", async () => {
    const d = await getRealData("Germany", { fetch: fixtureFetch().f, cacheDir: await mkdtemp(join(tmpdir(), "mandate-rd-")) });
    const block = realDataBlock(d);
    assert.match(block, /REAL DATA \(use as ground truth\)/);
    assert.match(block, /GDP growth \(% a year\): 0\.2 \(2025\)/);
    assert.match(block, /Parliamentary election 2021-09-26: Social Democratic Party of Germany/);
    const p = new FakeProvider();
    await newGame(p, sc, { country: "Germany", difficulty: "normal" }, new Date("2026-12-18T00:00:00Z"), block);
    assert.match(p.lastPrompt, /REAL DATA \(use as ground truth\)/);
    const q = new FakeProvider();
    await newGame(q, sc, { country: "Germany", difficulty: "normal" });
    assert.doesNotMatch(q.lastPrompt, /REAL DATA/);
    assert.equal(realDataBlock(null), "");
  });
});
