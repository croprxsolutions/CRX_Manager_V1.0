## 2026-12-22 — Field Profitability footer no longer loses a cent per acre (#3406)

The footer Margin / Acre could show one cent too little when acres had decimals or an invoice's acres were split across fields (for example 40.10 + 50.20 acres and $903.00 showed $9.99 instead of $10.00). The page now adds the acres exactly and divides in whole numbers (`src/lib/fieldProfitabilityTotals.ts`), still cutting toward zero like the report's own rows. Which rows count, the money totals, the CSV and the database are unchanged.
