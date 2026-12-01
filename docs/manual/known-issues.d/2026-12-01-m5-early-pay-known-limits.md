## 2026-12-01 — M5 early-pay discount: three known limits

**Severity:** LOW. **Area:** Billing (early-pay discount). **Status:** ACCEPTED (Taha, M5 plan, 2026-12-01).
**Owner:** Taha (M5). **Tracked:** M5 PR (`20270410180000_early_pay_discount_at_payment`); follow-up with M11–M13 (Dec 16–23).

1. **A check returned after the discount's month closed leaves the discount in place.** The give-back never writes a closed month (the discount row is dated in it). The invoice reopens owing the discounted amount; the office charges the discount back with a misc charge if wanted. The follow-up records the give-back in the open month.
2. **A return credit after the offer is set does not shrink it.** The printed offer is what is honoured; the grower keeps the rate on goods returned (e.g. $4.74 on a $237 return).
3. **Before M16 the P&L commission line is on the billed share**, so it includes the discounted part (e.g. 10% of $24.74 = $2.47). No payout runs before M16, which counts only cash and prepay applied.
