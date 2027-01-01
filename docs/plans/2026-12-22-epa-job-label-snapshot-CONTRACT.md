# Issue #2952 part 2 · Sprayed jobs keep the label they were sprayed under (per-job label snapshot)

**Contract, 2026-12-22.** Base: `origin/staging` 72f8e3fdda. Replaces the parked part 2 design (branch
`fix/gh-2952-part2-epa-clear-trigger`, c4b7a0480, never applied), which rebuilt old label values from a
product history table and found a new past-work reader of the live product in every review round.
Cold challenge: Astra (`gpt-6.3-astra`, high), 117 findings; settlement at the end.

## Established decisions

- **Mason, 2026-12-20 (this redesign):** an already-sprayed job keeps the REI/PHI it was sprayed under through a
  per-job snapshot of label values taken at spray time; only new jobs use a corrected label. Read here as: a job that
  KI-195 has marked sprayed or finished keeps its values; every other job (new or not yet sprayed) reads the product.
- **Mason, 2026-12-04 ("f clear", "2952 A A"):** a real EPA-number change clears the old REI, PHI, max label rate and
  signal word (a value typed in the same save is kept); Label Review and the setup workbook refuse a draft/row that
  both changes the EPA and carries label values. Built in PR C.
- **Mason, 2026-11-06 (KI-195, `20261204120000`):** a job is "sprayed" once a spray record is saved, and "finished"
  at `completed`/`invoiced`; from then on every product on it keeps the EPA number it had, in `job_product_epa`
  (insert-only, first value wins, survives line edits, spray-record deletes and reopening). A job marked before
  KI-195 or by a moved spray record is "Not recorded" (`job_epa_sprayed.not_recorded`), and every product added to
  such a job later is "Not recorded" too; a product added later to a normally marked job keeps its number at add time.

## Facts (read at 72f8e3fdda)

- `job_product_epa(job_id, product_id, epa_registration, recorded_at, not_recorded)` is the per-(job, product)
  record taken at the spray moment. Writers: `_job_epa_freeze` (one `INSERT … SELECT` for every product of the job,
  fired by `trg_job_epa_freeze_on_spray` on `job_applied_records` and `trg_job_epa_freeze_on_finish` on `jobs`) and
  `_trg_job_line_epa_lock` (one row, fired by `trg_job_line_epa_lock` on `job_chemicals`), both from
  `20261204120000`; no later migration redefines them or inserts into the table (search of all migrations).
  The KI-195 postflight proves every line of a marked job has a row. Readable by signed-in users who can see the job
  (`jobs_crew`, `20270308040000`); app roles have no write grant.
- Live size: `job_product_epa` had 1 row at the 2026-11-24 reset pin (`20270301100000`); a full fill is trivial.
- `products` holds `rei_hours int`, `phi_days int`, `rei_not_applicable bool`, `phi_not_applicable bool`,
  `max_label_rate numeric`, `max_label_rate_unit text`, `signal_word text`.
- Field Application 2.5 (unmerged, `C:\CRX_wt\field-25-lite`) rewrites field-job functions but none of the KI-195
  writers, `get_job_proof_data` or `job_product_epa`. Its `_field_job_label_check` reads the live
  `products.max_label_rate` for sprayed passes (Follow-ups).
- Server-side checks of these label values on past work (reader inventory, subagent sweep of `src/` and the latest
  body of every SQL function): only `get_job_proof_data` and `refresh_watchdog_flags`; save paths (`save_job`) store
  line REI/PHI without reading the product; rate-review and catalog functions are catalog-only.

## Outcome

A job that has been sprayed or finished shows, prints and checks the label values (REI, PHI, the two
not-applicable flags, max label rate + unit, signal word) that its products had when it was marked, however the
product is corrected later. A job not yet marked keeps reading the live product.

## Delivery (three PRs)

| PR | Content | Visible change |
|---|---|---|
| **A (this one)** | Database only: the kept label columns and provenance on `job_product_epa`, capture at insert, the cutover fill. No reader changes. | None. Nothing reads the new columns yet, so customer and staff output stay identical and consistent with each other. |
| **B** | Every past-work reader switches together: a migration re-emitting `get_job_proof_data` and `refresh_watchdog_flags`, plus the screens/printouts (shared helper in `src/lib/jobEpa.ts`). One PR so customer proof and staff screens never disagree. Needs PR A live. Its own contract section and challenge. | Sprayed jobs stop moving with catalog corrections. |
| **C** (clearing dropped by Mason, 2026-12-22; see the end of this page) | Catalog clearing on a real EPA change + Label Review / workbook refusals, rebuilt on the current function bodies. Needs B live. | Corrected products lose the old label's values. |

## PR A rules

1. **Columns** on `job_product_epa`: `rei_hours integer`, `phi_days integer`, `rei_not_applicable boolean NOT NULL
   DEFAULT false`, `phi_not_applicable boolean NOT NULL DEFAULT false`, `max_label_rate numeric`,
   `max_label_rate_unit text`, `signal_word text`, `label_recorded_at timestamptz`, and `label_source text` with a
   CHECK of `NULL`, `'captured'`, `'cutover'`, `'cutover_epa_differs'`:
   - `captured`: copied when the row was inserted (spray, finish, or a product added to a marked job).
   - `cutover`: copied at this migration from today's product, and the row's kept EPA matches the product's EPA
     (or the row is "Not recorded").
   - `cutover_epa_differs`: copied at this migration, but the product's EPA has changed since the job kept its number,
     so these values may belong to the replacement label. Kept so nothing printed changes, marked so PR B can decide
     how to show it.
   - `NULL`: no label kept (the product no longer existed at cutover, or a row inserted while capture was rolled
     back). Readers treat it as "no snapshot".
   A CHECK ties `label_source` and `label_recorded_at` (both NULL or both set). A kept NULL value (for example no
   REI on the label then) is a kept value: readers choose snapshot vs product by `label_source`, never by whether a
   field is NULL; the max rate and its unit are always taken as one pair.
2. **Capture.** A `BEFORE INSERT` row trigger on `job_product_epa` reads the product and sets every label column,
   `label_recorded_at = clock_timestamp()` and `label_source = 'captured'`, overwriting anything the insert supplied.
   The trigger function is `STABLE`, so it reads products with the snapshot of the inserting statement: the
   freeze's single `INSERT … SELECT` captures every product of the job, and its EPA numbers, from one catalog
   version (PostgreSQL: STABLE functions use the calling query's snapshot; VOLATILE ones take a fresh one per
   statement). It does not rewrite the EPA number. Product missing → value columns NULL, flags false, `label_source`
   NULL. A product added later to a marked job is captured by its own statement (its own catalog version).
   `label_recorded_at` is when the copy was written, not the catalog version's time.
   Owner `postgres`, `SET search_path = public, pg_temp`, EXECUTE revoked from every app role; not definer (it runs
   inside the owner-run KI-195 writers).
3. **"Not recorded" rows** capture values too, `label_source = 'captured'`, `not_recorded` stays true and the EPA
   stays NULL. These values are what such a job prints today; PR B decides whether they print plainly or marked.
4. **Cutover fill.** First lock the referenced product rows `FOR SHARE` (before the table lock, the order a spray
   save uses; a correction committed before this point is copied, one starting after waits for the migration), then
   add the columns and trigger, then fill every
   existing row from its product with `label_source` per rule 1. Rows whose product is gone stay NULL.
5. **Insert-only stays insert-only.** No grant or policy changes; the cutover fill is the only UPDATE, run by the
   migration as owner.
6. **Preflight** pins the KI-195 writers, their dispatcher and `_epa_norm` (body md5, owner, definer, search_path),
   the three recording trigger definitions (enabled `O` or `A`), refuses if any other function body inserts into
   `job_product_epa`, and refuses if the columns exist. Each statement is bounded (5 s lock wait, 30 s statement).
   **Postflight** checks: every row of an existing product has a snapshot whose seven values equal the product's
   (products are locked), `label_source` per rule 1, the trigger enabled, the function not executable by app roles,
   grants still owner-write and signed-in-read on every new column.
7. **Docs/types:** `src/types/supabase.ts`, migration record, `docs/changelog.d/`. `.claude/schema-registry.json` is
   refreshed from live after apply (`regen-schema-registry`), not hand-edited.

## Readers (switch in PR B, all together)

Rule for every past-work reader (PR B): a row with `label_source` set → the job line's own REI/PHI where that
reader already honours line values, else the kept value (including a kept NULL), max rate + unit as one pair;
`label_source` NULL or no row → the product. PR B's contract settles line-value consistency between readers, batch
prints, flags display, `cutover_epa_differs` display, FieldView identity, RLS/visibility of the read, and the
watchdog's prior-job join (Astra findings 1-6, 10, 20-38, 43-53, 68-77, 104-109 are PR B or C scope).

| # | Reader | Reads live today |
|---|---|---|
| A | `get_job_proof_data` (customer "Your field was sprayed" proof) | REI, PHI, signal word |
| B | `refresh_watchdog_flags` "rate over label" and "REI not cleared" | max rate + unit, REI |
| 1 | `chemicalApplicationReportFetch.ts` (Chemical Application Report, field sheet, batch print, chemical summary) | REI, PHI |
| 2 | `JobDetail.tsx` sheet builder | REI, PHI |
| 3 | `JobDetail.tsx` WPS notice → `wpsNoticePdf.ts` | signal word, REI, PHI |
| 4 | `applicatorSheetPrintData.ts` `sheetSafety` | EPA, signal word, REI, PHI |
| 6 | `FieldApplicationInvoice.tsx` reopened invoice from a job | max rate + unit, REI, PHI |
| 9 | `FieldView.tsx` crew job card | REI, PHI |
| 10 | `JobLabelCorrectionsNotice` on a sprayed in-progress job | REI, PHI |
| 11 | `JobDetail.tsx` max-rate badges and block-mode save gate | max rate + unit |

Current-work readers that stay live: new job line prefill, field-invoice line picking, catalog screens, rate review
functions, a standalone field invoice with no job, RUP sales capture (stores its own copy at invoice time).

## Rules that always hold (PR A)

- No app path changes a snapshot after insert (no write grants; first row wins).
- Every row of a marked job whose product exists carries a snapshot after PR A (postflight).
- Nothing any user sees changes in PR A.

## Timing

- Two spray saves on one job: serialized by KI-195's job row lock; first insert wins; the losing insert's trigger
  output is discarded with its row.
- Label correction concurrent with a spray save: the freeze's one statement snapshot decides; the job keeps a
  consistent catalog version (numbers and values together). A correction committing after that snapshot reaches
  only jobs not yet marked.
- Label correction during the migration: waits on the `FOR SHARE` lock (5 s lock timeout on the migration's own
  waits; the product edit waits for the migration's short transaction).
- Retry after timeout: the writers are idempotent per (job, product).

## Rollback

A reviewed migration that drops the capture trigger `trg_job_product_epa_keep_label` and its function; keep the columns and the final-values guard `trg_job_product_epa_label_final` (it only protects history). While rolled back, new rows get
`label_source` NULL (readers: no snapshot, product values, today's behaviour). Roll-forward is its own migration
(this file's preflight refuses existing columns): re-create the trigger, then fill rows with `label_source` NULL from
the product as `cutover` / `cutover_epa_differs`. After PR B or C ship, rolling back PR A is not supported alone; B's
and C's rollbacks come first (their contracts).

## Proof cases (local migrated database, `scripts/smoke/undo-paths/harness.mjs`; never production)

1. When a job is sprayed after apply, then each product row carries the product's seven values, `captured`.
2. When the product is then corrected (EPA and every value), then the row is unchanged.
3. When a product is added to a sprayed job, then its row captures the add-time values.
4. When a "Not recorded" row is inserted (a product added to a legacy job), then it captures values and stays Not
   recorded with a NULL number.
5. When an insert supplies its own values/provenance, then the trigger's values win.
6. Cutover: a pre-existing row whose EPA matches gets today's values, `cutover`; one whose product EPA changed gets
   them as `cutover_epa_differs`; a legacy Not recorded row gets `cutover`; a row whose product is deleted stays NULL.
7. Nothing visible changes: `get_job_proof_data` output for a sprayed, a legacy and an open job is identical before
   and after apply (compared as parsed JSON).
8. Access: signed-in users cannot insert, update or delete `job_product_epa`; the job's applicator and a sales rep
   read the new columns; anon reads nothing; no app role executes the trigger function.
9. Second apply stops at the preflight; the migration applies as one message (live apply path).
10. Before the fix: on the old schema, case 2's job has no kept REI (the columns do not exist), so its proof follows
    the correction (shown by the proof call before apply).

## Open business decisions

None for PR A: it changes nothing anyone sees. Presentation of `cutover_epa_differs` and legacy "Not recorded"
values is PR B's decision to raise (recommendation there: print as today).

## Accepted limits

- Jobs marked before PR A whose product was corrected before PR A keep the (already corrected) values they print
  today (`cutover_epa_differs` marks the detectable ones; a REI-only correction before PR A is undetectable).
- "Sprayed" is KI-195's marker: a correction between the physical spray and the record entry reaches the job; an
  accidental spray record or premature finish freezes the job (as it already does for the EPA number); one snapshot
  per job covers all its passes.

## Follow-ups

- PR B (readers) and PR C (clearing): tracked on #2952.
- Field 2.5 `_field_job_label_check` (20270502010000): done in that migration, it reads the kept max rate pair. It is the first
  reader of the kept columns, so a rollback here must come after its rollback.

## Astra challenge settlement (2026-12-22)

- **Changed PR A:** reader switches moved to one PR B (findings 44-50, 87, 96-97, 109); provenance column replaces
  timestamp inference (12-18, 100, 114); STABLE trigger gives one snapshot per freeze, no EPA rewrite (54-55, 113);
  products locked during the fill + value-level postflight (57, 95); preflight checks triggers enabled (93); roll-forward
  named (98-99); kept NULLs and the max-rate pair selected by provenance (7-8, 46); KI-195 description corrected (19).
- **Disproved / accepted with evidence:** 20 (KI-195 postflight: every line of a marked job has a row); 39, 42
  (reader inventory: no other server check reads these values for past work); 90-91 (1 live row at the last pin; the
  added columns are nullable or constant-default, no table rewrite); 94 (preflight text search plus migration
  search; app roles have no INSERT grant); 61-64 (KI-195's established "sprayed" definition, Mason 2026-11-06,
  extended unchanged; listed as accepted limits); 11 (read as "not yet marked", above).
- **Targeted re-check (Astra, 45 findings) settled:** md5 pins filled (1); postflight repeats KI-195's coverage rule
  (2); preflight pins the three trigger definitions via `pg_get_triggerdef`, the dispatcher `_trg_job_epa_freeze`
  and `_epa_norm` bodies, and owner/definer/search_path of all four functions, accepting enabled `O` or `A` (3-7);
  products are locked before the table lock (no lock-order inversion with a spray save, 12) and each statement has a
  30 s bound (15); proof now drives the real spray-record and finish triggers (40). Disproved: 8 (`products`
  flags are `NOT NULL DEFAULT false`, `20270303130000`). Wording corrected: missing product stores false flags with
  `label_source` NULL (9); late-added products each read their own statement's catalog version (10); a correction
  committing before the product lock is copied (16); the roll-forward re-creates the function and its copies are
  roll-forward-time values (18-21). Accepted: 13 (live row count is read at apply time with the record's pre-apply
  query; the Supabase MCP is production and is not used here), 17 (the one-message apply path is the delivery rule),
  25-28 (no reader changes in A; PR B's), 29-30 (KI-195 semantics, unchanged), 31-37 (as above), 38-39 (STABLE
  snapshot semantics are PostgreSQL documented behaviour; a two-session race test is not built), 41-45 (PR B, or
  rollback which is its own reviewed migration).
- **PR B / C scope (not built here):** 1-6, 10, 21-38, 40-41, 43, 47-53, 56, 58-60, 65-89, 101-108, 110-112, 115-117.
  Each goes into PR B's or C's contract and challenge.

## Update kept from the 2026-12-04 contract (removed 2026-12-23)

Mason decided on 2026-12-22 not to clear label values automatically after an EPA number change (#2952, closed). Where this contract plans PR C to clear them, that work is no longer wanted. What PR B still owes is decided on the open issue for EPA number changes, #4580.
