## 2026-12-30 - The product record is read by admin, Office and sales reps

- The `products` table is readable by admin, Office and sales reps only. Drivers and applicators read `products_crew`, the product fields field work uses (Mason, 2026-11-25 and 2026-12-25).
- Migration `20270504110000_products_office_read.sql` (not applied live). Apply it only after the app that reads `products_crew` is live.
