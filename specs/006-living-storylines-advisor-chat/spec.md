# 006 — Living storylines and an advisor you can talk to

Requested by Alex, 2026-12-31: "when I open storylines I don't get much feedback until I ask for it ... should the game
be more dynamic on the open projects, requests I made? Also when adding orders from the advisor do not remove the
previous written orders, and let me answer the advisor's answer like a discussion with him, refining the orders."

## Why (realism)
A real head of government is reported to without asking: ministries send progress notes on the leader's priorities,
a delivery unit tracks flagship projects, deadlines slip and someone explains why (often with spin). Today the game
only rewrites a storyline's summary when the model decides it "changed", keeps no history, and never sees what the
player asked ministers in chat, so promises and requests vanish.

## Changes
A. Storylines report on their own
- A1 Projects the player starts are tracked. When orders (or a request agreed in a chat with a cast member) start
  something that takes more than one span, the turn opens a storyline marked as the player's (origin "player"),
  with an owner (the cast member in charge, when there is one).
- A2 Every turn, each open player storyline gets a one-sentence progress update: what moved, what slipped, who is
  blocking, in the owner's spin when relevant. World storylines get an update when something happened to them.
- A3 Each storyline carries a "next step" (what happens next and roughly when).
- A4 The Storylines panel shows: the player's projects first, the latest update with a "new" badge when it is from
  this turn, the next step, the owner, and an expandable history of past updates.
- A5 Requests the player made to cast members in chat since the last turn are given to the turn (bounded), so the
  ministers act on them or explain why not.
B. Advisor orders do not erase the draft
- B1 "Add to orders" on an advisor answer appends its proposed orders to the existing draft (on a new line, skipping
  lines already present); it never deletes what the player wrote.
- B2 A review's proposal is a revised version of the whole draft: offer "Replace my draft" for it, plus "Add to orders".
- B3 Any change to the draft from the advisor can be undone with one click.
C. A conversation with the advisor
- C1 Each advisor answer has "Reply": the player answers, and the follow-up keeps the whole exchange as context
  (a conversation), so the player can push back and refine.
- C2 The advisor always sees the player's current draft orders, so proposals build on them; in a conversation the
  proposal only contains the lines to add or the lines to change, never a silent rewrite of the player's orders.
- C3 The panel shows conversations as threads (question, answer, replies), the newest open; "New question" starts a
  fresh conversation.

## Non-goals
No change to turn pacing, elections, map or diplomacy. No extra model call per turn (all within the existing turn
call and advisor call). Token growth bounded: history kept in the save, only the last 2 updates per storyline sent.

## Success criteria
- SC-1 After a turn with orders that start a reform, the Storylines panel shows a new player project with an owner
  and a next step; one turn later it shows a fresh progress update without the player asking.
- SC-2 A request made in chat to a minister before a turn is acted on or answered in that turn.
- SC-3 With orders already written, "Add to orders" from an advisor answer keeps every original line; Undo restores
  the previous draft exactly.
- SC-4 Replying to an advisor answer sends the earlier exchange as context, and the reply appears in the same thread.
- SC-5 Old saves load (migration), tests pass, typecheck clean; the prompt for a turn stays within +10 % of its
  current size on a save with 10 storylines.
