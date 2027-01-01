# Lot Trace: a field filed at 0 acres is marked, and same-named fields read apart

One migration, `20270506180000_lot_trace_marks_zero_fields`, with its own undo. It re-creates one read, `get_lot_application_trace`, and only its Field(s) column changes. No stored row, price, stock or permission changes.

## Rules

1. **Every field of the record stays named.** A 0 can mean "not sprayed" or "left blank", and nothing on the record tells which. A recall must not miss a field. This is rule 2 of `2026-12-25-logbook-multi-field-CONTRACT.md`.
2. **A field filed at 0 acres is marked** with " (0 ac)" after its name, when the record lists more than one field: `South Forty (0 ac), West`. That includes an older record with every field at 0. A record of one field is never marked.
3. **Two farms, one name.** On the record of an ordinary job or a blend ticket, two farms' fields of one name each have their farm beside them: `North Eighty (Miller Farm), North Eighty (Olson Farm)`. Capitals and spaces at the ends do not matter. The mark comes after the farm: `North Eighty (Miller Farm) (0 ac)`. The farm is the one that owns the field now, as in the logbooks. Two accounts with the same farm name still read the same.
4. **One owner, one name twice.** On those records, a field whose owner has another field of its name has beside it what Field Setup holds, in the words a tank job's records already use. That also goes for a record of one field. When another field has the same name and the same details, the record says so: `Home (IA, 80 ac field, another field has the same name and details)`. It gives no number, as a tank job's record does: a later job on another farm's field of that name could move the number, and a recall result would then point at the wrong field. To tell such fields apart, give them their own names in Field Setup.
5. **The same text each time.** Fields with the same place in the record's order come by name. Spaces around a name are left out.
6. **As before:** a name that does not repeat, a tank job's record (it has one field), a lot that a correction cleared, a record with no field list, the records found, every other column, their order, and who may open the page.

## Not here

A first version left a field filed at 0 acres out when another field of the record had more. That could hide a field that was sprayed and whose acres were left blank, so it is not used.

Two names are compared as they are typed, without regard to capitals and spaces at the ends, as everywhere else in the app. So these still read alike, and Field Setup is where to change them: a name with another kind of blank pasted in, and a field that is itself named `Home (Miller Farm)` beside Miller Farm's `Home`.

## Proof

`node scripts/smoke/prove-lot-trace-marks-zero-fields-real-schema.mjs` (Docker, network off), on jobs finished with the app's own Complete Job, a blend ticket filed by its own function, and older, tank and corrected records:

- each rule before the apply, after it, after the undo and after applying it again, with every other column and the order of the rows compared;
- who may read it;
- the apply and the undo refuse, and change nothing, when the function's body, mode, owner, setting or grants are not as expected; the undo also refuses while a later migration is in the ledger;
- the time of a search that finds 400 of 4,400 records with 4,000 corrections on file, beside the earlier body. That includes farms with two fields of one name, which took 6.3 seconds while each name was still looked up in the correction history.
