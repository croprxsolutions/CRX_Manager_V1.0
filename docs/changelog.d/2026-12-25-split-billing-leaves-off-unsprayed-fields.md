## 2026-12-25 - Split Billing leaves off a field that was not sprayed

When a job's spray record has 0 acres for a field, Split Billing now leaves that field off, as Transfer to Invoice already does: only the growers whose fields were sprayed are billed (Mason, 2026-12-25). A field at 0 acres that is still on the split is refused by name, with what to do, and nothing is saved. A field with acres above 0 must still be on the split, and a missing one is named.

Leaving a field off divides the bill among the growers who remain. An amount per acre covers only their fields; a chemical total or a fixed fee is shared among them in full. A split that leaves nobody off gets the same amounts as before.

Split Billing also makes the check Transfer to Invoice makes: a job whose fields or chemicals no longer match its spray record is refused in plain words. So is a job that was deleted, also from a page opened before that.

On the page, for every split, with or without a job:
- Picking another source job, or none, and any change to the fields or their acres puts the default split out of date, also when the old number is typed back. The page asks to press Resolve default split again before saving. Only the answer to the last press counts, and Save waits for it.
- When Resolve gives other growers or percents than before, every line goes back to the new default percents, typed ones and their reason too. Typed prices stay for growers still on the split; one who leaves it and comes back is at the default price. Every line where a percent, price or reason was typed says that the split changed, to type other percents again if they were agreed, and to check the prices. When Resolve gives the same split, nothing on the lines changes.
- Removing a field clears acres typed on a service line, and there has to be a number in that box again before saving. A chemical quantity or fixed fee stays, with a note that the growers left pay all of it.
- Nothing on the split can be changed while a save runs, and an open search list closes when it starts.
- Each field shows its farm, and so do the notes and refusals that name a field, so two fields of the same name are told apart.

The save itself works as before for a job finished before the app kept sprayed acres, a job filed with no planned and no sprayed acres, and a split without a job.

Database (not applied live): `20270505100000_split_billing_sprayed_fields_and_farm_acres`. Record: `docs/reference/migrations.d/20270505100000_split_billing_sprayed_fields_and_farm_acres.md`.
