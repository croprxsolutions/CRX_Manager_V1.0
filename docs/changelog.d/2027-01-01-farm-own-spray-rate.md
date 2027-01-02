## 2027-01-01 - Each farm on a tank job pays its own spray rate

New migration `20270508170000_farm_own_spray_rate.sql` (not applied anywhere live; goes after `20270508160000`).

Before, everyone who paid for a tank job's spraying paid the job customer's rate. Now each farm pays its own, as on every other job: its own rate for the service and season, else the service's standard rate. The job's customer still pays the rate stored on the first spray day.

- A rate the office sets on the Billing tab is still for everyone on the job.
- A farm with no rate, or $0, is named and asked about; nothing is guessed.
- The bill preview says "By payer" when the rates differ, and each payer's line shows theirs.
- Each farm's invoice carries the spraying cost of its own acres, so its profit is right when the rates differ.
- Invoices already made do not change, and "Usage changed" compares each farm at the rate it was billed.

Contract: `docs/plans/2026-12-30-farm-own-price-level-CONTRACT.md`. Proof: `scripts/smoke/prove-farm-own-spray-rate-real-schema.mjs`, on a disposable database. Not verified: staging or production.
