## 2027-01-02 — Posting a split after one payer's invoice was deleted warns, and can still be posted

**Decision (Mason, 2027-01-02):** "Warn, let them post", on a card, to this question: when one payer's invoice in a split was deleted, should the app refuse to post the rest or warn first.
**Why:** posting a split bills only the invoices still in it, so the deleted payer was never billed and nothing said so. Sometimes the delete was on purpose, so it is not blocked.
**What this forbids/implies:** every screen that posts a split names the payer, the invoice and the amount before the post is confirmed. The database keeps accepting the post. Never turn the warning into a hard block without a new answer from Mason. The Split Billing page already refuses on its own screen; that is unchanged.
