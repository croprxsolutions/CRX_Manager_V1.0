## 2026-12-14 - Duplicate check warnings (#3559 item 1)

- ACH, wire and other non-check payments can share references without triggering a duplicate check warning.
- Record Payments, Invoice Detail and Prepay Credits keep unconfirmed saves in the same browser tab. After a reload, entering the same details retries the original payment. Changing the details starts a separate payment.
- Record Anyway confirms only the check and payment details reviewed. Changing the invoice allocation, prepay split or matching receipts requires a new confirmation. Retrying a successful save returns the same receipt without another override entry.
