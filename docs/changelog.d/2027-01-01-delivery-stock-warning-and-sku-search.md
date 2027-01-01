## 2027-01-01 — New Delivery's stock warning stops counting an order against itself; New Order finds a SKU

Found in the simulated 2027 season. Screens only: no database change, and no stock, reservation or price changes.

- **New Delivery:** an order's own reservation is no longer held against its own load. What other open orders are owed
  still is, including for an old order that never recorded its reservation. The warning says what is on hand, what other
  orders are owed and what this order's other open loads need, and tells a short load from a covered load on a short
  order. It says "Checking stock…" while it reads and says so when it could not check. Scheduling is never blocked.
- **New Order:** the product picker finds a product by its SKU, in any letter case and with spaces around it, as well as
  by name and manufacturer.

Rules and proof cases: `docs/plans/2027-01-01-delivery-stock-warning-CONTRACT.md`. Closes items 17 and 18 of
`docs/manual/known-issues.d/2026-12-24-t15-order-printing-followups.md`; item 6 (the printed pick list) stays open.
