# 006 plan

## Data
- `Thread` (stored): id, title, status, summary, `origin` "player"|"world", `owner` (cast id | null), `nextStep` (string), `updates` [{turn,date,text}] (cap 8). Genesis keeps the 4-field shape (`ThreadCoreSchema`); `buildWorld` fills origin "world", owner null, nextStep "", updates [].
- Turn reply `threadUpdates[]`: core + origin, owner, nextStep, `update` (one sentence or ""). New fields have zod defaults, so older-shaped replies still parse. Apply: an existing thread keeps its origin; a non-empty `update` is appended to history; `owner` must be a cast id, else the previous owner is kept (null on a new thread).
- `AdvisorEntry` gains `conversation` (string). Briefs use `brief-<turn>`. Migration: old entries get `legacy-<index>`; threads get the defaults above (same schema version 2, like `lore`).
- Request body of `POST /advisor` gains optional `conversation`; `orders` is accepted in question mode too.

## Prompts (bounded, SC-5)
- `openThreads` sent as {id,title,status,summary,origin,owner,nextStep,recent:[last 2 updates "T<n>: text" (<=110 chars)]} for PLAYER threads only (world threads send their summary, no history: needed to hold SC-5 at +10 %; measured +7 % on 10 storylines); status not repeated for open threads; resolved threads unchanged. Empty fields are omitted.
- Turn prompt gains a "Requests made in chat this span" block: cast chat messages stamped with the current turn, last 6, 200 chars each, with character id and name.
- Turn guidance: every open player thread gets an update every turn; world threads only when something happened; multi-span orders or agreed chat requests open a player thread with an owner and a nextStep.
- Advisor prompt: always shows the draft orders; a conversation sends that conversation's exchange (last 8, answers trimmed) and the draft; question/conversation mode says proposedOrders holds only lines to add or changed lines; review stays a full revised draft.

## UI
- "Add to orders" appends (new line, skips lines already present verbatim); review entries also "Replace my draft"; single-level Undo next to the orders box, cleared on the next edit or turn.
- Advisor panel: conversations as threads, newest open, inline "Reply"; "New question" box on top.
- Storylines: player projects first, owner, next step, latest update with "new" badge when update.turn === current turn, `<details>` history.

## Verification
Unit tests (apply, migration, prompts, advisor, size), fake-provider run through HTTP, screenshots.
