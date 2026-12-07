## 2026-12-08 — A return after a commission is paid does not take it back

**Severity:** MED. **Area:** Commissions (M16 payouts). **Status:** OPEN.
**Owner:** Taha (M16). **Tracked:** `20270420090000_commission_follows_credited_returns`.

A credited return now lowers the rep's pending commission, but a commission row already paid or in a payout batch keeps its amount (the profit reports still take the commission back in the credit's month). Payouts are off until M16, so no row can be paid today. Before payouts are turned back on, M16 must decide how a return after payout is recovered (for example, subtracted from the rep's next payout). A legacy credit memo that names no invoice line also takes nothing back.
