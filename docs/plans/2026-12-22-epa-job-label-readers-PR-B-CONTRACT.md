# Issue #2952 part 2, PR B · Past-work readers show the label the job was sprayed under

**Contract, 2026-12-22.** Base: `origin/staging` c3b170b102. Builds on PR A (#4350, merged to staging 3ccf307061):
`job_product_epa` keeps, per sprayed/finished job and product, `rei_hours`, `phi_days`, `rei_not_applicable`,
`phi_not_applicable`, `signal_word`, `max_label_rate`, `max_label_rate_unit`, with `label_source` set
(`captured`, `cutover`, `cutover_epa_differs`) or NULL (no copy). Parent contract:
`docs/plans/2026-12-22-epa-job-label-snapshot-CONTRACT.md`.

## Established decision

- **Mason, 2026-12-20:** an already-sprayed job keeps the REI/PHI it was sprayed under; only new jobs use a corrected
  label. Mason, 2026-12-22: "start PR B to switch the screens over".

## Outcome

After a product's label is corrected, every screen, printout and customer proof about a job that was already
sprayed or finished shows (or checks against) the values the job kept, not the corrected catalog. Jobs not yet
sprayed, and every current-work screen, keep reading the catalog exactly as today. Watchdog flags follow in their
own PR (see "Watchdog moved out").

## The one rule (every switched reader)

For a job and product: a `job_product_epa` row with `label_source` set → use its kept value for every label value
that reader already shows, a kept blank included; the max rate and its unit always as one pair. No row, or
`label_source` NULL → the catalog, as today. Where a reader already lets the job line's own REI/PHI
(`job_chemicals.rei_hours/phi_days`) win, that stays: the office typed it for this job; the kept value replaces only
the catalog fallback beneath it. No reader starts or stops honouring line values in this PR.
`cutover_epa_differs` and legacy "Not recorded" rows print their kept values plainly: they equal what the job
printed on the day PR A applied, so nothing a customer already saw changes.

## Readers switched in this PR

| # | Reader | Change |
|---|---|---|
| A | `get_job_proof_data` (customer proof) | Signal word, and REI/PHI under the line value, from the kept row when `label_source` set (`k` is already joined). |
| 1 | `chemicalApplicationReportFetch.ts` (Chemical Application Report, applicator field sheet) | Through `applyKeptEpa`, which now also overlays kept values. |
| 2 | `JobDetail.tsx` sheet builder | Same helper. |
| 3 | `JobDetail.tsx` WPS notice | Same helper (signal word, REI, PHI). |
| 4 | `applicatorSheetPrintData.ts` `sheetSafety` | Given the job id: kept EPA number (KI-195 rule it missed) and kept signal word/REI/PHI. |
| 6 | `FieldApplicationInvoice.tsx` invoice opened from a job | Kept max pair/REI/PHI for products the job kept; engine-built invoice with no job stays catalog. |
| 9 | `FieldView.tsx` crew job card REI/PHI | Adds `product_id` to the read; kept REI/PHI for products the job kept. |
| 10 | `JobLabelCorrectionsNotice` | Shows only on scheduled jobs (Mason, 2026-12-22); a product the saved job already kept a label for is not offered the catalog correction. A failed kept read shows the existing "could not check" line. |
| 11 | `JobDetail.tsx` max-rate badges and block-mode save gate | **Unchanged: today's catalog max, as before PR B** (Mason, 2026-12-22, after Sol rounds 4-6). |

Shared helper: `src/lib/jobEpa.ts` (`applyKeptEpa`, `readKeptLabels`, `overlayKeptLabel`). Every read checks the
job is visible before and after (existing KI-195 pattern) and throws on a failed read: a past-work reader never
falls back to the catalog silently. Crew paths read through the existing `jobs_crew` RLS policy on
`job_product_epa` (PR A did not change it).

## Not changed (current work, or outside the rule)

New-line prefill, field-invoice line picking, catalog screens, rate review, label review, a standalone field
invoice, RUP sale capture (stores its own signal word at invoice time), filed batch passes that print "See label"
(`sprayRecordFigures.ts`), and `application_records.product_data` (no label values stored there).

## Migration (one new file)

`CREATE OR REPLACE` of `get_job_proof_data(uuid, uuid)` from its latest body (20270417120000 line 994) with only
the label reads changed. Preflight pins the current body (md5, owner, definer, search_path) so a concurrent re-emit
cannot be overwritten silently; postflight re-checks owner, definer, its existing search_path, grants equal to
before and the new body's md5. No table, grant or policy change. Rollback: a migration re-emitting the pinned
previous body.

## Watchdog moved out (2026-12-22, pre-staging apply review)

The first draft also re-emitted `refresh_watchdog_flags` (rate-over-label max pair; prior job's REI). The trusted
pre-staging RLS reviewer refused it: a re-emitted callable mutating RPC must take `p_idempotency_key`, which
changes its signature and its three callers (WatchdogFlagBanner, WatchdogExceptions, OfficeCockpit) and needs its
own replay design for a convergent rebuild. That is its own PR, tracked on #2952. Until then the watchdog judges old
jobs by the live catalog, as it does today; the customer proof and every screen use the kept values.

## Proof cases (local migrated DB; unit tests for screens)

1. Sprayed job, then product corrected (REI, PHI, signal word, max rate): proof JSON and every screen helper show
   the kept values; an unsprayed job on the same product shows the corrected ones.
2. Job line REI/PHI override still wins on the proof and the report.
3. Kept blank REI stays blank (does not fall to the catalog).
4. `label_source` NULL row → catalog values.
5. (Moved out with the watchdog.) This file leaves `refresh_watchdog_flags` byte-identical.
6. Proof JSON for a job with no correction is identical before and after the migration.
7. Kept-row read fails or job becomes invisible → the screen aborts, never prints catalog values.

## Open business decisions

None: Mason's 2026-12-20 rule decides every switched reader; displays keep their current wording.

## Follow-ups

- Watchdog reads the kept max pair and prior REI, with an idempotency key added (its own PR; see above).

- Watchdog REI flag ignores the prior job line's own REI (pre-existing; unchanged here).
- WPS notice and safety sheet ignore job line REI/PHI (pre-existing; unchanged here).
- Field 2.5 `_field_job_label_check` reads the live max for sprayed passes (note in shared session notes).
- PR C: EPA-change clearing and Label Review refusals.

## Astra challenge settlement (2026-12-22, 229 findings)

- **Changed:** the proof function keeps its own `search_path = public, extensions, pg_temp` (117: the migration pins
  and re-checks each function's existing setting instead of forcing one); every SQL substitution is a
  `CASE WHEN label_source IS NOT NULL` choice, never `COALESCE(kept, catalog)`, so a kept blank stays blank (128);
  the JobDetail max-rate read and the corrections notice re-run when the job id changes, not only the product set
  (81, 88, 89); the corrections notice no longer offers any catalog change for a product the job kept (90-92);
  a failed kept read on the safety sheet marks safety "could not be loaded" (69, the sheet's existing failure path).
- **Refuted with evidence:** `job_product_epa` SELECT is `EXISTS (jobs_crew j WHERE j.id = job_id)`
  (20270308040000:287), the same view the crew visibility check reads, and the office check reads `jobs`
  (44, 56); `(job_id, product_id)` is the table's primary key (20261204120000:149), so joins cannot duplicate
  (59); one row per product and a job's product count is far below the API row cap (50, 60); every overlay target
  map is built fresh per read (52, 53); masterMix/projected-use reports pass `keptEpa: false` because they plan
  future work (62, 77); a job whose kept row appears mid-session (spray recorded in another tab) shows the catalog
  until reload, and at capture time the kept values equal the catalog, so only a correction in that same window
  differs (82, 110, accepted).
- **Already settled by Mason or PR A (not reopened):** one snapshot per job and product, taken at KI-195's
  "sprayed" marker; legacy/cutover rows print what they printed on the day PR A applied (1-27).
- **Pre-existing, unchanged by this PR, logged as follow-ups on #2952:** readers that ignore job-line REI/PHI
  (WPS notice, safety sheet, crew card, field invoice, watchdog prior line) (30-35, 103, 109, 143-144); the
  watchdog's timing, review-removed passes, product-per-field and suggested-rate fallback rules (129-136, 145-164);
  JobDetail's existing degrade-to-catalog when the by-id label read fails (83-87, 97-99); the proof listing current
  job lines rather than per-pass products (119-122); applicability flags not shown on printouts (36-38, 123);
  Field 2.5 `_field_job_label_check` (137).
- Remaining findings are wording, evidence requests covered by the proof cases above, or restatements of these.

## Sol round 1 settlement (head c6f794dc7e)

- **Fixed:** the safety sheet keeps a `cutover_epa_differs` product wholly on the catalog (never the old EPA number
  beside the replacement label's values; `applyKeptEpa(..., { oneSourcePerRow: true })`); the corrections notice
  re-reads the kept labels when "Update to current label" is clicked, so a spray recorded on the open page stops
  the catalog value; a saved job's by-id label read that fails or comes back short now fails closed (Save blocked)
  instead of falling back to the cached catalog max; the safety sheet's source line says a sprayed job shows the
  label it was sprayed under.
- **Deferred (follow-ups on #2952):** JobDetail's max-rate map and the crew card do not refresh when the first
  spray is recorded on the same open page (only a catalog correction in that same window differs; reload
  corrects it); re-picking the same product on a job-linked invoice line takes the catalog max until reload; the
  invoice reload after Unpost can replace a fast edit (pre-existing window, slightly longer); an applicator packet
  whose safety section could not be loaded still counts as printed (pre-existing behaviour for any safety read
  failure); migration preflight/replace is not locked against a second, differently named migration replacing the
  same function at the same moment (applies run one at a time from the release flow).
- **Refuted:** the local proof covers the database reader; the screens' max-rate use is covered by unit tests of
  the shared helper and each caller.
- Pre-existing (Sol and Luna): job-line overrides ignored by WPS, safety sheet, crew card, invoice and watchdog;
  the proof lists current job lines (a line removed after the spray drops out). Follow-ups on #2952.

## Sol round 2 settlement (head 5b2cd4fc97)

- **Fixed:** the corrections notice's click-time check never applies over lines edited while it ran (it compares
  the lines it clicked with the current ones, and both buttons are disabled during the check); the field invoice
  reads the kept labels alongside the product labels, so the load takes no longer than before; JobDetail clears
  "labels loaded" whenever a new label read starts, so an earlier success cannot pass Save after a later failure;
  the safety sheet also keeps a product with a kept row but no label copy wholly on the catalog, and its source line
  says "a sprayed job shows the label values it kept"; the migration no longer uses a temp table, accepts its own
  new body on a re-run (a statement-by-statement apply can be re-run safely) and checks grants by rule.
- **Deferred (follow-ups on #2952), as in round 1:** open screens not refreshed when the first spray is recorded on
  the same page; re-picking a product on a job-linked invoice; a packet with an unloaded safety section counting as
  printed; two differently named migrations replacing the same function at the same moment; screen tests that
  drive the kept maximum through each save gate.

## Sol round 3 settlement (head 92f8d2bced)

- **Fixed:** the round-2 click-time check is removed (it raced with Save). Instead JobDetail counts each reload of
  the saved job (after a save, spray or finish) and both the corrections notice and the max-rate read re-run on it;
  the notice keys its data by product set and job load, so nothing from an earlier load is offered while the new
  read runs and a product the job has just kept a label for is never offered. The safety-sheet source line says
  "where it kept them".
- **Deferred (follow-ups on #2952):** a spray recorded from another device is not seen until the page reloads; a
  transient kept-label read failure keeps Save blocked until the job reloads; re-picking a product on a job-linked
  invoice; the migration checks grants by rule rather than comparing the full grant list (LOW).

## Sol round 4 settlement (head fbb0939240) and Mason's decision

- **Mason, 2026-12-22 (stop rule: the corrections notice drew a HIGH in rounds 1-3):** the "Update to current
  label" offer shows only on scheduled jobs. Recorded in `docs/manual/decision-log.d/`.
- **Fixed (HIGH):** the JobDetail max-rate check on a sprayed job used only the kept max, so remaining work could
  pass a stricter corrected max. It now uses the stricter of the two (same unit: the lower; different units: the
  catalog's, as before; catalog blank: the kept one). Never looser than before this PR.
- **Deferred (follow-ups on #2952), as before:** safety sheet keeps a cutover_epa_differs product on the catalog
  (one source per row) while the proof shows its kept values; invoice product re-pick and Unpost reload window;
  JobDetail badges and loaded flag during a same-product reload; a packet with an unloaded safety section counting
  as printed; the proof script does not drive screen gates (screens are unit-tested).

## Sol round 5 settlement (head 03c1babef7)

- **Fixed (HIGH):** a kept zero or blank max no longer replaces a usable catalog max. The rule lives in one tested
  helper, `stricterMax` in `src/lib/jobEpa.ts`: an unusable max never wins; the lower of two usable maxes in the same
  unit wins; otherwise the catalog's. It is never looser than the catalog alone.
- **Fixed (MED):** JobDetail's "labels loaded" flag is keyed by product set AND job load, so a reload with the same
  products cannot pass Save on the earlier read.
- **Deferred (follow-ups on #2952):** invoice Unpost reload window and same-product re-pick; a packet with an
  unloaded safety section counting as printed (pre-existing); the proof script does not drive screen gates (they
  are unit-tested, `stricterMax` included).

## Sol round 6 and Mason's decision (head 09f0e76e2e)

- **Round 6 HIGH:** the stricter-of max check treated `fl. oz/ac` and `fl oz/ac` as different units, the third
  HIGH in a row on the JobDetail max-rate check.
- **Mason, 2026-12-22:** drop that change. The JobDetail max-rate badges and save check read today's catalog max,
  exactly as before PR B; the `stricterMax` helper is removed. Sprayed jobs still keep their REI/PHI, signal word
  and EPA number on the proof, printouts, crew card and field invoice. Recorded in `docs/manual/decision-log.d/`.
- **Follow-up on #2952:** whether the Job screen should judge remaining work on a sprayed job by its kept max (needs
  one shared unit-normalising comparison first).
