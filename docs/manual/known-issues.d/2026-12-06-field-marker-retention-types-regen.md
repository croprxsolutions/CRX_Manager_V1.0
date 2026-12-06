## 2026-12-06 — Regenerate database types after the field marker receipts change

**Severity:** LOW. **Area:** database types. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #2541 (PR #3175).

Once migration `20270418110000_keep_field_marker_create_receipts.sql` is applied, `src/types/supabase.ts` still lists the removed link from saved-marker receipts to fields. Nothing in the app uses it today, but a future query that embeds the field through a receipt would compile and then fail. Regenerate `src/types/supabase.ts` after the apply (at release) and delete this file in that PR.
