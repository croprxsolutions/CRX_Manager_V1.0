## 2026-12-20 — Bulk PO Import catalog matching

**Severity:** LOW. **Area:** Bulk PO Import. **Status:** UNVERIFIED (parked while PO import is retired).
**Tracked:** #4168 (closed as a duplicate), #3789 (closed as not planned).

The Purchase Orders page no longer opens the document importer. The suspected race between document processing and catalog loading was never reproduced. If import returns, test a delayed catalog load before enabling it.

The component and its tests remain for regression coverage. This UI change leaves the shared document reader, previous orders and browser retry records intact. Any future cleanup of those records needs a separate data retention decision.
