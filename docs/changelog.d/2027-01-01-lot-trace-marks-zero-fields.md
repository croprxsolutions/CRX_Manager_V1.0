## 2027-01-01 - Lot Trace marks a field filed at 0 acres, and names the farm when names repeat

New migration `20270505230000_lot_trace_marks_zero_fields.sql` (not applied anywhere live; goes after `20270505070000`).

- The Field(s) column showed a field filed at 0 acres like a sprayed one. It stays listed, now with "(0 ac)" after its name when the record lists more than one field: the 0 can mean "not sprayed" or "left blank", and a recall must not miss a field. The logbooks go by the same rule.
- When one ordinary job or blend ticket covers two farms' fields of the same name, each now has its farm beside it. A field whose owner has another of its name is told apart by what Field Setup holds.
- Fields with the same place in a record's order now come by name, so two reads give the same text.
- The records found and every other column stay.

Contract: `docs/plans/2027-01-01-lot-trace-fields-CONTRACT.md`. Proof: `prove-lot-trace-marks-zero-fields-real-schema.mjs`.
