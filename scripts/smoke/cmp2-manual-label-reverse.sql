-- Recovery after reverting the companion screen. Preserve private records.
REVOKE EXECUTE ON FUNCTION public.get_brand_vs_generic_v2(uuid[],text,int,jsonb,jsonb),
  public.list_cmp_options_v2(), public.list_cmp_reference_generics_v2(),
  public.list_cmp_label_options(),public.preview_cmp_label(uuid,integer,jsonb),
  public.save_cmp_label(uuid,integer,jsonb,text,text),
  public.set_cmp_generic_parent_v2(uuid, boolean, jsonb, integer, text),
  public.set_cmp_reference_generic_v2(uuid, uuid, uuid, integer, text),
  public.set_cmp_copy_v2(uuid, text, uuid, uuid, integer, text) FROM authenticated;

-- Restore the original impact preview contract for older screens (20270429040000).
CREATE OR REPLACE FUNCTION public.set_cmp_generic_parent(p_parent_id uuid, p_enabled boolean, p_expected_impact jsonb,
  p_expected_row_version integer, p_idempotency_key text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_row public.cmp_generic_parents;
  v_version integer;
  v_fp text;
  v_result jsonb;
  v_old jsonb;
  v_new jsonb;
BEGIN
  PERFORM public._cmp_authorize(true);
  v_fp := encode(sha256(convert_to(jsonb_build_array('cmp_generic_parent', p_parent_id,
    p_enabled, p_expected_impact, p_expected_row_version)::text, 'UTF8')), 'hex');
  v_result := public._cmp_choice(v_fp, NULL, p_idempotency_key);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;

  PERFORM public._cmp_lock_choices(p_parent_id, NULL);
  SELECT * INTO v_row FROM public.cmp_generic_parents WHERE parent_id = p_parent_id FOR UPDATE;
  v_version := coalesce(v_row.row_version, 1);
  IF p_expected_row_version IS DISTINCT FROM v_version THEN
    RAISE EXCEPTION 'CMP_STALE: Another admin changed this choice. Reload and try again.';
  END IF;
  IF p_enabled IS NULL OR NOT EXISTS (
    SELECT FROM public.product_parents WHERE id = p_parent_id AND (is_active OR NOT p_enabled)
  ) THEN RAISE EXCEPTION 'CMP_INVALID: Choose an active parent to confirm as generic.'; END IF;
  IF public._cmp_impact(p_parent_id) IS DISTINCT FROM p_expected_impact OR p_expected_impact IS NULL THEN
    RAISE EXCEPTION 'CMP_IMPACT_CHANGED: Affected choices changed. Reload and review them again.';
  END IF;

  v_old := jsonb_build_object('enabled', coalesce(v_row.enabled, false));
  v_new := jsonb_build_object('enabled', p_enabled);
  IF v_old IS DISTINCT FROM v_new THEN
    v_version := v_version + 1;
    INSERT INTO public.cmp_generic_parents (parent_id, enabled, row_version, set_by)
    VALUES (p_parent_id, p_enabled, v_version, v_actor)
    ON CONFLICT (parent_id) DO UPDATE SET enabled = excluded.enabled,
      row_version = excluded.row_version, set_by = excluded.set_by;
    INSERT INTO public.cmp_choice_history(event_type, related_entity_id, row_version, performed_by, before_values, after_values)
    VALUES ('cmp_generic_parent', p_parent_id, v_version, v_actor, v_old, v_new);
  END IF;
  v_result := jsonb_build_object('success', true, 'changed', v_old IS DISTINCT FROM v_new,
    'no_op', v_old IS NOT DISTINCT FROM v_new, 'row_version', v_version);
  RETURN public._cmp_choice(v_fp, v_result, p_idempotency_key);
END;
$function$;
REVOKE ALL ON FUNCTION public.set_cmp_generic_parent(uuid, boolean, jsonb, integer, text) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
GRANT EXECUTE ON FUNCTION public.set_cmp_generic_parent(uuid, boolean, jsonb, integer, text) TO authenticated;
