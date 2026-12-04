-- #2975 / #2980: refuse stale Settings user edits and allow clearing a phone.
-- Deploy database first, then app. Old callers can omit p_expected_updated_at.
-- Rollback in reverse order: roll back the app first, then apply
-- scripts/smoke/20270416235000_admin_update_profile_stale_check-reverse.sql as its own reviewed migration.
-- Reopen Settings after rollback and check the saved values before retrying a timestamped save.
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE admin_update_profile_stale_check_tx ON COMMIT DROP AS
  SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE
  v_bad text;
  v_args constant text :=
    'target_user_id uuid, new_role text DEFAULT NULL::text, new_full_name text DEFAULT NULL::text, ' ||
    'new_phone text DEFAULT NULL::text, new_is_active boolean DEFAULT NULL::boolean, ' ||
    'new_denied_pages text[] DEFAULT NULL::text[], p_idempotency_key text DEFAULT NULL::text';
BEGIN
  IF to_regclass('pg_temp.admin_update_profile_stale_check_tx') IS NULL THEN
    RAISE EXCEPTION 'ADMIN_UPDATE_PROFILE_PREFLIGHT: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.admin_update_profile_stale_check_tx) IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'ADMIN_UPDATE_PROFILE_PREFLIGHT: run this file as one transaction (psql -1 or the apply script)';
  END IF;

  SELECT string_agg(expected.signature, ', ' ORDER BY expected.signature) INTO v_bad
  FROM (VALUES
    ('public.admin_update_profile(uuid,text,text,text,boolean,text[],text)', 'b1dc229537ef47fc2a7a06bf4c3a01e8'),
    ('public._admin_update_profile_replay_impl_20261015(uuid,text,text,text,boolean,text[],text)', 'a3b6549606b5ee5dc8f5c214274d0ed8')
  ) AS expected(signature, body_md5)
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure(expected.signature)
  WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM expected.body_md5
     OR p.proowner IS DISTINCT FROM 'postgres'::regrole::oid
     OR p.prosecdef IS DISTINCT FROM true
     OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
     OR pg_get_function_arguments(p.oid) IS DISTINCT FROM v_args;

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'ADMIN_UPDATE_PROFILE_PREFLIGHT: unexpected function definition: %', v_bad;
  END IF;
END
$preflight$;

CREATE FUNCTION public._stamp_profile_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  -- Even writes in the same transaction must advance the version.
  NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at + interval '1 microsecond');
  RETURN NEW;
END;
$function$;

-- caller-analysis: _stamp_profile_updated_at :: only the profiles trigger calls this function.
REVOKE ALL ON FUNCTION public._stamp_profile_updated_at() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER stamp_profile_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public._stamp_profile_updated_at();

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
    phone = CASE WHEN new_phone IS NULL THEN phone ELSE NULLIF(btrim(new_phone, E' \t\n\r\f' || chr(11)), '') END,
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

DROP FUNCTION public.admin_update_profile(uuid, text, text, text, boolean, text[], text);

CREATE FUNCTION public.admin_update_profile(
  target_user_id uuid,
  new_role text DEFAULT NULL,
  new_full_name text DEFAULT NULL,
  new_phone text DEFAULT NULL,
  new_is_active boolean DEFAULT NULL,
  new_denied_pages text[] DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_expected_updated_at timestamptz DEFAULT NULL
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_request jsonb;
  v_fingerprint text;
  v_replay jsonb;
  v_result json;
  v_updated_at timestamptz;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: admin_update_profile requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  PERFORM public.require_admin();
  IF public.is_admin() IS NOT TRUE THEN
    RETURN json_build_object('error', 'Active admin access required');
  END IF;

  v_request := jsonb_build_object(
    'actor_id', v_actor, 'target_user_id', target_user_id, 'new_role', new_role,
    'new_full_name', new_full_name, 'new_phone', new_phone, 'new_is_active', new_is_active,
    'new_denied_pages', new_denied_pages);
  IF p_expected_updated_at IS NOT NULL THEN
    -- Preserve old receipts and make new retries independent of the session TimeZone.
    v_request := v_request || jsonb_build_object('p_expected_updated_at', extract(epoch FROM p_expected_updated_at));
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(v_request);
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'admin_update_profile', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    RETURN (v_replay -> 'result')::json;
  END IF;

  -- Check and write under the same row lock. Exact retries return above.
  SELECT p.updated_at INTO v_updated_at
  FROM public.profiles p
  WHERE p.id = target_user_id
  FOR NO KEY UPDATE;

  IF p_expected_updated_at IS NOT NULL AND NOT FOUND THEN
    RETURN json_build_object('error', 'User not found');
  END IF;

  IF p_expected_updated_at IS NOT NULL AND v_updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN json_build_object(
      'code', 'PROFILE_CHANGED_SINCE_LOADED',
      'error', 'This user was changed after you opened the form. Close it and open the user again to see the latest details.');
  END IF;

  v_result := public._admin_update_profile_replay_impl_20261015(
    target_user_id, new_role, new_full_name, new_phone, new_is_active, new_denied_pages, p_idempotency_key);
  IF EXISTS (
    SELECT 1 FROM public.idempotency_keys k
    WHERE k.idempotency_key = p_idempotency_key AND k.operation = 'admin_update_profile'
      AND k.request_actor_id IS NULL AND k.request_fingerprint IS NULL
  ) THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'admin_update_profile', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

-- caller-analysis: admin_update_profile :: SettingsPage.tsx sends the new timestamp on edits as authenticated. User creation and older app bundles omit it and resolve via DEFAULT. authenticated and service_role keep EXECUTE.
REVOKE ALL ON FUNCTION public.admin_update_profile(uuid, text, text, text, boolean, text[], text, timestamptz)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_profile(uuid, text, text, text, boolean, text[], text, timestamptz)
  TO authenticated, service_role;

DO $postflight$
DECLARE
  v_rpc regprocedure := to_regprocedure('public.admin_update_profile(uuid,text,text,text,boolean,text[],text,timestamptz)');
  v_bad text;
BEGIN
  SELECT string_agg(expected.signature, ', ' ORDER BY expected.signature) INTO v_bad
  FROM (VALUES
    ('public.admin_update_profile(uuid,text,text,text,boolean,text[],text,timestamptz)', '6e01e1dc8bf8c6e35d9ea0d76109d6aa'),
    ('public._admin_update_profile_replay_impl_20261015(uuid,text,text,text,boolean,text[],text)', '3df9b99e4c031498cddc6e19d861b6d5'),
    ('public._stamp_profile_updated_at()', '151e6f4a7082d6728d8cbacd3be1d842')
  ) AS expected(signature, body_md5)
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure(expected.signature)
  WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM expected.body_md5;

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'ADMIN_UPDATE_PROFILE_POSTFLIGHT: unexpected function body: %', v_bad;
  END IF;
  IF has_function_privilege('anon', v_rpc::oid, 'EXECUTE') IS DISTINCT FROM false
     OR has_function_privilege('authenticated', v_rpc::oid, 'EXECUTE') IS DISTINCT FROM true
     OR has_function_privilege('service_role', v_rpc::oid, 'EXECUTE') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'ADMIN_UPDATE_PROFILE_POSTFLIGHT: unexpected RPC EXECUTE grants';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.oid IN (v_rpc, to_regprocedure('public._admin_update_profile_replay_impl_20261015(uuid,text,text,text,boolean,text[],text)'))
      AND (p.proowner IS DISTINCT FROM 'postgres'::regrole::oid OR p.prosecdef IS DISTINCT FROM true
           OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp'])
  ) THEN
    RAISE EXCEPTION 'ADMIN_UPDATE_PROFILE_POSTFLIGHT: unexpected owner, security mode or search_path';
  END IF;
  -- The private implementation skips the stale check, so no API role may call it directly.
  IF has_function_privilege('anon', 'public._admin_update_profile_replay_impl_20261015(uuid,text,text,text,boolean,text[],text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._admin_update_profile_replay_impl_20261015(uuid,text,text,text,boolean,text[],text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public._admin_update_profile_replay_impl_20261015(uuid,text,text,text,boolean,text[],text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'ADMIN_UPDATE_PROFILE_POSTFLIGHT: private implementation is executable by an API role';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE proname = 'admin_update_profile' AND pronamespace = 'public'::regnamespace) <> 1 THEN
    RAISE EXCEPTION 'ADMIN_UPDATE_PROFILE_POSTFLIGHT: admin_update_profile must have exactly one overload';
  END IF;
  IF to_regprocedure('public.admin_update_profile(uuid,text,text,text,boolean,text[],text)') IS NOT NULL THEN
    RAISE EXCEPTION 'ADMIN_UPDATE_PROFILE_POSTFLIGHT: old RPC overload still exists';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'stamp_profile_updated_at'
      AND tgfoid = to_regprocedure('public._stamp_profile_updated_at()') AND tgenabled = 'O'
  ) THEN
    RAISE EXCEPTION 'ADMIN_UPDATE_PROFILE_POSTFLIGHT: expected profile timestamp trigger';
  END IF;
END
$postflight$;
