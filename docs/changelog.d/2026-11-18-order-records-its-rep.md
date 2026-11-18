## 2026-11-18 — A sale records its rep

- New migration `20270125173000_order_records_its_rep.sql` (not applied live; record in `docs/reference/migrations.d/`).
- A sale a rep enters (New Order, rush order, quick delivery, bulk import) records that rep; a sale from a quote or booking records the quote's rep, whoever converts it. An admin's sale stays blank unless a rep is picked.
- New admin action `set_order_salesman` to set or change a sale's rep, with an audit entry. The screens (New Order picker, sale page) follow in a separate change.
- Existing sales from a quote get the quote's rep; direct sales stay blank for the office to set.
