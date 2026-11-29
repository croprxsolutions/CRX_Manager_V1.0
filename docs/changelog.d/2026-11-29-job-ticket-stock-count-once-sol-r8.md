## 2026-11-29 — Count once: Sol round 8 fixes (#2679)

- Mason, 2026-11-29: "Yes, fix and run 9".
- Blend ticket screen: Undo Filing only acts on the application record of the ticket on screen. Switching to another
  ticket hides the button until that ticket's own record has loaded, and a confirmation opened for the previous ticket
  undoes nothing.
- `20270314150000_job_ticket_stock_count_once.sql` (not applied): application record numbers past 9999 in a year keep
  every digit (10000, not 1000); `service_role` can no longer write or truncate the retired-number list.
- The "no stock changed" message after Undo Filing names a linked job only when the ticket has one.
