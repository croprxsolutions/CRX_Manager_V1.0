## 2026-12-04 — Office Log call and fully returned deliveries (#2778, #2782 audit fixes): open follow-ups

**Severity:** LOW. **Area:** `20270416050000_office_calls_and_returned_unbilled.sql`, customer page, Delivery Detail. **Status:** OPEN.
**Owner:** Taha. **Tracked:** this PR; audit 3 Dec (#2778, #2782).

- **Office still gets no Prep card on a customer page.** `get_customer_prep_card` accepts an admin or a sales rep only, so it is refused for Office (since M8). Not widened here (Mason's rule covered Log call); same family as #2927 and #2971.
- **Delivery Detail still offers "Create invoice…" on a fully returned, never-billed delivery.** It is no longer on any Unbilled list, but its own page still says nothing bills it; the click is refused with `UNBILLED_ALL_RETURNED`. Nothing is billed.
- **Apply path, as #2832 (Q-A):** the guards assume one transaction that stops at the first error (`psql -1 -v ON_ERROR_STOP=1` or the migration runner).
