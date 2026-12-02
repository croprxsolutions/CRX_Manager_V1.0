## 2026-12-01 — Split stock shows only a generic line in the activity feed

**Severity:** LOW. **Area:** Inventory, Split stock (#2835, #2856). **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #2835.

A split is recorded in full (both products, quantities, lot, cost, reason and who did it) in
the stock history and the split record, but the activity feed shows it only as a generic
inventory change. Someone scanning the feed cannot tell a split from any other adjustment
without opening the stock history. Follow-up: give splits their own activity line naming the
two products and the quantity moved.
