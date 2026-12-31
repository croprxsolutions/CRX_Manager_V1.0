## 2026-12-22 — Field Application 2.5 (lite): office usage review, corrections and the loader's tank log (screens)

The screens for the database change recorded in `2026-12-21-field-25-lite-usage-and-corrections.md`. No migration.

**Field work review** (Jobs, Applied tab, batch jobs only) now shows:
- planned and actual amounts per product, with anything more than 5% off plan flagged. Once the job is closed the office
  chooses the planned, tank or typed amount to bill (a typed amount needs a reason) and confirms a product with no price;
- why a closed job is not ready to bill, or that it is ready;
- the job's tanks, with the ones needing a look first in plain words. None of these stops closing or billing;
- passes over a label maximum, with an optional note;
- Correct job and Finish correction, past corrections with what changed, and each product still without a lot after a
  correction cleared them. After an invoice only an admin can correct, and the invoice does not change.

Close names a tank that holds only water. Restore and Keep show only to people the database accepts. New refusals read as
plain sentences.

**Mixer tablet:** a job's list of loads shows what went in each tank, what an earlier tank carried in and what was left. After
a tank is corrected on an open job the tablet asks for the leftover again. An admin reaches a tank from the office review and
returns to the job.

**Also fixed:** the review's acres table made the whole page scroll sideways on a small phone.

Tests: `fieldJobUsage.test.tsx`, `FieldWorkReview.test.tsx`, `MixerTabletTankLog.test.tsx`; local browser walk
`scripts/local-app/e2e/field-usage-review.spec.ts` as admin, sales rep and applicator.
