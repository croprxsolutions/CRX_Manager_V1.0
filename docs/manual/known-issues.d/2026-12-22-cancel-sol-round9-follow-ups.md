## 2026-12-22 — Smaller edge cases left in the quick-delivery cancel (Sol round 9)

**Severity:** MED and LOW, all rare. **Area:** Deliveries and invoices. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** the PR that fixes cancelling a quick delivery with a draft invoice (migration `20270502170000`).

- **Old split-invoice payment link not checked (MED, money).** The "money recorded" check covers a payment allocation tied to the invoice or its lines, but not the older `split_invoice_id` link. A draft reachable only by that old link could be zeroed while the allocation still points at it. Add that link to the check and a proof case.
- **Possible deadlock (MED).** A rep's cancel locks the order's invoices before the delivery change; a draft-invoice save locks in the opposite order. If they collide, the database aborts one with an error (no data lost). Take the locks in the same order as the invoice save, or use the no-wait lock and show the retry message.
- **Stale page access (MED, was already true before this change).** A rep whose Deliveries access is removed while the cancel dialog is open can still submit it. See the cancel-dialog note.
- **Migration must run in one transaction (LOW).** The postflight check assumes a single transaction; an autocommit apply could leave the new body installed if the check fails. The governed apply always wraps it.
- **Proof gaps (LOW).** The bulk case does not truly run both processing orders; the proof does not check the stock ledger; the wording check reads source text only.
- **Two notes to correct (LOW).** The cancel-dialog note over-describes the bulk dialog (it already blocks closing while saving); the refusal-names-no-invoice note should say the rep refusal deliberately names none.
