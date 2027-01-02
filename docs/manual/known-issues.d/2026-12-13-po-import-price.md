## 2026-12-13 — Supplier order import can shorten a unit price before validation

**Severity** HIGH. **Area** Supplier purchase orders and receiving. **Status** OPEN (parked while PO import is retired). **Owner** Unassigned.

The local document parser turned an invented price of $10.1234 into $10.12. The later whole-cent check cannot recover those digits. Preserve the supplied price through validation and ask staff to resolve fractional cents before saving.

Found during review of #3613. The behavior predates that change.

The PO-specific parser remains in the shared document service. Other document types are outside this finding. Purchase Orders no longer offers document import (#3789). Recheck before restoring it.
