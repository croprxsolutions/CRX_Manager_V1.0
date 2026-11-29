## 2026-11-29 — Count once: Sol round 8 fixes (#2679)

- Mason, 2026-11-29: "Yes, fix and run 9".
- Blend ticket screen: Undo Filing only acts on the application record of the ticket on screen. Switching to another
  ticket hides the button until that ticket's own record has loaded, and a confirmation opened for the previous ticket
  undoes nothing.
- `20270314150000_job_ticket_stock_count_once.sql` (not applied): application record numbers past 9999 in a year keep
  every digit (10000, not 1000); `service_role` can no longer write or truncate the retired-number list.
- The "no stock changed" message after Undo Filing names a linked job only when the ticket has one.

## 2026-11-29 — Count once: Sol round 9 fixes (#2679)

- Mason, 2026-11-29: "Yes, run 10".
- `reverse_application_record` takes an optional `p_expected_source_id`; Undo Filing sends the ticket on screen and the
  database refuses another ticket's record (`UNDO_WRONG_TICKET`), with no change. The two-argument version is dropped
  and the three-argument one keeps its grants; the rollback restores the two-argument version.
- Blend ticket screen: Create App Record refuses while the screen is still switching tickets, and a filing is tied to
  the ticket that was filed. The no-stock Undo message no longer names a job.
