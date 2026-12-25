## 2026-12-25 - Split Billing leaves off a field that was not sprayed

When a job's spray record has 0 acres for a field, Split Billing now lets you leave that field off, as Transfer to Invoice already does: only the growers whose fields were sprayed are billed (Mason, 2026-12-25). Adding that field with acres typed for it is refused, naming the field and saying to remove it, and nothing is saved. Before, the field could not be left off and 0 acres was not accepted, so the only way on was to type acres for a field nobody sprayed. A field with acres above 0 must still be on the split, and its amounts do not change. A job finished before the app kept sprayed acres works as before.

Database (local candidate, not applied): `20270503150000_split_billing_leaves_off_unsprayed_fields`. Until it is applied, Split Billing works as before. Record: `docs/reference/migrations.d/20270503150000_split_billing_leaves_off_unsprayed_fields.md`.
