## 2027-01-02 - Posting a split warns about every payer's credit limit, and about a deleted invoice

Posting one invoice of a split posts all of them. Two things are now said first. Neither blocks the post.

- **Credit limit.** The invoice page checks every payer the post bills, not only the one on screen, and names each one who is over. Continue Anyway covers only the warnings it showed. A limit that cannot be read still stops the post.
- **Deleted invoice.** When a payer's invoice in the split was deleted, the post question names the payer, the invoice and the amount that will not be billed, and staff can post anyway (Mason, 2027-01-02). This is on the invoice page, the field application invoice, the Invoices list and the sale page. If the check fails, the question does not open.
- **Credit amounts counted once.** The post check added the invoice to a balance that already included it, so it warned too early and showed too large an amount. This is corrected for single invoices too. New orders are checked as before.

Screens only: no database change. Contract: `docs/plans/2027-01-02-split-post-names-every-payer-CONTRACT.md`.
