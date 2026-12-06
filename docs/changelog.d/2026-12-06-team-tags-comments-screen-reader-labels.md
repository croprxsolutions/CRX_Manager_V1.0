## 2026-12-06 - Team Board: screen-reader names for tag and comment controls

Part of #2715 (quick win "finish keyboard and screen-reader labels on the bell, tags, comments, and remaining form fields" in `docs/audits/2026-11-26-team-board-followups.md`; the bell already had its label).

What changed: in the tag picker, the remove-tag X now says which tag it removes, each tag in the list says whether it is applied, the new tag box is named, and each colour swatch has a colour name and says which one is picked. In comments, the new comment, reply and edit boxes are named, and the edit and delete buttons say what they act on, including "Press again to delete this comment" on the second step. Nothing changes on screen.

Proof: a new test, `src/components/team/TagsManager.labels.test.tsx`, and a new test in `src/components/team/CommentsSection.test.tsx` both fail on the old code and pass now. All 99 Team Board tests pass; type check and lint are clean.

Not verified: not tried with a real screen reader.
