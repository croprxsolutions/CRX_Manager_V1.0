## 2026-12-21 — Issue #4207 on `claude/payments-combined`: Sol may run past round 5

**Decision (Mason, 2026-12-21):** Mason chose "Yes, until it passes" when asked in chat whether Sol may keep reviewing the combined Payments work.

**Sol rerun approved by Mason:** yes

**Why:** the branch combines ten Payments PRs, so the counter includes the Sol reviews of their earlier commits. The combined version has not had a Sol review of its own yet.

**What this forbids/implies:** Sol may rerun on this branch after each fix until no BLOCKER or HIGH remains. It does not allow a finding to be skipped, and the stop rules in `AGENTS.md` still apply.
