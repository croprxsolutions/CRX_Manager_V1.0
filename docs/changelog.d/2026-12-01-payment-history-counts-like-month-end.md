## 2026-12-01 — Payment History counts payments the way Month-End does (X3/X7)

Payment History and Month-End now count from one database list (`supabase/migrations/20270410120000_payments_received_one_list.sql`), so the count and the dollars match for any month, customer and date range. Mason's rule (1 Dec): a returned check stays in the month it was paid and comes off in the month it bounced (the day it was recorded in CRX); a closed month never changes.

- **Payment History:** "Active Payments" is now **Payments Received**, with the line "N payments, less M returned checks ($X)". A returned check stays counted on the day it was paid (its row says "Returned Nov 20" and where it comes off) and gets its own negative **Returned check** row on the day it was recorded, with the bank's date as text. A returned Prepay Credits check gets the same row. **Past months move back up:** October counts a check that bounced in November again (for example back to $1,000), the correction Mason asked for. The CSV adds a negative line per returned check, so its Active lines add up to the card.
- **CSV:** money columns are written from whole cents exactly ("1234.56"), and a returned check's line says **Returned** in the Active column. Payment History refuses to show totals it cannot add exactly (a clear "amount is too large to add exactly" message) rather than a wrong total.
- **Old payments table:** new writes must be whole cents and finite (a NOT VALID check; old rows are not checked or rewritten). An old row that is not a finite amount is left out rather than breaking every total.
- **Office** now sees the same totals and rows as admin (still no ⋯ menu).
- **Month-End:** numbers unchanged; text only. Payments Received and the "Payments reconciled" line use the same words as Payment History.
- Removed: `src/lib/prepayChecks.ts`, `src/components/prepay/PrepayChecksNote.tsx` and `loadReturnedCheckCredits` (the database list does their job).

Record: `docs/reference/migrations.d/20270410120000_payments_received_one_list.md`. Proof: `scripts/smoke/prove-payments-received-one-list-real-schema.mjs` on a local migrated database. Not applied to staging or live by this change.
