## 2026-12-03 — `edit_delivery` lets a sales rep with the Deliveries page turned off save ordinary edits

**Severity:** LOW. **Area:** Deliveries, permissions. **Status:** OPEN (found by a review of #2921-#2923; not changed there).
**Owner:** Mason (decision: should the database refuse these reps?).

`edit_delivery` checks only that the caller is an active admin or sales rep. The Deliveries-page switch is checked only when clearing a driver (20270225170000), so a rep with the page off who calls the function directly can still change a scheduled delivery's date, notes or lines. The screen hides the page from them. This was true before the #2921-#2923 fix and that fix does not widen it. A fix would add the same page check to every edit, which changes who may do what, so it waits for Mason's yes.
