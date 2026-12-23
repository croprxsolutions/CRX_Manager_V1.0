**LOCAL CANDIDATE — NOT APPLIED.** `20270502190000_watchdog_label_rate_units.sql` (SQL sha256: `830b40ce10eaf6d5c3f1fec28d18889801e9b289c785d05300634d09f88ed308`). Replaces `refresh_watchdog_flags` so its over-label check (`rate_over_label`) converts weight to weight and volume to volume before comparing a job line's rate with the product's label maximum, and adds up one product's lines on a job. Adds the optional last argument `p_idempotency_key`, which needs a drop and a create, and the private helper `_watchdog_rate_unit`. The other flag types, the grants and `normalize_rate_unit` do not change, and no row changes until the next sweep. It refuses unless the function, its helpers and `product_rate_units` are the versions read live on 2026-12-23.

**Before the apply, count the new flags and tell Mason the number.** Live on 2026-12-23 had 0 jobs, 0 job lines and 0 Watchdog flags, so 0 new flags. Read again, read-only:

```sql
SELECT count(*) AS finished_job_lines
  FROM jobs j JOIN job_chemicals jc ON jc.job_id = j.id
 WHERE j.deleted_at IS NULL AND j.status IN ('completed', 'invoiced') AND jc.rate_per_acre > 0;
```

0 means no new flag can appear. If it is not 0, compare those lines with their product's maximum by the contract's rules and give Mason the count first.

Contract: `docs/plans/2026-12-23-watchdog-label-rate-units-CONTRACT.md`. Proof: `scripts/smoke/prove-watchdog-label-rate-units-local.mjs` (local database only). Smoke chain after the apply: `smoke-watchdog-label-rate-units.sql`. Undo: `scripts/smoke/watchdog-label-rate-units-reverse.sql`; the next sweep rebuilds the flags.
