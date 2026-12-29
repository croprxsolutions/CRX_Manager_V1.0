## 2026-12-29 - Merges into Dev can update the CRX Dev database

New workflow `.github/workflows/db-apply-dev.yml` ("Dev database"), on the `Dev` branch only. After a push to
`Dev` it applies new migrations to CRX Dev (`duqbejgonfvkqdkyzupk`) with the same `db-apply.mjs` staging uses,
then checks the ledger against the files. PRs into `Dev` get a migration stamp check.

- **Read-only until switched on.** Without `DEV_DB_JOB=on` in the `dev-db` environment it only lists differences.
- **Never staging or live.** The script refuses any other database, and `dev-db` opens only for `Dev`.
- **Stricter than staging:** no out-of-order migrations and no restamp renames; either stops the run first.
- A failed run posts to `#crx-alerts`.

Not included: edge functions, and the rebuilt-schema comparison staging has. To undo an applied migration, add a
new one or restore a CRX Dev backup. Tests: `.github/scripts/db-apply-dev.test.mjs`. Not verified here: a run
against the real CRX Dev database, which first happens when this reaches `Dev`.
