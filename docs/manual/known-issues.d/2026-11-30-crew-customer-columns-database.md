## 2026-11-30 — Crew can still be sent private customer fields by the database

**Severity:** MED. **Area:** customer records for applicators and dispatched crew (`customers` read rules). **Status:** OPEN.
**Owner:** Mason. **Tracked:** #2802 (Taha's review, MED 1).

#2802 stopped Job Detail from loading every customer column for crew, so the page no longer
receives a customer's commission split, prepay balance or credit terms. The database rules still
let applicators and dispatched crew read every column of the customers on their recent jobs,
so this closes the page leak, not the data leak.

Fix (its own PR, like drivers already have): give crew a narrow customer lookup (name, account
number, tier, default service) and take the applicator and dispatched-crew branches out of the
customer read rules. Delete this file in that PR.
