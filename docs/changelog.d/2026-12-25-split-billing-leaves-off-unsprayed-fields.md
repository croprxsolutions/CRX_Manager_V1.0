## 2026-12-25 - Split Billing leaves off a field that was not sprayed

When a job's spray record has 0 acres for a field, Split Billing now leaves that field off, as Transfer to Invoice already does: only the growers whose fields were sprayed are billed (Mason, 2026-12-25). A field at 0 acres that is still on the split is refused by name, with what to do, and nothing is saved. A field with acres above 0 must still be on the split, and a missing one is named.

Leaving a field off divides the bill among the growers who remain. An amount per acre covers only their fields; a chemical total or a fixed fee is shared among them in full. A split that leaves nobody off gets the same amounts as before.

Split Billing also makes the check Transfer to Invoice makes: a job whose fields or chemicals no longer match its spray record is refused in plain words.

On the page, for every split, with or without a job:
- The default split belongs to the fields and acres it was worked out from. After any change to them the page asks to press Resolve default split again before saving, and a late answer for the earlier ones is dropped.
- A line split by hand keeps what was typed for the growers still on it and says when its growers changed. With one grower left it is an ordinary line again.
- Removing a field clears acres typed on a service line, and they have to be typed again. A chemical quantity or fixed fee stays, with a note that the growers left pay all of it.
- Nothing on the split can be changed while a save runs.

The save itself works as before for a job finished before the app kept sprayed acres, a job filed with no planned and no sprayed acres, and a split without a job.

Database (local candidate, not applied): `20270503150000_split_billing_leaves_off_unsprayed_fields`. Record: `docs/reference/migrations.d/20270503150000_split_billing_leaves_off_unsprayed_fields.md`.
