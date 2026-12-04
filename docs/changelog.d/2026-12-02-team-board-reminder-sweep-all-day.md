## 2026-12-02 - Team Board reminder sweep runs every hour, all day (#2715)

Migration `20270416040000_team_note_expiry_and_due_reminders` (not yet applied live) schedules
`team-note-due-reminders` at `15 * * * *` instead of a 05:15–17:15 CST window. Luna round 1 found that an
item dated for today after the last daytime run never got its due-day reminder. Reminders are in-app
notices, so an overnight run is harmless; the ledger still sends each reminder once.
