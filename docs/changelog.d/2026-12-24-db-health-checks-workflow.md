## 2026-12-24 - The money and stock health checks run in GitHub

New workflow `.github/workflows/db-health-checks.yml` runs all 33 health checks
(`scripts/db-invariant-sweeps/`) with no agent and no personal token:

- Live: weekly (Monday 13:00 UTC), on every push to `main`, and on "Run workflow" from `main`
  (environment `live-db-readonly`, main only, secret `LIVE_SWEEPS_DB_URL`).
- Staging: after every successful staging `Database` run (secret `STAGING_SWEEPS_DB_URL` in
  `staging-db-readonly`; the existing `crx_drift_ro` login cannot read business tables).
- Each target is off until the repository variable `DB_HEALTH_CHECKS` names it.

The repository is public, so the log shows counts only. `run-sweeps.mjs --quiet` prints each check's
name, status and counts, never a row, a key or a database message. `--report-file` keeps the full
result on the runner, and `sentry-report.mjs` sends each failing check's detail to Sentry
(environment `db-health-live` / `db-health-staging`). `login-check.mjs` refuses a login that can write,
is not read-only, or cannot see every row, and prints each core table's row count. A failed run posts to
`#crx-alerts` through `slack-alerts.yml`. `ship.md` Step 5 item 7 now starts and waits for this
workflow after a live apply; `npm run db-sweeps:live` is the fallback.

Tests: `scripts/db-invariant-sweeps/ci-health-checks.test.mjs` (in `test:correction-guards`).
Setup for Mason: `scripts/db-invariant-sweeps/README.md`, "Scheduled runs in GitHub".
