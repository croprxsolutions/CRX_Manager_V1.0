**LOCAL CANDIDATE — NOT APPLIED.** `20270417095000_epa_change_clears_label_values.sql` (SQL sha256: `388d610a169754daa99cd112b526ba4077946b0b105cac01cd408407366ad049`). Clears prior label values on EPA changes and refuses conflicting Label Review and Setup workbook saves. Adds `public.product_label_value_history` to preserve prior REI, PHI, their not-applicable flags, and signal word for sprayed-job reprints and customer spray proof. Active signed-in staff can read the history.

Hold application until the disposable database proof passes, including completed-job reprints, the customer proof RPC and active versus deactivated profile reads. Apply the migration before deploying the report reader. See the [A2 review settlement](../../plans/2026-12-04-epa-change-clears-label-values-part2-CONTRACT.md#a2-review-round-settlement).

Release after #3074 and #2952 part 1 are merged and deployed. The migration replaces four existing function bodies, adds a private proof lookup and performs no backfill. A rollback re-emits the pinned predecessor bodies and retains the history table and its read grant. Cleared label values require re-entry from the correct label.

## Before apply

Run a read-only check of live `pg_proc` for `public.clear_product_interval_not_applicable()`, `public._commit_label_draft_replay_impl_20261015(uuid,text,text,integer,integer,text,numeric,text,boolean,text)`, and `public._apply_product_setup_update(jsonb,uuid,text)`. Confirm that each `proowner` is `postgres` and each `proacl` is `{postgres=X/postgres}`, as the migration postflight expects. Confirm KI-195's `public._epa_norm(text)` and `public.job_product_epa` are present.

Confirm `public.get_job_proof_data(uuid,uuid)` has the `20270225193000` body (`4cd0d1e134bef72ed51db34577629c2a`), owner `postgres`, `SECURITY DEFINER`, `search_path = public, extensions, pg_temp`, and the original grants. The proof RPC calls its owner-only `SECURITY INVOKER` helper after its existing active office-role and job checks.

## After apply

1. Review the live `_apply_product_setup_update` body for actor attribution. After that review, re-key its `reviewed_contracts` md5 in the `actor-forgery` entry in `scripts/db-invariant-sweeps/allowlist.json` using the live contract digest.
2. Review the live cost exposure of `apply_product_setup`, `preview_product_import` and `get_job_proof_data` and their reachable helpers after the body change. Use `scripts/db-invariant-sweeps/predicates/cost-exposure-review.sql` to obtain their live chain keys and re-approve the corresponding entries in `scripts/db-invariant-sweeps/allowlist.json`. Re-run the live database sweeps.
3. Regenerate the schema registry from the database where this migration was applied and verify the new table, index and policy. Use the staging registry after a staging apply and `.claude/schema-registry.json` after a production apply. Update this migration record with the verified apply time and ledger version.
4. Run `scripts/smoke/smoke-product_setup_workbook.sql` with its updated trigger body pin.
