## 2026-12-08 - Agent tooling: pr-readiness excuses a cancelled check that a newer successful run skipped

What changed: `scripts/pr-readiness.mjs` now also lists a check whose own conclusion is `cancelled` under "cancelled, passed later" when the same check was skipped or neutral (or passed) in a newer run that ended `success`, is the same workflow file, and was created after the cancelled check's run last started. These are the same guards #3311 put on failed checks. Before, only a later SUCCESS excused a cancelled check. The run list for the head is now read page by page instead of only the first 100 runs. When the runs cannot be read, a skip excuses nothing; only the older rule (a later SUCCESS by start time) still applies.

Why: issue #3310. On PR #3242 a cancelled "E2E Smoke Tests" row stayed bad although the newer successful run skipped that job by design, which the merge gate already treats as green.

Proof: `scripts/pr-readiness.test.mjs` adds the #3242 shape; it fails on the staging script (1 bad) and passes on the new one, and the same file asserts that a failed or other-workflow newer run, a re-run of the cancelled run, or missing run data keep it bad. Live `npm run pr-readiness -- 3242` now reads 0 bad.
