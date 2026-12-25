## 2026-12-25 — v0.6.0: release apply reviews report three accepted known issues as tracked MEDs

**Decision (Mason, 2026-12-28, Slack DM):** "*Three rare findings (#4368, #4487, #4350):* OK to list them as known issues and fix them in the next release."

**Taha (2026-12-25, chat):** "go with recommendations". This answered a list and is not a separate sentence about these three. Its first item was to ask Mason to accept the three findings.

**Why:** an early run of the release's two apply reviewers on staging `f34cf913a` (2026-12-25) reported one HIGH in each of three v0.6.0 migrations. By reading the code, none is reachable in normal use and none writes a wrong money, stock, quantity or acreage figure. The files are already on staging, so they cannot be edited, and the apply gate accepts only a CLEAN report.

**What this implies:** the two apply reviewer charters list the three defects by object and file, for these three migrations only; a matching finding is MED tagged KNOWN-ISSUE and tracked in `docs/manual/known-issues.d/2026-12-25-v060-accepted-release-review-findings.md`. This is the route v0.5.0 used (#4146). Every other finding keeps its severity, and one that can write or keep a wrong money, stock, quantity or acreage figure is never covered. The list is emptied when v0.6.0 ships, and the three fixes go into the next release.
