**LOCAL CANDIDATE — NOT APPLIED.** Issue #2395. `20270414050000_driver_lookup_completion_recorded_at.sql` (SQL sha256: `3ad075218e406804e33888e94c619f31dd1f5c51e7d0fbc32ac57e7cd21746dd`). Records when a delivery enters completed and uses that timestamp to retain farm contacts through the next Chicago day.

The database sets the timestamp and discards values supplied by callers. Existing completions use the ticket time. The ticket still sets the delivery and invoice dates. The lookup keeps its per-farm access rules, public response, and current grants. Mason approved leaving every screen as it is.

## Proof and release

Run `node scripts/smoke/prove-driver-lookup-completion-recorded-at-real-schema.mjs` from the checkout root on a host with Docker. Success prints `DRIVER_LOOKUP_COMPLETION_RECORDED_AT_PROOF_PASS`. Claude owns this run and the browser paper-ticket check in the [behavior contract](../../plans/2026-12-02-driver-lookup-completion-recorded-at-CONTRACT.md).

At release, regenerate `src/types/supabase.ts` from the local migrated schema so the `deliveries` Row, Insert, and Update types include `completion_recorded_at`. Rerun typecheck. Add this exact property under `specs` in `scripts/smoke/smoke-specs.json` before using the release smoke gate.

```jsonc
"get_driver_customers": {
  "chain": "smoke-driver-farm-lookup-chain.sql",
  "container_prover": "prove-driver-lookup-completion-recorded-at-real-schema.mjs",
  "area": ["regression", "security"],
  "description": "REQUIRES 20270414050000. Read-only driver farm contacts smoke. Checks the exact contact response, Chicago yesterday in two session time zones, trigger enablement, grants, and refusal for an admin.",
  "covers": ["get_driver_customers"]
}
```

Before live apply, compare the existing delivery trigger definitions and enabled modes, plus the delivery and customer policy hashes, against the expected release schema. Recheck stamp order. Apply in a quiet dispatch window. A lock-timeout failure rolls back. After apply, verify the pinned bodies, enabled trigger, and at least one natural completion with a stamp. Check for missing stamps among deliveries that entered completed after the apply.

## Recovery

For a lookup defect, restore the `20270228150000` lookup body in a new migration and retain the column and trigger. For a stamping defect, replace the trigger function in a new migration while keeping the trigger installed. Use the live migration ledger to bound the affected period. After two Chicago days the affected stamps age out of the lookup.

A repair before then requires a reviewed data migration and Mason's approval. A plain `UPDATE` silently discards the supplied stamp. In the repair migration, run `ALTER TABLE public.deliveries DISABLE TRIGGER zzz_stamp_delivery_completion_recorded_at`, run the repair `UPDATE`, then run `ALTER TABLE public.deliveries ENABLE TRIGGER zzz_stamp_delivery_completion_recorded_at` in the same transaction. This takes a table lock. Dropping the column loses data and requires Mason's approval.
