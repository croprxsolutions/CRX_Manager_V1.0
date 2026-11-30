## 2026-11-29 - Field load corrections keep the original stock unit (slice 2.1, Luna r10)

A load correction now keeps each matched line's stock unit from the revision it corrects. Before this, changing a product's inventory unit (for example gallons to quarts) after a load was confirmed made the next correction re-convert the same mix in the new unit and post a false stock movement. Proof case `R15-unit-change` confirms 5 gal, switches the product to qt, corrects to the same 5 gal, and sees no stock change. Part of the unapplied migration `20270317180000_field_loads_and_stock.sql`.
