import { cleanIso, isoByName } from "./countries.ts";
import { addMonths } from "./dates.ts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Bring any stored save up to the current schema version. Pure; never touches the disk, so an
 * unreadable save is left exactly as it was. Unknown shapes are returned untouched for the
 * schema to reject.
 */
export function migrate(raw: unknown): unknown {
  if (!isObj(raw)) return raw;
  let data: Obj = { ...raw };
  // saves made before the advisor existed
  if (data.version === 1 && !("advisorLog" in data)) data.advisorLog = [];
  if (data.version === 1) data = v1ToV2(data);
  // spec 004: the lorebook (additive, same schema version)
  if (data.version === 2 && !("lore" in data)) data.lore = [];
  if (data.version === 2) data = withStorylineFields(data);
  return data;
}

/** spec 006 (additive, same schema version): thread fields and advisor conversations. */
function withStorylineFields(d: Obj): Obj {
  const out = { ...d };
  if (Array.isArray(d.threads)) {
    out.threads = d.threads.map((t) =>
      isObj(t) ? { origin: "world", owner: null, nextStep: "", updates: [], ...t } : t,
    );
  }
  if (Array.isArray(d.advisorLog)) {
    out.advisorLog = d.advisorLog.map((e, i) => (isObj(e) && !("conversation" in e) ? { ...e, conversation: `legacy-${i}` } : e));
  }
  return out;
}

function v1ToV2(d: Obj): Obj {
  const month = typeof d.date === "string" ? d.date : "";
  const date = /^\d{4}-\d{2}$/.test(month) ? `${month}-01` : month;
  const country = typeof d.country === "string" ? d.country : "";
  const relations = Array.isArray(d.relations)
    ? d.relations.map((r) => {
        if (!isObj(r)) return r;
        const name = typeof r.country === "string" ? r.country : "";
        return { ...r, iso2: isoByName(name), office: `Government of ${name}`, notes: [] };
      })
    : d.relations;
  const advisorLog = Array.isArray(d.advisorLog)
    ? d.advisorLog.map((e) => (isObj(e) ? { ...e, kind: "question", proposedOrders: null } : e))
    : d.advisorLog;
  return {
    ...d,
    version: 2,
    date,
    countryIso2: cleanIso(isoByName(country)),
    relations,
    advisorLog,
    election: { type: "Next national election", nextDate: /^\d{4}-\d{2}-\d{2}$/.test(date) ? addMonths(date, 24) : date, system: "", polls: [] },
    lastElection: null,
    worldNews: [],
  };
}
