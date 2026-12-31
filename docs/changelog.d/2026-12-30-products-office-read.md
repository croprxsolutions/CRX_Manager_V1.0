## 2026-12-30 - The product record is read by admin, Office and sales reps

- The `products` table and its two history tables (`product_rate_events`, `product_parent_events`) are readable by admin, Office and sales reps only. Drivers and applicators read `products_crew`, the product fields field work uses (Mason, 2026-11-25 and 2026-12-25).
- Migration `20270505020000_products_office_read.sql` (not applied live). On live, apply it only after the app that reads `products_crew` is live and crews have reloaded.
