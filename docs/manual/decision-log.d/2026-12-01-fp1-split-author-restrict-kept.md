## 2026-12-01 — A field split's author link stays RESTRICT (FP-1 deferred item 3)

**Decision (Mason, 2026-12-01, "1 keep"):** keep `field_billing_split_versions.created_by ... ON DELETE RESTRICT` as the audit trail of who saved each split. A user who saved a split cannot be hard-deleted; staff deactivate users instead (the normal path, which already works).
**Why:** the split history is billing evidence; losing or nulling its author would weaken it, and hard-deleting a login is not a normal flow.
**What this forbids/implies:** do not change the author link to SET NULL or CASCADE without a new decision. Known issue 2026-11-25 item 3 is accepted, not open.
