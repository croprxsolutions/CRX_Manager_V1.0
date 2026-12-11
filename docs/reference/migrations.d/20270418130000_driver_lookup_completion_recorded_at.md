**APPLIED LIVE 2026-12-10 05:19:56 UTC (11:19 PM Central, 2026-12-09)**, ledger version `20261210051956` carrying name `20270418130000_driver_lookup_completion_recorded_at` (release v0.3.0, #3314, row 34 of 49; read-back 2026-12-10: 49 ledger rows, names equal the release files in stamp order). Issue #2395. `20270418130000_driver_lookup_completion_recorded_at.sql` (SQL sha256: `a96c1eb01513d930ddd8f96522904f225b40390f099b4c8a6ecda7524224a194`). Records when a delivery enters completed and uses that timestamp to retain farm contacts through the next Chicago day.

The database sets the timestamp and discards values supplied by callers. Existing completions use the ticket time. The ticket still sets the delivery and invoice dates. The lookup keeps its per-farm access rules, public response, and current grants. Mason approved leaving every screen as it is.

## Proof and release

Run `node scripts/smoke/prove-driver-lookup-completion-recorded-at-real-schema.mjs` from the checkout root on a host with Docker. Success prints `DRIVER_LOOKUP_COMPLETION_RECORDED_AT_PROOF_PASS`. Claude owns this run and the browser paper-ticket check in the [behavior contract](../../plans/2026-12-02-driver-lookup-completion-recorded-at-CONTRACT.md).

This change adds `completion_recorded_at` to the `deliveries` types in `src/types/supabase.ts` and registers the `get_driver_customers` smoke (chain `smoke-driver-farm-lookup-chain.sql`, prover `prove-driver-lookup-completion-recorded-at-real-schema.mjs`) under `specs` in `scripts/smoke/smoke-specs.json`.

Before live apply, compare the existing delivery trigger definitions and enabled modes, plus the delivery and customer policy hashes, against the expected release schema. Recheck stamp order. Apply in a quiet dispatch window. A lock-timeout failure rolls back. After apply, verify the pinned bodies, enabled trigger, and at least one natural completion with a stamp. Check for missing stamps among deliveries that entered completed after the apply.

## Recovery

For a lookup defect, restore the `20270228150000` lookup body in a new migration and retain the column and trigger. For a stamping defect, replace the trigger function in a new migration while keeping the trigger installed. Use the live migration ledger to bound the affected period. After two Chicago days the affected stamps age out of the lookup.

A repair before then requires a reviewed data migration and Mason's approval. A plain `UPDATE` silently discards the supplied stamp. In the repair migration, run `ALTER TABLE public.deliveries DISABLE TRIGGER zzz_stamp_delivery_completion_recorded_at`, run the repair `UPDATE`, then run `ALTER TABLE public.deliveries ENABLE TRIGGER zzz_stamp_delivery_completion_recorded_at` in the same transaction. This takes a table lock. Dropping the column loses data and requires Mason's approval.
