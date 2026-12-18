import assert from "node:assert/strict";
import { mkdtemp, readdir, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { BadIdError, Store } from "../src/store.ts";
import { makeState, UUID } from "./helpers.ts";

const fresh = async () => {
  const s = new Store(await mkdtemp(join(tmpdir(), "mandate-store-")));
  await s.init();
  return s;
};

describe("store", () => {
  it("SC6: put/get round-trips and leaves no .tmp file behind (atomic write)", async () => {
    const s = await fresh();
    const st = makeState();
    await s.put(st);
    assert.deepEqual(await s.get(UUID), st);
    assert.deepEqual((await readdir(s.saves)).sort(), [`${UUID}.json`]);
    await s.put({ ...st, turn: 3 });
    assert.equal((await s.get(UUID))!.turn, 3);
    assert.deepEqual((await readdir(s.saves)).sort(), [`${UUID}.json`]);
  });

  it("lists newest first and skips junk files", async () => {
    const s = await fresh();
    const other = "223e4567-e89b-42d3-a456-426614174000";
    await s.put(makeState({ updatedAt: "2026-01-01T00:00:00.000Z" }));
    await s.put(makeState({ id: other, updatedAt: "2026-02-01T00:00:00.000Z", country: "Otherland" }));
    await writeFile(join(s.saves, "garbage.json"), "{}");
    await writeFile(join(s.saves, `323e4567-e89b-42d3-a456-426614174000.json`), "{not json");
    const list = await s.list();
    assert.deepEqual(list.map((x) => x.id), [other, UUID]);
    assert.equal(list[0]!.country, "Otherland");
    assert.deepEqual(Object.keys(list[0]!).sort(), ["country", "date", "id", "playerTitle", "turn", "updatedAt"]);
  });

  it("delete removes the file; second delete reports false; unknown get is null", async () => {
    const s = await fresh();
    await s.put(makeState());
    assert.equal(await s.delete(UUID), true);
    assert.equal(await s.delete(UUID), false);
    assert.equal(await s.get(UUID), null);
    assert.deepEqual(await s.list(), []);
  });

  it("rejects non-UUID ids before touching disk (no traversal)", async () => {
    const s = await fresh();
    for (const bad of ["../x", "..", "a/b", "", "123", `${UUID}/../x`, "123e4567-e89b-42d3-a456-42661417400g"]) {
      await assert.rejects(s.get(bad), BadIdError);
      await assert.rejects(s.delete(bad), BadIdError);
    }
    await assert.rejects(s.put(makeState({ id: "../evil" })), BadIdError);
  });

  it("refuses to persist an invalid state", async () => {
    const s = await fresh();
    await assert.rejects(s.put(makeState({ date: "soon" })));
    assert.deepEqual(await s.list(), []);
  });

  it("settings default, persist, validate", async () => {
    const s = await fresh();
    assert.deepEqual(await s.getSettings(), { engine: "claude", claudeModel: "sonnet", codexModel: "" });
    await s.putSettings({ engine: "codex", claudeModel: "haiku", codexModel: "gpt-5" });
    assert.equal((await new Store(s.dir).getSettings()).engine, "codex");
    await assert.rejects(s.putSettings({ engine: "x" as any, claudeModel: "haiku", codexModel: "" }));
    await mkdir(s.dir, { recursive: true });
    await writeFile(s.settingsFile, "garbage");
    assert.equal((await s.getSettings()).engine, "claude");
  });
});
