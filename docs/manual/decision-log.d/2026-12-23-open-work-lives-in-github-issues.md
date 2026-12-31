## 2026-12-23 — Open work lives in GitHub issues

**Decision (Mason, 2026-12-22):** open work lives in GitHub issues, plus one short To-Do List (`docs/manual/TO_DO_LIST.md`) for his priorities. This replaces his 2026-11-22 rule of one repo file per new known issue.
**Why:** the same work was written in several places, and finished items stayed on the lists.
**What this forbids/implies:** never add a file to `docs/manual/known-issues.d/`; create an issue. `KNOWN_ISSUES.md` holds accepted risks and an index of the old KI numbers, because code and migrations cite them. An issue closes only when its fix is proven live or it duplicates another. Labels: `fix soon`, `not now`, and one `topic:` label each. Anything touching money, stock, customer data, logins, permissions or legal spray records is never `not now`. The repo is public, so security details and private facts go to Mason, not into an issue.
