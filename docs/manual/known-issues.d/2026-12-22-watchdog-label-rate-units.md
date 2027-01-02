## 2026-12-22 — Watchdog's over-label flag skips a rate in a different unit than the label maximum

**Severity:** MED. **Area:** Watchdog, label rates. **Status:** OPEN.
**Owner:** unassigned.

`refresh_watchdog_flags` raises `rate_over_label` only when the job line's rate unit and the product's label-maximum unit are the same unit, allowing for spelling ("pints" and "pt"). A line in dry ounces against a maximum in pounds, or in fluid ounces against pints, quarts or gallons, is never compared with the maximum (Watchdog can still flag it against the suggested rate). Two lines of the same product are also not added together. The job and field invoice screens now do both and warn; Watchdog does not.

The fix is a new migration that converts units of the same kind in that function, reading a bare "oz" from the product's form, as Rate Review's `_product_rate_max_unit` already does. It adds flags for past jobs too, so check the count before release.
