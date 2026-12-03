## 2026-12-02 - Team Board: announcements expire, dated notes are tasks, due-date reminders (#2715)

Mason's three #2715 decisions. Page: an announcement past its last day (Central date) leaves the board,
Pinned, My Tasks, the counts and Stale Tasks, and is listed under History › Expired announcements; editing
its date forward brings it back. Announcements are never overdue. Notes and announcements with a due date
or an assignee get the same checkbox as To-Dos (same creator/assignee/admin rule). Database (migration
`20270414100000_team_note_expiry_and_due_reminders`, not yet applied live): new `team_note_due_reminders`
ledger and `send_team_note_due_reminders()` hourly cron (every hour at :15) that sends an in-app reminder 3
days before, on and 2 days after the due date to the active assignee, else the active creator, once each;
`get_team_workload` and the dashboard's team action items leave out expired announcements, and Workload
overdue leaves out announcements.

Stamp re-check (2026-12-02, America/Chicago): read-only `list_migrations` on the live project shows 1348 rows, newest `20261128193152`, unchanged since the 2026-12-01 stamp; `CURRENT_STATE.md` and `KNOWN_ISSUES.md` ledger stamps moved to 2026-12-02 with nothing else stale.
