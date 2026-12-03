## 2026-12-02 — Driver farm contacts for back-dated deliveries (#2395)

When a driver records a completion from an older paper ticket, the farm remains eligible for contact lookup through the end of the next Chicago day. The database records the completion time automatically. The ticket date still controls accounting and Done Today. Access remains per farm. Deliveries completed before rollout use their ticket time for the lookup.

The prover uses one Chicago date for fixtures and Deliveries page requests throughout a run. Its syntax check and the changed-migration SQL audit passed for this review follow-up. Earlier implementation checks included typecheck and targeted Deliveries tests. The disposable Docker prover and browser paper-ticket check remain pending with Claude. Current evidence rules still send fresh offline replay without saved evidence to office review.

At release, regenerate `src/types/supabase.ts` from the local migrated schema to include `deliveries.completion_recorded_at`, then rerun typecheck. Add this exact property under `specs` in `scripts/smoke/smoke-specs.json`.

```jsonc
"get_driver_customers": {
  "chain": "smoke-driver-farm-lookup-chain.sql",
  "container_prover": "prove-driver-lookup-completion-recorded-at-real-schema.mjs",
  "area": ["regression", "security"],
  "description": "REQUIRES 20270414050000. Read-only driver farm contacts smoke. Checks the exact contact response, Chicago yesterday in two session time zones, trigger enablement, grants, and refusal for an admin.",
  "covers": ["get_driver_customers"]
}
```
