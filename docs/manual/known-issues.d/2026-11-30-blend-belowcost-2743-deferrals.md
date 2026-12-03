## 2026-11-30 — Blend-ticket below-cost approval (#2743): three follow-ups from the Sol review

**Severity:** MED. **Area:** invoices / below-cost approval. **Status:** OPEN. **Owner:** Taha (parked by Mason 2026-12-01). **Tracked:** #2743.

Why this is Taha's lane: all three items need shared below-cost or invoice-save code that chemical-sale invoices and quotes also use.

Found by the Sol review of the #2743 change and left for later. None lets a below-cost line save without an admin's reason.

1. **Grower split swapped while the approval window is open.** The approval is bound to the lines' product, price,
   cost and quantity, not to which grower each line bills. If one person approves a 60/40 field split and someone else
   changes it to 40/60 before the click, the amounts per grower differ but the list looks the same, so the save goes
   through without asking again. The window also does not name the grower beside each line. This is how the shared
   below-cost list (#2617) works for every screen, not only blend tickets.
   Taha's lane: the fix is in shared `_enforce_below_cost_line` / `_raise_below_cost_reason_list`.
2. **Editing a draft blend invoice with an approved below-cost line asks again.** Saving the draft rebuilds its lines,
   and the below-cost check treats a rebuilt blend line as new. An admin is asked to approve again; a sales rep who
   only edits the notes is told an admin is needed. Reported by Sol from the code; not reproduced on screen yet.
   Taha's lane: the re-approval lives in shared `save_invoice`, which deletes and re-inserts lines, so `_enforce_below_cost_line` judges blend lines as new.
3. **One-cent difference in the logged shortfall.** For a part unit priced a cent under cost, the invoice can book the
   same rounded amount for price and cost while the approval log records a one-cent loss. The log rounds the
   difference, the invoice rounds each side. Display only; no money is billed differently.
   Taha's lane: the rounding is in shared `_enforce_below_cost_line` / `_raise_below_cost_reason_list`.
