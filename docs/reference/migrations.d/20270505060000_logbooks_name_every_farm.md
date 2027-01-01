**LOCAL CANDIDATE — NOT APPLIED.** `20270505060000_logbooks_name_every_farm.sql` (canonical LF SQL sha256: `375ca087f94456dee21de1dc410797bd78bd8725fbe9ca3a3787ba1ac11375c5`). Replaces the bodies of `get_logbook_by_customer`, `get_logbook_by_field`, `get_logbook_by_applicator` and `get_logbook_faa` (from `20270503140000`, pinned by md5). It adds no function, table or policy.

- `get_logbook_by_customer` also finds a record that lists a field the customer owns. One row for each record, as before.
- `customer_name` is the record's customer and every other farm that owns a listed field. `invoice_number` is every invoice of the bill (`invoice_group_id`) that is not deleted, voided or cancelled; when none is left, the one the record points at.
- By customer, by applicator and aerial put each field's acres beside its name when a record has several. A field recorded with 0 acres stays named with "0 ac"; a ticket field nobody entered acres for has none.
- By Field keeps one field with its own acres. `get_field_dashboard` reads as before. So do records on one field or with no field list, except that another farm owning the listed field, and every invoice of the bill, are named too.
- The four still run as the caller and keep their Reports check, arguments, columns, owner and grants. No row changes.

**Order: after `20270503140000`.** Contract: `docs/plans/2026-12-25-logbook-multi-field-CONTRACT.md`, "Second part". Proof: `node scripts/smoke/prove-logbooks-name-every-farm-real-schema.mjs` (Docker, network off). Rolled-back chain for after the apply: `scripts/smoke/smoke-logbooks-name-every-farm.sql`. Undo: `scripts/smoke/logbooks-name-every-farm-reverse.sql` (one transaction, as postgres; refuses while a later migration is in the ledger).
