## 2027-01-01 - The Application Logbooks show a spray record for every farm on it

A spray record on the fields of two farms was missing from the second farm's By Customer logbook, named only the first farm, and showed only one of the bill's invoices.

- **By Customer** now lists a record for every farm that owns one of its fields, once.
- **Every logbook** names each farm on the record, also on a record with one field that another farm owns. The Invoice column (on screen; the FAA tab has none) lists each invoice of the bill. A person still sees only the numbers of invoices they may open, and a blend ticket's record still shows none.
- **By Customer, By Applicator and FAA** put each field's acres beside its name when a record has several, as in "North (40 ac), South (0 ac)". The Acres column stays the whole record's.
- **Exports** round acres, volume and product amounts to four decimals, and a PDF keeps a record's lines together on one page when they fit (every report table).
- By Field keeps one field with its own acres, and the Field Dashboard does not change. Records with no field list keep their one field and farm. Who may open a logbook is unchanged, and no stored record changes.

New migration `20270506100000_logbooks_name_every_farm.sql` (not applied live; goes after `20270503140000`). Proof: `scripts/smoke/prove-logbooks-name-every-farm-real-schema.mjs`.
