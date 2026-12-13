## 2026-12-13 — Supplier PO import can reopen on a previous completion screen

**Severity** MED. **Area** Supplier purchase orders and receiving. **Status** UNVERIFIED in the browser. **Owner** Unassigned.

The success path closes the parent dialog without running the form reset. Source review indicates that staff may see the previous completion screen when starting a new import. Clear the finished display while keeping recovery available for any unresolved requests.

Found during review of #3613. The behavior predates that change.
