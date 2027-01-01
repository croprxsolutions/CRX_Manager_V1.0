# Behavior contract: spray job chemical lines priced in the product's stock unit

Read at `d262d3d2e5` (origin/staging). Mason, 2026-12-22: "build it once the re-check comes back clean". Example prices are invented.

## Facts

- A job line (`job_chemicals`) has a rate (`rate_per_acre`, `rate_unit`), a total (`quantity`, `unit`) and `price_per_unit_cents` (bigint whole cents) per `unit`.
- Picking a product or a crop program puts the line in the **rate's** unit (`reconcileChemAutofillUnits`) and leaves the price blank when it is not whole cents there (`autofillPriceText`). $27.00/gal is 21.09¢/fl oz, so it is blank and the save is refused until someone types a rounded price.
- Production, read-only, 2026-12-22: 693 active products have a rate unit that differs from, and converts to, their stock unit; 681 of them have a tier 1 price that is not whole cents in the rate unit. Stock units in use are gal, qt, oz, lb, dry oz, g, unit and ea (no tons). No active product has a blank `inventory_unit`, a blank form, or a tier 1, 2 or 3 stock-unit price with part of a cent; 3 have a blank `unit_size`. 0 jobs, 0 recipe items.
- The database already accepts, stocks and bills a stock-unit line. Local copy at `1bb8e97e4a`, signed in as admin, rolled back, 32 fl oz/ac on 80 ac:

| Line | Stock taken | Invoice |
|---|---|---|
| 20 Gal at 2700¢ | 20 gal | 20 Gal × 2700¢ = 54000¢ |
| 2560 fl oz at 21¢ (today) | 20 gal | 20 Gal × 2688¢ = 53760¢ |

  22 fl oz/ac × 33 ac as 5.6719 Gal saved at 15314¢; 10 Gal on 78 ac at rate 16.4103 saved at 27000¢; 2560 **Gal** was refused (`CHEM_UNIT_MISMATCH`). `save_job` is unchanged since that revision; `_job_transfer_line_price_20270207` was redefined by `20270501100000`, so the build repeats this proof on current `Dev`.
- Jobs made from a quote **already** store this shape. The job screen cannot edit them: `applyChemEdit` and `recomputeChemRowForAcres` set quantity = rate × acres with no conversion. Run through the screen's own functions, 20 Gal at 32 fl oz/ac changed from 80 to 40 acres stays 20 or becomes 1280 Gal, and retyping the rate or the total does not clear it. `chemLineBillingHazard` blocks the save, so nothing bills wrong, but the line cannot be fixed without re-entering its unit and price.
- Pick, program and recipe autofill read `unit_size`, not `inventory_unit`. A blank `unit_size` gives a blank unit and a refused save.
- "Cost ¢/unit" and "Price ¢/unit" take whole cents. Typing 27.00 for $27.00 means 27¢.
- `blend_recipe_items` stores a rate but **no rate unit**; loading assumes the product's current default (`recipeItemToChemRowSeed`).
- Only admin and sales rep can edit job lines (`isEditable`); crews never see price; cost is admin only (Mason, 2026-10-15).
- The applicator sheet, loader worksheet, chemical summary, master mix, projected use, dispatch board and field view label or convert a line's total by the line's own `unit` (read in each file).

## Established decisions

- Mason 2026-11-23, "Accept rounding": job lines keep pricing per rate unit in whole cents; do not add a sell-unit price store; revisit only if a customer questions a bill. **Mason replaced the first part on 2026-12-22**; this plan adds no price store.
- Mason 2026-12-14 (#3582): a quote line's price unit is always the product's stock unit.
- Mason 2026-11-21: a job invoice below cost is refused. Mason 2026-12-22: field job billing will let admins and sales reps bill below cost with a logged reason, and tells a rep the price is below cost, never the cost. That is PR 4501 (not built, needs its own go), whose R2 and R9 also let the office correct a finished job's price.

## Outcome

1. A new line from a product pick or a crop program is in the product's stock unit at the exact catalog price for the customer's tier: $27.00/gal at 32 fl oz/ac on 80 ac fills 20 Gal at $27.00 = $540.00, with nothing typed.
2. Rate, total and acres stay tied through the server's own conversion, so quote-made jobs can be edited too.
3. Cost and price boxes show and take dollars, labelled with the unit ("Price $/Gal").
4. A blank `unit_size` no longer gives a blank unit.
5. An admin sees when a line is priced below the cost the invoice will check.

What is exact: the unit price. A total is stored at 4 decimals, so a line's money can differ from unrounded arithmetic by up to 0.005% of the unit price: half a cent at $100/gal, 1¢ at $200/gal, before the line rounds to a whole cent. Today's rounding error grows with every ounce; this one does not.

Screens only: no migration, grant, or change to who may act. **PR A** delivers 1, 2, 4 and 5. **PR B** delivers 3 on its own, because it changes what a typed number means.

## Rules

**Conversion (one shared function for picks, programs, edits and acreage changes)**
- Inputs: which side the person typed (`driver`), the typed text, the exact decimal sum of the acres, the rate's base measure (`baseUnitOfRate`, so `pt/ac` works), the line unit and the product's form. Exact decimal arithmetic rounded to 4 decimals like PostgreSQL; never floating point.
- Two units convert when they are the same measure, or both are sized for the product's form. They do not when: exactly one is blank; the line unit is per acre; the units differ and the form is seed, each or not loaded; a fluid ounce is on a dry product, even on both sides; or `Dry oz` is on a product that is not dry. The worked-out side is then blank (never an old number), and the save is refused, naming the line.
- Same measure on both sides: as today, except that ties now round exactly.
- **Too small to store.** When a real rate gives a total of 0, or a real total gives a rate of 0, at 4 decimals, the save is refused, naming the line. A priced line whose amount rounds to $0.00 is refused too, because the invoice refuses it. The test runs on the amount as typed and again as the invoice converts it: the total in the stock unit at 4 decimals times a whole-cent price per stock unit. A saved line already in the stock unit gets the same test when it holds more than 4 decimals (2026-12-31). A line that this conversion would move by more than $0.50 is refused as well, as the invoice does. With no fields on the job, 0 is normal and is not "too small".
- A rate or total with more than 4 decimals is refused, not rounded, whoever filled it, except on a saved line whose rate, total and units are untouched (2026-12-30). Both boxes step by 0.0001.
- The screen may refuse more than `save_job`, never less.

**Line unit.** Always the stock unit (`inventory_unit`, else `unit_size`). A billable line whose unit cannot convert to the stock unit is refused at save, because the invoice refuses it. So is one whose product has no `inventory_unit`. Nothing saves until every line's product has been read, discontinued ones included; Save asks for a missing one again.

**Changing a unit never re-labels a number.**
- Rate unit: a typed rate **clears** and must be typed again in the new unit, and the total it gave clears with it. The app cannot know whether "2, then pt" means 2 pt or 2 oz, so it does not guess. A total-driven line keeps its total and re-solves the rate (blank until there are acres). A line with no known side keeps its total and clears its rate.
- Line unit: a rate-driven line recalculates the total from the rate. Otherwise the total converts, to 4 decimals (1 fl oz reads 0.0078 Gal; one that would read 0 goes blank, and so does one typed with more than 4 decimals that the new unit would round, because the save refuses it as typed; a message says so), and a total-driven line re-solves the rate. The price clears; a typed cost clears; a catalog cost refills in the new unit, as today. A cost that equals the catalog's counts as a catalog cost, and a message says so: typing it again in whole cents per ounce would move $30.00 a gallon to $29.44 (Mason, 2026-12-31, #4717).
- A different spelling of the same measure changes nothing. Naming a blank unit keeps the number and money beside it, as today, and works out the other side. Choosing blank clears the number that unit described.
- Clearing the side that was typed also clears the side worked out from it.
- When a coarser rate unit leaves a 4-decimal rate too far from the total for the server's tolerance (above about 2,000 acres), the save is refused; a finer rate unit fixes it.
- A line loaded with no known side stays as saved when acres change, and is refused if it no longer agrees. Retyping the rate or the total now fixes it.

**No fields yet.** The typed side is remembered at 0 acres and fills in when fields are added. Removing the last field sets a rate-driven total to 0, as today.

**Replacing the product** on a line resets everything that belonged to the old one: rate, rate unit, total, typed side, unit, price, cost, vendor, label fields, customer-supplied and supplier. Only warehouse and diluent stay. A discontinued product shows by name on its line, so leaving the box does not clear it. Emptying the box keeps the line as it is; deleting the line removes the product. The new product then fills in as on a new line, except that with no usual rate, or a catalog rate of 0, the total is blank, so the save asks for an amount (2026-12-30). Picking the line's own product again changes nothing but a blank price, which takes the catalog price, and a message says which. A message also says when a new product drops a customer-supplied tick or source, or has no usual rate to fill in (Mason, 2026-12-25). Price and cost cannot be typed until the line has a product (Mason, 2026-12-23), so picking one never replaces a typed price. A first product picked on a line keeps a rate or total typed before it. A rate typed with no unit keeps its Rate Unit blank, never the product's usual one, and the line is refused until the person picks it (review against `Dev`, 2026-12-30). The catalog's rate always fills in together with its own unit, and never over a total that is already there. A seed or each product is only rated in its stock unit, so a rate typed in another unit clears; a rate with no unit, typed or from the catalog, stays without one like any other, because 2 pounds of seed read as 2 units would bill 2 units an acre (2026-12-31).

**Combined loads.** The master mix sheet combines jobs only when their amounts per acre really match. It compares the rate that explains the total, or the unrounded total per acre, because small ounce rates look alike once a gallon total is rounded. A line made from a quote keeps a 2-decimal total, so its rate explains a total within 0.005. However the total was made, it must be within half a percent of what the rate gives, or the job loads on its own, also beside a job that is off by the same share: two jobs sharing a tank are never over 1% apart (2026-12-31). An older total with more than 4 decimals is added and split as it was saved. One that 4 decimals would move over 1% loads on its own, so the sheet refuses what the job's own worksheet refuses. A line set by its total always compares by that total, because its rate was worked out and rounded. An amount too small to split is refused whether or not the product weights could be read.

**Recipes.** A recipe line keeps its own unit and price; a blank recipe unit stays blank.
- With a rate: the rate unit loads blank and the line is refused until the person picks it, whether or not it bills, because nothing stored proves it. The message shows the number and the product's usual unit. Picking it keeps the number and works out the total from this job's acres.
- With a total only: the total is the typed side, and the rate is worked out in the product's usual unit. A seed or each product is only ever rated in its stock unit, so that unit is filled in when the recipe's total can be worked out in it (#4717, 2026-12-31).
- A discontinued product is looked up before its line loads, for recipes and crop programs alike. If that lookup fails, or the load is cancelled, or the fields or chemicals change meanwhile, nothing loads. The same goes for a product that no longer exists.
- "Save as recipe" asks about every line that was set by its total: the same total on every job, or the rate it works out to here. Nothing is assumed, because the two apply different amounts on the next job.
- The database works out the cost from the exact catalog cost when an admin saves, as it does for a picked product; whole cents per ounce would move $30.00 a gallon to $29.44. The catalog price fallback uses the stock unit. A $0 recipe price still means "no recipe price", as today.
- "Save as recipe" refuses, naming the line: a blank or unconvertible unit (to the rate's unit or the stock unit), a blank price on a line the customer pays for, a rate with no unit or of 0, a total that does not match its rate, or a number the job itself could not save, a unit with a hidden character, or a $0 price on a product with no catalog price. A recipe stores no cost, so a blank cost does not stop it. Recipe totals are stored to 2 decimals, so it also refuses a total-only line with more, and a line with a rate whose total would change by more than 0.5%.

**Price source.** Catalog tier price as today (missing tier 2/3 falls to tier 1; stated $0 kept; none stated is blank). A rate, total or acreage edit never changes a price.

**More than one owner.** The invoice gives each owner an amount in steps of 0.0001 and at least one cent, and refuses the whole job when a line cannot give both. The line says so while the job can still be edited. It does not stop the save, because the owners may still change. A field-work job is billed another way and has no such limit.

**A finished job** shows what was sprayed next to the plan when the acres differ: each line's amount, and totals at the job's saved prices. The saved totals stay the plan. When the sprayed acres cannot be read, and on a field-work job, the page says its figures are the plan. An older job with no filed acres shows its totals as before (Mason, 2026-12-31).

**Mismatch warning.** It says a total was counted in the rate's unit, and how many times over it would bill, only when the total is rate × acres in that unit. With no acres it says to add the fields treated. Otherwise it says the total does not match its rate on these acres, and what that rate calls for. The fix it gives is to retype the rate; it says to retype the total only if that amount is what will really be applied, because that changes the rate per acre (2026-12-30). Found in the browser proof: a quote-made 20 Gal line moved to 40 acres was called ounces. The save rule is unchanged.

**Below-cost notice (admin only).** Worked out on screen after every edit with the invoice's own test: the exact price per stock unit against the product's **current catalog cost**, unrounded, whatever cost the line shows. Skipped for customer-supplied lines and once the job is finished or cancelled. Discontinued products are looked up too. "No usable cost on file" shows when the invoice would refuse the cost: none, negative, a part of a cent, or $0 on a product not marked no-cost. It never blocks a save, and is not proof the invoice will pass if the cost changes later. A rep sees nothing new.

**Dollars (PR B).** Text boxes, not number boxes. Whole cents stay the only stored and calculated value; the typed text lives in a separate field that no total, payload or recipe reads. The box shows the typed text only while it means the same cents as the line, so anything the screen fills in always shows as the stored amount.
- `readDollarEntry` decides (`parseDollarsToCents` drops a minus sign, so "-27" would be $27.00). "27", "27.5", "$27" and "1,234.50" are read; the box shows two decimals once it is left. More than two decimals, a negative, unreadable text or an unsafe size shows `MONEY_PRECISION_MESSAGE`, shows the job total as unknown, and blocks both the save and "Save as recipe".
- A line with a price and a total needs a rate and acres to check the total against, also when the customer supplied it, as `save_job` requires.
- A job is not saved, started or completed while a recipe or crop program is loading into it. A field-work job is not closed or ended unsprayed then either (#4717, 2026-12-31).
- A blank price is a missing price; a blank cost is a missing cost. Neither ever means $0. On a line that bills, a missing one also makes that job total unknown.
- An unreadable draft stays until the person fixes it or picks another product or unit, naming a blank unit included; a supplier change does not hide it.
- A price 10 times (or more) above or below the product's catalog price for the customer's tier shows a notice to everyone who sees prices. Both are compared per stock unit. It does not block. Skipped, like the below-cost notice, on customer-supplied lines and finished or cancelled jobs, when the catalog price is missing or $0, and until the customer's tier is known (tier 1 is never guessed).

## State and failure

- **Existing rows.** Production has 0 jobs, so none to convert. A line saved in the rate unit opens and saves unchanged. Immediately before release, count jobs and recipe items again; if either is above 0, open each one on the new screen before going on.
- **Adds up.** Rate × acres = total within the server's tolerance; line money = total × price to the cent; stock drawn = the total in stock units, and nothing for a customer-supplied line.
- **Crew screens** show 20 Gal in place of 2560 fl oz; the rate stays 32 fl oz/ac. A report with both shapes lists two rows, each with the right gallon equivalent.
- **Undo, PR A.** Revert it. Saved lines still bill and stock correctly. The old screen shows a wrong total when their acres change and then refuses the save, as it does for quote-made jobs today. A recipe saved in between loads with the product's usual rate unit, as today, so check any made since.
- **PR B release and undo.** An old tab reads 27 as 27¢ and a new one as $27, and no later check catches every mix-up. PR B therefore releases only while production has 0 jobs and before anyone enters real ones (Mason expects field billing about March 1). If jobs exist, stop and bring Mason a plan. Once jobs exist, PR B is fixed forward, never undone.
- **First real job.** Check one job by hand from line to stock to invoice before others are entered. If a number is wrong, enter no more jobs until it is fixed.
- Save, retry, stale-edit and supplier-cost rules are unchanged.

## Not in this change

- A finished job already priced below cost stays refused at billing. PR 4501's R2 and R9 fix that for jobs that take stock from tanks. Jobs that take stock at completion get no correction here.
- A line may still be typed per ounce by choice, with the 2026-11-23 rounding.
- A quote whose products cover different acres makes one job at the largest acreage. Typing the quoted **total** keeps the amount; retyping the rate applies it to every acre, and the total shows it. Unchanged.
- Recipe prices override the customer's tier, and a multi-owner job prices at one customer's tier, as today.
- Changing a job's customer moves only a price the screen itself filled from the catalog (a product pick, a crop program, or a recipe line with no price of its own) to the new customer's catalog price, and fills a blank one. Equal numbers prove nothing: a typed, recipe, quoted or already saved price stays even when it equals the old catalog price, and a message names it to be checked, unless it already equals the new customer's catalog price (Sol rounds 3 and 4, 2026-12-23).
- A crop program's "Dry oz" on a dry product loads as "oz", the same measure and the spelling label maximums use, so the over-label check keeps working.

## Files

PR A: `src/lib/chemCalculator.ts`, `cropProgramHelpers.ts`, `recipeHelpers.ts`, `src/pages/JobDetail.tsx`, tests, the decision log. PR B: `src/pages/JobDetail.tsx`, `src/lib/jobPriceEntry.ts`, `src/components/jobs/JobChemicalPriceBox.tsx`, `src/lib/customerReprice.ts` (an unreadable price stays when the customer changes), tests. Both to `Dev`, A first (Mason, 2026-12-30: all work goes to `Dev`); both touch Sol-list files. No open PR edits these files (checked 4471, 4472, 4479, 4491, 4495, 4499, 4501).

## Proof cases

PR A shows money in cents (2700) and PR B in dollars; proofs 1 to 16 are PR A's, 17 is PR B's, and each PR runs 18 for its own.

1. When a $27.00/gal product at 32 fl oz/ac is picked on 80 ac, then 20 Gal, $27.00, $540.00, saved with nothing typed; completed, 20 gal leaves stock and the invoice is 20 Gal × $27.00 = $540.00. Same through a crop program, and as a sales rep.
2. When acres change 80 → 40 → 80, then 10 Gal and $270.00, then 20 Gal and $540.00.
3. When 10 Gal is typed on 78 ac, then the rate reads 16.4103 fl oz/ac, $270.00 saves, and an acreage change keeps 10 Gal.
4. When a quote-made job's acres change and its rate or total is retyped, then it saves in gallons at the quoted price.
5. When a dry product (Dry oz rate, Lb stock, $16.00/lb) is picked at 16 on 10 ac, then 10 Lb and $160.00.
6. When the rate unit changes fl oz → pt on a typed 32, then the rate and total are blank and the save is refused; typing 2 gives 20 Gal. fl oz → oz changes nothing.
7. When a total-driven 10 Gal on 78 ac changes its rate unit or line unit, then the amount stays 10 gal and it saves once priced.
8. When a rate-driven 22 fl oz/ac on 33 ac changes Gal → fl oz, then exactly 726 fl oz, the price is blank, the catalog cost is refilled, and it saves once priced.
9. When any recipe line with a rate loads, then its rate unit is blank and the save is refused until picked, including a customer-supplied line; picking it on 40 acres gives 10 Gal, not the recipe's 20. A total-only recipe line keeps its total.
10. When a product is replaced, then nothing of the old one remains, a customer-supplied tick included, and the new product's own rate, unit, total and price fill in; with no default rate, or one stored as 0, the total is blank and the save is refused until an amount is typed, never the old 20 Gal.
11. When a product has a blank `unit_size`, then its line fills with its stock unit.
12. When the tier 2 price is missing, no price is stated, or it is a stated $0, then tier 1, blank, or $0.
13. When catalog cost is $30 and the line's cost is $20 at a $25 price, then an admin sees the notice; with catalog cost $20 and line cost $30, no notice; $15.99/lb against $1.00 per dry oz shows it; editing the price updates it at once; a rep never sees the notice or a cost.
14. When two different units include one that is unknown or a form that is missing, a dry line uses fluid ounces, a liquid program uses `Dry oz`, a total or rate rounds to 0, a priced amount rounds to $0.00, or a number has over 4 decimals, then the save is refused, naming the line.
15. When a line saved per fl oz before the change is opened and saved untouched, then no value changes; a report with it and a gallon line totals the right gallons.
16. For every unit pair in use (both directions), rates 0.5 to 128, acres 0.1 to 5,000 and values on a rounding edge, a rate-driven total equals `field_app_priced_quantity` at 4 decimals, a total-driven line keeps its total, and the screen never accepts what `save_job` refuses.
17. PR B: when 27 or 27.00 is typed, then 2700 is stored; when 27.005, -1 or "abc" is typed, then the message shows, the total reads unknown and the save is refused; after a unit change or product pick, the text matches the stored cents.
18. In the browser on local data as admin and sales rep, reopening after each save: 1 to 9, 13, 14 and 17. As crew: the applicator sheet and loader worksheet show 20 Gal with no price or cost.

## Challenge

`gpt-6.3-astra` at high, one cold round, 133 findings: 82 defects, 12 decisions, 30 requests for evidence, 9 suggestions. Adopted: exact shared conversion and per-acre units (17, 18, 22), dry fluid ounce and unknown form (23, 24, 26, 27), tiny totals (8, 9), honest money bound (2, 3, 10 to 12), typed side kept through unit changes (15, 16, 41, 43 to 45), blank-unit path (35, 36), product replacement (38, 40), liquid `Dry oz` program (32), recipes (49 to 53, 55 to 57), notice against catalog cost (87 to 91), cost refill (77, 78), dollars as their own PR with one stored value (72 to 76, 113, 116, 125), rollback and release wording (102, 111, 112, 115, 124), sharper proof (119, 120). Proven since: stock taken and invoice created (103, 104). Refuted: the server recipe loader has no caller in `src/` (60); a total the 4-decimal rate cannot express is refused today too (14). Left as today: 39, 59, 64, 65, 67, 79 to 82, 84, 94, 95, 105, 114.

Re-check of the changed rules by the same model: 53 findings, 4 BLOCKER. Settled against the code, then built on Mason's go-ahead (2026-12-22, "fix whatever the re-check finds, then build it"). Adopted: exact acres, tiny and over-precise numbers (1, 6, 10 to 13, 15), convertibility worded once (2 to 5), a rate unit change clears the rate instead of converting it (8, 16 to 23), full reset on product change (26 to 29), recipes (30 to 32, 35 to 37), the notice (38 to 41), dollar drafts (42 to 44), release and undo (46 to 53), wording (9, 14, 45). Finding 30 is reduced, not removed: a person can still pick the wrong unit for a recipe number, as they can when typing any rate; the total shows at once and the follow-up below removes the step. Left as today: 7, 24, 25, 33, 34.

## Follow-ups

- Store the rate unit on recipe items (database change, after PRs 4491 and 4499), then stop asking for it on load. Home: `docs/manual/known-issues.d/2026-12-22-recipe-rate-has-no-unit.md`.

## Settled business decision

Mason, 2026-12-22, "Yes, exact price": exact stock-unit pricing replaces the 2026-11-23 rounding on job lines (`docs/manual/decision-log.d/2026-12-22-job-lines-exact-stock-unit-price.md`).
