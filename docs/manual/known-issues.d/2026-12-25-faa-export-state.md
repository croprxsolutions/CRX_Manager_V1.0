## 2026-12-25 — FAA logbook exports leave out the county or state

**Severity:** MED. **Area:** Reports, FAA Aerial logbook. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** found in review of #3807; older than that change.

On screen, the FAA Aerial logbook shows county and state together. Its CSV prints the county without the state (except when a record covers several counties, where #3807 puts the state beside each one), and its PDF prints neither (`src/components/reports/LogbookReport.tsx`, the export column lists).

Likely fix: add a State column to the CSV, and County and State to the PDF if they fit the page.
