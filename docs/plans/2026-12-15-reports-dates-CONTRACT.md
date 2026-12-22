# Reports Library rolling dates · #4092

December 15, 2026. Staging 69dbcc017d. A local admin choosing Last 30d and Last 90d outside Logbook got 31 and 91 dates on desktop and phone. Both order and application readers include each endpoint. The last day stays today in Chicago, consistent with #4024 and #4087.

Change only the rolling presets in src/pages/Reports.tsx. Use the existing addDaysToDate helper with the single Chicago date already captured, subtracting 29 or 89 calendar days. Keep manual dates, seasons, YTD, All Time, server checks, permissions and stored values unchanged. Staff can use the same reports and records as before. Commission history still uses its existing end date. No writes or new business decisions. Reports.tsx requires Sol.

When Dec 15 is today, Nov 16 and Sep 17 are the first included days. The preceding date drops out of the result and its export. Replace the 31 and 91 date expectations in src/pages/Reports.commissionHistory.test.tsx. Prove failures first, then check both time changes, the Chicago evening and one-click midnight case. Exercise the main categories locally, including narrow phones and an invented boundary row. Keep the separate Sales Reports and Logbook changes on their own branches. Revert the preset patch to roll back.

After independent challenge

- September 30 ends windows starting September 1 and July 3. #4024 and #4087 count today as day one. In Reports.tsx, profitability (345), P&L (497) and sales history (628) pass the bounds to report readers. Commission orders (429) and posted applications (839) filter their respective dates directly.
- #4041 covers Sales Reports and Application Records (#4031). #4100 covers Transactions and Logbook (#4087). Review these together to minimize temporary differences. Mason decides landing order.
