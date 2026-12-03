## 2026-12-02 - Team Board reminder record survives a deleted profile (#2715)

Migration `20270416040000_team_note_expiry_and_due_reminders` (not yet applied live): the reminder ledger's
recipient now clears to empty when a profile is deleted instead of deleting the "already sent" row, so a
reminder is never sent a second time to the fallback creator (Luna round 2). The Team Board also re-checks
the Central date each minute, so an open board drops an expired announcement at midnight.
