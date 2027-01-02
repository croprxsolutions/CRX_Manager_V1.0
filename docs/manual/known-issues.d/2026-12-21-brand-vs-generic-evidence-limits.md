## 2026-12-21 — Brand vs Generic evidence: accepted limits

**Severity:** LOW. **Area:** Product comparisons. **Status:** OPEN, page off for staff.
**Owner:** CRX engineering. Contract: [current evidence](../../plans/2026-12-21-cmp2-current-evidence-CONTRACT.md).

1. Digits for close matches count only once the registry holds EPA's newest label. Most registrations have no label date on file yet, so an admin accepts EPA's label first and then checks the digits. A preview of a manual review does not say that it supports exact matches only.
2. A manually reviewed size keeps its "Manually verified" line and shows neither label-check notice. The manual-review page is not shipped.
3. A distributor's number is separate from its base registration. A cancelled base does not withhold a product sold under the distributor's own number until that number is looked up.
4. If EPA ever sends a wrong future label date, close matches for that number stay off. Prices from exact matches are unaffected.
5. A family-wide saved copy that is invalid for two reasons shows the general reason first, and the review preview lists each choice as it is now, not as it will be after the change (#4167 points 1 and 3).
6. A saved manual choice names its product only inside its history record, with no database link to it (#4167 point 5). Products are retired, not removed, so nothing is lost today.
7. Before turning the page on, time every read on real-sized data and refresh the schema registry after the live apply (#4167 point 7).
