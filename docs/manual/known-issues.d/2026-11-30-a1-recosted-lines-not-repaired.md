## 2026-11-30 — Order lines re-costed by an edit before A1 keep today's cost of that day

**Severity:** MED. **Area:** Orders, profit and commission. **Status:** ACCEPTED.
**Owner:** Taha (A1). **Tracked:** A1 PR (`20270410100000_order_edit_keeps_booked_cost`).

Decision 6 (22 Nov) said an order edit already kept each line's booked cost. It did not: every save of an order edit re-stamped every line with that day's catalog cost. A1 stops it for new edits. Lines already re-costed by an earlier edit are not repaired (Taha, 30 Nov, Q3: the original cost is not stored anywhere once overwritten), so their profit, the order margin and any pending commission still use the cost of the day of that edit. Rush order pricing (`price_order`) still takes the cost on the day it is priced, by design (Q2).
