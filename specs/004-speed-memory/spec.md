# Spec 004: Faster, leaner turns; lorebook memory; plausibility rules; real data

Alex (18 Dec 2026): speed turns up, use no more tokens than needed, and adopt the borrowed ideas
(GM self-check, lorebook memory, real data). Perf playbook: baseline measured first.

## Baseline (real Claude sonnet, Germany save turn 2, fortnight, scratchpad bench.mts)

| Run | Time | Output tokens | Turn JSON chars |
|---|---|---|---|
| 1 | 53.2 s | 9,029 | 10,568 |
| 2 | 56.8 s | 8,482 | 9,683 |
| 3 | 52.6 s | 8,933 | 10,876 |

Input: system 7.1k chars (cached), turn prompt 24.9k chars (uncached, ~6k tokens), schema 4.8k chars.

**Limiter found:** `--json-schema` makes Claude Code run 3 internal turns: the model emits the JSON as
a StructuredOutput tool call (~4.5k tokens) and then writes the same JSON again as the final text
(`result` = 10.9k chars). Output is generated twice. Experiment without `--json-schema` (schema put in
the cached system prompt, JSON parsed from `result`, validated by zod): 33.8 s / 4,478 out and
25.5 s / 3,518 out, 1 internal turn, all 18 keys present.

## Targets

- T-speed: median turn ≤ 25 s (from ~53 s) on the same bench; advisor/diplomacy/chat ≤ 10 s.
- T-tokens: turn output ≤ 2,500 tokens median; turn prompt ≤ 14k chars at turn 2 and bounded at turn 200.
- No loss of play quality: narrative length unchanged per span, all features still work.

## Changes, in order (one per commit, re-measure after each)

1. **Claude provider: no `--json-schema`.** Strict JSON Schema appended to the system prompt
   (system prompt + schema are constant per call type, so they cache). Parse `result` (strip code
   fences, take the outermost {...}), validate with zod. On parse or validation failure: ONE retry
   that sends the validation errors and asks for corrected JSON; second failure → LLMError
   (save unchanged). Codex provider unchanged (its `--output-schema` is native).
2. **Do less output per turn.**
   - `chronicle` → `chronicleAdd`: 1–3 sentences appended. Every 8th turn (and when the stored
     chronicle exceeds 3,000 chars) the prompt asks instead for `chronicleRewrite` (≤ 350 words);
     schema: `chronicleAdd: string`, `chronicleRewrite: string | null`.
   - `election` (full object) → `pollChanges: { party: string; pct: number }[]` (only parties that
     moved; nextDate/type/system unchanged unless an electionResult is held).
   - threadUpdates: only threads that changed; summary ≤ 40 words. suggestions: exactly 3, ≤ 14 words.
   - worldNews: 1–3 for week/fortnight, 2–4 for month/quarter, text ≤ 30 words.
   - events, messages, advisorBrief (≤ 60 words): tighter word caps in guidance.
3. **Lorebook memory (re-implemented idea, no third-party code).**
   - `WorldState.lore: { id: string; keys: string[]; text: string; turn: number }[]` (cap 200, oldest
     low-value dropped first). TurnResult adds `loreAdd: { keys: string[]; text: string }[]` (0–3 per
     turn: durable facts worth remembering later: promises made, secret deals, grudges, scandals,
     numbers that matter). Keys are lowercase names/terms.
   - Prompt assembly: the "trigger text" = player orders + last turn narrative + open thread titles.
     Lore entries whose any key appears in the trigger text (case-insensitive, word boundary) are
     injected, newest first, up to 2,500 chars. Same mechanism for chat/diplomacy/advisor (trigger =
     the message + last lines).
   - Entities get the same treatment: characters, factions, regions and relations mentioned in the
     trigger text (or touched last turn) are sent in full; the rest as one compact line each
     (id, name, key number, status). Character memory notes only for full entries.
4. **Plausibility rules (GM self-check, done in code, no extra LLM call).** Per-turn delta clamps
   scale with span: week ±5, fortnight ±8, month ±12, quarter ±15 (treasury unclamped); relation
   score change per turn ≤ ±20; poll change per party ≤ ±4 per turn (±8 on quarter); drop updates
   to unknown ids (already); drop messages from characters not in the cast; `gameOver` only accepted
   when stability ≤ 10, or an election was lost, or the narrative's resolution is a removal from office
   AND approval ≤ 15 (else ignored and logged as system note). Record every adjustment in a
   `system` log entry "Adjusted by rules: …" so it is visible.
5. **Real data at new game.** `src/realdata.ts`, called once per genesis, cached in
   `data/cache/` (30-day TTL), failures ignored (game still starts):
   - World Bank API (CC BY 4.0, no key): latest value of GDP (current US$), GDP growth, inflation,
     unemployment, central government debt % GDP, population, military expenditure % GDP.
   - ParlGov `view_election.csv` (https://www.parlgov.org/data/parlgov-development_csv-utf-8/view_election.csv,
     CC BY-SA): the country's last 2 parliamentary elections: date, party, vote share, seats.
   Passed to the genesis prompt as "REAL DATA (use as ground truth)". README credits both sources.

## Verify

- Bench after each change (3 runs each, same save/orders), table appended to this spec.
- `npm test` + `npm run typecheck`; new tests for: JSON extraction + one-retry, chronicle add/rewrite,
  pollChanges, lore trigger matching and budget, compact vs full entities, span clamps, gameOver rule,
  realdata parse with fixtures (no network in tests).
- Real smoke: new Germany game (with real data), 2 turns, 1 diplomacy, 1 advisor; all validate.

## Results

Bench: real `ClaudeCliProvider` + real prompts through a transparent `claude` wrapper (usage read from the CLI envelope), Germany save at turn 2, fortnight, sonnet, 3 runs, median. "Prompt" = user prompt chars; "System" = system prompt chars incl. schema (cached). Output tokens summed over all CLI calls of the request (a retry counts).

| After change | Turn secs | Turn out tok | Turn prompt | Turn sys | Advisor secs | Diplomacy secs | Notes |
|---|---|---|---|---|---|---|---|
| 0 baseline | 53.2 | 8,933 | 24,853 | 7,141 | 7.6 | 4.3 | 3 internal turns (schema tool call + repeat) |
| 1 no --json-schema | 34.6 | 4,715 | 24,853 | 12,137 | 8.2 | 4.3 | runs 34.6 / 24.2 / 53.2; run 3 hit the one-retry path (2 calls) |
| 2 lean output | 20.8 | 2,670 | 25,228 | 12,531 | 7.6 | 4.3 | runs 20.8 / 20.2 / 27.6 s; out tokens 2,655 / 2,670 / 3,507 |
| 3 lorebook + compact entities + guidance in cached system | 22.0 | 2,855 | 13,756 | 18,196 | 8.0 | 4.3 | runs 35.2 (retry, 2 calls) / 17.7 / 22.0 s; a further 6-run set: median 18.5 s, 2,338 tok, no retries. Advisor prompt 12,837 (was 18,675), diplomacy 2,594; one advisor run hit the retry. Germany save has no lore yet, so no lore text in these prompts |
| 4 plausibility rules | 18.9 | 2,361 | 13,939 | 18,314 | 8.1 | 4.4 | runs 18.5 / 19.2 / 18.9 s, no retries. The first attempt had the advisor answer in prose (2 of 3 runs retried, 15.7 s): fixed by saying in the system prompt and the last prompt line that the whole reply is the JSON object (prose inside its string fields); the run above is after the fix |
| 5 real data (genesis only; turn path unchanged, entity matching tightened) | 24.5 | 3,159 | 13,371 | 18,314 | 7.9 | 4.4 | runs 18.6 / 38.6 (retry, 2 calls) / 24.5 s. A further 8-run set: median 21.8 s, 2,593 tok, no retries (range 17.2-26.1 s, 2,135-3,398 tok) |

### Summary against the targets (Germany save, turn 2, fortnight, sonnet)

- T-speed: turn 53.2 s -> about 19-24 s median (target 25 s): met. Advisor 7.9 s and diplomacy 4.4 s (target 10 s): met.
- T-tokens, output: 8,933 -> 2.4-2.6k median (target 2,500): at the line, not clearly under; run-to-run spread is wide (2.1k-3.4k) and is mostly narrative length, which the spec forbids shortening. Not optimised further.
- T-tokens, prompt: 24,853 -> 13,371 chars (target 14k): met. A fresh 2-turn Germany game with 4 lore entries is 14.3k. Bounded at turn 200 (test `prompt-size`): chronicle capped at 4,500 chars, lore at 2,500 chars, entities compact.
- The guidance (5.4k chars) moved from the uncached turn prompt into the per-call-type system prompt, which caches. System prompt is now 18.3k chars for turns (cached).
- One validation retry still occurs in roughly 1 turn in 10 (the model's JSON fails zod once); it costs one extra call and is counted in the medians above.

### Real smoke (fresh Germany game, real Claude sonnet, `MANDATE_DATA_DIR` temp, port 4399)

New game with real data 63.5 s (includes the World Bank and ParlGov fetch, cached afterwards in `cache/`); turn 1: 18.8 s; turn 2: 19.7 s; diplomacy (FR): 4.3 s; advisor: 8.0 s. All HTTP 200 and all validated; lore grew 0 -> 2 -> 4 entries; no "Adjusted by rules" entries were needed.
