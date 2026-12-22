## 2026-12-22 — No-cost items: minor review notes left for the follow-up

**Severity:** MED (none bills, charges or records money wrongly). **Area:** Products (no-cost items). **Status:** OPEN (same follow-up as blend tickets and Split Billing).
**Owner:** unassigned.

Left open after the final reviews of `20270429180200_no_cost_item_products`:

- **Long reason cut short (MED):** `mark_product_no_cost_item` keeps the first 500 characters of the reason without saying so. Refuse a longer one and cap the box.
- **Late or empty reply on the product page (MED):** `NoCostItemPanel` reports success on an empty reply, and an error that arrives after the admin has left the page does not name the product or say the mark may have saved. The page re-reads the product after a mark, so reopening it shows the truth.
- **Undo script (MED):** `scripts/smoke/no-cost-item-reverse.sql` checks for marked products before it takes its table locks, so a first mark committing in between would be undone with its record. Lock `products` first. Run it only while nobody can mark a product.
- **Two saves at once (LOW):** two people saving different lines with the same two brand-new, unpriced products in opposite order can deadlock; one save fails whole and a retry works. Only around a product's first use.
- **Updated time (LOW):** ending a product's eligibility does not move its `updated_at`.
- **Coverage check (LOW):** the migration's check that every product-linked table ends eligibility skips every table named `product_*` rather than listing each one.
