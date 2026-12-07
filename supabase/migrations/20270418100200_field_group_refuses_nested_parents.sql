-- Issue #2934. Refuse grouping a field that already has sub-fields under another parent.
-- Reverse: scripts/smoke/field-group-refuses-nested-parents-reverse.sql

DO $preflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure('public.link_fields_to_parent(uuid, uuid[], uuid, text)'))
     IS DISTINCT FROM 'f44e9d300ccac5204cfdb882c8ec12b7' THEN
    RAISE EXCEPTION 'FIELD_GROUP_REFUSES_NESTED_PARENTS_PREFLIGHT: link_fields_to_parent body drifted';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.link_fields_to_parent(p_parent_id uuid, p_child_ids uuid[], p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: link_fields_to_parent requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The pinned body runs these statements before its own receipt lookup.
  DECLARE v_existing jsonb; v_parent_is_child boolean;
  BEGIN
  PERFORM require_admin_or_sales_rep();
  END;
  -- Added (apply-review HIGH): the pinned body never reads p_performed_by; refuse a forged one.
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'p_parent_id', p_parent_id, 'p_child_ids', p_child_ids, 'p_performed_by', p_performed_by));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'link_fields_to_parent', v_actor, v_fingerprint);
  IF v_replay IS NULL AND p_parent_id IS NOT NULL THEN
    -- Joining a field and making it a parent must serialize on that field.
    PERFORM f.id FROM public.fields f
    WHERE f.id = p_parent_id OR f.id = ANY(p_child_ids)
    ORDER BY f.id FOR NO KEY UPDATE;

    IF EXISTS (
      SELECT 1 FROM public.fields f
      WHERE f.parent_field_id = ANY(p_child_ids) AND f.parent_field_id <> p_parent_id
    ) THEN
      RAISE EXCEPTION 'FIELD_GROUP_CHILD_HAS_SUBFIELDS' USING ERRCODE = '22023';
    END IF;
  END IF;
  PERFORM public._link_fields_to_parent_replay_impl_20261015(p_parent_id, p_child_ids, p_performed_by, p_idempotency_key);
  IF v_replay IS NULL AND EXISTS (
    SELECT 1 FROM public.idempotency_keys k
    WHERE k.idempotency_key=p_idempotency_key AND k.operation='link_fields_to_parent'
      AND k.request_actor_id IS NULL AND k.request_fingerprint IS NULL
  ) THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'link_fields_to_parent', v_fingerprint);
  END IF;
  RETURN;
END;
$function$;
REVOKE ALL ON FUNCTION public.link_fields_to_parent(uuid, uuid[], uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.link_fields_to_parent(uuid, uuid[], uuid, text) TO authenticated, service_role;

DO $postflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure('public.link_fields_to_parent(uuid, uuid[], uuid, text)'))
     IS DISTINCT FROM '9014bdb163bb130c4177237a69c2cfa2' THEN
    RAISE EXCEPTION 'FIELD_GROUP_REFUSES_NESTED_PARENTS_POSTFLIGHT: link_fields_to_parent body drifted';
  END IF;
END;
$postflight$;
