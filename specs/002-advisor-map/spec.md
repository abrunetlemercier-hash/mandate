# Spec 002: Advisor and map labels

Scope cut by Alex (18 Dec 2026): no new worlds, no world creator, no generic world engine. Mandate stays
the modern nation game. This spec adds two things only.

## Stories

1. **Advisor.** In a game, an "Ask advisor" panel takes a question and returns a frank briefing
   from the player's chief of staff (the cast member whose role best matches, else a generic
   "Chief of Staff"): options, risks, what factions and foreign powers want. No turn passes.
   Past answers stay visible in the panel and are saved.
2. **Readable map.** Region labels no longer overlap, and genesis spreads regions out.

## Success criteria

- SC1: Advisor answers in under 30 s (Claude, sonnet); turn and date unchanged; answer saved.
- SC2: Existing saves (without advisor history) load and play.
- SC3: A map with 12 regions crowded in one corner shows no overlapping labels.
- SC4: `npm test` and `npm run typecheck` pass; no real LLM calls in tests.
