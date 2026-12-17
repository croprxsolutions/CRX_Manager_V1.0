## 2026-12-17 - The invoice PDF shows a returned check as its own line (no database change)

When a customer's check came back, the invoice PDF's activity log dropped the payment, or rolled every payment into one undated "Payments" line. It now keeps the payment and adds a "Returned check #..." line on the day the return was entered, as Payment History and Month-End do.

- **Amounts:** only this invoice's part of the check, taken from the recorded return. The lines end at the invoice's stored total due, or the log falls back to the stored totals as before.
- **Replacement payment:** it prints after the return, on the same day too, and "Paid in full on" shows its date. A returned check followed by a credit is not "Paid in full".
- **Prepay:** a returned check that had funded prepay takes back the prepay applied to the invoice in the same way.
- **Who sees it:** Print for admin and Office, and the emailed PDF. A sales rep cannot read returned checks, so a rep's own print still shows the stored total only.
- An invoice with no returned check prints as before.

Proof: unit tests for a full return, a check split over two invoices, a replacement payment, a credit after a return, prepay, and a rep's read. Not verified: a signed-in print against a real database. The emailed PDF changes only after `send-email` is deployed.
