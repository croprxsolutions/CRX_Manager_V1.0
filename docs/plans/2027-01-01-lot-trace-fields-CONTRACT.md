# Lot Trace: a field filed at 0 acres is marked, and same-named fields read apart

One migration, `20270505230000_lot_trace_marks_zero_fields`, with its own undo. It re-creates one read, `get_lot_application_trace`, and only its Field(s) column changes. No stored row, price, stock or permission changes.

## Rules

1. **Every field of the record stays named.** A 0 can mean "not sprayed" or "left blank", and nothing on the record tells which. A recall must not miss a field. This is rule 2 of `2026-12-25-logbook-multi-field-CONTRACT.md`.
2. **A field filed at 0 acres is marked** with " (0 ac)" after its name, when the record lists more than one field: `South Forty (0 ac), West`. That includes an older record with every field at 0. A record of one field reads as before.
3. **Two farms, one name.** On an ordinary job, two farms' fields of one name each have their farm beside them: `North Eighty (Miller Farm), North Eighty (Olson Farm)`. Capitals and spaces at the ends do not matter. The mark comes after the farm: `North Eighty (Miller Farm) (0 ac)`.
4. **One farm, one name twice.** Those are told apart by what Field Setup holds, in the words a tank job's records already use.
5. **As before:** a name that does not repeat, a tank job's record (it has one field), a lot that a correction cleared, a record with no field list, the records found, every other column, their order, and who may open the page.

## Not here

A first version left a field filed at 0 acres out when another field of the record had more. That could hide a field that was sprayed and whose acres were left blank, so it is not used.

## Proof

`node scripts/smoke/prove-lot-trace-marks-zero-fields-real-schema.mjs` (Docker, network off), on jobs finished with the app's own Complete Job and on older, tank and corrected records:

- each rule before the apply, after it, after the undo and after applying it again, with every other column and the order of the rows compared;
- who may read it;
- the apply and the undo refuse, and change nothing, when the function's body, mode, owner, setting or grants are not as expected; the undo also refuses while a later migration is in the ledger;
- the time of a search that finds 400 of 4,400 records, beside the earlier body.
