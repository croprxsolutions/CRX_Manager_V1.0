**LOCAL CANDIDATE — NOT APPLIED.** `20270420090000_commission_follows_credited_returns.sql` (SQL sha256: `9b66a8e0ed62bd9fb2690475a170d67f63dc7f851334f38b82fa9172e1ee5e85`). A credited return reduces the rep's commission (Mason, 2026-12-03: "10 ordered, 6 billed, 2 returned → commission on 4", before M16 payouts; KI-13 return part, KI-184). M4's settle takes the base down by the returned share of what was billed, and the profit reports take the commission back in the credit memo's month.

**What it does.**
- `_order_returned_cents_20270420(sale | NULL)`: per sale and credit-memo date, the product cents each posted return credit takes back, measured on the sale's own basis: the posted sale line the credit reverses (A2, `return_credit_source_item_id`) × units credited ÷ that line's units, before tax and discount, and only for lines the P&L counts as billed. A credit's own cents (tax and discount in them) are never used (KI-184's Sol findings).
- `_settle_order_commission_20270306` (re-emitted on staging's body, pinned by md5): base = M4's base × (1 − returned ÷ the larger of billed and booked). Rows it moves carry `commissions.returned_cents` (new, bigint, default 0: what returns took off the row). Paid or batched rows never move (M4). A voided credit memo puts the rows back.
- M4's invoice triggers and line trigger now include `credit_memo`, so a credit memo settles its sale when its lines are inserted (born posted) and when it is voided or deleted.
- `_report_commission_cents_20270203` (Bottom Line P&L, Monthly Summary, Close receipt): earns billed share × (amount + returned_cents) − returned share to date × returned_cents, so the take-back lands in the credit's month and a closed month never moves (M7).
- Backfill: every sale with a credited return is settled once at apply.

**Worked example** (100 gal at $10, cost $6, split 60/40): 60 billed → $240 / $160; 20 returned → $192 / $128 on $320, the P&L earns $160 that month; the other 40 billed → P&L $320. Cancel Remaining after the return: $96 / $64 on $160.

**Not changed:** return, credit and invoice functions; field-job commission; office-typed credit memos with no source line; returns of unbilled units (X9: $0, no memo); payouts (off until M16).

**Known limits:** a row paid or batched before the return keeps its amount, in the rows and in the P&L (taking it back from a paid rep is M16's rule; payouts are off, so no new payout can be made today; Luna r1 HIGH, to Taha). A legacy credit naming no source line takes nothing back. Mixed-margin lines prorate by revenue (Sol r6 H5, accepted).

**Proof:** `scripts/smoke/smoke-commission-follows-returns.sql` (A–L) and `node scripts/smoke/prove-commission-follows-credited-returns-real-schema.mjs` (before fails A–H, J, L; controls I, K pass; autocommit refused; one-message apply with backfill; after passes; eight covering chains unchanged; roles; concurrency: credit vs post both ways, two credits, void vs credit, replays; re-apply refused; reverse restores M4's bodies byte for byte and re-applies).

**Ordering:** after `20270308140000_commission_settles_on_posting` and `20270409110000_return_credit_invoice_line`. Rollback: `scripts/smoke/commission-follows-credited-returns-reverse.sql` as its own reviewed migration.
