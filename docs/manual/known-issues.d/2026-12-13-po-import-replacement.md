## 2026-12-13 — A previous supplier document can replace a newer review

**Severity** MED. **Area** Supplier purchase orders and receiving. **Status** OPEN (parked while PO import is retired). **Owner** Unassigned.

The local browser displayed the first file’s results after a second file was selected while recognition was still running. Keep the latest selection and ignore replies for a superseded file. The test used simulated recognition and an isolated local database.

Found during review of #3613. The behavior predates that change.

This finding concerns the retired PO import dialog. Purchase Orders no longer offers document import (#3789). Recheck before restoring it.
