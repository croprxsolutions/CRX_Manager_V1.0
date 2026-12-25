## 2026-12-13 — Supplier PO import can reopen on a previous completion screen

**Severity** MED. **Area** Supplier purchase orders and receiving. **Status** OPEN (parked while PO import is retired). **Owner** Unassigned.

Reopening import after a successful two-order save showed the previous completion screen in a local browser test. Reset the finished display and preserve recovery for any unresolved requests. The test used simulated recognition and an isolated local database.

Found during review of #3613. The behavior predates that change.

This finding concerns the retired PO import dialog. Purchase Orders no longer offers document import (#3789). Recheck before restoring it.
