# Handoff: Mandate 001

State: specs 001, 002 and 003 (world map, elections, spans, world news, diplomacy, advisor in play, motion) (advisor, map labels) built and verified. Alex wants only the modern nation world: no other worlds, no world creator. Backend (30 tests), front end, README. Claude engine: genesis ~55 s, turn ~20 s, chat ~5 s. Codex engine: turn ~64 s. Both validated against the strict schemas.

Known weak spots / next ideas:
- Turn time with Claude sonnet: ~45-50 s per turn after spec 003 (was ~20 s), genesis ~90 s. If Alex finds it slow: trim the turn schema/prompt or offer haiku.
- Open-source ideas worth taking (research 18 Dec): Concordia (Apache-2.0) GM self-check pass; AI Town (MIT) memory scoring; lorebook-style keyword memory (re-implement, SillyTavern is AGPL); World Bank + ParlGov data for real baselines/election dates.
- Stat deltas only show for turns played in the current browser session (previous stats are not saved).
- Only one scenario (scenarios/nation-today.json). New scenarios are JSON files; the UI has no scenario picker yet.
- Turns are not streamed; the page shows a seconds counter while waiting.
