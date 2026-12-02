-- Field Setup (#2558) known issue 2026-11-25, MED: a who-pays save is refused ONCE when someone else saved a newer split
-- or changed a payer note after the user's screen loaded (Mason, 2026-12-01: refuse once, the screen shows what changed,
-- the user confirms to save anyway; a one-time confirm, not a hard block).
-- set_field_billing_split gains p_seen jsonb DEFAULT NULL = what the user's screen last showed:
--   {"version_id": <uuid or null>, "notes": [{"customer_id": <uuid>, "notes": <text or null>}]}
-- NULL = no check (old open tabs, new fields): behaviour is exactly as before. The check runs under the field row lock, after
-- the retry-key replay lookup, so a lost-reply retry of the user's own save still returns its stored result.
-- "Confirm" is the screen resending with p_seen set to the state it just showed; a later change refuses again.
-- The old 6-argument function is dropped in the same migration: a second overload would make named calls ambiguous, and the
-- new argument has a default so tabs left open across the deploy keep working. Otherwise the body is as in 20270305190000.

DROP FUNCTION public.set_field_billing_split(uuid, date, jsonb, jsonb, text, text);

CREATE FUNCTION public.set_field_billing_split(
  p_field_id uuid, p_effective_from date, p_payers jsonb, p_notes jsonb DEFAULT NULL, p_reason text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL, p_seen jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
  v_newest uuid;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE = '42501'; END IF;
  PERFORM public.require_admin_or_sales_rep();
  -- Settings > Page Access: a sales rep with Fields & Maps turned off is refused (the _require_page_access rule).
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.role IS DISTINCT FROM 'admin'
              AND 'fields' = ANY (COALESCE(p.denied_pages, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: fields' USING ERRCODE = '42501';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' OR p_idempotency_key COLLATE "C" ~ '[^ -~]' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: set_field_billing_split requires a printable p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.fields WHERE id = p_field_id) THEN
    RAISE EXCEPTION 'FIELD_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF p_payers IS NULL AND p_notes IS NULL THEN
    RAISE EXCEPTION 'FIELD_SPLIT_NOTHING_TO_SAVE: send a split, notes, or both' USING ERRCODE = '22023';
  END IF;
  IF p_seen IS NOT NULL AND (jsonb_typeof(p_seen) <> 'object'
       OR COALESCE(jsonb_typeof(p_seen->'version_id'), 'missing') NOT IN ('string', 'null')
       OR (jsonb_typeof(p_seen->'version_id') = 'string'
           AND (p_seen->>'version_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
       OR (p_seen ? 'notes' AND (jsonb_typeof(p_seen->'notes') <> 'array' OR EXISTS (
             SELECT 1 FROM jsonb_array_elements(p_seen->'notes') e
              WHERE jsonb_typeof(e) <> 'object' OR jsonb_typeof(e->'customer_id') IS DISTINCT FROM 'string'
                 OR (e->>'customer_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                 OR COALESCE(jsonb_typeof(e->'notes'), 'missing') NOT IN ('string', 'null'))
           OR (SELECT count(DISTINCT e->>'customer_id') FROM jsonb_array_elements(p_seen->'notes') e) <> jsonb_array_length(p_seen->'notes')))) THEN
    RAISE EXCEPTION 'FIELD_SPLIT_SEEN_INVALID: p_seen is {version_id, notes: [{customer_id, notes}]}' USING ERRCODE = '22023';
  END IF;

  -- p_seen joins the fingerprint only when sent, so the key of a request from an older tab is unchanged.
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'p_field_id', p_field_id, 'p_effective_from', p_effective_from, 'p_payers', p_payers,
    'p_notes', p_notes, 'p_reason', p_reason) || CASE WHEN p_seen IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('p_seen', p_seen) END);
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'set_field_billing_split', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay -> 'result';
  END IF;
  -- Until FP-4 (job billing reads split history), a split change starts Central today only (Mason, 2026-11-24);
  -- checked after the replay lookup so a save made just before midnight can still be retried after it.
  IF p_payers IS NOT NULL AND p_effective_from IS NOT NULL AND isfinite(p_effective_from)
     AND p_effective_from <> public._field_split_today_20270303() THEN
    RAISE EXCEPTION 'FIELD_SPLIT_STARTS_TODAY_UNTIL_FP4: until billing reads split history, a split change starts today (%)',
      public._field_split_today_20270303() USING ERRCODE = '22023';
  END IF;

  IF p_seen IS NOT NULL THEN
    -- The writer takes this same lock; taking it first means no other save can land between this check and our write.
    PERFORM 1 FROM public.fields WHERE id = p_field_id FOR UPDATE;
    -- A split is being saved and a newer version exists than the one the screen showed.
    IF p_payers IS NOT NULL THEN
      SELECT v.id INTO v_newest FROM public.field_billing_split_versions v
       WHERE v.field_id = p_field_id ORDER BY v.version_number DESC LIMIT 1;
      IF v_newest IS DISTINCT FROM NULLIF(p_seen->>'version_id', '')::uuid THEN
        RAISE EXCEPTION 'FIELD_SPLIT_CHANGED_SINCE_LOADED: someone saved a newer split after you opened this field' USING ERRCODE = '22023';
      END IF;
    END IF;
    -- A note being saved that someone else changed (to something other than what is being saved) after the screen loaded.
    IF p_notes IS NOT NULL AND jsonb_typeof(p_notes) = 'array' AND EXISTS (
         SELECT 1 FROM jsonb_array_elements(p_notes) e
          WHERE e ? 'notes' AND jsonb_typeof(e->'customer_id') = 'string'
            AND (e->>'customer_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            AND (SELECT NULLIF(regexp_replace(n.notes, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '') FROM public.field_payer_notes n
                  WHERE n.field_id = p_field_id AND n.customer_id = (e->>'customer_id')::uuid)
                IS DISTINCT FROM (SELECT NULLIF(regexp_replace(s->>'notes', '^[[:space:]]+|[[:space:]]+$', '', 'g'), '') FROM jsonb_array_elements(COALESCE(p_seen->'notes', '[]'::jsonb)) s
                                   WHERE (s->>'customer_id')::uuid = (e->>'customer_id')::uuid)
            AND (SELECT NULLIF(regexp_replace(n.notes, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '') FROM public.field_payer_notes n
                  WHERE n.field_id = p_field_id AND n.customer_id = (e->>'customer_id')::uuid)
                IS DISTINCT FROM NULLIF(regexp_replace(e->>'notes', '^[[:space:]]+|[[:space:]]+$', '', 'g'), '')) THEN
      RAISE EXCEPTION 'FIELD_PAYER_NOTE_CHANGED_SINCE_LOADED: someone changed a payer note after you opened this field' USING ERRCODE = '22023';
    END IF;
  END IF;

  v_result := public._set_field_billing_split_20270303(p_field_id, p_effective_from, p_payers, p_notes, p_reason, v_actor, true);

  INSERT INTO public.activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id)
  VALUES ('field_split_saved',
          CASE WHEN (v_result->>'wrote_version')::boolean
               THEN format('Field split version %s saved, starting %s', v_result->>'version_number', p_effective_from)
               ELSE 'Field split saved (no change to who pays)' END,
          v_actor, 'field', p_field_id);

  PERFORM public.save_idempotency(p_idempotency_key, 'set_field_billing_split', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'set_field_billing_split', v_fingerprint);
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.set_field_billing_split(uuid, date, jsonb, jsonb, text, text, jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.set_field_billing_split(uuid, date, jsonb, jsonb, text, text, jsonb) TO authenticated;
