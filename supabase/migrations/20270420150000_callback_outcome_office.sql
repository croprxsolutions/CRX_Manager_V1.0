-- Team Board callback outcomes include Office (Mason, 2026-12-08; Taha's LOW 1 and LOW 2 on #3181).
-- Record: docs/reference/migrations.d/20270420150000_callback_outcome_office.md
-- WHAT: re-creates record_team_callback_outcome from 20270418150000 with only its two role rules widened: an active
-- Office user records an outcome under the sales rep's rule (created or assigned the task, Customers page not denied),
-- and a follow-up keeps an Office assignee who has Customers access. Same signature, owner, grants; no rows written.
-- ROLLBACK (its own reviewed forward migration): CREATE OR REPLACE with the 20270418150000 body.
SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
       WHERE p.oid = pg_catalog.to_regprocedure('public.record_team_callback_outcome(uuid, jsonb, text, text, date, text)'))
     IS DISTINCT FROM '4c88fe267a2e0332ee4033cdcd309e17' THEN
    RAISE EXCEPTION 'CALLBACK_OFFICE_PREFLIGHT: record_team_callback_outcome is not the 20270418150000 body';
  END IF;
END $preflight$;

CREATE OR REPLACE FUNCTION public.record_team_callback_outcome(
  p_note_id uuid,
  p_expected_task jsonb,
  p_outcome text,
  p_call_notes text DEFAULT NULL,
  p_next_follow_up date DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_role text;
  v_denied_pages text[];
  v_task public.team_notes%ROWTYPE;
  v_customer_id uuid;
  v_assignee uuid;
  v_call_notes text := NULLIF(btrim(p_call_notes), '');
  v_summary text;
  v_interaction_id uuid;
  v_follow_up_note_id uuid;
  v_fingerprint text;
  v_result jsonb;
  v_rows integer;
  v_completed jsonb;
BEGIN
  SELECT role, denied_pages INTO v_role, v_denied_pages
  FROM public.profiles WHERE id = v_actor AND is_active FOR SHARE;
  IF v_role IS NULL OR v_role NOT IN ('admin', 'sales_rep', 'office') THEN
    RAISE EXCEPTION 'CALLBACK_ACCESS_DENIED';
  END IF;

  SELECT * INTO v_task FROM public.team_notes WHERE id = p_note_id FOR UPDATE;
  IF NOT FOUND OR v_task.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'CALLBACK_TASK_UNAVAILABLE';
  END IF;
  IF v_role <> 'admin' AND (
       (v_task.created_by IS DISTINCT FROM v_actor AND v_task.assigned_to IS DISTINCT FROM v_actor)
       OR COALESCE('customers' = ANY(v_denied_pages), false)
     ) THEN
    RAISE EXCEPTION 'CALLBACK_ACCESS_DENIED';
  END IF;

  v_fingerprint := md5(jsonb_build_object(
    'actor', v_actor, 'note_id', p_note_id, 'task', p_expected_task,
    'outcome', p_outcome, 'call_notes', v_call_notes,
    'next_follow_up', to_char(p_next_follow_up, 'YYYY-MM-DD')
  )::text);
  IF p_idempotency_key IS NOT NULL THEN
    v_result := public.check_idempotency(p_idempotency_key, 'record_team_callback_outcome');
    IF v_result IS NOT NULL THEN
      IF v_result->>'request_fingerprint' IS DISTINCT FROM v_fingerprint THEN
        RAISE EXCEPTION 'CALLBACK_REPLAY_PAYLOAD_MISMATCH';
      END IF;
      RETURN v_result;
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM public.customer_interactions WHERE callback_note_id = p_note_id) THEN
    RAISE EXCEPTION 'CALLBACK_ALREADY_RECORDED';
  END IF;
  IF v_task.is_completed OR v_task.note_type <> 'todo' OR v_task.linked_entity_id IS NULL
     OR v_task.linked_entity_type IS DISTINCT FROM 'customer' THEN
    RAISE EXCEPTION 'CALLBACK_TASK_UNAVAILABLE';
  END IF;
  -- The customer the screen showed is part of the snapshot (Sol HIGHs, 2026-12-06).
  SELECT id INTO v_customer_id FROM public.customers WHERE id = v_task.linked_entity_id FOR SHARE;
  IF v_customer_id IS NULL THEN
    RAISE EXCEPTION 'CALLBACK_TASK_UNAVAILABLE';
  END IF;
  IF p_expected_task IS DISTINCT FROM jsonb_build_object(
    'title', v_task.title, 'content', v_task.content, 'priority', v_task.priority,
    'due_date', to_char(v_task.due_date, 'YYYY-MM-DD'),
    'assigned_to', v_task.assigned_to, 'linked_entity_type', v_task.linked_entity_type,
    'linked_entity_id', v_task.linked_entity_id, 'customer_id', v_customer_id
  ) THEN
    RAISE EXCEPTION 'CALLBACK_TASK_CHANGED';
  END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN (
    'connected', 'left_voicemail', 'no_answer', 'busy', 'follow_up_needed', 'order_placed', 'resolved', 'other'
  ) THEN
    RAISE EXCEPTION 'CALLBACK_OUTCOME_REQUIRED';
  END IF;
  IF length(v_call_notes) > 2000 THEN
    RAISE EXCEPTION 'CALLBACK_NOTES_TOO_LONG';
  END IF;
  IF p_next_follow_up IS NOT NULL AND (
    NOT isfinite(p_next_follow_up) OR p_next_follow_up < (now() AT TIME ZONE 'America/Chicago')::date
  ) THEN
    RAISE EXCEPTION 'CALLBACK_DATE_IN_PAST';
  END IF;

  v_summary := concat_ws(E'\n', v_call_notes,
    CASE WHEN p_next_follow_up IS NOT NULL THEN
      'Next follow-up scheduled for ' || to_char(p_next_follow_up, 'YYYY-MM-DD') || '.'
    END);
  IF v_summary = '' THEN
    v_summary := 'Callback recorded.';
  END IF;

  v_result := public.log_customer_interaction(
    p_customer_id => v_customer_id,
    p_interaction_type => 'call', p_direction => 'outbound',
    p_occurred_at => now(), p_summary => v_summary, p_outcome => p_outcome
  );
  v_interaction_id := (v_result->>'interaction_id')::uuid;
  IF v_interaction_id IS NULL THEN
    RAISE EXCEPTION 'CALLBACK_INTERACTION_NOT_SAVED';
  END IF;
  UPDATE public.customer_interactions SET callback_note_id = p_note_id WHERE id = v_interaction_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'CALLBACK_INTERACTION_NOT_SAVED';
  END IF;

  -- The follow-up is tied to the farm the call was filed under (Mason, 2026-12-06).
  IF p_next_follow_up IS NOT NULL THEN
    SELECT id INTO v_assignee FROM public.profiles
    WHERE id = v_task.assigned_to AND is_active AND (
      role = 'admin' OR (role IN ('sales_rep', 'office') AND NOT COALESCE('customers' = ANY(denied_pages), false))
    ) FOR SHARE;
    INSERT INTO public.team_notes (
      title, note_type, priority, assigned_to, due_date, created_by, linked_entity_type, linked_entity_id
    ) VALUES (
      v_task.title, 'todo', v_task.priority, v_assignee, p_next_follow_up,
      v_actor, 'customer', v_customer_id
    ) RETURNING id INTO v_follow_up_note_id;
  END IF;

  v_completed := public.complete_team_note(p_note_id, true);
  IF COALESCE((v_completed->>'success')::boolean, false) IS NOT TRUE
     OR COALESCE((v_completed->>'is_completed')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'CALLBACK_TASK_NOT_COMPLETED';
  END IF;
  v_result := jsonb_build_object(
    'success', true, 'interaction_id', v_interaction_id, 'customer_id', v_customer_id,
    'follow_up_note_id', v_follow_up_note_id, 'follow_up_assigned_to', v_assignee,
    'request_fingerprint', v_fingerprint
  );
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM public.save_idempotency(p_idempotency_key, 'record_team_callback_outcome', v_result);
  END IF;
  RETURN v_result;
END;
$$;

DO $postflight$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'record_team_callback_outcome') <> 1 THEN
    RAISE EXCEPTION 'CALLBACK_OFFICE_POSTFLIGHT: expected exactly one record_team_callback_outcome';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid = 'public.record_team_callback_outcome(uuid, jsonb, text, text, date, text)'::regprocedure
       AND p.prosecdef AND 'search_path=public, pg_temp' = ANY (p.proconfig)) THEN
    RAISE EXCEPTION 'CALLBACK_OFFICE_POSTFLIGHT: SECURITY DEFINER or search_path lost';
  END IF;
  IF has_function_privilege('anon', 'public.record_team_callback_outcome(uuid, jsonb, text, text, date, text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.record_team_callback_outcome(uuid, jsonb, text, text, date, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'CALLBACK_OFFICE_POSTFLIGHT: EXECUTE grants are wrong';
  END IF;
END $postflight$;
