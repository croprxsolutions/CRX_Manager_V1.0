**LOCAL CANDIDATE — NOT APPLIED.** `20270507080000_field_billing_list_and_double_bill.sql` (canonical LF SQL sha256: `ae52a5d229b6d19bd52524928135c1786ac40b4cba8a478bedc47f0e587872a9`). Field job billing (slice 3): two things the walk through the screens found.

- Re-emits `refresh_watchdog_flags` (it starts only from the body of `20270504070000`, pinned by md5 before and after, with that file's argument types and exact grants; argument defaults are not checked, and it writes that file's own): flag 3 only, the invoices one tank-stock billing made count once in "Possible Double-Bill", and the invoice of a blend ticket of that job counts beside them while one of them is live.
- Adds the read-only `get_field_jobs_on_hold()` (`authenticated` only; admin, and a sales rep whose Jobs page is on).

**Order: after `20270504070000` (Watchdog label units) and `20270507023000` (field job invoices).** Without either it refuses and changes nothing. The repository's rules do not allow a migration to edit a function's text in place, so it carries the whole body and starts from that one only.

It also refuses when the activity feed's insert rule is not word for word the one `20270507023000` wrote: it is the last of these files, so the last place to notice.

Contract: `docs/plans/field-application/CONTRACT-field-billing.md`, "After PR 2: the list and the double-bill check". Proof: `FIELDBILL_CONTAINER=fbill-proof node scripts/smoke/prove-field-billing-list-and-double-bill-real-schema.mjs` (Docker, network off). Rollback: `scripts/smoke/field-billing-list-and-double-bill-reverse.sql` (one transaction, as postgres; refuses while a later migration is in the ledger or when a body is not the one this file wrote; puts back `20270504070000`'s body and takes its own ledger row out). It changes no row.
