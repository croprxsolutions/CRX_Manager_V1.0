## 2026-12-15 — A billed return line can be missing when the unit capitalization differs

**Severity:** MED. **Area:** Returns. **Status:** OPEN.
**Owner:** unassigned.

A local order and its posted invoice used different capitalization for the same gallon unit. The return source lookup returned no billed lines. A matching-unit example returned the expected six billed gallons. The lookup in `_return_line_lots_20270315` compares unit text exactly. The picker can only display rates supplied by that lookup. Confirm allowed unit equivalents before changing how the database matches invoice lines. No credit was issued.
