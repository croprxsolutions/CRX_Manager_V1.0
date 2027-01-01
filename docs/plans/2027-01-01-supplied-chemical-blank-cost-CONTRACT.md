# Customer-supplied chemical with no catalog cost: behavior contract (2027-01-01)

Base read: `origin/Dev` at 6ea72d5c5b.

## Outcome and authority

An admin can save a job whose customer-supplied chemical has no cost in the catalog, without typing a cost. Today the job page refuses it ("its cost is blank"). A sales rep saves the same line already: the server derives the rep's cost and stores $0.

- A screen change in `src/pages/JobDetail.tsx`, and one costing rule in the database (`20270507230000_job_cost_skips_supplied_zero`, rule 5). No new path in, no permission change.
- Who may save a job, and what the server checks, stay as they are.

## Facts

- `pickedChemicalCost` leaves the cost box blank for an admin when the product has no catalog cost; `chemRowDefects` refuses a blank cost on every line, customer supplied or not.
- `buildJobChemicalsPayload` sends a blank cost as 0. `save_job` leaves customer-supplied lines out of both job totals (`20270424050000`), so the stored $0 changes no total, bill or margin while the line is customer supplied.
- On an ordinary job, un-ticking Customer supplied keeps whatever cost the line had (`costWhenBillableAgain`), $0 included.
- For an ordinary line, `_resolve_job_save_costs` reuses the line's own saved cost, $0 included, ahead of the catalog cost whenever the screen asks for the catalog cost. It honors a cost an admin typed.

## Rules that always hold

1. On an ordinary job, a customer-supplied line may have a blank cost only when its product is loaded and has no catalog cost (database null). A product with a catalog cost keeps today's refusal (the line keeps its cost for when it bills again).
2. When an admin un-ticks Customer supplied on an ordinary line whose cost is blank or a saved $0, the cost box goes blank and Save is refused until a cost is typed. The admin types it; the screen does not fill in the catalog cost. A typed 0 is accepted, as on any line.
3. Un-ticking never replaces a cost above $0, or one typed in this sitting.
4. Batch jobs keep their own supplier rules, unchanged.
5. In the database, on an ordinary job: a $0 saved while the customer supplied a line is not that line's cost once CRX supplies it. The save costs the line from the catalog, as it costs a new line. So a sales rep, who sees no costs, no longer records it at $0 from a current screen when the catalog has a cost. With no catalog cost, a rep's line still saves at $0, as today. Kept as before: a cost above $0 (one that rounds to 0 cents in a small unit too), a cost an admin sends ($0 too), and a line CRX already supplied at $0.
   - A line unit the catalog cost cannot be converted to is refused with the existing message, as on a new line. Before, it recorded $0.
   - An admin's $0 on a line that is then marked customer supplied, saved, and marked back by a rep becomes the catalog cost. The $0 is not known to be deliberate by then.
   - An old tab that sends no line id takes the next matching line's cost when the job has one ($0 included), as it always has.

## Existing rows

A customer-supplied line saved at $0 (by a rep, or by an admin who typed 0) opens and saves as today. Rules 2 and 5 apply the next time someone un-ticks it. The database change rewrites no saved job.

## Proof cases

- When an admin adds a customer-supplied chemical with no catalog cost and leaves the cost blank, then the job saves and the line stores $0.
- When the product then gets a catalog cost and the line is reopened and un-ticked, then the cost box is blank and Save is refused until a cost is typed; the typed cost is stored, in the line and the job total.
- When the product has a catalog cost and the admin clears the cost of a customer-supplied line, then Save is still refused (existing proof, `field-lane-a-job-save.spec.ts`).
- When a line that CRX supplies has no cost, then Save is still refused.

All four run in the local practice app with invented data.

- When a sales rep un-ticks a line saved at $0 and its product now has a catalog cost, then the line and the job total carry the catalog cost, from a current screen and from an old tab that sends no line id. `scripts/smoke/prove-job-cost-skips-supplied-zero-real-schema.mjs` saves this and the cases rule 5 keeps, before and after the migration, and compares every batch and ordinary line across both bodies.

## Challenge

`gpt-6.3-astra` at high, 2027-01-01, 47 findings, on the first version of this contract (rule 2 then filled in the catalog cost). The small draft had been built before the challenge ran.

- Finding 1 (the save puts the saved $0 back over the catalog cost) was right, and the draft had it. Rule 2 now blanks the box and takes a typed cost. Findings 7, 8, 9, 14 and 37 were about filling in the catalog cost and go with it.
- Findings 2, 3, 12, 13, 17, 18, 22, 38: rules 1 to 3 now say what blank, saved $0, typed 0 and "missing" mean. No existing meaning of $0 changes.
- Findings 4, 5, 6, 20, 21, 24, 25: lines that ask for an automatic cost, batch supplier changes, unit changes and re-picking a product behave as today. This change does not touch them.
- Finding 31: the exception needs a loaded product, so a product still loading is refused as today.
- Findings 10, 23, 41, 42: a sales rep who un-ticks such a line, or an old tab, could still keep the saved $0. That existed already, but the final review showed that rule 1 makes such lines more common, so rule 5 now closes it in the database.
- Findings 15, 16, 19, 32 to 36, 39, 40: no change to units, batch validation, loading, the stale-edit check, roles, price checks or the readers of customer-supplied lines. `field-lane-a-job-save.spec.ts` runs the save against the real database for admin and sales rep.
- Findings 11, 26 to 30, 43, 44: the proof cases run the real save in the practice app, whose database is built from every migration in the branch.
- Findings 45 to 47: the narrower design was taken, plus rule 2's blank box, so the new $0 lines never bill at $0 unnoticed by an admin.

## Settled for Luna

- "A second, customer-supplied line beside a saved CRX line of the same product is marked for catalog costing and refused": refuted. `pickedChemicalCost` gets the saved lines only on a batch job (`vendorSourcingOn ? savedChemRowsRef.current : []`), so an ordinary line with no catalog cost stays blank. A unit test and the browser test save exactly this case.

## Open business decisions

None. Customer-supplied lines already count for $0 (Mason, 2026-11-30), and a sales rep already saves this line.
