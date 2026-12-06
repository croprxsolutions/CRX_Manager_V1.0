# Wells Ag January 2027 product load (operation record)

**Status:** applied to production `rhyzpcqhnizqbxphqdkr` on 2026-12-06 at 17:29 CST, once.
Reconcile returned `COMMITTED` (191 of 191 rows matched, 191 valid receipts, no problems) at 17:30 and again at 17:35.
**Never re-run `load_apply.sql`.** This folder is the record, not a runnable job.

## What it did

Loaded 191 Wells Ag Supply product sizes into product parents as a reviewed one-time SQL script (6 Sol review rounds).
Mason's business decisions L1 to L13 are in `CONTRACT.md` (v9), including label-based restricted-use flags (14 products, evidence in `RUP_LABEL_EVIDENCE.md`) and notes loaded as Wells wrote them (L7).
No prices or costs were loaded.

## Files

| File | What it is |
|---|---|
| `CONTRACT.md` | The behavior contract (v9) with decisions L1-L13 |
| `MANIFEST.csv`, `TARGETS.json`, `FINGERPRINT_FUNCTIONS.json` | Frozen inputs: the 191 rows and the live state they were checked against |
| `build_load_sql.py`, `build_reconcile_sql.py`, `set_rup.py` | Generators for the SQL files |
| `load_dryrun.sql`, `load_apply.sql`, `reconcile.sql` | The exact SQL that ran (hashes in `SHA256SUMS.txt`) |
| `run_prod.sh` | The only production entry point; refuses any file whose hash does not match |
| `PROOF_RUN_V9.txt` | Local proof run of the final version |
| `runs/` | Production run logs: dry run, apply, reconcile before and after, and the dispatch stamp |

`SHA256SUMS.txt` also lists `load_apply_local.sql` and `load_dryrun_local.sql`, local-database copies that were never run on production and are not kept here.

## Follow-ups

Four attribute edits after the load (one full-tote-only flag and four no-return policies) are handled separately with Mason's explicit approval; see the PR that adds this folder.
