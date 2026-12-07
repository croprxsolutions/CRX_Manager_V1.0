-- Team Board callback outcomes (Mason, 2026-11-27; ported to staging 2026-12-06).
-- Contract: docs/plans/2026-11-27-callback-outcomes-CONTRACT.md. Record: docs/reference/migrations.d/20270418150000_record_team_callback_outcome.md
-- WHAT: one save records an outbound call outcome in customer history (log_customer_interaction), completes the
-- Team Board task (complete_team_note) and, with a date, creates one new to-do for the same customer (always the customer, never the quote).
-- Adds nullable unique customer_interactions.callback_note_id (source task; ON DELETE SET NULL) and a trigger that
-- stops browser roles from setting or moving it. Existing rows are not written; no backfill.
-- WHO: active admin, or active sales rep who created or is assigned the task, with Customers (and Quotes for a
-- quote task) page access. Office is not included (its call logging, #2778, stays on the customer page).
-- ROLLBACK (its own reviewed forward migration): revert the Team Board button first, then
-- DROP FUNCTION public.record_team_callback_outcome(uuid, jsonb, text, text, date, text). Keep the column and guard so
-- logged history keeps its source task.
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.customer_interactions
  ADD COLUMN callback_note_id uuid UNIQUE REFERENCES public.team_notes(id) ON DELETE SET NULL;

CREATE FUNCTION public.guard_callback_note_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Foreign-key cleanup runs as the table owner and keeps the call itself.
  IF current_user IN ('anon', 'authenticated') THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.callback_note_id IS NOT NULL THEN
        RAISE EXCEPTION 'CALLBACK_LINK_MANAGED_BY_TEAM_BOARD';
      END IF;
    ELSIF NEW.callback_note_id IS DISTINCT FROM OLD.callback_note_id
       OR (OLD.callback_note_id IS NOT NULL AND NEW.customer_id IS DISTINCT FROM OLD.customer_id) THEN
      RAISE EXCEPTION 'CALLBACK_LINK_MANAGED_BY_TEAM_BOARD';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_callback_note_link() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER guard_callback_note_link
  BEFORE INSERT OR UPDATE OF callback_note_id, customer_id ON public.customer_interactions
  FOR EACH ROW EXECUTE FUNCTION public.guard_callback_note_link();

-- Once a call is filed against a task, the task keeps its customer or quote, so the saved call never points at a
-- task now shown under another farm. SECURITY DEFINER: the editor may not be able to read the call row under RLS.
CREATE FUNCTION public.guard_callback_source_task_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.customer_interactions WHERE callback_note_id = OLD.id) THEN
    RAISE EXCEPTION 'CALLBACK_SOURCE_TASK_LOCKED';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_callback_source_task_link() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER guard_callback_source_task_link
  BEFORE UPDATE OF linked_entity_type, linked_entity_id ON public.team_notes
  FOR EACH ROW
  WHEN (OLD.linked_entity_type IS DISTINCT FROM NEW.linked_entity_type
     OR OLD.linked_entity_id IS DISTINCT FROM NEW.linked_entity_id)
  EXECUTE FUNCTION public.guard_callback_source_task_link();

CREATE FUNCTION public.record_team_callback_outcome(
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
  IF v_role IS NULL OR v_role NOT IN ('admin', 'sales_rep') THEN
    RAISE EXCEPTION 'CALLBACK_ACCESS_DENIED';
  END IF;

  SELECT * INTO v_task FROM public.team_notes WHERE id = p_note_id FOR UPDATE;
  IF NOT FOUND OR v_task.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'CALLBACK_TASK_UNAVAILABLE';
  END IF;
  IF v_role = 'sales_rep' AND (
       (v_task.created_by IS DISTINCT FROM v_actor AND v_task.assigned_to IS DISTINCT FROM v_actor)
       OR COALESCE('customers' = ANY(v_denied_pages), false)
       OR (v_task.linked_entity_type = 'quote' AND COALESCE('quotes' = ANY(v_denied_pages), false))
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
     OR v_task.linked_entity_type IS NULL OR v_task.linked_entity_type NOT IN ('customer', 'quote') THEN
    RAISE EXCEPTION 'CALLBACK_TASK_UNAVAILABLE';
  END IF;
  -- The customer the screen showed is part of the snapshot: a quote moved to another customer, or a deleted
  -- quote, refuses the save instead of filing the call elsewhere (Sol HIGHs, 2026-12-06).
  IF v_task.linked_entity_type = 'quote' THEN
    SELECT customer_id INTO v_customer_id FROM public.quotes
    WHERE id = v_task.linked_entity_id AND deleted_at IS NULL FOR SHARE;
  ELSE
    SELECT id INTO v_customer_id FROM public.customers WHERE id = v_task.linked_entity_id FOR SHARE;
  END IF;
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

  -- The follow-up is always tied to the farm the call was filed under, never the quote, so a quote later moved to
  -- another customer cannot carry the next call away from this farm (Mason, 2026-12-06).
  IF p_next_follow_up IS NOT NULL THEN
    SELECT id INTO v_assignee FROM public.profiles
    WHERE id = v_task.assigned_to AND is_active AND (
      role = 'admin' OR (role = 'sales_rep' AND NOT COALESCE('customers' = ANY(denied_pages), false))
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

REVOKE ALL ON FUNCTION public.record_team_callback_outcome(uuid, jsonb, text, text, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_team_callback_outcome(uuid, jsonb, text, text, date, text) TO authenticated;

COMMENT ON FUNCTION public.record_team_callback_outcome(uuid, jsonb, text, text, date, text) IS
  'Record one call outcome for a customer or quote task and complete it, optionally scheduling a fresh task in the same transaction. Actor and entity come from auth.uid() and the locked Team Board task.';
