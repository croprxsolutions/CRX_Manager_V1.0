-- Field jobs: what must be settled before the stock switch is turned on. This file does not turn it on.
-- Contract: docs/plans/2026-12-24-field-before-stock-switch-CONTRACT.md (rules B1 to B7).
--
--   B1. A completed batch job keeps what it bills from when the job is saved again.
--   B2. A sprayed tank of a closed job keeps at least one product when it is corrected.
--   B3. "Usage changed" also shows when a correction changes what any payer is billed from.
--   B4. Acres the office closed stay closed while the pass's own report is the same.
--   B5. A pass whose rate cannot be worked out is listed as not compared with the label maximum.
--   B6. A repeated lot save does not answer "saved" once a correction has filed the record again.
--   B7. Lot Trace names an archived lot's field by the name it was archived with, and tells same-named fields apart.
--
-- Batch jobs only (jobs.stock_path = 'batch'); an ordinary job saves, completes, bills and edits as before. No role gains or
-- loses an action, no grant widens, no row is changed. One nullable column is added (field_job_acre_closures.settled_report).
--
-- ROLLBACK: scripts/smoke/field-before-stock-switch-reverse.sql. Run it before field-billing-before-invoices-reverse.sql.
-- actor-binding-check: exempt (no new public RPC; the replaced ones read the caller from auth.uid())
-- idempotency-body-check: exempt -- save_job and set_application_record_lots hand their key to their private save bodies, which
-- record it, as before; the other two that write check and record theirs here, and the rest only read.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE _field_before_stock_switch_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE v_names text;
BEGIN
  IF (SELECT transaction_id FROM _field_before_stock_switch_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'FIELD_BEFORE_SWITCH_PREFLIGHT: run this file as one transaction';
  END IF;
  IF to_regprocedure('public._field_job_billed_plan(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_BEFORE_SWITCH_PREFLIGHT: this migration was already applied';
  END IF;
  IF to_regprocedure('public._field_job_bill_basis(uuid)') IS NULL THEN
    RAISE EXCEPTION 'FIELD_BEFORE_SWITCH_PREFLIGHT: apply 20270502230000 (field billing before invoices) first';
  END IF;
  -- The bodies replaced below must be the reviewed ones, each with one overload.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('save_job', 'public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text)', '00d5d4b14c316e50d68537f81a456c0d'),
      ('correct_field_load', 'public.correct_field_load(uuid,uuid,text,jsonb,text)', 'ec49e62f6459f82e7af3f0e696b8912c'),
      ('_field_job_field_acres', 'public._field_job_field_acres(uuid)', '5c7b1f573ac3a3fe9607cba0dbcdd602'),
      ('_field_job_billable_changed', 'public._field_job_billable_changed(jsonb,jsonb,jsonb,jsonb)', '49938c956cd0180431ae7aacfd6989cd'),
      ('_field_job_close_checks', 'public._field_job_close_checks(uuid)', '73daf6a49d9206ad5991a5feaecdecee'),
      ('get_field_job_work', 'public.get_field_job_work(uuid)', 'fefa09ad798dc0e94474adf9678a35ce'),
      ('close_field_remaining_acres', 'public.close_field_remaining_acres(uuid,uuid,numeric,text,text)', '1ef0a73c165468ccf5547664fee7c125'),
      ('_field_job_label_check', 'public._field_job_label_check(uuid)', '5e441dcf34c7db61bb72fa7b42ac9aa5'),
      ('set_application_record_lots', 'public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)', '6bc0dd39cebcbd8711d72ea1d6fc3c10'),
      ('get_lot_application_trace', 'public.get_lot_application_trace(text)', '9c110744ba2d95bed08f118c91339223')
    ) AS pin(fn, sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5 OR NOT p.prosecdef
      OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_BEFORE_SWITCH_PREFLIGHT: a replaced function is not the reviewed body: %', v_names;
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------------------------------------------
-- B1. The job save. The lock on a completed job already held its lines' product, amount, unit, source and booked cost; for a
--     batch job it now holds everything the bill is worked out from.
-- ---------------------------------------------------------------------------------------------------------------

-- What a batch job bills from, in one fixed order. Two saves that bill the same give the same value: a rate is read at ten
-- decimals, because a browser keeps about fifteen digits, and a blank rate unit is no unit.
CREATE FUNCTION public._field_job_billed_plan(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_build_object(
    'job', (SELECT jsonb_build_array(j.customer_id, j.season, j.application_service_id) FROM public.jobs j WHERE j.id = p_job_id),
    'fields', (SELECT jsonb_agg(x.e ORDER BY x.e::text) FROM (
       SELECT jsonb_build_array(jf.field_id, trim_scale(jf.acres_to_treat)) AS e FROM public.job_fields jf WHERE jf.job_id = p_job_id) x),
    'split', (SELECT jsonb_agg(x.e ORDER BY x.e::text) FROM (
       SELECT jsonb_build_array(s.field_id, s.customer_id, trim_scale(s.split_pct)) AS e FROM public.job_field_shares s WHERE s.job_id = p_job_id) x),
    'lines', (SELECT jsonb_agg(x.e ORDER BY x.e::text) FROM (
       SELECT jsonb_build_array(jc.product_id, trim_scale(jc.quantity), jc.unit, trim_scale(round(jc.rate_per_acre, 10)), NULLIF(btrim(jc.rate_unit), ''),
         jc.price_per_unit_cents, jc.customer_supplied, jc.source_vendor_id) AS e
         FROM public.job_chemicals jc WHERE jc.job_id = p_job_id) x))
$function$;
REVOKE ALL ON FUNCTION public._field_job_billed_plan(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Body of 20270424050000 with v_plan added: read under the job lock before the save, compared after it.
CREATE OR REPLACE FUNCTION public.save_job(p_job_id uuid, p_job_payload jsonb, p_fields jsonb, p_chemicals jsonb, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_chemicals jsonb := p_chemicals;
  v_source_payload jsonb;
  v_line jsonb;
  v_completed boolean := false;
  v_admin_actor boolean := public.is_admin();
  v_result jsonb;
  v_before jsonb;
  v_plan jsonb;
  v_expected jsonb := p_job_payload -> 'expected_version';
  v_replay boolean := false;
  v_legacy_replay boolean := false;
  v_current jsonb;
  v_stock_path text;
  v_source_vendor_id uuid;
  v_active_vendor boolean;
  v_customer_source boolean := false;
  v_existing_vendor_ids uuid[] := '{}';
BEGIN
  IF auth.uid() IS NULL OR p_performed_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH: p_performed_by must match auth.uid()' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active = true
       AND (role = 'admin' OR (role = 'sales_rep' AND NOT coalesce('jobs' = ANY (denied_pages), false)))) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  IF p_job_id IS NULL OR jsonb_typeof(v_expected) = 'null' THEN v_expected := NULL; END IF;
  IF v_expected IS NOT NULL AND (jsonb_typeof(v_expected) <> 'object'
       OR jsonb_typeof(v_expected -> 'core') IS DISTINCT FROM 'string'
       OR CASE WHEN jsonb_typeof(v_expected -> 'dispatches') = 'array'
               THEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_expected -> 'dispatches') e WHERE jsonb_typeof(e) <> 'string')
               ELSE true END) THEN
    RAISE EXCEPTION 'EXPECTED_VERSION_INVALID: expected_version must be what job_edit_version returned' USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_typeof(p_chemicals) = 'array' THEN
    SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(t.e -> 'rate_unit') = 'string'
      THEN jsonb_set(t.e, '{rate_unit}', to_jsonb(public.unit_fold_invisible(t.e ->> 'rate_unit'))) ELSE t.e END ORDER BY t.o), '[]'::jsonb)
      INTO v_chemicals FROM jsonb_array_elements(p_chemicals) WITH ORDINALITY AS t(e, o);
  END IF;
  IF p_idempotency_key IS NOT NULL AND btrim(p_idempotency_key) <> '' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('crx:idempotency:' || p_idempotency_key, 0));
    SELECT coalesce(k.request_fingerprint, '') NOT LIKE 'job-cost-v2:%' INTO v_legacy_replay
      FROM public.idempotency_keys k WHERE k.idempotency_key = p_idempotency_key AND k.operation = 'save_job'
      AND (k.expires_at IS NULL OR k.expires_at >= now()) FOR SHARE;
    v_replay := FOUND;
    v_legacy_replay := v_replay AND v_legacy_replay;
  END IF;
  IF p_job_id IS NOT NULL THEN
    SELECT j.status = 'completed', j.stock_path INTO v_completed, v_stock_path
      FROM public.jobs j WHERE j.id = p_job_id FOR UPDATE;
    SELECT COALESCE(array_agg(DISTINCT jc.source_vendor_id ORDER BY jc.source_vendor_id), '{}')
      INTO v_existing_vendor_ids FROM public.job_chemicals jc
     WHERE jc.job_id = p_job_id AND jc.source_vendor_id IS NOT NULL;
  ELSE
    -- Holds the setting row shared through insertion, so the save and its BEFORE INSERT trigger
    -- choose the same stock path even when the release switch is changing.
    v_stock_path := public._field_batch_stock_path();
  END IF;
  -- A new-job retry belongs to the path chosen by the original insert, even if the
  -- release switch has since changed. Resolve that path from the committed receipt's
  -- job row so a batch receipt continues through the same fingerprinting writer.
  IF v_replay AND p_job_id IS NULL THEN
    SELECT j.stock_path INTO v_stock_path
      FROM public.idempotency_keys k
      JOIN public.jobs j ON j.id = NULLIF(k.result->>'job_id', '')::uuid
     WHERE k.idempotency_key = p_idempotency_key
       AND k.operation = 'save_job'
       AND (k.expires_at IS NULL OR k.expires_at >= now());
    IF NOT FOUND THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
  END IF;
  PERFORM 1 FROM public.profiles WHERE id = auth.uid() AND is_active = true
    AND (role = 'admin' OR (role = 'sales_rep' AND NOT coalesce('jobs' = ANY (denied_pages), false))) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;

  IF v_stock_path = 'batch' THEN
    IF NOT v_replay THEN
      IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: batch save_job requires p_idempotency_key' USING ERRCODE = '22023';
      END IF;
      IF p_job_payload->'chemicals_source_aware' IS DISTINCT FROM 'true'::jsonb THEN
        RAISE EXCEPTION 'BATCH_SOURCE_AWARE_SAVE_REQUIRED: reload this batch job in the current office screen';
      END IF;
      IF p_job_id IS NOT NULL AND v_expected IS NULL THEN
        RAISE EXCEPTION 'EXPECTED_VERSION_REQUIRED: reload this batch job before saving';
      END IF;
      IF jsonb_typeof(v_chemicals) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'BATCH_CHEMICALS_INVALID'; END IF;
    ELSIF jsonb_typeof(v_chemicals) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'BATCH_CHEMICALS_INVALID';
    END IF;
    v_source_payload := v_chemicals;
    v_chemicals := '[]'::jsonb;
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_source_payload)
    LOOP
      IF jsonb_typeof(v_line) IS DISTINCT FROM 'object' THEN
        v_chemicals := v_chemicals || jsonb_build_array(v_line);
        CONTINUE;
      END IF;
      IF NOT (v_line ? 'source_vendor_id') THEN
        RAISE EXCEPTION 'This screen is out of date. Reload the page. Nothing was saved.' USING ERRCODE = 'P0001';
      END IF;
      v_source_vendor_id := NULLIF(v_line->>'source_vendor_id', '')::uuid;
      IF v_source_vendor_id IS NOT NULL THEN
        SELECT v.is_customer_source, v.deleted_at IS NULL
          INTO v_customer_source, v_active_vendor
          FROM public.vendors v WHERE v.id = v_source_vendor_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_VENDOR_INACTIVE: choose an active vendor'; END IF;
        IF NOT v_replay AND NOT v_active_vendor AND NOT EXISTS (
          SELECT 1 FROM public.job_chemicals jc WHERE jc.job_id = p_job_id AND jc.source_vendor_id = v_source_vendor_id
        ) THEN
          RAISE EXCEPTION 'FIELD_VENDOR_INACTIVE: choose an active vendor';
        END IF;
      ELSE
        v_customer_source := false;
      END IF;
      v_chemicals := v_chemicals || jsonb_build_array(
        v_line || jsonb_build_object(
          'customer_supplied', v_customer_source,
          'cost_per_unit_cents', CASE WHEN v_customer_source THEN '0'::jsonb ELSE v_line->'cost_per_unit_cents' END,
          'price_per_unit_cents', CASE WHEN v_customer_source THEN '0'::jsonb ELSE v_line->'price_per_unit_cents' END));
    END LOOP;
  ELSIF v_stock_path = 'at_completion' AND NOT v_replay AND jsonb_typeof(v_chemicals) = 'array' THEN
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_chemicals)
    LOOP
      IF jsonb_typeof(v_line) = 'object'
         AND NULLIF(v_line->>'source_vendor_id', '') IS NOT NULL THEN
        RAISE EXCEPTION 'FIELD_VENDOR_OLD_PATH_NOT_ALLOWED: source vendors are only valid on batch jobs';
      END IF;
    END LOOP;
  END IF;

  IF p_job_id IS NOT NULL AND v_expected IS NOT NULL AND NOT v_replay THEN
    PERFORM 1 FROM public.job_location_dispatches d WHERE d.job_id = p_job_id FOR SHARE;
    v_current := public._job_edit_version(p_job_id);
    IF v_current IS NOT NULL AND (
         v_current ->> 'core' IS DISTINCT FROM v_expected ->> 'core'
         OR ARRAY(SELECT jsonb_array_elements_text(v_current -> 'dispatches') ORDER BY 1)
            IS DISTINCT FROM ARRAY(SELECT jsonb_array_elements_text(v_expected -> 'dispatches') ORDER BY 1)) THEN
      RAISE EXCEPTION 'JOB_CHANGED_SINCE_LOADED: This job changed after you opened it. Nothing was saved. Reload the page to see the job as it is now, then make your edits again.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF v_completed THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', jc.product_id, 'quantity', jc.quantity, 'unit', jc.unit,
      'customer_supplied', jc.customer_supplied, 'source_vendor_id', jc.source_vendor_id,
      'cost_rate', CASE WHEN NOT v_admin_actor THEN coalesce(jc.catalog_cost_stock_cents * jc.catalog_cost_factor, jc.cost_per_unit_cents) END)), '[]'::jsonb)
      INTO v_before FROM public.job_chemicals jc WHERE jc.job_id = p_job_id;
  END IF;
  IF v_stock_path = 'batch' AND EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = p_job_id AND j.status IN ('completed','invoiced')) THEN
    v_plan := public._field_job_billed_plan(p_job_id);
  END IF;
  IF v_stock_path = 'batch' THEN
    IF p_job_id IS NOT NULL AND cardinality(v_existing_vendor_ids) > 0 THEN
      INSERT INTO public._field_batch_vendor_reuse_scope(transaction_id, job_id, vendor_id)
      SELECT txid_current(), p_job_id, vendor_id FROM unnest(v_existing_vendor_ids) AS vendor_id
      ON CONFLICT DO NOTHING;
    END IF;
    IF public.is_admin() OR NOT v_legacy_replay THEN
      v_result := public._save_job_cost_step2_batch_impl(p_job_id, p_job_payload, p_fields, v_chemicals, p_performed_by, p_idempotency_key);
    ELSE
      v_result := public._save_job_cost_step2_batch_impl(p_job_id, p_job_payload, p_fields,
        public._cost_step2_job_chemicals(p_job_id, v_chemicals, v_stock_path), p_performed_by, p_idempotency_key);
    END IF;
    IF p_job_id IS NOT NULL THEN
      DELETE FROM public._field_batch_vendor_reuse_scope
       WHERE transaction_id = txid_current() AND job_id = p_job_id;
    END IF;
  ELSIF public.is_admin() OR NOT v_legacy_replay THEN
    v_result := public._save_job_cost_step2_impl(p_job_id, p_job_payload, p_fields, v_chemicals, p_performed_by, p_idempotency_key);
  ELSE
    v_result := public._save_job_cost_step2_impl(p_job_id, p_job_payload, p_fields,
      public._cost_step2_job_chemicals(p_job_id, v_chemicals, v_stock_path), p_performed_by, p_idempotency_key);
  END IF;
  IF v_completed AND EXISTS (
       (SELECT product_id, quantity, unit, customer_supplied, source_vendor_id, cost_rate FROM jsonb_to_recordset(v_before)
         AS b(product_id uuid, quantity numeric, unit text, customer_supplied boolean, source_vendor_id uuid, cost_rate numeric)
        EXCEPT ALL SELECT jc.product_id, jc.quantity, jc.unit, jc.customer_supplied, jc.source_vendor_id,
          CASE WHEN NOT v_admin_actor THEN coalesce(jc.catalog_cost_stock_cents * jc.catalog_cost_factor, jc.cost_per_unit_cents) END
          FROM public.job_chemicals jc WHERE jc.job_id = p_job_id)
       UNION ALL
       (SELECT jc.product_id, jc.quantity, jc.unit, jc.customer_supplied, jc.source_vendor_id,
          CASE WHEN NOT v_admin_actor THEN coalesce(jc.catalog_cost_stock_cents * jc.catalog_cost_factor, jc.cost_per_unit_cents) END
          FROM public.job_chemicals jc WHERE jc.job_id = p_job_id
        EXCEPT ALL SELECT product_id, quantity, unit, customer_supplied, source_vendor_id, cost_rate FROM jsonb_to_recordset(v_before)
          AS b(product_id uuid, quantity numeric, unit text, customer_supplied boolean, source_vendor_id uuid, cost_rate numeric))) THEN
    RAISE EXCEPTION 'JOB_COMPLETED_CHEMICALS_LOCKED: This job is complete. Keep its chemical lines and booked costs as recorded. Nothing was saved.' USING ERRCODE = 'P0001';
  END IF;
  -- A completed or invoiced batch job bills from its plan and its passes, so the rest of the plan is held too, for everyone.
  IF v_plan IS NOT NULL AND v_plan IS DISTINCT FROM public._field_job_billed_plan(p_job_id) THEN
    RAISE EXCEPTION 'JOB_COMPLETED_CHEMICALS_LOCKED: This job is complete. Keep its customer, season, service, fields, split, rates and prices as recorded. To fix what was sprayed, start a correction on the job. Nothing was saved.' USING ERRCODE = 'P0001';
  END IF;
  IF v_replay AND jsonb_typeof(v_result) = 'object' THEN v_result := v_result || jsonb_build_object('replayed', true); END IF;
  RETURN v_result;
END;
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- B2. The tank fix. Body of 20270502010000 with two more refusals after the unit checks. A refusal undoes the whole fix, so no
--     stock moves.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.correct_field_load(
  p_load_id uuid,p_expected_revision_id uuid,p_reason text,p_inputs jsonb,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_fp text; v_replay jsonb; v_result jsonb; v_linked boolean; v_blocker text;
  v_previous uuid; v_closed_link boolean; v_closed_chain boolean;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active
      AND (p.role='admin' OR (p.role='sales_rep' AND NOT coalesce('jobs'=ANY(p.denied_pages),false)) OR p.role='applicator')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED' USING ERRCODE='22023'; END IF;
  IF p_load_id IS NULL OR p_expected_revision_id IS NULL OR NULLIF(btrim(p_reason),'') IS NULL THEN
    RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_INVALID: Enter a reason and at least one corrected load input.';
  END IF;
  IF jsonb_typeof(p_inputs) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'FIELD_LOAD_INPUTS_INVALID: inputs must be a JSON array';
  END IF;
  IF jsonb_array_length(p_inputs)=0 THEN
    RAISE EXCEPTION 'FIELD_LOAD_INPUTS_INVALID: at least one input is required';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_inputs) e WHERE (e->>'amount')::numeric<0) THEN RAISE EXCEPTION 'FIELD_LOAD_INPUT_AMOUNT_INVALID'; END IF;
  SELECT l.work_ever_linked_at IS NOT NULL INTO v_linked FROM public.field_loads l WHERE l.id=p_load_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
  -- Luna r17 MED 4: the linked-load admin rule is checked after the lock below, so a retry of a correction that
  -- committed before a pass linked the load still gets its saved result.
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'load_id',p_load_id,
    'expected_revision_id',p_expected_revision_id,'reason',btrim(p_reason),'inputs',p_inputs));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'correct_field_load',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay->'result') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
    IF NOT public._field_work_is_office(v_actor) AND NOT EXISTS(SELECT 1 FROM public.field_loads l WHERE l.id=p_load_id AND l.confirmed_by=v_actor)
      AND NOT EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id=lj.job_id
        WHERE lj.load_id=p_load_id AND (j.status IN ('scheduled','in_progress')
          OR (j.status IN ('completed','invoiced') AND j.completed_at>=now()-interval '7 days'))
          AND (public._is_job_applicator(lj.job_id) OR public._is_dispatched_to_me(lj.job_id))) THEN
      RAISE EXCEPTION 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE';
    END IF;
    RETURN v_replay->'result';
  END IF;
  -- Codex App P2: also lock every job that took carryover from this load (down any chain), in the same id order, so a
  -- downstream close and this correction serialize and the checks below read their status under the lock.
  PERFORM j.id FROM public.jobs j WHERE j.id IN (
      SELECT lj.job_id FROM public.field_load_jobs lj WHERE lj.load_id=p_load_id
      UNION SELECT lj.job_id FROM public.field_load_jobs lj WHERE lj.load_id IN (
        WITH RECURSIVE down AS (
          SELECT l.id FROM public.field_loads l WHERE l.carried_in_from_load_id=p_load_id AND l.carried_in_gallons>0
          UNION SELECT l.id FROM public.field_loads l JOIN down d ON l.carried_in_from_load_id=d.id AND l.carried_in_gallons>0)
        SELECT id FROM down))
    ORDER BY j.id FOR NO KEY UPDATE;
  PERFORM 1 FROM public.field_loads l WHERE l.id=p_load_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
  -- 2.5: the caller's staff record is held from here until the fix is saved (the stock writer waits on more locks below).
  PERFORM 1 FROM public.profiles WHERE id=v_actor FOR SHARE;
  -- Astra r3 #11: re-check the caller after the lock wait, so an account deactivated meanwhile cannot change stock.
  IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active
      AND (p.role='admin' OR (p.role='sales_rep' AND NOT coalesce('jobs'=ANY(p.denied_pages),false)) OR p.role='applicator')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  -- Security review (2.1 gap): a crew member corrects only a load they confirmed or one on a job they hold now (job
  -- applicator, or an open dispatch); the office may correct any.
  IF NOT public._field_work_is_office(v_actor) AND NOT EXISTS(SELECT 1 FROM public.field_loads l WHERE l.id=p_load_id AND l.confirmed_by=v_actor)
     AND NOT EXISTS(SELECT 1 FROM public.field_load_jobs lj WHERE lj.load_id=p_load_id
       AND (public._is_job_applicator(lj.job_id) OR public._field_work_my_dispatch(lj.job_id,NULL,true))) THEN
    RAISE EXCEPTION 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE';
  END IF;
  SELECT l.work_ever_linked_at IS NOT NULL INTO v_linked FROM public.field_loads l WHERE l.id=p_load_id;
  IF v_linked AND NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.role='admin' AND p.is_active) THEN
    RAISE EXCEPTION 'FIELD_LOAD_LINKED_CORRECTION_ADMIN: Once a load has work linked, only an admin can correct it.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id=lj.job_id
       WHERE lj.load_id=p_load_id AND (j.stock_path<>'batch' OR j.deleted_at IS NOT NULL OR j.status NOT IN ('scheduled','in_progress','completed','invoiced'))) THEN
    RAISE EXCEPTION 'FIELD_LOAD_JOB_NOT_OPEN_BATCH';
  END IF;
  -- 2.5: a tank on a closed job is the office's to fix (crew never write on a closed job, as 2.2 refused them), and
  -- only an admin's once a linked job is invoiced, whether or not work is linked to the tank yet.
  IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id=lj.job_id
       WHERE lj.load_id=p_load_id AND (j.status NOT IN ('scheduled','in_progress') OR j.invoice_id IS NOT NULL))
     AND NOT public._field_work_is_office(v_actor) THEN
    RAISE EXCEPTION 'FIELD_WORK_JOB_CLOSED: This job is closed to new work changes.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id=lj.job_id
       WHERE lj.load_id=p_load_id AND (j.status='invoiced' OR j.invoice_id IS NOT NULL))
     AND NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.role='admin' AND p.is_active) THEN
    RAISE EXCEPTION 'FIELD_JOB_INVOICED_ADMIN_ONLY: This job is invoiced. Only an admin can change it.';
  END IF;
  -- 2.5: a closed linked job must be in correction, unless it ended unsprayed (no dose filed) and is not invoiced.
  SELECT j.job_number INTO v_blocker FROM public.field_load_jobs lj JOIN public.jobs j ON j.id=lj.job_id
   WHERE lj.load_id=p_load_id AND (j.status NOT IN ('scheduled','in_progress') OR j.invoice_id IS NOT NULL)
     AND public._field_job_open_correction(j.id) IS NULL
     AND NOT (j.field_ended_unsprayed_at IS NOT NULL AND j.invoice_id IS NULL AND j.status='completed')
   ORDER BY j.job_number LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_NEEDED: Job % is closed. Start a correction on it before correcting this tank.', v_blocker;
  END IF;
  IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.blend_tickets bt ON bt.job_id=lj.job_id
      JOIN public.invoices i ON i.blend_ticket_id=bt.id WHERE lj.load_id=p_load_id AND i.deleted_at IS NULL
       AND COALESCE(i.status,'') NOT IN ('voided','cancelled')) THEN RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED'; END IF;
  -- Sol r12 HIGH 2 (Mason "Block all 4 now"), 2.5: a closed job that filed a dose from this tank's carryover (directly or
  -- down a chain) must be in correction, so Finish re-files it.
  SELECT j.job_number INTO v_blocker FROM (WITH RECURSIVE down AS (
        SELECT l.id FROM public.field_loads l WHERE l.carried_in_from_load_id=p_load_id AND l.carried_in_gallons>0
        UNION SELECT l.id FROM public.field_loads l JOIN down d ON l.carried_in_from_load_id=d.id AND l.carried_in_gallons>0)
      -- Astra r3 #5: only a closed job that filed a dose from a tank in the chain (an active positive-acre pass sprayed it,
      -- not ended unsprayed) counts; a mere link or an unsprayed end does not.
      SELECT DISTINCT r.job_id FROM down JOIN public.job_applied_record_segments s ON s.load_id=down.id AND s.applied_acres>0
        JOIN public.job_applied_record_fields f ON f.id=s.record_field_id JOIN public.job_applied_records r ON r.id=f.application_record_id
       WHERE r.review_decision IS DISTINCT FROM 'removed') filed
    JOIN public.jobs j ON j.id=filed.job_id
   WHERE j.status IN ('completed','invoiced') AND j.field_ended_unsprayed_at IS NULL AND public._field_job_open_correction(j.id) IS NULL
   ORDER BY j.job_number LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_NEEDED: Job % sprayed this tank''s carryover and is closed. Start a correction on it before correcting this tank.', v_blocker;
  END IF;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'correct_field_load',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  SELECT l.current_revision_id INTO v_previous FROM public.field_loads l WHERE l.id=p_load_id;
  v_closed_link:=EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id=lj.job_id
    WHERE lj.load_id=p_load_id AND j.status IN ('completed','invoiced'));
  -- Luna r1 #1: a closed job that sprayed this tank's carryover (in correction by now) needs convertible units too.
  v_closed_chain:=EXISTS(SELECT 1 FROM (WITH RECURSIVE down AS (
        SELECT l.id FROM public.field_loads l WHERE l.carried_in_from_load_id=p_load_id AND l.carried_in_gallons>0
        UNION SELECT l.id FROM public.field_loads l JOIN down d ON l.carried_in_from_load_id=d.id AND l.carried_in_gallons>0)
      SELECT r.job_id FROM down JOIN public.job_applied_record_segments s ON s.load_id=down.id AND s.applied_acres>0
        JOIN public.job_applied_record_fields f ON f.id=s.record_field_id JOIN public.job_applied_records r ON r.id=f.application_record_id
       WHERE r.review_decision IS DISTINCT FROM 'removed') filed
    JOIN public.jobs j ON j.id=filed.job_id WHERE j.status IN ('completed','invoiced'));
  v_result:=public._field_load_create_revision(p_load_id,p_expected_revision_id,'correct',p_reason,p_inputs,v_actor);
  -- A closed job's tank may not take an input with no stock conversion: the live stock writer would hand back stock
  -- that was sprayed, and Finish could not file it. Raising here rolls the whole correction back, stock included.
  -- Its own tank as close checks it (the grower's product draws no stock); a tank whose carryover a closed job sprayed,
  -- every source, as close checks carried mix (Sol r1).
  IF v_closed_link AND EXISTS (SELECT 1 FROM public.field_loads l JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id
        WHERE l.id=p_load_id AND i.stock_amount IS NULL AND i.input_amount>0 AND NOT COALESCE(i.source_customer_supplied,false))
     -- Sol r5: the grower's product draws no stock, but its actual is read in the stock unit, so it must convert too.
     OR v_closed_link AND EXISTS (SELECT 1 FROM public.field_loads l JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id
        JOIN public.products p ON p.id=i.product_id
        WHERE l.id=p_load_id AND i.input_amount>0 AND COALESCE(i.source_customer_supplied,false)
          AND public._field_load_convert_to_stock(1,i.input_unit,p.inventory_unit,p.product_form::text) IS NULL)
     OR v_closed_chain AND public._field_work_carried_unconverted(p_load_id) THEN
    RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_UNIT: Enter each product in a unit that converts to its stock unit.';
  END IF;
  -- Sol r2, r3: one product is one spray-record line, so every source of it on every tank a closed job's pass sprayed
  -- (the grower's too) must convert into that line, or Finish could not file it after the tank fix committed. Checked
  -- by building the lines Finish would file for each such pass.
  IF (v_closed_link OR v_closed_chain) AND EXISTS (
      SELECT 1 FROM (WITH RECURSIVE down AS (
            SELECT p_load_id AS id
            UNION SELECT l.id FROM public.field_loads l JOIN down d ON l.carried_in_from_load_id=d.id AND l.carried_in_gallons>0)
          SELECT DISTINCT r.id FROM down JOIN public.job_applied_record_segments s ON s.load_id=down.id AND s.applied_acres>0
            JOIN public.job_applied_record_fields f ON f.id=s.record_field_id JOIN public.job_applied_records r ON r.id=f.application_record_id
            JOIN public.jobs j ON j.id=r.job_id
           WHERE r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0 AND j.status IN ('completed','invoiced')
             AND r.carrier_rate_gpa>0) ps
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(public._field_work_pass_products(ps.id),'[]'::jsonb)) e
     WHERE jsonb_typeof(e->'quantity') IS DISTINCT FROM 'number') THEN
    RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_UNIT: Enter each product''s sources in units that convert to one another.';
  END IF;
  -- Finish follows a sprayed tank through 100 corrections (_field_work_history_too_long). Past that it could not file the pass, and
  -- the check below would read an older mix. Saving the pass again starts it from the tank as it is now.
  IF (v_closed_link OR v_closed_chain) AND EXISTS (
      SELECT 1 FROM (WITH RECURSIVE down AS (
            SELECT p_load_id AS id
            UNION SELECT l.id FROM public.field_loads l JOIN down d ON l.carried_in_from_load_id=d.id AND l.carried_in_gallons>0)
          SELECT DISTINCT r.job_id FROM down JOIN public.job_applied_record_segments s ON s.load_id=down.id AND s.applied_acres>0
            JOIN public.job_applied_record_fields f ON f.id=s.record_field_id JOIN public.job_applied_records r ON r.id=f.application_record_id
            JOIN public.jobs j ON j.id=r.job_id
           WHERE r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0 AND j.status IN ('completed','invoiced')) t
       WHERE public._field_work_history_too_long(t.job_id)) THEN
    RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_LIMIT: A completed job sprayed a tank that has 100 corrections or carried-in tanks behind it. Save that pass again on the tank''s current mix, then correct this one. Nothing was saved.';
  END IF;
  -- Finish refuses a pass that sprayed acres from a tank with no product in it or carried into it (_field_job_file_records).
  -- The same test here, on this tank and every tank its leftover went into, so a fix that cannot be filed is refused whole.
  IF (v_closed_link OR v_closed_chain) AND EXISTS (
      SELECT 1 FROM (WITH RECURSIVE down AS (
            SELECT p_load_id AS id
            UNION SELECT l.id FROM public.field_loads l JOIN down d ON l.carried_in_from_load_id=d.id AND l.carried_in_gallons>0)
          SELECT DISTINCT s.sprayed_revision_id,l.carried_in_from_load_id,l.carried_in_gallons
            FROM down JOIN public.field_loads l ON l.id=down.id
            JOIN public.job_applied_record_segments s ON s.load_id=l.id AND s.applied_acres>0
            JOIN public.job_applied_record_fields f ON f.id=s.record_field_id JOIN public.job_applied_records r ON r.id=f.application_record_id
            JOIN public.jobs j ON j.id=r.job_id
           WHERE r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0 AND j.status IN ('completed','invoiced')) t
       WHERE NOT EXISTS (SELECT 1 FROM public.field_load_inputs i
                          WHERE i.revision_id=public._field_work_effective_revision(t.sprayed_revision_id) AND i.input_amount>0)
         AND NOT (t.carried_in_from_load_id IS NOT NULL AND t.carried_in_gallons>0
                  AND EXISTS (SELECT 1 FROM jsonb_to_recordset(public._field_load_carried_mix(t.carried_in_from_load_id,t.carried_in_gallons))
                                AS c(amount numeric) WHERE c.amount>0))) THEN
    RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_EMPTY: A completed job sprayed acres from this tank or its leftover, so it must keep at least one product. Remove that pass, or enter the product on the tank that held it and move the pass there, then correct this one. Nothing was saved.';
  END IF;
  -- The recorded leftover follows the fix when a closed job used the tank, or when its leftover was already carried into
  -- another tank (no gauge writer can re-record a carry with a tank behind it; Sol r1).
  IF v_closed_link OR EXISTS (SELECT 1 FROM public.field_loads d WHERE d.carried_in_from_load_id=p_load_id AND d.carried_in_gallons>0) THEN
    UPDATE public.field_loads SET leftover_recorded_revision_id=current_revision_id
     WHERE id=p_load_id AND leftover_disposition IS NOT NULL AND leftover_recorded_revision_id IS NOT DISTINCT FROM v_previous;
    v_result:=public._field_load_public_json(p_load_id);
  END IF;
  PERFORM public.save_idempotency(p_idempotency_key,'correct_field_load',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'correct_field_load',v_fp);
  RETURN v_result;
END;
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- B3. "Usage changed". Start and Finish of a correction keep the acres on each field. The list now ends with what each payer is
--     billed from, read from the bill's own calculation, so a change that moves money between payers is a change too.
-- ---------------------------------------------------------------------------------------------------------------

-- The acres sprayed on each field, then one billed_from entry: the first spray day (prices follow it) and, for each payer, the acres
-- they pay for (product and application apart) and their quantity of each product that is not the grower's own. Acres are kept to
-- 12 decimals, finer than any split Field Setup can store, because a cent can turn on them.
CREATE OR REPLACE FUNCTION public._field_job_field_acres(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH bill AS MATERIALIZED (SELECT public._field_job_invoice_lines(p_job_id) AS calc)
  SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.field_id, a.extra_payer_id), '[]'::jsonb)
         || jsonb_build_array(jsonb_build_object('billed_from', jsonb_build_object(
           'first_spray_day', public._field_job_first_spray_day(p_job_id),
           'payers', COALESCE((SELECT jsonb_agg(jsonb_build_object('customer_id', p.customer_id, 'product_acres', p.product_acres,
               'application_acres', p.application_acres, 'products', COALESCE((
                 SELECT jsonb_agg(jsonb_build_object('product_id', l->'product_id', 'quantity', l->'quantity') ORDER BY l->>'product_id')
                   FROM bill, jsonb_array_elements(bill.calc->'payers') y, jsonb_array_elements(y->'lines') l
                  WHERE y->>'customer_id' = p.customer_id::text AND l->>'kind' = 'product' AND NOT (l->>'customer_supplied')::boolean), '[]'::jsonb))
               ORDER BY p.customer_id)
             FROM (SELECT o.customer_id, round(sum(o.acres * o.product_share), 12) AS product_acres,
                          round(sum(o.acres * o.application_share), 12) AS application_acres
                     FROM public._field_job_pass_payers(p_job_id) o GROUP BY o.customer_id) p), '[]'::jsonb))))
    FROM (SELECT f.field_id, CASE WHEN f.extra_field THEN f.extra_added_under_customer_id END AS extra_payer_id, sum(f.applied_acres) AS acres
            FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
           WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
           GROUP BY 1, 2) a
$function$;

-- Body of 20270502230000; billed_from is compared only when both lists carry it, so a correction opened before this file compares
-- as it did.
CREATE OR REPLACE FUNCTION public._field_job_billable_changed(p_before jsonb, p_after jsonb, p_acres_before jsonb, p_acres_after jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT p_after IS NOT NULL AND p_acres_after IS NOT NULL AND (
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id',e->'product_id','billable',e->'billable',
         'free',CASE WHEN k.recorded THEN e->'zero_price_confirmed' END) ORDER BY e->>'product_id'),'[]'::jsonb)
       FROM jsonb_array_elements(COALESCE(p_before,'[]'::jsonb)) e)
    IS DISTINCT FROM
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id',e->'product_id','billable',e->'billable',
         'free',CASE WHEN k.recorded THEN e->'zero_price_confirmed' END) ORDER BY e->>'product_id'),'[]'::jsonb)
       FROM jsonb_array_elements(p_after) e)
    OR
    (SELECT COALESCE(jsonb_agg(x.e ORDER BY x.o),'[]'::jsonb)
       FROM jsonb_array_elements(COALESCE(p_acres_before,'[]'::jsonb)) WITH ORDINALITY x(e,o) WHERE k.paid OR NOT x.e ? 'billed_from')
    IS DISTINCT FROM
    (SELECT COALESCE(jsonb_agg(x.e ORDER BY x.o),'[]'::jsonb)
       FROM jsonb_array_elements(p_acres_after) WITH ORDINALITY x(e,o) WHERE k.paid OR NOT x.e ? 'billed_from'))
    FROM (SELECT NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_before,'[]'::jsonb) || COALESCE(p_after,'[]'::jsonb)) b
                              WHERE NOT b ? 'zero_price_confirmed') AS recorded,
                 p_acres_before @> '[{"billed_from":{}}]'::jsonb AND p_acres_after @> '[{"billed_from":{}}]'::jsonb AS paid) k
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- B4. Closed acres. A closure of exactly the acres left that a field's latest pass reports now keeps that report, so saving the pass
--     again with the same report does not open them. Only the field's newest closure ever counts. One with no report kept (closed
--     before this file, with no pass on the field, or with other acres than reported) must be newer than the pass's last save, as
--     before.
-- ---------------------------------------------------------------------------------------------------------------
ALTER TABLE public.field_job_acre_closures
  ADD COLUMN settled_report jsonb,
  ADD CONSTRAINT field_job_acre_closures_settled_report_check CHECK (settled_report IS NULL OR jsonb_typeof(settled_report) = 'object');
COMMENT ON COLUMN public.field_job_acre_closures.settled_report IS
  'The report these acres settle, the field''s latest pass then: record_id, applied_acres, acres_left. NULL: no pass then, other acres than it reported left, or closed before this was kept.';

-- Each field's latest kept pass and what it reports, in the order close has always used.
CREATE FUNCTION public._field_work_latest_reports(p_job_id uuid)
RETURNS TABLE(field_id uuid, acres_left numeric, saved_at timestamptz, report jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT DISTINCT ON (f.field_id) f.field_id, COALESCE(f.acres_left, 0), r.updated_at,
         jsonb_build_object('record_id', r.id, 'applied_acres', COALESCE(f.applied_acres, 0), 'acres_left', COALESCE(f.acres_left, 0))
    FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
   WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.field_id IS NOT NULL
   ORDER BY f.field_id, r.start_at DESC NULLS LAST, r.id DESC
$function$;
REVOKE ALL ON FUNCTION public._field_work_latest_reports(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- True while a field's latest pass reports more acres left than the field's newest closure settles. The one test for the job
-- screen's list and for close.
CREATE FUNCTION public._field_work_acres_open(p_job_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public._field_work_latest_reports(p_job_id) latest
     WHERE latest.acres_left > COALESCE((SELECT CASE WHEN c.settled_report = latest.report
         OR (c.settled_report IS NULL AND c.closed_at > latest.saved_at) THEN c.acres_closed END
       FROM public.field_job_acre_closures c WHERE c.job_id = p_job_id AND c.field_id = latest.field_id
       ORDER BY c.closed_at DESC, c.id DESC LIMIT 1), 0))
$function$;
REVOKE ALL ON FUNCTION public._field_work_acres_open(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Body of 20270417120000; the closure also keeps the report it settles, and a report that changed while this waited is refused.
CREATE OR REPLACE FUNCTION public.close_field_remaining_acres(
  p_job_id uuid,p_field_id uuid,p_acres numeric,p_reason text,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb; v_id uuid; v_seen jsonb; v_report jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before closing remaining acres.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can close reported acres.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF p_acres IS NULL OR p_acres<0 OR p_acres::text IN ('NaN','Infinity','-Infinity') OR NULLIF(btrim(p_reason),'') IS NULL THEN
    RAISE EXCEPTION 'FIELD_WORK_CLOSURE_INVALID: Enter finite non-negative acres and a reason.';
  END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  -- Astra r3 #13: field scope is checked only under the job lock below, after the receipt, so a retry of a committed
  -- closure returns its receipt even if the field left the scope meanwhile.
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id,'field_id',p_field_id,'acres',p_acres,'reason',p_reason));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'close_field_remaining_acres',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  SELECT latest.report INTO v_seen FROM public._field_work_latest_reports(p_job_id) latest WHERE latest.field_id=p_field_id;
  PERFORM 1 FROM public.jobs WHERE id=p_job_id FOR NO KEY UPDATE;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'close_field_remaining_acres',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  v_replay:=public._field_work_receipt(p_idempotency_key,'close_field_remaining_acres',v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,true);
  -- Luna r19 HIGH: the office role is re-checked after the lock wait.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can close reported acres.'; END IF;
  -- Check scope under the job lock: a plan edit may have removed the field while we waited. Astra r3 #12: any field
  -- with an active pass is in scope, as close checks its reported acres even after it left the plan.
  IF NOT EXISTS(SELECT 1 FROM public.job_fields WHERE job_id=p_job_id AND field_id=p_field_id)
    AND NOT EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      WHERE r.job_id=p_job_id AND f.field_id=p_field_id AND r.review_decision IS DISTINCT FROM 'removed') THEN
    RAISE EXCEPTION 'FIELD_WORK_CLOSURE_FIELD: This field is not in the job close scope.';
  END IF;
  -- A closure settles unsprayed planned acres or the latest reported acres left; it may not exceed both (Astra r2:
  -- planned acres less the field's active sprayed acres, not the whole plan).
  IF p_acres>GREATEST(COALESCE(public._field_work_planned_acres(p_job_id,p_field_id),0)
      -COALESCE((SELECT sum(rf.applied_acres) FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
        WHERE r.job_id=p_job_id AND rf.field_id=p_field_id AND r.review_decision IS DISTINCT FROM 'removed'),0),
      COALESCE((SELECT rf.acres_left FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
        WHERE r.job_id=p_job_id AND rf.field_id=p_field_id AND r.review_decision IS DISTINCT FROM 'removed'
        ORDER BY r.start_at DESC NULLS LAST,r.id DESC LIMIT 1),0)) THEN
    RAISE EXCEPTION 'FIELD_WORK_CLOSURE_TOO_LARGE: Closed acres cannot exceed the field''s planned or reported remaining acres.';
  END IF;
  -- As save_field_work_pass refuses when acres were closed while it waited: the office typed its acres against the earlier report.
  SELECT latest.report INTO v_report FROM public._field_work_latest_reports(p_job_id) latest WHERE latest.field_id=p_field_id;
  IF v_report IS DISTINCT FROM v_seen THEN
    RAISE EXCEPTION 'FIELD_WORK_CLOSURE_CHANGED: A pass on this field was just saved. Look at its acres left, then close them again.';
  END IF;
  -- Luna r17 MED 10: stamp after the locks, so a pass edit that committed while this waited sorts before the closure.
  INSERT INTO public.field_job_acre_closures(job_id,field_id,acres_closed,reason,closed_by,closed_at,settled_report)
    VALUES(p_job_id,p_field_id,p_acres,btrim(p_reason),v_actor,clock_timestamp(),
      CASE WHEN (v_report->>'acres_left')::numeric=p_acres THEN v_report END) RETURNING id INTO v_id;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'field_id',p_field_id,'closure_id',v_id,'acres_closed',p_acres);
  PERFORM public.save_idempotency(p_idempotency_key,'close_field_remaining_acres',v_result);
  INSERT INTO public.field_work_pass_receipts(actor_id,idempotency_key,operation,fingerprint,result)
    VALUES (v_actor,p_idempotency_key,'close_field_remaining_acres',v_fp,v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'close_field_remaining_acres',v_fp);
  RETURN v_result;
END;
$function$;

-- Body of 20270502010000; the acres-left check reads the shared test.
CREATE OR REPLACE FUNCTION public._field_job_close_checks(p_job_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_active_total numeric;
BEGIN
  -- Every planned field needs a kept/active pass, unless an office closure accounts for all planned acres.
  IF EXISTS (
    SELECT 1 FROM public.job_fields jf WHERE jf.job_id=p_job_id
      -- Sol r3: a pass corrected to zero acres does not account for its field; it needs sprayed acres or a closure.
      AND NOT EXISTS (SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
                       WHERE r.job_id=p_job_id AND f.field_id=jf.field_id AND r.review_decision IS DISTINCT FROM 'removed'
                         AND f.applied_acres>0)
      AND COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=p_job_id AND c.field_id=jf.field_id
                     ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0)<public._field_work_planned_acres(jf.job_id,jf.field_id)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_MISSING_FIELD: Every planned field needs a pass or a full-acre closure.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
     WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed'
       AND f.field_id IS NOT NULL AND f.extra_field
       AND NOT EXISTS (SELECT 1 FROM public.job_applied_records r2 JOIN public.job_applied_record_fields f2 ON f2.application_record_id=r2.id
                        WHERE r2.job_id=p_job_id AND f2.field_id=f.field_id AND r2.review_decision IS DISTINCT FROM 'removed')
  ) THEN RAISE EXCEPTION 'FIELD_JOB_CLOSE_MISSING_FIELD: Every named extra field needs an active pass.'; END IF;
  IF public._field_work_acres_open(p_job_id) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_ACRES_LEFT: Reported acres remain open. Close the remaining acres first.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
        AND (f.field_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.job_applied_record_segments s WHERE s.record_field_id=f.id))) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_SEGMENTS_REQUIRED: Every positive-acre pass needs a field and at least one load segment.';
  END IF;
  IF public._field_work_history_too_long(p_job_id) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_HISTORY_TOO_LONG: A sprayed tank has more than 100 carried-in tanks or corrections behind it, so its dose cannot be filed yet.';
  END IF;
  -- Sol r16 HIGH 2: an unreviewed possible duplicate (same field and date, both with acres) would file its acres twice.
  IF EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
          JOIN public.job_applied_records o ON o.job_id=r.job_id AND o.id<>r.id AND o.review_decision IS DISTINCT FROM 'removed'
          JOIN public.job_applied_record_fields ofl ON ofl.application_record_id=o.id AND ofl.field_id=f.field_id
        WHERE r.job_id=p_job_id AND r.review_decision IS NULL AND f.applied_acres>0 AND ofl.applied_acres>0
          AND COALESCE(o.spray_date,o.application_date)=COALESCE(r.spray_date,r.application_date)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_DUPLICATE: A pass may duplicate another on the same field and date. Keep or remove it first.';
  END IF;
  -- Codex App P2: with no carrier rate, chemical carried in from the previous tank cannot be dosed; refuse instead of omitting it.
  IF EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id JOIN public.field_loads l ON l.id=s.load_id
        WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0 AND COALESCE(r.carrier_rate_gpa,0)<=0
          AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_CARRIER_RATE_REQUIRED: A pass sprayed a tank with carried-in mix but has no carrier rate. Set the job carrier rate, then re-save that pass.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id JOIN public.field_loads l ON l.id=s.load_id
        WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0
          AND public._field_work_carried_unconverted(l.carried_in_from_load_id)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_CARRIED_UNIT: A pass sprayed carried-in mix holding a product with no stock-unit conversion. Correct that load first.';
  END IF;
  -- Astra r2 #3 / Taha review LOW 3 / Luna r19 MED: every load on the job, sprayed or not; customer-supplied draws no stock.
  IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id
        JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id
      WHERE lj.job_id=p_job_id AND i.stock_amount IS NULL AND i.input_amount>0 AND NOT COALESCE(i.source_customer_supplied,false)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_STOCK_UNIT: A load on this job holds a product with no stock-unit conversion, so no stock was taken. Correct that load first.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
        WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND public._field_work_load_has_add(s.load_id)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_MID_TANK_ADD: A pass sprayed a load that had product added mid-tank. Closing such a job is not supported yet.';
  END IF;
  IF public._field_work_dose_unmeasured(p_job_id) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_MEASURED_DOSE_REQUIRED: Every pass needs a carrier rate and every load it sprayed needs its tank gallons. Set the job carrier rate and re-save the pass, or correct the load.';
  END IF;
  IF public._field_work_load_overdrawn(p_job_id) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_LEFTOVER_TOO_LARGE: A tank this job sprayed or carried from has more gallons sprayed plus leftover than it held, or a pass with no carrier rate. Correct the pass acres, rate or leftover.';
  END IF;
  -- Sol r8 HIGH 4 (Mason "Block close until filing undone"): a filed blend ticket is already a legal record for this job.
  IF EXISTS(SELECT 1 FROM public.application_records ar JOIN public.blend_tickets bt ON bt.id=ar.source_id
        WHERE ar.source_type='blend_ticket' AND bt.job_id=p_job_id) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_TICKET_FILED: This job''s blend ticket is already filed as a spray record. Undo that filing before closing.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id
      WHERE lj.job_id=p_job_id AND (l.leftover_disposition IS NULL OR l.leftover_recorded_revision_id IS DISTINCT FROM l.current_revision_id)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_LEFTOVER_REQUIRED: Record a leftover disposition for every current load mix.';
  END IF;
  SELECT COALESCE(sum(f.applied_acres),0) INTO v_active_total FROM public.job_applied_records r
    JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
   WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed';
  IF v_active_total<=0 THEN RAISE EXCEPTION 'FIELD_JOB_CLOSE_ZERO_ACRES: A job with zero sprayed acres must use the unsprayed end action.'; END IF;
  -- Label maximum (Mason, 2026-12-21, option B): a warning, never a block. Passes over a size's label maximum show in
  -- get_field_job_usage (label_over, LABEL_RATE_OVER) with an optional office note; a hard gate is a named follow-up.
END;
$function$;

-- Body of 20270418030000; the acres-left blocker reads the shared test.
CREATE OR REPLACE FUNCTION public.get_field_job_work(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in to view field work.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  SELECT jsonb_build_object(
    'job_id',v_job.id,'job_number',v_job.job_number,'status',v_job.status,
    'ready_for_review',(v_job.status='in_progress' AND v_job.field_work_done_at IS NOT NULL),
    'field_work_done_at',v_job.field_work_done_at,
    'planned_acres',COALESCE((SELECT sum(public._field_work_planned_acres(jf.job_id,jf.field_id)) FROM public.job_fields jf WHERE jf.job_id=v_job.id),0),
    'applied_acres',COALESCE((SELECT sum(f.applied_acres) FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
       WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed'),0),
    'fields',COALESCE((SELECT jsonb_agg(jsonb_build_object('field_id',x.field_id,'field_name',x.field_name,
      'planned_acres',x.planned_acres,'sprayed_acres',x.sprayed_acres,'closed_acres',x.closed_acres,
      'acres_left',greatest(0,x.planned_acres-x.sprayed_acres-x.closed_acres),'reported_acres_left',x.reported_left,
      'state',x.state,'rup_prompts',x.rup_prompts)
      ORDER BY x.field_name) FROM (
      -- Astra r2: an unplanned extra has no planned acres; the catalog acreage would show acres left that were never planned.
      -- 20270418030000: the field's active restricted-use questions for its state, so a crew can answer them on the first
      -- pass (the prompt table is admin-read only).
      SELECT scope.field_id,f.field_name,f.state,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('prompt_id',rp.id,'field_key',rp.field_key,'label',rp.label) ORDER BY rp.sort_order,rp.field_key)
          FROM public.restricted_use_state_prompts rp WHERE rp.is_active AND rp.state=f.state),'[]'::jsonb) AS rup_prompts,
        CASE WHEN jf.field_id IS NULL THEN 0
          ELSE COALESCE(jf.acres_to_treat,f.override_acres,f.measured_acres,f.total_acres,0) END AS planned_acres,
        COALESCE((SELECT sum(rf.applied_acres) FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
          WHERE r.job_id=v_job.id AND rf.field_id=scope.field_id AND r.review_decision IS DISTINCT FROM 'removed'),0) AS sprayed_acres,
        COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=v_job.id AND c.field_id=scope.field_id
          ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0) AS closed_acres,
        COALESCE((SELECT rf.acres_left FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
          WHERE r.job_id=v_job.id AND rf.field_id=scope.field_id AND r.review_decision IS DISTINCT FROM 'removed'
          ORDER BY r.start_at DESC NULLS LAST,r.id DESC LIMIT 1),0) AS reported_left
       FROM (SELECT jf.field_id FROM public.job_fields jf WHERE jf.job_id=v_job.id UNION
             SELECT DISTINCT f.field_id FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
              -- Astra r3 #12: any field with an active pass, so a field that left the plan still shows its reported acres.
              WHERE r.job_id=v_job.id AND f.field_id IS NOT NULL AND r.review_decision IS DISTINCT FROM 'removed') scope
       JOIN public.fields f ON f.id=scope.field_id LEFT JOIN public.job_fields jf ON jf.job_id=v_job.id AND jf.field_id=scope.field_id
    ) x),'[]'::jsonb),
    'passes',COALESCE((SELECT jsonb_agg(jsonb_build_object('record_id',r.id,'applicator_id',r.applicator_id,'vehicle_id',r.vehicle_id,
      'application_date',r.application_date,'spray_date',COALESCE(r.spray_date,r.application_date),'start_at',r.start_at,'end_at',r.end_at,
      'entry_source',r.entry_source,'entry_version',r.entry_version,'review_decision',r.review_decision,'review_reason',r.review_reason,
      'notes',r.notes,'created_by',r.created_by,'applied_acres',r.applied_acres,'carrier_rate_gpa',r.carrier_rate_gpa,
      -- Same shape save_field_work_pass takes, so an edit can send these back unchanged (it replaces them).
      'start_weather',jsonb_build_object('time',r.start_weather_time,'temp_f',r.start_temp_f,'wind_direction',r.start_wind_direction,
        'wind_mph',r.start_wind_mph,'humidity_pct',r.start_humidity_pct,'source',r.start_weather_source),
      'end_weather',jsonb_build_object('time',r.end_weather_time,'temp_f',r.end_temp_f,'wind_direction',r.end_wind_direction,
        'wind_mph',r.end_wind_mph,'humidity_pct',r.end_humidity_pct,'source',r.end_weather_source),
      'beginning_tach',r.beginning_tach,'end_tach',r.end_tach,
      'crew_member_ids',COALESCE((SELECT jsonb_agg(c.member_id ORDER BY c.member_id) FROM public.job_applied_record_crew c
        WHERE c.application_record_id=r.id),'[]'::jsonb),
      'duplicate',
      r.review_decision IS NULL AND
      EXISTS(SELECT 1 FROM public.job_applied_records other JOIN public.job_applied_record_fields ofl ON ofl.application_record_id=other.id
        JOIN public.job_applied_record_fields thisf ON thisf.application_record_id=r.id
        -- Sol r16 HIGH 2 / Luna r17 HIGH 1: an undecided pass stays flagged while a live pass shares its field and date;
        -- keeping the other pass does not clear this one. Same rule close applies.
        WHERE other.job_id=v_job.id AND other.id<>r.id AND other.review_decision IS DISTINCT FROM 'removed'
          AND thisf.applied_acres>0 AND ofl.applied_acres>0 AND ofl.field_id=thisf.field_id
          AND COALESCE(other.spray_date,other.application_date)=COALESCE(r.spray_date,r.application_date)),
      'field',jsonb_build_object('field_id',f.field_id,'extra_field',f.extra_field,'extra_field_note',f.extra_field_note,
        'extra_added_under_customer_id',f.extra_added_under_customer_id,'acres_left',f.acres_left,'resume_note',f.resume_note,
        'rup_values',f.rup_values,'field_name',fld.field_name,
        'rup_prompts',COALESCE((SELECT jsonb_agg(jsonb_build_object('prompt_id',p.id,'field_key',p.field_key,'label',p.label)
          ORDER BY p.sort_order,p.field_key) FROM public.restricted_use_state_prompts p WHERE p.state=fld.state AND p.is_active),'[]'::jsonb)),
      'segments',COALESCE((SELECT jsonb_agg(jsonb_build_object('segment_id',s.id,'load_id',s.load_id,
        'sprayed_revision_id',s.sprayed_revision_id,'applied_acres',s.applied_acres,'current_revision_id',l.current_revision_id,
        'changed',s.sprayed_revision_id IS DISTINCT FROM l.current_revision_id)
        ORDER BY s.created_at,s.id) FROM public.job_applied_record_segments s JOIN public.field_loads l ON l.id=s.load_id
          WHERE s.record_field_id=f.id),'[]'::jsonb)) ORDER BY r.start_at,r.id)
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      LEFT JOIN public.fields fld ON fld.id=f.field_id WHERE r.job_id=v_job.id),'[]'::jsonb),
    -- Astra r2 LOW: a closed job shows no open-job close blockers.
    'close_blockers',CASE WHEN v_job.status IN ('completed','invoiced') THEN '[]'::jsonb ELSE COALESCE((SELECT jsonb_agg(msg) FROM (VALUES
      (CASE WHEN COALESCE((SELECT sum(f.applied_acres) FROM public.job_applied_records r
        JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed'),0)<=0
        THEN 'There are no active sprayed acres. Use Ended unsprayed to finish the job.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_fields jf WHERE jf.job_id=v_job.id AND NOT EXISTS(
        SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
         WHERE r.job_id=v_job.id AND f.field_id=jf.field_id AND r.review_decision IS DISTINCT FROM 'removed')
        AND COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=v_job.id AND c.field_id=jf.field_id ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0)<public._field_work_planned_acres(jf.job_id,jf.field_id))
        THEN 'A planned field needs a pass or a full-acre closure.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id WHERE lj.job_id=v_job.id
        AND (l.leftover_disposition IS NULL OR l.leftover_recorded_revision_id IS DISTINCT FROM l.current_revision_id)) THEN 'A load needs a current leftover disposition.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id JOIN public.field_loads l ON l.id=s.load_id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0 AND COALESCE(r.carrier_rate_gpa,0)<=0
          AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0)
        THEN 'A pass with carried-in mix needs a carrier rate: set the job rate, then re-save the pass.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed'
          AND r.applied_acres>0 AND EXISTS(SELECT 1 FROM jsonb_array_elements(public._field_work_pass_products(r.id)) e
        WHERE jsonb_typeof(e->'quantity') IS DISTINCT FROM 'number' OR jsonb_typeof(e->'rate_per_acre') IS DISTINCT FROM 'number'))
        THEN 'A product on a pass has no rate: set the job carrier rate and re-save the pass, or correct the load.' END),
      -- Luna r22 MED 6: mirror close's FIELD_JOB_CLOSE_RUP_PRODUCT check.
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(f.rup_values,'[]'::jsonb)) e WHERE NULLIF(e->>'product_id','') IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(public._field_work_pass_products(r.id)) pr WHERE pr->>'product_id'=e->>'product_id')))
        THEN 'A pass has a restricted-use answer for a product it did not spray: correct that pass first.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id JOIN public.field_loads l ON l.id=s.load_id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0
          AND public._field_work_carried_unconverted(l.carried_in_from_load_id))
        THEN 'Carried-in mix holds a product with no stock-unit conversion: correct that load first.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id
          JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id
        WHERE lj.job_id=v_job.id AND i.stock_amount IS NULL AND i.input_amount>0 AND NOT COALESCE(i.source_customer_supplied,false))
        THEN 'A load holds a product with no stock-unit conversion, so no stock was taken: correct that load first.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND public._field_work_load_has_add(s.load_id))
        THEN 'A pass sprayed a load that had product added mid-tank: closing such a job is not supported yet.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
          JOIN public.job_applied_records o ON o.job_id=r.job_id AND o.id<>r.id AND o.review_decision IS DISTINCT FROM 'removed'
          JOIN public.job_applied_record_fields ofl ON ofl.application_record_id=o.id AND ofl.field_id=f.field_id
        WHERE r.job_id=v_job.id AND r.review_decision IS NULL AND f.applied_acres>0 AND ofl.applied_acres>0
          AND COALESCE(o.spray_date,o.application_date)=COALESCE(r.spray_date,r.application_date))
        THEN 'A pass may duplicate another on the same field and date: keep or remove it first.' END),
      (CASE WHEN public._field_work_history_too_long(v_job.id)
        THEN 'A sprayed tank has more than 100 carried-in tanks or corrections behind it, so its dose cannot be filed yet.' END),
      (CASE WHEN public._field_work_dose_unmeasured(v_job.id)
        THEN 'Every pass needs a carrier rate and every load it sprayed needs its tank gallons: set the job carrier rate and re-save the pass, or correct the load.' END),
      (CASE WHEN public._field_work_load_overdrawn(v_job.id)
        THEN 'A tank this job sprayed or carried from has more gallons sprayed plus leftover than it held, or a pass with no carrier rate: correct the pass acres, rate or leftover.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.application_records ar JOIN public.blend_tickets bt ON bt.id=ar.source_id
          WHERE ar.source_type='blend_ticket' AND bt.job_id=v_job.id)
        THEN 'The blend ticket is already filed as a spray record: undo that filing before closing.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND (f.field_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.job_applied_record_segments s WHERE s.record_field_id=f.id)))
        THEN 'A positive-acre pass needs a field and a load segment.' END),
      (CASE WHEN public._field_work_acres_open(v_job.id)
        THEN 'Reported acres remain open.' END)) AS blockers(msg) WHERE msg IS NOT NULL),'[]'::jsonb) END
  ) INTO v_result;
  RETURN v_result;
END;
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- B5. The label comparison. Body of 20270502010000; a tank with no carrier rate or no gallons used to be left out, so nobody
--     was told it was not compared. It now stays in with no rate, which reads as "not compared", never as over. So does a product
--     carried in from a tank it was entered on in a unit that has no stock amount; when the part that can be compared is over on
--     its own, it is listed as over too.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._field_job_label_check(p_job_id uuid)
RETURNS TABLE(record_id uuid, product_id uuid, product_name text, rate numeric, max_rate numeric,
  max_rate_unit text, comparable boolean, over boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH seg AS (
    SELECT r.id AS record_id, s.id AS segment_id,
           CASE WHEN r.carrier_rate_gpa > 0 AND l.finished_gallons + l.carried_in_gallons > 0
                THEN (l.finished_gallons + l.carried_in_gallons) / r.carrier_rate_gpa END AS tank_acres,
           s.sprayed_revision_id, l.carried_in_from_load_id, l.carried_in_gallons
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
      JOIN public.job_applied_record_segments s ON s.record_field_id = f.id JOIN public.field_loads l ON l.id = s.load_id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0 AND s.applied_acres > 0
  ), doses AS (
    SELECT seg.record_id, seg.segment_id, i.product_id, i.input_amount / seg.tank_acres AS dose, i.input_unit AS unit
      FROM seg JOIN public.field_load_inputs i ON i.revision_id = public._field_work_effective_revision(seg.sprayed_revision_id)
       AND i.input_amount > 0
    UNION ALL
    SELECT seg.record_id, seg.segment_id, c.product_id, c.amount / seg.tank_acres, c.unit
      FROM seg CROSS JOIN LATERAL jsonb_to_recordset(public._field_load_carried_mix(seg.carried_in_from_load_id, seg.carried_in_gallons))
        AS c(product_id uuid, amount numeric, unit text)
     WHERE seg.carried_in_from_load_id IS NOT NULL AND seg.carried_in_gallons > 0 AND c.amount > 0
    UNION ALL
    -- The mix leaves these out (_field_work_carried_unconverted names their tank at close).
    SELECT seg.record_id, seg.segment_id, i.product_id, NULL, i.input_unit
      FROM seg CROSS JOIN LATERAL (
        WITH RECURSIVE chain(load_id, depth) AS (
          SELECT seg.carried_in_from_load_id, 0
          UNION ALL
          SELECT up.carried_in_from_load_id, chain.depth + 1 FROM chain JOIN public.field_loads up ON up.id = chain.load_id
           WHERE up.carried_in_from_load_id IS NOT NULL AND up.carried_in_gallons > 0 AND chain.depth < 100)
        SELECT chain.load_id FROM chain) up JOIN public.field_loads l ON l.id = up.load_id
      JOIN public.field_load_inputs i ON i.revision_id = l.current_revision_id AND i.stock_amount IS NULL AND i.input_amount > 0
     WHERE seg.carried_in_from_load_id IS NOT NULL AND seg.carried_in_gallons > 0
  ), limits AS (
    SELECT p.id AS product_id, p.product_name, p.product_form::text AS product_form,
           CASE WHEN k.label_source IS NOT NULL THEN k.max_label_rate ELSE p.max_label_rate END AS max_label_rate,
           CASE WHEN k.label_source IS NOT NULL THEN k.max_label_rate_unit ELSE p.max_label_rate_unit END AS max_label_rate_unit
      FROM public.products p LEFT JOIN public.job_product_epa k ON k.job_id = p_job_id AND k.product_id = p.id
     WHERE p.id IN (SELECT doses.product_id FROM doses)
  ), per_segment AS (
    SELECT d.record_id, d.segment_id, d.product_id,
           -- Sol r1: a dotted unit ('fl. oz/acre') would not meet the catalog's 'fl oz' row, so dots are read as spaces.
           sum(public._field_load_convert_to_stock(d.dose, public._field_job_label_unit(d.unit, p.product_form),
             public._field_job_label_unit(p.max_label_rate_unit, p.product_form), p.product_form)) AS rate,
           bool_and(public._field_load_convert_to_stock(d.dose, public._field_job_label_unit(d.unit, p.product_form),
             public._field_job_label_unit(p.max_label_rate_unit, p.product_form), p.product_form) IS NOT NULL) AS comparable
      FROM doses d JOIN limits p ON p.product_id = d.product_id
     -- A stored maximum of zero is a maximum too (the label editor accepts it): any positive dose is over (Luna r1 #2).
     WHERE p.max_label_rate IS NOT NULL AND p.max_label_rate >= 0
     GROUP BY d.record_id, d.segment_id, d.product_id
  )
  SELECT ps.record_id, ps.product_id, p.product_name, max(ps.rate) FILTER (WHERE ps.comparable OR round(ps.rate, 10) > p.max_label_rate), p.max_label_rate, p.max_label_rate_unit,
         bool_and(ps.comparable), COALESCE(bool_or(round(ps.rate, 10) > p.max_label_rate), false)
    FROM per_segment ps JOIN limits p ON p.product_id = ps.product_id
   GROUP BY ps.record_id, ps.product_id, p.product_name, p.max_label_rate, p.max_label_rate_unit
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- B6. The lot save. Body of 20270502010000; the receipt of a save is returned only while the record is the one it was saved on.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_application_record_lots(
  p_application_record_id uuid,
  p_lots jsonb,
  p_performed_by uuid,
  p_expected_lots jsonb,
  p_idempotency_key text DEFAULT NULL,
  p_expected_record_version text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_current_lots jsonb;
  v_result jsonb;
  v_saved_at timestamptz;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: set_application_record_lots requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role required to set application record lots';
  END IF;

  PERFORM 1 FROM public.application_records
   WHERE id = p_application_record_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_NOT_FOUND: %', p_application_record_id;
  END IF;
  -- 2.5: the role is checked again after waiting for the record (Start and Finish hold it too), and held until the save.
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role required to set application record lots';
  END IF;

  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'p_application_record_id', p_application_record_id,
    'p_lots', p_lots, 'p_expected_lots', p_expected_lots, 'p_expected_record_version', p_expected_record_version));
  -- When the receipt was written, read once and before the check that can clear an expired one.
  SELECT k.created_at INTO v_saved_at FROM public.idempotency_keys k
   WHERE k.idempotency_key = p_idempotency_key AND k.operation = 'set_application_record_lots';
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'set_application_record_lots', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    -- A correction finished after this save filed the record again and cleared its lots (they are in its history), so "saved"
    -- would no longer be true: the editor reads the record again. A Finish the save itself waited for cannot be meant here,
    -- because the version check below refused that save.
    IF v_saved_at IS NULL OR EXISTS (SELECT 1 FROM public.application_record_history h
         WHERE h.application_record_id = p_application_record_id AND h.archived_at > v_saved_at) THEN
      RAISE EXCEPTION 'APPLICATION_RECORD_LOTS_STALE';
    END IF;
    RETURN v_replay->'result';
  END IF;

  -- 2.5: lots wait while the record is being corrected (checked under the record lock Start and Finish take). Finish copies the
  -- lots to history as the ones this record was filed with, so a lot typed mid-correction would go there under the wrong field.
  IF EXISTS (SELECT 1 FROM public.application_records WHERE id = p_application_record_id AND being_corrected) THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_BEING_CORRECTED: This spray record is being corrected. Finish the correction, then enter its lots.';
  END IF;

  -- 2.5: the record changed since the editor read it (a correction re-filed it, moved its field or acres, added or dropped a
  -- product), or the caller sent no version. Read under the record lock, so a Finish that was running has committed.
  IF p_expected_record_version IS DISTINCT FROM public._application_record_lots_version(p_application_record_id) THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_LOTS_STALE';
  END IF;

  -- Receipt reversal can clear the link without taking the application record lock.
  SELECT COALESCE(jsonb_object_agg(lot.id, lot.source_receiving_record_id), '{}'::jsonb)
    INTO v_current_lots
    FROM (
      SELECT id, source_receiving_record_id
        FROM public.application_record_lots
       WHERE application_record_id = p_application_record_id
       FOR UPDATE
    ) AS lot;
  IF p_expected_lots IS DISTINCT FROM v_current_lots THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_LOTS_STALE';
  END IF;

  v_result := public._set_application_record_lots_replay_impl_20261015(
    p_application_record_id, p_lots, p_performed_by, p_idempotency_key);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'set_application_record_lots', v_fingerprint);
  RETURN v_result;
END;
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- B7. Lot Trace. Body of 20270502010000; only the field names of a batch job's records are written differently.
-- ---------------------------------------------------------------------------------------------------------------

-- A field's name for a recall list: the name it was archived with (none for a live record), today's name after it when that
-- differs, and, when the customer has another field of either name, what Field Setup holds that tells this one apart. When fields
-- of one name are alike in all of that, each also gets its number in the order they were set up, which a later field never changes.
CREATE FUNCTION public._field_trace_name(p_field_id uuid, p_archived_name text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH n AS (
    SELECT NULLIF(btrim(p_archived_name), '') AS archived, f.id, f.customer_id, btrim(f.field_name) AS today
      FROM (SELECT p_field_id AS id) x LEFT JOIN public.fields f ON f.id = x.id
  ), alike AS (
    SELECT o.id, lower(btrim(o.field_name)) = lower(n.today) AS same_name,
           concat_ws(', ', NULLIF(btrim(o.legal_description), ''), 'FSA farm ' || NULLIF(btrim(o.fsa_farm_number), ''),
             'tract ' || NULLIF(btrim(o.fsa_tract_number), ''), 'field ' || NULLIF(btrim(o.fsa_field_number), ''),
             NULLIF(btrim(o.county), '') || ' County',
             trim_scale(COALESCE(o.override_acres, o.measured_acres, o.total_acres))::text || ' ac field') AS details,
           o.created_at
      FROM n JOIN public.fields o ON o.id = n.id
        OR (o.customer_id = n.customer_id AND lower(btrim(o.field_name)) IN (lower(n.today), lower(n.archived)))
  ), numbered AS (
    SELECT a.id, a.details, row_number() OVER w AS number, count(*) OVER (PARTITION BY a.same_name, a.details) AS same
      FROM alike a WINDOW w AS (PARTITION BY a.same_name, a.details ORDER BY a.created_at, a.id)
  )
  SELECT CASE WHEN n.id IS NULL THEN n.archived
              ELSE COALESCE(n.archived, n.today) || COALESCE(' (' || NULLIF(concat_ws('; ',
                CASE WHEN n.archived <> n.today THEN 'now ' || n.today END,
                CASE WHEN (SELECT count(*) FROM alike) > 1 THEN
                  (SELECT concat_ws(', ', COALESCE(NULLIF(m.details, ''), 'another field has this name'),
                     CASE WHEN m.same > 1 THEN 'no. ' || m.number || ' in setup order' END) FROM numbered m WHERE m.id = n.id) END), '') || ')', '') END
    FROM n
$function$;
REVOKE ALL ON FUNCTION public._field_trace_name(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_lot_application_trace(p_lot_number text)
 RETURNS TABLE(application_record_id uuid, record_number text, product_id uuid, product_name text, lot_number text, quantity_from_lot numeric, unit text, application_date date, customer_id uuid, customer_name text, applicator_id uuid, applicator_name text, field_names text, invoice_id uuid, source_receiving_record_id uuid, being_corrected boolean, lot_cleared boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role required';
  END IF;
  -- 2.5 (Mason, 2026-12-21): the search obeys the Lot Trace page switch, for live and archived records alike.
  IF NOT is_admin() AND EXISTS (SELECT 1 FROM profiles me WHERE me.id = auth.uid() AND 'lot-trace' = ANY (COALESCE(me.denied_pages, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: lot-trace' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    ar.id,
    ar.record_number,
    arl.product_id,
    p.product_name,
    arl.lot_number,
    arl.quantity_from_lot,
    arl.unit,
    ar.application_date,
    ar.customer_id,
    c.farm_name AS customer_name,
    ar.applicator_id,
    COALESCE(ar.applicator_name, pr.full_name) AS applicator_name, -- D1: prefer the completion-time snapshot (N2-7 #106b); profiles is the legacy fallback.
    -- prefer the per-field acres rows; fall back to the legacy single application_records.field_id
    -- so single-field / legacy records (and blend records with no blend_ticket_fields) still answer
    -- "which field received this lot" (Codex P2).
    -- A cleared lot shows the field its record was filed with then, from the archived copy, by the name it had
    -- when that copy was archived (a record keeps no name when it is filed). A batch job's record (job_applied_record_id) also tells
    -- same-named fields of one customer apart; other records read as before.
    COALESCE(
      CASE WHEN arl.lot_cleared THEN (SELECT string_agg(public._field_trace_name(o.field_id, o.field_name), ', ' ORDER BY o.sort_order)
         FROM jsonb_to_recordset(arl.old_fields) AS o(field_id uuid, field_name text, sort_order integer)) END,
      (SELECT string_agg(CASE WHEN ar.job_applied_record_id IS NULL THEN f.field_name ELSE public._field_trace_name(f.id, NULL) END, ', ' ORDER BY arf.sort_order)
         FROM application_record_fields arf
         JOIN fields f ON f.id = arf.field_id
        WHERE NOT arl.lot_cleared AND arf.application_record_id = ar.id),
      (SELECT f2.field_name FROM fields f2 WHERE f2.id = ar.field_id)
    ) AS field_names,
    -- Invoiced status — report "invoiced" ONLY when an ACTIVE invoice still exists.
    --   * Job-sourced records stamp application_records.invoice_id (transfer_job_to_invoice),
    --     but void_invoice flips invoices.status WITHOUT clearing ar.invoice_id — so returning
    --     ar.invoice_id raw would show Invoiced=Yes for a voided/cancelled/soft-deleted invoice
    --     on a recall trace. Filter it through invoices with the active predicate (Codex P2).
    --   * Blend-sourced records never stamp ar.invoice_id (create_invoice_from_blend_ticket
    --     links via invoices.blend_ticket_id), so fall back to the most recent ACTIVE blend
    --     invoice so a billed blend ticket isn't misreported as not-invoiced (Codex P2).
    COALESCE(
      (SELECT i.id FROM invoices i
         WHERE i.id = CASE WHEN cur.id IS NULL THEN ar.invoice_id ELSE cur.invoice_id END
           AND i.status NOT IN ('voided', 'cancelled')
           AND i.deleted_at IS NULL),
      CASE WHEN ar.source_type = 'blend_ticket' THEN (
        SELECT i.id FROM invoices i
        WHERE i.blend_ticket_id = ar.source_id
          AND i.status NOT IN ('voided', 'cancelled')
          AND i.deleted_at IS NULL
        ORDER BY i.created_at DESC
        LIMIT 1
      ) END
    ) AS invoice_id,
    arl.source_receiving_record_id,
    COALESCE(CASE WHEN arl.lot_cleared THEN cur.being_corrected ELSE ar.being_corrected END, false),
    arl.lot_cleared
  FROM (
    SELECT l.application_record_id, l.product_id, l.lot_number, l.quantity_from_lot, l.unit, l.source_receiving_record_id,
           false AS lot_cleared, NULL::jsonb AS old_record, NULL::jsonb AS old_fields
      FROM application_record_lots l
    UNION ALL
    -- Field 2.5: a lot a correction cleared from a pass's record, or that went with a removed pass. A recall search finds
    -- every field and customer the lot was ever filed with (the latest copy of each), marked, unless that pass's record
    -- carries the same lot of the product again for the same field and customer.
    (SELECT DISTINCT ON (h.record->>'job_applied_record_id', x.product_id, h.record->>'field_id', h.record->>'customer_id')
           h.application_record_id, x.product_id, x.lot_number, x.quantity_from_lot, x.unit,
           (SELECT rr.id FROM receiving_records rr WHERE rr.id = x.source_receiving_record_id), true, h.record, h.fields
      FROM application_record_history h
      CROSS JOIN LATERAL jsonb_to_recordset(h.lots) AS x(product_id uuid, lot_number text, quantity_from_lot numeric,
                                                         unit text, source_receiving_record_id uuid)
     WHERE lower(btrim(x.lot_number)) = lower(btrim(p_lot_number))
       AND NOT EXISTS (SELECT 1 FROM application_record_lots l2 JOIN application_records r2 ON r2.id = l2.application_record_id
                        WHERE r2.job_applied_record_id = (h.record->>'job_applied_record_id')::uuid
                          AND r2.field_id IS NOT DISTINCT FROM (h.record->>'field_id')::uuid
                          AND r2.customer_id IS NOT DISTINCT FROM (h.record->>'customer_id')::uuid
                          AND l2.product_id = x.product_id AND lower(btrim(l2.lot_number)) = lower(btrim(x.lot_number)))
     ORDER BY h.record->>'job_applied_record_id', x.product_id, h.record->>'field_id', h.record->>'customer_id',
              h.archived_at DESC, h.id DESC)
  ) arl
  -- A live lot shows its record; a cleared lot shows the record as it was filed with that lot, never the corrected one
  -- (Sol r7 HIGH 1).
  CROSS JOIN LATERAL (
    SELECT r.* FROM application_records r WHERE NOT arl.lot_cleared AND r.id = arl.application_record_id
    UNION ALL
    SELECT (jsonb_populate_record(NULL::application_records, arl.old_record)).* WHERE arl.lot_cleared
  ) ar
  -- For a cleared lot, the pass's record now: only its correction mark and its invoice are read from it.
  LEFT JOIN LATERAL (
    SELECT r.id, r.being_corrected, r.invoice_id FROM application_records r
     WHERE arl.lot_cleared AND r.job_applied_record_id = (arl.old_record->>'job_applied_record_id')::uuid LIMIT 1
  ) cur ON true
  LEFT JOIN products p ON p.id = arl.product_id
  LEFT JOIN customers c ON c.id = ar.customer_id
  LEFT JOIN profiles pr ON pr.id = ar.applicator_id
  WHERE lower(btrim(arl.lot_number)) = lower(btrim(p_lot_number))
  ORDER BY ar.application_date DESC, ar.record_number, p.product_name;
END;
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- Checks. CREATE OR REPLACE keeps owner and grants; this proves it, and that no helper can be run by an API role.
-- ---------------------------------------------------------------------------------------------------------------
DO $postflight$
DECLARE v_names text;
BEGIN
  SELECT string_agg(x.fn, ', ') INTO v_names FROM (VALUES
      ('_field_job_billed_plan', false, false), ('_field_work_latest_reports', false, false), ('_field_work_acres_open', false, false),
      ('_field_trace_name', false, false), ('_field_job_field_acres', false, false), ('_field_job_billable_changed', false, false),
      ('_field_job_close_checks', false, false), ('_field_job_label_check', false, false),
      ('correct_field_load', true, false), ('close_field_remaining_acres', true, false), ('get_field_job_work', true, false),
      ('get_lot_application_trace', true, true), ('save_job', true, true), ('set_application_record_lots', true, true)
    ) AS x(fn, staff, service)
   WHERE (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = x.fn AND p.prosecdef
            AND p.proowner = 'postgres'::regrole AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp'
            AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
            AND has_function_privilege('authenticated', p.oid, 'EXECUTE') = x.staff
            AND has_function_privilege('service_role', p.oid, 'EXECUTE') = x.service) <> 1
      OR (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = x.fn) <> 1;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_BEFORE_SWITCH_POSTFLIGHT: a function is missing, overloaded, or has other rights than reviewed: %', v_names;
  END IF;
END
$postflight$;
