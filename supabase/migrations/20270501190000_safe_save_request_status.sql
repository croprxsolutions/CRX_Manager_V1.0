-- ============================================================================
-- 20270501190000_safe_save_request_status
-- Safe-save trial, database part: a screen can ask "did my save happen?", and the trial's two saves keep
-- their receipt for 30 days.
-- STATUS: NOT APPLIED. Main restamps at merge time.
-- ============================================================================
-- WHY: when the reply to a save is lost, the screen cannot tell a saved request from a failed one, so people
--   press again or type it again. Contract docs/plans/2026-12-22-safe-save-trial-CONTRACT.md.
--
-- WHAT:
--   1. get_request_status(text): new, read-only, for those two saves only. For one of the caller's OWN request
--      keys it answers in_progress, saved (with the recipe's or delivery's id), unclear, retired or not_found.
--      Only "saved" is proof of anything (see the function's comment). It writes nothing.
--   2. A BEFORE INSERT trigger on idempotency_keys that keeps the receipts of save_blend_recipe and
--      create_delivery_with_items for 30 days instead of 24 hours. Besides the two saves only
--      retire_uncertain_request reads those receipts; for longer than before it now answers "recorded" at once,
--      which is the truth. Every other operation keeps its own expiry:
--      some use keys built from a record (auto_draft_job:<job>), and some receipts are proof for a second
--      step with its own 24-hour memory (receiving, then its damage alert), so each needs its own check first.
--
-- NOT CHANGED: every existing function, table, column, policy, default and grant. No rows change; receipts
--   already stored keep their expiry.
--
-- APPLY: as ONE transaction (the migration runner, or psql -1 with ON_ERROR_STOP), at a quiet time: adding the
--   trigger waits up to 5 seconds for saves already running, and new saves wait behind it.
-- ROLLBACK: scripts/smoke/safe-save-request-status-reverse.sql (one transaction) drops the three objects.
--   Receipts already extended keep their date, which is harmless.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE safe_save_request_status_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.safe_save_request_status_tx') IS NULL THEN
    RAISE EXCEPTION 'SAFE_SAVE_REQUEST_STATUS_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.safe_save_request_status_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'SAFE_SAVE_REQUEST_STATUS_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
              AND proname IN ('get_request_status', '_keep_safe_save_receipt_30_days'))
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.idempotency_keys'::regclass
              AND tgname = 'keep_safe_save_receipt_30_days') THEN
    RAISE EXCEPTION 'SAFE_SAVE_REQUEST_STATUS_PREFLIGHT: already applied, or a name is taken';
  END IF;
  IF (SELECT count(*) FROM pg_attribute
       WHERE attrelid = 'public.idempotency_keys'::regclass AND NOT attisdropped
         AND (attname, format_type(atttypid, atttypmod)) IN (
           ('idempotency_key', 'text'), ('operation', 'text'), ('result', 'jsonb'),
           ('expires_at', 'timestamp with time zone'), ('request_actor_id', 'uuid'))) <> 5
     OR to_regclass('public.retired_uncertain_requests') IS NULL THEN
    RAISE EXCEPTION 'SAFE_SAVE_REQUEST_STATUS_PREFLIGHT: the receipt tables are not the expected shape';
  END IF;
  -- Both saves must still bind their receipt to the person and the content, the helpers must still take the
  -- lock the lookup tries, and none may set an expiry of its own (the bodies read live on 2026-12-22).
  IF EXISTS (
    SELECT 1 FROM (VALUES
      ('save_blend_recipe', '8256347e21d24465eb775309b78d96ab'),
      ('_save_blend_recipe_replay_impl_20261015', '9950c531f279c795658e943069218bbf'),
      ('create_delivery_with_items', '5249e088b4c427801c3243d2e1e4e371'),
      ('_create_delivery_with_items_replay_impl_20261015', 'c358a85be64d54153d0efe11abb6fe82'),
      ('check_idempotency_intent', 'edc73be809069669e8441eba7acf443d'),
      ('save_idempotency', 'f600171c426e48c995f204c4dac3ff8b'),
      ('_guard_idempotency_key_insert', 'b6d31e7221291e5fb9c40aa146c93ef6')
    ) AS pin(name, body)
    WHERE (SELECT array_agg(md5(replace(p.prosrc, chr(13), ''))) FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname = pin.name)
          IS DISTINCT FROM ARRAY[pin.body]
  ) THEN
    RAISE EXCEPTION 'SAFE_SAVE_REQUEST_STATUS_PREFLIGHT: a trial save or its receipt helper changed since this was written; re-check it';
  END IF;
END
$preflight$;

-- VOLATILE on purpose: the receipt read must take a fresh snapshot after the lock attempt. A STABLE function
-- would read with the caller's older snapshot and could miss a save that committed just before.
-- idempotency-body-check: exempt — this function only reads; it takes the request key to look it up.
CREATE FUNCTION public.get_request_status(p_request_key text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_uuid constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  v_operation text;
  v_receipt record;
  v_record_id text;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor AND is_active = true
                   AND role IN ('admin', 'sales_rep', 'driver', 'applicator', 'office')) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: only an active staff account can check a request' USING ERRCODE = '42501';
  END IF;
  -- Only a key this person's own screen made, for a save whose receipt always names the person and the record:
  -- <operation>:<their id>:<random id>. Another save needs its receipts checked before it is added here.
  IF p_request_key IS NULL OR p_request_key !~
       ('^(save_blend_recipe|create_delivery_with_items):' || v_actor::text || ':' || v_uuid || '$') THEN
    RAISE EXCEPTION 'REQUEST_KEY_NOT_OWNED: only your own recipe or delivery save can be checked' USING ERRCODE = '22023';
  END IF;
  v_operation := split_part(p_request_key, ':', 1);

  -- A running save holds this lock until it commits or rolls back. Shared and without waiting, so a lookup
  -- never queues behind a save and two lookups never block each other.
  IF NOT pg_try_advisory_xact_lock_shared(hashtextextended('crx:idempotency:' || p_request_key, 0)) THEN
    RETURN jsonb_build_object('state', 'in_progress');
  END IF;

  SELECT k.operation, k.result, k.request_actor_id INTO v_receipt
    FROM public.idempotency_keys k WHERE k.idempotency_key = p_request_key;
  -- An expired receipt that is still stored counts too: the save did happen.
  IF FOUND THEN
    v_record_id := v_receipt.result ->> CASE v_operation WHEN 'save_blend_recipe' THEN 'recipe_id' ELSE 'delivery_id' END;
    IF v_receipt.operation = v_operation AND v_receipt.request_actor_id = v_actor AND v_record_id ~ ('^' || v_uuid || '$') THEN
      -- The id only: never names, amounts, quantities or costs.
      RETURN jsonb_build_object('state', 'saved', 'operation', v_operation, 'record_id', v_record_id);
    END IF;
    -- A receipt that does not prove this person's save must never be reported as one.
    RETURN jsonb_build_object('state', 'unclear');
  END IF;

  IF EXISTS (SELECT 1 FROM public.retired_uncertain_requests WHERE request_key = p_request_key) THEN
    RETURN jsonb_build_object('state', 'retired');
  END IF;
  RETURN jsonb_build_object('state', 'not_found');
END;
$function$;

COMMENT ON FUNCTION public.get_request_status(text) IS
  'Read-only: did this signed-in person''s own recipe or delivery save go through? '
  'state = in_progress | saved | unclear | retired | not_found; only saved is proof. '
  'not_found is not proof of failure: the request may still be travelling, or its receipt may have expired and been removed. '
  'retired means nothing can save under the key any more, not that nothing did.';

REVOKE ALL ON FUNCTION public.get_request_status(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_request_status(text) TO authenticated;

CREATE FUNCTION public._keep_safe_save_receipt_30_days()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  -- An empty, past or longer expiry was set on purpose and stays.
  IF NEW.expires_at > now() AND NEW.expires_at < now() + interval '30 days' THEN
    NEW.expires_at := now() + interval '30 days';
  END IF;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION public._keep_safe_save_receipt_30_days() IS
  'Keeps the receipts of the operations named in its trigger for 30 days. Before adding an operation, check '
  'that its keys are random per request and that nothing else reads its receipts with a shorter memory.';

REVOKE ALL ON FUNCTION public._keep_safe_save_receipt_30_days() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER keep_safe_save_receipt_30_days
  BEFORE INSERT ON public.idempotency_keys
  FOR EACH ROW
  WHEN (NEW.operation IN ('save_blend_recipe', 'create_delivery_with_items'))
  EXECUTE FUNCTION public._keep_safe_save_receipt_30_days();

DO $postflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = to_regprocedure('public.get_request_status(text)')
       AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.provolatile = 'v'
       AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
       AND ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                   FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
           = ARRAY['authenticated', 'postgres']
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = to_regprocedure('public._keep_safe_save_receipt_30_days()')
       AND p.proowner = 'postgres'::regrole AND NOT p.prosecdef
       AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
       AND ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                   FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
           = ARRAY['postgres']
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger t
     WHERE t.tgrelid = 'public.idempotency_keys'::regclass AND t.tgname = 'keep_safe_save_receipt_30_days'
       AND t.tgenabled = 'O' AND NOT t.tgisinternal
       AND t.tgfoid = 'public._keep_safe_save_receipt_30_days()'::regprocedure
       AND pg_get_triggerdef(t.oid) = 'CREATE TRIGGER keep_safe_save_receipt_30_days BEFORE INSERT ON public.idempotency_keys '
         || 'FOR EACH ROW WHEN ((new.operation = ANY (ARRAY[''save_blend_recipe''::text, ''create_delivery_with_items''::text]))) '
         || 'EXECUTE FUNCTION _keep_safe_save_receipt_30_days()'
  ) THEN
    RAISE EXCEPTION 'SAFE_SAVE_REQUEST_STATUS_POSTFLIGHT: the new objects are not as written';
  END IF;
END
$postflight$;
