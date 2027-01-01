## 2026-12-26 — Tank-stock jobs show for every applicator sent to them

Screens only. No migration, and no money, stock or permission rule changed: the database already accepted these entries.

- **My Field Work** (`/applicator-phone`) also lists another applicator's tank-stock job while the signed-in applicator, or a ground crew they
  belong to, is sent to it. They record their own acres under their own name. The job's applicator and admins see the same list as before.
- Fields of that job that were not sent to them are shown but do not open. Job done shows only when every field was sent to them; otherwise
  the page says that the job's applicator or the office marks it done. Once their assignment is finished, the job leaves the list.
- `/applicator-phone?job=` opens the page on one job, or says that it is not one of the person's open field jobs. No screen links to it yet:
  My Day and the menu follow separately.

Tests: `applicatorPhoneApi.test.ts`, `ApplicatorPhone.test.tsx`; local browser spec
`scripts/local-app/e2e/applicator-phone-second-applicator.spec.ts`. Not walked on staging.
