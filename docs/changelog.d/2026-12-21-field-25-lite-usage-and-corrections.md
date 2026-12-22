## 2026-12-21 — Field Application 2.5 (lite): planned vs actual, office decisions and corrections (database)

New migration `20270429190100_field_25_lite_usage_and_corrections.sql` (not applied anywhere live). For a closed batch
job the office now gets, from the database: what each product was planned to use (rate × sprayed acres) and what the
tanks say it used (shared tanks and carried leftovers split by acres; reference only, never a bill); a flag on any
product more than 5% off plan with a choice of planned, actual or a typed amount; a ready-to-bill check; correction
mode for closed jobs (admin only once invoiced, the invoice never changed, a "usage changed" difference shown); a
label-maximum warning per pass with an optional office note (never blocks close); lots of a corrected spray record
cleared for the office to re-enter; and one spray-record line per product. Stock still moves only
through the live tank writer. Contract: `docs/plans/2026-12-21-field-25-lite-CONTRACT.md`.

Proof observed: `node scripts/smoke/prove-field-25-lite-real-schema.mjs` passed 53/53 cases on a disposable database
built from the production baseline (numbers, decisions, retries, races, roles, corrections, stock round trip, reverse).
Not verified: any screen (PR 2), staging, or production; no live apply was made.
