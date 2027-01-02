## 2026-12-21 — Standalone Payments maximum (#4251)

**Decision (Mason, 2026-12-21):** Stop payments above $9,999,999,999.99 before saving on the standalone Payments screen.
**Why:** The payment audit description in 20270429001200_check_receipt_scope_and_binding.sql uses numeric(12,2), so larger payments fail during saving.
**What this forbids/implies:** Keep the draft available for correction and show the limit. Do not send an oversized payment or change the database, pricing or payment permissions.
