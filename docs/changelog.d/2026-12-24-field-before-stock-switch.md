## 2026-12-24 - Field jobs: settle before the stock switch is turned on

New migration `20270503090000_field_before_stock_switch.sql` (not applied anywhere live). It does not turn field stock on. It changes only field jobs that take stock by the tank; ordinary jobs save, complete, bill and edit as before.

- **A completed field job keeps what it bills from:** its customer, season, service, fields, payer split, rates and prices. Notes, people, the vehicle and dates within the season still save. What was sprayed changes through a correction.
- **A tank fix on a completed job** may not leave a sprayed tank with no product. It is refused before any stock moves, and the message says what to do first.
- **"Usage changed"** on a finished correction also shows when the acres stay the same but who pays for them changed.
- **Acres the office closed** stay closed when the pass is saved again with the same report. A changed report, or a newer pass, opens them again.
- **The label comparison** lists a pass with no rate as not compared, instead of leaving it out. It is a note, never a stop.
- **A repeated lot save** says the record changed when a correction has filed that spray record again since.
- **Lot Trace** shows an archived lot's field by the name it had then, with today's name after it, and tells apart two fields of one customer with the same name on field jobs.

Contract: `docs/plans/2026-12-24-field-before-stock-switch-CONTRACT.md`. Proof: `scripts/smoke/prove-field-before-stock-switch-real-schema.mjs`, on a disposable database. Not verified: any screen, staging or production; no live apply was made.
