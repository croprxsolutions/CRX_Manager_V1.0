## 2026-12-22 — Existing spots the new repeat-bug lint rules grandfather

**Severity:** MED. **Area:** many screens. **Status:** OPEN. **Owner:** unassigned.

Found by the repeat-bug review (`docs/audits/2026-12-22-repeat-bug-checks.md`). The new lint rules stop NEW cases; these existing ones are left alone because they sit on money, stock or login screens.

- **Number boxes that turn a blank box into 0 or NaN** (`no-blank-to-number-input`), 16 boxes in 11 files: QuickDeliveryModal, BlendTicketDetail, DeliveryDetail (3), FieldApplicationInvoice, FieldStop, InvoiceDetail, NewDelivery, NewVendorBill, OrderDetail (3), QuoteBuilder, Rebates. Emptying one rewrites it to 0, so typing "0.05" after clearing can become 5 (same class as the 12-16 QA bug). Fix: use `NumberBox`, then delete the file from `LEGACY_VIOLATION_FILES` in `eslint-local-rules/rules/no-blank-to-number-input.cjs`. Money screens: Mason decides.
- **Busy flags not reset in `finally`** (`busy-flag-reset-in-finally`), 12 spots in 10 files: LoginPage, ResetPasswordPage, AppliedRecordsManager, FieldWorkReview, SaleRep, ProductStockSplit, TagsManager, NewDelivery, PaymentAllocation, VendorBillDetail. A read that throws (not one that returns an error) leaves the spinner on until reload. Fix: wrap in `try/finally`, delete the file from the rule's list.
- **FixDeliveryModal replay effect** is grandfathered in the `stale-reply-guard` rule's own list: its late reply is harmless today but it sits on the delivery-undo money screen.
