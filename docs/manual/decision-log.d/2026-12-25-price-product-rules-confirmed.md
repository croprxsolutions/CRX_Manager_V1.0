## 2026-12-25 — Price and product rules: warn instead of stop, and quick price updates

**Decision (Mason, on question cards, 2026-12-23 to 2026-12-25):** Mason confirmed 26 of 37 price and product rules and corrected 11. The theme is that the app should warn staff instead of stopping them, and that updating prices should be quick. These are the corrected rules and the answers that change an older one:

1. **New products** can be sold right away on a typed price. A missing cost warns; an admin adds it later.
2. **Form or sold unit** can be fixed by an admin after saving, with a reason, after seeing the stock, orders and prices it affects.
3. **Part quantities of whole items** (Ea/Unit) warn, then save.
4. **Supplier price sheets:** one admin approval, with freight added, updates our cost and prices together. Our cost includes freight.
5. **Cost-age dot:** green up to 25 days, yellow 26 to 65, red after that or with no date.
6. **Customer tiers:** a customer with no tier gets Tier 2. Reps as well as admins may change a customer's tier, and the change is recorded.
7. **A blank Tier 2 or 3 price** uses the next lower tier that has a price, with a warning.
8. **Below cost:** a brand new sale still needs an admin and a written reason. A booked price is honored when our cost has risen since, and gallons added to an older order only warn. Show a list of bookings now below cost.
9. **Price changes:** many products at once, saved once, with flags instead of steps on each product. A cost change keeps the margin and moves the price, unless the product is marked fixed price. A low margin is a flag, never a block, with no reason to type.
10. **No-return products** stay refused, but an admin may allow a special case.
11. **Spray-job rounding:** keep the fractions in the unit price and round only the line total, once.
12. **Gallons over a booking:** anyone placing the order picks the booked or current price. Nothing is ticked at the start.

**Why:** Mason said the app is too restrictive for how the business runs, and that there are too many products for a multi-step price change on each one.

**What this forbids/implies:**
- **None of this is built, and this entry approves no build.** The lead developer sets the order. Until a reviewed change lands, the current database rules stay as they are. Do not remove or loosen a check because of this entry alone.
- Items 1 and 2 need a design first. With no cost, the below-cost check, profit and commission have no number to use. A unit change reaches stock, orders and prices already saved.
- **Replaces in part:** `2026-11-23-pm-review-q28-per-ounce-rounding.md` (item 11), the 2026-08-09 entry in `DECISION_LOG.md` that sends every below-cost line to an admin (item 8), and earlier rules kept outside this log: whole items refuse fractions, only admins change a customer's tier, and the first cost-age dot days.
- **Unchanged:** exact whole cents, costs and margins visible to admins only, history that cannot be edited, the exact acre share on sprayed whole items (`2026-12-06-ki185-whole-item-exact-share.md`), and no tier wording on anything a customer sees (2026-11-01).
- The full list of 37 rules, with examples and where the app differs, is private: see the 2026-12-25 note in CRX Notes. Keep its figures out of this repository.
