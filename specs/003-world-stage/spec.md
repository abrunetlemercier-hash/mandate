# Spec 003: World stage, elections, diplomacy, advisor in play, motion

Feedback from Alex after playing (18 Dec 2026): the game is good, but
- it started a few months before an election, with no way to compete in it;
- not much happens on the world scene, or he can't see it;
- he wants a world map you can read at a glance, like a strategy board game;
- he liked the idea of a diplomacy chat with foreign governments (a list of countries with flag,
  last message and date);
- he wants animation to make it fun;
- he wants to use the advisor directly while playing;
- start just after an election, and set how much time a turn covers so he can get things done.

Still one world only: the modern nation. Original look; no copying another product's UI.

## Stories

1. **Fresh mandate.** A new game starts just after the player won the most recent real election
   (or took office by the country's real mechanism), at the start of the term. The next election
   date follows the country's real constitutional calendar.
2. **Elections.** A panel shows the next election (type, date, countdown) and polls (player's
   party first, 3 to 6 parties or candidates). Polls move every turn with the player's actions.
   In the 6 months before the vote the turn prompt treats it as campaign season. The turn that
   crosses the election date resolves it: an animated results night. Win means a new term and a
   new next-election date. Lose means game over with an epilogue.
3. **Turn length.** Next to End turn: Advance 1 week / 2 weeks / 1 month / 3 months (default
   2 weeks). The game date becomes a day (YYYY-MM-DD) and advances exactly that span; the narrative
   covers that span, with fewer events for short spans.
4. **World map.** A real world map (countries) is the main map. The player's country is
   highlighted; countries with a relation are coloured by status (ally to war); others are neutral
   grey. Wars and crises pulse. This turn's world news shows as pins on their countries. Click a
   country: its relation, recent news about it, and "Open diplomatic channel". Zoom and pan.
   The domestic regions map stays, as a second tab.
5. **World news.** Every turn the world moves on its own: 2 to 5 world news items (other
   countries' elections, wars, deals, coups, disasters, markets), some touching the player and
   most not, shown on the map, in a news ticker and in the log.
6. **Diplomacy.** A Diplomacy panel lists foreign governments (flag, country, last message
   preview, date), newest first, plus "New channel" to pick any country. A channel is a chat with
   that country's government, voiced by its leader's office (e.g. "Office of the German
   Chancellor"), never by name as a real person. It remembers past exchanges, can move the
   relation score, and is free (no turn passes). Foreign governments may also message first
   during a turn.
7. **Advisor in play.** (a) "Review my orders": the advisor critiques the drafted orders before
   the turn is ended. (b) Any advisor answer with concrete proposals has a "Use as orders" button
   that fills the orders box. (c) After every turn the advisor adds a short unprompted brief:
   what changed and what needs attention.
8. **Motion.** The narrative types itself in (click to skip); stat numbers count to their new
   value and flash green or red; the date flips on turn change; toasts slide in for incoming
   messages; map pins pulse and countries fade to new colours; a waiting animation (turning globe)
   with seconds while the LLM works; results night animates the bars. Respects
   prefers-reduced-motion.

## Success criteria

- SC1: New game for "Germany" (real Claude): date is at the start of a term; election.nextDate
  is years ahead; polls present.
- SC2: Turns with each span advance the date exactly (1 week = 7 days, 2 weeks = 14 days,
  1 month and 3 months = calendar months, day clamped to the month's end); unit tests.
- SC3: A turn that crosses election.nextDate makes the prompt demand a result, and applies it
  (fake provider: win gives a new nextDate in the future; loss gives gameOver).
- SC4: Each turn returns 2 to 5 world news items, stored (last 40) and logged.
- SC5: World map renders every country, colours relations by ISO code, highlights the player,
  and shows news pins (browser screenshot with a real save).
- SC6: A diplomatic message returns an in-character government reply, changes the relation
  score within ±10, does not advance time; the panel lists channels newest first.
- SC7: Review, Use as orders and the per-turn advisor brief all work (real Claude smoke for review).
- SC8: v1 saves (YYYY-MM dates, no election, no world news) load, migrate and play.
- SC9: `npm test` and `npm run typecheck` pass; no real LLM calls in tests.
