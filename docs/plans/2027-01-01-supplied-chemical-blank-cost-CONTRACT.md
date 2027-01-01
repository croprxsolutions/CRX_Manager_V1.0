# Customer-supplied chemical with no catalog cost: behavior contract (2027-01-01)

Base read: `origin/Dev` at 6ea72d5c5b.

## Outcome and authority

An admin can save a job whose customer-supplied chemical has no cost in the catalog, without typing a cost. Today the job page refuses it ("its cost is blank"). A sales rep saves the same line already: the server derives the rep's cost and stores $0.

- Screen change only, in `src/pages/JobDetail.tsx`. No database change, no new path in, no permission change.
- Who may save a job, and what the server checks, stay as they are.

## Facts

- `pickedChemicalCost` leaves the cost box blank for an admin when the product has no catalog cost; `chemRowDefects` refuses a blank cost on every line, customer supplied or not.
- `buildJobChemicalsPayload` sends a blank cost as 0. `save_job` leaves customer-supplied lines out of both job totals (`20270424050000`), so the stored $0 changes no total, bill or margin while the line is customer supplied.
- On an ordinary job, un-ticking Customer supplied keeps whatever cost the line had (`costWhenBillableAgain`), $0 included.
- For an ordinary line, `_resolve_job_save_costs` reuses the line's own saved cost, $0 included, ahead of the catalog cost whenever the screen asks for the catalog cost. It honors a cost an admin typed.

## Rules that always hold

1. On an ordinary job, a customer-supplied line may have a blank cost only when its product is loaded and has no catalog cost (database null). A product with a catalog cost keeps today's refusal (the line keeps its cost for when it bills again).
2. When an admin un-ticks Customer supplied on an ordinary line whose cost is blank or a saved $0, the cost box goes blank and Save is refused until a cost is typed. The screen does not fill in the catalog cost, because the save would put the saved $0 back. A typed 0 is accepted, as on any line.
3. Un-ticking never replaces a cost above $0, or one typed in this sitting.
4. Batch jobs keep their own supplier rules, unchanged.

## Existing rows

A customer-supplied line saved at $0 (by a rep, or by an admin who typed 0) opens and saves as today. Rule 2 applies the next time an admin un-ticks it.

## Proof cases

- When an admin adds a customer-supplied chemical with no catalog cost and leaves the cost blank, then the job saves and the line stores $0.
- When the product then gets a catalog cost and the line is reopened and un-ticked, then the cost box is blank and Save is refused until a cost is typed; the typed cost is stored, in the line and the job total.
- When the product has a catalog cost and the admin clears the cost of a customer-supplied line, then Save is still refused (existing proof, `field-lane-a-job-save.spec.ts`).
- When a line that CRX supplies has no cost, then Save is still refused.

All four run in the local practice app with invented data.

## Challenge

`gpt-6.3-astra` at high, 2027-01-01, 47 findings, on the first version of this contract (rule 2 then filled in the catalog cost). The small draft had been built before the challenge ran.

- Finding 1 (the save puts the saved $0 back over the catalog cost) was right, and the draft had it. Rule 2 now blanks the box and takes a typed cost. Findings 7, 8, 9, 14 and 37 were about filling in the catalog cost and go with it.
- Findings 2, 3, 12, 13, 17, 18, 22, 38: rules 1 to 3 now say what blank, saved $0, typed 0 and "missing" mean. No existing meaning of $0 changes.
- Findings 4, 5, 6, 20, 21, 24, 25: lines that ask for an automatic cost, batch supplier changes, unit changes and re-picking a product behave as today. This change does not touch them.
- Finding 31: the exception needs a loaded product, so a product still loading is refused as today.
- Findings 10, 23, 41, 42: a sales rep who un-ticks such a line, or an old tab, can still keep the saved $0. That exists today, because a rep's own customer-supplied line for such a product is already saved at $0. The database half is logged on Mason's private findings list.
- Findings 15, 16, 19, 32 to 36, 39, 40: no change to units, batch validation, loading, the stale-edit check, roles, price checks or the readers of customer-supplied lines. `field-lane-a-job-save.spec.ts` runs the save against the real database for admin and sales rep.
- Findings 11, 26 to 30, 43, 44: the proof cases run the real save in the practice app, whose database is built from every migration in the branch.
- Findings 45 to 47: the narrower design was taken, plus rule 2's blank box, so the new $0 lines never bill at $0 unnoticed by an admin.

## Settled for Luna

- "A second, customer-supplied line beside a saved CRX line of the same product is marked for catalog costing and refused": refuted. `pickedChemicalCost` gets the saved lines only on a batch job (`vendorSourcingOn ? savedChemRowsRef.current : []`), so an ordinary line with no catalog cost stays blank. A unit test and the browser test save exactly this case.

## Open business decisions

None. Customer-supplied lines already count for $0 (Mason, 2026-11-30), and a sales rep already saves this line.
