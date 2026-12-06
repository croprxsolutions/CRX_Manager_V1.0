# Wells Ag Jan 2027 one-time product load — behavior contract (v9)

Read 2026-12-06. Code baseline `origin/main` `80ae777e6`, which is what live runs: live has no `products.msrp_cents`, so staging's newer product writers are **not** live. Live checks were read-only (Supabase `rhyzpcqhnizqbxphqdkr`).

History:
- v1 (a migration): Astra high found 41 issues (`B-n` below).
- v2 (a one-time script): Astra high found 52 (re-checks of `B-n`, plus new `N-n`).
- v3 settles both. The Astra cold challenge is done and its round cap reached. The remaining gate is **Sol high on the actual script and manifest**, plus the proofs below.

## v9 changes (2026-12-06, after Sol round 6: 2 BLOCKER, 19 HIGH, 23 MED/LOW; no further Sol round, decision L13)

Sol round 6 numbers in brackets (R01–R44). This section wins over older sections where they differ.

- **`run_prod.sh` [R01–R03, R05–R08, R10, R11, R13, R14].**
  - Every run takes the `SHA256SUMS.txt` digest of the reviewed set as an argument and refuses any other set, so a dry run, apply and reconcile always use the same reviewed files.
  - The list must be exactly 13 well-formed lines, and they are checked strictly.
  - Saved CLI profile:
    - It must be the official `supabase`.
    - The CLI binary is resolved once to an absolute path.
    - Environment overrides are refused in any letter case.
  - Output is JSON.
  - The apply claims `runs/APPLY_DISPATCHED` atomically (a directory create).
  - A dry-run log backs the apply only when it parses completely:
    - its header carries the dry-run file and set hashes;
    - it has a non-zero `EXIT` trailer;
    - the only `WELLS_LOAD_` text is the sentinel;
    - its summary says 191 products and the live fingerprint.
  - The verdict is read from the single parsed result row.
  - After `COMMITTED` the runner says the second check is still due in 5 minutes (L8).
- **Reconcile [R15, R17, R18, R21–R25, R27, R28].**
  - It runs in its own read-only transaction with a 120 s statement and 10 s lock limit.
  - `NOT_APPLIED` also needs:
    - every target present, at its version, with its approved fields;
    - no parent event naming a manifest product.
  - JSON shapes are guarded with `CASE`. Numeric text is length-capped before any cast.
  - `parent_copy` values and their event are checked, and so is cost-history content.
  - Pricing versions are anchored: 1, or 2 when a rate was copied.
  - The supplier link must be confirmed at the load's receipt time.
  - A setup receipt naming the product anywhere counts.
- **Pre-commit [R25, R26].**
  - Each writer response has exactly its 4 keys, with numeric `event_id` and `parent_version`.
  - The new product's pricing version is anchored as above.
- **`set_rup.py` [R29].** A repeated column is refused.

- **Production dry run (2026-12-06 17:12 CST).**
  - Target confirmed by MCP `get_project_url` and the CLI link: `rhyzpcqhnizqbxphqdkr`.
  - Runner adjustments found on the first real runs (they apply to the runner only; the SQL files are the ones proven locally):
    - The user-wide `SUPABASE_GO_BINARY` variable is removed for the run; the runner refuses any override.
    - No `config.toml` is copied; the shared checkout has none.
    - The saved pooler address is copied only when it names this project's pooler, because the network is IPv4-only.
    - The CLI's "Initialising login role..." notice is allowed in the logs.
  - Results:
    - Reconcile before the dry run said `NOT_APPLIED`.
    - The dry run returned `WELLS_LOAD_DRY_RUN_OK`: 191 products, 120 new parents, 12 existing, live fingerprint `361f7e647746ed50c6d899b590585b7c`, rows written as on the local copy. It rolled back.
    - Reconcile afterwards said `NOT_APPLIED` again.
  - Hashes to approve:
    - Reviewed set `SHA256SUMS.txt`: `a63109f67308f6d970ebbcf8c970b6c56ad20050411bb38bfbd4cf80e1661b10`.
    - `load_apply.sql`: `6c27652c0dfd6980f653832079577a9ac6fd425f090d2210a96537842e034b44`.

- **Live apply (2026-12-06 17:29 CST, Mason's yes in conversation naming `load_apply.sql` `6c27652c…4b44`, set `a63109f6…1b10` and project `rhyzpcqhnizqbxphqdkr`).**
  - The apply returned exit 0.
  - Reconcile at 17:30 and again at 17:35 (L8) both said `COMMITTED|f|191|191|[]|191|0`.
  - The new sizes show in the live product list.
- **Post-load edits not done.** The live app has no control for `return_policy` or `is_full_tote_only`, so the four tote/no-return edits (section above) need a reviewed data change. Mason must approve that separately, and it must be done before these sizes are priced. Until then they read "unknown" returns like 154 other products, and they cannot be quoted while unpriced.

### Accepted for this load (decision L13; Sol round 6 numbers)

- **Process, not code (R04, R09, R12, R16):**
  - Mason's approval is given in conversation.
  - An outstanding request stays covered by L8 and the database's duplicate refusals.
  - A pooler-only network makes the run fail before any SQL.
  - The logs stay on Mason's single-user PC.
- **Audit-snapshot detail (R19, R20):** the before-snapshot and the parent `after_values` fields beyond those checked.
- **Business decisions already made (R30, R31, R40):** L9, L11 and L10.
- **Wells' product notes (R32, R36, R37, R38, R39, R43, R44):** loaded as Wells wrote them and cleaned up after the load (L7). Each is listed in the operation record as a cleanup item.
- **State-level restricted use (R41):** the app's flag is federal. Massachusetts is not a market.
- **Evidence (R42):** Bamquist's Nevada label record is noted for the cleanup.
- **Readers (R33, R34, R35):** as in v8. The `$0.00 T1` picker display of an unpriced size is an app follow-up.

## v8 changes (2026-12-06, after Sol round 5: 3 BLOCKER, 9 HIGH, 18 MED/LOW)

Sol round 5 numbers in brackets (F01–F30). Round 5 was past the round cap and the production runner had produced new BLOCKER/HIGH findings three rounds running, so Mason chose the route (decision L12). This section wins over older sections where they differ.

- **`run_prod.sh` [F01, F02, F06–F09, F12–F14, F28].**
  - Always passes `--profile supabase` (the saved profile is that official one).
  - The private `supabase/.temp` holds only the production project-ref. Nothing is copied from the shared checkout's link files (no pooler URL).
  - The probe mode is gone.
  - Every run copies the whole set into the private folder first. It checks there that `SHA256SUMS.txt` lists exactly the 13 reviewed files and that every one matches, and it sends only those copies.
  - The apply needs Mason's two values: the `load_apply.sql` sha256 and the `SHA256SUMS.txt` sha256. It also needs a complete production dry-run log of the same set. That log must carry the dry-run file hash and the set digest in its header, plus the sentinel with 191 products and the live fingerprint, and no other `WELLS_LOAD_` error.
  - The apply writes `runs/APPLY_DISPATCHED` before sending and refuses if that marker exists (L8: never re-run).
  - Reconcile always runs straight after the apply, even when the CLI reports an error. The wrapper exits 0 only on `COMMITTED`.
  - Log scanning handles spaces in paths.
- **Pre-commit checks [F20, F21, F24, F29].**
  - Setup receipts are matched by exact prefix and must stay valid for 6 more hours.
  - The event's before-snapshot must name the product.
  - Both snapshots' `pricing_version` must be exact: the product's own after, and one less before when a rate was copied from an existing parent.
  - Cost history: exactly one rate line when a rate was copied (carrying the product's version, rate and unit), none otherwise.
  - Supplier links must be confirmed at the load time, and new and target parents must be stamped at the load time.
- **Reconcile [F18–F24].**
  - A row counts and maps only with its valid receipt.
  - The receipt `event_id` must be a JSON number, and the response must have exactly its 4 keys.
  - The setup receipt must hold exactly one row.
  - Event snapshot and `after_values` contents are checked in full. Rate values are checked to be numeric text before any cast, so odd contents give `STOP`, never a query error.
  - History and cost-history counts are checked.
  - `NOT_APPLIED` also requires no setup receipt naming a manifest product and every target parent at its approved version.
- **Generators [F27].** A repeated `MANIFEST.csv` column is refused.
- **Evidence [F26].** Voraxor and Convintro labels are listed. The review found no restricted-use box; they were not re-read by hand.

### Accepted for this load (Sol round 5 numbers)

- **CLI temporary login and network-ban clearing (F10, F11)**: decision L12.
- **Callisto GT generic (F03)**: decision L9 stands. Restricted use follows the active ingredients; no mesotrione + glyphosate product is restricted.
- **Stryax note (F04)**: decision L11 stands.
- **Victrato notes (F25)**: Wells' wording, cleaned up after the load (L7).
- **Outstanding request after two `NOT_APPLIED` (F05)**: the dispatch marker blocks any second send from this runner, and a second commit is refused by the locks and `PRODUCT_EXISTS`/`RECEIPT_EXISTS`. L8 sends anything unclear to a manual check.
- **Reader matrix, production permissions, workbook round trip (F15, F16, F17)**:
  - The load writes rows only and changes no grant, policy, view or function. The fingerprint pins grants and policies of the 16 tables, and any change refuses the load.
  - After the load, the production product list and parent search are checked by hand in the app.
  - The workbook round trip is proven when pricing runs (L4).
- **Scratch-table cleanup during the load (F30)**: it can only cause a refusal and rollback (fail-safe).

## v7 changes (2026-12-06, after Sol round 4: 2 BLOCKER, 9 HIGH, 15 MED/LOW)

Sol round 4 numbers in brackets. This section wins over the older sections where they differ. Current file hashes live only in `SHA256SUMS.txt` (the reviewed set); older hash lists below are history [23].

- **Restricted use [1, 2, 22, 26].** Row 66 "Gen Harness/Surpass - Bulk" is now restricted use (decision L10): EPA's Restricted Use Product Summary Report (2025-03-06) lists straight-acetochlor Surpass EC, Surpass 7E, Albaugh Acetochlor 7.0 EC and Cadence, and the delivered registration is unknown. Surpass NXT (72) is not on that report and stays unrestricted. Gen Callisto GT stays unrestricted (L9): on the same report every mesotrione product also contains atrazine; this one does not. 14 rows are restricted. The generator and the SQL now pin the restricted set by exact product name, not row number. Zidua Plus evidence corrected (EPA 7969-509, label 2026-06-16).
- **Stryax note [3]:** kept as Wells wrote it (decision L11).
- **`run_prod.sh` [8, 9, 10, 24].** Every invocation checks every file in `SHA256SUMS.txt`, so the reviewed set travels together. The project is pinned in a private working folder with its own `supabase/.temp/project-ref`, so relinking the shared checkout cannot move the target. The apply also needs a logged successful production dry run (`WELLS_LOAD_DRY_RUN_OK`) whose log carries the same `SHA256SUMS.txt` digest, and it runs reconcile straight after. Log names are unique per invocation.
- **Pre-commit checks [16, 17, 19, 20, 21, 25].** Event snapshots must have exactly the 12 expected keys before and after. History: at most one line per copied field. Per-acre values are exact: empty when the product has no rate, 0.00 when it has one. Every load receipt must stay valid at least 6 more hours. A hash of the writers' scratch table must be unchanged.
- **Reconcile [12, 13, 14, 15, 21].** A same-named product found through the normalized name must be the load's own. New parents must have empty formulation type, safener and nickname. Each product's setup receipt and starting weight state are checked. The mapping is empty for any row that is not fully good. JSON checks are guarded with `CASE` so evaluation order cannot matter.

### Accepted for this load (Sol round 4 numbers)

- **Two `NOT_APPLIED` before a late commit (6)**: a request cannot commit twice. A second apply is refused by the advisory and table locks, then by `PRODUCT_EXISTS` and `RECEIPT_EXISTS`. L8 sends anything unclear to a manual check.
- **Unrelated session named like the load (7)**: it gives `WAIT`, which stops the run: fail-safe.
- **CLI temporary login (11)**: the production probes showed the CLI login role unchanged afterwards.
- **Effective reader permissions (18)**: covered by the reader proof in the app as a sales user on the same `main` baseline (picker, unpriced line refused by the database, priced tote quote saved and reloaded at $4,400.88, search).
- **Reader and pricing proofs (4, 5)**: done; see the operation record.

## v6 changes (2026-12-06, after Sol round 3: 2 BLOCKER, 12 HIGH, 19 MED/LOW)

Sol round 3 numbers in brackets. This section wins over the older sections where they differ.

- **Execution path proven [9, 16].** On production, through `supabase db query --linked -f` (CLI 2.109.1, Management API), a read-only probe file of the same shape ran as one transaction: `BEGIN ... READ ONLY`, `SET LOCAL`s, a `DO` block, `COMMIT`. It reported `read committed`, read-only on, our application name, user `postgres`; a second probe that reaches `COMMIT` returned exit 0 and its rows. The CLI login role `cli_login_postgres` was unchanged afterwards (same valid-until). The CLI does **not** show notices, so `WELLS_LOAD_READY_TO_COMMIT` is not visible; exit code plus reconcile decide. One probe attempt got a 502 gateway error before running: the lost-reply rule below covers exactly that.
- **`run_prod.sh` is the only production entry [14, 15].** It refuses unless the file is one of the three, its sha256 matches `SHA256SUMS.txt` (and, for the apply, the value Mason approved, given as an argument), no `SUPABASE_*` (other than the access token), `PG*` or `DATABASE_URL` override is set, the linked ref is `rhyzpcqhnizqbxphqdkr`, and the CLI is 2.109.1. It sends a private copy whose hash it re-checks, and keeps the output under `runs/`. MCP `get_project_url` is checked by hand right before.
- **Reconcile v6 [11, 13, 17, 19, 20].** Output `verdict|load_running|found|matched|problems|receipts_valid|foreign_keys|mapping`. `verdict` is `COMMITTED` only with all 191 exact, 191 valid unexpired receipts (now including each response's `parent_version`), no foreign keys and all 120 new parents present; `NOT_APPLIED` only when no load product, new-parent name or receipt exists; `WAIT` while a load session is open; anything else `STOP`. It now also checks each product's EPA number, timings, rate, rate unit and suggested rate against its parent; each existing target's approved fields and exact final version; new parents' empty label fields and version; exactly one matching parent event (safe JSON checks). `load_running` counts only this database, other sessions, application name `wells-jan2027-load`, any state but idle (idle inside a transaction counts). The dry run uses `wells-jan2027-dryrun`.
- **Lost-reply rule (decision L8, replaces both older rules) [10, 12, 13].** If the apply's reply is lost or unclear: never re-run. Run reconcile, wait 5 minutes, run it again. Both `COMMITTED` = committed; both `NOT_APPLIED` = not applied; anything else (including `WAIT` twice) = stop and investigate by hand. Run it within the hour (before pricing or receipt expiry).
- **Pre-commit checks added [21, 22, 23, 28, 29, 30, 32].** Parent event snapshots must describe the product (id, name, category, timings, EPA, rate, rate unit, suggested rate) with every price empty and every per-acre value equal to the product's stored one (empty, or 0.00 once the parent has a rate: the writer computes it), and `after_values` must show the parent's name, category, form, active flag and returned version. History: one empty `created` line per product; for sizes on existing parents, one `parent_copy` line per copied label field carrying exactly the stored value, none otherwise. The writers' 191 setup receipts (`product_parent_size:`, stamped with the transaction time) match the new products one to one by id and name. Every new weight-state row is the starting state. A size added to an existing parent needs an active pre-existing sibling with the same timings and `use_timing`. Null-safe distinct counts. Each `add_existing` row's expected version equals its approved target's.
- **Fingerprint v6 [25].** Adds row-level security switches, table and column grants, every policy (command, roles, expressions), every index (definition, valid, ready) and the internal foreign-key trigger state of the 16 tables. Live `361f7e647746ed50c6d899b590585b7c` (1100 lines). Local and live agree kind by kind except the function lines, which are byte-identical to v5's and differ from live only by the Windows line endings already proven.
- **Locks [26, 27].** `vendors` and `product_size_net_weight_state` join the table lock list (after legacy vendor resolution).
- **Generators [31, 33].** `set_rup.py` refuses an empty list. The generator and the SQL both pin the 13 restricted-use rows. Values with a line break are refused (one-line notes only; v5's wording that they "survive" is withdrawn).

### Accepted for this load (Sol round 3 numbers)

- **Data quality (2, 3, 4, 5) and the post-load tote/no-return edits (6)**: decision L7.
- **Restricted-use unknowns (1)**: decision L9.
- **Late foreign key race (24)**: another writer would have to insert a `wells-jan2027:` key in the same seconds; reconcile reports it as `STOP`.
- **Same-name replacement after receipts expire (18)**: reconcile is used only within the hour.
- **Cluster identity**: the production tool refuses `pg_control_system()`, so the files are bound to production by `run_prod.sh` plus the live-only facts the block already checks (target parents with exact versions, Mason's profile, the Wells vendor, the fingerprint).

## v5 changes (2026-12-06, after Sol round 2: 1 BLOCKER, 9 HIGH, 35 MED/LOW)

- **Restricted use (BLOCKER 1).** `MANIFEST.csv` gains `is_rup`, set from each product's EPA label (decision L6). 13 rows are restricted use: 60 Balance Flexx Bulk; 64, 65 Gen Harness Xtra/Keystone (atrazine); 68, 69 Gen Lexar (atrazine); 86 Gen Paraquat; 92, 93 Stryax; 94 Besiege; 95 Duro LQ; 96 Gen Capture; 97 Gen Hero; 99 Opello. Label sources are in the operation record. Every row sends `is_rup` explicitly, and the per-row check and reconcile compare it.
- **Fingerprint** also covers: the triggers of `cost_history`, `product_size_net_weight_state`, both scratch tables, `vendor_aliases` and `legacy_vendor_resolution`; every column, type, default and generated flag and every constraint of all 16 tables; and the owner and grants of `auth.uid()`. Live `4c4e485326ec5b841b921306deb18eca` (507 lines). Local and live differ in 3 lines, and only by Windows line endings inside three function bodies; the definitions with those characters removed are identical (proof: `fp_v5_parity.txt`).
- **More locks**, same order after the three product tables: supplier links, categories, vendor aliases, legacy vendor resolution (SHARE ROW EXCLUSIVE), and Mason's profile row `FOR SHARE`.
- **Session.** `SET LOCAL synchronous_commit = on` and `application_name = 'wells-jan2027-load'`; refuses unless `track_counts` is on and `session_replication_role` is `origin`.
- **Stricter checks before commit:** write statistics across every schema; existing weight-state rows unchanged; exactly 191 `wells-jan2027:` keys; restricted-use flag; scalar `use_timing` on sizes added to existing parents equals an existing sibling's; supplier link `confirmed_by` Mason with a timestamp; parent events must carry `before` and `after` snapshots with no price or per-acre value; Mason still the acting user at the end; every `add_new` row carries its group's parent.
- **Notice** renamed `WELLS_LOAD_READY_TO_COMMIT` (it fires before `COMMIT`).
- **Reconcile v5** checks, per row, every stored field the load set (units, size, type, category, form, vendor, manufacturer, notes, restricted use, all prices, margins and per-acre values), the membership (role, added by Mason, no fill source), the parent (existing by id; new ones created by Mason with no foreign members), exactly one supplier link (Wells, confirmed and preferred by Mason), and the parent event. It returns the full `row_id -> product_id, parent_id, event_id` map, validates each receipt's operation, actor and response, and counts foreign `wells-jan2027:` keys. Expected: `f|191|191|[]|191|0|<map>`. `load_running` uses the application name.
- **Lost-reply rule** (replaces the one in section 4): wait until 3 minutes have passed since the apply started (the block's `statement_timeout` is 120 s, so it has ended), then run reconcile. found 191 and matched 191 = committed; found 0 and `load_running` false = rolled back; anything else = stop. Products are matched by name, so the answer does not depend on receipts, which expire after a day.
- **Runbook binding.** Immediately before each production invocation: `sha256sum load_apply.sql` equals the approved value, and the CLI's linked project ref and MCP `get_project_url` both show `rhyzpcqhnizqbxphqdkr`.
- **Generators** parse CSV with `io.StringIO` (embedded line breaks survive), and `--local` accepts only 32 hex characters.
- **After the load, through the normal product page** (the size writer does not accept these fields): Serenade ASO 264 Gal: full tote only, no returns; Sentris 2.5 Gal, Gen Dual R Moc (non-safened) Bulk and Serenade Opti 10 Lb: no returns. This matches the 10 live no-return totes.

### Accepted risks and out-of-scope findings (Sol round 2 numbers)

- **Rates inherited from existing parents** (2 pH Neutral, 3 Gen Paraquat): the load copies the live parent's rate exactly, as the app does for any new size; existing sibling sizes already carry it. A parent-rate cleanup is a separate follow-up.
- **Empty EPA number and label fields on new parents** (4): settled in section 2. The app's EPA data-quality report lists them; filling them in is a follow-up.
- **Lock order with app writers** (8): a product-setup save that starts at the same moment can hit a deadlock; PostgreSQL then cancels one side cleanly and the user retries. Mitigation: run at a quiet time with no product edits under way.
- **Code changed and restored between the two fingerprints** (15), **truncate not counted** (16): deploys are ours and none run during the load; no fingerprinted function truncates.
- **Receipt `request_fingerprint` not recomputed** (22): replay of these keys is never used; a re-run is refused before any write.
- **Absent claim setting left as empty string** (32), **advisory lock held by an earlier statement in the same session** (33): the CLI opens a fresh connection per invocation; the app reads claims through `nullif(..., '')`.
- **Consistent substitution of approved data** (35): the binding is the approved `load_apply.sql` sha256 (section 1), checked at invocation.
- **Hosted path** (39): the production dry run is its end-to-end test; the apply runs only after it succeeds the same way.

## v4 changes (2026-12-06, after Sol round 1)

- **Transaction wrapper.** Each file is one explicit `BEGIN ISOLATION LEVEL READ COMMITTED; … COMMIT;` with `SET LOCAL statement_timeout = '120s'`, `lock_timeout = '5s'` and `search_path = pg_catalog, public, pg_temp`.
- **Session guard.** The block refuses (`WELLS_LOAD_SESSION`) if the transaction already wrote anything or is not READ COMMITTED. Proof note: a REPEATABLE READ test needs a `SELECT 1;` before the file's own `BEGIN`, or Postgres silently keeps READ COMMITTED.
- **Locks.** First the app's own product-setup advisory lock (`pg_advisory_xact_lock(hashtext('crx.product_setup_insert'))`), then the three tables, then the 12 targets `FOR UPDATE` in id order, then the vendor `FOR SHARE`.
- **Fingerprint** replaces the per-writer md5 list: one md5 over the 110 functions in `FINGERPRINT_FUNCTIONS.json` (full definition, owner, security mode, grants) plus `auth.uid()` plus every non-internal trigger (definition and enabled state) on the 10 tables the load touches, lines sorted and joined with LF. Checked before the writes and again at the end. Live `37cfb7a191769d895d6ab1a772dc5f87`; local proof copy `8f79744ecc1d268b97a12e00c6cea0b9` (the local copy differs only in non-load functions; the two production and local files differ only in this one constant).
- **Identity** is set with transaction-local `set_config(…, true)` (claims = Mason + `authenticated`; `claim.sub` and `claim.role` = `''`), so it ends with the transaction on commit, sentinel or failure. This replaces §3 steps 4 and 9's save-and-restore.
- **Reconcile by name.** `reconcile.sql` (read-only) finds the 191 products by name and the receipts. Expected output starts `f|191|191|[]|191`.
- **Container conventions.** `container_unit` and `unit_size` both equal the stock unit (live convention). All 14 `- Per Unit` rows use stock unit `Unit` with container size 1. The two fixed totes (265 and 264 Gal) are stocked and later priced per gallon.
- **Files and hashes** (all in the operation record):
  - `MANIFEST.csv` `0cd8f929dd7df87fb3c7be90226a9ad0a98c313ff9b3025bee99426d41f1d00f`
  - source PDF `Jan 2027 Crop Rx Solutions.pdf` `54acd36f53bb9b48fb876aff8683b3ed677e7647c7d91429d5b34a990c46ba86`
  - `load_apply.sql` `4e92c2905e44dac40d64600d35ad62382a4e0b4ad880c83751ff14c309b986dc`
  - `load_dryrun.sql` `c874b0136e07777454e88add6194e1df92c9a27fa99a220018224f6844b23991`
  - `reconcile.sql` `941d18b597b722bcbc514014caeb6778c5337077fca301f1e917cd4d510da1ec`
  - generator, targets and function list: `SHA256SUMS.txt`.
- **Residual risks (accepted, LOW).**
  - A deadlock with another session aborts the whole transaction cleanly; nothing is written; re-run after reconcile shows none present.
  - An empty-string `request.jwt.claims` set by the caller is overwritten inside the transaction and returns afterwards; no effect on the load.

## v3.1 changes from the local proof (2026-12-06)

- **Writer check** fingerprints the full `pg_get_functiondef` (body, security mode, settings), not only the body. A settings-only change was not caught before; it is now (proof 3, `writer_setting`). All 16 full definitions equal live.
- **Per-acre prices.** On `add_existing` rows the size writer's rate copy stores `tier*_price_per_acre = 0.00` while prices are empty; that is the app's own behavior. The check allows NULL or 0 there; cost, prices and margins must still be NULL.
- **Blank manufacturer** is omitted from `p_size` (stored NULL).
- **Stock unit.** The 8 BW per-unit rows use `Unit`, like every live "- Per Unit" seed treatment (manifest sha256 now `67f6706a…15d7`).

## Mason's decisions (in conversation, 2026-12-06)

- **L1.** One reviewed, one-time database change loads the new Wells products; the import screen is not built now.
- **L2.** None of these products ends up outside a parent.
- **L3.** All-or-nothing.
- **L4.** Usable once loaded; prices follow through the pricing workbook.
- **L13.** Sol round 6 found 44 items and kept growing. Fix the runner and the cheap check gaps, accept the rest as listed, and go to the production dry run without another Sol round: "Fix runner, then dry run" (2026-12-06).
- **L12.** The load reaches live through the guarded command-line runner. The real runner bugs are fixed and a check stops a saved profile from redirecting it. The tool's temporary database login and network-ban clearing are accepted as small known risks: "Fix + guard the tool" (2026-12-06).
- **L11.** Stryax keeps Wells' note "Same as old Xtendimax": "Keep Wells' note" (2026-12-06).
- **L10.** Row 66 Gen Harness/Surpass - Bulk is restricted use until Wells confirms Harness: "Mark it restricted" (2026-12-06).
- **L9.** Products with no label found (Gen Callisto GT, Zidua Plus, Bamquist, BW Defend 201/601 and the rest of that list) are not restricted use: "None are restricted" (2026-12-06).
- **L8.** Lost reply: never re-run; check twice 5 minutes apart; if not clearly all 191 in or nothing in, stop and investigate by hand: "Accept that rule" (2026-12-06).
- **L7.** Load now, clean up after: inherited rates, empty label fields, the Convintro note and the tote/no-return edits are fixed after the load, not before it: "Load now, clean up after" (2026-12-06).
- **L6.** Restricted-use flag: "Follow the labels" (2026-12-06).
- **L5.** "1 yes 2 yes 3 yes":
  - the two non-safened Dual rows are their own new parents;
  - the 8 BW seed treatments are one per-unit product each;
  - BW Environoc 265 Gal and Serenade ASO 264 Gal are fixed totes.

## Facts

- **F1. Manifest.** `MANIFEST.csv` has 191 rows (current sha256 in `SHA256SUMS.txt`), built from the Wells Jan 2027 PDF. The PDF's sha256 goes in the operation record, and every row traces to its PDF line.
  - Actions: 13 `add_existing` (12 parents), 120 `create`, 58 `add_new`.
  - Roles: 60 bulk, 2 fixed tote, 129 package.
- **F2. No name clashes.** No manifest product name and no new-parent name exists live, active or inactive (`lower(btrim())`).
- **F3. Writers on `main`.**
  - `create_product_with_parent` and `add_product_size` read the role from `p_size.size_role`.
  - `add_product_size` locks the parent and its member products.
  - The vendor text links a vendor through the products insert trigger into `product_supplier_links` (`20261105180000_preferred_vendor_enforcement.sql:203-212`).
- **F4. Identity.** Live `auth.uid()` reads `request.jwt.claim.sub`, then `request.jwt.claims->>'sub'`. Mason's profile `22c1fc50-4d2a-4baa-8ff8-341c0c7edd4f` is an active admin.
- **F5. Existing data.** All 52 live fixed-tote memberships have no fill source. Price, cost, margin and per-acre columns are nullable with no default.

## 1. Vehicle and approval (B-1, B-2, B-7, N-4)

A generator, `build_load_sql.py` (kept with the operation record), reads `MANIFEST.csv`. From one template it writes two files:
- `load_dryrun.sql` ends with an unconditional sentinel `RAISE`, so it can never commit (N-4).
- `load_apply.sql` has no sentinel.

Both embed the manifest as a JSON literal, plus its md5. The block recomputes the literal's md5 and compares it to the embedded constant (B-1).

Order:
1. Mason approved the manifest (L5). The HTML was rendered from the same CSV.
2. Sol high reviews the generator, both files and the manifest.
3. Dry run on production with `supabase db query --linked -f load_dryrun.sql`, after both `get_project_url` and the CLI's linked project ref show `rhyzpcqhnizqbxphqdkr`. The target is checked independently, never inferred from data (B-7).
4. I show Mason the dry-run counts and ask for a yes that names the `load_apply.sql` sha256 and the target project (B-2).
5. Apply, then a separate read-only reconciliation (N-6).

A changed file, manifest or writer revision (§3 step 3) voids both the yes and the dry run.

## 2. Manifest rules (N-2, N-10, N-11, B-16, B-17)

- `row_id` runs 1–191 and is unique. Its retry key is `wells-jan2027:<row_id>`.
- Each new group has **exactly one** `create` row. All its rows carry one identical parent definition `{name, category, product_form}`. New-group names are unique across groups.
- The `add_existing` target set is exactly the 12 approved parent ids, each with its name and `expected_parent_version`.
- `p_size` = `{product_name, size_role, inventory_unit, container_size, container_type, vendor, manufacturer, notes}`.
  - `product_form` is sent only where it equals the parent's; category, timings and rates are never sent.
  - Container size is in the row's inventory unit.
- EPA, formulation type and safener stay unset. The Dual distinction lives in the approved parent names (L5).

## 3. The block, in order

1. **Time limits first** (N-8): `SET LOCAL lock_timeout = '5s'`, `SET LOCAL statement_timeout = '120s'`.
2. **Locks, in a fixed order** (B-13, B-15, B-23, B-27, B-28): `LOCK TABLE product_parents, products, product_parent_members IN SHARE ROW EXCLUSIVE MODE`, then the Wells vendor row `FOR SHARE`.
   - For the load's few seconds, no other session can write those tables, so no name, vendor or parent can change underneath it.
   - A second launch waits, then fails its absence check.
   - The fixed order leaves no lock cycle.
   - A lock not granted within 5 s aborts the run cleanly.
3. **Writer revision check** (N-18). The md5 of the full `pg_get_functiondef` for each writer and helper the load uses must equal the value recorded at Sol review. Those values are also proven equal between the local proof database and live.
4. **Identity** (B-4, B-5).
   - Save the current `request.jwt.claims` and `request.jwt.claim.sub`.
   - Set claims to Mason with role `authenticated`, and claim.sub to `''`.
   - Assert `auth.uid()` = Mason and `is_admin()` is true.
5. **Preconditions** (N-1, N-2, N-16):
   - the manifest is structurally valid (§2);
   - each of the 12 targets exists by id, is active, and has the manifest name and version (its before-row is snapshotted);
   - none of the 120 new-parent names exists as a parent (`lower(btrim())`, active or inactive);
   - none of the 191 product names exists as a product (active or inactive);
   - no `wells-jan2027:` receipt exists;
   - the vendor is not deleted;
   - global row counts are snapshotted: products, parents, members, parent events, product history, supplier links and idempotency receipts.
6. **Writes** (B-3). The only writes are calls to the two writers.
   - First the `add_existing` rows, in parent-id order. Each passes the parent's current version; for the first add that is the manifest version.
   - Then each group: `create`, then its `add_new` rows, each with the version returned by the previous call.
7. **`SET CONSTRAINTS ALL IMMEDIATE`** (B-29).
8. **Exact checks** before saving. Any mismatch raises an error.
   - **Per row** (B-26, N-12, N-14, B-21, B-32, N-19, B-31, B-40):
     - name, inventory unit, container size and type, manufacturer and notes equal the manifest, and the product is active;
     - exactly one membership, to the intended parent, with the manifest role;
     - category, form and EPA equal that parent's;
     - timings, rates and suggested rate equal the parent's (for seed/each, the rate unit equals the row's stock unit);
     - all price, cost and margin fields are NULL; per-acre fields are NULL or 0 (v3.1);
     - exactly one supplier link, to the Wells vendor;
     - one `created` product-history row, actor Mason;
     - its parent event has the right type (`created` for `create` rows, otherwise `size_added`), the right parent, includes this product, has actor Mason and NULL price snapshots.
   - **Per new parent:** stored name, category and form equal the approved group; it is active; its version equals its size count.
   - **Per existing target** (N-13): the after-row equals the before-row except version (+ its added sizes), `updated_by` = Mason and `updated_at`.
   - **Global changes** (B-36), exactly:
     - products +191, parents +120, members +191, parent events +191, supplier links +191;
     - product history +191 `created`, plus any `parent_copy` rows, each linked to its row's event;
     - only the expected writer and setup receipts.

     The tables are locked, so no other session can move these counts.
9. **Restore identity** to the values saved in step 4.
10. **Result.** A JSON notice lists `row_id → product_id, parent_id, event_id`. The authoritative mapping is rebuilt afterwards from the committed `wells-jan2027:<row_id>` receipts by a read-only query (B-6, N-6).

## 4. Outcomes and recovery (B-24, N-6, B-41, N-24)

- **Dry run.** The sentinel reports counts and everything rolls back. Sequences still advance; that is expected.
- **Apply.** It counts as confirmed only when the separate read-only reconciliation finds all 191 receipts with matching rows.
- **Lost reply.** Run the reconciliation first:
  - all present = committed;
  - none present = rolled back;
  - anything else = stop and investigate.

  Never re-run blindly.
- **A wrong size after commit.** Retire it from its product page, or make a targeted reviewed change that finds the affected work by product id in its own records. A retired bulk keeps its slot (existing rule).

## 5. Readers and pricing (B-37, B-38, B-39, N-27)

On a local copy built from `main`, signed in as a sales user:
- a new package, bulk, tote and BW per-unit size each appear in the product list, the parent search and the quote picker;
- adding one to a quote before it has a price gives today's unpriced-product behavior (recorded; no customer-facing $0 saved).

Pricing round trip on 3 sample rows: download the price sheet, fill the cost, upload. The preview must change exactly those product ids, and the stored prices must be right, BW per unit included.

On production, Mason's pricing upload preview may change only the 191 load products plus the existing-product cost updates already prepared. I fill only those rows.

## 6. Proof cases (local copy from `origin/main`)

The fixture copies, read-only from live, the 12 target parents in full: fields, rates, timings, EPA, and members including inactive ones with their stock units. It also copies Mason's profile and the Wells vendor (N-22). Function md5s are compared with live.

1. **Apply.** Every step-8 check passes.
2. **Dry run.** The sentinel fires, and the global counts are unchanged.
3. **Refusals.** Each case must hit its named error, with nothing changed:
   - wrong or non-admin identity;
   - target missing, inactive, renamed or at a different version;
   - an active or inactive product-name collision;
   - an active or inactive new-parent-name collision;
   - an existing `wells-jan2027:` receipt;
   - a bulk on a target that already has one;
   - a manifest md5 mismatch;
   - a writer md5 mismatch.
4. **Late failure.** v4: a test trigger would now trip the fingerprint first, so a test-only copy of the apply file raises before row 150's write (149 products written). Assert that error and that nothing changed, then a clean re-run on the same database succeeds (B-35).
5. **Lock timeout.** Another session holds the products table: the load aborts in about 5 s and nothing changes.
6. **Identity restore.** On the same connection, start with a different claims value. After an apply, a sentinel and a failure, the original value is back.
7. **Readers and pricing** (§5).

## Follow-ups (not in this change)

- The general "Import Products into parents" screen (parked).
- A database rule refusing any ungrouped product (M1).
