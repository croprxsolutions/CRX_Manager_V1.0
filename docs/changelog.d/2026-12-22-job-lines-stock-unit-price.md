## 2026-12-22 — Spray job lines are counted and priced in the product's stock unit

Picking a product on a job at 32 fl oz/ac over 80 acres now gives 20 Gal at the exact per-gallon price. Before, the line was counted in ounces and the price was rounded to a whole cent per ounce, so a job could bill a little above or below the catalog price.

- Rate, total and acres stay tied through the same conversion the database checks. Jobs made from a quote can now be edited on the job screen when their acres change.
- A unit change that keeps the same measure keeps the numbers. Any other change to the rate unit clears the rate and asks for it again. Changing the line unit converts the total and leaves the price blank.
- A recipe stores its rate without a unit, so a loaded recipe line asks for the Rate Unit before the job can save. Save as Recipe refuses a line the job itself could not save, or a total that the recipe's 2 decimals would change.
- Admins see a notice when a price is below cost, on discontinued products too, until the job is finished. Sales reps and crews see no cost, as before.
- When a total does not match its rate on the job's acres, the warning says that. It only claims a wrong unit when the numbers show one.

No migration. Saved lines are not rewritten: a line saved per ounce opens and saves unchanged. Contract: `docs/plans/2026-12-22-spray-job-line-pricing-CONTRACT.md`. Decision: `docs/manual/decision-log.d/2026-12-22-job-lines-exact-stock-unit-price.md`.
