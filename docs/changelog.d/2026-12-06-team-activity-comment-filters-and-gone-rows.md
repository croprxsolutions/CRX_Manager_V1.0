## 2026-12-06 - Team Board activity log: filter edited and deleted comments; rows for removed tasks are not clickable

Part of #2715 (quick win "cover edited/deleted comment actions in the global Activity filter and make missing/deleted note rows visibly noninteractive" in `docs/audits/2026-11-26-team-board-followups.md`).

What changed: the Activity Log's action filter now offers "Edited a comment" and "Deleted a comment", which the log already records and shows. A row whose task is no longer on the board looked clickable but did nothing; it is now plain text with the note "No longer on the board", and keyboard users no longer tab to it.

Proof: two new tests in `src/pages/TeamBoard.test.tsx` fail on the old code and pass now. All 99 Team Board tests pass three runs in a row; type check and lint are clean.

Not verified: not tried on staging in a browser.
