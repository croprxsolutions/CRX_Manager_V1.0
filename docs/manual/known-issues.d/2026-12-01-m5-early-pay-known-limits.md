## 2026-12-01 — M5 early-pay discount: known limits

**Severity:** LOW (item 4 was a Sol HIGH, reachable only by plain SQL). **Area:** Billing (early-pay discount). **Status:** ACCEPTED (Taha, M5 plan and Sol r3, 2026-12-01).
**Owner:** Taha (M5). **Tracked:** M5 PR (`20270420140000_early_pay_discount_at_payment`); follow-up with M11–M13 (Dec 16–23).

1. **A check returned after the discount's month closed leaves the discount in place.** The give-back never writes a closed month (the discount row is dated in it). The invoice reopens owing the discounted amount; the office charges the discount back with a misc charge if wanted. The follow-up records the give-back in the open month.
2. **A return credit after the offer is set does not shrink it.** The printed offer is what is honoured; the grower keeps the rate on goods returned (e.g. $4.74 on a $237 return).
3. **Before M16 the P&L commission line is on the billed share**, so it includes the discounted part (e.g. 10% of $24.74 = $2.47). No payout runs before M16, which counts only cash and prepay applied.
4. **A credit memo applied in the same transaction as a void keeps the discount** (Sol r3 HIGH, accepted by Taha, 1 Dec). Two timely checks earn it; voiding one and applying a credit memo for the same amount in one transaction leaves the invoice paid in full, so the discount stays (a credit counts toward paid in full). No screen or RPC does both in one transaction; only plain SQL can.
5. **Correcting a stored payment date does not re-judge the discount** (Sol r3 MED). Moving a check's date past the discount date changes no invoice amount, so the rule does not run and a discount already taken stays. Follow-up with M11–M13 (Dec 16–23): re-judge on payment-row changes.
