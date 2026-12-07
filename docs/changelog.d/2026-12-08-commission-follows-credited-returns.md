## 2026-12-08 — A credited return reduces the rep's commission (KI-13 return part, KI-184)

- Mason, 3 Dec: "10 ordered, 6 billed, 2 returned → commission on 4". When a return is credited, the sale's pending commission rows drop by the returned share of the booked sale (returned units at the booked price over the booked total): 100 gal at $10, cost $6, split 60/40, 60 billed and 20 returned → $192 / $128 (was $240 / $160).
- The returned share is the credited units at the booked price over the booked total, taken from the invoice line the credit reverses, so a credit's tax or discount never touches commission and billing more later never changes an earlier return.
- Voiding the credit memo puts the commission back. Cancel Remaining, partial returns, a return after payment, a standing discount (M4) and a Bill Split payer's return all follow the same rule. Returns of units never billed (X9) change nothing.
- Bottom Line P&L, Monthly Summary and the Close receipt take the commission back in the credit memo's month, for paid rows too; a closed month's figure never moves (the apply stops if a return credit is dated in a closed month).
- Each commission row now shows what returns took off it (`returned_cents`).
- Not covered: a row already paid or batched keeps its amount (payouts are off until M16, which owns recovering it from the rep).
- Migration `20270420090000_commission_follows_credited_returns` (not applied). Proof: `node scripts/smoke/prove-commission-follows-credited-returns-real-schema.mjs`.
