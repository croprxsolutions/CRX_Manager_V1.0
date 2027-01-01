## 2026-12-21 - No-cost items: a $0-cost product can be quoted, ordered and invoiced

- Why: a quote with "Water - De-Chlorinated" (cost $0) could not be saved; every money path read a $0 cost as
  "no cost entered" and refused it (`COST_BASIS_REQUIRED`).
- Mason's decisions (2026-12-21): an admin marks a product a **no-cost item**; admins only; the mark is
  permanent and the cost stays $0; a no-cost item never earns commission. Until commission skips these lines
  (a later change that needs Taha's review), a no-cost item is sold at exactly $0.
- Migration `20270501100000_no_cost_item_products.sql`: `products.no_cost_item` with its reason, actor and time
  (no browser grant; admins read it through `get_admin_cost_fields`); a CHECK and guard trigger keep the mark
  permanent and the cost and prices at $0; `mark_product_no_cost_item` (admin, reason, idempotent) marks only
  a product added after this change that never had a cost or price above $0 (`products.no_cost_eligible`;
  Mason chose "only when created new"), with a history check as a second line. The quote cost snapshot, below-cost line guard,
  convert, draw-down, duplicate, restore and job-transfer pricing accept exactly $0 for a marked product only;
  an unmarked $0 or NULL cost is refused as before. Every quote, order, invoice and spray-job line of a marked
  product must be priced $0 (`PRICE_FIXED_AT_ZERO`, which names only the price rule) and records a $0 cost.
- Product page: admins see "Mark as no-cost item" on a new $0-cost, $0-price product, with a permanent-change
  confirm and a required reason; an older $0 product says to add a new product instead. A marked product's cost
  and tier price controls are locked.
- **On hold for v0.6.0: mark no product until the vendor bill fix is live (item 17
  of `docs/manual/known-issues.d/2026-12-25-v060-accepted-release-review-findings.md`).** Once it is lifted:
  turn off today's "Water - De-Chlorinated", add a new water product at $0, and mark it.
- Contract: `docs/plans/2026-12-20-zero-cost-products-and-quote-line-release-CONTRACT.md`.
- Proof: `node scripts/smoke/prove-no-cost-item-real-schema.mjs` (Docker; production baseline plus every
  migration): red before, then mark, quote, copy, version restore, convert (commission profit excludes the
  no-cost line), order and invoice price refusal, draw-down, and every covering smoke chain before and after.
- Quote screen: a save refused over a product's cost, or over a price on a no-cost item, now names the product and says
  what to do instead of showing the raw code and id (the 2026-12-20 incident showed `COST_BASIS_REQUIRED:<id>`).
- Screen proof: `node scripts/local-app/walkthrough.mjs test no-cost-item.spec.ts` (add, price at $0, mark, quote, reload,
  price refused).
- A purchase-order line of a marked product must cost $0 (`NO_COST_ITEM_COST_LOCKED`); buying it at a real cost needs a
  new product.
- The migration and its reverse script refuse to run unless they are one transaction (Taha's review of PR #4341).
