## 2026-12-28 — Missing cost, unset tier prices, margin flags, sent quotes and unit fixes

**Decision (Mason, in writing, 2026-12-28):** Mason settled six more price and product rules, which follow up `2026-12-25-price-product-rules-confirmed.md`:

1. **No cost yet:** a quote, an order and a quick delivery go through with a warning. The invoice cannot be posted until the cost is added.
2. **Added cost puts the price below cost:** an admin approves it before the invoice is posted.
3. **$0 in Tier 2 or Tier 3** means the price is not set yet, unless the product is marked "no cost".
4. **Warnings and flags:** reps see the below-cost warning. Only admins see the low-margin flag (under 5%).
5. **Sent quotes:** a sent quote keeps its price if our cost goes up. After 14 days the app flags the quote but does not block it.
6. **Fixing a wrong unit** starts with products that have no stock and no sales.

**Why:** for rule 1, Mason's reason is that nothing should stop an employee logging what left the warehouse.

**What this forbids/implies:**
- **These are decisions, not built features, and this entry approves no build.** Until a reviewed change lands, the current app and database rules stay as they are. Do not remove, loosen or add a check because of this entry alone.
- **Against the 2026-12-25 entry:** rule 1 limits item 1 there (a product with no cost can be sold, but its invoice waits for the cost). Rule 3 says when a $0 tier price counts as the blank price in item 7. Rules 2 and 4 add to items 8 and 9. Rule 5 limits item 9 (a cost change does not move the price on a sent quote). Rule 6 says where the unit fixes in item 2 start.
