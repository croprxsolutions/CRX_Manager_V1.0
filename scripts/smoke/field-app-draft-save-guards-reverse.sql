-- Reverse 20270415180000_field_app_draft_save_guards.sql after rolling back its dependent app.
-- Restores the prior function and grants. Existing rows and receipts are retained.

DO $migration$
DECLARE
  v_proc pg_proc%ROWTYPE;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  SELECT * INTO v_proc FROM pg_proc WHERE oid = to_regprocedure('public.save_field_app_invoice(uuid,jsonb,jsonb,jsonb,uuid,uuid,text)');
  IF md5(replace(v_proc.prosrc, chr(13), '')) IS DISTINCT FROM '4b684b5a071cb9e2a83b2fb8fb8af320'
     OR v_proc.proowner IS DISTINCT FROM 'postgres'::regrole
     OR v_proc.prosecdef IS DISTINCT FROM true
     OR v_proc.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[] THEN
    RAISE EXCEPTION 'FIELD_APP_DRAFT_SAVE_REVERSE_PREFLIGHT: expected function body, owner or mode has changed';
  END IF;

  EXECUTE $definition$
CREATE OR REPLACE FUNCTION public.save_field_app_invoice(
  p_invoice_id uuid,
  p_invoice jsonb,
  p_locations jsonb,
  p_chemicals jsonb,
  p_performed_by uuid,
  p_application_service_id uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text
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
  v_group uuid;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: save_field_app_invoice requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL OR p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH: p_performed_by must match auth.uid()' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'Not authorized: active admin or sales role required to save field application invoices';
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'invoice_id', p_invoice_id, 'invoice', p_invoice,
    'locations', p_locations, 'chemicals', p_chemicals,
    'application_service_id', p_application_service_id));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'save_field_app_invoice', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  -- Release #2388 Sol HIGH 3: a new save rebuilds only invoices this editor built (they carry its field rows); a job's,
  -- blend ticket's or Split Billing set's would have its payers cancelled and re-billed from Field Setup. Locks as the
  -- save's lock layer does (same order), so the group checked is the group rebuilt.
  IF v_replay IS NULL AND p_invoice_id IS NOT NULL THEN
    SELECT invoice_group_id INTO v_group FROM public.invoices WHERE id = p_invoice_id AND deleted_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invoice not found: %', p_invoice_id;
    END IF;
    IF v_group IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended(v_group::text, 0));
      PERFORM 1 FROM public.invoices WHERE invoice_group_id = v_group AND deleted_at IS NULL ORDER BY id LIMIT 1 FOR UPDATE;
      PERFORM 1 FROM public.invoices WHERE invoice_group_id = v_group AND deleted_at IS NULL ORDER BY id FOR UPDATE;
    ELSE
      PERFORM 1 FROM public.invoices WHERE id = p_invoice_id AND deleted_at IS NULL FOR UPDATE;
    END IF;
    -- Re-read under the locks, as the lock layer does: the target still exists and is still in the group checked.
    IF NOT EXISTS (SELECT 1 FROM public.invoices WHERE id = p_invoice_id AND deleted_at IS NULL) THEN
      RAISE EXCEPTION 'Invoice not found: %', p_invoice_id;
    END IF;
    IF (SELECT invoice_group_id FROM public.invoices WHERE id = p_invoice_id) IS DISTINCT FROM v_group THEN
      RAISE EXCEPTION 'Invoice group changed while saving; reload and try again';
    END IF;
    IF EXISTS (SELECT 1 FROM public.invoices
                WHERE (id = p_invoice_id OR (v_group IS NOT NULL AND invoice_group_id = v_group AND deleted_at IS NULL))
                  AND field_app_billing_set_id IS NOT NULL) THEN
      RAISE EXCEPTION 'FIELD_APP_WRONG_EDITOR: Nothing was saved. This invoice was made by Split Billing, so it cannot be changed on the field application invoice screen.'
        USING ERRCODE = 'P0001';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.field_app_locations l
                    WHERE (v_group IS NULL AND l.invoice_id = p_invoice_id)
                       OR (v_group IS NOT NULL AND l.invoice_group_id = v_group)) THEN
      RAISE EXCEPTION 'FIELD_APP_WRONG_EDITOR: Nothing was saved. This invoice has no fields from the field application invoice screen (it was made another way, such as from a job or a blend ticket), so its farms and lines cannot be rebuilt here.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  v_result := public._save_field_app_invoice_replay_impl_20261015(
    p_invoice_id, p_invoice, p_locations, p_chemicals, p_performed_by,
    p_application_service_id, p_idempotency_key);
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'save_field_app_invoice', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;
  $definition$;
  ALTER FUNCTION public.save_field_app_invoice(uuid,jsonb,jsonb,jsonb,uuid,uuid,text) OWNER TO postgres;
  REVOKE ALL ON FUNCTION public.save_field_app_invoice(uuid,jsonb,jsonb,jsonb,uuid,uuid,text) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.save_field_app_invoice(uuid,jsonb,jsonb,jsonb,uuid,uuid,text) TO authenticated, service_role;

  SELECT * INTO v_proc FROM pg_proc WHERE oid = to_regprocedure('public.save_field_app_invoice(uuid,jsonb,jsonb,jsonb,uuid,uuid,text)');
  IF md5(replace(v_proc.prosrc, chr(13), '')) IS DISTINCT FROM '397f1c5c70f4a7e73566263f2cc18f06'
     OR v_proc.proowner IS DISTINCT FROM 'postgres'::regrole
     OR v_proc.prosecdef IS DISTINCT FROM true
     OR v_proc.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
     OR has_function_privilege('anon', v_proc.oid, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_proc.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'FIELD_APP_DRAFT_SAVE_REVERSE_POSTFLIGHT: installed function body, mode or grants differ';
  END IF;
END;
$migration$;
