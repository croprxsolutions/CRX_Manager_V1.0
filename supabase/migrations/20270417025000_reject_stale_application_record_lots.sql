-- #2951: reject stale lot editor saves inside the existing application record lock.
-- A version maps each lot row ID to its source receipt ID or null. A receipt
-- reversal can clear the link in place, even though the editor always replaces rows.
-- Existing lots and replay receipts are untouched by this migration.

CREATE TEMP TABLE lot_save_before ON COMMIT DROP AS
SELECT oid, proname, proowner, proacl, proconfig, prorettype, provolatile, prosecdef,
       md5(replace(prosrc, chr(13), '')) AS body_md5
  FROM pg_proc
 WHERE oid IN (
   to_regprocedure('public.set_application_record_lots(uuid,jsonb,uuid,text)'),
   to_regprocedure('public._set_application_record_lots_replay_impl_20261015(uuid,jsonb,uuid,text)')
 );

DO $preflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
       AND proname IN ('set_application_record_lots', '_set_application_record_lots_replay_impl_20261015')) <> 2
     OR NOT EXISTS (
       SELECT 1 FROM pg_temp.lot_save_before
        WHERE proname = 'set_application_record_lots'
          AND body_md5 = '341930ffb4492d7fd828c140355b1dca'
          AND proowner = current_user::regrole
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_temp.lot_save_before
        WHERE proname = '_set_application_record_lots_replay_impl_20261015'
          AND body_md5 = '14c6e80590b53cde6060e4dec2e825ec'
     ) THEN
    RAISE EXCEPTION 'LOT_SAVE_BASELINE_DRIFT: check the existing lot-save signatures, bodies and owner';
  END IF;
END;
$preflight$;

CREATE FUNCTION public.set_application_record_lots(
  p_application_record_id uuid,
  p_lots jsonb,
  p_performed_by uuid,
  p_expected_lots jsonb,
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
  v_current_lots jsonb;
  v_result jsonb;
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

  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'p_application_record_id', p_application_record_id,
    'p_lots', p_lots, 'p_expected_lots', p_expected_lots));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'set_application_record_lots', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay->'result';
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

REVOKE ALL ON FUNCTION public.set_application_record_lots(uuid, jsonb, uuid, jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_application_record_lots(uuid, jsonb, uuid, jsonb, text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public._set_application_record_lots_replay_impl_20261015(uuid, jsonb, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION public.set_application_record_lots(uuid, jsonb, uuid, text);

DO $postflight$
DECLARE
  v_wrapper constant regprocedure := 'public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text)'::regprocedure;
  v_impl constant regprocedure := 'public._set_application_record_lots_replay_impl_20261015(uuid,jsonb,uuid,text)'::regprocedure;
BEGIN
  IF to_regprocedure('public.set_application_record_lots(uuid,jsonb,uuid,text)') IS NOT NULL
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
          AND proname = 'set_application_record_lots') <> 1
     OR NOT EXISTS (
       SELECT 1 FROM pg_proc p JOIN pg_temp.lot_save_before b ON b.proname = p.proname
        WHERE p.oid = v_wrapper
          AND p.proowner = b.proowner AND p.proacl @> b.proacl AND p.proacl <@ b.proacl
          AND p.prosecdef AND p.proconfig = ARRAY['search_path=public, pg_temp']
          AND p.prorettype = b.prorettype AND p.provolatile = b.provolatile
          AND p.pronargdefaults = 1
          AND p.proargnames = ARRAY['p_application_record_id', 'p_lots', 'p_performed_by', 'p_expected_lots', 'p_idempotency_key']
          AND md5(replace(p.prosrc, chr(13), '')) = 'a240d451300f4a971cf06cf485bf0929'
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_proc p JOIN pg_temp.lot_save_before b ON b.oid = p.oid
        WHERE p.oid = v_impl AND p.proowner = b.proowner AND p.proacl = b.proacl
          AND p.prosecdef = b.prosecdef AND p.proconfig = b.proconfig
          AND md5(replace(p.prosrc, chr(13), '')) = b.body_md5
     )
     OR has_function_privilege('anon', v_wrapper, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_wrapper, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_wrapper, 'EXECUTE')
     OR has_function_privilege('anon', v_impl, 'EXECUTE')
     OR has_function_privilege('authenticated', v_impl, 'EXECUTE')
     OR has_function_privilege('service_role', v_impl, 'EXECUTE') THEN
    RAISE EXCEPTION 'LOT_SAVE_POSTFLIGHT_FAILED: check signatures, bodies and privileges';
  END IF;
END;
$postflight$;
