## 2026-12-08 — A credited return reduces the rep's commission (KI-13 return part, KI-184)

- Mason, 3 Dec: "10 ordered, 6 billed, 2 returned → commission on 4". When a return is credited, the sale's pending commission rows drop by the returned value over the booked total: 100 gal at $10, cost $6, split 60/40, 60 billed and 20 returned → $192 / $128 (was $240 / $160).
- A return is valued at the price of the invoice line it credits, the price the P&L earned it at, so a credit's tax or discount never touches commission and billing more later never changes an earlier return. Billed at $12 on a $10 booking, 60 billed and 20 returned: the P&L earns $288 and takes back $96.
- Voiding the credit memo puts the commission back. Cancel Remaining, partial returns, a return after payment, a standing discount (M4) and a Bill Split payer's return all follow the same rule. Returns of units never billed (X9) change nothing.
- Bottom Line P&L, Monthly Summary and the Close receipt take the commission back in the month it happens, for paid rows too, from a dated take-back record: a later Cancel Remaining or void lands in the open month and a closed month's take-back never moves.
- Each commission row now shows what returns took off it (`returned_cents`).
- Not covered: a row already paid or batched keeps its amount (payouts are off until M16, which owns recovering it from the rep); a closed month's billed share can still move on Cancel Remaining for a mixed-margin sale (as before this change; logged).
- Migration `20270420090000_commission_follows_credited_returns` (not applied; apply at a quiet time). Proof: `node scripts/smoke/prove-commission-follows-credited-returns-real-schema.mjs`.
