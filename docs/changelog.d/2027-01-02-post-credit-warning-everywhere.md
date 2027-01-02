## 2027-01-02 - Every screen that posts invoices warns about credit limits, and says what became of a draft

- **Credit limit.** The Invoices list, the sale page, the field application invoice, the unposted field invoices list and Office Cockpit's post all clean now name every customer over their credit limit in the post question. Staff can post anyway. A limit that cannot be read stops the post and says whose it is.
- **Split Billing** no longer counts a saved invoice twice, so it does not warn too early.
- **A sale split by field** that cannot post, because one of its invoices was deleted, voided or changed, now says so and how to bill every share again.
- **Lost connection.** When a post went through but the answer was lost, the invoice page says it is already posted.
- **The sale page** no longer calls a cancelled, voided or deleted draft already posted.

Screens only: no database change. Contract: `docs/plans/2027-01-02-post-credit-warning-and-clear-messages-CONTRACT.md`.
