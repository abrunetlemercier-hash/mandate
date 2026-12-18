# Plan 002: Advisor and map labels

Base: plan 001 (unchanged rules: strict schemas, pure apply, atomic store, origin checks).

## Data

- `AdvisorEntry = { question: string; answer: string; turn: number; date: string }`.
- `WorldState.advisorLog: AdvisorEntry[]` (keep last 30). Stay at `version: 1`; on load, a save
  without `advisorLog` gets `[]` (do it in store load before parsing, not by loosening the schema).
- LLM schema `AdvisorReply = { answer: string }` (80 to 250 words, markdown allowed).

## Engine and prompts

- `askAdvisor(provider, sc, state, question) -> WorldState` (new object; appends entry; turn/date
  untouched; updatedAt set). Timeout 120 s.
- Advisor prompt: the compact state used for turns (no log, no chats, trimmed memory), the last 5
  advisor entries, the question. Advisor = cast member whose role matches /chief of staff|cabinet|
  adviser|advisor/i, else "your Chief of Staff". Guidance in `scenarios/nation-today.json` as a new
  `advisorGuidance` field: frank, specific, numbers, 2 to 4 options with trade-offs, flags who will
  object, never decides for the player.
- Genesis guidance: place regions roughly where they are geographically, but keep at least ~12
  units between any two regions on the 0..100 map.

## API

`POST /api/saves/:id/advisor { question: 1..2000 }` → WorldState. Shares the per-save busy lock (409).

## Front end

- Advisor panel above Orders: advisor name/role, question input, Ask button, busy overlay
  "Your advisor is thinking… Ns", history newest first, escape-first markdown.
- Map: label de-overlap in app.js (iterative repulsion of label boxes inside the 100x100 viewBox,
  with a thin leader line when a label moves far from its dot).
