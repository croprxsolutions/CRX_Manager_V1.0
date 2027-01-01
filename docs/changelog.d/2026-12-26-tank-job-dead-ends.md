## 2026-12-26 — Tank-stock jobs: the dead ends on My Day, the menu and Split Billing

Screens only. No migration, and no money, stock or permission rule changed. Ordinary jobs keep their buttons.

- **My Day:** a tank-stock job has Record Field Work, which opens it on My Field Work, instead of Start Job and Complete Job. A refused
  completion, here and on the job page, says the true reason.
- **Menu:** My Field Work and Mixer Tablet show while a tank-stock job is open, and for the office also while field stock is on. The menu asks again when the person
  moves to another page or comes back to the window, at most once a minute. An applicator whose Mixer Tablet page is off sees My Field Work for
  their own open tank-stock jobs, and the Mixer's list of other jobs is never read for them. My Day reads that list for nobody.
- **Split Billing:** picking a tank-stock job says it is not billed there, with a link to the job. The refused save reads in plain words, and the
  "turned off" note no longer names a switch that does not exist.
- **Close job** says "1 pass".

Tests: `tankJobs.test.ts`, `useTankWorkOpen.test.ts`, `FieldView.tankJob.test.tsx`, and the changed
screens' own tests; local browser walk `scripts/local-app/e2e/tank-job-dead-ends.spec.ts`. Not walked on staging.
