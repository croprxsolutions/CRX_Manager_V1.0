## 2026-12-08 — A credited return reduces the rep's commission (KI-13 return part, KI-184)

- Mason, 3 Dec: "10 ordered, 6 billed, 2 returned → commission on 4". When a return is credited, the sale's pending commission rows drop by the returned value over the booked total: 100 gal at $10, cost $6, split 60/40, 60 billed and 20 returned → $192 / $128 (was $240 / $160).
- A return is valued at the price of the invoice line it credits, the price the P&L earned it at, so a credit's tax or discount never touches commission and billing more later never changes an earlier return. Billed at $12 on a $10 booking, 60 billed and 20 returned: the P&L earns $288 and takes back $96.
- Voiding the credit memo puts the commission back. Cancel Remaining, partial returns, a return after payment, a standing discount (M4) and a Bill Split payer's return all follow the same rule. Returns of units never billed (X9) change nothing.
- Billing and returns are netted before the booked cap, so returning over-billed product never takes commission on product the customer kept: 60 billed at $20, all 60 returned, the last 40 billed at $10 → commission on the $400 kept.
- Bottom Line P&L, Monthly Summary and the Close receipt take the commission back in the month it happens, for paid rows too, from an append-only take-back record: every later change (Cancel Remaining, a void, Fix Delivery, a deleted row, the apply itself) is a new entry dated today, so a closed month never moves. With today's month closed, a change to a take-back is refused.
- Voiding a credit finds the sale through the invoice line it credits, whatever the memo's header says.
- Each commission row now shows what returns took off it (`returned_cents`).
- Not covered: a row already paid or batched keeps its amount (payouts are off until M16, which owns recovering it from the rep); a closed month's billed share can still move on Cancel Remaining for a mixed-margin sale (as before this change; logged).
- Migration `20270420090000_commission_follows_credited_returns` (not applied; apply at a quiet time, in an open month). Proof: `node scripts/smoke/prove-commission-follows-credited-returns-real-schema.mjs`.
