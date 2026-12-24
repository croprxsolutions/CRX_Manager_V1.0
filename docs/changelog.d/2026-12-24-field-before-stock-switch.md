## 2026-12-24 - Field jobs: settle before the stock switch is turned on

New migration `20270503090000_field_before_stock_switch.sql` (not applied anywhere live). It does not turn field stock on. It changes only field jobs that take stock by the tank; ordinary jobs save, complete, bill and edit as before.

- **A completed field job keeps what it bills from:** its customer, season, service, fields, payer split, rates and prices. Notes, people, the vehicle and dates within the season still save. What was sprayed changes through a correction.
- **A tank fix on a completed job** may not leave a sprayed tank with no product. The whole fix is refused, no stock moves, and the message says what to do first.
- **"Usage changed"** on a finished correction shows when anything the bill is worked out from changed: a pass's day, field, payers or acres, or what its tanks held.
- **"Left"** on the job screen, the crew phone and the mixer's job list no longer takes off closed acres that close itself no longer counts, because the field's last pass by spray time was saved again and reports acres left. When they reopen is unchanged.
- **The label comparison** lists a pass with no rate, and a carried-in product with no stock amount, as not compared, instead of leaving them out. It is a note, never a stop.
- **A repeated lot save** says the record changed when a correction has filed that spray record again since.
- **Lot Trace** shows an archived lot's field by the name it had when the correction archived it, with today's name after it, and tells apart two fields of one customer with the same name on field jobs, by number when their details match too.

Contract: `docs/plans/2026-12-24-field-before-stock-switch-CONTRACT.md`. Proof: `scripts/smoke/prove-field-before-stock-switch-real-schema.mjs`, on a disposable database. Not verified: any screen, staging or production; no live apply was made.
