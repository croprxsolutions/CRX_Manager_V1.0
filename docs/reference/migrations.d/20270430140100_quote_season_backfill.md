**LOCAL CANDIDATE — NOT APPLIED.** #2819: `20270430140100_quote_season_backfill.sql` (SQL sha256: `890286a30f34a178f50111d921e8bb32c2b9269c8bf4974bf2508bccfd01241a`). Separately approved NULL-season backfill using the quote creation business date, with private ID backup and guarded reversal.

STATUS: NOT APPLIED. Main restamps at merge time. No commit, push or live apply authorized in this task.

Behavior and writer inventory: [contract](../../plans/2026-12-15-2819-quote-season-CONTRACT.md).
Proof: `node scripts/smoke/prove-quote-season-real-schema.mjs` (blocked locally: Docker socket sandbox-denied).
Read-only release count: `scripts/smoke/count-null-quote-seasons.sql`; results must be shown before exact-file backfill approval.

Requires Mason’s own "I approve" at release; no approval claimed. Normal quote UPDATE triggers run.
Backup: `quote_season_backup_20270430.quotes`, owner-only, RLS enabled.
Reverse: `scripts/smoke/quote-season-backfill-reverse.sql`, captured IDs only, refuses changed seasons.
The backup is retained after reversal; a second forward apply refuses rather than overwriting it.
