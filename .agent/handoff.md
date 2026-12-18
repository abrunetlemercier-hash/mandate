# Handoff: Mandate 001

State: spec 001 built and verified. Backend (30 tests), front end, README. Claude engine: genesis ~55 s, turn ~20 s, chat ~5 s. Codex engine: turn ~64 s. Both validated against the strict schemas.

Known weak spots / next ideas:
- Regions map: LLM-placed x,y points crowd and labels overlap (e.g. Canadian prairies). Fix: collision nudge in app.js, or ask genesis for spread-out coordinates.
- Stat deltas only show for turns played in the current browser session (previous stats are not saved).
- Only one scenario (scenarios/nation-today.json). New scenarios are JSON files; the UI has no scenario picker yet.
- Turns are not streamed; the page shows a seconds counter while waiting.
