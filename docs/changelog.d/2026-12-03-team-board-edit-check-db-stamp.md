## 2026-12-03 - Team Board edit checks use a database stamp (#3037)

The database will advance a task's edit stamp whenever the task actually changes, including pinning and deletion. A retry whose earlier save already landed reports success; a changed task keeps the draft open, and a deleted task closes the form and refreshes the board. Migration `20270416130000_team_note_updated_at_owned_by_db` is a local candidate and has not been applied.
