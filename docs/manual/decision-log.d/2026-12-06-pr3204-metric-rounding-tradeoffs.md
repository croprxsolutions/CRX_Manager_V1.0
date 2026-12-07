## 2026-12-06 — PR #3204: gram and milligram field pricing rounding trade-offs

**Decision (Mason, 2026-12-06), Sol rounds 3 and 4 on #3204:** The rounding of metric field-application lines produced a new HIGH in rounds 1 to 4, so per the contract Mason was asked the business trade-off.

- **Refuse long rates.** A gram or milligram product line's rate must have at most 4 decimal places, the precision the line stores. Save refuses a longer rate in plain words (`FIELD_APP_RATE_PRECISION`) instead of rounding it. Mason chose "Refuse it".
- **Year-end usage per unit.** The customer year-end summary lists a product once per unit, so amounts recorded in different units are never added together (`20270419190100_year_end_usage_per_unit.sql`). Mason chose "Fix report in this PR".
- **Split acres add up.** A split field's payer acres add up to the acres treated: shares round down to the hundredth and the leftover hundredths go to the largest remainders (`20270419190200_split_acres_add_up.sql`, fixes #2917 for every product). Mason chose "Fix the conversion fix now" after round 4.
