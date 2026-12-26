## 2026-12-23 — Profitability CSV can hold the previous dates while a new range loads

**Severity:** MED. **Area:** Reports > Profitability > Export CSV. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** found by the final review of PR #4635; no issue of its own yet.

After the dates change, Export CSV stays clickable until the new figures arrive (`src/pages/Reports.tsx:1725` turns it off
only when a report failed, not while it loads). A click in that moment saves the previous range's figures with no warning.
The Financial tab's button has the same gap for most of its reports (`:1768`). Likely fix: also turn the button off while
`loading`. Read in the code, not reproduced.

Also noted, LOW: `get_profitability_report` treats an empty grouping choice as By Month instead of refusing it. The app
always sends a choice, so no screen reaches this.
