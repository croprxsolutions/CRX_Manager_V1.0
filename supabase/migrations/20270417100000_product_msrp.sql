-- Optional supplier MSRP in whole cents per inventory unit. Existing products start blank.
-- Setup updates can set or clear MSRP. Import Products keeps its existing insert allow-list.
-- Rollback: the old app can run with this additive column. A schema rollback needs a reviewed
-- migration that preserves saved MSRP values before removing the column and its function references.

SET LOCAL lock_timeout = '5s';

-- Stop if any function rebuilt below changed since the bodies this file was written from (line endings
-- ignored), so a migration that landed first is never silently undone; rebase onto it instead.
DO $preflight$
DECLARE
  v_expected record;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.products'::regclass
              AND attname = 'msrp_cents' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'PRODUCT_MSRP_PREFLIGHT: products.msrp_cents already exists';
  END IF;
  FOR v_expected IN SELECT * FROM (VALUES
    ('public._product_setup_fingerprint(public.products)', 'ff3660ba6a4d3f7b1528a22f75985cdb'), -- 20261108120000
    ('public.get_product_setup_workbook()', '219acbf55ec555a29af3fe96250784a7'), -- 20261107080000
    ('public._apply_product_setup_update(jsonb,uuid,text)', '9c1385aa3c9ce2c40f48415195db79b5'), -- 20261107130000
    ('public.write_product_change_history()', '4f6ceefe41902fa5aaaf6adef9666f96') -- 20270303130000
  ) AS expected(signature, body_md5) LOOP
    IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
         WHERE oid = to_regprocedure(v_expected.signature)) IS DISTINCT FROM v_expected.body_md5 THEN
      RAISE EXCEPTION 'PRODUCT_MSRP_PREFLIGHT: predecessor body changed for %', v_expected.signature;
    END IF;
  END LOOP;
END;
$preflight$;

ALTER TABLE public.products
  ADD COLUMN msrp_cents bigint
  CONSTRAINT products_msrp_cents_range CHECK (msrp_cents IS NULL OR msrp_cents BETWEEN 0 AND 100000000);

GRANT SELECT (msrp_cents) ON public.products TO authenticated;
GRANT REFERENCES (msrp_cents) ON public.products TO authenticated;
GRANT UPDATE (msrp_cents) ON public.products TO authenticated;

-- From 20261108120000; retain the fingerprint's parent membership check.
CREATE OR REPLACE FUNCTION public._product_setup_fingerprint(p public.products) RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $function$
  SELECT md5((jsonb_build_object(
    'product_name', p.product_name, 'sku', p.sku, 'category', p.category,
    'manufacturer', p.manufacturer, 'container_size', p.container_size,
    'container_type', p.container_type, 'epa_registration', p.epa_registration,
    'is_rup', p.is_rup, 'signal_word', p.signal_word, 'rei_hours', p.rei_hours,
    'phi_days', p.phi_days, 'max_label_rate', p.max_label_rate,
    'max_label_rate_unit', p.max_label_rate_unit, 'use_timings', to_jsonb(p.use_timings),
    'msrp_cents', p.msrp_cents, 'inventory_unit', p.inventory_unit,
    'notes', p.notes, 'internal_notes', p.internal_notes, 'quoting_notes', p.quoting_notes)
    || COALESCE((SELECT jsonb_build_object('parent_id', m.parent_id)
                   FROM public.product_parent_members m WHERE m.product_id = p.id), '{}'::jsonb))::text);
$function$;
ALTER FUNCTION public._product_setup_fingerprint(public.products) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._product_setup_fingerprint(public.products) FROM PUBLIC, anon, authenticated, service_role;

-- From 20261107080000; the export remains admin-only.
CREATE OR REPLACE FUNCTION public.get_product_setup_workbook() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
  RETURN jsonb_build_object(
    'rates_locked', COALESCE((SELECT is_locked FROM public.product_rate_lock WHERE id), true),
    'rows', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'product_id', p.id, 'product_name', p.product_name, 'sku', p.sku, 'is_active', p.is_active,
        'category', p.category, 'manufacturer', p.manufacturer, 'product_form', p.product_form,
        'inventory_unit', p.inventory_unit, 'unit_size', p.unit_size, 'msrp_cents', p.msrp_cents,
        'container_unit', p.container_unit, 'container_size', p.container_size::text,
        'container_type', p.container_type, 'epa_registration', p.epa_registration,
        'is_rup', p.is_rup, 'signal_word', p.signal_word, 'rei_hours', p.rei_hours,
        'phi_days', p.phi_days, 'max_label_rate', p.max_label_rate::text,
        'max_label_rate_unit', p.max_label_rate_unit, 'use_timings', to_jsonb(p.use_timings),
        'notes', p.notes, 'internal_notes', p.internal_notes, 'quoting_notes', p.quoting_notes,
        'setup_fingerprint', public._product_setup_fingerprint(p),
        -- Rates as exact text, so the file carries the stored value, not a float.
        'rate_per_acre', p.rate_per_acre::text, 'rate_unit', p.rate_unit,
        'suggested_rate', p.suggested_rate, 'pricing_version', p.pricing_version,
        'tier1_price_per_acre', p.tier1_price_per_acre, 'tier2_price_per_acre', p.tier2_price_per_acre,
        'tier3_price_per_acre', p.tier3_price_per_acre)
        ORDER BY lower(p.product_name), p.id)
      FROM public.products p), '[]'::jsonb));
END;
$function$;
ALTER FUNCTION public.get_product_setup_workbook() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_product_setup_workbook() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_product_setup_workbook() TO authenticated;

-- From 20261107080000, renamed by 20261107130000; only the existing wrapper calls this helper.
CREATE OR REPLACE FUNCTION public._apply_product_setup_update(
  p_rows jsonb,
  p_performed_by uuid,
  p_idempotency_key text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  c_text text[] := ARRAY['product_name', 'sku', 'category', 'manufacturer', 'container_type',
    'epa_registration', 'signal_word', 'max_label_rate_unit', 'notes', 'internal_notes', 'quoting_notes'];
  c_fields text[] := c_text || ARRAY['container_size', 'is_rup', 'rei_hours', 'phi_days',
    'max_label_rate', 'use_timings', 'msrp_cents'];
  v_actor uuid := auth.uid();
  v_existing jsonb;
  v_request_fp text;
  v_row jsonb;
  v_changes jsonb;
  v_product public.products%ROWTYPE;
  v_stale text[] := ARRAY[]::text[];
  v_invalid text[] := ARRAY[]::text[];
  v_bad_unit text[] := ARRAY[]::text[];
  v_name text;
  v_version_before bigint;
  v_version_after bigint;
  v_results jsonb := '[]'::jsonb;
  v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED';
  END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0
     OR jsonb_array_length(p_rows) > 2000 THEN
    RAISE EXCEPTION 'PRODUCT_SETUP_ROWS_REQUIRED: send 1 to 2000 rows';
  END IF;

  v_request_fp := md5(jsonb_build_object('actor_id', v_actor, 'rows', p_rows)::text);
  v_existing := public.check_idempotency(p_idempotency_key, 'apply_product_setup');
  IF v_existing IS NOT NULL THEN
    IF v_existing->>'actor_id' IS DISTINCT FROM v_actor::text
       OR v_existing->>'request_fingerprint' IS DISTINCT FROM v_request_fp THEN
      RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH';
    END IF;
    RETURN v_existing->'response';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rows) r
    WHERE jsonb_typeof(r) <> 'object'
       OR NOT (r ? 'product_id' AND r ? 'setup_fingerprint' AND r ? 'changes')
       OR (r->>'product_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR jsonb_typeof(r->'setup_fingerprint') <> 'string'
       -- CASE, so jsonb_object_keys never sees a non-object (OR does not fix evaluation order).
       OR CASE WHEN jsonb_typeof(r->'changes') = 'object'
               THEN NOT EXISTS (SELECT 1 FROM jsonb_object_keys(r->'changes'))
                    OR EXISTS (SELECT 1 FROM jsonb_object_keys(r->'changes') k WHERE k <> ALL(c_fields))
               ELSE true END
  ) THEN
    RAISE EXCEPTION 'PRODUCT_SETUP_ROW_SHAPE_INVALID: each row needs product_id, setup_fingerprint and at least one change to a setup field';
  END IF;
  IF (SELECT count(DISTINCT lower(r->>'product_id')) FROM jsonb_array_elements(p_rows) r)
     <> jsonb_array_length(p_rows) THEN
    RAISE EXCEPTION 'PRODUCT_SETUP_DUPLICATE_PRODUCT: each product may appear once';
  END IF;
  IF (SELECT count(*) FROM public.products p
      WHERE p.id IN (SELECT (r->>'product_id')::uuid FROM jsonb_array_elements(p_rows) r))
     <> jsonb_array_length(p_rows) THEN
    RAISE EXCEPTION 'PRODUCT_NOT_FOUND';
  END IF;
  PERFORM 1 FROM public.products p
   WHERE p.id IN (SELECT (r->>'product_id')::uuid FROM jsonb_array_elements(p_rows) r)
   ORDER BY p.id FOR UPDATE;

  -- Every value's type is checked before anything is written; the table's own checks run on write.
  FOR v_row IN SELECT r FROM jsonb_array_elements(p_rows) r LOOP
    SELECT * INTO v_product FROM public.products WHERE id = (v_row->>'product_id')::uuid;
    v_changes := v_row->'changes';
    IF v_row->>'setup_fingerprint' IS DISTINCT FROM public._product_setup_fingerprint(v_product) THEN
      v_stale := v_stale || v_product.product_name;
    ELSIF EXISTS (SELECT 1 FROM jsonb_each(v_changes) c
                  WHERE (c.key = ANY(c_text) AND jsonb_typeof(c.value) NOT IN ('string', 'null'))
                     OR (c.key = ANY(c_text) AND length(c.value #>> '{}') > 5000)
                     OR (c.key = 'is_rup' AND jsonb_typeof(c.value) <> 'boolean')
                     OR (c.key IN ('rei_hours', 'phi_days') AND jsonb_typeof(c.value) <> 'null'
                         AND (jsonb_typeof(c.value) <> 'number' OR (c.value #>> '{}') !~ '^[0-9]{1,9}$'))
                     -- Up to eight digits, or exactly the cap. Check the JSON type and range before any MSRP cast.
                     OR (c.key = 'msrp_cents' AND jsonb_typeof(c.value) <> 'null'
                         AND (jsonb_typeof(c.value) <> 'number' OR (c.value #>> '{}') !~ '^([0-9]{1,8}|100000000)$'))
                     OR (c.key IN ('container_size', 'max_label_rate') AND jsonb_typeof(c.value) <> 'null'
                         AND (jsonb_typeof(c.value) NOT IN ('number', 'string')
                              OR btrim(c.value #>> '{}') !~ '^[0-9]{1,12}(\.[0-9]{1,6})?$'))
                     OR (c.key = 'container_size' AND jsonb_typeof(c.value) <> 'null'
                         AND CASE WHEN btrim(c.value #>> '{}') ~ '^[0-9]{1,12}(\.[0-9]{1,6})?$'
                                  THEN btrim(c.value #>> '{}')::numeric <= 0 ELSE true END)
                     -- CASE, since OR does not promise to skip the array expansion for a non-array.
                     OR (c.key = 'use_timings' AND CASE WHEN jsonb_typeof(c.value) <> 'array' THEN true
                         ELSE EXISTS (SELECT 1 FROM jsonb_array_elements(c.value) t
                                      WHERE jsonb_typeof(t) <> 'string') END)) THEN
      v_invalid := v_invalid || v_product.product_name;
    -- A label maximum the field screens cannot compare would hide an over-label application. Judged only
    -- when the row sets the maximum or its unit, so an older product's unrelated edit still saves.
    ELSIF (v_changes ? 'max_label_rate' OR v_changes ? 'max_label_rate_unit')
          AND (CASE WHEN v_changes ? 'max_label_rate' THEN NULLIF(btrim(v_changes->>'max_label_rate'), '') IS NOT NULL
                ELSE v_product.max_label_rate IS NOT NULL END)
          AND COALESCE(public.normalize_rate_unit(CASE WHEN v_changes ? 'max_label_rate_unit'
                THEN v_changes->>'max_label_rate_unit' ELSE v_product.max_label_rate_unit END), '')
              NOT IN ('oz', 'pt', 'qt', 'gal', 'lb', 'ton', 'g', 'kg', 'l', 'ml') THEN
      v_bad_unit := v_bad_unit || v_product.product_name;
    END IF;
  END LOOP;
  IF cardinality(v_stale) > 0 THEN
    RAISE EXCEPTION 'PRODUCT_SETUP_STALE: changed by someone else since you downloaded them; download again: %',
      array_to_string(v_stale[1:20], ', ');
  END IF;
  IF cardinality(v_invalid) > 0 THEN
    RAISE EXCEPTION 'PRODUCT_SETUP_INVALID: a value has the wrong type (yes/no, whole number, decimal, or a container size above 0, or MSRP outside 0 to 100000000 whole cents): %',
      array_to_string(v_invalid[1:20], ', ');
  END IF;
  IF cardinality(v_bad_unit) > 0 THEN
    RAISE EXCEPTION 'PRODUCT_SETUP_INVALID: a maximum label rate needs a unit of oz, pt, qt, gal, lb, ton, g, kg, l or ml (per acre): %',
      array_to_string(v_bad_unit[1:20], ', ');
  END IF;

  BEGIN
    FOR v_row IN SELECT r FROM jsonb_array_elements(p_rows) r LOOP
      v_changes := v_row->'changes';
      SELECT pricing_version INTO v_version_before FROM public.products WHERE id = (v_row->>'product_id')::uuid;
      UPDATE public.products p SET
        product_name = CASE WHEN v_changes ? 'product_name' THEN NULLIF(btrim(v_changes->>'product_name'), '') ELSE p.product_name END,
        sku = CASE WHEN v_changes ? 'sku' THEN NULLIF(btrim(v_changes->>'sku'), '') ELSE p.sku END,
        category = CASE WHEN v_changes ? 'category' THEN NULLIF(btrim(v_changes->>'category'), '') ELSE p.category END,
        manufacturer = CASE WHEN v_changes ? 'manufacturer' THEN NULLIF(btrim(v_changes->>'manufacturer'), '') ELSE p.manufacturer END,
        container_type = CASE WHEN v_changes ? 'container_type' THEN NULLIF(btrim(v_changes->>'container_type'), '') ELSE p.container_type END,
        epa_registration = CASE WHEN v_changes ? 'epa_registration' THEN NULLIF(btrim(v_changes->>'epa_registration'), '') ELSE p.epa_registration END,
        signal_word = CASE WHEN v_changes ? 'signal_word' THEN NULLIF(btrim(v_changes->>'signal_word'), '') ELSE p.signal_word END,
        max_label_rate_unit = CASE WHEN v_changes ? 'max_label_rate_unit' THEN NULLIF(btrim(v_changes->>'max_label_rate_unit'), '') ELSE p.max_label_rate_unit END,
        notes = CASE WHEN v_changes ? 'notes' THEN NULLIF(btrim(v_changes->>'notes'), '') ELSE p.notes END,
        internal_notes = CASE WHEN v_changes ? 'internal_notes' THEN NULLIF(btrim(v_changes->>'internal_notes'), '') ELSE p.internal_notes END,
        quoting_notes = CASE WHEN v_changes ? 'quoting_notes' THEN NULLIF(btrim(v_changes->>'quoting_notes'), '') ELSE p.quoting_notes END,
        container_size = CASE WHEN v_changes ? 'container_size' THEN NULLIF(btrim(v_changes->>'container_size'), '')::numeric ELSE p.container_size END,
        max_label_rate = CASE WHEN v_changes ? 'max_label_rate' THEN NULLIF(btrim(v_changes->>'max_label_rate'), '')::numeric ELSE p.max_label_rate END,
        rei_hours = CASE WHEN v_changes ? 'rei_hours' THEN (v_changes->>'rei_hours')::integer ELSE p.rei_hours END,
        phi_days = CASE WHEN v_changes ? 'phi_days' THEN (v_changes->>'phi_days')::integer ELSE p.phi_days END,
        is_rup = CASE WHEN v_changes ? 'is_rup' THEN (v_changes->>'is_rup')::boolean ELSE p.is_rup END,
        use_timings = CASE WHEN v_changes ? 'use_timings'
          THEN ARRAY(SELECT jsonb_array_elements_text(v_changes->'use_timings')) ELSE p.use_timings END,
        msrp_cents = CASE WHEN v_changes ? 'msrp_cents' THEN (v_changes->>'msrp_cents')::bigint ELSE p.msrp_cents END,
        updated_at = now()
      WHERE p.id = (v_row->>'product_id')::uuid
      RETURNING p.product_name, p.pricing_version INTO v_name, v_version_after;
      v_results := v_results || jsonb_build_object('product_id', v_row->>'product_id',
        'product_name', v_name,
        -- Notes and use timings move pricing_version (the price workbook's rule); the Rates tab uses these
        -- to tell its own Setup save from someone else's change.
        'pricing_version_before', v_version_before, 'pricing_version_after', v_version_after, 'fields', (SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(v_changes) k));
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    -- Name the product the table's own check refused; nothing is saved.
    SELECT product_name INTO v_name FROM public.products WHERE id = (v_row->>'product_id')::uuid;
    RAISE EXCEPTION 'PRODUCT_SETUP_ROW_REFUSED: %: %', v_name, SQLERRM USING ERRCODE = SQLSTATE;
  END;

  v_result := jsonb_build_object('changed_count', jsonb_array_length(v_results), 'rows', v_results);
  PERFORM public.save_idempotency(p_idempotency_key, 'apply_product_setup',
    jsonb_build_object('actor_id', v_actor, 'request_fingerprint', v_request_fp, 'response', v_result));
  RETURN v_result;
END;
$function$;
ALTER FUNCTION public._apply_product_setup_update(jsonb, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._apply_product_setup_update(jsonb, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- From 20270303130000; retain interval flags, parent attribution, and note redaction.
CREATE OR REPLACE FUNCTION public.write_product_change_history()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_actor_name text;
  v_change record;
  v_parent_event bigint;
BEGIN
  SELECT full_name INTO v_actor_name FROM public.profiles WHERE id = v_actor;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.product_change_history(product_id, change_type, changed_by, changed_by_name)
    VALUES (NEW.id, 'created', v_actor, v_actor_name);
    RETURN NEW;
  END IF;
  SELECT parent_event_id INTO v_parent_event FROM public.product_parent_copy_passes
   WHERE txid = txid_current() AND product_id = NEW.id;

  -- Explicit setup allow-list: a future product column is not watched until added here.
  -- Notes and product_family_id record only the changed field, never either value.
  FOR v_change IN
    SELECT field_name, old_value, new_value FROM (VALUES
      ('product_name', NULLIF(OLD.product_name::text, ''), NULLIF(NEW.product_name::text, '')),
      ('sku', NULLIF(OLD.sku::text, ''), NULLIF(NEW.sku::text, '')),
      ('category', NULLIF(OLD.category::text, ''), NULLIF(NEW.category::text, '')),
      ('vendor', NULLIF(OLD.vendor::text, ''), NULLIF(NEW.vendor::text, '')),
      ('manufacturer', NULLIF(OLD.manufacturer::text, ''), NULLIF(NEW.manufacturer::text, '')),
      ('container_size', trim_scale(OLD.container_size)::text, trim_scale(NEW.container_size)::text),
      ('container_unit', NULLIF(OLD.container_unit::text, ''), NULLIF(NEW.container_unit::text, '')),
      ('container_type', NULLIF(OLD.container_type::text, ''), NULLIF(NEW.container_type::text, '')),
      ('unit_size', NULLIF(OLD.unit_size::text, ''), NULLIF(NEW.unit_size::text, '')),
      ('inventory_unit', NULLIF(OLD.inventory_unit::text, ''), NULLIF(NEW.inventory_unit::text, '')),
      ('product_form', NULLIF(OLD.product_form::text, ''), NULLIF(NEW.product_form::text, '')),
      ('suggested_rate', NULLIF(OLD.suggested_rate::text, ''), NULLIF(NEW.suggested_rate::text, '')),
      ('rate_per_acre', trim_scale(OLD.rate_per_acre)::text, trim_scale(NEW.rate_per_acre)::text),
      ('rate_unit', NULLIF(OLD.rate_unit::text, ''), NULLIF(NEW.rate_unit::text, '')),
      ('notes', NULLIF(OLD.notes::text, ''), NULLIF(NEW.notes::text, '')),
      ('internal_notes', NULLIF(OLD.internal_notes::text, ''), NULLIF(NEW.internal_notes::text, '')),
      ('quoting_notes', NULLIF(OLD.quoting_notes::text, ''), NULLIF(NEW.quoting_notes::text, '')),
      ('is_active', OLD.is_active::text, NEW.is_active::text),
      ('msrp_cents', OLD.msrp_cents::text, NEW.msrp_cents::text),
      ('epa_registration', NULLIF(OLD.epa_registration::text, ''), NULLIF(NEW.epa_registration::text, '')),
      ('is_rup', OLD.is_rup::text, NEW.is_rup::text),
      ('signal_word', NULLIF(OLD.signal_word::text, ''), NULLIF(NEW.signal_word::text, '')),
      ('rei_hours', OLD.rei_hours::text, NEW.rei_hours::text),
      ('rei_not_applicable', OLD.rei_not_applicable::text, NEW.rei_not_applicable::text),
      ('phi_days', OLD.phi_days::text, NEW.phi_days::text),
      ('phi_not_applicable', OLD.phi_not_applicable::text, NEW.phi_not_applicable::text),
      ('max_label_rate', trim_scale(OLD.max_label_rate)::text, trim_scale(NEW.max_label_rate)::text),
      ('max_label_rate_unit', NULLIF(OLD.max_label_rate_unit::text, ''), NULLIF(NEW.max_label_rate_unit::text, '')),
      ('use_timing', NULLIF(OLD.use_timing::text, ''), NULLIF(NEW.use_timing::text, '')),
      ('product_family_id', OLD.product_family_id::text, NEW.product_family_id::text),
      ('return_policy', NULLIF(OLD.return_policy::text, ''), NULLIF(NEW.return_policy::text, '')),
      ('packaging_variant', NULLIF(OLD.packaging_variant::text, ''), NULLIF(NEW.packaging_variant::text, '')),
      ('is_full_tote_only', OLD.is_full_tote_only::text, NEW.is_full_tote_only::text)
    ) AS fields(field_name, old_value, new_value)
    WHERE old_value IS DISTINCT FROM new_value
  LOOP
    INSERT INTO public.product_change_history
      (product_id, change_type, field_name, old_value, new_value, changed_by, changed_by_name, parent_event_id)
    VALUES (NEW.id, CASE WHEN v_parent_event IS NULL THEN 'updated' ELSE 'parent_copy' END, v_change.field_name,
            CASE WHEN v_change.field_name IN ('notes', 'internal_notes', 'quoting_notes', 'product_family_id')
              THEN NULL ELSE v_change.old_value END,
            CASE WHEN v_change.field_name IN ('notes', 'internal_notes', 'quoting_notes', 'product_family_id')
              THEN NULL ELSE v_change.new_value END,
            v_actor, v_actor_name, v_parent_event);
  END LOOP;
  RETURN NEW;
END;
$function$;
