## 2027-01-01 - P&L: cents, and what makes up Commissions

Reports > Financial > P&L now shows every amount to the cent, on the cards and in the table.

Commissions opens from its card and from its table row. The window lists, for the same dates as the P&L, each
rep's commission earned on the day it was billed and each return adjustment: taken back when a credit was issued,
given back when that was undone (the credit voided, or the delivery fixed). It shows the three totals (earned, return adjustments, net), and each
entry's date, rep, order or job and amount, with the invoices of an earned one (a return is recorded by order, so it
names no invoice). Order and invoice numbers open in a new tab, so the report stays put.

- The net always equals the P&L's Commissions. The window's answer carries the P&L read at the same moment; when
  the figures changed since the page was loaded, the page is brought up to date and the window says so.
- Dates with no activity say so. A failed load shows no figures and offers Try again. An answer for dates that
  have since been changed is dropped.
- The P&L itself no longer keeps showing old figures under new dates, and has its own Try again.
- The CSV export is unchanged. Only an admin sees the P&L, as before.

Needs the database change `20270509130000_pnl_commission_detail` first. Without it the P&L still loads, and the
Commissions window says the detail could not be loaded.

Files: `src/pages/Reports.tsx`, `src/components/reports/PnlReport.tsx`, `src/components/reports/PnlCommissionDetail.tsx`,
`src/lib/pnlCommissionDetail.ts`. Tests: `src/pages/Reports.pnl.test.tsx`; browser proof
`scripts/local-app/e2e/pnl-commission-detail.spec.ts`.
