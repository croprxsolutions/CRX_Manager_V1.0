## 2026-12-22 — Remove supplier order PDF import, and clear the old cost when a line's product changes

**Decision (Mason, 2026-12-22):** Remove Import from PDF from the Purchase Orders page (PR #4222). When an admin switches the product on a purchase order line, clear the old product's cost so a new one must be entered.
**Why:** The import had open problems and New PO covers the work. A cost left over from another product could be saved without anyone noticing.
**What this forbids/implies:** Do not restore the import screen without a new decision. Edit PO never carries a cost from one product to another and does not fill in a catalog cost for an admin. New PO still starts a line at the chosen product's own cost, and the database still sets the catalog cost when a sales rep switches a product.
