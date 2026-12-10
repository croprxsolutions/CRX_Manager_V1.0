## 2026-12-08 — A closed month's billed commission share can move on Cancel Remaining (mixed margins)

**Severity:** MED. **Area:** Profit reports (Bottom Line P&L, Monthly Summary, Close receipt). **Status:** OPEN.
**Owner:** Taha. **Tracked:** `20270206110000_pnl_commission_share_billed`; found by Sol r2 on `20270422235000_commission_follows_credited_returns`.

The reports earn an order commission by the share billed (billed ÷ booked) of the row's base, recomputed from today's booked total and base. When a sale's lines carry different margins, Cancel Remaining changes the ratio of base to booked total, so a month already closed shows a different billed commission than its close receipt. Example: $1,000 booked, $400 profit, the first $600 billed carrying $300 of it: that month earns $240; after Cancel Remaining it reads $300. Returns' take-backs no longer move (they are dated, 20270422235000). The fix is the same idea for billing: record each change to the billed share on the day it happens.
