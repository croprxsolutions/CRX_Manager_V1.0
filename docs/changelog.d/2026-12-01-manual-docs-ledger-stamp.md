## 2026-12-01 - Manual docs: live-ledger stamp re-verified

- `CURRENT_STATE.md` and `KNOWN_ISSUES.md` "Last verified" stamps move to 2026-12-01 for the live ledger only.
- Evidence: a read-only `list_migrations` on the live project on 2026-12-01 (project URL confirmed first) shows the newest live row is still `20261128193152`, so the docs' existing text holds. `20261201110000_product_parent_review_fixes` is already live under ledger version `20261106215812` (same name, different version), which is why the freshness check saw it as due today.
- Fixes the docs freshness check that went red for every staging-based push at midnight Chicago on 1 Dec, when `20261201110000_product_parent_review_fixes.sql` came due.
