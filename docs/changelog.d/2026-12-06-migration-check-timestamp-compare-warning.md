## 2026-12-06 - Migration check warns on statement_timestamp() vs transaction_timestamp()

What changed: `scripts/check-migration-hard-rules.mjs` (the CI migration check) now prints a warning, never a failure, when a new or revised migration compares `statement_timestamp()` with `transaction_timestamp()`. That test passes when SQL is piped one statement at a time but fails on the real single-transaction apply (the #3150 bug). The warning points to the `ON COMMIT DROP` temp-table marker holding `pg_current_xact_id()` that #3150 adopted instead. Nothing the check passes or fails changes.

Proof: five new cases in `scripts/check-migration-hard-rules.test.mjs` (two warn, three do not: comment-only, one function alone, the marker pattern). An end-to-end run on a throwaway repo warned on the bad migration only and exited 0.

Not verified: the heuristic (both calls within 300 characters) can miss a split-up comparison or flag an unrelated pair; it only advises.
