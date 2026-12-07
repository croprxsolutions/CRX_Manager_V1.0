## 2026-12-06 — #3198: one-time SQL loads may keep using reviewed, listed app functions

**Decision (Mason, 2026-12-06, plain reply "3198 keep list"):** the one-time live SQL runner (`scripts/run-prod-sql.sh`) keeps the `-- ONE_TIME_ALLOW:` line, so a data load may call app functions the file lists. It does not switch to plain INSERT/UPDATE/DELETE only.
**Why:** real loads (Wells-style) needed app functions. The script cannot look inside a listed function, so the protection is the reviewer confirming each listed function only writes rows.
**What this forbids/implies:** never add a function to the ALLOW line without a reviewer reading its body. Never list `lo_`, `pg_`, `set_config`, `nextval`/`setval`/`lastval`, `dblink`, `http`, `net.`, `cron.`, `fdw`, `background`, `query_to_xml`, `xpath`, `dump` or `file` functions; the script refuses them even if listed.
