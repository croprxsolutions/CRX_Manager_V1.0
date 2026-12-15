**LOCAL CANDIDATE — NOT APPLIED.** #2819: `20270430140000_quote_season_on_save.sql` (SQL sha256: `baedf09d03354ffb16c53dd6b624b91b04a5031a81779c81bd61e1dd6fe9a94e`). Assigns a creation season on save, duplicate and template INSERTs; existing seasons and rollover target seasons stay unchanged.

STATUS: NOT APPLIED. Main restamps at merge time. No commit, push or live apply authorized in this task.

Behavior and writer inventory: [contract](../../plans/2026-12-15-2819-quote-season-CONTRACT.md).
Proof: `node scripts/smoke/prove-quote-season-real-schema.mjs` (blocked locally: Docker socket sandbox-denied).
Read-only release count: `scripts/smoke/count-null-quote-seasons.sql`; results must be shown before exact-file backfill approval.

Old → new prosrc MD5 (strip chr(13), preserve every other byte):

```text
_save_quote_below_cost_impl_20260810: 3986fb5186bf13bca6eb8c05f2717f64 -> aecbd0ce4b216000148495c720bf2918
_duplicate_quote_below_cost_impl_20260810: 6f6fc3708a1cb66f50d917c7b72f42f7 -> 590a358acfff19e10b2caa036ed4206d
_create_quote_from_template_replay_impl_20261015: 730bfb1c3c7be063e248fecd66172a44 -> c7955ec0a56af2f1908f43950bdf9470
```

Reverse: `scripts/smoke/quote-season-on-save-reverse.sql`.
