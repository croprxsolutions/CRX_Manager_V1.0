## 2026-12-08 — A credited return reduces the rep's commission (KI-13 return part, KI-184)

- Mason, 3 Dec: "10 ordered, 6 billed, 2 returned → commission on 4". When a return is credited, the sale's pending commission rows drop by the returned share of what was billed: 100 gal at $10, cost $6, split 60/40, 60 billed and 20 returned → $192 / $128 (was $240 / $160).
- The returned share is measured on the invoice line the credit reverses, before tax and discount, so a credit's tax never touches commission. Billed above the booked price: the share of what was billed.
- Voiding the credit memo puts the commission back. Cancel Remaining, partial returns, a return after payment, a standing discount (M4) and a Bill Split payer's return all follow the same rule. Returns of units never billed (X9) change nothing.
- Bottom Line P&L, Monthly Summary and the Close receipt take the commission back in the credit memo's month; a closed month's figure never moves.
- Each commission row now shows what returns took off it (`returned_cents`).
- Not covered: a row already paid or batched keeps its amount, and the profit reports keep it too (payouts are off until M16, which owns taking it back).
- Migration `20270420090000_commission_follows_credited_returns` (not applied). Proof: `node scripts/smoke/prove-commission-follows-credited-returns-real-schema.mjs`.
