## 2026-12-23 — Race test for deliveries completed, voided and re-scheduled at the same moment

- `scripts/smoke/prove-one-lock-order-real-schema.mjs`: tests today's behaviour on a disposable copy of the database. When two of these actions collide, at most one is turned away, nothing of it is saved, and stock ends exactly right. When both can go through, the one turned away finishes on its retry; a void against scheduling that delivery's follow-up lets only one of the two through.
- Rescued from `claude/lane-c3-completion-lock-order` and changed to check outcomes. The lock-order change it was written for (#2190, closed as not planned) was not carried over. The branch's plan, `docs/plans/2026-11-22-one-lock-order-CONTRACT.md` at `c2eef765d311c231a547bbb636667cb4a6434268`, stays there only.
- Tests and docs only; no app or database change.
