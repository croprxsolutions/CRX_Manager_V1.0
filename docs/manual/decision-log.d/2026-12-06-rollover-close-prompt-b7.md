## 2026-12-06 — B7 close prompt: how a rollover closes last season's booking

**Decision (Taha, 2026-12-06):** The B7 close prompt ships together with the rollover keeps-levels fix, as one PR with two migrations (`20270417160000`, `20270417170000`). The design board was approved as drawn.

**Decision (Taha, 2026-12-06):** Closing the rest from a rolled-over booking is refused while the old booking has an open order or a scheduled or in-progress job. This applies only to the new rollover close; ordinary Close short is unchanged.

**Decision (Taha, 2026-12-06):** A booking rolls over again only when every booking made from it, and from those, was deleted and never sent. A draft made by mistake can be deleted and redone. Once a successor was sent, the old booking never rolls over again.

**Decision (Taha, 2026-12-06):** A rolled-over booking can't be sent while a Firm section has no need date, or while a product's copied Firm quantity is more than what is now left on the old booking and the rep hasn't changed it.

- The draw-order gap is closed by taking draws off Firm lines first when rolling over, so the copied Firm remainder is never larger than what is left. Taha approved it on 2026-12-06 ("draw-order: Firm first OK"), in place of a Send refusal. It fits the #2788 rule: draws count for every status, and only an open source carries levels.
