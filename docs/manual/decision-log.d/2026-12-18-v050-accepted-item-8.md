## 2026-12-18 — v0.5.0: accepted known issue 8 (zero-plan job reported at 0 acres bills its plan)

**Decision (Taha, 2026-12-18, keeping his 2026-12-07 rule; Mason's 2026-12-15/16 acceptance route).** Release apply review round 8 flagged that a job planned at 0 acres on every field, reported 0 on every field, completes and bills its plan. Taha kept his 2026-12-07 rule that such a job completes and bills its plan, and accepted the finding for v0.5.0.

**Why:** Field View pre-fills 0 for a 0-acre plan, so the database cannot tell an untouched field from a typed 0. Refusing an all-zero report would refuse every normal completion of a 0-acre-planned job (for example a units-only job from a quote). The real fix needs an app change (a blank box instead of 0, left out of the report) together with the database rule, and is planned after the release.

**What this implies:** both apply reviewer charters list item 8 with items 1 to 7, under the same scope (v0.5.0 release migrations only) and rule (a matching finding is MED tagged KNOWN-ISSUE; the list is emptied when the release ships). It covers only a zero-acre plan; a positive plan with 0 acres sprayed stays refused. Tracked in the v0.5.0 known-issues file on #4134.
