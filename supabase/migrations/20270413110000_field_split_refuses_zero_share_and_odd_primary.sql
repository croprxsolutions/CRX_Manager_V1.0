-- Two refusals for the old-screen save path of a field split (FP-1 follow-up, known issue 2026-11-25).
-- 1. A share so small it rounds to 0 micro-percent (e.g. 0.0000001%) is refused, as the old numeric(9,6) column did.
-- 2. "is_primary" must be true or false; anything else (e.g. "yes") is refused instead of silently picking a
--    different main payer. Body otherwise unchanged from 20270305190000; CREATE OR REPLACE keeps the grants.

CREATE OR REPLACE FUNCTION public._save_field_replay_impl_20261015(p_field_id uuid, p_field_payload jsonb, p_billing_defaults jsonb DEFAULT '[]'::jsonb, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_field_id uuid;
  v_existing jsonb;
  v_payers jsonb;
  v_today date := public._field_split_today_20270303();
  v_in_force uuid;
  v_current jsonb;
  v_sent jsonb;
  v_total numeric;
  v_auto_primary uuid;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  PERFORM require_admin_or_sales_rep();
  -- Settings > Page Access: every save_field caller is on Fields & Maps; a rep with it turned off is refused.
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.role IS DISTINCT FROM 'admin'
              AND 'fields' = ANY (COALESCE(p.denied_pages, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: fields' USING ERRCODE = '42501';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'save_field');
    IF v_existing IS NOT NULL THEN RETURN (v_existing->>'field_id')::uuid; END IF;
  END IF;

  -- NULL = field details only: the split and notes are left as they are (the new Field Setup screen saves them
  -- through set_field_billing_split). A list is the whole split, as the old screen sends it.
  IF p_billing_defaults IS NOT NULL AND jsonb_typeof(p_billing_defaults) <> 'array' THEN
    RAISE EXCEPTION 'FIELD_SPLIT_INVALID_SHARE: billing splits must be a list' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_billing_defaults) > 0 THEN
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_billing_defaults) e
                WHERE jsonb_typeof(e) <> 'object'
                   OR (e->>'price_override_cents') IS NOT NULL OR NULLIF(btrim(e->>'pricing_note'), '') IS NOT NULL) THEN
      RAISE EXCEPTION 'PER_ACRE_PRICING_RETIRED: a field split carries no per-acre price or pricing note' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_billing_defaults) e
                WHERE jsonb_typeof(e->'customer_id') IS DISTINCT FROM 'string'
                   OR (e->>'customer_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
      RAISE EXCEPTION 'FIELD_SPLIT_INVALID_SHARE: each split row needs a customer' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_billing_defaults) e
                WHERE jsonb_typeof(e->'split_pct') IS DISTINCT FROM 'number'
                  AND jsonb_typeof(e->'split_pct') IS DISTINCT FROM 'string') THEN
      RAISE EXCEPTION 'FIELD_SPLIT_INVALID_SHARE: each share must be above 0%% and at most 100%%' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_billing_defaults) e
                WHERE (e->>'split_pct') !~ '^\s*[0-9]+(\.[0-9]+)?\s*$') THEN
      RAISE EXCEPTION 'FIELD_SPLIT_INVALID_SHARE: each share must be above 0%% and at most 100%%' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_billing_defaults) e
                WHERE (e->>'split_pct')::numeric <= 0 OR (e->>'split_pct')::numeric > 100) THEN
      RAISE EXCEPTION 'FIELD_SPLIT_INVALID_SHARE: each share must be above 0%% and at most 100%%' USING ERRCODE = '22023';
    END IF;
    -- Shares within 0.01% of 100% are stored as entered (to the micro-percent, as numeric(9,6) stored them), never
    -- rescaled: order invoicing and job billing divide by the total, so a 50.01/50.00 split bills the cents it billed
    -- before FP-1 (Mason, 2026-11-24: "fix them").
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_billing_defaults) e
                WHERE round((e->>'split_pct')::numeric * 1000000) < 1) THEN
      RAISE EXCEPTION 'FIELD_SPLIT_INVALID_SHARE: each share must be at least 0.000001%%' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_billing_defaults) e
                WHERE e ? 'is_primary' AND jsonb_typeof(e->'is_primary') <> 'null'
                  AND lower(e->>'is_primary') NOT IN ('true', 'false')) THEN
      RAISE EXCEPTION 'FIELD_SPLIT_INVALID_SHARE: is_primary must be true or false' USING ERRCODE = '22023';
    END IF;
    v_total := (SELECT sum((e->>'split_pct')::numeric) FROM jsonb_array_elements(p_billing_defaults) e);
    IF abs(v_total - 100) > 0.01 THEN
      RAISE EXCEPTION 'Billing splits must total 100%% (got %)', trim_scale(v_total) USING ERRCODE = '22023';
    END IF;
    SELECT jsonb_agg(jsonb_build_object('customer_id', e->>'customer_id',
                                        'product_share_micro_pct', round((e->>'split_pct')::numeric * 1000000),
                                        'application_share_micro_pct', round((e->>'split_pct')::numeric * 1000000)))
      INTO v_payers FROM jsonb_array_elements(p_billing_defaults) e;
    -- The main payer is automatic (Mason, 2026-11-24): the owner when paying, else the largest share (lowest customer
    -- id on a tie), as the copy marks it. A row marked primary that is not that payer is refused by name, so the old
    -- screen's Set Primary never reports success for a choice that would then be dropped.
    SELECT (x->>'customer_id')::uuid INTO v_auto_primary FROM jsonb_array_elements(v_payers) x
     ORDER BY ((x->>'customer_id')::uuid = (p_field_payload->>'customer_id')::uuid) DESC NULLS LAST,
              (x->>'product_share_micro_pct')::bigint DESC, (x->>'customer_id')::uuid LIMIT 1;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_billing_defaults) e
                WHERE lower(e->>'is_primary') = 'true' AND (e->>'customer_id')::uuid <> v_auto_primary) THEN
      RAISE EXCEPTION 'FIELD_PRIMARY_IS_AUTOMATIC: the main payer is picked automatically (the owner when paying, else the largest share). Mark % as primary.',
        COALESCE((SELECT c.farm_name FROM public.customers c WHERE c.id = v_auto_primary), v_auto_primary::text)
        USING ERRCODE = '22023';
    END IF;
    -- Notes are not taken from here: the old screen reads them from the copy, which no longer carries them,
    -- so a resend would erase them. The new Field Setup screen saves notes through set_field_billing_split.
    -- A tab left open across the deploy still sends notes: the note it loaded is accepted unchanged, but an edited
    -- or cleared note (null or blank where one is saved) is refused by name rather than reported saved and dropped.
    -- An element without a notes key is not checked. shortcut: the old screen after the deploy loads no notes, so it
    -- cannot save a split on a field with a payer note; ends when the Field Setup screen PR (#2498) replaces it.
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_billing_defaults) e
                WHERE e ? 'notes'
                  AND NULLIF(btrim(e->>'notes'), '') IS DISTINCT FROM (
                        SELECT NULLIF(btrim(n.notes), '') FROM public.field_payer_notes n
                         WHERE n.field_id = p_field_id AND n.customer_id = (e->>'customer_id')::uuid)) THEN
      RAISE EXCEPTION 'FIELD_PAYER_NOTE_NOT_SAVED: payer notes now save from the updated Field Setup screen. Reload the page and make the note change again.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_field_id IS NULL THEN
    INSERT INTO fields (
      customer_id, field_name, legal_description, county, state,
      total_acres, fsa_farm_number, fsa_tract_number, fsa_field_number,
      crop_type, soil_type, irrigation, notes, is_active
    )
    SELECT
      (p_field_payload->>'customer_id')::uuid,
      p_field_payload->>'field_name',
      p_field_payload->>'legal_description',
      p_field_payload->>'county',
      COALESCE(p_field_payload->>'state', 'IL'),
      (p_field_payload->>'total_acres')::numeric,
      p_field_payload->>'fsa_farm_number',
      p_field_payload->>'fsa_tract_number',
      p_field_payload->>'fsa_field_number',
      p_field_payload->>'crop_type',
      p_field_payload->>'soil_type',
      COALESCE((p_field_payload->>'irrigation')::boolean, false),
      p_field_payload->>'notes',
      COALESCE((p_field_payload->>'is_active')::boolean, true)
    RETURNING id INTO v_field_id;
  ELSE
    UPDATE fields SET
      customer_id = (p_field_payload->>'customer_id')::uuid,
      field_name = p_field_payload->>'field_name',
      legal_description = p_field_payload->>'legal_description',
      county = p_field_payload->>'county',
      state = COALESCE(p_field_payload->>'state', 'IL'),
      total_acres = (p_field_payload->>'total_acres')::numeric,
      fsa_farm_number = p_field_payload->>'fsa_farm_number',
      fsa_tract_number = p_field_payload->>'fsa_tract_number',
      fsa_field_number = p_field_payload->>'fsa_field_number',
      crop_type = p_field_payload->>'crop_type',
      soil_type = p_field_payload->>'soil_type',
      irrigation = COALESCE((p_field_payload->>'irrigation')::boolean, false),
      notes = p_field_payload->>'notes',
      is_active = COALESCE((p_field_payload->>'is_active')::boolean, true)
    WHERE id = p_field_id;
    -- KI-31: an id that matches no field is an error, not a silent success.
    IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_NOT_FOUND'; END IF;
    v_field_id := p_field_id;
  END IF;

  -- Every payer removed while a split is in force: refused. A field with no split stops Create Invoice by name and never
  -- falls back to a payer (20270226150000), and history cannot express "nobody pays", so the office names the payer.
  -- A field with no split in force writes nothing.
  IF p_field_id IS NOT NULL AND jsonb_array_length(p_billing_defaults) = 0
     AND public._field_split_in_force_20270303(v_field_id, v_today) IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_SPLIT_CLEAR_REFUSED: who pays for this field is already set and has history; it cannot be left blank. Enter who pays now.' USING ERRCODE = '22023';
  END IF;

  -- This screen shows product shares above 0% only: when those match today's split, the save carries no split change
  -- (a name-only or notes-only save), so no version is written and a 0% or application-only payer is kept.
  IF v_payers IS NOT NULL THEN
    v_in_force := public._field_split_in_force_20270303(v_field_id, v_today);
    SELECT jsonb_agg(jsonb_build_object('c', customer_id, 'p', product_share_micro_pct) ORDER BY customer_id) INTO v_current
      FROM public.field_billing_split_payers WHERE version_id = v_in_force AND product_share_micro_pct > 0;
    SELECT jsonb_agg(jsonb_build_object('c', (x->>'customer_id')::uuid, 'p', (x->>'product_share_micro_pct')::integer)
                     ORDER BY (x->>'customer_id')::uuid) INTO v_sent
      FROM jsonb_array_elements(v_payers) x;
    IF v_current IS NOT DISTINCT FROM v_sent THEN
      v_payers := NULL;
    END IF;
  END IF;
  IF v_payers IS NOT NULL THEN
    PERFORM public._set_field_billing_split_20270303(v_field_id, v_today, v_payers, NULL, 'Saved from Field Setup', v_actor, true);
  ELSE
    -- The owner may have changed: re-mark the copy's primary row.
    PERFORM public._refresh_field_billing_defaults_copy_20270303(v_field_id);
  END IF;

  INSERT INTO activity_feed (
    event_type, description, performed_by, related_entity_type, related_entity_id
  ) VALUES (
    'field_saved', 'Field saved: ' || (p_field_payload->>'field_name'),
    v_actor, 'field', v_field_id
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'save_field', jsonb_build_object('field_id', v_field_id));
  END IF;
  RETURN v_field_id;
END;
$function$;
