-- Rollback for 20270429180100_quote_send_role_after_lock. Run as ONE transaction (psql -1).
-- Restores the 20260826220000 body of the public create_quote_version wrapper byte for byte (md5 checked
-- at the end): the sender's role is read only before the quote lock wait again, which reopens the race.
-- Committed sends stay as they are. Deletes nothing.
-- idempotency-body-check: exempt — the restored wrapper delegates key persistence to its owner impl,
-- exactly as in 20260826220000.
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE quote_send_role_after_lock_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $pre$
BEGIN
  IF to_regclass('pg_temp.quote_send_role_after_lock_reverse_tx') IS NULL
     OR (SELECT transaction_id FROM pg_temp.quote_send_role_after_lock_reverse_tx)
          IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'QUOTE_SEND_ROLE_AFTER_LOCK_REVERSE: run this file as one transaction (psql -1)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p
                  WHERE p.oid = to_regprocedure('public.create_quote_version(uuid,uuid,text,text,bigint)')
                    AND md5(replace(p.prosrc, chr(13), '')) = '8fbcf91c63dbc4b49a9e11dd9d99e363'
                    -- CREATE OR REPLACE resets argument defaults too: pin them (Luna).
                    AND pg_get_function_arguments(p.oid) =
                        'p_quote_id uuid, p_performed_by uuid, p_method text DEFAULT ''presented''::text, p_idempotency_key text DEFAULT NULL::text, p_expected_row_version bigint DEFAULT NULL::bigint')
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'create_quote_version') <> 1 THEN
    RAISE EXCEPTION 'QUOTE_SEND_ROLE_AFTER_LOCK_REVERSE: the migration''s body is not in place (not applied, or already rolled back)';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.create_quote_version(
  p_quote_id uuid,
  p_performed_by uuid,
  p_method text DEFAULT 'presented',
  p_idempotency_key text DEFAULT NULL,
  p_expected_row_version bigint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid;
  v_actor_role text;
  v_quote_owner uuid;
  v_current_row_version bigint;
  v_post_row_version bigint;
  v_existing jsonb;
  v_result jsonb;
  v_version_id uuid;
  v_cache_rows integer;
  v_trust_rows integer;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  SELECT role INTO v_actor_role FROM public.profiles
  WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep');
  IF v_actor_role IS NULL THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;

  SELECT created_by INTO v_quote_owner FROM public.quotes
  WHERE id = p_quote_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quote not found: %', p_quote_id; END IF;
  IF v_actor_role <> 'admin' AND v_quote_owner IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'NOT_QUOTE_OWNER';
  END IF;
  IF p_expected_row_version IS NULL OR p_expected_row_version < 1 THEN
    RAISE EXCEPTION 'QUOTE_STALE_WRITE';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := public.check_idempotency(p_idempotency_key, 'create_quote_version');
  END IF;

  SELECT created_by, row_version INTO v_quote_owner, v_current_row_version
  FROM public.quotes WHERE id = p_quote_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quote not found: %', p_quote_id; END IF;
  IF v_actor_role <> 'admin' AND v_quote_owner IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'NOT_QUOTE_OWNER';
  END IF;

  IF v_existing IS NOT NULL THEN
    IF jsonb_typeof(v_existing) IS DISTINCT FROM 'object'
       OR v_existing->>'_quote_id' IS DISTINCT FROM p_quote_id::text
       OR v_existing->>'_actor_id' IS DISTINCT FROM v_actor::text
       OR v_existing->>'_method' IS DISTINCT FROM p_method
       OR COALESCE(v_existing->>'_expected_row_version', '') !~ '^[1-9][0-9]*$'
       OR (v_existing->>'_expected_row_version')::bigint IS DISTINCT FROM p_expected_row_version
       OR COALESCE(v_existing->>'_post_row_version', '') !~ '^[1-9][0-9]*$'
       OR (v_existing->>'_post_row_version')::bigint IS DISTINCT FROM v_current_row_version THEN
      RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_CONFLICT';
    END IF;
    v_version_id := NULLIF(v_existing->>'version_id', '')::uuid;
    IF v_version_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.quote_versions WHERE id = v_version_id AND quote_id = p_quote_id
    ) THEN RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_CONFLICT'; END IF;
    RETURN (v_existing - '_quote_id' - '_actor_id' - '_method'
      - '_expected_row_version' - '_post_row_version')
      || jsonb_build_object('status', 'duplicate', 'message', 'Already processed');
  END IF;

  IF v_current_row_version IS DISTINCT FROM p_expected_row_version THEN
    RAISE EXCEPTION 'QUOTE_STALE_WRITE';
  END IF;

  v_result := public._create_quote_version_owner_impl(
    p_quote_id, p_performed_by, p_method, p_idempotency_key
  );
  v_version_id := NULLIF(v_result->>'version_id', '')::uuid;
  IF v_result->>'status' IS DISTINCT FROM 'created' OR v_version_id IS NULL THEN
    RAISE EXCEPTION 'QUOTE_VERSION_TRUST_MARK_FAILED';
  END IF;
  UPDATE public.quote_versions
     SET restore_trusted_at = clock_timestamp()
   WHERE id = v_version_id AND quote_id = p_quote_id AND restore_trusted_at IS NULL;
  GET DIAGNOSTICS v_trust_rows = ROW_COUNT;
  IF v_trust_rows <> 1 THEN RAISE EXCEPTION 'QUOTE_VERSION_TRUST_MARK_FAILED'; END IF;

  SELECT row_version INTO v_post_row_version FROM public.quotes WHERE id = p_quote_id;
  v_result := v_result || jsonb_build_object('row_version', v_post_row_version);
  IF p_idempotency_key IS NOT NULL THEN
    UPDATE public.idempotency_keys
    SET result = v_result || jsonb_build_object(
      '_quote_id', p_quote_id, '_actor_id', v_actor, '_method', p_method,
      '_expected_row_version', p_expected_row_version, '_post_row_version', v_post_row_version
    )
    WHERE idempotency_key = p_idempotency_key AND operation = 'create_quote_version';
    GET DIAGNOSTICS v_cache_rows = ROW_COUNT;
    IF v_cache_rows <> 1 THEN RAISE EXCEPTION 'IDEMPOTENCY_CACHE_WRITE_FAILED'; END IF;
  END IF;
  RETURN v_result;
END;
$function$;

-- caller-analysis: create_quote_version :: unchanged grants restated; the app's authenticated callers keep EXECUTE, PUBLIC and anon stay without it.
REVOKE EXECUTE ON FUNCTION public.create_quote_version(uuid, uuid, text, text, bigint)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_quote_version(uuid, uuid, text, text, bigint)
  TO authenticated, service_role;

DO $postflight$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = to_regprocedure('public.create_quote_version(uuid,uuid,text,text,bigint)')
       AND (p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
            OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
            OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                       FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
               IS DISTINCT FROM ARRAY['authenticated', 'postgres', 'service_role']
            OR md5(replace(p.prosrc, chr(13), '')) <> 'a9531a8c816f69cee9e597efd3e8efa2')
  ) OR to_regprocedure('public.create_quote_version(uuid,uuid,text,text,bigint)') IS NULL THEN
    RAISE EXCEPTION 'QUOTE_SEND_ROLE_AFTER_LOCK_REVERSE: create_quote_version is not the 20260826220000 body with unchanged owner, mode, search_path and grants';
  END IF;
END
$postflight$;
