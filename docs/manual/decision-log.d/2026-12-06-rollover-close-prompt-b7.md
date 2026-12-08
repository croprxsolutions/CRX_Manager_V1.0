## 2026-12-06 — B7 close prompt: how a rollover closes last season's booking

**Decision (Taha, 2026-12-06):** The B7 close prompt ships together with the rollover keeps-levels fix, as one PR with two migrations (`20270417160000`, `20270417170000`). The design board was approved as drawn.

**Decision (Taha, 2026-12-06):** Closing the rest from a rolled-over booking is refused while the old booking has an open order or a scheduled or in-progress job. This applies only to the new rollover close; ordinary Close short is unchanged.

**Decision (Taha, 2026-12-06):** A booking rolls over again only when every booking made from it, and from those, was deleted and never sent. A draft made by mistake can be deleted and redone. Once a successor was sent, the old booking never rolls over again.

**Decision (Taha, 2026-12-06):** A rolled-over booking can't be sent while a Firm section has no need date, or while a product's copied Firm quantity is more than what is now left on the old booking and the rep hasn't changed it.

- The draw-order gap is closed by taking draws off Firm lines first when rolling over, so the copied Firm remainder is never larger than what is left. Taha approved it on 2026-12-06 ("draw-order: Firm first OK"), in place of a Send refusal. It fits the #2788 rule: draws count for every status, and only an open source carries levels.

**Decision (Taha, 2026-12-08):** The Send check runs only on a rolled-over booking's first Send. A booking that later goes back to sent (accepted, then its order cancelled and the status reverted) is not checked again, because an accepted booking can't be edited and a refused revert would leave it stuck. It may still show the full copied Firm quantity; the close reminder stays on it until the old booking is closed. Alternatives turned down: re-check and refuse (traps the booking), or re-check and warn (new screen text, 3–4h).

**Decision (Taha, 2026-12-08, Sol round 1):** Block rollover chains that skip a Send. A booking rolled over from a booking that is itself an unsent rollover can't be sent until that one is (or, if it was deleted unsent, is redone from the one before it). A deleted draft that was drawn on counts as used, so its source can't roll over again. The first-Send mark is a server-only flag (`quote_rollover_sources.send_checked_at`), not `quotes.sent_at`, which a rep can write. Drafts made before B7 get their copied Firm snapshot backfilled on apply so they are checked too.

**Decision (Taha, 2026-12-08, Sol round 2):** A booking is rolled over once, ever. This replaces the 6 Dec rule that let a never-sent draft be deleted and redone: any booking rolled over from it, deleted or not, refuses a new rollover (`ROLLOVER_ALREADY_ROLLED`), and a mistaken draft is changed instead. Sol round 2 found new HIGHs on the delete-and-redo path for the third round running (the AGENTS.md stop rule); one rollover per booking removes that path. A booking rolled over from an unsent rollover whose parent was then deleted can't be sent; it is deleted.
