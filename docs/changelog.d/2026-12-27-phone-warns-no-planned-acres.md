## 2026-12-27 - The phone warns before completing a job with no planned acres

- On My Day, completing a job that has product but no planned acres now says so in the confirm box: "No planned acres on this job, so the full 10 gal will be billed. Tell the office if you sprayed less." The sprayer can still complete it (Mason, 2026-12-26).
- With several products it says the full product amounts will be billed. The grower's own product is left out, because it is never billed.
- Nothing is said when any field on the job has planned acres, when the job has no product to bill, or when the acres or products could not be read.
- What is filed, taken from stock and billed is unchanged. The office form still refuses such a job until the planned acres are entered. No database change.

Proof: `src/lib/noPlannedAcres.test.ts`, `src/pages/FieldView.queuedCompletion.test.tsx`, and `scripts/local-app/e2e/phone-no-planned-acres.spec.ts` on a local copy with invented data (a job scheduled from a booking section with 10 Gal typed and no acres: warned, completed with 40 acres typed, 10 Gal taken from stock and 10 Gal on the invoice).

Plan: `docs/plans/2026-12-23-office-complete-sprayed-acres-CONTRACT.md`.
