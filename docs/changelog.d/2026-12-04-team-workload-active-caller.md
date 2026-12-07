## 2026-12-04 - Require an active profile for Team Board workload

The workload summary uses the Team Board's active-profile check for every caller (#2962). The summary and its counts stay the same for active staff across all five Team Board roles.

The Workload view rendered a readable failure and retry button for SQLSTATE `42501` in a focused component check. The real-schema proof (`node scripts/smoke/prove-team-workload-active-caller-real-schema.mjs`) replayed the full migration chain and printed TEAM_WORKLOAD_ACTIVE_CALLER_PROOF_PASS on 2026-12-04.
