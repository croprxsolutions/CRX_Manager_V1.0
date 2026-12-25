## 2026-12-23 - Completing a spray job from its own page bills the acres sprayed (#3269)

The Complete Job form on the job page never asked for acres, so it filed, drew stock and billed the full plan even when the crew had logged less. The phone form already asked. Now:

- The form shows one "Acres sprayed" box for each field, with the planned and logged acres beside it. It starts at the plan when nothing is logged or the log agrees.
- Where the logged acres differ from the plan the box starts blank. The person taps "Use logged acres" or types the number, so the log never becomes the bill by itself (Mason, 2026-12-23). 0 means not sprayed.
- The button leaves a box alone when its log is unclear: nothing logged for that field, more logged than planned, or logged acres not tied to a field.
- The confirm box lists every field's acres before anything is saved.
- A number that differs from the log, or is above the plan, shows a note and does not stop anyone. Blank or bad text, more acres than the field has, and all zeros on a job with planned acres or product are refused before the job is started.
- The form shows the date sprayed. A job sprayed earlier and never started was filed under the day someone pressed Complete; it now starts at the first logged day, or the job date, and can be changed (#4680). The server works out the time (`2026-12-25-complete-job-takes-the-day-sprayed.md`).
- Two fields with the same name show their farm, so one grower's acres cannot be mistaken for another's.
- If the job or its logged acres changed while the form was open, nothing is completed and the new figures show (#3806). Applicators get the same check.
- When a try gets no answer, the form says the job may already be completed, locks the entries and sends the same ones again, so it is never completed twice (#3727, item 1).

- The harvest warning on the job page and the notice telling a grower their field was sprayed use the date sprayed instead of the planned date. The harvest warning never counts from earlier than the planned day.
- The draft invoice made from a job keeps the date sprayed too (Mason, 2026-12-23). Migration `20270502210000_field_invoice_date_sprayed.sql`, not applied yet. The invoice does not print this date, and amounts do not change.

Jobs already completed and invoices already made are not corrected (#3266).

Proof: one job with 30 of 80 acres logged, on the local test copy with invented data. Before: 80 acres filed, 20 Gal taken, $1,180.00 billed. After: 30 acres, 7.5 Gal, $442.50. Two growers with 10 and 20 acres were each billed for their own field, and an assigned applicator completed one from a phone-size screen.

Plan: `docs/plans/2026-12-23-office-complete-sprayed-acres-CONTRACT.md`.
