## 2027-01-01 — The P&L's commission line can be read entry by entry (database step)

- A new read-only report function gives an admin the entries behind the Commissions line of the Bottom Line P&L for the same dates: commission earned on each billing day, commission taken back or given back after a return, and the net. Each entry names the rep, the order or field job, the day it counts and, for earned commission, that day's invoices.
- It brings the P&L's own figures from the same moment and refuses to answer if its entries do not add up to them to the cent.
- Nothing else changes: no commission, payout, return, invoice or existing report. Database change `20270509130000`, not applied yet. The screen that uses it follows in its own change.
- Checked in a local database with invented sales: $185.40 earned, less $2.38 and $12.00 is $171.02, less $17.36 is $153.66, and $165.66 after the $12.00 credit is voided; part and split billing, old returns, a field job, random sales and dates, and every other role refused. Not checked against live data.
