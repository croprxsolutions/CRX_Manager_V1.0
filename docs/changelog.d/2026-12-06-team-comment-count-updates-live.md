## 2026-12-06 - Team Board: the comment count updates after a comment is posted or deleted

- Part of #2715 (quick win "refresh the board comment count after a post", `docs/audits/2026-11-26-team-board-followups.md`).

### What changed
- The count on the task card and on the open task's Comments tab only changed after the whole board reloaded, so it stayed wrong after you posted or deleted a comment.
- The comments panel now reports its live count after each successful read, and the board updates that task's count right away. A failed read changes nothing.

### Proof
- Three new tests in `src/components/team/CommentsSection.test.tsx` (count after a post, after a delete, nothing on a failed read); the first two fail on the old code.
- Team component and Team Board tests pass (110); type check and lint are clean.

### Not verified
- Not checked in the browser.
