-- A create receipt cannot reaffirm a URL hidden for that brand after the save.
-- The private save helper already keeps open reports when the URL is unchanged.

CREATE OR REPLACE FUNCTION public.change_brand_document_links(
  p_brand_id uuid, p_parent_brand boolean, p_brand_version integer, p_changes jsonb,
  p_idempotency_key text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_intent jsonb := jsonb_build_array(v_actor, p_brand_id, p_parent_brand, p_brand_version, p_changes);
  v_existing jsonb;
  v_result jsonb;
  v_receipt_created_at timestamptz;
  v_hidden_link_ids jsonb := '[]'::jsonb;
BEGIN
  IF v_actor IS NULL OR NOT public.is_active_profile() THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED' USING ERRCODE = '42501';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED';
  END IF;
  v_existing := public.check_idempotency(p_idempotency_key, 'change_brand_document_links');
  IF v_existing IS NOT NULL THEN
    IF v_existing->'intent' IS DISTINCT FROM v_intent THEN
      RAISE EXCEPTION 'IDEMPOTENCY_INTENT_MISMATCH';
    END IF;
    IF NOT public.is_admin() AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_changes) c WHERE c->>'action' IS DISTINCT FROM 'report'
    ) THEN
      RAISE EXCEPTION 'ADMIN_REQUIRED' USING ERRCODE = '42501';
    END IF;
  ELSE
    v_result := public._process_brand_document_links(p_brand_id, p_parent_brand, p_brand_version, p_changes, false);
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_changes) c WHERE c->>'action' = 'save' AND c->>'id' IS NULL
  ) THEN
    -- Pre-upgrade receipts only have their creation time to compare with hide history.
    -- Hides in the original request share the receipt's transaction timestamp.
    IF v_existing IS NOT NULL AND v_existing->'hidden_link_ids' IS NULL THEN
      SELECT created_at INTO v_receipt_created_at
      FROM public.idempotency_keys
      WHERE idempotency_key = p_idempotency_key AND operation = 'change_brand_document_links';
    END IF;

    -- The first save still holds the brand row lock. Record hides already present so
    -- an intentional fresh create at an earlier hidden address can itself be retried.
    SELECT coalesce(jsonb_agg(l.id), '[]'::jsonb) INTO v_hidden_link_ids
    FROM public.brand_document_links l
    WHERE CASE WHEN p_parent_brand THEN l.parent_brand_id = p_brand_id ELSE l.legacy_brand_id = p_brand_id END
      AND l.hidden_at IS NOT NULL
      AND (v_receipt_created_at IS NULL OR l.hidden_at > v_receipt_created_at)
      AND l.url IN (
        SELECT public._normalize_brand_document_url(c->>'url')
        FROM jsonb_array_elements(p_changes) c WHERE c->>'action' = 'save' AND c->>'id' IS NULL
      );

    IF v_existing IS NOT NULL
       AND NOT (coalesce(v_existing->'hidden_link_ids', '[]'::jsonb) @> v_hidden_link_ids) THEN
      RAISE EXCEPTION 'BRAND_DOCUMENT_HIDDEN: an admin hid this web address after the original save. Reload this brand before adding it again.';
    END IF;
  END IF;

  IF v_existing IS NOT NULL THEN
    RETURN v_existing->'response';
  END IF;
  PERFORM public.save_idempotency(p_idempotency_key, 'change_brand_document_links',
    jsonb_build_object('intent', v_intent, 'response', v_result, 'hidden_link_ids', v_hidden_link_ids));
  RETURN v_result;
END;
$function$;

ALTER FUNCTION public.change_brand_document_links(uuid, boolean, integer, jsonb, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.change_brand_document_links(uuid, boolean, integer, jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
GRANT EXECUTE ON FUNCTION public.change_brand_document_links(uuid, boolean, integer, jsonb, text) TO authenticated;
