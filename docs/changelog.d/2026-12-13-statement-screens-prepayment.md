## 2026-12-13 - Statement screens show available prepayment (#3629)

- Statement PDFs (single, batch print) and statement emails now show the customer's available prepayment and subtract it from the amount due, the same way credit memos already work. The label stays "Net account position".
- Emailing statements to several customers now builds every selected statement first and sends nothing if any one fails, naming that customer.
- A new "Send again" button re-sends a corrected statement even when one already went out for that date. The automatic send key changed (adds -v2), so earlier sent emails are left alone.
- The overdue-reminder hold now also counts available prepayment: a customer whose credit memos plus prepayment cover the whole overdue total is held, partial cover still reminds.
