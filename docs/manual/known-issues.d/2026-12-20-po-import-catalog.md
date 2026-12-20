## 2026-12-20 — Check automatic product matching while the catalog loads

**Severity:** LOW. **Area:** Bulk PO Import. **Status:** UNVERIFIED.
**Owner:** unassigned. **Tracked:** #4168.

BulkPOImport loads the product catalog when the dialog opens. Document processing can start before the list finishes loading. Check whether a slow load leaves a known product unmatched and forces staff to match it manually. This is a source review finding. The quantity tests use a matched product.
