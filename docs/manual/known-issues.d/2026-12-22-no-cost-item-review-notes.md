## 2026-12-22 — No-cost items: two first saves at once can need a retry

**Severity:** LOW (no wrong data). **Area:** Products (no-cost items). **Status:** OPEN, accepted.
**Owner:** unassigned.

Two people saving different lines with the same two brand-new, unpriced products in opposite order can deadlock on
those product rows. The database stops one save whole and a retry works. It can only happen around a product's first
use, because `_end_no_cost_eligibility` (`20270501100000_no_cost_item_products`) writes the product once.
