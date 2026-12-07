## 2026-12-02 — Driver farm contacts for back-dated deliveries (#2395)

When a driver records a completion from an older paper ticket, the farm remains eligible for contact lookup through the end of the next Chicago day. The database records the completion time automatically. The ticket date still controls accounting and Done Today. Access remains per farm. Deliveries completed before rollout use their ticket time for the lookup.

The prover uses one Chicago date for fixtures and Deliveries page requests throughout a run. Its syntax check and the changed-migration SQL audit passed for this review follow-up. Earlier implementation checks included typecheck and targeted Deliveries tests. Current evidence rules still send fresh offline replay without saved evidence to office review.

This change adds `completion_recorded_at` to the `deliveries` types in `src/types/supabase.ts` and registers the `get_driver_customers` smoke (chain `smoke-driver-farm-lookup-chain.sql`, prover `prove-driver-lookup-completion-recorded-at-real-schema.mjs`) under `specs` in `scripts/smoke/smoke-specs.json`.
