## 2026-12-06 — #3198: ship the one-time SQL runner with two documented limits; no more review patch rounds

**Decision (Mason, 2026-12-06, plain reply "3198 ship"):** ship `scripts/run-prod-sql.sh` as it is, with no further Terra patch rounds. See `2026-12-06-pr3198-listed-functions-kept.md` for the earlier "keep list" decision.
**Why:** Terra kept finding new variants of the same static-check approach; every real finding through round 12 was fixed with a test.
**What this forbids/implies:** the two limits stay documented in the script header and runbook: (1) code already in the database (triggers, views, listed app functions) is trusted, and the reviewer checks the tables and functions a load touches; (2) apply-once is per user and computer, so never apply an approved file from a second machine. Tightening the checks later is a new PR.
