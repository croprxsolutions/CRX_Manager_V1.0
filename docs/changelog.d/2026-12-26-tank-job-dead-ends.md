## 2026-12-26 — Tank-stock jobs: Split Billing says at once that they are not billed there

Screens only. No migration, and no money, stock or permission rule changed.

- **Split Billing:** picking a tank-stock job says it is not billed there, with a link to the job, and does not pick it. The refused save
  reads in plain words, and the "turned off" note no longer names a switch that does not exist.
- **Complete Job:** when the database refuses because the job is a tank-stock job, the message is in plain words instead of a code.
- **Close job** says "1 pass".
- My Day and the menu are not changed here; their part follows separately.

Tests: `FieldAppSplitInvoiceEditor.test.tsx`, `JobDetail.completeDialog.test.tsx`, `FieldWorkReview.test.tsx`; local browser spec
`scripts/local-app/e2e/tank-job-dead-ends.spec.ts`. Not walked on staging.
