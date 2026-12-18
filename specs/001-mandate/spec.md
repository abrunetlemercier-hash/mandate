# Spec 001: Mandate, a local LLM grand-strategy sim

## Intent

Alex enjoys LLM-driven world sims but pays per turn in tokens on hosted sites. Mandate is an
original, local game in that genre: the player leads a real nation of today, one month per turn,
and every turn is played by an LLM through the CLI Alex already pays for (Claude Code `claude -p`
on his Claude subscription, or `codex exec` on his ChatGPT subscription). No API keys, no per-turn
cost beyond the subscription's own usage limits. It runs on his Mac only.

Non-goals: hosting, accounts, multiplayer, a marketplace of worlds, copying any existing product's
name, art or UI, reusing subscription OAuth tokens outside the official CLIs.

## Users and stories

1. **New game.** I pick a country (free text, e.g. "France") and a difficulty, and the game
   generates the starting world: my nation's stats, 8 to 14 regions, 3 to 6 domestic factions,
   6 to 10 cast characters (ministers, generals, rivals, journalists), 6 to 10 foreign relations
   and 2 to 4 open storylines, all grounded in that country's present-day situation.
2. **Play a turn.** I write orders in free text (or click one of the suggested actions) and
   press "End turn". The game advances one month and shows: a narrative of what happened,
   events, stat changes with deltas, region and relation changes, and messages from the cast.
3. **Talk to the cast.** I message any cast member (advisor questions included). They answer in
   character, remember the exchange, and time does not advance.
4. **See the world.** The page shows nation stats, a schematic regions map coloured by unrest
   and control, factions, cast with loyalty, foreign relations, open storylines and the event log.
5. **Saves.** Games save after every turn and every message. I can list, continue and delete
   saves. A save survives a server restart.
6. **Engine choice.** In settings I pick the engine (Claude or Codex) and the model
   (Claude: sonnet default, opus, haiku; Codex: the CLI's default or a model name I type).
7. **Long games.** The game stays playable after 200 turns: the prompt sent each turn stays
   about the same size because history is kept as a rolling chronicle, not the full log.

## Success criteria

- SC1: `npm start` serves the game on http://127.0.0.1:4317, bound to loopback only.
- SC2: A new game for "France" with the Claude engine produces a valid world (schema-checked) in
  under 90 s.
- SC3: A turn with free-text orders returns a narrative and applies stat deltas; all stats
  stay in range (0 to 100, treasury unbounded) whatever the LLM returns.
- SC4: Malformed LLM output never corrupts a save: the turn fails with a readable error and
  the save is unchanged.
- SC5: A cast message returns an in-character reply and does not change the date or turn.
- SC6: Saves list, load and delete; files are written atomically.
- SC7: The prompt for turn 200 is within 1.5x the size of the prompt for turn 5 (fake provider test).
- SC8: Switching the engine to Codex plays a turn.
- SC9: `npm test` passes with no LLM calls (fake provider).
