## 2026-12-22 — Spray job lines are counted and priced in the product's stock unit

Picking a product on a job at 32 fl oz/ac over 80 acres now gives 20 Gal at the exact per-gallon price. Before, the line was counted in ounces and the price was rounded to a whole cent per ounce, so a job could bill a little above or below the catalog price.

- Rate, total and acres stay tied through the same conversion the database checks. Jobs made from a quote can now be edited on the job screen when their acres change.
- A unit change that keeps the same measure keeps the numbers. Any other change to the rate unit clears the rate and asks for it again. Changing the line unit converts the total and leaves the price blank.
- A recipe stores its rate without a unit, so a loaded recipe line asks for the Rate Unit before the job can save. Save as Recipe refuses a line the job itself could not save, or a total that the recipe's 2 decimals would change.
- Admins see a notice when a price is below cost, on discontinued products too, until the job is finished. Sales reps and crews see no cost, as before.
- When a total does not match its rate on the job's acres, the warning says that and what the rate calls for. It says to retype the rate, and to retype the total only if that amount will really be applied. It only claims a wrong unit when the numbers show one.
- A rate typed with no unit before the product is picked stays without one, and the job cannot be saved until the Rate Unit is picked. Before, the product's usual unit was assumed.
- Changing the job's customer moves a price only when the screen filled it from the catalog. A typed, recipe, quoted or saved price stays, and a message names it to be checked.
- Price and cost cannot be typed until the line has a product.
- Replacing a product with one that has no usual rate says so and asks for the rate or the total.
- Retrying Save as Recipe after a lost reply no longer creates a second copy, and its dialog stays put while it saves (#4490, second half of #4486).
- Picking the line's own product again, or emptying the product box, keeps the line as it is. Only a blank price is filled.
- With many small tank loads, rounding is spread over the loads, so a normal amount is not refused as too small.
- A line the invoice would round to $0.00 is refused on the job, while it can still be fixed (#4517).
- A recipe or crop program line records the exact catalog cost, not a cost rounded to whole cents per ounce.
- A job is not saved, started or completed while a recipe or crop program is still loading into it.
- A discontinued product stays on its line when its box is tabbed past, and the job is not saved until that product's details are read.
- The master mix sheet no longer combines two typed totals because their rounded rates match, and it refuses an amount too small to split even when weights could not be read.

No migration. Saved lines are not rewritten: a line saved per ounce opens and saves unchanged. Contract: `docs/plans/2026-12-22-spray-job-line-pricing-CONTRACT.md`. Decision: `docs/manual/decision-log.d/2026-12-22-job-lines-exact-stock-unit-price.md`.
