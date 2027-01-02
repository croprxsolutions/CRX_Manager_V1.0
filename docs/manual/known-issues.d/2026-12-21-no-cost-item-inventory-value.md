## 2026-12-21 — No-cost item stock shows "value unknown" instead of $0

**Severity:** LOW. **Area:** Inventory value. **Status:** OPEN (deferred from the no-cost item change).
**Owner:** unassigned.

A product marked as a no-cost item (cost permanently $0) is still counted as "with no cost, value unknown" on the Inventory page and the Reports inventory value, instead of being valued at $0. The dollar total is the same either way; only the unknown count is one higher per such product with stock. Fixing it needs the no-cost mark in the admin-only inventory cost read and one shared rule in `src/lib/inventoryValue.ts` for both the row label and the total.
