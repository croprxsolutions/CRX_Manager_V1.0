**LOCAL CANDIDATE — NOT APPLIED.** `20270417095000_epa_change_clears_label_values.sql` (SQL sha256: `4d9b9e09173d7f62471d4fbc8a318d5d7a06a68dee8e32ef3a19d4bd4c9d899a`). Clears prior label values on EPA changes and refuses conflicting Label Review and Setup workbook saves.

Hold application until the completed-report history case passes. The report still falls back to product REI/PHI when its job line lacks an override. See the [Sol round 1 settlement](../../plans/2026-12-04-epa-change-clears-label-values-part2-CONTRACT.md#sol-round-1-settlement).

Release after #3074 and #2952 part 1 are merged and deployed. The migration replaces three existing function bodies and performs no backfill. A rollback re-emits the pinned predecessor bodies. Cleared label values require re-entry from the correct label.

## Before apply

Run a read-only check of live `pg_proc` for `public.clear_product_interval_not_applicable()`, `public._commit_label_draft_replay_impl_20261015(uuid,text,text,integer,integer,text,numeric,text,boolean,text)`, and `public._apply_product_setup_update(jsonb,uuid,text)`. Confirm that each `proowner` is `postgres` and each `proacl` is `{postgres=X/postgres}`, as the migration postflight expects.

## After apply

1. Review the live `_apply_product_setup_update` body for actor attribution. After that review, re-key its `reviewed_contracts` md5 in the `actor-forgery` entry in `scripts/db-invariant-sweeps/allowlist.json` using the live contract digest.
2. Review the live cost exposure of `apply_product_setup` and `preview_product_import` and their reachable helpers after the body change. Use `scripts/db-invariant-sweeps/predicates/cost-exposure-review.sql` to obtain their live chain keys and re-approve the corresponding entries in `scripts/db-invariant-sweeps/allowlist.json`. Re-run the live database sweeps.
3. Regenerate `.claude/schema-registry.json` from the updated database.
4. Run `scripts/smoke/smoke-product_setup_workbook.sql` with its updated function body pin.
