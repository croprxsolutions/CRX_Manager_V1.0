# Receivables display corrections · #4026 and #4027

Baseline origin/staging aed9e2bdfe on 15 December 2026. Both changes are read-only displays. Existing access, queries, eligibility, payment dates, discounts, posted records, permissions and saved requests stay unchanged. No database work. Reverting the UI change restores the old display.

## Payment Allocation

The badge uses invoice_date, a calendar date, and currently counts 24-hour periods from UTC midnight (PaymentAllocation.tsx 67–70, 279–315, 1141). Use the existing Chicago business day convention in dateUtils.ts and KI-18. Keep the current cutoffs above 30 and above 90 and clamp future or missing dates to zero. Use one Chicago day for every visible row, including if the read finishes after midnight. Compute age on each existing render from the shared Chicago businessToday and the invoice calendar date, using UTC date-only day numbers to avoid elapsed-hour drift. An idle page refreshes on its next interaction, like the payment date. No timer or new redraw that could affect the payment form. Invalid dates fall back to zero. Remove the unused cached age from PaymentAllocationEntry in src/types/index.ts, only used here. Never reload invoices, alter allocations or modify an explicitly chosen payment date to refresh ages.

## Accounts Receivable

The summary uses get_ar_aging for Chicago today (20270405130000_m8_office_role.sql 3759), unused prepayment cents and negative posted open credit memo balances. It currently converts each subtotal to dollars before subtracting (AccountsReceivable.tsx 70–117). Use exact signed whole cents through subtraction and formatting. Parse only total_outstanding as signed decimal dollars. Accept plain decimal text or an unambiguous whole-cent JSON number below the existing lossless bound. Read the two balance_cents columns directly as integer cents, accepting safe integers or integer text. Sum as bigint and show all four cards with formatExactCents. Refuse invalid, unsafe or fractional data using the existing failed-summary state. Keep the current null balance fallback and leave the net unavailable when a customer is excluded. No change to individual accounts or the ledger.

## Proof

Use invented inputs on PaymentAllocation and AccountsReceivable with their existing tests. Verify 30 and 90 stay unchanged through UTC midnight then become 31 and 91 at Chicago midnight in standard and daylight time, including a DST transition. Check a future date and preserved in-progress input. With $100 prepaid and $0.10 open credit, $100.09, $100.10 and $100.11 owed show -$0.01, $0.00 and $0.01 respectively. Check failure and excluded totals. Run existing date, payment, summary and regression checks. Verify unchanged prepayment and credit amounts and both numeric and decimal text fixtures. The age updates on the first render of the new date. No saved transactions required. Both screens require Sol review.

In addition to the shared type, expected files under src/pages are PaymentAllocation.tsx, PaymentAllocation.earlyPay.test.tsx, AccountsReceivable.tsx and AccountsReceivable.businessDate.test.tsx. No changes to database contracts or role access.
