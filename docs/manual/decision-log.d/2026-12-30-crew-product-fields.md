## 2026-12-30 — Field crews read product fields through `products_crew`

**Decision (Mason, 2026-11-25 "second step" and 2026-12-25):** drivers and applicators see no money, so they read only the product fields field work uses. The product record itself is for admin, Office and sales reps.
**Why:** same rule and pattern as customer records (`customers_crew`, 2026-12-06).
**What this forbids/implies:** a driver or applicator screen reads `products_crew`, never `products`; a new product field reaches crews only when a migration adds it to the view. A product that could not be read stops the check or the paper; it is never treated as fine. Two migrations, in order: `20270504100000_crew_product_view.sql`, then `20270505020000_products_office_read.sql` after the app that reads the view is live. Application service rates and blend recipe line prices are a separate change.
