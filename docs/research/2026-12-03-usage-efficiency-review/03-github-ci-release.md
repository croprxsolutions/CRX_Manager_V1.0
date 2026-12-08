# Section 3 — GitHub setup, CI, and releasing (review 2026-12-03)

Read-only. Data pulled with `gh` on 2026-12-03 (about 14:00 UTC). Estimates are marked as estimates.

## 1. Summary

- CI itself is sound: median about 9 minutes, 84% success, with path-scoped "docs only" shortening. The repo is **public** (`gh api` -> `private:false`), so Actions minutes cost nothing. The cost is waiting and noise, not money.
- **Two required-looking gate workflows are completely broken and have been for a while.** "CodeRabbit final review gate" (82 of 82 sampled runs) and "Phase 3C Trusted Base Containment" (34 of 34) end in `startup_failure` on every PR (no jobs ever start). They are red noise on every PR and nobody acts on them. Either fix or delete.
- The release machinery is the most overbuilt part. Since 11-14 there were **18 version tags but only 2 real releases** (v0.1.0, v0.2.0; v0.2.2 is open now). The other 16 tags (89%) are `hotfix/*` PRs to main. About 5 are one-line "live-ledger stamp" doc PRs, and about 8 are fixes to the release or Taha-bot machinery itself (for example 5 `taha-ready-*` hotfixes inside 20 hours on 11-24/25). The release process is generating a large share of its own traffic.
- Throughput is high (about 27 staging merges per day, median open-to-merge 4 h, 40 of 150 PRs are 50 lines or fewer). Small PRs go through the same CI as large ones. The same 12-job CI pipeline runs on a 2-line doc stamp and on a 2,000-line feature, except where `ci-scope` calls it docs-only.
- Review backlog: 31 PRs open now. 7 are 1.5 to 8 days old, and the oldest are Taha-lane or "ready-for-taha" items waiting on him. The real queue is Taha's approval, not CI.

## 2. Findings

**F3.1 Two broken workflows fail on every PR (`startup_failure`).**
- Evidence: `gh run list --workflow coderabbit-final-review.yml` gives 82 `startup_failure` out of 82 in the sample, and `phase3-private-artifact-containment.yml` gives 34 of 34, both on `pull_request_target`. `gh run view 47122479699` shows `jobs: []`, so the workflow fails to parse or start. `pull_request_target` runs the default branch's copy of the file (main). I did not find the root cause. Both files exist on `origin/main` and `origin/staging`.
- Impact: Every PR carries a permanent red or failed entry in its check list. This trains everyone, agents included, to ignore red checks. That is a quality risk, since a real failure looks the same. The comment in `ci.yml` suggests the CI job "Phase 3C Candidate Containment (CI)" already runs the same containment inside `ci.yml` and passes (it is the first job of every CI run). So the second copy looks redundant.
- CodeRabbit is documented as optional (AGENTS.md; `.coderabbit.yaml` says "ADVISORY"), yet the 144-line gate workflow plus `coderabbit-final-review.cjs` plus tests still ship and still trigger on 11 PR event types.

**F3.2 CI is large but fast; the cost is the 12-job fan-out per push.**
- `ci.yml` is 928 lines. Jobs: containment, ci-scope, SQL validation, lint/typecheck/build, 3 unit shards, a unit "coverage" aggregator, regression tests, 2 Windows jobs, a final aggregator, and an `e2e-smoke` job that is `if: false` (dead, line 871).
- Run data (400 runs, 11-30 to 12-03): 336 success, 31 failure, 33 cancelled. Median 8.6 min, p90 13.3 min. A sample success run: 6 min of unit tests plus about 4 min of other jobs in parallel. Runs per day: 54, 138, 137, 71 (partial). Trigger mix: 303 PR runs, 93 staging pushes, and 4 release PR runs.
- Staging push runs (93 of 400, about 23%) re-run the same full CI on code that just passed on the PR. With staging protected by "up to date not required" (`strict_required_status_checks_policy: false`), a post-merge run is a safety net, but it is a full re-run each time.
- Failures: of 31 failed CI runs, none are infrastructure noise by name. They are mostly PR branches (`claude/*`, `taha/*`, `feat/*`). This is normal "the gate caught it" behaviour. The `release/next` PR failed twice today (see F3.7).

**F3.3 "Database" workflow (db-apply.yml): 96 failures in 400 runs (24%).**
- Failures are mainly `pull_request` runs on `claude/*`, `taha/*`, `feat/*` branches (about 90) plus 8 staging pushes. The failing step in the sample I opened is "Migration stamps". This matches the repo comments: "stamp check tells staging PR authors to leave it red" (#2806). So a check is designed to be red on staging PRs and authors are told to ignore it. A check that is expected to be red is noise by design.
- Also visible: `docs-check` stamp freshness fixed three times in a week (#2750, #2806, #2820).

**F3.4 Release flow runs on nearly every PR event, mostly doing nothing.**
- 12-01 to 12-03, 400 `release-flow.yml` runs, median 0.3 min, all success (cheap). `Release labels`: 311 runs, 220 skipped, avg 0.2 min. `Slack failure alerts`: 244 runs, **all 244 skipped**. `Release PR`: 400 runs, **251 cancelled**, 8 failed, 141 succeeded. `Taha ready bot`: 400 runs, 21 cancelled, runs every 30 min plus after every CI run (59 `workflow_run` in the sample).
- Impact: not minutes, but Actions-tab noise: roughly 1,000 workflow runs in 11 hours, of which fewer than 200 do anything. It buries real failures and slows human or agent triage (`gh run list` shows mostly junk).

**F3.5 Release cadence: hotfix-dominated, and the release machinery fixes itself.**
- Main merges since 11-13 (22 PRs): 2 release, 18 hotfix, 2 other. Tags: v0.0.1 to v0.2.1 = 18 tags, of which only v0.1.0 and v0.2.0 are releases; all others are hotfix PRs. v0.2.2 (PR #3012) is the third real release.
- Doc/ceremony hotfixes to main: #2732, #2325, #2101 are "live-ledger stamp" or "records APPLIED LIVE" PRs (each one is a PR to main, with a tag and a GitHub Release). #2732 is 7 additions / 2 deletions, 3 files; took 1h47m to merge.
- Machinery hotfixes: #2482, #2495, #2533, #2554, #2568 (the `taha-ready` bot, 5 hotfixes in 20 hours, 11-24 to 11-25), #2573 (own queue for release-gate), #2718 (workflow sync + two gate exemptions), #1866, #1858, #1924, #1954, #2094, #2087, #1818, #1875. Because workflows and secrets only load from main, every tweak to a bot has to ship to main as a hotfix before it can be tested. That is structural: a one-line bot fix costs a PR to staging (maybe), a hotfix PR to main, a tag, a GitHub Release and a back-merge.
- Release PRs: v0.1.0 (#1990, 631 files) was open 2 days 3 hours; v0.2.0 (#2727, 1,656 files, +170k lines) open 5 hours. #3012 (v0.2.2) is open now: 884 files, +87,647 lines, 100 commits. Nobody can review that by reading it, so the real controls are the staging gates, not the release PR.

**F3.6 Fragment system produces thousands of files.**
- `docs/changelog.d/` has 1,938 files on staging; `decision-log.d/` 176; `known-issues.d/` 30. `DECISION_LOG.md` is 6,883 lines. The release PR touches 884 files largely because of this (the release notes are generated from these, per `release-pr.yml`). The fragments avoid merge conflicts, which is a good reason. But "a new migration adds a `docs/changelog.d/` record in the same commit" (AGENTS.md) means every migration PR carries one more file, and a "stamp" PR to main exists because the live-ledger doc must be re-stamped after each live apply.
- The cost shows up in review noise (changedFiles inflated), agent reading cost, and docs-freshness hotfixes (F3.5).

**F3.7 PR size and gate cost.**
- Staging PRs 11-27 to 12-03 (n=150): median 288 changed lines; 40 are 50 lines or fewer; 66 are 200 or fewer; 21 are over 1,000. Authors: Mason's agents 121, Taha 25, bots 4. 25 are titled `docs` or `chore`.
- Only a docs-only classifier shortens CI. There is no "small PR" fast path: 24 PRs with 20 or fewer changed lines still pay the full ship-gate sequence (Luna and Sol are part of the policy for Sol-list files, so code paths are mostly the same cost for the same files, but docs, tests and tooling PRs also go through `ship.md`).
- Merge speed is healthy: median 4.0 h, mean 9.4 h, p90 27 h open-to-merge on staging; main PRs median 2.5 h. The slow tail is the Taha-lane PRs (open 3 to 8 days).

**F3.8 Open-PR backlog.** 31 open, 24 are staging-based by Mason's agents or Taha, 7 are 1.5 to 8 days old: #2537 (Taha, 8 d), #2620 (draft, 7.4 d), #2650, #2706, #2769, #2802 (draft), #2804. Six carry `ready-for-taha`: these wait on Taha's Approve, so the staleness is a human-queue problem. Two drafts (#2620, #2802, plus #3004) look parked.

**F3.9 Protection settings are lean and fine.**
- `protect-main`: PR required (0 approvals, code-owner review required), merge-only, strict up-to-date checks, required: Vercel, Lint/Type/Test/Build, SQL Migration Validation, Release flow guard (main), release-gate. `protect-staging`: PR required, merge or squash, required: Vercel, Lint/Type/Test/Build, SQL Migration Validation, repo-admin role can bypass via PR. `release-next` ruleset restricts the branch to the release bot. A disabled ruleset `only-mason-merges-main` is left over. Classic branch protection exists on main only. No merge queue anywhere.
- Fine and minimal. Note `strict:true` on main means the release PR must be rebased onto main again if main moves, which produces extra CI runs (F3.2 shows the release/next PR got two failed runs today at 11:15 and 11:21).

**F3.10 CodeRabbit and the Codex GitHub App.** `.coderabbit.yaml` is still configured with the `assertive` profile, a long file with pre-merge checks in `warning` mode. `request_changes_workflow: false` and AGENTS.md calls it optional, so it costs no gate wait, but if the app is installed it still reviews every PR and leaves comments that, per AGENTS.md, agents must "fix or refute every comment" and resolve. I could not see how many CodeRabbit comments land per PR (no access to threads at scale in this pass). The "CodeRabbit final review gate" workflow itself only adds red `startup_failure` noise (F3.1).

## 3. Suggestions

**S3.1 CUT or fix the two broken `pull_request_target` workflows (fixes F3.1).**
- Delete `coderabbit-final-review.yml` (+ `.cjs` and test) because CodeRabbit is optional and the gate has never run. Delete or repair `phase3-private-artifact-containment.yml` (the in-CI "Phase 3C Candidate Containment" job covers the same ground). Saves a red X on every PR and a source of "ignore red" conditioning. Risk: low, they never succeed, so they currently protect nothing; confirm no ruleset names them as required (they do not; `protect-main` and `protect-staging` list only the 5 and 3 checks above). Keeps: CI containment job, secret protection. Effort S. Needs a normal reviewed PR (it touches `.github/`, so Taha or Mason merges).

**S3.2 CHANGE: stop paying a hotfix PR for doc stamps (fixes F3.5, F3.6).**
- Fold "live-ledger stamp" into the weekly release PR or generate it in CI on `workflow_dispatch` or on a schedule, instead of a hand-cut `hotfix/doc-stamp-*` PR with a tag and a GitHub Release. Or make the stamp check a warning that does not fail until the release PR. Saves about 5 PRs on main (and as many tags) in three weeks; each costs about 1-2 h of agent attention. Risk: low; the stamp is documentation. Effort S-M. Also make `release-tag.yml` skip tagging for docs-only hotfixes so v0.x numbers mean something.

**S3.3 CHANGE: let bot and workflow tweaks be tested without a hotfix to main (fixes F3.5).**
- Today a workflow edit that needs secrets only runs from main, so each tweak is a hotfix (5 `taha-ready` hotfixes in 20 h). Allow `workflow_dispatch` on the staging copy for dry-run (no secrets, log only), or batch bot changes: a rule "no more than one `taha-ready` hotfix per day; test with the mock harness first". Saves roughly 8 of 18 hotfixes (estimate). Risk: low; the release-bot environment boundary stays. Effort M.

**S3.4 CHANGE: shorten CI for staging pushes (fixes F3.2).**
- 93 of 400 CI runs are post-merge pushes to staging that re-run the same jobs the PR just passed. Options: on `push` to staging run only lint/typecheck/build plus SQL validation, or skip when the merged PR's head SHA already passed (merge commit equal to tested tree). Saves about 23% of CI runs and the noise of cancelled or failed duplicates. Risk: medium-low: a staging push is where concurrent-PR interaction bugs surface; keep the full run for `main` pushes and for merges where another PR landed in the previous 10 minutes. Effort M. Not needed for cost (public repo), only for faster agent feedback.

**S3.5 CUT: remove dead and no-op work (fixes F3.2, F3.4).**
- Delete the `e2e-smoke` job (`if: false`, ci.yml line 871). Make `Slack failure alerts` (244 of 244 skipped) trigger only on `workflow_run` of failed runs (a conclusion filter in the trigger) or drop the `status` trigger. Add `paths-ignore` or event filters to `release-labels.yml` (220 of 311 skipped) so it does not spawn runs for every comment. Effort S. Risk: none, they do nothing today.

**S3.6 ADD: a small-PR fast lane (fixes F3.7).**
- Extend `ci-scope` so PRs touching only `docs/**`, tests, or `.claude/**` skip the Windows jobs and regression shards. Windows jobs only matter when guard hooks or paths change; `windows_ci` already exists as an output, so confirm it is actually false for pure doc or test PRs (the classifier fails closed to "run Windows" on any doubt). Saves about 3 of 12 jobs on about 25 PRs per week. Risk: low. Effort S-M.

**S3.7 CHANGE: cut the release PR size by compressing the fragments (fixes F3.6).**
- 1,938 changelog fragments mean a 884-file release PR. After each release, roll the consumed fragments into one dated file (or delete them, since git history keeps them). Saves agent reading and review cost on every release and speeds `git` operations and Graphify. Risk: low; release notes already generated into `CHANGELOG.md`. Effort M.

**S3.8 CHANGE: the db-apply "Migration stamps" red check (fixes F3.3).**
- Make the stamp check non-failing (neutral/warning) on staging PRs, as the code already tells authors to ignore it. It would then be green or neutral instead of expected-red. Required checks stay as they are (SQL Migration Validation). The migration-apply proof gate is untouched. Effort S.

**S3.9 CHANGE: tidy the rulesets.**
- Delete the disabled `only-mason-merges-main` ruleset; make classic main protection and ruleset `protect-main` agree (they duplicate required checks). Effort S, risk none. Not a merge queue: at about 27 merges per day and no up-to-date requirement on staging, a merge queue would add wait for no gain. Skip.

**S3.10 KEEP cadence, but publish one rule: weekly Thursday release is the only normal path to main; hotfixes only for production bugs.** Today the process logs 16 hotfix tags for 2 releases. That is a planning target, not a code change.

## 4. Working well, keep

- `ci-scope` classifier with fail-closed shortening, 3-way sharded unit tests, required checks limited to 2-3 names. Median CI 9 minutes is good for this repo.
- Cheap automation: `release-flow` (0.3 min), `daily-landing-summary` (67 of 68 success), `close-issues-on-staging-merge` (20 of 20 success), `release-tag` (idempotent, skips when not a release).
- Staging-first merge rhythm: median 4 h open-to-merge, 27 merges per day. Hotfix and release PRs go in 2 to 5 hours when Taha is available.
- Required checks and the main ruleset: PR required, no force-push or deletion, merge-only on main, strict on main. Keep exactly as is.
- Concurrency groups (cancel stale PR runs) keep the cancelled counts low and the queue short.
- `db-apply` path filtering (it only triggers on migrations, functions and baselines).

## 5. What I could not check

- Why the two workflows fail at startup (needs the run's annotation in the web UI; the API returned no jobs). The fix could be a one-line YAML problem.
- Actual runner-minute totals (job-level billable time) and the share of Windows time; the repo is public so I assumed no billing.
- Whether the CodeRabbit and Codex GitHub Apps are still installed (app settings, not visible with `gh`), and how many bot comments per PR; this needs the PR review API on a sample of PRs.
- Sol and Luna review wait per PR (that is in other sections' scope); I only measured GitHub-side time.
- Reason for each of the 31 CI failures; I only checked job names and a few branches.
- Data windows differ: workflow runs cover 11-30 to 12-03 (400-run cap, so about 3.5 days), PRs cover 11-27 to 12-03 (150-PR cap), main PRs 11-09 to 11-28 (100-PR cap).
