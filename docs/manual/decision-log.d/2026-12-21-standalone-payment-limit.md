## 2026-12-21 — Standalone Payments maximum (#4251)

Mason chose to stop any payment above $9,999,999,999.99 before saving. The payment audit description in 20270429001200_check_receipt_scope_and_binding.sql uses numeric(12,2). Keep the draft available for correction and show the limit. No change to the database, pricing or payment permissions.
