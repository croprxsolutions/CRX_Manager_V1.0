## 2026-12-07 — A tank shared between two applicators' jobs is not totalled by the database

**Severity:** LOW. **Area:** field application, tank gallons. **Status:** ACCEPTED.
**Owner:** unassigned. **Tracked:** PR #2620.

The applicator phone's gallon checks (PR #2620) count only the jobs on that applicator's phone. When
one tank also sprays a job assigned to a different applicator, a wrong "gallons left" reading
can pass without a warning, and the office's close review is what catches it (Mason accepted
this on 2026-12-07). Follow-up: a database-side check of each tank's total use. Rules:
`docs/plans/field-application/SPEC.md`, stage 6 step 5a.
