## 2026-12-21 — Customer contact: Save again after an unconfirmed promotion can fail on an unchanged guard

**Severity:** LOW. **Area:** Customer contacts. **Status:** OPEN. **Owner:** unassigned. **Tracked:** found by the review of the lost-reply promotion fix.

When making an existing contact primary succeeds in the database but the reply is lost and the screen could not confirm it (the re-check also failed), pressing Save again runs the plain details update, whose "must still be a regular contact" guard no longer matches, so the save reports no rows were affected instead of retrying the promotion. Closing and reopening the contact shows the true state. The case is rare (a lost reply followed by a failed re-check), the outcome is a clear error rather than wrong data, and the fix touches the same save flow as the 2026-12-04 entry.
