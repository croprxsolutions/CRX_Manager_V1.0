**APPLIED LIVE 2026-12-10 05:19:47 UTC (11:19 PM Central, 2026-12-09)**, ledger version `20261210051947` carrying name `20270417190000_crew_customer_columns` (release v0.3.0, #3314, row 25 of 49; read-back 2026-12-10: 49 ledger rows, names equal the release files in stamp order). `20270417190000_crew_customer_columns.sql` (LF-normalized SQL sha256: `3e6f74ba8d6ec53f867be63dc2e5c90c30528069ea37639440ad4435980afb43`). Crew customer columns (contract `docs/plans/2026-12-06-crew-customer-columns-CONTRACT.md`; closes Taha's #2802 MED 1).

## What changes

A new read-only view `customers_crew` (owner `postgres`, `security_barrier`; `SELECT` to `authenticated` and `service_role`, nothing else for `PUBLIC`, `anon` or `authenticated`; the read-only `metabase_ro` keeps the SELECT it inherits on every `public` relation and gets 0 rows, as on `jobs_crew`) exposes `id, farm_name, account_number, phone, contact_name, shipping_address, is_active` (field list: Mason, 2026-12-06). Its row filter is the two earlier `customers` read rules verbatim, OR'd with "the current role bypasses RLS", so every user sees through it exactly the customer rows they could read before. `customers_select` keeps only `is_admin() OR is_office() OR is_sales_rep()`; `customers_select_location_dispatchee` is dropped. Crew screens (Jobs, Job Detail, Dispatch, Field View, Record Book, field sheet, field maps) read `customers_crew` in the same PR.

The preflight refuses autocommit, an existing view, a missing `jobs_crew`, any extra or changed `customers` read rule, and RLS off or forced on `customers`; it holds `customers` ACCESS EXCLUSIVE to commit (1s lock_timeout; on timeout nothing changes and the apply is re-run). The postflight checks one office-only read rule, the view's owner, options, exact seven columns and grants (no write privilege for `authenticated`, no SELECT for `anon`), then prints `POSTFLIGHT_OK`.

## Behavior and recovery

Applicators and dispatched crew stop receiving private customer columns (commission split, prepay balance, credit limit, terms, notes, finance charges, email, billing address, city/state/zip, acreage, pricing tier, default service). Admin, office and sales rep reads of `customers` are unchanged. No data, write policy, grant on `customers` or function changes. `get_notes_for_entity('customer', …)` now returns nothing to crew (only office customer pages call it). From the live apply until the new app reaches a crew device (release merge, deploy, service worker swap), the old app shows crew blank farm names and an empty farm filter; nothing is saved wrong. Apply it right before the release merge.

Before the new app is deployed, a reviewed corrective migration may run `scripts/smoke/crew-customer-columns-reverse.sql` (refuses unless the database is in the state this migration left; restores both rules and drops the view). After the new app is deployed, recover forward by correcting the view, never by restoring the old rules (that re-opens every column to crew).

## Proof

`node scripts/smoke/prove-crew-customer-columns-real-schema.mjs` (Docker, network-disabled, migrations replayed up to this file, crew read-path fixture plus an office user and a 30-day-old job). Success prints `CREW_CUSTOMER_COLUMNS_PROOF_PASS`.
