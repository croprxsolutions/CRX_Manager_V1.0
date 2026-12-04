**LOCAL CANDIDATE — NOT APPLIED.** `20270417095000_epa_change_clears_label_values.sql` (SQL sha256: `a2164c4a7fad0f9d4c4895978c20164cabc44e151cd05c9c19834c268e623da8`). Clears prior label values on EPA changes and refuses conflicting Label Review and Setup workbook saves.

Release after #3074 and #2952 part 1 are merged and deployed. The migration replaces three existing function bodies and performs no backfill. A rollback re-emits the pinned predecessor bodies. Cleared label values require re-entry from the correct label.

## Before apply

Run a read-only check of live `pg_proc` for `public.clear_product_interval_not_applicable()`, `public._commit_label_draft_replay_impl_20261015(uuid,text,text,integer,integer,text,numeric,text,boolean,text)`, and `public._apply_product_setup_update(jsonb,uuid,text)`. Confirm that each `proowner` is `postgres` and each `proacl` is `{postgres=X/postgres}`, as the migration postflight expects.

## After apply

1. Review the live `_apply_product_setup_update` body for actor attribution. After that review, re-key its `reviewed_contracts` md5 in the `actor-forgery` entry in `scripts/db-invariant-sweeps/allowlist.json` using the live contract digest. Re-run the live database sweeps.
2. Regenerate `.claude/schema-registry.json` from the updated database.
3. Run `scripts/smoke/smoke-product_setup_workbook.sql` with its updated function body pin.
