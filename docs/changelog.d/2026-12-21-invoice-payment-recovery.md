## 2026-12-21 - Record Payment on an invoice warns about a payment whose confirmation was lost (#4264)

- When the reply to a payment recorded on an invoice is lost, the form locks to that payment and says it may already be saved. Record Payment sends the same payment again, which cannot save it twice.
- After a reload, in another tab or on another invoice, Record Payment shows the earlier payment (farm, invoice, amount and date) to check before a new one can be entered. The rest of the invoice page keeps working.
- The invoice page and Payments share the warning, so a payment lost on one shows on the other. A payment confirmed or refused after the employee left the page is no longer missed.
- If another tab settled a payment since the invoice was opened, Record payment reloads the invoice first.
- Going live: settle any payment whose confirmation was lost, then close or reload every open invoice and Payments tab. An older tab does not check the warning.

No database, permission or payment calculation change.
