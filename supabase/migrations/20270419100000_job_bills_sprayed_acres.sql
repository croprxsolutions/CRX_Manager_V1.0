-- KI-185 (#2176, HIGH; decision 33, Mason 2026-11-21/22): a finished job bills, splits payer shares and takes stock for the
-- acres actually sprayed, not the planned acres.
-- Contract: docs/plans/2026-11-22-job-bills-sprayed-acres-CONTRACT.md (re-checked 2026-12-06 on staging 6afad7680).
-- Mason 2026-12-06 ("Build now, Taha approves"; "wait for taha on it dont merge"): field-application billing is Mason's
-- work; the PR re-creates Transfer to Invoice and waits for Taha's GitHub Approve; no agent merges it.
--
-- Written 2026-12-06. STATUS: NOT APPLIED (local candidate). Apply status is tracked only in
-- docs/reference/migrations.d/20270419100000_job_bills_sprayed_acres.md. Re-read the live ledger before applying.
--
-- WHY: completion wrote the acres sprayed per field on the spray record but took stock for the planned chemical quantities,
--   and Transfer to Invoice (manual and office auto-draft) billed job_fields.acres_to_treat and the planned quantities.
--   A job planned at 100 acres and sprayed on 80 billed 100 and took stock for 100.
--
-- WHAT (legacy stock path only: batch-path jobs are refused by complete_job and never reach this completion):
--   1. application_records gains sprayed_revision (1 = written by this completion; NULL = written before it) and
--      planned_acres (required when sprayed_revision is set). Only a record with sprayed_revision is billed from what
--      was sprayed.
--   2. _complete_job_replay_impl_20261015 (re-emitted from 20270410150000, md5 pinned):
--      * field_acres entries are validated: a list; each entry names a field on the job (field_id; a field is on a job
--        once); acres a plain number of 0 or more and no more than the field's recorded size (Mason 2026-12-06,
--        FIELD_ACRES_TOO_LARGE; overspray up to that size is allowed); no unknown or repeated field. A job field not in the list keeps the plan, as
--        today (the phone sends [] for a whole-job card and only the fields its card shows). A bad list refuses the completion (FIELD_ACRES_*). A call with no field_acres (the office
--        Complete today) keeps the plan, as before.
--      * a job with 0 acres sprayed on every field is refused (NOTHING_SPRAYED; Mason answer 4: cancel it instead).
--      * the record header is always the sum of its field rows as stored (Astra #11); quantities are scaled from that
--        stored sum. A job with no fields is completed and billed as before (no sprayed_revision).
--      * each line's sprayed quantity = planned quantity x sprayed total / planned total (planned total = the job
--        fields' planned acres, acres_to_treat else the field's acres, the same fallback the record uses; when they sum
--        to 0 the planned quantity stands; when sprayed = planned it is exactly the planned quantity; rounded to 6
--        places otherwise). Mason answer 2: lines with and without a rate shrink alike.
--      * stock is taken for the sprayed quantity (same unit conversion, count-once group and flags as before); the
--        ledger note names the sprayed and planned acres when they differ.
--      * the record's product_data keeps each line's sprayed quantity (quantity), planned_quantity, job_chemical_id
--        (as at completion), and for a company line its stock_claim, stock_deducted and stock_unit (for the later correction action).
--   3. _transfer_job_to_invoice_intent_impl_20260908 (re-emitted from 20270416213000, md5 pinned), for a job whose record
--      has sprayed_revision:
--      * refuses when the record has 0 acres sprayed (NOTHING_SPRAYED), when the job's chemicals no longer match the
--        record (product, planned quantity, unit, grower-supplied: save_job already refuses such edits on a completed
--        job), or when a sprayed field is no longer on the job (JOB_CHANGED_AFTER_COMPLETION).
--      * the header acres, field names and crop, each owner's acres, the single-invoice share acres, the per-acre
--        application fee and the applied totals use the acres sprayed; a field (and so a grower) with 0 acres sprayed
--        bills nothing and needs no payer (Mason answer 3); each line bills its sprayed quantity (recomputed from the
--        stored planned and sprayed acres and the line's locked planned quantity, the same figure stock used). Prices,
--        payers, splits, checks and locks unchanged. A field whose planned acres were blank now bills the acres on its
--        spray record (completion already recorded the field's acres for it).
--      A job completed before this migration (record without sprayed_revision) bills exactly as before.
--   3b. Booking draws (Mason, 2026-12-06: "Fix it in this PR"; Taha's booking calculation, flagged for his review):
--      _sync_quote_job_reservations (re-emitted from 20270309090000, md5 pinned) reads a completed job's demand as
--      its sprayed quantities, and completion rebuilds the job's draw after the record keeps them (the status trigger
--      drew the plan first). A booking-backed job sprayed 80 of 100 draws 80; the unused 20 stay on the customer's
--      booking and its hold. Active jobs and jobs completed before this migration draw exactly as before.
--   4. Seven private helpers (owner postgres, no API grant): _job_sprayed_qty_20270418, _job_sprayed_record_20270418,
--      _job_sprayed_total_20270418, _job_field_sprayed_20270418, _job_line_sprayed_qty_20270418,
--      _job_sprayed_shares_20270418, _job_sprayed_check_20270418.
--   5. Direct writes to application_records and application_record_fields are closed (contract C-1 settlement):
--      INSERT/UPDATE/DELETE revoked from PUBLIC, anon and authenticated (table and every column), and the
--      arf_insert/arf_update/arf_delete policies dropped. No screen writes either table (git grep of src/ and
--      supabase/functions/); completion, blend-ticket filing and reversal write them as owner-rights functions and
--      process-blend-ticket uses the service role (kept).
--
-- NOT CHANGED: who may complete or transfer; idempotency (complete_job and transfer_job_to_invoice wrappers keep their
--   key checks and receipts; only private bodies change, after the key checks); the plan (job_fields, job_chemicals are
--   never rewritten); blend-ticket filing and invoices; the field-app invoice editor (save_field_app_invoice) and Split
--   Billing; jobs completed before this migration; batch-path jobs; existing rows.
-- DEFERRED (contract, own PRs): the "correct sprayed acres" action (answer 5, C-1..C-6), invoice-edit design (a)/(b)
--   (S-1, S-2, S-5, S-6), S-4 auto refund (parked), the office Complete acres boxes (answer 1, screen PR).
--
-- idempotency-body-check: exempt (complete_job and transfer_job_to_invoice public wrappers are not re-emitted; they keep
--   p_idempotency_key, the key checks and receipt binding; only the private bodies change, after those checks)
-- actor-binding-check: exempt (no new caller-facing function; both bodies keep their p_performed_by = auth.uid() checks)
-- caller-analysis: _complete_job_replay_impl_20261015 :: called only by complete_job (grants unchanged, revoked from API roles)
-- caller-analysis: _transfer_job_to_invoice_intent_impl_20260908 :: called only by transfer_job_to_invoice (grants unchanged)
-- caller-analysis: _sync_quote_job_reservations :: _sync_job_holds, the booking writers and now completion (grants unchanged)
-- caller-analysis: application_records / application_record_fields writes :: no src/ or supabase/functions/ writer;
--   definer functions and the service role keep writing
-- auth: unchanged; the helpers are owner-only (EXECUTE revoked from PUBLIC, anon, authenticated, service_role).
-- rls: no new table; three write policies dropped on application_record_fields (reads unchanged).
--
-- ROLLBACK (its own reviewed migration): re-emit the completion body from 20270410150000 (md5 0fc4e07bd31e23a56c37ca7bf8c9301b) only. Keep this
--   transfer body and its helpers while any record has sprayed_revision: such a job's stock was taken for the sprayed
--   quantity, and a void can make it billable again, so the old transfer would bill the plan. Re-emit the old transfer
--   body (md5 4a5bbfc89bd4a5324dbbf0aab9394a9d) only when no record has sprayed_revision. Keep the booking calculation while any record has
--   sprayed_revision (the old one would count those jobs' planned demand again on the next re-sync). Re-granting direct writes is not part of a rollback.
--
-- ORDERING: after 20270410150000, 20270413210000 and 20270416213000 (whose bodies this pins).
-- Proof: node scripts/smoke/prove-job-sprayed-acres-real-schema.mjs (JOB_SPRAYED_ACRES_PROOF_PASS).

SET LOCAL lock_timeout = '5s';
-- Completion and Create Invoice take their job FOR UPDATE; EXCLUSIVE waits for every one holding a job and holds later
-- ones until this file commits. Residual: a call already inside an old body finishes with the old body; apply outside
-- office hours.
LOCK TABLE public.jobs IN EXCLUSIVE MODE;

DO $preflight$
DECLARE
  v_fn record;
BEGIN
  FOR v_fn IN
    SELECT x.sig, x.md5, p.oid, p.prosrc, p.prosecdef, p.proconfig
      FROM (VALUES
        ('public._complete_job_replay_impl_20261015(uuid, jsonb, uuid, text)', '0fc4e07bd31e23a56c37ca7bf8c9301b'),
        ('public._transfer_job_to_invoice_intent_impl_20260908(uuid, uuid, text)', '4a5bbfc89bd4a5324dbbf0aab9394a9d'),
        ('public._sync_quote_job_reservations(uuid, uuid)', 'dceb55c5ff8556ac974a97a7e85d11b1')
      ) AS x(sig, md5)
      LEFT JOIN pg_proc p ON p.oid = to_regprocedure(x.sig)
  LOOP
    IF v_fn.oid IS NULL OR md5(replace(v_fn.prosrc, chr(13), '')) IS DISTINCT FROM v_fn.md5 THEN
      RAISE EXCEPTION 'SPRAYED_ACRES_PREFLIGHT: % is not the reviewed body', v_fn.sig;
    END IF;
    IF NOT v_fn.prosecdef OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp'] THEN
      RAISE EXCEPTION 'SPRAYED_ACRES_PREFLIGHT: % security or search_path changed', v_fn.sig;
    END IF;
  END LOOP;
  IF to_regprocedure('public._job_sprayed_check_20270418(uuid)') IS NOT NULL
     OR EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'application_records' AND column_name = 'sprayed_revision') THEN
    RAISE EXCEPTION 'SPRAYED_ACRES_PREFLIGHT: already applied';
  END IF;
END;
$preflight$;

CREATE TEMP TABLE _ki185_acl ON COMMIT DROP AS
  SELECT p.oid, p.proacl, p.proowner FROM pg_proc p
   WHERE p.oid IN ('public._complete_job_replay_impl_20261015(uuid, jsonb, uuid, text)'::regprocedure,
                   'public._transfer_job_to_invoice_intent_impl_20260908(uuid, uuid, text)'::regprocedure,
                   'public._sync_quote_job_reservations(uuid, uuid)'::regprocedure);

ALTER TABLE public.application_records
  ADD COLUMN sprayed_revision integer CHECK (sprayed_revision IS NULL OR sprayed_revision > 0),
  ADD COLUMN planned_acres numeric CHECK (planned_acres IS NULL OR planned_acres >= 0),
  ADD CONSTRAINT application_records_sprayed_planned_check CHECK (sprayed_revision IS NULL OR planned_acres IS NOT NULL);
COMMENT ON COLUMN public.application_records.sprayed_revision IS
  'KI-185: set (1) when job completion recorded the acres and quantities actually sprayed; billing then reads this record, never the plan. NULL: written before that (billed from the plan).';
COMMENT ON COLUMN public.application_records.planned_acres IS
  'KI-185: the job''s planned acres at completion (each job field''s acres_to_treat, else the field''s acres); with the field rows'' sprayed acres it fixes each line''s sprayed quantity.';

-- Each line's sprayed quantity: planned quantity x sprayed / planned, to 4 decimals (exactly the plan when nothing changed or nothing was planned).
CREATE FUNCTION public._job_sprayed_qty_20270418(p_quantity numeric, p_planned numeric, p_sprayed numeric)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
 SET search_path = public, pg_temp
AS $fn$
  SELECT CASE
           WHEN p_quantity IS NULL OR p_planned IS NULL OR p_sprayed IS NULL THEN p_quantity
           WHEN p_sprayed = p_planned OR p_planned <= 0 THEN p_quantity
           ELSE round(p_quantity * p_sprayed / p_planned, 4)  -- the invoice line's precision, so bill and stock agree
         END;
$fn$;

-- The job's completion record when it kept what was sprayed (NULL: completed before KI-185, or not completed).
CREATE FUNCTION public._job_sprayed_record_20270418(p_job_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $fn$
  SELECT ar.id FROM public.application_records ar
   WHERE ar.source_type = 'job' AND ar.source_id = p_job_id
     AND ar.job_applied_record_id IS NULL AND ar.sprayed_revision IS NOT NULL
   ORDER BY ar.created_at, ar.id LIMIT 1;
$fn$;

-- Total acres sprayed on the job (NULL when the record did not keep them).
CREATE FUNCTION public._job_sprayed_total_20270418(p_job_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $fn$
  SELECT COALESCE(sum(arf.acres), 0)
    FROM (SELECT public._job_sprayed_record_20270418(p_job_id) AS id) r
    LEFT JOIN public.application_record_fields arf ON arf.application_record_id = r.id
   WHERE r.id IS NOT NULL
   GROUP BY r.id;
$fn$;

-- A job line's quantity to bill: its sprayed quantity when the record kept it, else the line's own (planned) quantity.
CREATE FUNCTION public._job_line_sprayed_qty_20270418(p_job_id uuid, p_quantity numeric)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $fn$
  SELECT COALESCE(
    (SELECT public._job_sprayed_qty_20270418(p_quantity, ar.planned_acres, public._job_sprayed_total_20270418(p_job_id))
       FROM public.application_records ar WHERE ar.id = public._job_sprayed_record_20270418(p_job_id)),
    p_quantity);
$fn$;

-- The transfer's payer rows with each field's acres sprayed (fields with 0 sprayed left out). A job completed before
-- KI-185 gets _job_transfer_shares_20270207's rows unchanged.
CREATE FUNCTION public._job_sprayed_shares_20270418(p_job_id uuid)
 RETURNS TABLE (field_id uuid, customer_id uuid, split_pct numeric, is_primary boolean, acres_to_treat numeric, pricing_note text)
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $fn$
  WITH r AS (SELECT public._job_sprayed_record_20270418(p_job_id) AS id),
  sprayed AS (
    SELECT arf.field_id, sum(arf.acres) AS acres
      FROM r JOIN public.application_record_fields arf ON arf.application_record_id = r.id
     GROUP BY arf.field_id)
  SELECT s.* FROM public._job_transfer_shares_20270207(p_job_id) s, r WHERE r.id IS NULL
  UNION ALL
  SELECT d.field_id, d.customer_id, d.split_pct, d.is_primary, sp.acres, d.pricing_note
    FROM (SELECT DISTINCT s.field_id, s.customer_id, s.split_pct, s.is_primary, s.pricing_note
            FROM public._job_transfer_shares_20270207(p_job_id) s) d
    JOIN sprayed sp ON sp.field_id = d.field_id
   WHERE sp.acres > 0;
$fn$;

-- Acres sprayed on one field of the job (NULL when the record did not keep them).
CREATE FUNCTION public._job_field_sprayed_20270418(p_job_id uuid, p_field_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $fn$
  SELECT COALESCE(sum(arf.acres), 0)
    FROM (SELECT public._job_sprayed_record_20270418(p_job_id) AS id) r
    LEFT JOIN public.application_record_fields arf ON arf.application_record_id = r.id AND arf.field_id = p_field_id
   WHERE r.id IS NOT NULL
   GROUP BY r.id;
$fn$;

-- Refuses a transfer the spray record can't back: nothing sprayed, chemicals changed since completion, or a sprayed
-- field no longer on the job. A job completed before KI-185 passes.
CREATE FUNCTION public._job_sprayed_check_20270418(p_job_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_rec uuid := public._job_sprayed_record_20270418(p_job_id);
BEGIN
  IF v_rec IS NULL THEN RETURN; END IF;
  IF COALESCE(public._job_sprayed_total_20270418(p_job_id), 0) <= 0 THEN
    RAISE EXCEPTION 'NOTHING_SPRAYED: this job''s spray record has 0 acres sprayed, so there is nothing to invoice. Nothing was invoiced.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
       (SELECT (e->>'product_id')::uuid, (e->>'planned_quantity')::numeric, e->>'unit', COALESCE((e->>'customer_supplied')::boolean, false)
          FROM public.application_records ar, jsonb_array_elements(ar.product_data) e WHERE ar.id = v_rec
        EXCEPT ALL
        SELECT jc.product_id, jc.quantity, jc.unit, COALESCE(jc.customer_supplied, false) FROM public.job_chemicals jc WHERE jc.job_id = p_job_id)
       UNION ALL
       (SELECT jc.product_id, jc.quantity, jc.unit, COALESCE(jc.customer_supplied, false) FROM public.job_chemicals jc WHERE jc.job_id = p_job_id
        EXCEPT ALL
        SELECT (e->>'product_id')::uuid, (e->>'planned_quantity')::numeric, e->>'unit', COALESCE((e->>'customer_supplied')::boolean, false)
          FROM public.application_records ar, jsonb_array_elements(ar.product_data) e WHERE ar.id = v_rec))
     OR (SELECT count(*) FROM public.application_records ar
          WHERE ar.source_type = 'job' AND ar.source_id = p_job_id
            AND ar.job_applied_record_id IS NULL AND ar.sprayed_revision IS NOT NULL) > 1
     OR EXISTS (SELECT 1 FROM public.job_fields jf WHERE jf.job_id = p_job_id
                 AND NOT EXISTS (SELECT 1 FROM public.application_record_fields arf
                                  WHERE arf.application_record_id = v_rec AND arf.field_id = jf.field_id))
     OR EXISTS (SELECT 1 FROM public.application_record_fields arf
                 WHERE arf.application_record_id = v_rec AND arf.acres > 0
                   AND NOT EXISTS (SELECT 1 FROM public.job_fields jf WHERE jf.job_id = p_job_id AND jf.field_id = arf.field_id)) THEN
    RAISE EXCEPTION 'JOB_CHANGED_AFTER_COMPLETION: this job''s chemicals or sprayed fields changed after it was completed, so they no longer match its spray record. Nothing was invoiced; ask an admin to check the job against its spray record.' USING ERRCODE = 'P0001';
  END IF;
END;
$fn$;

ALTER FUNCTION public._job_sprayed_qty_20270418(numeric, numeric, numeric) OWNER TO postgres;
ALTER FUNCTION public._job_sprayed_record_20270418(uuid) OWNER TO postgres;
ALTER FUNCTION public._job_sprayed_total_20270418(uuid) OWNER TO postgres;
ALTER FUNCTION public._job_line_sprayed_qty_20270418(uuid, numeric) OWNER TO postgres;
ALTER FUNCTION public._job_sprayed_shares_20270418(uuid) OWNER TO postgres;
ALTER FUNCTION public._job_sprayed_check_20270418(uuid) OWNER TO postgres;
ALTER FUNCTION public._job_field_sprayed_20270418(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._job_sprayed_qty_20270418(numeric, numeric, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._job_sprayed_record_20270418(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._job_sprayed_total_20270418(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._job_line_sprayed_qty_20270418(uuid, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._job_sprayed_shares_20270418(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._job_sprayed_check_20270418(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._job_field_sprayed_20270418(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._complete_job_replay_impl_20261015(p_job_id uuid, p_applied_info jsonb, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor          uuid := auth.uid();
  v_existing       jsonb;
  v_job            record;
  v_record_number  text;
  v_record_id      uuid;
  v_product_data   jsonb;
  v_weather        jsonb;
  v_chem           record;
  v_inv            record;
  v_inv_found      boolean;
  v_jf             record;
  v_first_field_id uuid;
  v_field_count    int := 0;
  v_short_count    int := 0;
  v_new_avail      numeric;
  v_short_flag     boolean;
  v_result         jsonb;
  v_deduct_qty     numeric;
  -- Count once: this line's claim, the job/ticket group's claims and amount taken so far,
  -- and the part of the claim another posting already took.
  v_claim          numeric;
  v_cj             numeric;
  v_ct             numeric;
  v_taken          numeric;
  v_counted        numeric;
  v_counted_count  int := 0;
  -- U11<<< raw-fallback bookkeeping for unconvertible units
  v_unconverted    boolean;
  v_unconv_count   int := 0;
  -- >>>U11
  -- U12 (Codex R2 P2): running sum of the per-field acres actually recorded, so
  -- the record header can be corrected when the caller sent 'field_acres' overrides.
  v_acres_sum      numeric := 0;
  v_auto_draft_on    boolean := false;
  v_existing_invoice uuid;
  v_auto_draft_key   text;
  -- N2-7 #106a/#106b<<< actual application date + applicator snapshot locals.
  v_application_date date;
  -- KI-185 (decision 33): sprayed acres per job field, the planned and sprayed totals, each line's sprayed quantity.
  v_elem           jsonb;
  v_acres_txt      text;
  v_match          uuid;
  v_field_name     text;
  v_field_size     numeric;
  v_given          jsonb := '{}'::jsonb;
  v_planned        numeric := 0;
  v_line_qty       numeric;
  v_claims         jsonb := '{}'::jsonb;
  v_applicator_id      uuid;
  v_applicator_name    text;
  v_applicator_license text;
  -- >>>N2-7
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match authenticated user';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT result INTO v_existing
      FROM idempotency_keys
     WHERE idempotency_key = p_idempotency_key AND operation = 'complete_job';
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT j.*, c.farm_name AS customer_name
    INTO v_job
    FROM jobs j
    JOIN customers c ON c.id = j.customer_id
   WHERE j.id = p_job_id
   FOR UPDATE OF j;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job not found: %', p_job_id;
  END IF;

  -- U12: widened with an OR branch — but NARROWER than start_job's (Codex R1 P1,
  -- tightened again R2 P1): complete_job stamps application records + acres for
  -- EVERY field and deducts inventory for EVERY chemical on the job, so a
  -- location-only dispatchee may complete it ONLY when BOTH hold:
  --   (1) EVERY job_fields row on the job is covered by an ACTIVE dispatch owned
  --       by the caller (directly, or via active membership in the dispatched
  --       crew) — an undispatched field means someone's work isn't even assigned
  --       yet, so the whole-job close stays with the office / whole-job assignee;
  --   (2) no OTHER party holds an ACTIVE dispatch anywhere on the job.
  -- On any split/partial-dispatch job this branch stays closed — admin/sales_rep
  -- or jobs.applicator_id complete those, exactly as before this migration.
  -- Still a strict superset of live behavior.
  IF NOT (
    is_admin() OR is_sales_rep()
    -- NULL-SAFE (U12 live-verify finding): when jobs.applicator_id IS NULL this
    -- comparison yielded NULL, and IF NOT (NULL) skips the RAISE — any active
    -- applicator could start/complete a NULL-applicator job. Wrap it so the
    -- branch is FALSE, not NULL, and authorization falls through to the
    -- dispatch-based branch (which is already null-safe).
    OR public._is_job_applicator(p_job_id)  -- KI-73 part C: access ends when the job ends
    OR (
      is_applicator()
      AND public._is_dispatched_to_me(p_job_id)
      -- (1) every field on the job is actively dispatched to the caller.
      -- Crew ownership requires BOTH the membership row AND the crew itself to
      -- be active (RLS R2 M2) — matching _is_dispatched_to_me and the
      -- job_location_dispatches_select policy, so the completion power is never
      -- looser than the read power.
      AND NOT EXISTS (
        SELECT 1
          FROM job_fields jf2
         WHERE jf2.job_id = p_job_id
           AND NOT EXISTS (
             SELECT 1
               FROM job_location_dispatches d2
              WHERE d2.job_field_id = jf2.id
                AND d2.dispatch_status = 'dispatched'
                AND (
                  d2.applicator_id = v_actor
                  OR (d2.crew_id IS NOT NULL AND EXISTS (
                        SELECT 1
                          FROM ground_crew_members gcm
                          JOIN ground_crews gc ON gc.id = gcm.crew_id
                         WHERE gcm.crew_id = d2.crew_id
                           AND gcm.profile_id = v_actor
                           AND gcm.is_active
                           AND gc.is_active))
                )
           )
      )
      -- (2) and nobody ELSE holds an active dispatch on the job. The applicator
      -- comparison is wrapped null-safe (RLS R2 M1): on a crew-held dispatch
      -- d.applicator_id IS NULL, and `NULL = v_actor` would poison the NOT()
      -- into NULL and silently drop the row from the EXISTS.
      AND NOT EXISTS (
        SELECT 1
          FROM job_location_dispatches d
         WHERE d.job_id = p_job_id
           AND d.dispatch_status = 'dispatched'
           AND NOT (
             (d.applicator_id IS NOT NULL AND d.applicator_id = v_actor)
             OR (d.crew_id IS NOT NULL AND EXISTS (
                   SELECT 1
                     FROM ground_crew_members gcm
                     JOIN ground_crews gc ON gc.id = gcm.crew_id
                    WHERE gcm.crew_id = d.crew_id
                      AND gcm.profile_id = v_actor
                      AND gcm.is_active
                      AND gc.is_active))
           )
      )
    )
  ) THEN
    RAISE EXCEPTION 'Not authorized to complete this job';
  END IF;

  IF v_job.status != 'in_progress' THEN
    RAISE EXCEPTION 'Job must be in_progress before completion. Current status: %. Use start_job() first.', v_job.status;
  END IF;

  -- KI-185: the acres sprayed on each job field, by its master field (a field is on a job once:
  -- job_fields_job_id_field_id_key). A job field not listed keeps today's fallback (planned acres): the phone sends [] for a whole-job card and only
  -- the fields its card shows. A bad entry refuses
  -- the completion; nothing is clamped or guessed.
  IF p_applied_info ? 'field_acres' THEN
    IF jsonb_typeof(p_applied_info->'field_acres') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'FIELD_ACRES_INVALID: the acres sprayed must be sent as a list of fields. Nothing was completed.' USING ERRCODE = '22023';
    END IF;
    FOR v_elem IN SELECT e FROM jsonb_array_elements(p_applied_info->'field_acres') e LOOP
      IF jsonb_typeof(v_elem) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'FIELD_ACRES_INVALID: each field''s acres sprayed must name its field. Nothing was completed.' USING ERRCODE = '22023';
      END IF;
      v_acres_txt := btrim(v_elem->>'acres_applied');
      IF v_acres_txt IS NULL OR v_acres_txt !~ '^([0-9]+(\.[0-9]*)?|\.[0-9]+)$' THEN
        RAISE EXCEPTION 'FIELD_ACRES_INVALID: acres sprayed must be a number of 0 or more for every field. Nothing was completed.' USING ERRCODE = '22023';
      END IF;
      SELECT jf.field_id INTO v_match FROM job_fields jf
       WHERE jf.job_id = p_job_id AND jf.field_id::text = lower(btrim(v_elem->>'field_id'));
      IF NOT FOUND THEN
        RAISE EXCEPTION 'FIELD_ACRES_UNKNOWN_FIELD: acres sprayed were sent for a field that is not on this job. Reload the job and try again. Nothing was completed.' USING ERRCODE = '22023';
      ELSIF v_given ? v_match::text THEN
        RAISE EXCEPTION 'FIELD_ACRES_DUPLICATE: acres sprayed were sent twice for one field. Reload the job and try again. Nothing was completed.' USING ERRCODE = '22023';
      END IF;
      -- Mason, 2026-12-06 ("guard"): a field cannot be sprayed on more acres than the field has (a typo like 800 for 80);
      -- overspray up to the field's recorded size is allowed. A field with no recorded size is not checked.
      SELECT f.field_name, f.total_acres INTO v_field_name, v_field_size FROM fields f WHERE f.id = v_match;
      IF v_field_size > 0 AND v_acres_txt::numeric > v_field_size THEN
        RAISE EXCEPTION 'FIELD_ACRES_TOO_LARGE: % acres sprayed is more than field % has (% acres). Check the number. Nothing was completed.',
          v_acres_txt::numeric, v_field_name, v_field_size USING ERRCODE = '22023';
      END IF;
      v_given := v_given || jsonb_build_object(v_match::text, v_acres_txt::numeric);
    END LOOP;
  END IF;

  -- Fires A4's jobs lifecycle trigger → _sync_job_holds releases this job's hold
  -- and re-syncs the parent quote (keeping the draw). The quote hold / booking is
  -- owned by A4 from here; the loop below only deducts physical stock.
  UPDATE jobs SET status = 'completed' WHERE id = p_job_id;

  INSERT INTO job_applied_info (
    job_id, actual_start_time, actual_end_time,
    wind_speed, wind_direction, temperature, humidity,
    actual_gallons_applied, notes
  ) VALUES (
    p_job_id,
    CASE WHEN p_applied_info->>'actual_start_time' IS NOT NULL
      THEN (p_applied_info->>'actual_start_time')::timestamptz ELSE NULL END,
    CASE WHEN p_applied_info->>'actual_end_time' IS NOT NULL
      THEN (p_applied_info->>'actual_end_time')::timestamptz ELSE NULL END,
    (p_applied_info->>'wind_speed')::numeric,
    p_applied_info->>'wind_direction',
    (p_applied_info->>'temperature')::numeric,
    (p_applied_info->>'humidity')::numeric,
    (p_applied_info->>'actual_gallons_applied')::numeric,
    p_applied_info->>'notes'
  )
  ON CONFLICT (job_id) DO UPDATE SET
    actual_start_time      = COALESCE(EXCLUDED.actual_start_time,      job_applied_info.actual_start_time),
    actual_end_time        = EXCLUDED.actual_end_time,
    wind_speed             = EXCLUDED.wind_speed,
    wind_direction         = EXCLUDED.wind_direction,
    temperature            = EXCLUDED.temperature,
    humidity               = EXCLUDED.humidity,
    actual_gallons_applied = EXCLUDED.actual_gallons_applied,
    notes                  = EXCLUDED.notes;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'product_id',       jc.product_id,
        'job_chemical_id',  jc.id,  -- KI-185: ties the line's stock claim to it (ids change if the job is saved later)
        'product_name',     p.product_name,
        'quantity',         jc.quantity,
        'unit',             jc.unit,
        'rate_per_acre',    jc.rate_per_acre,
        'rate_unit',        jc.rate_unit,
        'epa_registration', p.epa_registration,
        'is_rup',           COALESCE(p.is_rup, false),
        -- U4<<< legal record marks a grower-supplied product; the row STAYS in
        -- product_data (REI/PHI watchdog + as-applied proof still see it). (#53/#54)
        'customer_supplied', jc.customer_supplied
        -- >>>U4
      )
      ORDER BY jc.sort_order
    ),
    '[]'::jsonb
  )
  INTO v_product_data
  FROM job_chemicals jc
  LEFT JOIN products p ON p.id = jc.product_id
  WHERE jc.job_id = p_job_id;

  v_weather := jsonb_build_object(
    'wind_speed',     (p_applied_info->>'wind_speed')::numeric,
    'wind_direction', p_applied_info->>'wind_direction',
    'temperature',    (p_applied_info->>'temperature')::numeric,
    'humidity',       (p_applied_info->>'humidity')::numeric
  );

  v_record_number := next_application_record_number();

  SELECT field_id INTO v_first_field_id
    FROM job_fields
   WHERE job_id = p_job_id
   ORDER BY sort_order, id
   LIMIT 1;

  -- N2-7 #106a<<< the ACTUAL application date. The job_applied_info upsert above already
  -- merged the completer-sent start with the start_job-stamped start
  -- (COALESCE(EXCLUDED.actual_start_time, existing)), so that row's actual_start_time is
  -- the single source of truth for "when it was actually applied". Prefer the just-sent
  -- value, then the stored start, then fall back to v_job.job_date EXACTLY as before this
  -- migration when no actual start exists anywhere (byte-identical to old behavior).
  -- Codex R1 P2: cast through the BUSINESS timezone, not the session default
  -- (UTC on Supabase) — a 7:30 PM Central start is still "today" on the legal
  -- record, not tomorrow. CRX operates in US Central only (single-region ag
  -- retailer); if that ever changes this becomes an app_settings value.
  v_application_date := COALESCE(
    (
      COALESCE(
        (p_applied_info->>'actual_start_time')::timestamptz,
        (SELECT jai.actual_start_time FROM job_applied_info jai WHERE jai.job_id = p_job_id)
      ) AT TIME ZONE 'America/Chicago'
    )::date,
    v_job.job_date
  );
  -- >>>N2-7 #106a

  -- N2-7 #106b<<< snapshot the applicator's identity as-of NOW onto the legal record.
  -- Same applicator the record is attributed to (below): the completer when they're an
  -- applicator, else the job-header applicator (which may be NULL for wizard-dispatched
  -- jobs → both snapshot columns stay NULL, additive-safe).
  v_applicator_id := CASE WHEN is_applicator() THEN v_actor ELSE v_job.applicator_id END;
  IF v_applicator_id IS NOT NULL THEN
    SELECT pr.full_name, pr.applicator_license_number
      INTO v_applicator_name, v_applicator_license
      FROM profiles pr WHERE pr.id = v_applicator_id;
    -- Codex R1 P2: applicator_licenses is the CANONICAL license store for staff
    -- (the assignment gate + UI read it); profiles.applicator_license_number is
    -- not maintained by the current frontend. Prefer the newest active canonical
    -- license; keep the profiles value only as a fallback for shops that typed
    -- it there.
    SELECT COALESCE(
             (SELECT al.license_number
                FROM applicator_licenses al
               WHERE al.profile_id = v_applicator_id
                 AND al.is_active = true
               ORDER BY al.expiry_date DESC NULLS LAST
               LIMIT 1),
             v_applicator_license
           )
      INTO v_applicator_license;
  END IF;
  -- >>>N2-7 #106b

  INSERT INTO application_records (
    record_number, source_type, source_id,
    customer_id, applicator_id, field_id,
    application_date, product_data,
    total_acres, total_volume, total_volume_unit,
    vehicle_id, weather_conditions,
    notes, season, created_by,
    -- N2-7 #106b: legal-record applicator snapshot columns.
    applicator_name, applicator_license_number
  ) VALUES (
    v_record_number, 'job', p_job_id,
    v_job.customer_id,
    -- U12 (Codex R2 P1): attribute the legal application record to the person who
    -- ACTUALLY completed it when that person is an applicator — the new location-
    -- dispatch path means the completer may not be jobs.applicator_id (which can
    -- even be NULL for wizard-dispatched jobs). For the whole-job assignee this is
    -- the same value as before (v_actor = v_job.applicator_id); for office closes
    -- (admin/sales_rep) keep the job-header applicator exactly as today.
    -- N2-7: this is exactly v_applicator_id (computed above from the same CASE), so
    -- applicator_id is byte-identical to live; reusing the local keeps it in lockstep
    -- with the name/license snapshot.
    v_applicator_id,
    v_first_field_id,
    -- N2-7 #106a: actual application date (was v_job.job_date).
    v_application_date, v_product_data,
    v_job.total_acres,
    (p_applied_info->>'actual_gallons_applied')::numeric,
    'gallons',
    v_job.vehicle_id, v_weather, v_job.notes, v_job.season,
    p_performed_by,
    -- N2-7 #106b: applicator identity snapshot.
    v_applicator_name, v_applicator_license
  )
  RETURNING id INTO v_record_id;

  FOR v_jf IN
    SELECT jf.field_id,
           -- KI-185: the validated acres sprayed for this job field, else the ORIGINAL chain (planned acres).
           COALESCE((v_given->>jf.field_id::text)::numeric, jf.acres_to_treat, f.total_acres, 0) AS acres,
           COALESCE(jf.acres_to_treat, f.total_acres, 0) AS planned,  -- the plan the record falls back to
           COALESCE(jf.sort_order, 0)                    AS sort_order
      FROM job_fields jf
      JOIN fields f ON f.id = jf.field_id
     WHERE jf.job_id = p_job_id
     ORDER BY jf.sort_order, jf.id
  LOOP
    INSERT INTO application_record_fields (application_record_id, field_id, acres, sort_order)
    VALUES (v_record_id, v_jf.field_id, v_jf.acres, v_jf.sort_order);
    v_field_count := v_field_count + 1;
    v_acres_sum   := v_acres_sum + COALESCE(v_jf.acres, 0);
    v_planned     := v_planned + v_jf.planned;
  END LOOP;
  -- KI-185: the acres as stored (the column's own rounding), so stock and billing start from one figure.
  SELECT COALESCE(sum(arf.acres), 0) INTO v_acres_sum FROM application_record_fields arf WHERE arf.application_record_id = v_record_id;

  -- KI-185 (Mason, 2026-11-22, answer 4): a job with 0 acres sprayed on every field is not completed; the office cancels it.
  IF v_field_count > 0 AND v_acres_sum = 0 THEN
    RAISE EXCEPTION 'NOTHING_SPRAYED: every field on this job has 0 acres sprayed. Nothing was completed; cancel the job instead.' USING ERRCODE = 'P0001';
  END IF;

  -- KI-185: the record keeps what was sprayed. Each product line carries its sprayed quantity (quantity) beside the
  -- planned one; the header carries the planned and sprayed totals; billing reads these, never the plan. A job with no
  -- fields is left as before (nothing to scale; billed as before).
  UPDATE application_records ar
     SET sprayed_revision = 1,
         planned_acres    = v_planned,
         product_data     = COALESCE((
           SELECT jsonb_agg(e || jsonb_build_object(
                    'planned_quantity', e->'quantity',
                    'quantity', public._job_sprayed_qty_20270418((e->>'quantity')::numeric, v_planned, v_acres_sum))
                  ORDER BY ord)
             FROM jsonb_array_elements(ar.product_data) WITH ORDINALITY x(e, ord)), '[]'::jsonb)
   WHERE ar.id = v_record_id AND v_field_count > 0;

  -- KI-185 (Mason, 2026-12-06: "Fix it in this PR"): a booking-backed job draws only what was sprayed; the unused
  -- booked quantity stays on the customer's booking. The status trigger above drew the plan; rebuild this job's draw now
  -- that the record holds the sprayed quantities (the trigger's own completing mark, cleared the same way).
  IF v_job.quote_id IS NOT NULL AND v_field_count > 0 AND v_acres_sum IS DISTINCT FROM v_planned THEN
    PERFORM set_config('crx.job_completing', p_job_id::text, true);
    PERFORM public._sync_quote_job_reservations(v_job.quote_id, auth.uid());
    PERFORM set_config('crx.job_completing', '', true);
  END IF;

  -- U12 (Codex R2 P2): when the caller sent per-field applied-acres overrides,
  -- the record HEADER must reflect what was actually recorded, not the planned
  -- job total — reports read application_records.total_acres. Only corrected
  -- when 'field_acres' was provided: callers that omit it keep today's header
  -- value byte-for-byte (v_job.total_acres), preserving backward compatibility.
  IF v_field_count > 0 THEN
    UPDATE application_records
       SET total_acres = v_acres_sum
     WHERE id = v_record_id;
  END IF;

  FOR v_chem IN
    SELECT jc.id AS jc_id, jc.product_id, jc.unit, p.inventory_unit AS inv_unit, p.product_form AS prod_form,
           jc.quantity AS planned_quantity,
           public._job_sprayed_qty_20270418(jc.quantity, v_planned, v_acres_sum) AS quantity  -- KI-185: what was sprayed
      FROM job_chemicals jc
      JOIN products p ON p.id = jc.product_id
     -- U4<<< skip customer-supplied lines: they came from the grower, not our
     -- shed — no stock to deduct, no 'job_applied' inventory transaction. (#53/#54)
     WHERE jc.job_id = p_job_id AND jc.quantity > 0 AND jc.customer_supplied = false
     -- >>>U4
     ORDER BY jc.sort_order, jc.id  -- count once: credit goes to lines in a fixed order
  LOOP
    -- U11<<< convert the rate-unit job-chem quantity to the product's inventory unit
    -- before deducting stock (a 16-pt line on a gallons-stocked product must remove 2
    -- gal, not 16). On an unconvertible / blank / unknown unit, DO NOT block the field
    -- job (a stuck applicator can't ship the day's work): fall back to the RAW quantity
    -- and flag the row for office review. This mirrors the hold engine EXACTLY —
    -- _sync_job_holds reserved COALESCE(field_app_priced_quantity(...), jc.quantity)
    -- inventory-units for this same line, so deducting the same fallback keeps the
    -- "reserved X → removed X" invariant intact (was: A6 hard RAISE JOB_INV_UNIT_UNCONVERTIBLE,
    -- which blocked completion of ANY job carrying an unconvertible unit).
    -- Codex P1: normalize FIRST — legacy rows may carry per-acre-suffixed units
    -- ('pt/ac'); the raw string NULLs out of the converter and would raw-deduct
    -- 16 "pt/ac" as 16 gal. normalize_rate_unit('pt/ac')='pt' → converts to 2 gal.
    -- (The hold engines share this normalization gap — queued as a follow-up;
    -- correcting the PHYSICAL deduction takes precedence over symmetry.)
    v_deduct_qty  := field_app_priced_quantity(v_chem.quantity, normalize_rate_unit(v_chem.unit), v_chem.inv_unit, v_chem.prod_form);
    v_unconverted := (v_deduct_qty IS NULL);
    IF v_unconverted THEN
      v_deduct_qty   := v_chem.quantity;      -- raw fallback, equals the reserved hold
      v_unconv_count := v_unconv_count + 1;
    END IF;
    -- >>>U11

    -- Count once: v_deduct_qty is this line's claim. Take only what the job's claims and its linked tickets'
    -- claims, whichever is larger, still need beyond what this job and its tickets already took. Earlier
    -- lines of this completion are already in the ledger and counted.
    v_claim := v_deduct_qty;
    SELECT g.job_claim, g.ticket_claim, g.taken INTO v_cj, v_ct, v_taken
      FROM public._job_stock_group_20270310(p_job_id, v_chem.product_id) g;
    -- Never more than this line claims: a ticket reversed before this rule could otherwise leave extra.
    v_deduct_qty := LEAST(v_claim, GREATEST(0, GREATEST(v_cj + v_claim, v_ct) - v_taken));
    v_counted := v_claim - v_deduct_qty;
    -- KI-185: keep each line's stock claim and what this completion actually took (inventory unit) on the record.
    v_claims := v_claims || jsonb_build_object(v_chem.jc_id::text, jsonb_build_object(
      'stock_claim', v_claim, 'stock_deducted', v_deduct_qty,
      'stock_unit', CASE WHEN v_unconverted THEN v_chem.unit ELSE v_chem.inv_unit END));
    IF v_counted > 0 THEN
      v_counted_count := v_counted_count + 1;
    END IF;

    SELECT * INTO v_inv
      FROM inventory
     WHERE product_id = v_chem.product_id AND location = 'Main Warehouse'
     FOR UPDATE;
    v_inv_found := FOUND;

    v_new_avail  := COALESCE(v_inv.quantity_available, 0) - v_deduct_qty;
    v_short_flag := v_deduct_qty > 0 AND v_new_avail < 0;  -- a line that moves nothing is not short
    IF v_short_flag THEN
      v_short_count := v_short_count + 1;
    END IF;

    -- LAYER2<<< §3.5 fix: deduct physical stock ONLY. The parent quote's holds
    -- and prebooked are owned by A4's jobs lifecycle trigger (which already fired
    -- on the status='completed' update above). The removed "Phase 7" drain
    -- (v_hold_qty / v_decrement_pb / prebooked decrement / crop_program FIFO
    -- drain) double-reduced free stock for order-drawn planned quotes.
    IF NOT v_inv_found THEN
      INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES (v_chem.product_id, 'Main Warehouse', -v_deduct_qty, 0, 0);
    ELSE
      UPDATE inventory SET
        quantity_available = quantity_available - v_deduct_qty,
        updated_at         = now()
      WHERE product_id = v_chem.product_id AND location = 'Main Warehouse';
    END IF;
    -- >>>LAYER2

    INSERT INTO inventory_transactions (
      product_id, transaction_type, quantity, from_location,
      performed_by, notes, job_id, requires_review, application_record_id, already_counted
    ) VALUES (
      v_chem.product_id, 'job_applied', v_deduct_qty, 'Main Warehouse',
      p_performed_by,
      -- U11<<< recorded qty ALWAYS = what stock moved (converted, or raw fallback). Name
      -- the original line qty/unit when a conversion (or a raw fallback) happened, so the
      -- audit row is self-explaining and reconcilable (mirrors A5's link/audit-row lesson).
      'Job ' || v_job.job_number || ' completed — ' || v_deduct_qty || ' units applied' ||
        CASE
          WHEN v_unconverted
            THEN ' [UNIT NOT CONVERTIBLE — line ' || v_chem.quantity || ' ' || COALESCE(NULLIF(v_chem.unit, ''), '?')
                 || ' recorded raw vs inventory unit ' || COALESCE(NULLIF(v_chem.inv_unit, ''), '?') || '; review required]'
          WHEN lower(btrim(COALESCE(v_chem.unit, ''))) IS DISTINCT FROM lower(btrim(COALESCE(v_chem.inv_unit, '')))
            THEN ' (converted from ' || v_chem.quantity || ' ' || COALESCE(NULLIF(v_chem.unit, ''), '?') || ')'
          ELSE ''
        END ||
        CASE WHEN v_short_flag THEN ' [SHORT STOCK — review required]' ELSE '' END ||
        CASE WHEN v_counted > 0 THEN ' [' || v_counted || ' already counted by blend ticket(s) for this job — review]' ELSE '' END ||
        CASE WHEN v_acres_sum IS DISTINCT FROM v_planned
             THEN ' [sprayed ' || v_acres_sum || ' of ' || v_planned || ' planned acres; planned ' || v_chem.planned_quantity || ']'
             ELSE '' END,
      p_job_id,
      (v_short_flag OR v_unconverted OR v_counted > 0),
      v_record_id, NULLIF(v_counted, 0)
      -- >>>U11
    );
  END LOOP;

  -- KI-185: each company line's stock claim (inventory unit) on its product line of the record.
  UPDATE application_records ar
     SET product_data = (SELECT jsonb_agg(x.e || COALESCE(v_claims->(x.e->>'job_chemical_id'), '{}'::jsonb) ORDER BY x.ord)
                           FROM jsonb_array_elements(ar.product_data) WITH ORDINALITY x(e, ord))
   WHERE ar.id = v_record_id AND v_claims <> '{}'::jsonb;

  INSERT INTO activity_feed (
    event_type, description, performed_by,
    related_entity_type, related_entity_id, customer_id
  ) VALUES (
    'job_completed',
    'Job ' || v_job.job_number || ' completed across ' || v_field_count || ' field(s). Application record: ' || v_record_number ||
      CASE WHEN v_short_count > 0
           THEN ' (⚠ ' || v_short_count || ' short-stock chemical(s) — review required)'
           ELSE '' END ||
      -- U11<<< surface raw-fallback lines to the office the same way short-stock is surfaced
      CASE WHEN v_unconv_count > 0
           THEN ' (⚠ ' || v_unconv_count || ' chemical(s) with non-convertible units — recorded raw, review required)'
           ELSE '' END ||
      CASE WHEN v_counted_count > 0
           THEN ' (' || v_counted_count || ' chemical line(s) already counted by blend tickets — review)'
           ELSE '' END,
      -- >>>U11
    p_performed_by, 'job', p_job_id, v_job.customer_id
  );

  v_result := jsonb_build_object(
    'success',                true,
    'job_id',                 p_job_id,
    'application_record_id',  v_record_id,
    'record_number',          v_record_number,
    'field_count',            v_field_count,
    'short_stock_count',      v_short_count
  );

  BEGIN
    SELECT (setting_value = 'true')
      INTO v_auto_draft_on
      FROM app_settings
     WHERE setting_key = 'auto_draft_invoice_on_job_completion';
    v_auto_draft_on := COALESCE(v_auto_draft_on, false);

    -- #117<<< make every skip visible. Previously: the flag-ON + non-office case
    -- (the #107 applicator gap) and the already-invoiced case both did NOTHING —
    -- silence indistinguishable from success. Now each writes an
    -- 'auto_draft_skipped' activity row. The POLICY (should applicator
    -- completions auto-draft?) is unchanged and stays an owner decision (#107).
    IF v_auto_draft_on THEN
      IF (is_admin() OR is_sales_rep()) THEN
        SELECT i.id INTO v_existing_invoice
          FROM invoices i
         WHERE i.job_id = p_job_id
           AND i.deleted_at IS NULL
           AND i.status NOT IN ('voided', 'cancelled')
         LIMIT 1;

        IF v_existing_invoice IS NULL THEN
          v_auto_draft_key := 'auto_draft_job:' || p_job_id::text;
          PERFORM transfer_job_to_invoice(p_job_id, p_performed_by, v_auto_draft_key);
        ELSE
          INSERT INTO activity_feed (
            event_type, description, performed_by,
            related_entity_type, related_entity_id, customer_id
          ) VALUES (
            'auto_draft_skipped',
            'Job ' || v_job.job_number || ' completed — automatic draft invoice skipped: '
              || 'an active invoice already exists for this job.',
            p_performed_by, 'job', p_job_id, v_job.customer_id
          );
        END IF;
      ELSE
        INSERT INTO activity_feed (
          event_type, description, performed_by,
          related_entity_type, related_entity_id, customer_id
        ) VALUES (
          'auto_draft_skipped',
          'Job ' || v_job.job_number || ' completed by an applicator — automatic draft '
            || 'invoice skipped (auto-draft only runs for office completions). '
            || 'Bill this job manually.',
          p_performed_by, 'job', p_job_id, v_job.customer_id
        );
      END IF;
    END IF;
    -- >>>#117
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      INSERT INTO activity_feed (
        event_type, description, performed_by,
        related_entity_type, related_entity_id, customer_id
      ) VALUES (
        'auto_draft_failed',
        'Job ' || v_job.job_number || ' completed, but the automatic draft invoice could '
          || 'not be created (needs attention — bill it manually). Reason: '
          -- every active profile reads activity_feed; a below-cost detail can carry the admin's cost
          || CASE WHEN SQLERRM LIKE 'BELOW\_COST\_%' THEN split_part(SQLERRM, ':', 1) ELSE SQLERRM END,
        p_performed_by, 'job', p_job_id, v_job.customer_id
      );
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END;

  IF p_idempotency_key IS NOT NULL THEN
    INSERT INTO idempotency_keys (idempotency_key, operation, result)
    VALUES (p_idempotency_key, 'complete_job', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public._transfer_job_to_invoice_intent_impl_20260908(p_job_id uuid, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_unsplit_fields text;
  v_payer_id uuid;
  v_job RECORD;
  v_invoice_id uuid;
  v_invoice_number text;
  v_chem RECORD;
  v_item_order integer := 0;
  v_field_names text[];
  v_crop_types text[];
  v_crop_type text;
  v_total_acres numeric := 0;
  v_applicator_name text;
  v_vehicle_name text;
  v_field RECORD;
  v_billing RECORD;
  v_total_cost_cents bigint := 0;
  v_conversion RECORD;
  v_total_applied numeric;
  v_line RECORD;
  v_qtys numeric[];
  v_line_cents bigint;
  v_owner_cents bigint[];
  v_take integer;
  v_give integer;
  v_line_sum bigint := 0;
  v_owner_ext bigint;
  v_owners_ext bigint;
  v_owners_cost bigint;
  v_share RECORD;
  v_share_total bigint := 0;
  v_share_cum_pct numeric := 0;
  v_share_cum_cents bigint := 0;
  v_existing jsonb;
  v_result jsonb;
  -- DELTA-8 (G1 per-acre fee) locals
  v_fee jsonb;
  v_fee_total bigint := 0;
  v_fee_cost bigint := 0;
  v_fee_c bigint;
  v_cost_c bigint;
  v_fee_acres numeric := 0;
  -- U8 (#99 commissions on the application channel) locals
  v_commission_split jsonb;
  v_chem_profit_cents bigint := 0;
  -- U7 (#42/#100/#50 multi-owner group) locals
  v_n_owners integer := 0;
  v_group_id uuid;
  v_owner_ids uuid[];
  v_owner_names text[];
  v_owner_acres numeric[];
  v_owner_primary boolean[];
  v_total_billable_acres numeric := 0;
  v_acre_pcts numeric[];
  v_oidx integer;
  v_member_id uuid;
  v_member_ids uuid[] := '{}';
  v_anchor_id uuid;
  v_member_acres numeric;
  v_member_total bigint;
  v_member_cost bigint;
  v_member_profit_cents bigint := 0;
  v_member_field_names text[];
BEGIN
  PERFORM set_config('crx.chicago_date_cutover', '20260905200400', true);
  IF NOT EXISTS (
    SELECT 1 FROM profiles WHERE id = auth.uid() AND is_active = true AND role IN ('admin','sales_rep')
  ) THEN
    RAISE EXCEPTION 'Not authorized: requires admin,sales_rep role';
  END IF;

  -- BEGIN DELTA-7 (G3 strict-actor): the role gate above is on auth.uid(), but
  -- p_performed_by was written verbatim to created_by / the activity log, so the
  -- recorded performer was forgeable. Bind the authenticated user and reject a
  -- mismatch (matches complete_job / start_job / save_field_app_invoice).
  IF p_performed_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH: p_performed_by must match the authenticated user';
  END IF;
  -- END DELTA-7

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'transfer_job_to_invoice');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT j.* INTO v_job FROM jobs j WHERE j.id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Job not found: %', p_job_id; END IF;
  -- 20270207125000 (Sol round 1 MED): a deleted job is never invoiced, even from a screen opened before it was deleted.
  IF v_job.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'JOB_DELETED: this job was deleted, so it can''t be invoiced. Nothing was invoiced.' USING ERRCODE = 'P0001';
  END IF;
  IF v_job.status = 'invoiced' THEN RAISE EXCEPTION 'Job already invoiced'; END IF;
  IF v_job.status != 'completed' THEN RAISE EXCEPTION 'Job must be completed to invoice (status: %)', v_job.status; END IF;

  -- U6 #91b: refuse to invoice the job if a blend ticket for the SAME job has already
  -- been billed (payment_status='billed' = a live, non-voided invoice exists for it).
  -- The blend-ticket invoice and this job invoice bill the same application, so
  -- allowing both double-bills the customer. Block, do not warn. (The
  -- trg_sync_blend_ticket_payment trigger resets billed->unbilled when that invoice
  -- is voided, so a genuine re-bill after a void is unaffected.)
  -- Codex R3 P2: test for a LIVE blend-ticket invoice directly (mirror of the
  -- opposite guard's invoices.job_id test) — payment_status can be written
  -- manually via update_blend_ticket_billing_status and drift out of sync.
  IF EXISTS (
    SELECT 1 FROM blend_tickets bt
    JOIN invoices i ON i.blend_ticket_id = bt.id
    WHERE bt.job_id = p_job_id
      -- 20270207125000 (Sol round 1): a soft-deleted ticket blocks too while its invoice is live; voiding that invoice
      -- unblocks it (the Codex R2 P2 "block forever" case is the voided one).
      AND i.status NOT IN ('voided', 'cancelled')
      AND i.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'BLEND_TICKET_ALREADY_BILLED: a blend ticket for this job has already been billed; invoicing the job too would double-bill the customer. Void that blend-ticket invoice first if you meant to re-bill here.';
  END IF;

  -- KI-185 (decision 33): a job whose completion recorded what was sprayed bills that, and refuses if nothing was sprayed
  -- or its chemicals or sprayed fields no longer match its spray record. A job completed before then bills as before.
  PERFORM public._job_sprayed_check_20270418(p_job_id);

  FOR v_field IN
    SELECT jf.field_id, jf.acres_to_treat, f.field_name, f.crop_type AS f_crop_type
    FROM job_fields jf JOIN fields f ON f.id = jf.field_id
    WHERE jf.job_id = p_job_id
      AND COALESCE(public._job_field_sprayed_20270418(p_job_id, jf.field_id), 1) > 0  -- KI-185: sprayed fields only
    ORDER BY f.field_name
  LOOP
    v_field_names := array_append(v_field_names, v_field.field_name);
    v_total_acres := v_total_acres + COALESCE(v_field.acres_to_treat, 0);
    IF v_field.f_crop_type IS NOT NULL THEN v_crop_types := array_append(v_crop_types, v_field.f_crop_type); END IF;
  END LOOP;

  -- KI-185: the job's acres are the acres sprayed (the plan when completed before sprayed acres were kept).
  v_total_acres := COALESCE(public._job_sprayed_total_20270418(p_job_id), v_total_acres);

  IF v_crop_types IS NOT NULL AND array_length(v_crop_types, 1) > 0 THEN
    SELECT mode() WITHIN GROUP (ORDER BY unnest) INTO v_crop_type FROM unnest(v_crop_types);
  END IF;

  IF v_job.applicator_id IS NOT NULL THEN
    SELECT p.full_name INTO v_applicator_name FROM profiles p WHERE p.id = v_job.applicator_id;
  END IF;

  IF v_job.vehicle_id IS NOT NULL THEN
    SELECT v.vehicle_name INTO v_vehicle_name FROM vehicles v WHERE v.id = v_job.vehicle_id;
  END IF;

  -- ==========================================================================
  -- U7 (#42 / #100 / #50): MULTI-OWNER per-owner invoice GROUP.
  -- Trigger ONLY on EXPLICIT multi-owner billing: >1 distinct field_billing_defaults
  -- customer across the job's fields (the landlord/tenant setup the finding is about).
  -- ==========================================================================
  -- 20270226150000 (Mason, 2026-11-22: every field has a billing split, 100% or shared; each owner is billed the
  -- acres of their own fields; invoices bill the payer saved on the job): each field's payers are the split saved on
  -- the job, else its Field Setup split (_job_transfer_shares_20270207); a field with neither stops Create Invoice by
  -- name, never falling back to a payer (Sol round 5).
  -- Sol round 6: the fields and their Field Setup splits are locked first (FOR SHARE; Field Setup's save_field updates
  -- the field row before replacing its splits). Sol round 8: the job's own fields, chemicals and saved split can't
  -- change meanwhile: their lock trigger waits for this job row (held FOR UPDATE above) and then refuses an invoiced job.
  PERFORM 1 FROM job_fields jf JOIN fields f ON f.id = jf.field_id
    WHERE jf.job_id = p_job_id ORDER BY f.id FOR SHARE OF f;
  PERFORM 1 FROM job_fields jf JOIN field_billing_defaults fbd ON fbd.field_id = jf.field_id
    WHERE jf.job_id = p_job_id ORDER BY fbd.id FOR SHARE OF fbd;
  SELECT string_agg(f.field_name, ', ' ORDER BY f.field_name) INTO v_unsplit_fields
    FROM job_fields jf JOIN fields f ON f.id = jf.field_id
    WHERE jf.job_id = p_job_id
      AND NOT EXISTS (SELECT 1 FROM public._job_transfer_shares_20270207(p_job_id) s WHERE s.field_id = jf.field_id)
      -- KI-185: a field with 0 acres sprayed is not billed, so it needs no payer.
      AND COALESCE(public._job_field_sprayed_20270418(p_job_id, jf.field_id), 1) > 0;
  IF v_unsplit_fields IS NOT NULL THEN
    RAISE EXCEPTION 'JOB_FIELD_NO_BILLING_SPLIT: % has no billing split. Nothing was invoiced; set who pays for it (100%% or a shared split) in Field Setup first.', v_unsplit_fields USING ERRCODE = 'P0001';
  END IF;

  SELECT count(DISTINCT s.customer_id) INTO v_n_owners FROM public._job_sprayed_shares_20270418(p_job_id) s;

  IF COALESCE(v_n_owners, 0) > 1 THEN
    -- 20270207125000 (Mason, 2026-11-22: "we never bill flat per acre it is always summary of chemical and sales
    -- lines"): a field's per-acre price is not used by Create Invoice, so it no longer refuses a multi-owner job.

    -- Validate every billed field's splits total 100 (mirror FIELD_SPLIT_NOT_100), so the
    -- owner acre shares sum to the job acres and calculate_billing_splits stays penny-exact.
    IF EXISTS (
      SELECT 1 FROM public._job_sprayed_shares_20270418(p_job_id) s
      GROUP BY s.field_id HAVING sum(s.split_pct) < 99.99 OR sum(s.split_pct) > 100.01
    ) THEN
      RAISE EXCEPTION 'FIELD_SPLIT_NOT_100: one or more of this job''s fields has billing splits that do not total 100%%. Fix the field billing defaults before invoicing.';
    END IF;

    -- Ordered owner arrays (stable ORDER BY owner_id) with each owner's BILLABLE ACRES:
    -- each field contributes acres_to_treat * split_pct/100 (every field has a split: checked and locked above).
    SELECT array_agg(owner_id ORDER BY owner_id),
           array_agg(farm_name ORDER BY owner_id),
           array_agg(billable_acres ORDER BY owner_id),
           array_agg(is_primary ORDER BY owner_id)
      INTO v_owner_ids, v_owner_names, v_owner_acres, v_owner_primary
    FROM (
      SELECT owner_id,
             sum(billable_acres) AS billable_acres,
             bool_or(is_primary) AS is_primary,
             max(farm_name) AS farm_name
      FROM (
        SELECT s.customer_id AS owner_id,
               COALESCE(s.acres_to_treat, 0) * s.split_pct / 100.0 AS billable_acres,
               s.is_primary, c.farm_name
          FROM public._job_sprayed_shares_20270418(p_job_id) s
          JOIN customers c ON c.id = s.customer_id
      ) parts
      GROUP BY owner_id
    ) oa;

    v_total_billable_acres := COALESCE((SELECT sum(a) FROM unnest(v_owner_acres) a), 0);
    IF v_total_billable_acres <= 0 THEN
      RAISE EXCEPTION 'SPLIT_NO_ACRES: cannot split a multi-owner job with zero billable acres (job %)', v_job.job_number;
    END IF;

    -- Acre-share percentages across owners (sum to exactly 100 -> penny-exact splits).
    SELECT array_agg(a / v_total_billable_acres * 100 ORDER BY ord)
      INTO v_acre_pcts FROM unnest(v_owner_acres) WITH ORDINALITY AS u(a, ord);

    v_group_id := gen_random_uuid();

    -- Create one draft invoice per owner (empty; filled in the chemical/fee loops below).
    FOR v_oidx IN 1 .. array_length(v_owner_ids, 1) LOOP
      v_member_acres := v_owner_acres[v_oidx];

      -- Fields this owner is billed for (informational header list).
      SELECT array_agg(DISTINCT fname ORDER BY fname) INTO v_member_field_names FROM (
        SELECT f.field_name AS fname
          FROM public._job_sprayed_shares_20270418(p_job_id) s
          JOIN fields f ON f.id = s.field_id
          WHERE s.customer_id = v_owner_ids[v_oidx]
      ) mf;

      v_invoice_number := next_invoice_number('field_application');
      INSERT INTO invoices (
        invoice_number, customer_id, invoice_type, status, invoice_date, due_date,
        total_amount_cents, total_cost_cents, paid_amount_cents, prepay_applied_cents,
        field_names, crop_type, total_acres, applicator_name, vehicle_name,
        application_date, header_notes, season, created_by, job_id,
        application_service_id, invoice_group_id
      ) VALUES (
        v_invoice_number, v_owner_ids[v_oidx], 'field_application', 'draft',
        (now() AT TIME ZONE 'America/Chicago')::date, NULL::date,  -- KI-14: the due-date trigger derives it from this owner's terms
        0, 0, 0, 0,
        COALESCE(v_member_field_names, v_field_names), v_crop_type, v_member_acres, v_applicator_name, v_vehicle_name,
        -- Sol r9 (Mason, 2026-11-22): job notes print only on the job customer's own invoice.
        v_job.job_date, CASE WHEN v_owner_ids[v_oidx] = v_job.customer_id THEN v_job.notes END,
        COALESCE(
          v_job.season,
          CASE WHEN extract(month FROM (now() AT TIME ZONE 'America/Chicago')::date) >= 10
               THEN extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::integer + 1
               ELSE extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::integer END
        ),
        p_performed_by, p_job_id, v_job.application_service_id, v_group_id
      ) RETURNING id INTO v_member_id;
      v_member_ids := array_append(v_member_ids, v_member_id);
    END LOOP;

    -- Chemical lines: split each chemical's agreed price/cost across owners BY acre share
    -- (penny-exact). qty / applied-acres are prorated by the same share.
    v_item_order := 0;
    FOR v_chem IN
      SELECT jc.product_id, jc.rate_per_acre,
             safe_cents_qty(jc.cost_per_unit_cents, jc.sprayed_quantity) AS chem_cost,
             safe_cents_qty(jc.price_per_unit_cents, jc.sprayed_quantity) AS chem_price,
           jc.price_per_unit_cents AS job_price,
             jc.sprayed_quantity AS quantity,
             jc.customer_supplied, jc.unit AS job_unit,
             p.product_name, COALESCE(NULLIF(btrim(jc.unit), ''), p.unit_size) AS unit_size,
             -- #2341: the EPA number the job kept for this product, else the catalog's. #2457 (Mason 2026-12-01): a product the job
             -- kept with no number gets a dash, however the catalog changed since. "Not recorded" and no kept row: the catalog's.
             CASE WHEN public._job_kept_no_epa(p_job_id, jc.product_id) THEN '—'
                  ELSE COALESCE(public._job_kept_epa(p_job_id, jc.product_id), p.epa_registration) END AS epa_registration, p.product_form,
             COALESCE(NULLIF(btrim(jc.rate_unit), ''), NULLIF(btrim(jc.unit), ''), p.unit_size) AS rate_unit
      FROM (SELECT jc0.*, public._job_line_sprayed_qty_20270418(p_job_id, jc0.quantity) AS sprayed_quantity
              FROM job_chemicals jc0) jc JOIN products p ON p.id = jc.product_id
      WHERE jc.job_id = p_job_id ORDER BY p.product_name
      -- 20270207125000 (Luna): each product row stays as read (form, name, EPA number) until its line is written.
      FOR SHARE OF p
    LOOP
      v_item_order := v_item_order + 1;
      -- 20270207125000 (Mason, 2026-11-22, "Redesign"): the line carries its real quantity in the product's sold unit,
      -- priced and checked once for the whole job line, then the quantity is allocated to the owners by acre share
      -- (largest remainder, so the owners' quantities add up to the line's).
      IF v_chem.customer_supplied THEN
        IF ROUND(COALESCE(v_chem.quantity, 0), 4) <= 0 THEN
          RAISE EXCEPTION 'JOB_LINE_QUANTITY_INVALID: % has no quantity on this job that can be recorded. Nothing was invoiced; correct the job''s quantity first.', v_chem.product_name USING ERRCODE = 'P0001';
        END IF;
        v_qtys := public._job_transfer_split_qty_20270207(ROUND(v_chem.quantity, 4), v_acre_pcts);
      ELSE
        SELECT * INTO v_line FROM public._job_transfer_line_price_20270207(
          v_chem.product_id, v_chem.product_name, v_chem.quantity, v_chem.job_unit, v_chem.job_price);
        v_qtys := public._job_transfer_split_qty_20270207(v_line.o_quantity, v_acre_pcts);
        -- Mason, 2026-11-26 ("Job-invoice cents: yes please, fix it before Dec 15"; Taha, 2026-11-27: split by acres):
        -- the line's amount is rounded once, as a single invoice bills it, and those cents are allocated to the owners
        -- by their billable acres (largest remainder, ties to the earlier owner; the helper's 0.0001 steps are whole
        -- cents here), so the owners' lines add up to the line exactly. An owner with a quantity but no cent then takes
        -- one from the owner furthest above its exact share that has two or more; with fewer cents than such owners,
        -- one stays at $0 and the check below refuses the line. A line's booked cost stays its cost x quantity, so on a
        -- line priced at cost an owner can bill a cent or so under its own booked cost (Taha, 2026-11-27: known limit).
        v_line_cents := safe_cents_qty(v_line.o_unit_price_cents, v_line.o_quantity);
        v_owner_cents := ARRAY(SELECT round(u.c * 10000)::bigint
          FROM unnest(public._job_transfer_split_qty_20270207(v_line_cents / 10000.0, v_owner_acres)) WITH ORDINALITY AS u(c, ord)
          ORDER BY u.ord);
        LOOP
          v_take := NULL;
          v_give := NULL;
          SELECT u.ord INTO v_take FROM unnest(v_owner_cents) WITH ORDINALITY AS u(c, ord)
           WHERE u.c = 0 AND v_qtys[u.ord] > 0 ORDER BY u.ord LIMIT 1;
          EXIT WHEN v_take IS NULL;
          SELECT u.ord INTO v_give FROM unnest(v_owner_cents) WITH ORDINALITY AS u(c, ord)
           WHERE u.c >= 2 ORDER BY u.c - v_line_cents * v_owner_acres[u.ord] / v_total_billable_acres DESC, u.ord LIMIT 1;
          EXIT WHEN v_give IS NULL;
          v_owner_cents[v_give] := v_owner_cents[v_give] - 1;
          v_owner_cents[v_take] := v_owner_cents[v_take] + 1;
        END LOOP;
      END IF;
      v_owners_ext := 0;
      v_owners_cost := 0;

      FOR v_oidx IN 1 .. array_length(v_owner_ids, 1) LOOP
        v_member_acres := v_owner_acres[v_oidx];
        -- Owner's applied amount = rate x their acres (their slice of the uniform-rate application).
        v_total_applied := CASE WHEN v_chem.rate_per_acre IS NOT NULL AND v_member_acres > 0
          THEN v_chem.rate_per_acre * v_member_acres ELSE NULL END;
        SELECT * INTO v_conversion
          FROM convert_to_gl_lb(v_total_applied, v_chem.rate_unit, v_chem.product_form);

        IF v_chem.customer_supplied THEN
          CONTINUE WHEN v_qtys[v_oidx] <= 0;
          -- The grower's own product: a $0 information line with no catalog link (Mason, 2026-11-22, "$0 info line"):
          -- never a sale of ours, so no below-cost check, restricted-use sales record or sales report counts it.
          INSERT INTO invoice_items (
            invoice_id, product_id, description, quantity, unit_size, unit_price_cents, extended_cents,
            cost_cents, sort_order, acres, rate_per_acre, rate_unit,
            total_applied, total_applied_unit, total_applied_gl_lb, gl_lb_unit,
            epa_registration, product_form, is_application_fee, price_source
          ) VALUES (
            v_member_ids[v_oidx], NULL, v_chem.product_name || ' (customer supplied)',
            v_qtys[v_oidx], v_chem.unit_size, 0, 0, 0,
            v_item_order, v_member_acres,
            v_chem.rate_per_acre, v_chem.rate_unit, v_total_applied,
            COALESCE(v_chem.rate_unit, v_chem.unit_size),
            v_conversion.converted_value, v_conversion.converted_unit,
            v_chem.epa_registration, v_chem.product_form, false, 'manual'
          );
        ELSE
          v_owner_ext := v_owner_cents[v_oidx];
          -- Mason, 2026-11-22 ("Allow up to 50c"): each owner's line within 50 cents of its exact share, never $0.
          IF v_acre_pcts[v_oidx] > 0 AND (
               v_qtys[v_oidx] <= 0
               OR (v_owner_ext = 0 AND v_line.o_exact_cents > 0)
               OR abs(v_owner_ext - v_line.o_exact_cents * v_acre_pcts[v_oidx] / 100) > 50
               OR abs(safe_cents_qty(v_line.o_cost_cents, v_qtys[v_oidx])
                      - v_line.o_exact_cost_cents * v_acre_pcts[v_oidx] / 100) > 50) THEN
            RAISE EXCEPTION 'JOB_LINE_ROUNDING: % can''t be split between this job''s owners to 4 decimals in % without an owner''s amount changing by more than $0.50. Nothing was invoiced; record this product in a smaller sold unit, or invoice the owners from the field-application editor.', v_chem.product_name, v_line.o_unit USING ERRCODE = 'P0001';
          END IF;
          v_owners_ext := v_owners_ext + v_owner_ext;
          v_owners_cost := v_owners_cost + safe_cents_qty(v_line.o_cost_cents, v_qtys[v_oidx]);
          CONTINUE WHEN v_qtys[v_oidx] <= 0;
          INSERT INTO invoice_items (
            invoice_id, product_id, description, quantity, unit_size, unit_price_cents, extended_cents,
            cost_cents, sort_order, acres, rate_per_acre, rate_unit,
            total_applied, total_applied_unit, total_applied_gl_lb, gl_lb_unit,
            epa_registration, product_form, is_application_fee, price_source
          ) VALUES (
            v_member_ids[v_oidx], v_chem.product_id, v_chem.product_name,
            v_qtys[v_oidx], v_line.o_unit, v_line.o_unit_price_cents, v_owner_ext, v_line.o_cost_cents,
            v_item_order, v_member_acres,
            v_chem.rate_per_acre, v_chem.rate_unit, v_total_applied,
            COALESCE(v_chem.rate_unit, v_chem.unit_size),
            v_conversion.converted_value, v_conversion.converted_unit,
            v_chem.epa_registration, v_chem.product_form, false, 'manual'
          );
        END IF;
      END LOOP;
      -- Luna round 3: the owners' lines together also stay within 50 cents of the whole line (Mason, "Allow up to 50c").
      -- Sol round 4: nested, so a customer-supplied line never reads v_line (unassigned when it is the job's first line).
      IF NOT v_chem.customer_supplied THEN
        IF abs(v_owners_ext - v_line.o_exact_cents) > 50 OR abs(v_owners_cost - v_line.o_exact_cost_cents) > 50 THEN
          RAISE EXCEPTION 'JOB_LINE_ROUNDING: % can''t be split between this job''s owners to 4 decimals in % without the line''s total or cost changing by more than $0.50. Nothing was invoiced; record this product in a smaller sold unit, or invoice the owners from the field-application editor.', v_chem.product_name, v_line.o_unit USING ERRCODE = 'P0001';
        END IF;
      END IF;
    END LOOP;

    -- Per-owner totals, per-acre application fee, header flip, and per-member commission.
    FOR v_oidx IN 1 .. array_length(v_owner_ids, 1) LOOP
      v_member_id := v_member_ids[v_oidx];
      v_member_acres := v_owner_acres[v_oidx];

      -- 20270207125000: a chemical line's cost is per sold unit; its booked cost is cost x quantity.
      SELECT COALESCE(SUM(extended_cents), 0), COALESCE(SUM(safe_cents_qty(COALESCE(cost_cents, 0), quantity)), 0)
        INTO v_member_total, v_member_cost
        FROM invoice_items WHERE invoice_id = v_member_id;

      -- DELTA-8 per-acre machine fee at this owner's own rate, on this owner's acres.
      IF v_job.application_service_id IS NOT NULL AND v_member_acres > 0 THEN
        v_fee := compute_application_service_fee(
                   v_job.application_service_id, v_owner_ids[v_oidx], v_member_acres, v_job.season);
        v_fee_c  := COALESCE((v_fee->>'total_fee_cents')::bigint, 0);
        v_cost_c := COALESCE((v_fee->>'total_cost_cents')::bigint, 0);
        IF v_fee_c > 0 THEN
          v_item_order := v_item_order + 1;
          INSERT INTO invoice_items (
            invoice_id, description, quantity, unit_size, unit_price_cents, extended_cents,
            cost_cents, sort_order, acres, rate_per_acre, rate_unit,
            is_application_fee, price_source
          ) VALUES (
            v_member_id, COALESCE(v_fee->>'service_name', 'Application'), v_member_acres, 'acre',
            ROUND(v_fee_c / v_member_acres)::bigint, v_fee_c,
            v_cost_c, v_item_order, v_member_acres,
            ROUND(v_fee_c / v_member_acres)::bigint, 'acre',
            true, 'tier'
          );
          v_member_total := v_member_total + v_fee_c;
          v_member_cost  := v_member_cost + v_cost_c;
        END IF;
      END IF;

      UPDATE invoices SET total_amount_cents = v_member_total, total_cost_cents = v_member_cost
        WHERE id = v_member_id;

      -- one invoice_shares row (100% of this member -> itself) so statements/year-end read it.
      INSERT INTO invoice_shares (invoice_id, customer_id, customer_name, split_percentage, acres, amount_cents, is_primary, sort_order)
      VALUES (v_member_id, v_owner_ids[v_oidx], v_owner_names[v_oidx], 100.0, v_member_acres, v_member_total,
              COALESCE(v_owner_primary[v_oidx], false), v_oidx);

      -- DELTA-4: draft -> unposted now that the member is fully built.
      UPDATE invoices SET status = 'unposted' WHERE id = v_member_id;
    END LOOP;

    -- Commission split resolution (mirror of the single-owner path: snapshot on the job,
    -- else the parent quote's split, else the customer default for pre-U8 jobs).
    v_commission_split := v_job.commission_split;
    IF v_commission_split IS NULL THEN
      IF v_job.quote_id IS NOT NULL THEN
        SELECT q.commission_split INTO v_commission_split FROM quotes q WHERE q.id = v_job.quote_id;
      ELSE
        SELECT c.default_commission_split INTO v_commission_split FROM customers c WHERE c.id = v_job.customer_id;
      END IF;
    END IF;

    -- Anchor = the primary owner's member (else the first). jobs.invoice_id is a scalar,
    -- so it points at the anchor; siblings are found via invoices.invoice_group_id / job_id.
    -- v_member_ids[i] corresponds to v_owner_ids[i] / v_owner_primary[i] (same build order).
    v_anchor_id := v_member_ids[1];
    FOR v_oidx IN 1 .. array_length(v_owner_ids, 1) LOOP
      IF COALESCE(v_owner_primary[v_oidx], false) THEN
        v_anchor_id := v_member_ids[v_oidx];
        EXIT;
      END IF;
    END LOOP;

    UPDATE jobs SET status = 'invoiced', invoice_id = v_anchor_id,
      commission_split = COALESCE(commission_split, v_commission_split, '{"splits":[]}'::jsonb)
    WHERE id = p_job_id;
    UPDATE application_records SET invoice_id = v_anchor_id WHERE source_type = 'job' AND source_id = p_job_id;

    -- Per-member commission: on THAT member's chemical-line profit (product lines only,
    -- excludes the per-acre fee). Each member's base is its amount less its own booked cost (cost x quantity), so the
    -- members' bases together can differ from the whole job's chemical profit by the owners' cost rounding.
    FOR v_oidx IN 1 .. array_length(v_member_ids, 1) LOOP
      v_member_id := v_member_ids[v_oidx];
      SELECT COALESCE(SUM(COALESCE(ii.extended_cents, 0) - safe_cents_qty(COALESCE(ii.cost_cents, 0), COALESCE(ii.quantity, 1))), 0)
        INTO v_member_profit_cents
      FROM invoice_items ii
      WHERE ii.invoice_id = v_member_id
        AND COALESCE(ii.is_application_fee, false) = false
        AND ii.product_id IS NOT NULL;

      PERFORM _insert_commissions_for_job(
        p_job_id, v_member_id, v_owner_ids[v_oidx],
        v_member_profit_cents::numeric / 100.0,
        v_commission_split,
        (now() AT TIME ZONE 'America/Chicago')::date
      );

      -- Per-member creation audit row (mirror of the single path's invoice_created row).
      INSERT INTO financial_audit_log (
        operation_type, entity_type, entity_id, actor_user_id, actor_role,
        new_values, total_impact_cents, description
      ) VALUES (
        'invoice_created', 'invoice', v_member_id, auth.uid(),
        (SELECT role FROM profiles WHERE id = auth.uid()),
        jsonb_build_object(
          'invoice_number', (SELECT invoice_number FROM invoices WHERE id = v_member_id),
          'job_id', p_job_id,
          'customer_id', v_owner_ids[v_oidx],
          'invoice_group_id', v_group_id,
          'total_cents', (SELECT total_amount_cents FROM invoices WHERE id = v_member_id)
        ),
        (SELECT total_amount_cents FROM invoices WHERE id = v_member_id),
        'Split invoice ' || (SELECT invoice_number FROM invoices WHERE id = v_member_id) ||
          ' created from job ' || v_job.job_number || ' (per-owner group)'
      );
    END LOOP;

    INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
    VALUES ('job_invoiced',
      'Job ' || v_job.job_number || ' transferred to a ' || array_length(v_member_ids, 1) ||
        '-owner split invoice group',
      COALESCE(p_performed_by, auth.uid()), 'job', p_job_id, v_job.customer_id);

    v_result := jsonb_build_object(
      'success', true, 'job_id', p_job_id,
      'invoice_id', v_anchor_id,
      'invoice_ids', to_jsonb(v_member_ids),
      'invoice_group_id', v_group_id,
      'invoice_count', array_length(v_member_ids, 1),
      'split', true
    );

    IF p_idempotency_key IS NOT NULL THEN
      PERFORM save_idempotency(p_idempotency_key, 'transfer_job_to_invoice', v_result);
    END IF;

    RETURN v_result;
  END IF;
  -- ================= end multi-owner group path =================

  -- Fail-safe for legacy single-owner defaults that predate the deferred table guard.
  -- Match the multi-owner FIELD_SPLIT_NOT_100 validation before creating any invoice rows.
  IF EXISTS (
    SELECT 1 FROM public._job_sprayed_shares_20270418(p_job_id) s
    GROUP BY s.field_id HAVING sum(s.split_pct) < 99.99 OR sum(s.split_pct) > 100.01
  ) THEN
    RAISE EXCEPTION 'FIELD_SPLIT_NOT_100: one or more of this job''s fields has billing splits that do not total 100%%. Fix the field billing defaults before invoicing.';
  END IF;

  -- Sol round 6 (Mason, 2026-11-22: each owner is billed for their own fields' acres): a job whose fields are all
  -- billed to one owner is invoiced to that owner (header, receivable, restricted-use buyer, commissions), even when
  -- the job's own customer is someone else; a job with no fields stays on the job's customer. Sol round 8: the payer
  -- saved on the job, the one its screen names.
  SELECT s.customer_id INTO v_payer_id FROM public._job_sprayed_shares_20270418(p_job_id) s LIMIT 1;
  v_payer_id := COALESCE(v_payer_id, v_job.customer_id);

  -- OVERNIGHT FIX (Run 2 cycle 6 — invoice-number canonicalization, Codex-confirmed MEDIUM):
  -- use the shared next_invoice_number() — the SAME invoice_number_seq, 'invoice_number:INV:<year>'
  -- advisory lock, and setval self-heal that every other invoice creator AND the
  -- invoices.invoice_number column default use. The previous inline
  -- `pg_advisory_xact_lock(hashtext('invoice_number'))` + MAX(regexp_replace(...))+1 scan took a
  -- DIFFERENT advisory-lock key, so it did not serialize against other INV creators (two callers
  -- could compute the same number -> 23505 on the UNIQUE index invoices_invoice_number_key,
  -- aborting the transfer) and it never advanced invoice_number_seq.
  v_invoice_number := next_invoice_number('field_application');

  INSERT INTO invoices (
    invoice_number, customer_id, invoice_type, status, invoice_date, due_date,
    total_amount_cents, total_cost_cents, paid_amount_cents, prepay_applied_cents,
    field_names, crop_type, total_acres, applicator_name, vehicle_name,
    application_date, header_notes, season, created_by, job_id,
    application_service_id
  ) VALUES (
    -- insert as 'draft' (DELTA-1) — trg_invoice_draft_insert rejects non-draft,
    -- non-credit_memo inserts; DELTA-4 flips to 'unposted' once fully built.
    v_invoice_number, v_payer_id, 'field_application', 'draft',
    (now() AT TIME ZONE 'America/Chicago')::date, NULL::date,  -- KI-14: the due-date trigger derives it from this owner's terms
    COALESCE(v_job.total_price_cents, 0), 0, 0, 0,
    v_field_names, v_crop_type, v_total_acres, v_applicator_name, v_vehicle_name,
    -- Sol r9 (Mason, 2026-11-22): job notes print only on the job customer's own invoice.
    v_job.job_date, CASE WHEN v_payer_id = v_job.customer_id THEN v_job.notes END,
    -- N2-7 #109<<< stamp the JOB's season, not the season-of-now. An invoice cut in a
    -- later season for a prior-season job must file under the job's season (reports/
    -- year-end read invoices.season). invoices.season is NOT NULL and jobs.season is
    -- nullable, so COALESCE back to the ORIGINAL CURRENT_DATE-based expression when the
    -- job has no season — never stamp NULL, and legacy null-season jobs behave exactly
    -- as before this migration.
    COALESCE(
      v_job.season,
      CASE WHEN extract(month FROM (now() AT TIME ZONE 'America/Chicago')::date) >= 10
           THEN extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::integer + 1
           ELSE extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::integer END
    ),
    -- >>>N2-7 #109
    p_performed_by, p_job_id, v_job.application_service_id
  ) RETURNING id INTO v_invoice_id;

  FOR v_chem IN
    SELECT jc.product_id, jc.rate_per_acre,
           safe_cents_qty(jc.cost_per_unit_cents, jc.sprayed_quantity) AS chem_cost,
           safe_cents_qty(jc.price_per_unit_cents, jc.sprayed_quantity) AS chem_price,
           jc.price_per_unit_cents AS job_price,
           jc.sprayed_quantity AS quantity, jc.customer_supplied, jc.unit AS job_unit,
           p.product_name, COALESCE(NULLIF(btrim(jc.unit), ''), p.unit_size) AS unit_size,
             -- #2341: the EPA number the job kept for this product, else the catalog's. #2457 (Mason 2026-12-01): a product the job
             -- kept with no number gets a dash, however the catalog changed since. "Not recorded" and no kept row: the catalog's.
             CASE WHEN public._job_kept_no_epa(p_job_id, jc.product_id) THEN '—'
                  ELSE COALESCE(public._job_kept_epa(p_job_id, jc.product_id), p.epa_registration) END AS epa_registration, p.product_form,
           COALESCE(NULLIF(btrim(jc.rate_unit), ''), NULLIF(btrim(jc.unit), ''), p.unit_size) AS rate_unit
    FROM (SELECT jc0.*, public._job_line_sprayed_qty_20270418(p_job_id, jc0.quantity) AS sprayed_quantity
            FROM job_chemicals jc0) jc JOIN products p ON p.id = jc.product_id
    WHERE jc.job_id = p_job_id ORDER BY p.product_name
      -- 20270207125000 (Luna): each product row stays as read (form, name, EPA number) until its line is written.
      FOR SHARE OF p
  LOOP
    v_item_order := v_item_order + 1;
    -- U4<<< a grower-supplied product costs us nothing (we didn't buy it) — keep
    -- it OUT of the invoice cost so margin isn't understated. (#53/#54)
    -- >>>U4
    v_total_applied := CASE WHEN v_chem.rate_per_acre IS NOT NULL AND v_total_acres > 0
      THEN v_chem.rate_per_acre * v_total_acres ELSE NULL END;
    -- DELTA-6: call convert_to_gl_lb unconditionally so v_conversion always receives a
    -- tuple structure (the helper returns one row even for NULL inputs); an unrated line
    -- yields (NULL, NULL) without leaving v_conversion unassigned.
    SELECT * INTO v_conversion
      FROM convert_to_gl_lb(v_total_applied, v_chem.rate_unit, v_chem.product_form);
    -- 20270207125000 (Mason, 2026-11-22, "Redesign"): the line carries its real quantity in the product's sold unit,
    -- with a price and cost per sold unit (_job_transfer_line_price_20270207 checks it against cost and rounding).
    IF v_chem.customer_supplied THEN
      IF ROUND(COALESCE(v_chem.quantity, 0), 4) <= 0 THEN
        RAISE EXCEPTION 'JOB_LINE_QUANTITY_INVALID: % has no quantity on this job that can be recorded. Nothing was invoiced; correct the job''s quantity first.', v_chem.product_name USING ERRCODE = 'P0001';
      END IF;
      -- The grower's own product: a $0 information line with no catalog link (Mason, 2026-11-22, "$0 info line").
      INSERT INTO invoice_items (
        invoice_id, product_id, description, quantity, unit_size, unit_price_cents, extended_cents,
        cost_cents, sort_order, acres, rate_per_acre, rate_unit,
        total_applied, total_applied_unit, total_applied_gl_lb, gl_lb_unit,
        epa_registration, product_form, is_application_fee, price_source
      ) VALUES (
        v_invoice_id, NULL, v_chem.product_name || ' (customer supplied)',
        ROUND(v_chem.quantity, 4), v_chem.unit_size, 0, 0, 0,
        v_item_order, v_total_acres,
        v_chem.rate_per_acre, v_chem.rate_unit, v_total_applied,
        COALESCE(v_chem.rate_unit, v_chem.unit_size),
        v_conversion.converted_value, v_conversion.converted_unit,
        v_chem.epa_registration, v_chem.product_form, false, 'manual'
      );
    ELSE
      SELECT * INTO v_line FROM public._job_transfer_line_price_20270207(
        v_chem.product_id, v_chem.product_name, v_chem.quantity, v_chem.job_unit, v_chem.job_price);
      v_owner_ext := safe_cents_qty(v_line.o_unit_price_cents, v_line.o_quantity);
      v_line_sum := v_line_sum + v_owner_ext;
      v_total_cost_cents := v_total_cost_cents + safe_cents_qty(v_line.o_cost_cents, v_line.o_quantity);
      INSERT INTO invoice_items (
        invoice_id, product_id, description, quantity, unit_size, unit_price_cents, extended_cents,
        cost_cents, sort_order, acres, rate_per_acre, rate_unit,
        total_applied, total_applied_unit, total_applied_gl_lb, gl_lb_unit,
        epa_registration, product_form, is_application_fee, price_source
      ) VALUES (
        v_invoice_id, v_chem.product_id, v_chem.product_name,
        v_line.o_quantity, v_line.o_unit, v_line.o_unit_price_cents, v_owner_ext, v_line.o_cost_cents,
        v_item_order, v_total_acres,
        v_chem.rate_per_acre, v_chem.rate_unit, v_total_applied,
        COALESCE(v_chem.rate_unit, v_chem.unit_size),
        v_conversion.converted_value, v_conversion.converted_unit,
        v_chem.epa_registration, v_chem.product_form, false, 'manual'
      );
    END IF;
  END LOOP;

  -- 20270207125000: the header bills the lines as written (they differ from the job's own total only by the rounding
  -- allowed above).
  UPDATE invoices SET total_amount_cents = v_line_sum, total_cost_cents = v_total_cost_cents WHERE id = v_invoice_id;

  IF EXISTS (SELECT 1 FROM public._job_sprayed_shares_20270418(p_job_id)) THEN
    FOR v_share IN
      SELECT s.customer_id, c.farm_name,
        CASE WHEN sum(COALESCE(s.acres_to_treat, 0)) > 0
          THEN sum(s.split_pct * COALESCE(s.acres_to_treat, 0)) / sum(COALESCE(s.acres_to_treat, 0))
          ELSE avg(s.split_pct) END AS avg_split_pct,
        sum(COALESCE(s.acres_to_treat, 0)) *
          CASE WHEN sum(COALESCE(s.acres_to_treat, 0)) > 0
            THEN sum(s.split_pct * COALESCE(s.acres_to_treat, 0)) / sum(COALESCE(s.acres_to_treat, 0))
            ELSE avg(s.split_pct) END / 100.0 AS share_acres,
        bool_or(s.is_primary) AS is_primary,
        max(s.pricing_note) AS pricing_note,
        row_number() OVER (ORDER BY bool_or(s.is_primary) DESC, c.farm_name) AS sort_ord,
        sum(CASE WHEN sum(COALESCE(s.acres_to_treat, 0)) > 0
          THEN sum(s.split_pct * COALESCE(s.acres_to_treat, 0)) / sum(COALESCE(s.acres_to_treat, 0))
          ELSE avg(s.split_pct) END) OVER () AS pct_total
      FROM public._job_sprayed_shares_20270418(p_job_id) s
      JOIN customers c ON c.id = s.customer_id
      GROUP BY s.customer_id, c.farm_name
    LOOP
      DECLARE v_amount bigint; v_ppa bigint;
      BEGIN
        -- 20270207125000 (Mason, 2026-11-22: "we never bill flat per acre it is always summary of chemical and sales
        -- lines"): each share is its part of the lines; a field's per-acre price is not billed, so the per-acre
        -- application fee below applies as on any other field. Luna round 2: the shares split exactly the lines
        -- (cumulative rounding over the shares' own percentage total), so a 99.99% split still bills every cent.
        v_share_cum_pct := v_share_cum_pct + v_share.avg_split_pct;
        v_amount := ROUND(v_line_sum * v_share_cum_pct / v_share.pct_total)::bigint - v_share_cum_cents;
        v_share_cum_cents := v_share_cum_cents + v_amount;
        v_ppa := NULL;
        INSERT INTO invoice_shares (invoice_id, customer_id, customer_name, split_percentage, acres, amount_cents, is_primary, sort_order, price_per_acre_cents, pricing_note)
        VALUES (v_invoice_id, v_share.customer_id, v_share.farm_name, v_share.avg_split_pct,
                v_total_acres * v_share.avg_split_pct / v_share.pct_total, v_amount, v_share.is_primary, v_share.sort_ord, v_ppa, v_share.pricing_note);
        v_share_total := v_share_total + v_amount;
      END;
    END LOOP;
    -- OVERNIGHT FIX (Run 2 cycle 2, finding #3 — penny-drift): reconcile the header to the share
    -- sum for BOTH the override AND the percentage-split path (was override-only). Independent
    -- per-customer ROUND(total_price_cents * pct/100) can drift ±1c on odd-cent splits, so without
    -- this the percentage-split header stayed at total_price_cents while invoice_shares summed a cent
    -- off — and get_customer_year_end_summary / get_detailed_statement_data read invoice_shares.amount_cents,
    -- so statements wouldn't tie. v_share_total is the exact sum of the shares; DELTA-8 then adds the
    -- per-acre fee to both shares and header, preserving the tie. The single-customer ELSE branch
    -- already inserts header = its one share, so it ties without this.
    UPDATE invoices SET total_amount_cents = v_share_total WHERE id = v_invoice_id;
  ELSE
    INSERT INTO invoice_shares (invoice_id, customer_id, customer_name, split_percentage, acres, amount_cents, is_primary, sort_order)
    SELECT v_invoice_id, v_job.customer_id, c.farm_name, 100.0, v_total_acres, v_line_sum, true, 1
    FROM customers c WHERE c.id = v_job.customer_id;
  END IF;

  -- DELTA-8 (G1 per-acre application fee, PER-CUSTOMER rate): now that invoice_shares exist,
  -- charge each billed customer the per-acre machine fee at that customer's own rate; add each
  -- customer's fee to their share, emit one is_application_fee line, fold into the header.
  IF v_job.application_service_id IS NOT NULL AND v_total_acres > 0 THEN
    FOR v_share IN
      SELECT id, customer_id,
             CASE WHEN count(*) OVER () = 1 AND public._job_sprayed_record_20270418(p_job_id) IS NOT NULL THEN v_total_acres ELSE COALESCE(acres, 0) END AS acres,  -- KI-185: unrounded
             price_per_acre_cents
      FROM invoice_shares WHERE invoice_id = v_invoice_id
    LOOP
      -- A grower on a price_override (all-inclusive $/acre) does NOT also pay the per-acre
      -- machine fee, or they'd be double-charged (mirrors save_field_app_invoice).
      IF v_share.price_per_acre_cents IS NOT NULL THEN CONTINUE; END IF;
      v_fee := compute_application_service_fee(
                 v_job.application_service_id, v_share.customer_id, v_share.acres, v_job.season);
      v_fee_c  := COALESCE((v_fee->>'total_fee_cents')::bigint, 0);
      v_cost_c := COALESCE((v_fee->>'total_cost_cents')::bigint, 0);
      v_fee_total := v_fee_total + v_fee_c;
      v_fee_cost  := v_fee_cost  + v_cost_c;
      v_fee_acres := v_fee_acres + v_share.acres;
      IF v_fee_c <> 0 THEN
        UPDATE invoice_shares SET amount_cents = amount_cents + v_fee_c WHERE id = v_share.id;
      END IF;
    END LOOP;

    IF v_fee_total > 0 AND v_fee_acres > 0 THEN
      v_item_order := v_item_order + 1;
      INSERT INTO invoice_items (
        invoice_id, description, quantity, unit_size, unit_price_cents, extended_cents,
        cost_cents, sort_order, acres, rate_per_acre, rate_unit,
        is_application_fee, price_source
      ) VALUES (
        v_invoice_id, COALESCE(v_fee->>'service_name', 'Application'), v_fee_acres, 'acre',
        ROUND(v_fee_total / v_fee_acres)::bigint, v_fee_total,
        v_fee_cost, v_item_order, v_fee_acres,
        ROUND(v_fee_total / v_fee_acres)::bigint, 'acre',
        true, 'tier'
      );
      UPDATE invoices SET
        total_amount_cents = COALESCE(total_amount_cents, 0) + v_fee_total,
        total_cost_cents   = total_cost_cents + v_fee_cost
      WHERE id = v_invoice_id;
    END IF;
  END IF;
  -- END DELTA-8

  -- U8<<< (#99): resolve the commission split. New jobs carry a creation-time
  -- snapshot (quote-born: the quote's split via create_job_from_quote_section;
  -- direct: the customer default via trg_jobs_snapshot_commission_split), so this
  -- fallback only fires for PRE-U8 jobs. Order-channel parity (Codex R3 P1): a
  -- quote-born job uses the parent quote's split and ONLY that — convert_quote_to_order
  -- passes only v_quote.commission_split, so a NULL quote split pays no commission,
  -- never the customer default. A pre-U8 direct job uses the customer default, like
  -- a direct order. Codex R2 P2: the resolved fallback is PERSISTED onto the job in
  -- the same UPDATE that flips it to 'invoiced', so attribution locks at first use.
  v_commission_split := v_job.commission_split;
  IF v_commission_split IS NULL THEN
    IF v_job.quote_id IS NOT NULL THEN
      SELECT q.commission_split INTO v_commission_split FROM quotes q WHERE q.id = v_job.quote_id;
    ELSE
      SELECT c.default_commission_split INTO v_commission_split FROM customers c WHERE c.id = v_job.customer_id;
    END IF;
  END IF;
  -- >>>U8

  UPDATE jobs SET status = 'invoiced', invoice_id = v_invoice_id,
    -- U8 (Codex R2 P2 + R4 P1): persist the resolution — even a nothing-anywhere
    -- result locks as the empty sentinel so re-invoices never re-read live sources.
    commission_split = COALESCE(commission_split, v_commission_split, '{"splits":[]}'::jsonb)
  WHERE id = p_job_id;
  UPDATE application_records SET invoice_id = v_invoice_id WHERE source_type = 'job' AND source_id = p_job_id;

  -- DELTA-4: invoice was inserted as 'draft'; flip to 'unposted' now that items, shares and
  -- totals are final. draft -> unposted is allowed by _enforce_invoice_status_transition.
  UPDATE invoices SET status = 'unposted' WHERE id = v_invoice_id;

  -- U8<<< (#99): mint the application-channel commissions — chemical-line profit only.
  -- Mirror of the order channel (convert_quote_to_order → _insert_commissions_for_order).
  -- Profit basis: the chemical lines just written to THIS invoice. The per-acre machine
  -- fee (is_application_fee=true, product_id NULL) is excluded per the owner rule, and
  -- customer-supplied lines carry $0 price AND $0 cost so they contribute exactly 0.
  -- invoice_items money is bigint CENTS; commissions are numeric DOLLARS → /100.0.
  -- The helper no-ops on a NULL/splits-less split and validates a present one
  -- (COMMISSION_SPLIT_INVALID aborts, matching the order-conversion behavior).
  -- Pending amounts stay in sync with later unposted-invoice edits via the
  -- recompute in the item-rewrite path (Codex R2 P1), mirroring update_order_items.
  SELECT COALESCE(SUM(COALESCE(ii.extended_cents, 0) - safe_cents_qty(COALESCE(ii.cost_cents, 0), COALESCE(ii.quantity, 1))), 0)
    INTO v_chem_profit_cents
  FROM invoice_items ii
  WHERE ii.invoice_id = v_invoice_id
    AND COALESCE(ii.is_application_fee, false) = false
    AND ii.product_id IS NOT NULL;

  PERFORM _insert_commissions_for_job(
    p_job_id, v_invoice_id, v_payer_id,
    v_chem_profit_cents::numeric / 100.0,
    v_commission_split,
    (now() AT TIME ZONE 'America/Chicago')::date
  );
  -- >>>U8

  -- DELTA-5: log to activity_feed (performed_by NOT NULL: COALESCE to auth.uid()).
  INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES ('job_invoiced',
    'Job ' || v_job.job_number || ' transferred to invoice ' || v_invoice_number,
    COALESCE(p_performed_by, auth.uid()), 'job', p_job_id, v_job.customer_id);

  -- OVERNIGHT FIX (finding #3): write the canonical 'invoice_created' financial_audit_log row
  -- the other six invoice creators write, so the append-only money ledger records creation
  -- provenance for job-built invoices too. Read the FINAL header total back (DELTA-8 may have
  -- adjusted it). Shape mirrors save_field_app_invoice's invoice_created row.
  INSERT INTO financial_audit_log (
    operation_type, entity_type, entity_id, actor_user_id, actor_role,
    new_values, total_impact_cents, description
  ) VALUES (
    'invoice_created', 'invoice', v_invoice_id, auth.uid(),
    (SELECT role FROM profiles WHERE id = auth.uid()),
    jsonb_build_object(
      'invoice_number', v_invoice_number,
      'job_id', p_job_id,
      'customer_id', v_payer_id,
      'total_cents', (SELECT total_amount_cents FROM invoices WHERE id = v_invoice_id)
    ),
    (SELECT total_amount_cents FROM invoices WHERE id = v_invoice_id),
    'Invoice ' || v_invoice_number || ' created from job ' || v_job.job_number
  );

  v_result := jsonb_build_object('success', true, 'job_id', p_job_id, 'invoice_id', v_invoice_id, 'invoice_number', v_invoice_number);

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'transfer_job_to_invoice', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

-- _sync_quote_job_reservations (TAHA'S BOOKING CALCULATION, re-emitted from 20270309090000, md5 pinned): every job
-- demand it reads is a line's sprayed quantity once the job's spray record keeps it (_job_line_sprayed_qty_20270418),
-- else the line's quantity exactly as before. Only the seven demand expressions change.
CREATE OR REPLACE FUNCTION public._sync_quote_job_reservations(p_quote_id uuid, p_actor uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_quote quotes%ROWTYPE;
  v_planned_open boolean := false;
  v_actor uuid;
  v_row RECORD;
  v_prev_product uuid;
  v_booking numeric;
  v_order_drawn numeric;
  v_consumed_drawn numeric;
  v_crop_pool numeric := 0;
  v_completed_demand numeric := 0; -- JOB_DRAW_HUNDREDTHS
  v_completing uuid; -- JOB_DRAW_HUNDREDTHS
  v_pending uuid[]; -- JOB_DRAW_HUNDREDTHS
  v_own_drawn numeric; -- JOB_DRAW_HUNDREDTHS
  v_pending_drawn numeric; -- JOB_DRAW_HUNDREDTHS
  v_pending_demand numeric; -- JOB_DRAW_HUNDREDTHS
  v_counted_drawn numeric := 0; -- JOB_DRAW_HUNDREDTHS
  v_draw numeric;
  v_hold numeric;
  v_job_draws_before text; -- JOB_DRAW_BUMPS_BOOKING_VERSION
BEGIN
  v_actor := COALESCE(p_actor, auth.uid());
  -- JOB_DRAW_HUNDREDTHS<<< A signed-in caller can only act as itself; every caller passes auth.uid(),
  -- and system calls (no auth.uid()) keep their explicit actor (RLS reviewer, 2026-11-05).
  IF p_actor IS NOT NULL AND auth.uid() IS NOT NULL AND p_actor IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH' USING ERRCODE = '42501';
  END IF;
  -- The job whose completion fired this sync, if any, and the jobs completed by
  -- the same statement whose own completion sync has not run yet. Only the jobs triggers set them
  -- (transaction-local; each completion clears its own entries after its sync).
  v_completing := NULLIF(current_setting('crx.job_completing', true), '')::uuid;
  v_pending := string_to_array(NULLIF(current_setting('crx.jobs_completing_pending', true), ''), ',')::uuid[];
  -- >>>JOB_DRAW_HUNDREDTHS

  -- Lock the parent quote (same rule the per-job engine used: 'accepted' still
  -- counts as open; only declined/expired/cancelled do not). This lock also
  -- serializes concurrent job syncs on the same quote AND the save_quote unplan
  -- guard (both take the quote FOR UPDATE first).
  SELECT * INTO v_quote FROM quotes
  WHERE id = p_quote_id AND deleted_at IS NULL
  FOR UPDATE;
  -- LAYER2<<< 'closed_by_application' (a booking fulfilled by us applying it) is
  -- a terminal, NOT-open booking too — exclude it so a stray later job event
  -- can't re-draw against the closed booking's balance. (owner 2026-07-03)
  -- U5<<< 'closed_short' (a booking the customer abandoned) is likewise terminal
  -- and NOT-open — exclude it so a stray later job event can't re-draw. (#1)
  v_planned_open := FOUND
    AND v_quote.is_planned
    AND v_quote.status NOT IN ('declined', 'expired', 'cancelled', 'closed_by_application', 'closed_short');
  -- >>>U5 >>>LAYER2

  -- JOB_DRAW_BUMPS_BOOKING_VERSION<<< (audit 2026-11-26 on #2318) Partial Order refuses a booking whose
  -- quotes.row_version moved since the rep opened it. The job draws rebuilt below change what is left
  -- to order, so note each product's job draws now (under the quote lock) and bump the version at the
  -- end if they moved.
  v_job_draws_before := (SELECT string_agg(s.product_id::text || ':' || trim_scale(s.drawn)::text, ',' ORDER BY s.product_id)
         FROM (SELECT d.product_id, SUM(d.quantity_drawn) AS drawn
                 FROM job_product_draws d
                WHERE d.quote_id = p_quote_id
                GROUP BY d.product_id
               HAVING SUM(d.quantity_drawn) > 0) s);
  -- >>>JOB_DRAW_BUMPS_BOOKING_VERSION

  -- Clean slate for this quote's job reservations:
  --   * drop every 'job' hold for jobs on this quote (the loop re-adds one per
  --     ACTIVE job);
  --   * drop draws for every NON-consumed job (ACTIVE -> rebuilt below;
  --     cancelled / soft-deleted-while-active -> stay gone). KEEP completed /
  --     invoiced job draws: that chemical was physically applied (complete_job
  --     already deducted the stock), so its draw permanently consumes the booking.
  DELETE FROM inventory_holds
   WHERE hold_type = 'job'
     AND source_id IN (SELECT id FROM jobs WHERE quote_id = p_quote_id);

  DELETE FROM job_product_draws jpd
   USING jobs j
   WHERE jpd.job_id = j.id
     AND jpd.quote_id = p_quote_id
     AND j.status NOT IN ('completed', 'invoiced');

  -- Coordinated allocation across ACTIVE sibling jobs, product by product.
  -- crop_pool = booking - order_drawn - consumed_job_drawn = the booking balance
  -- still open to draw. Active jobs draw from it FIFO (by job creation) so their
  -- DRAWS never exceed the booking (no double-BILL, and a cancelled sibling frees
  -- crop the next re-sync re-draws — push-gate #2). But the job HOLD is the FULL
  -- application demand: chemical-sale (order) stock is a SEPARATE channel — delivered
  -- to the customer, not available for us to apply — so it must NOT offset the shed
  -- reservation (owner 2026-07-03, push-gate #A). The drawn portion shrinks the crop
  -- hold (net-zero within the booking); demand beyond the drawable booking is real
  -- extra shed need. For a lone job this yields hold = demand (draw + undrawn excess).
  v_prev_product := NULL;
  FOR v_row IN
    SELECT j.id AS job_id, j.customer_id, j.job_number, j.created_by, j.created_at,
           jc.product_id,
           (j.id IS NOT DISTINCT FROM v_completing) AS completing, -- JOB_DRAW_HUNDREDTHS
           -- D2 (U11 follow-up): normalize FIRST — 'pt/ac'-style units NULL out of the converter; mirrors complete_job.
           SUM(COALESCE(field_app_priced_quantity(public._job_line_sprayed_qty_20270418(jc.job_id, jc.quantity), normalize_rate_unit(jc.unit), p.inventory_unit, p.product_form), public._job_line_sprayed_qty_20270418(jc.job_id, jc.quantity))) AS demand
    FROM jobs j
    JOIN job_chemicals jc ON jc.job_id = j.id
    JOIN products p ON p.id = jc.product_id
    WHERE j.quote_id = p_quote_id
      AND j.deleted_at IS NULL
      -- JOB_DRAW_HUNDREDTHS<<< plus the job completing now, rebuilt first for its product (below)
      AND (j.status IN ('scheduled', 'in_progress')
           OR (j.id IS NOT DISTINCT FROM v_completing AND j.status = 'completed'))
      -- >>>JOB_DRAW_HUNDREDTHS
      AND jc.product_id IS NOT NULL
      -- U4<<< a grower-supplied line demands nothing from our shed — it must not
      -- draw the booking nor add a 'job' hold. (#102)
      AND jc.customer_supplied = false
      -- >>>U4
    GROUP BY j.id, j.customer_id, j.job_number, j.created_by, j.created_at, jc.product_id
    HAVING SUM(COALESCE(field_app_priced_quantity(public._job_line_sprayed_qty_20270418(jc.job_id, jc.quantity), normalize_rate_unit(jc.unit), p.inventory_unit, p.product_form), public._job_line_sprayed_qty_20270418(jc.job_id, jc.quantity))) > 0
    ORDER BY jc.product_id, (j.id IS NOT DISTINCT FROM v_completing) DESC, j.created_at NULLS LAST, j.id
  LOOP
    IF v_row.product_id IS DISTINCT FROM v_prev_product THEN
      -- New product: lock its inventory row (serialize concurrent same-product
      -- reserves; lock order quote -> inventory matches draw_down_quote), then
      -- (re)compute the drawable crop pool.
      PERFORM 1 FROM inventory
      WHERE product_id = v_row.product_id AND location = 'Main Warehouse'
      FOR UPDATE;

      IF v_planned_open THEN
        SELECT COALESCE(SUM(qi.total_units_needed), 0) INTO v_booking
        FROM quote_items qi
        WHERE qi.quote_id = p_quote_id AND qi.product_id = v_row.product_id;

        SELECT COALESCE(quantity_drawn, 0) INTO v_order_drawn
        FROM quote_product_draws
        WHERE quote_id = p_quote_id AND product_id = v_row.product_id;
        v_order_drawn := COALESCE(v_order_drawn, 0);

        -- After the DELETE above, the only job_product_draws rows left for this
        -- quote+product belong to completed/invoiced (consumed) jobs -- their
        -- chemical was applied, so it permanently consumes the booking.
        SELECT COALESCE(SUM(quantity_drawn), 0) INTO v_consumed_drawn
        FROM job_product_draws
        WHERE quote_id = p_quote_id AND product_id = v_row.product_id;

        v_crop_pool := GREATEST(v_booking - v_order_drawn - v_consumed_drawn, 0);
        -- JOB_DRAW_HUNDREDTHS<<< (20261107070000, KI-100) A booking and its Partial Orders are in whole
        -- hundredths (20261106110000), so the booking's job draws are too: an unrounded unit conversion
        -- (1 fl oz = 0.0078125 gal) would leave a remainder no Partial Order can take. Each active job
        -- draws against the booking's completed and invoiced job demand only, rounded to 0.01, so many
        -- small jobs never keep more (or less) than half a hundredth off what was applied.
        SELECT COALESCE(SUM(COALESCE(field_app_priced_quantity(public._job_line_sprayed_qty_20270418(jc.job_id, jc.quantity), normalize_rate_unit(jc.unit), p.inventory_unit, p.product_form), public._job_line_sprayed_qty_20270418(jc.job_id, jc.quantity))), 0)
          INTO v_completed_demand
          FROM jobs j
          JOIN job_chemicals jc ON jc.job_id = j.id
          JOIN products p ON p.id = jc.product_id
         WHERE j.quote_id = p_quote_id
           AND jc.product_id = v_row.product_id
           AND jc.customer_supplied = false
           AND j.status IN ('completed', 'invoiced');
        -- Each kept draw counts at most its job's current demand rounded up, so a completed job
        -- edited down later never hides later jobs' demand (Sol HIGH and Codex P2, 2026-11-05).
        SELECT COALESCE(SUM(LEAST(d.quantity_drawn, ROUND(CEIL(COALESCE(jd.demand, 0) * 100) / 100, 2))), 0)
          INTO v_counted_drawn
          FROM job_product_draws d
          LEFT JOIN LATERAL (
            SELECT SUM(COALESCE(field_app_priced_quantity(public._job_line_sprayed_qty_20270418(jc.job_id, jc.quantity), normalize_rate_unit(jc.unit), p.inventory_unit, p.product_form), public._job_line_sprayed_qty_20270418(jc.job_id, jc.quantity))) AS demand
              FROM job_chemicals jc
              JOIN products p ON p.id = jc.product_id
             WHERE jc.job_id = d.job_id AND jc.product_id = d.product_id AND jc.customer_supplied = false
          ) jd ON true
         WHERE d.quote_id = p_quote_id AND d.product_id = v_row.product_id
           AND NOT (d.job_id = ANY (ARRAY[]::uuid[]));
        v_crop_pool := ROUND(FLOOR(v_crop_pool * 100) / 100, 2);
        -- >>>JOB_DRAW_HUNDREDTHS
      ELSE
        v_crop_pool := 0;
      END IF;

      v_prev_product := v_row.product_id;
    END IF;

    -- JOB_DRAW_HUNDREDTHS<<< The job completing now keeps a draw rebuilt as its own standalone step:
    -- what it alone adds to the other completed jobs' rounded demand, against the booking less the
    -- order and the other kept draws. Active siblings' provisional draws (deleted above) never starve
    -- it, so a later job completing first keeps its real step, not the 0 FIFO left it while active.
    -- Jobs completed by the same statement and not yet rebuilt are left out of that base (their
    -- provisional draws too); each is rebuilt by its own row in turn, so one statement completing
    -- several jobs keeps what completing them one at a time would.
    IF v_row.completing THEN
      IF v_planned_open THEN
        SELECT COALESCE(SUM(quantity_drawn) FILTER (WHERE job_id = v_row.job_id), 0),
               COALESCE(SUM(quantity_drawn) FILTER (WHERE job_id <> v_row.job_id AND job_id = ANY (COALESCE(v_pending, ARRAY[]::uuid[]))), 0)
          INTO v_own_drawn, v_pending_drawn
          FROM job_product_draws
         WHERE quote_id = p_quote_id AND product_id = v_row.product_id;
        SELECT COALESCE(SUM(COALESCE(field_app_priced_quantity(public._job_line_sprayed_qty_20270418(jc.job_id, jc.quantity), normalize_rate_unit(jc.unit), p.inventory_unit, p.product_form), public._job_line_sprayed_qty_20270418(jc.job_id, jc.quantity))), 0)
          INTO v_pending_demand
          FROM jobs j
          JOIN job_chemicals jc ON jc.job_id = j.id
          JOIN products p ON p.id = jc.product_id
         WHERE j.quote_id = p_quote_id
           AND jc.product_id = v_row.product_id
           AND jc.customer_supplied = false
           AND j.status IN ('completed', 'invoiced')
           AND j.id <> v_row.job_id
           AND j.id = ANY (COALESCE(v_pending, ARRAY[]::uuid[]));
        v_completed_demand := v_completed_demand - v_row.demand - v_pending_demand;
        v_consumed_drawn := v_consumed_drawn - v_own_drawn - v_pending_drawn;
        -- Each kept draw counts at most its job's current demand rounded up, so a completed job
        -- edited down later never hides later jobs' demand (Sol HIGH and Codex P2, 2026-11-05).
        SELECT COALESCE(SUM(LEAST(d.quantity_drawn, ROUND(CEIL(COALESCE(jd.demand, 0) * 100) / 100, 2))), 0)
          INTO v_counted_drawn
          FROM job_product_draws d
          LEFT JOIN LATERAL (
            SELECT SUM(COALESCE(field_app_priced_quantity(public._job_line_sprayed_qty_20270418(jc.job_id, jc.quantity), normalize_rate_unit(jc.unit), p.inventory_unit, p.product_form), public._job_line_sprayed_qty_20270418(jc.job_id, jc.quantity))) AS demand
              FROM job_chemicals jc
              JOIN products p ON p.id = jc.product_id
             WHERE jc.job_id = d.job_id AND jc.product_id = d.product_id AND jc.customer_supplied = false
          ) jd ON true
         WHERE d.quote_id = p_quote_id AND d.product_id = v_row.product_id
           AND NOT (d.job_id = ANY (v_row.job_id || COALESCE(v_pending, ARRAY[]::uuid[])));
        -- The first kept job draw on a booking is at least 0.01, so the booking guards that look for a
        -- positive job draw (convert, delete, close) still see product already applied (Sol, 2026-11-05).
        v_draw := LEAST(GREATEST(ROUND(v_completed_demand + v_row.demand, 2) - GREATEST(ROUND(v_completed_demand, 2), v_counted_drawn),
                                 CASE WHEN v_consumed_drawn = 0 AND v_row.demand > 0 THEN 0.01 ELSE 0 END),
                        ROUND(CEIL(v_row.demand * 100) / 100, 2),
                        ROUND(FLOOR(GREATEST(v_booking - v_order_drawn - v_consumed_drawn, 0) * 100) / 100, 2));
        DELETE FROM job_product_draws WHERE job_id = v_row.job_id AND product_id = v_row.product_id;
        IF v_draw > 0 THEN
          INSERT INTO job_product_draws (job_id, quote_id, product_id, quantity_drawn)
          VALUES (v_row.job_id, p_quote_id, v_row.product_id, v_draw);
        END IF;
        v_completed_demand := v_completed_demand + v_row.demand + v_pending_demand;
        v_consumed_drawn := v_consumed_drawn + v_draw + v_pending_drawn;
        -- Each kept draw counts at most its job's current demand rounded up, so a completed job
        -- edited down later never hides later jobs' demand (Sol HIGH and Codex P2, 2026-11-05).
        SELECT COALESCE(SUM(LEAST(d.quantity_drawn, ROUND(CEIL(COALESCE(jd.demand, 0) * 100) / 100, 2))), 0)
          INTO v_counted_drawn
          FROM job_product_draws d
          LEFT JOIN LATERAL (
            SELECT SUM(COALESCE(field_app_priced_quantity(public._job_line_sprayed_qty_20270418(jc.job_id, jc.quantity), normalize_rate_unit(jc.unit), p.inventory_unit, p.product_form), public._job_line_sprayed_qty_20270418(jc.job_id, jc.quantity))) AS demand
              FROM job_chemicals jc
              JOIN products p ON p.id = jc.product_id
             WHERE jc.job_id = d.job_id AND jc.product_id = d.product_id AND jc.customer_supplied = false
          ) jd ON true
         WHERE d.quote_id = p_quote_id AND d.product_id = v_row.product_id
           AND NOT (d.job_id = ANY (ARRAY[]::uuid[]));
        v_crop_pool := ROUND(FLOOR(GREATEST(v_booking - v_order_drawn - v_consumed_drawn, 0) * 100) / 100, 2);
      END IF;
      CONTINUE; -- a completed job holds no shed stock
    END IF;
    -- >>>JOB_DRAW_HUNDREDTHS

    -- Draw from the open booking balance (for billing / no double-bill), FIFO.
    -- JOB_DRAW_HUNDREDTHS<<< Each active job draws the step it alone would add to the booking's rounded
    -- completed demand: ROUND(completed demand + its own demand) less the larger of ROUND(completed
    -- demand) and the kept draws. It never counts an active sibling, so a sibling cancelled later leaves
    -- no borrowed rounding behind. A completed job's shortfall (kept draws below the rounded completed
    -- demand, e.g. it outran an older, smaller booking) is never caught up, by one job or by many small
    -- ones each rounding up; kept draws above it are absorbed by later steps, but each kept draw counts
    -- at most its job's current demand rounded up (v_counted_drawn), so a completed job edited down
    -- later never hides later jobs' demand (Sol HIGH and Codex P2, 2026-11-05). Active siblings may
    -- briefly over-reserve together; each completion re-syncs the rest (complete_job's status update
    -- fires _sync_job_holds in the same transaction), so the kept draws move by ROUND(completed demand).
    -- Never more than the job's own demand rounded up. An active job with any demand draws at least
    -- 0.01 while the booking has it: every booking guard (convert, delete, close, rollover) treats a
    -- positive job draw as the sign an active job is using the booking, so it must never round to
    -- nothing. Its completion rebuild (above) has no such floor, so the kept draws still track ROUND.
    v_draw := LEAST(GREATEST(ROUND(v_completed_demand + v_row.demand, 2) - GREATEST(ROUND(v_completed_demand, 2), v_counted_drawn), 0.01), ROUND(CEIL(v_row.demand * 100) / 100, 2), v_crop_pool);
    -- >>>JOB_DRAW_HUNDREDTHS
    v_crop_pool := v_crop_pool - v_draw;
    -- Hold the FULL application demand in the shed (channels don't offset, #A).
    -- JOB_DRAW_HUNDREDTHS<<< A draw rounded up takes more from the booking hold than the demand; hold
    -- at least the draw so the shed never holds less than the booking gave up.
    v_hold := GREATEST(v_row.demand, v_draw);
    -- >>>JOB_DRAW_HUNDREDTHS

    IF v_draw > 0 THEN
      INSERT INTO job_product_draws (job_id, quote_id, product_id, quantity_drawn)
      VALUES (v_row.job_id, p_quote_id, v_row.product_id, v_draw)
      ON CONFLICT (job_id, product_id)
      DO UPDATE SET quantity_drawn = EXCLUDED.quantity_drawn,
                    quote_id       = EXCLUDED.quote_id,
                    updated_at     = now();
    END IF;

    -- status-enum-check: exempt (writes the 'job' hold_type added by A1 20260702170000)
    IF v_hold > 0 THEN
      INSERT INTO inventory_holds (
        product_id, customer_id, quantity, hold_type, source_id,
        notes, created_by, expires_at, is_active
      ) VALUES (
        v_row.product_id, v_row.customer_id, v_hold, 'job', v_row.job_id,
        'Job reservation for ' || COALESCE(v_row.job_number, v_row.job_id::text),
        COALESCE(v_actor, v_row.created_by), NULL, true
      );
    END IF;
  END LOOP;

  -- JOB_DRAW_BUMPS_BOOKING_VERSION<<< The quote row is already locked FOR UPDATE above, so this takes no
  -- new lock. Same touch as a Partial Order (updated_at; quotes_bump_row_version moves the version).
  IF v_quote.id IS NOT NULL
     AND v_job_draws_before IS DISTINCT FROM (SELECT string_agg(s.product_id::text || ':' || trim_scale(s.drawn)::text, ',' ORDER BY s.product_id)
         FROM (SELECT d.product_id, SUM(d.quantity_drawn) AS drawn
                 FROM job_product_draws d
                WHERE d.quote_id = p_quote_id
                GROUP BY d.product_id
               HAVING SUM(d.quantity_drawn) > 0) s) THEN
    UPDATE quotes SET updated_at = now() WHERE id = p_quote_id;
  END IF;
  -- >>>JOB_DRAW_BUMPS_BOOKING_VERSION

  -- Resync the parent quote's crop_program holds to reflect the new job draws
  -- (A2 made _sync_planned_holds job-draw-aware). Self-guards on a missing /
  -- deleted quote, so calling it unconditionally is safe.
  PERFORM _sync_planned_holds(p_quote_id, v_actor);
END;
$function$;

-- Close direct writes to the spray record tables (table and column privileges, and the write policies).
DO $close$
DECLARE
  v_tab text;
  v_cols text;
BEGIN
  FOREACH v_tab IN ARRAY ARRAY['application_records', 'application_record_fields'] LOOP
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.%I FROM PUBLIC, anon, authenticated', v_tab);
    SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) INTO v_cols
      FROM pg_attribute a WHERE a.attrelid = format('public.%I', v_tab)::regclass AND a.attnum > 0 AND NOT a.attisdropped;
    EXECUTE format('REVOKE INSERT (%s), UPDATE (%s) ON public.%I FROM PUBLIC, anon, authenticated', v_cols, v_cols, v_tab);
  END LOOP;
END;
$close$;
DROP POLICY IF EXISTS arf_insert ON public.application_record_fields;
DROP POLICY IF EXISTS arf_update ON public.application_record_fields;
DROP POLICY IF EXISTS arf_delete ON public.application_record_fields;

DO $postflight$
DECLARE
  v_fn record;
  v_role text;
BEGIN
  FOR v_fn IN
    SELECT x.sig, x.md5, p.oid, p.prosrc, p.prosecdef, p.proconfig, p.proacl, p.proowner, a.proacl AS old_acl, a.proowner AS old_owner
      FROM (VALUES
        ('public._complete_job_replay_impl_20261015(uuid, jsonb, uuid, text)', '6043a9b8b1bd20ac3deb0f56ce994bf5'),
        ('public._transfer_job_to_invoice_intent_impl_20260908(uuid, uuid, text)', '48235b24409328ff4a6c7cf864f9cb87'),
        ('public._sync_quote_job_reservations(uuid, uuid)', '0fbb6908970bde486a3256406ab09376')
      ) AS x(sig, md5)
      JOIN pg_proc p ON p.oid = to_regprocedure(x.sig)
      JOIN _ki185_acl a ON a.oid = p.oid
  LOOP
    IF md5(replace(v_fn.prosrc, chr(13), '')) IS DISTINCT FROM v_fn.md5 THEN
      RAISE EXCEPTION 'SPRAYED_ACRES_POSTFLIGHT: % is not the reviewed new body', v_fn.sig;
    END IF;
    IF NOT v_fn.prosecdef OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
       OR v_fn.proacl IS DISTINCT FROM v_fn.old_acl OR v_fn.proowner IS DISTINCT FROM v_fn.old_owner THEN
      RAISE EXCEPTION 'SPRAYED_ACRES_POSTFLIGHT: % security, owner or grants changed', v_fn.sig;
    END IF;
  END LOOP;
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_table_privilege(v_role, 'public.application_records', 'INSERT, UPDATE, DELETE')
       OR has_table_privilege(v_role, 'public.application_record_fields', 'INSERT, UPDATE, DELETE')
       OR has_any_column_privilege(v_role, 'public.application_records', 'INSERT, UPDATE')
       OR has_any_column_privilege(v_role, 'public.application_record_fields', 'INSERT, UPDATE') THEN
      RAISE EXCEPTION 'SPRAYED_ACRES_POSTFLIGHT: % can still write the spray record tables', v_role;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'application_record_fields'
               AND cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL')) THEN
    RAISE EXCEPTION 'SPRAYED_ACRES_POSTFLIGHT: a write policy remains on application_record_fields';
  END IF;
END;
$postflight$;
