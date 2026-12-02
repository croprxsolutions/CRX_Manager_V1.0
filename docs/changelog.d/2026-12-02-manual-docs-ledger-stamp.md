## 2026-12-02 - Manual docs: live-ledger stamp re-verified

- `CURRENT_STATE.md` and `KNOWN_ISSUES.md` "Last verified" stamps move to 2026-12-02 for the live ledger only.
- Evidence: a read-only `list_migrations` on the live project on 2026-12-02 (project URL confirmed first) shows 1,348 rows and the newest live row is still `20261128193152`, so the docs' existing text holds. The three files that came due today (`20261202100000_deliveries_list_keyset_page`, `20261202110000_product_size_notes_in_one_step`, `20261202130000_product_grouping_open_read`) are already live under ledger versions `20261106230825`, `20261107001036` and `20261107014705` (same names, earlier versions).
- Fixes the docs freshness check that failed the staging push for #2862 (the first push after midnight Chicago on 2 Dec that added a migration). Pushes without a migration only warned.
- Heads-up: `20261203110000_parent_brand_save_checks_size` (live as `20261107041459`) comes due at midnight Chicago on 3 Dec, so the first migration-bearing push that day needs the same re-check and bump. Later dates follow on 4, 6, 7, 8 and 9 Dec, all already live.
