## 2026-12-14 — Issue #3608 on `codex/po-office` Sol round 8

**Decision (Mason, 2026-12-14):** “Yes, fix it and run Sol round eight on #3608.”
**Sol rerun approved by Mason:** yes
**Why:** An Office submit or cancellation that waits for a PO lock must not continue if Purchase Orders access is revoked, or if an admin or sales rep becomes Office without that access while the request waits.
**What this forbids/implies:** Recheck the actor’s current role and Page Access after the PO lock, prevent concurrent profile changes through commit, and prove the denied requests leave the PO, inventory, and activity unchanged. This covers one additional review; normal release and staging checks still apply.
