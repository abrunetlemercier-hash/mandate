import { buildWorld } from "../src/apply.ts";
import { fakeGenesis } from "../src/providers/fake.ts";
import { GenesisSchema, type WorldState } from "../src/schema.ts";

export const UUID = "123e4567-e89b-42d3-a456-426614174000";

export function makeState(over: Partial<WorldState> = {}): WorldState {
  const g = GenesisSchema.parse(fakeGenesis());
  return {
    ...buildWorld(g, { id: UUID, scenarioId: "nation-today", country: "Testland", difficulty: "normal", date: "2026-03-01", now: "2026-03-01T00:00:00.000Z" }),
    ...over,
  };
}

export function deepFreeze<T>(o: T): T {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
}
