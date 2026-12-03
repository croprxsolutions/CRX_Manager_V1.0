## 2026-11-25 — Applicator price hide, step 1 (crew views): deferred review items

**Severity:** MED / LOW. **Area:** applicator price hide (crew read path, migration `20270308040000_applicator_crew_read_path.sql`). **Status:** ACCEPTED 2026-12-02 (re-checked in #2861: no cheap check can compare the crew views to their tables, the function-settings check belongs in the next migration touching those five functions, and the LOW proof gaps matter only if the step-1 proof script is reused, which CI does not). Reopen when a migration next changes the row rules of jobs, job_chemicals, job_field_shares or field_billing_defaults, or the five functions.
**Owner:** whoever builds step 3 (lockdown). **Tracked:** #2602 (merged into staging); contract `docs/plans/2026-11-25-applicator-crew-read-path-CONTRACT.md`, gate settlement sections.

Step 1 added four crew views (`jobs_crew`, `job_chemicals_crew`, `job_field_shares_crew`, `field_billing_defaults_crew`) that copy today's row rules and leave out prices, memo and split values. Sol rounds 1–4 were clean; these items were deferred, not fixed:

Re-checked 2026-12-01 against current staging. Fixed or moot since this was logged, so removed: the contract wording on `jobs_quote_section_id_fkey` (contract line 78 now says DEFERRABLE INITIALLY DEFERRED); the own-upload attachment delete case (now in `scripts/smoke/prove-applicator-crew-lockdown-real-schema.mjs`); the step-1 rollback script concern (step 2 is on staging, so the live undo is `scripts/smoke/applicator-crew-lockdown-reverse.sql`, which only restores the exact policies the lockdown wrote). Still open:

- **MED, by design: the views copy the row rules once.** A later migration that tightens who may read `jobs` (or the other three tables) must make the same change to the matching view, or crew keeps the old access through the view. The lockdown migration fingerprints the four views, so it refuses if they drift before it runs, but nothing checks them afterwards.
- **MED: no check pins the five functions' execution settings** (security mode, search_path) that read the crew views, and the lockdown migration says it changes no function. Only matters for a later migration that changes just those. A new check would need a new migration; not worth one on its own, so add it to the next migration that touches those functions.
- **LOW (proof gaps in `scripts/smoke/prove-applicator-crew-read-path-real-schema.mjs`, step 1's proof; fix only if that proof is reused):**
  - the billing-default comparison joins through the caller's field access
  - an identical read error before and after counts as unchanged
  - the office board comparison strips the protected values
  - the loader fixture uses a product that does not exist (foreign keys are skipped on purpose; no compared read needs the row)
  - reuse mode trusts the container name (the lockdown proof now checks name, networking and migration state; step 1's does not)

Re-checked again 2026-12-01 (staging b2c25a85c); nothing built, each item stays for the reason given:
- No open PR fixes any of these (searched open PRs touching the crew views or this file).
- Views-vs-base-tables check: no existing check script or CI guard compares the four views to their tables after later migrations, and adding one means a new migration or a new CI check, which is more than a small fix. Stays open.
- Function execution settings check: left for the next migration that touches those five functions (no migration just for it).
- The LOW proof gaps: `prove-applicator-crew-read-path-real-schema.mjs` is not run by any CI or check; it is only imported by the lockdown proof (itself manual). Not reused as a gate, so they stay unfixed.
