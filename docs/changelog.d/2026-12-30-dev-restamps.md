## 2026-12-30 - Migrations can move between staging and Dev without stopping the Dev database

Two gaps Taha found on #4763, in `.github/scripts/db-apply.mjs` and `.github/workflows/db-apply-dev.yml` (on `Dev`):

- **Stamp check into `Dev`:** a migration that is byte for byte the same on staging or main passes with an older stamp.
- **Restamps:** when staging gave a Dev migration a newer stamp, CRX Dev's ledger row is renamed, as on staging, instead
  of every later run stopping. The PR that brings it back must delete the old file; the check says so when it doesn't.

Live still never renames. Checks into staging and main are unchanged. Tests: `db-apply.test.mjs`,
`db-apply-dev.test.mjs`. Not verified here: a real restamp on the CRX Dev database.
