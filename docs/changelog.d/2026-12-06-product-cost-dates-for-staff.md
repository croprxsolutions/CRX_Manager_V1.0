## 2026-12-06 — Cost-age dot: staff can read when each product's cost last changed

Migration `20270417210000_product_cost_dates_for_staff.sql` adds `get_product_cost_dates(uuid[])`: for an active admin, sales rep or office user it returns each asked product's cost-change date as a Central `YYYY-MM-DD` (or null when none is recorded). Never the cost, margin or a price. Drivers, applicators, statement recipients, inactive users and anon are refused. Read-only.

Screens: a coloured dot with that date sits beside each product in the shared product search list (quote builder, invoice, field-app, inventory, purchasing and receiving pickers), the New Order and Order Detail product pickers, and a "Cost as of" column on the Products list for staff who do not see the admin cost columns (the admin column uses the same colours). 0–20 days green, 21–40 yellow, 41–60 orange, over 60 or no date red (Mason, 2026-12-06). If the dates cannot be read, the dot does not show; picking a product is never blocked.

Contract and Astra challenge: `docs/plans/2026-12-06-cost-age-dot-CONTRACT.md`. Proof: `node scripts/local-app/prove-product-cost-dates.mjs` (real migrated database, each role as the real caller), unit tests for the colour boundaries and the dot. Not verified: staging/production API behaviour until the migration is applied there.
