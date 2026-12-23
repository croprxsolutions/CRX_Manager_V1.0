## 2026-12-21 — Field Application 2.5 (lite): planned vs actual, office decisions and corrections (database)

New migration `20270502010000_field_25_lite_usage_and_corrections.sql` (not applied anywhere live). For a closed batch
job the office now gets, from the database: what each product was planned to use (rate × sprayed acres) and what the
tanks say it used (shared tanks and carried leftovers split by acres; reference only, never a bill); a flag on any
product more than 5% off plan with a choice of planned, actual or a typed amount; a ready-to-bill check; correction
mode for closed jobs (admin only once invoiced, the invoice never changed, a "usage changed" difference shown); a
label-maximum warning per pass (against the limit saved when the job was sprayed) with an optional office note (never blocks close); lots of a corrected spray record
cleared for the office to re-enter (Lot Trace always finds them, marked); and one spray-record line per product. While a
correction is open, its spray records are marked "Being corrected" in the Application Records list, logbooks, field
dashboard, Lot Trace, Posted Applications and the exports that make a file (the Posted Applications CSV makes none today, #4101), the customer spray report refuses to print, and lots wait until
the correction is finished. A corrected record keeps the EPA numbers, restricted-use
flags and applicator name it was filed with. A pass with no acres no longer accounts for a planned field at close. Taking a filed
spray record out needs Remove with a reason; an edit to zero acres is refused at
Finish. Two access rules change: Lot Trace searches (all of them, not only batch jobs) are refused for a
rep whose Lot Trace page is switched off, and on a completed job a removed pass can be restored only by an admin, the job's
creator or whoever entered it. Stock still moves only
through the live tank writer. Contract: `docs/plans/2026-12-21-field-25-lite-CONTRACT.md`.

Proof (2026-12-22, 76 of 76): `node scripts/smoke/prove-field-25-lite-real-schema.mjs`, 76 cases on a disposable database
built from the production baseline (numbers, decisions, retries, races, roles, corrections, stock round trip, reverse).
Not verified: any screen (PR 2), staging, or production; no live apply was made.
