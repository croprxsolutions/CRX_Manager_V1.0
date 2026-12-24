# Plan: run the money and stock health checks in GitHub, not by hand

Status: built 2026-12-24 (`.github/workflows/db-health-checks.yml`). Decisions (Mason, 2026-12-24):
the hybrid design, so the workflow lives in this repo but uses a dedicated read-only database login
(`crx_sweeps_ro`), not a Supabase token; the full detail of a failing check goes to Sentry, and the
public log shows counts only. Staging needs its own `crx_sweeps_ro` too, because `crx_drift_ro` cannot
read business tables. Setup steps: `scripts/db-invariant-sweeps/README.md`, "Scheduled runs in GitHub".
The plan below is the original draft.

## Problems

1. The 33 health checks (`scripts/db-invariant-sweeps/`) run only when an agent starts them.
   Nothing runs them on a schedule, so problems that build up between releases go unnoticed.
2. They work only on Mason's PC, using his personal Supabase token, which can change every project.
3. The post-migration check is a step in the agents' checklist (`ship.md` Step 5 item 7), so it
   depends on an agent remembering to do it, and nothing records the result.
4. No alert goes out when a check fails.
5. The repository is public. If the full check output went into a CI log, anyone could read the
   business data in it.

## Plan

1. **Read-only token.** Mason creates a scoped Supabase token for the live project only, with
   just "Database: read" (start from "No access", because the "Read-only" preset also exposes API
   keys). He stores it as `SWEEPS_SUPABASE_TOKEN` in a new GitHub environment, `live-db-readonly`,
   that only `main` may use, so code on a branch or pull request cannot reach it. Supabase enforces
   read-only itself.
2. **Script.** `run-live.mjs` also accepts the token from that variable, and Credential Manager
   keeps working on Mason's PC. A new `--quiet` mode prints only pass/fail and each failing check's
   name and count, never the rows. The saved results stay on the runner and are never uploaded.
3. **Workflow `db-health-checks.yml`.** It runs:
   - weekly (Monday morning, Chicago time);
   - on every push to `main`, which covers each release and hotfix after it lands;
   - on demand (`workflow_dispatch`, from `main` only).

   A failure turns the run red and posts to `#crx-alerts` through the existing
   `slack-alerts.yml` (add the workflow's name to its list).
4. **Staging too.** After each staging `Database` run, the same checks run against staging
   through the existing `staging-db-readonly` login. This catches a bad migration before it
   reaches a release.
5. **Replace the checklist step.** `ship.md` Step 5 item 7 changes from "run the checks yourself"
   to "start the workflow from `main` after the live apply and wait for it to pass before the
   merge". The merge guard checks for a green run that started after the apply. The manual
   command stays as the fallback only for when GitHub is down.
6. **Docs.** Update the sweeps README, `SERVICES_AND_ACCOUNTS.md`, a `changelog.d` entry and the
   known-issues follow-up.

## Owner actions (Mason)

- Create the scoped token and add the environment and secret (step-by-step instructions in the PR).
- Mason merges the PR, because agents may not merge a `.github/` change (Taha is leaving). Scheduled runs start once the PR
  reaches `main` in the next release.

## Risks

- The token can still read every table in the live project. This is limited by the main-only
  environment and the quiet output.
- A failing check blocks release merges until it is fixed or reviewed and added to the allowlist.
  This is the same rule as today, now enforced automatically.

## Out of scope (follow-ups)

The migration apply, the live smoke tests and the schema refresh still use Mason's personal
token. Each needs its own scoped token or a move into CI.
