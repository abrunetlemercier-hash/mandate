# Spec 002: Any world, world creator, advisor

## Intent

Mandate plays one world (lead a nation today). Make it an "everything sim": several built-in
worlds, a creator that turns a few lines of premise into a playable world, and an advisor the
player can consult without spending a turn. All original content; no copied worlds, texts or UI
from any existing product.

## Stories

1. **Pick a world.** The home page lists worlds as cards (title, tagline, turn length). Built-in:
   - *Nation today* (existing): lead a real country, one month per turn.
   - *The Salt Crown*: an original low-fantasy realm; you are the new ruler of a fractious
     coastal kingdom of salt mines and sea lords, one season per turn.
   - *One Life*: live one person's life from birth (or an age you choose), one year per turn;
     family, school, work, love, health, luck.
   - *Red Dust Charter*: governor of a young Mars settlement in 2091 under a corporate charter;
     one month per turn; air, water, power, morale, Earth politics.
   Each world asks for one setup line with its own label (e.g. "Which country?", "Who are you?
   (birthplace, year, family)"), optional for some worlds, plus difficulty.
2. **Create a world.** A form: title, premise (up to 2,000 chars: setting, who I play, what's at
   stake), turn length (day, week, month, season, year), tone (optional, e.g. "grim", "comic").
   It becomes a world card ("custom" badge) I can start any number of games from, and delete.
3. **Every world plays with the same screen.** Meters (named by the world, e.g. Approval,
   Treasury, or Health, Money, Happiness), places on the map, factions, cast, relations,
   storylines, log, chat. Empty sections are hidden (One Life may have no factions).
4. **Advisor.** Each game has an advisor character (named by the world, e.g. "Chief of Staff",
   "your conscience", "the Colony AI"). An "Ask advisor" panel takes a question and returns a
   frank briefing: options, risks, what each faction wants. No turn passes. Past answers stay
   visible in the panel.
5. **Old saves keep working.** Saves made by version 1 load and play.

## Success criteria

- SC1: `GET /api/scenarios` lists the 4 built-ins and any custom worlds.
- SC2: Starting each built-in world with the Claude engine yields a schema-valid world (real run
  for at least Nation today and One Life; fake provider for all in tests).
- SC3: A custom world created from a premise starts and plays a turn (real run, Claude).
- SC4: The advisor answers in under 30 s (Claude, sonnet), and turn and date do not change.
- SC5: A version 1 save file loads, migrates to version 2 and plays a turn (fake provider test,
  with a real v1 fixture).
- SC6: Meter deltas are clamped (percent-like ±15 per turn, values kept in their min..max);
  places/factions/cast updates with unknown ids are ignored, as before.
- SC7: Prompt size stays bounded at turn 200 (existing test updated); advisor history sent to the
  LLM is capped.
- SC8: `npm test` and `npm run typecheck` pass; no real LLM calls in tests.
