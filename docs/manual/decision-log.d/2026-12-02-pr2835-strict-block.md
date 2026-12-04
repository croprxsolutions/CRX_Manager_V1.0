## 2026-12-02 — #2835: strict block on undoing a receipt or return after a split

**Decision (Mason, 2026-12-02):** "Strict block for #2835" (merge-captain chat, about 09:25 Central), choosing strict block over warn-don't-block after Sol round 5.
**Why:** Sol round 5 showed that netting splits out against splits back lets an earlier inbound split hide a later outbound one, so a reversal silently takes stock off the wrong product.
**What this forbids/implies:** once any stock has been split out of a product after a receipt or received return came in, reversing that receipt or cancelling that return is refused (`STOCK_SPLIT_REVERSE_BLOCKED`); splitting back does not lift it. Staff correct the stock with a stock adjustment, or ask an admin. A Sol round 6 on #2835 needs its own OK from Mason.
