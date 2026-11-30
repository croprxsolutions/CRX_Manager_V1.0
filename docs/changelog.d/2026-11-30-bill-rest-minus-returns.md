## 2026-11-30 — A return comes off the unbilled units first; Bill the rest subtracts returns (X9)

- 10 delivered, the invoice lowered to 6 and posted, then 4 brought back: the 4 are the 4 that were never billed. The return is $0 (it closes credited at $0, no credit memo) and, once received, Bill the rest has nothing left to offer (Mason, 26 Nov; Taha, 30 Nov). Before, the 4 were credited against the billed 6 and Bill the rest still offered them, so the grower paid for only 2 of the 6 he kept.
- A return of more than the unbilled units credits only the rest, from the posted invoice line at its billed price (5 back when 4 were unbilled: 1 credited).
- Only received or credited returns come off Bill the rest; a requested or approved one changes nothing until it is received. A cancelled return gives its units back. Returned units come off the newest delivery first. If the rest is billed before the return is received, the return is credited from that bill when it is received.
- A screen that showed the old rest is refused (`UNBILLED_SCOPE_CHANGED`); reload shows the new rest. Whole-order invoices: the order's rest (`order_rest_cents`, #2763) agrees with what Bill the rest drafts.
- Split payers are unchanged (they return only what they were billed). A sales rep may still return only up to what was billed.
- The New Return preview shows units taken off the unbilled ones as "not billed yet: no credit".
- Migration `20270317200000_bill_rest_minus_returns` (not applied; after A2 `20270315170000` and #2763 `20270317100000`). Proof: `node scripts/smoke/prove-bill-rest-minus-returns-real-schema.mjs`.
