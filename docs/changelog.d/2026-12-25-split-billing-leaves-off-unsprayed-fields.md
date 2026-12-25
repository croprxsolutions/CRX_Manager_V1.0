## 2026-12-25 - Split Billing leaves off a field that was not sprayed

When a job's spray record has 0 acres for a field, Split Billing now leaves that field off, as Transfer to Invoice already does: only the growers whose fields were sprayed are billed (Mason, 2026-12-25). A field at 0 acres that is still on the split is refused by name, with what to do, and nothing is saved. A field with acres above 0 must still be on the split, and a missing one is named.

Leaving a field off divides the bill among the growers who remain. An amount per acre covers only their fields; a chemical total or a fixed fee is shared among them in full. A split that leaves nobody off gets the same amounts as before.

Split Billing also makes the check Transfer to Invoice makes: a job whose fields or chemicals no longer match its spray record is refused in plain words.

On the page, Remove now also puts the lines right: the default split is worked out again, a line split by hand keeps only the growers left, and acres typed on a service line are cleared with a note, so the line bills the fields that are left unless new acres are typed.

As before: a job finished before the app kept sprayed acres, a job filed with no planned and no sprayed acres, and a split without a job.

Database (local candidate, not applied): `20270503150000_split_billing_leaves_off_unsprayed_fields`. Record: `docs/reference/migrations.d/20270503150000_split_billing_leaves_off_unsprayed_fields.md`.
