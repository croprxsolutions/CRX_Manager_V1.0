## 2026-12-30 - Crew screens read products through their own view

- New read-only database view `products_crew` with the product fields field work uses (name, packaging, units, label data). Driver and applicator screens and prints read it; office pricing screens are unchanged. Same pattern as `customers_crew`.
- The restricted-use license check now reads every product on the sale and says "could not be run" when one is missing, instead of treating it as not restricted.
- Mark Delivered, a driver's stop, Delivery Detail and the load sheet stop when a product's name could not be read, instead of showing "Unknown".
- Migration `20270504190000_crew_product_view.sql` (not applied live). A second PR follows once this one is live.
