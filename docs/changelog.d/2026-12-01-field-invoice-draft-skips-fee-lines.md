## 2026-12-01 — A reopened field application invoice no longer loads its fee lines as chemicals

Reopening a saved field application invoice loaded every saved line onto the Chemicals/Charges tab, including the application-service fee line and the fuel surcharge line (both saved with `is_application_fee`). The fee line stores its price in cents where a chemical stores its rate per acre, so a 10-acre job with an $8/ac fee showed and, on the next save, billed about $64,080 instead of $80. The screen now skips those two lines when it loads; every save already rebuilds them from the chosen application service and the fuel surcharge setting. Reported by Taha (Slack #crx-work, 1 Dec). Live had no field application invoices, so no data needs correcting.

Code: `src/pages/FieldApplicationInvoice.tsx` (draft load). Test: `src/pages/FieldApplicationInvoice.test.tsx` ("a reopened draft loads only its chemical lines").
