## 2026-11-18 — A sale records its rep (revised 2026-11-19, built 2026-11-30)

- New migration `20270125173000_order_records_its_rep.sql` (not applied live; record in `docs/reference/migrations.d/`).
- A sale a rep enters (New Order, rush order, quick delivery, bulk import) records that rep. A sale from a quote records the quote's rep (its own, else its creator if a sales rep), never the person converting it. An over-draw's extra sale keeps the booking's rep. An admin's sale stays blank unless a rep is picked.
- A booking rolled over to a new season by another rep keeps the original rep, and its commission follows that rep when someone else converts it (Taha, 30 Nov). An admin's booking with no rep stays blank.
- The main customer's chemical-sale drafts carry the sale's rep, also when posted; a Bill Split payer's draft keeps its own, and a field-split sale's drafts keep theirs.
- New admin action `set_order_salesman` to set or change a sale's rep before it's billed and while it has no open draft invoice (void the drafts first), with an audit entry. The screens (New Order picker, sale page) follow in a separate change.
- Existing open, unbilled sales from a quote or an over-draw get their rep; direct sales stay blank for the office to set. Open drafts of the main customer, Bill Split ones included, take their sale's rep; field-split sales and their drafts are left as they are.
