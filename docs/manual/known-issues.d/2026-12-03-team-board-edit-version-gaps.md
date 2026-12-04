## 2026-12-03 — Team Board edit check can miss two saves in the same millisecond, and a lost reply looks like a conflict

**Severity:** HIGH (Terra's rating in review rounds 2 and 3; judged unlikely in practice). **Area:** Team Board. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #3037 (follow-up to #2958).

Saving an edit now refuses if someone else saved the task since the form opened. The check compares the task's last-saved time to the millisecond. Two gaps remain: (1) another person's save that lands in exactly the same millisecond as the version the form opened with would not be noticed, so that save could be overwritten; (2) if a save worked but its reply was lost, retrying shows "someone else changed this task" even though the edit took effect.

Fix: add a version number to team notes, or have the database set `updated_at` itself on every write. Either needs a database change.
