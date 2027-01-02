# Customer Transactions dates · #4086, #4087, #4088

December 15, 2026, staging 69dbcc017d. Local admin, invented invoices, 390 and 1440 px. Last 30d showed two invoices and $500. All Time cleared both dates and reported no transactions without a read. Last 30d and 90d included 31 and 91 dates. The last button extended to pixel 392 on a 360 px phone.

- In src/pages/CustomerTransactionReview.tsx hide All Time using the existing Logbook option. This report requires both dates. Ask for a customer and dates when missing. A selected customer with missing dates needs a date prompt. A reversed range needs correction. Neither can show rows, totals, downloads or a false empty result. Reserve No transactions for a successful empty read. Keep failed reads retryable and old responses out of a changed selection.
- In src/components/reports/ReportShell.tsx wrap the shortcuts. For Transactions and Logbook, count today in Chicago as day one and subtract 29 or 89 calendar days. Keep season, YTD and manual ranges. Leave other report pages alone.
- Existing staff access only. get_customer_transaction_review checks billing staff and filters by customer and inclusive dates. Logbook readers check existing report access and include both application date bounds. Keep server access checks, pagination, balances, export calculations and stored data unchanged. No new write paths. The existing balance is calculated within the range. How to label it and how write-offs are dated are separate follow-ups, outside this display change. The separate Reports controls and Sales Reports (#4024) need their own checks.
- Prove the original failures and corrected outputs in ARPayments.loadFailed.test.tsx and ReportShell.test.tsx, plus Logbook and paging regressions. Check dates, customer switches, cleared dates, retry, empty results and exports. Check the running local app on desktop and narrow phones with invented records. Revert the UI patch to roll back.

After independent challenge

- Use the inclusive rule in #4087. Replace the 31 and 91 date expectations and test Chicago evenings across both clock changes. When tested on Dec 15, the first dates should be Nov 16 and Sep 17.
- When a selected customer lacks either date, show “Select a date range”. When the end precedes the start, show “End date must be on or after start date”. Neither state can retry or export an old read, even if it finishes late. When an ordered range has no rows, show “No transactions”.
- Check src/components/reports/LogbookReport.tsx and its test for the same reversed-range problem. Both customer and FAA tests confirmed a false empty message before dates were complete. Share the prompt through src/lib/paymentDateRange.ts using its existing range check.
- CustomerTransactionReview requires Sol review.
