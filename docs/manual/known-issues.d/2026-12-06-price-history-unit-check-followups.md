## 2026-12-06 — Price history unit check: two small follow-ups

**Severity:** LOW. **Area:** Product price history (admin report). **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #2598 (PR #3178).

- The "not converted" label on the price-history list also shows when a cost has a valid unit conversion but the converted amount is too large for the browser to read exactly (a cost above about 90 trillion dollars). The label is then misleading, though the amount shown is the recorded one. Not reachable with real prices.
- The report's speed on a product with a very long supplier and purchase history has not been measured on production-sized data. The report is admin-only and returns the full history in one reply.
