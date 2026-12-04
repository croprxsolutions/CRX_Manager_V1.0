-- Reverse of 20270416235000_admin_update_profile_stale_check.sql. Run as a reviewed migration after
-- rolling back the app. Existing profile values and idempotency receipts are kept.
-- Round-trip proof: scripts/smoke/prove-admin-update-profile-stale-check-real-schema.mjs.
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE admin_update_profile_stale_check_reverse_tx ON COMMIT DROP AS
  SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  IF to_regclass('pg_temp.admin_update_profile_stale_check_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'ADMIN_UPDATE_PROFILE_REVERSE: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.admin_update_profile_stale_check_reverse_tx)
      IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'ADMIN_UPDATE_PROFILE_REVERSE: run this file as one transaction (psql -1 or the apply script)';
  END IF;

  SELECT string_agg(expected.signature, ', ' ORDER BY expected.signature) INTO v_bad
  FROM (VALUES
    ('public.admin_update_profile(uuid,text,text,text,boolean,text[],text,timestamptz)', '6e01e1dc8bf8c6e35d9ea0d76109d6aa'),
    ('public._admin_update_profile_replay_impl_20261015(uuid,text,text,text,boolean,text[],text)', '3df9b99e4c031498cddc6e19d861b6d5'),
    ('public._stamp_profile_updated_at()', '151e6f4a7082d6728d8cbacd3be1d842')
  ) AS expected(signature, body_md5)
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure(expected.signature)
  WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM expected.body_md5;

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'ADMIN_UPDATE_PROFILE_REVERSE: unexpected function body: %', v_bad;
  END IF;
END
$preflight$;

DROP TRIGGER stamp_profile_updated_at ON public.profiles;
DROP FUNCTION public._stamp_profile_updated_at();
DROP FUNCTION public.admin_update_profile(uuid, text, text, text, boolean, text[], text, timestamptz);

CREATE OR REPLACE FUNCTION public._admin_update_profile_replay_impl_20261015(target_user_id uuid, new_role text DEFAULT NULL::text, new_full_name text DEFAULT NULL::text, new_phone text DEFAULT NULL::text, new_is_active boolean DEFAULT NULL::boolean, new_denied_pages text[] DEFAULT NULL::text[], p_idempotency_key text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  caller_role text;
  caller_active boolean;
  updated_count int;
  v_final_role text;
  v_existing jsonb;
BEGIN
  PERFORM require_admin();
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'admin_update_profile');
    IF v_existing IS NOT NULL THEN RETURN v_existing::json; END IF;
  END IF;
  SELECT role, is_active INTO caller_role, caller_active
  FROM profiles WHERE id = (SELECT auth.uid());
  IF caller_role IS NULL OR caller_role != 'admin' OR caller_active != true THEN
    RETURN json_build_object('error', 'Active admin access required');
  END IF;
  IF new_role IS NOT NULL AND new_role NOT IN ('admin', 'sales_rep', 'driver', 'applicator', 'office') THEN
    RETURN json_build_object('error', 'Invalid role. Must be admin, sales_rep, driver, applicator, or office');
  END IF;
  IF new_role IS NOT NULL THEN
    v_final_role := new_role;
  ELSE
    SELECT role INTO v_final_role FROM profiles WHERE id = target_user_id;
  END IF;
  IF v_final_role = 'admin' AND new_denied_pages IS NOT NULL THEN
    new_denied_pages := '{}';
  END IF;
  UPDATE profiles SET
    role = COALESCE(new_role, role),
    full_name = COALESCE(new_full_name, full_name),
    phone = COALESCE(new_phone, phone),
    is_active = COALESCE(new_is_active, is_active),
    denied_pages = COALESCE(new_denied_pages, denied_pages),
    updated_at = now()
  WHERE id = target_user_id;
  GET DIAGNOSTICS updated_count = ROW_COUNT;
  IF updated_count = 0 THEN
    RETURN json_build_object('error', 'User not found');
  END IF;
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'admin_update_profile', '{"success": true}'::jsonb);
  END IF;
  RETURN json_build_object('success', true);
END;
$function$;

CREATE FUNCTION public.admin_update_profile(target_user_id uuid, new_role text DEFAULT NULL::text, new_full_name text DEFAULT NULL::text, new_phone text DEFAULT NULL::text, new_is_active boolean DEFAULT NULL::boolean, new_denied_pages text[] DEFAULT NULL::text[], p_idempotency_key text DEFAULT NULL::text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result json;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: admin_update_profile requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The pinned body runs these statements before its own receipt lookup.
  DECLARE
    caller_role text;
    caller_active boolean;
    updated_count int;
    v_final_role text;
    v_existing jsonb;
  BEGIN
  PERFORM require_admin();
  END;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'target_user_id', target_user_id, 'new_role', new_role, 'new_full_name', new_full_name, 'new_phone', new_phone, 'new_is_active', new_is_active, 'new_denied_pages', new_denied_pages));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'admin_update_profile', v_actor, v_fingerprint);
  v_result := public._admin_update_profile_replay_impl_20261015(target_user_id, new_role, new_full_name, new_phone, new_is_active, new_denied_pages, p_idempotency_key);
  IF v_replay IS NULL AND EXISTS (
    SELECT 1 FROM public.idempotency_keys k
    WHERE k.idempotency_key=p_idempotency_key AND k.operation='admin_update_profile'
      AND k.request_actor_id IS NULL AND k.request_fingerprint IS NULL
  ) THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'admin_update_profile', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_update_profile(uuid, text, text, text, boolean, text[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_profile(uuid, text, text, text, boolean, text[], text) TO authenticated, service_role;

DO $postflight$
DECLARE
  v_rpc regprocedure := to_regprocedure('public.admin_update_profile(uuid,text,text,text,boolean,text[],text)');
  v_impl regprocedure := to_regprocedure('public._admin_update_profile_replay_impl_20261015(uuid,text,text,text,boolean,text[],text)');
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = v_rpc)
       IS DISTINCT FROM 'b1dc229537ef47fc2a7a06bf4c3a01e8'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = v_impl)
       IS DISTINCT FROM 'a3b6549606b5ee5dc8f5c214274d0ed8' THEN
    RAISE EXCEPTION 'ADMIN_UPDATE_PROFILE_REVERSE: expected restored batch 4d wrapper and M8 implementation';
  END IF;
  IF has_function_privilege('anon', v_rpc::oid, 'EXECUTE') IS DISTINCT FROM false
     OR has_function_privilege('authenticated', v_rpc::oid, 'EXECUTE') IS DISTINCT FROM true
     OR has_function_privilege('service_role', v_rpc::oid, 'EXECUTE') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'ADMIN_UPDATE_PROFILE_REVERSE: unexpected restored RPC EXECUTE grants';
  END IF;
  IF to_regprocedure('public.admin_update_profile(uuid,text,text,text,boolean,text[],text,timestamptz)') IS NOT NULL
     OR to_regprocedure('public._stamp_profile_updated_at()') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_trigger
                WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'stamp_profile_updated_at') THEN
    RAISE EXCEPTION 'ADMIN_UPDATE_PROFILE_REVERSE: timestamp objects still exist';
  END IF;
END
$postflight$;
