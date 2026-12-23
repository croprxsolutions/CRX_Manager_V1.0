## 2026-12-23 - Completing a spray job from its own page bills the acres sprayed (#3269)

The Complete Job form on the job page never asked for acres, so it filed, drew stock and billed the full plan even when the crew had logged less. The phone form already asked. Now:

- The form shows one "Acres sprayed" box for each field, with the planned and logged acres beside it. It starts at the logged acres, or at the plan when nothing is logged.
- A box starts blank when the log is unclear: nothing logged for that field while others are, more logged than planned, or logged acres not tied to a field. It must be filled in; 0 means not sprayed.
- The confirm box lists every field's acres before anything is saved.
- A number that differs from the log or the plan shows a note and does not stop anyone. Blank or bad text, more acres than the field has, and all zeros are refused before the job is started.
- If the job or its logged acres changed while the form was open, nothing is completed and the new figures show (#3806). Applicators get the same check.
- After a lost reply, trying again returns the saved result, also for an applicator (#3727, item 1) and for a job already invoiced.

Screen change only; no database change. Jobs already completed are not corrected (#3266).

Proof: one job with 30 of 80 acres logged, on the local test copy with invented data. Before: 80 acres filed, 20 Gal taken, $1,180.00 billed. After: 30 acres, 7.5 Gal, $442.50. Two growers with 10 and 20 acres were each billed for their own field, and an assigned applicator completed one from a phone-size screen.

Plan: `docs/plans/2026-12-23-office-complete-sprayed-acres-CONTRACT.md`.
