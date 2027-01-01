-- A saved tank says whether its leftover was recorded for the mix it holds now.
-- Contract: docs/plans/2026-12-28-tank-leftover-current-CONTRACT.md.
--
-- 1. _field_load_public_json, re-emitted from 20270504210000 with one key added: leftover_is_current. It is true when a leftover is
--    recorded and leftover_recorded_revision_id is the tank's current revision, the test close_field_job uses; otherwise false, also
--    when no leftover is recorded. The mixer tablet asked for a corrected tank's leftover again after every reload, because it could
--    not tell. confirm_field_load builds its reply before it stamps a leftover entered with a new tank, so that one reply says false;
--    the tablet asks nothing about a tank that was never corrected.
-- 2. record_field_load_leftover, re-emitted from its only definition (20270413210000) with one condition changed: a carried leftover
--    that a later tank has already taken may be recorded again as it is. A tank corrected first, its leftover taken by the next tank
--    after, could never have its leftover recorded for the new mix (only the rig's latest tank could be marked carried), so its job
--    could not close. Other gallons or another disposition are refused for such a tank as before.
--
-- Both bodies are pinned below, before and after. Owner, settings and grants are unchanged. No row, schema, permission, stock or
-- money change.
--
-- ORDER: after 20270504210000. This file first, then the tablet screen; without the key the screen asks as before.
-- ROLLBACK: scripts/smoke/field-tank-leftover-current-reverse.sql. The screen may stay. No data depends on this file.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE _tank_leftover_current_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE v_names text;
BEGIN
  -- Run statement by statement, the marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp._tank_leftover_current_tx') IS NULL THEN
    RAISE EXCEPTION 'TANK_LEFTOVER_CURRENT_PREFLIGHT: run this file as one transaction';
  END IF;
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('_field_load_public_json', 'public._field_load_public_json(uuid)', '7b8f0879cec594bf3e43684156bd47e5'),
      ('record_field_load_leftover', 'public.record_field_load_leftover(uuid,uuid,numeric,text,text)', '48c40efbbf835ea06bec9c6ab377c2a0')
    ) AS pin(fn, sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
      OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'TANK_LEFTOVER_CURRENT_PREFLIGHT: not the reviewed earlier body (or this file is already applied): %', v_names;
  END IF;
  PERFORM set_config('crx.tank_leftover_current_meta', (SELECT string_agg(concat_ws('|', p.proname, p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-')), ';' ORDER BY p.proname)
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('_field_load_public_json', 'record_field_load_leftover')), true);
END;
$preflight$;

CREATE OR REPLACE FUNCTION public._field_load_public_json(p_load_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_build_object(
    'load_id', l.id, 'vehicle_id', l.vehicle_id, 'vehicle_name', v.vehicle_name,
    'mixed_by_name', l.mixed_by_name, 'confirmed_by', l.confirmed_by, 'confirmed_at', l.confirmed_at,
    'finished_gallons', l.finished_gallons, 'water_gallons', l.water_gallons,
    'carried_in_from_load_id', l.carried_in_from_load_id, 'carried_in_gallons', l.carried_in_gallons,
    'leftover_gallons', l.leftover_gallons, 'leftover_disposition', l.leftover_disposition,
    'leftover_is_current', l.leftover_disposition IS NOT NULL AND l.leftover_recorded_revision_id IS NOT DISTINCT FROM l.current_revision_id,
    'status', l.status, 'current_revision_id', l.current_revision_id,
    'requires_review', l.requires_review, 'review_flags', l.review_flags,
    'jobs', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'job_id', j.id, 'job_number', j.job_number, 'customer_name', c.farm_name,
        'field_names', COALESCE((SELECT array_agg(f.field_name ORDER BY f.field_name)
                                  FROM public.job_fields jf JOIN public.fields f ON f.id = jf.field_id
                                 WHERE jf.job_id = j.id), '{}')) ORDER BY j.job_number)
      FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
      JOIN public.customers c ON c.id = j.customer_id WHERE lj.load_id = l.id), '[]'::jsonb),
    'revisions', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'revision_id', r.id, 'revision_number', r.revision_number, 'kind', r.kind,
        'corrects_revision_id', r.corrects_revision_id, 'reason', r.reason,
        'performed_by', r.performed_by, 'created_at', r.created_at,
        'inputs', COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'input_id', i.id, 'product_id', i.product_id, 'product_name', i.product_name, 'amount', i.input_amount,
            'unit', i.input_unit, 'stock_amount', i.stock_amount, 'stock_unit', i.stock_unit,
            'rate_per_acre', i.rate_per_acre, 'rate_unit', i.rate_unit,
            'source_vendor_id', i.source_vendor_id, 'source_vendor_name', i.source_vendor_name,
            'source_label', CASE WHEN i.source_customer_supplied THEN '(customer)' ELSE i.source_vendor_name END,
            'customer_supplied', i.source_customer_supplied, 'warehouse_id', i.warehouse_id,
            'warehouse', i.stock_location, 'originating_job_id', i.originating_job_id,
            'originating_job_chemical_id', i.originating_job_chemical_id,
            'substitute_for', i.substitute_for, 'conversion_missing', i.conversion_missing,
            'review_flags', i.review_flags) ORDER BY i.id)
          FROM public.field_load_inputs i WHERE i.revision_id = r.id), '[]'::jsonb))
        ORDER BY r.revision_number)
      FROM public.field_load_revisions r WHERE r.load_id = l.id), '[]'::jsonb),
    'carried_in_mix', CASE WHEN source.id IS NULL THEN '[]'::jsonb
      ELSE public._field_load_carried_mix(source.id, l.carried_in_gallons) END
  )
  FROM public.field_loads l
  JOIN public.vehicles v ON v.id = l.vehicle_id
  LEFT JOIN public.field_loads source ON source.id = l.carried_in_from_load_id
  WHERE l.id = p_load_id;
$function$;

-- caller-analysis: _field_load_public_json :: private; the field-load functions call it as its owner; no login could or can run it (this statement repeats 20270504210000)
REVOKE ALL ON FUNCTION public._field_load_public_json(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.record_field_load_leftover(
  p_load_id uuid, p_expected_revision_id uuid, p_leftover_gallons numeric, p_disposition text,
  p_idempotency_key text DEFAULT NULL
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
  v_result jsonb;
  v_load public.field_loads%ROWTYPE;
  v_vehicle_id uuid;
  v_exceeds boolean;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false))
           OR p.role = 'applicator')) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED' USING ERRCODE = '22023'; END IF;
  IF p_load_id IS NULL OR p_expected_revision_id IS NULL OR p_leftover_gallons IS NULL OR p_leftover_gallons < 0
     OR p_leftover_gallons::text IN ('NaN','Infinity','-Infinity')
     OR p_disposition IS NULL OR p_disposition NOT IN ('ran_dry','carried','to_tote','none') THEN RAISE EXCEPTION 'FIELD_LOAD_LEFTOVER_INVALID'; END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'load_id', p_load_id, 'expected_revision_id', p_expected_revision_id,
    'leftover_gallons', p_leftover_gallons, 'disposition', p_disposition));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'record_field_load_leftover', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay->'result') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
    SELECT l.* INTO v_load FROM public.field_loads l WHERE l.id = p_load_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
    IF NOT (public.is_admin() OR public.is_sales_rep()) AND NOT (
        v_load.confirmed_by = v_actor
        OR EXISTS (
          SELECT 1 FROM public.field_load_jobs lj
          JOIN public.jobs j ON j.id = lj.job_id
          WHERE lj.load_id = p_load_id
            AND j.stock_path = 'batch' AND j.status IN ('scheduled', 'in_progress')
            AND j.deleted_at IS NULL AND j.invoice_id IS NULL)
        OR EXISTS (
          SELECT 1 FROM public.field_load_jobs lj
          WHERE lj.load_id = p_load_id
            AND (public._is_job_applicator(lj.job_id) OR public._is_dispatched_to_me(lj.job_id)))) THEN
      RAISE EXCEPTION 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE';
    END IF;
    IF EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
                WHERE lj.load_id = p_load_id AND (j.invoice_id IS NOT NULL OR j.status = 'invoiced'))
       OR EXISTS (
        SELECT 1 FROM public.field_load_jobs lj
        JOIN public.blend_tickets bt ON bt.job_id = lj.job_id
        JOIN public.invoices i ON i.blend_ticket_id = bt.id
        WHERE lj.load_id = p_load_id AND i.deleted_at IS NULL
          AND COALESCE(i.status, '') NOT IN ('voided','cancelled')) THEN
      RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED';
    END IF;
    RETURN v_replay->'result';
  END IF;
  SELECT l.vehicle_id INTO v_vehicle_id FROM public.field_loads l WHERE l.id = p_load_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
  PERFORM 1 FROM public.vehicles v WHERE v.id = v_vehicle_id FOR NO KEY UPDATE;
  PERFORM j.id FROM public.jobs j JOIN public.field_load_jobs lj ON lj.job_id = j.id
   WHERE lj.load_id = p_load_id ORDER BY j.id FOR NO KEY UPDATE OF j;
  SELECT l.* INTO v_load FROM public.field_loads l WHERE l.id = p_load_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
  IF NOT (public.is_admin() OR public.is_sales_rep()) AND NOT (
      v_load.confirmed_by = v_actor
      OR EXISTS (
        SELECT 1
          FROM public.field_load_jobs lj
          JOIN public.jobs j ON j.id = lj.job_id
         WHERE lj.load_id = p_load_id
           AND j.stock_path = 'batch' AND j.status IN ('scheduled', 'in_progress')
           AND j.deleted_at IS NULL AND j.invoice_id IS NULL)
      OR EXISTS (
        SELECT 1 FROM public.field_load_jobs lj
         WHERE lj.load_id = p_load_id
           AND (public._is_job_applicator(lj.job_id) OR public._is_dispatched_to_me(lj.job_id)))) THEN
    RAISE EXCEPTION 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE';
  END IF;
  IF v_load.carried_in_taken_by_load_id IS NOT NULL
     AND (v_load.leftover_gallons IS DISTINCT FROM p_leftover_gallons
          OR v_load.leftover_disposition IS DISTINCT FROM p_disposition) THEN
    RAISE EXCEPTION 'FIELD_LOAD_CARRY_ALREADY_TAKEN: a later load already used this carry; leftover details cannot change';
  END IF;
  -- A carry already taken may be recorded again as it is (the check above), so a tank corrected before it was taken can close.
  IF p_disposition = 'carried' AND v_load.carried_in_taken_by_load_id IS NULL AND NOT EXISTS (
      SELECT 1 FROM public.field_loads latest
       WHERE latest.id = p_load_id AND latest.vehicle_id = v_load.vehicle_id
         AND NOT EXISTS (SELECT 1 FROM public.field_loads newer
                          WHERE newer.vehicle_id = latest.vehicle_id
                            AND (newer.confirmed_at, newer.id) > (latest.confirmed_at, latest.id))) THEN
    RAISE EXCEPTION 'FIELD_LOAD_CARRY_REQUIRES_LAST: only the rig''s latest load can be marked carried';
  END IF;
  IF EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
              WHERE lj.load_id = p_load_id AND (j.invoice_id IS NOT NULL OR j.status = 'invoiced'))
     OR EXISTS (
      SELECT 1 FROM public.field_load_jobs lj
      JOIN public.blend_tickets bt ON bt.job_id = lj.job_id
      JOIN public.invoices i ON i.blend_ticket_id = bt.id
      WHERE lj.load_id = p_load_id AND i.deleted_at IS NULL
        AND COALESCE(i.status, '') NOT IN ('voided','cancelled')) THEN
    RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED';
  END IF;
  IF v_load.current_revision_id IS DISTINCT FROM p_expected_revision_id THEN
    RAISE EXCEPTION 'This load has changed since you opened it';
  END IF;
  IF v_load.leftover_recorded_revision_id IS NOT DISTINCT FROM p_expected_revision_id THEN
    RAISE EXCEPTION 'This load has changed since you opened it';
  END IF;
  IF p_disposition = 'none' AND (v_load.water_gallons <> 0 OR p_leftover_gallons <> 0) THEN
    RAISE EXCEPTION 'LEFTOVER_NONE_REQUIRES_DRY_LOAD';
  END IF;
  IF p_disposition = 'ran_dry' AND p_leftover_gallons <> 0 THEN RAISE EXCEPTION 'RAN_DRY_REQUIRES_ZERO_GALLONS'; END IF;
  IF p_disposition IN ('carried','to_tote') AND p_leftover_gallons = 0 THEN
    RAISE EXCEPTION 'LEFTOVER_GALLONS_REQUIRED';
  END IF;
  v_exceeds := p_leftover_gallons > v_load.finished_gallons + v_load.carried_in_gallons;
  UPDATE public.field_loads l
     SET leftover_gallons = p_leftover_gallons,
         leftover_disposition = p_disposition,
         leftover_recorded_revision_id = p_expected_revision_id,
         requires_review = l.requires_review OR v_exceeds,
         review_flags = CASE WHEN v_exceeds THEN ARRAY(SELECT DISTINCT x FROM unnest(l.review_flags || ARRAY['LEFTOVER_EXCEEDS_TANK']) x ORDER BY x)
                             ELSE l.review_flags END,
         updated_at = now()
   WHERE l.id = p_load_id;
  v_result := public._field_load_public_json(p_load_id);
  PERFORM public.save_idempotency(p_idempotency_key, 'record_field_load_leftover', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'record_field_load_leftover', v_fingerprint);
  RETURN v_result;
END;
$function$;

-- caller-analysis: record_field_load_leftover :: the mixer tablet calls it signed in; nobody else could or can run it (these two statements repeat 20270413210000)
REVOKE ALL ON FUNCTION public.record_field_load_leftover(uuid,uuid,numeric,text,text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.record_field_load_leftover(uuid,uuid,numeric,text,text) TO authenticated;

DO $postflight$
DECLARE v_names text;
BEGIN
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public._field_load_public_json(uuid)', 'c60e1de24a5fc0e3b9edfb8fe9978fe5', false),
      ('public.record_field_load_leftover(uuid,uuid,numeric,text,text)', 'd4198bbccb053a9b61968538a65f97a8', true)
    ) AS pin(sig, body_md5, signed_in)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
      OR has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('service_role', p.oid, 'EXECUTE')
      OR has_function_privilege('authenticated', p.oid, 'EXECUTE') <> pin.signed_in;
  IF v_names IS NOT NULL OR (SELECT string_agg(concat_ws('|', p.proname, p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-')), ';' ORDER BY p.proname)
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('_field_load_public_json', 'record_field_load_leftover')) IS DISTINCT FROM current_setting('crx.tank_leftover_current_meta', true) THEN
    RAISE EXCEPTION 'TANK_LEFTOVER_CURRENT_POSTFLIGHT: a body, owner, setting or grant is not as reviewed: %', coalesce(v_names, 'owner, settings or grants');
  END IF;
END;
$postflight$;
