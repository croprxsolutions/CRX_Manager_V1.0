## 2026-12-13 — Supplier PO import can silently omit an edited line

**Severity** HIGH. **Area** Supplier purchase orders and receiving. **Status** UNVERIFIED in the browser. **Owner** Unassigned.

Source review found that the import screen filters for positive quantities. Clearing a matched quantity or entering a negative amount can exclude the line while another line permits a successful import. Require staff to resolve incomplete lines or explicitly remove them. Confirm in a browser with two matched lines.

Found during review of #3613. The behavior predates that change.
