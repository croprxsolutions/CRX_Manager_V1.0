## 2026-12-01 — Split stock shows only a generic line in the activity feed

**Severity:** LOW. **Area:** Inventory, Split stock (#2835, #2856). **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #2835.

A split is recorded in full (both products, quantities, lot, reason and who did it) in
the stock history and the split record, but the activity feed relies on the existing
large-stock-change rule: a small split (one 2.5 Gal jug between two products holding 100 Gal
each) gets no feed line at all, and a larger one shows as two generic inventory changes.
Someone scanning the feed cannot tell a split from any other change without opening the
stock history. Follow-up: give splits their own activity line naming the
two products and the quantity moved.
