## 2026-12-04 — Team Board edit form closes without a prompt after "task deleted"

**Severity:** LOW. **Area:** Team Board. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #3048 (Opus review note).

When a save finds the task was deleted by someone else, the form now stays open with the typed text and says so.
Pressing Escape, clicking outside the form or pressing Cancel still closes it straight away with no "discard your edits?" check, so the typed text can be lost by accident. This was already true before #3048.
