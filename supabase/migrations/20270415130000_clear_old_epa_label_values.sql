-- #2952: replacing a valid EPA number invalidates old label intervals and the maximum rate.
-- Preserve replacements supplied in the same UPDATE, including an identical number.
-- No backfill. To roll back, restore the three previous function bodies and drop the
-- four column-tracking triggers and their private function in a reviewed migration.

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
       WHERE oid = 'public._apply_product_setup_update(jsonb,uuid,text)'::regprocedure)
     IS DISTINCT FROM '9c1385aa3c9ce2c40f48415195db79b5'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
         WHERE oid = 'public._commit_label_draft_replay_impl_20261015(uuid,text,text,integer,integer,text,numeric,text,boolean,text)'::regprocedure)
     IS DISTINCT FROM 'dee9e34de43295efc9b7aa1bf6a8d809'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
         WHERE oid = 'public.clear_product_interval_not_applicable()'::regprocedure)
     IS DISTINCT FROM '7158794eb32704271257d42cd61b28d6'
     OR NOT EXISTS (
       SELECT 1 FROM pg_trigger
       WHERE tgrelid = 'public.products'::regclass
         AND tgname = 'trg_clear_product_interval_not_applicable' AND tgenabled = 'O'
     ) THEN
    RAISE EXCEPTION 'PREFLIGHT_PRODUCT_LABEL_WRITERS_CHANGED: re-read the installed product label writers';
  END IF;
END;
$preflight$;

-- OLD/NEW alone lose the difference between an omitted column and an explicit
-- assignment of the same value. The UPDATE OF triggers see the UPDATE's targets.
-- PostgreSQL fires these BEFORE ROW triggers by name. Reset scratch state for
-- each EPA edit before recording its targets and consuming them in the next trigger.
CREATE FUNCTION public.track_product_epa_label_fields() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $function$
BEGIN
  IF TG_NARGS = 0 THEN
    PERFORM set_config('app.product_epa_label_fields', '', true);
  ELSE
    PERFORM set_config('app.product_epa_label_fields',
      current_setting('app.product_epa_label_fields') || TG_ARGV[0] || ',', true);
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public.track_product_epa_label_fields() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.track_product_epa_label_fields()
  FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

CREATE TRIGGER trg_clear_product_interval_00_reset
  BEFORE UPDATE ON public.products
  FOR EACH ROW WHEN (OLD.epa_registration IS DISTINCT FROM NEW.epa_registration)
  EXECUTE FUNCTION public.track_product_epa_label_fields();
CREATE TRIGGER trg_clear_product_interval_01_rei
  BEFORE UPDATE OF rei_hours ON public.products
  FOR EACH ROW WHEN (OLD.epa_registration IS DISTINCT FROM NEW.epa_registration)
  EXECUTE FUNCTION public.track_product_epa_label_fields('rei_hours');
CREATE TRIGGER trg_clear_product_interval_02_phi
  BEFORE UPDATE OF phi_days ON public.products
  FOR EACH ROW WHEN (OLD.epa_registration IS DISTINCT FROM NEW.epa_registration)
  EXECUTE FUNCTION public.track_product_epa_label_fields('phi_days');
CREATE TRIGGER trg_clear_product_interval_03_rate
  BEFORE UPDATE OF max_label_rate ON public.products
  FOR EACH ROW WHEN (OLD.epa_registration IS DISTINCT FROM NEW.epa_registration)
  EXECUTE FUNCTION public.track_product_epa_label_fields('max_label_rate');

CREATE OR REPLACE FUNCTION public.clear_product_interval_not_applicable() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $function$
DECLARE
  c_epa_format constant text := '^[1-9][0-9]{0,5}-[1-9][0-9]{0,4}(-[1-9][0-9]{0,5})?$';
  v_old_epa text;
  v_new_epa text;
  v_written_fields text[];
BEGIN
  -- Same spelling rule as _normalize_epa_registration, inlined: this runs as the saving user, who may not call it.
  IF TG_OP = 'UPDATE' THEN
    v_old_epa := NULLIF(upper(regexp_replace(COALESCE(OLD.epa_registration, ''), '\s', '', 'g')), '');
    v_new_epa := NULLIF(upper(regexp_replace(COALESCE(NEW.epa_registration, ''), '\s', '', 'g')), '');
  END IF;
  IF v_old_epa ~ c_epa_format AND v_new_epa ~ c_epa_format AND v_new_epa <> v_old_epa THEN
    v_written_fields := string_to_array(current_setting('app.product_epa_label_fields'), ',');
    IF NOT ('rei_hours' = ANY(v_written_fields)) THEN NEW.rei_hours := NULL; END IF;
    IF NOT ('phi_days' = ANY(v_written_fields)) THEN NEW.phi_days := NULL; END IF;
    IF NOT ('max_label_rate' = ANY(v_written_fields)) THEN NEW.max_label_rate := NULL; END IF;
    IF NEW.max_label_rate IS NULL THEN NEW.max_label_rate_unit := NULL; END IF;
  END IF;
  IF v_new_epa IS DISTINCT FROM v_old_epa THEN
    IF NEW.rei_not_applicable IS NOT DISTINCT FROM OLD.rei_not_applicable THEN NEW.rei_not_applicable := false; END IF;
    IF NEW.phi_not_applicable IS NOT DISTINCT FROM OLD.phi_not_applicable THEN NEW.phi_not_applicable := false; END IF;
  END IF;
  IF NEW.rei_hours IS NOT NULL THEN NEW.rei_not_applicable := false; END IF;
  IF NEW.phi_days IS NOT NULL THEN NEW.phi_not_applicable := false; END IF;
  RETURN NEW;
END;
$function$;

-- Workbook writes a fixed column list. An omitted JSON key carries the old value
-- forward unless the row replaces an existing EPA number. The public wrapper and grants stay in place.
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
    'max_label_rate', 'use_timings'];
  v_actor uuid := auth.uid();
  v_existing jsonb;
  v_request_fp text;
  v_row jsonb;
  v_changes jsonb;
  c_epa_format constant text := '^[1-9][0-9]{0,5}-[1-9][0-9]{0,4}(-[1-9][0-9]{0,5})?$';
  v_old_epa text;
  v_new_epa text;
  v_epa_replaced boolean;
  v_product public.products%ROWTYPE;
  v_saved public.products%ROWTYPE;
  v_cleared text[];
  v_stale text[] := ARRAY[]::text[];
  v_invalid text[] := ARRAY[]::text[];
  v_bad_unit text[] := ARRAY[]::text[];
  v_incomplete_rate text[] := ARRAY[]::text[];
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
    v_old_epa := public._normalize_epa_registration(v_product.epa_registration);
    v_new_epa := public._normalize_epa_registration(v_changes->>'epa_registration');
    v_epa_replaced := COALESCE(v_old_epa ~ c_epa_format AND v_new_epa ~ c_epa_format AND v_old_epa <> v_new_epa, false);
    IF v_row->>'setup_fingerprint' IS DISTINCT FROM public._product_setup_fingerprint(v_product) THEN
      v_stale := v_stale || v_product.product_name;
    ELSIF v_epa_replaced AND v_changes ?| ARRAY['max_label_rate', 'max_label_rate_unit']
          AND (NULLIF(btrim(v_changes->>'max_label_rate'), '') IS NULL)
          <> (NULLIF(btrim(v_changes->>'max_label_rate_unit'), '') IS NULL) THEN
      v_incomplete_rate := v_incomplete_rate || v_product.product_name;
    ELSIF EXISTS (SELECT 1 FROM jsonb_each(v_changes) c
                  WHERE (c.key = ANY(c_text) AND jsonb_typeof(c.value) NOT IN ('string', 'null'))
                     OR (c.key = ANY(c_text) AND length(c.value #>> '{}') > 5000)
                     OR (c.key = 'is_rup' AND jsonb_typeof(c.value) <> 'boolean')
                     OR (c.key IN ('rei_hours', 'phi_days') AND jsonb_typeof(c.value) <> 'null'
                         AND (jsonb_typeof(c.value) <> 'number' OR (c.value #>> '{}') !~ '^[0-9]{1,9}$'))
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
    -- when the row supplies a maximum or its unit. An omitted legacy pair clears on EPA replacement.
    ELSIF (v_changes ? 'max_label_rate' OR v_changes ? 'max_label_rate_unit')
          AND (CASE WHEN v_changes ? 'max_label_rate' THEN NULLIF(btrim(v_changes->>'max_label_rate'), '') IS NOT NULL
                ELSE NOT v_epa_replaced AND v_product.max_label_rate IS NOT NULL END)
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
    RAISE EXCEPTION 'PRODUCT_SETUP_INVALID: a value has the wrong type (yes/no, whole number, decimal, or a container size above 0): %',
      array_to_string(v_invalid[1:20], ', ');
  END IF;
  IF cardinality(v_bad_unit) > 0 THEN
    RAISE EXCEPTION 'PRODUCT_SETUP_INVALID: a maximum label rate needs a unit of oz, pt, qt, gal, lb, ton, g, kg, l or ml (per acre): %',
      array_to_string(v_bad_unit[1:20], ', ');
  END IF;

  IF cardinality(v_incomplete_rate) > 0 THEN
    RAISE EXCEPTION 'PRODUCT_SETUP_INVALID: enter a maximum label rate with its unit when replacing an EPA number: %',
      array_to_string(v_incomplete_rate[1:20], ', ');
  END IF;

  BEGIN
    FOR v_row IN SELECT r FROM jsonb_array_elements(p_rows) r LOOP
      v_changes := v_row->'changes';
      SELECT * INTO v_product FROM public.products WHERE id = (v_row->>'product_id')::uuid;
      v_version_before := v_product.pricing_version;
      v_old_epa := public._normalize_epa_registration(v_product.epa_registration);
      v_new_epa := public._normalize_epa_registration(v_changes->>'epa_registration');
      v_epa_replaced := COALESCE(v_old_epa ~ c_epa_format AND v_new_epa ~ c_epa_format AND v_old_epa <> v_new_epa, false);
      UPDATE public.products p SET
        product_name = CASE WHEN v_changes ? 'product_name' THEN NULLIF(btrim(v_changes->>'product_name'), '') ELSE p.product_name END,
        sku = CASE WHEN v_changes ? 'sku' THEN NULLIF(btrim(v_changes->>'sku'), '') ELSE p.sku END,
        category = CASE WHEN v_changes ? 'category' THEN NULLIF(btrim(v_changes->>'category'), '') ELSE p.category END,
        manufacturer = CASE WHEN v_changes ? 'manufacturer' THEN NULLIF(btrim(v_changes->>'manufacturer'), '') ELSE p.manufacturer END,
        container_type = CASE WHEN v_changes ? 'container_type' THEN NULLIF(btrim(v_changes->>'container_type'), '') ELSE p.container_type END,
        epa_registration = CASE WHEN v_changes ? 'epa_registration' THEN NULLIF(btrim(v_changes->>'epa_registration'), '') ELSE p.epa_registration END,
        signal_word = CASE WHEN v_changes ? 'signal_word' THEN NULLIF(btrim(v_changes->>'signal_word'), '') ELSE p.signal_word END,
        max_label_rate_unit = CASE WHEN v_changes ? 'max_label_rate_unit' THEN NULLIF(btrim(v_changes->>'max_label_rate_unit'), '') WHEN NOT v_epa_replaced THEN p.max_label_rate_unit END,
        notes = CASE WHEN v_changes ? 'notes' THEN NULLIF(btrim(v_changes->>'notes'), '') ELSE p.notes END,
        internal_notes = CASE WHEN v_changes ? 'internal_notes' THEN NULLIF(btrim(v_changes->>'internal_notes'), '') ELSE p.internal_notes END,
        quoting_notes = CASE WHEN v_changes ? 'quoting_notes' THEN NULLIF(btrim(v_changes->>'quoting_notes'), '') ELSE p.quoting_notes END,
        container_size = CASE WHEN v_changes ? 'container_size' THEN NULLIF(btrim(v_changes->>'container_size'), '')::numeric ELSE p.container_size END,
        max_label_rate = CASE WHEN v_changes ? 'max_label_rate' THEN NULLIF(btrim(v_changes->>'max_label_rate'), '')::numeric WHEN NOT v_epa_replaced THEN p.max_label_rate END,
        rei_hours = CASE WHEN v_changes ? 'rei_hours' THEN (v_changes->>'rei_hours')::integer WHEN NOT v_epa_replaced THEN p.rei_hours END,
        phi_days = CASE WHEN v_changes ? 'phi_days' THEN (v_changes->>'phi_days')::integer WHEN NOT v_epa_replaced THEN p.phi_days END,
        is_rup = CASE WHEN v_changes ? 'is_rup' THEN (v_changes->>'is_rup')::boolean ELSE p.is_rup END,
        use_timings = CASE WHEN v_changes ? 'use_timings'
          THEN ARRAY(SELECT jsonb_array_elements_text(v_changes->'use_timings')) ELSE p.use_timings END,
        updated_at = now()
      WHERE p.id = (v_row->>'product_id')::uuid
      RETURNING p.* INTO v_saved;
      v_version_after := v_saved.pricing_version;
      v_cleared := ARRAY[]::text[];
      IF v_epa_replaced THEN
        v_cleared := array_remove(ARRAY[
          CASE WHEN v_product.rei_hours IS NOT NULL AND v_saved.rei_hours IS NULL THEN 'rei_hours' END,
          CASE WHEN v_product.phi_days IS NOT NULL AND v_saved.phi_days IS NULL THEN 'phi_days' END,
          CASE WHEN (v_product.max_label_rate IS NOT NULL OR v_product.max_label_rate_unit IS NOT NULL)
            AND v_saved.max_label_rate IS NULL AND v_saved.max_label_rate_unit IS NULL THEN 'max_label_rate' END
        ], NULL);
      END IF;
      v_results := v_results || jsonb_build_object('product_id', v_row->>'product_id',
        'product_name', v_saved.product_name, 'cleared', v_cleared,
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

-- Label Review also writes a fixed column list. Preserve only applied draft values
-- for a new EPA identity, including an applied value equal to the previous one.
CREATE OR REPLACE FUNCTION public._commit_label_draft_replay_impl_20261015(
  p_draft_id        uuid,
  p_decision        text,        -- 'accepted' | 'edited' | 'rejected'
  -- edited values (used only when p_decision = 'edited'; pass NULL to skip a field)
  p_signal_word          text     DEFAULT NULL,
  p_rei_hours            integer  DEFAULT NULL,
  p_phi_days             integer  DEFAULT NULL,
  p_epa_registration     text     DEFAULT NULL,
  p_max_label_rate       numeric  DEFAULT NULL,
  p_max_label_rate_unit  text     DEFAULT NULL,
  p_force_overwrite  boolean  DEFAULT false,
  p_idempotency_key  text     DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id  uuid := auth.uid();
  v_cached   jsonb;
  v_draft    product_label_drafts%ROWTYPE;
  v_product  products%ROWTYPE;
  v_new_sw   text;
  v_new_rei  integer;
  v_new_phi  integer;
  v_new_epa  text;
  v_new_mlr  numeric;
  v_new_mlru text;
  c_epa_format constant text := '^[1-9][0-9]{0,5}-[1-9][0-9]{0,4}(-[1-9][0-9]{0,5})?$';
  v_old_epa_key text;
  v_new_epa_key text;
  v_epa_replaced boolean;
  v_skipped  text[] := '{}';
  v_applied  text[] := '{}';
  v_cleared  text[] := '{}';
  v_skip_reasons jsonb := '{}'::jsonb;
  v_result   jsonb;
BEGIN
  -- Auth gate
  IF NOT EXISTS (
    SELECT 1 FROM profiles WHERE id = v_user_id AND role = 'admin' AND is_active = true
  ) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: admin role required';
  END IF;

  -- Validate decision
  IF p_decision NOT IN ('accepted', 'edited', 'rejected') THEN
    RAISE EXCEPTION 'INVALID_DECISION: must be accepted, edited, or rejected';
  END IF;

  -- Idempotency
  IF p_idempotency_key IS NOT NULL THEN
    SELECT result INTO v_cached
    FROM idempotency_keys
    WHERE idempotency_key = p_idempotency_key
      AND operation       = 'commit_label_draft';
    IF FOUND THEN
      RETURN v_cached;
    END IF;
  END IF;

  -- Load draft (with lock for safety)
  SELECT * INTO v_draft FROM product_label_drafts WHERE id = p_draft_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DRAFT_NOT_FOUND: %', p_draft_id;
  END IF;

  -- Don't re-commit already-decided drafts (unless idempotency key matched above)
  IF v_draft.status IN ('accepted', 'edited', 'rejected') THEN
    RAISE EXCEPTION 'DRAFT_ALREADY_DECIDED: draft % has status %', p_draft_id, v_draft.status;
  END IF;

  -- Load product
  SELECT * INTO v_product FROM products WHERE id = v_draft.product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PRODUCT_NOT_FOUND: %', v_draft.product_id;
  END IF;

  -- For accepted/edited: resolve which values to write
  IF p_decision IN ('accepted', 'edited') THEN
    -- Use edited override if provided, else draft value
    IF p_decision = 'edited' THEN
      v_new_sw   := p_signal_word;
      v_new_rei  := p_rei_hours;
      v_new_phi  := p_phi_days;
      v_new_epa  := p_epa_registration;
      v_new_mlr  := p_max_label_rate;
      v_new_mlru := p_max_label_rate_unit;
    ELSE
      v_new_sw   := v_draft.signal_word;
      v_new_rei  := v_draft.rei_hours;
      v_new_phi  := v_draft.phi_days;
      v_new_epa  := v_draft.epa_registration;
      v_new_mlr  := v_draft.max_label_rate;
      v_new_mlru := v_draft.max_label_rate_unit;
    END IF;

    -- Non-negativity guard on the RESOLVED values (authoritative — runs before any
    -- write to products). A negative regulatory interval/rate is a safety-impossible
    -- value and must never reach the products table, even via the 'edited' path.
    IF v_new_rei IS NOT NULL AND v_new_rei < 0 THEN
      RAISE EXCEPTION 'INVALID_LABEL_VALUE: rei_hours must be >= 0 (got %)', v_new_rei;
    END IF;
    IF v_new_phi IS NOT NULL AND v_new_phi < 0 THEN
      RAISE EXCEPTION 'INVALID_LABEL_VALUE: phi_days must be >= 0 (got %)', v_new_phi;
    END IF;
    IF v_new_mlr IS NOT NULL AND v_new_mlr < 0 THEN
      RAISE EXCEPTION 'INVALID_LABEL_VALUE: max_label_rate must be >= 0 (got %)', v_new_mlr;
    END IF;

    -- Normalize blank text to NULL so an empty string is treated as "no value" everywhere below
    -- (skip decision, empty/no-values guards, and what we store). The UI already sends '' as null,
    -- but this also covers OCR/bulk-created drafts and products carrying a blank string.
    v_new_sw   := NULLIF(btrim(v_new_sw), '');
    v_new_epa  := NULLIF(btrim(v_new_epa), '');
    v_new_mlru := NULLIF(btrim(v_new_mlru), '');

    -- Empty-decision guard: an accept/edit with NO resolved values is a no-op that
    -- would mark the draft 'decided' while writing nothing. Reject it so a value-less
    -- draft (e.g. a fresh "New Draft" or a needs_manual row) can't leave the queue
    -- without the admin actually entering values first.
    IF v_new_sw IS NULL AND v_new_rei IS NULL AND v_new_phi IS NULL
       AND v_new_epa IS NULL AND v_new_mlr IS NULL AND v_new_mlru IS NULL THEN
      RAISE EXCEPTION 'NO_VALUES_TO_APPLY: % decision has no values to write — enter values before accepting', p_decision;
    END IF;

    -- Resolve the EPA decision first. Proposed label values belong to the replacement label.
    v_old_epa_key := public._normalize_epa_registration(v_product.epa_registration);
    IF v_new_epa IS NOT NULL THEN
      IF NOT COALESCE(v_old_epa_key ~ c_epa_format, false) OR p_force_overwrite THEN
        v_applied := array_append(v_applied, 'epa_registration');
      ELSE
        v_skipped := array_append(v_skipped, 'epa_registration');
        v_new_epa := v_product.epa_registration;
      END IF;
    END IF;
    v_new_epa_key := public._normalize_epa_registration(v_new_epa);
    v_epa_replaced := COALESCE(v_old_epa_key ~ c_epa_format AND v_new_epa_key ~ c_epa_format
      AND v_old_epa_key <> v_new_epa_key, false);

    -- Keep filled fields unless forced or the proposed intervals belong to a replacement label.
    -- signal_word
    IF v_new_sw IS NOT NULL THEN
      IF NULLIF(btrim(v_product.signal_word), '') IS NULL OR p_force_overwrite THEN
        v_applied := array_append(v_applied, 'signal_word');
      ELSE
        v_skipped := array_append(v_skipped, 'signal_word');
        v_new_sw  := v_product.signal_word; -- keep existing
      END IF;
    END IF;
    -- rei_hours
    IF v_new_rei IS NOT NULL THEN
      IF v_product.rei_hours IS NULL OR p_force_overwrite OR v_epa_replaced THEN
        v_applied := array_append(v_applied, 'rei_hours');
      ELSE
        v_skipped := array_append(v_skipped, 'rei_hours');
        v_new_rei := v_product.rei_hours;
      END IF;
    END IF;
    -- phi_days
    IF v_new_phi IS NOT NULL THEN
      IF v_product.phi_days IS NULL OR p_force_overwrite OR v_epa_replaced THEN
        v_applied := array_append(v_applied, 'phi_days');
      ELSE
        v_skipped := array_append(v_skipped, 'phi_days');
        v_new_phi := v_product.phi_days;
      END IF;
    END IF;
    -- max_label_rate + max_label_rate_unit (ATOMIC PAIR — only ever written TOGETHER, from ONE source.
    -- A one-sided draft (rate without unit, or unit without rate) is never partially applied, so a new
    -- unit can never glue onto an old rate (or vice versa), even under force-overwrite.)
    IF v_new_mlr IS NOT NULL OR v_new_mlru IS NOT NULL THEN
      IF v_new_mlr IS NOT NULL AND v_new_mlru IS NOT NULL
         AND ((v_product.max_label_rate IS NULL AND v_product.max_label_rate_unit IS NULL) OR p_force_overwrite OR v_epa_replaced) THEN
        -- Apply both sides from the same label.
        v_applied := array_append(v_applied, 'max_label_rate');
        v_applied := array_append(v_applied, 'max_label_rate_unit');
      ELSE
        -- Skip a one-sided pair and carry forward existing values only for the same label.
        IF v_new_mlr  IS NOT NULL THEN v_skipped := array_append(v_skipped, 'max_label_rate'); END IF;
        IF v_new_mlru IS NOT NULL THEN v_skipped := array_append(v_skipped, 'max_label_rate_unit'); END IF;
        IF v_epa_replaced THEN
          v_skip_reasons := jsonb_build_object(CASE WHEN v_new_mlr IS NOT NULL THEN 'max_label_rate'
            ELSE 'max_label_rate_unit' END, 'Enter a maximum label rate and its unit together.');
        END IF;
        v_new_mlr  := CASE WHEN NOT v_epa_replaced THEN v_product.max_label_rate END;
        v_new_mlru := CASE WHEN NOT v_epa_replaced THEN v_product.max_label_rate_unit END;
      END IF;
    END IF;

    -- Nothing was actually applied (every proposed field was skipped as already-filled, or only a
    -- one-sided max-rate pair was supplied) -> reject so the draft is NOT closed without writing anything.
    -- (The earlier empty-decision guard catches a value-less draft; this catches a draft that HAD values
    -- but where all of them ended up skipped — e.g. a lone rate without a unit.)
    IF array_length(v_applied, 1) IS NULL THEN
      RAISE EXCEPTION 'NO_VALUES_TO_APPLY: nothing was applied (all proposed fields were skipped as already-filled, or formed a one-sided max-rate pair) — nothing to accept';
    END IF;

    IF v_epa_replaced THEN
      v_cleared := array_remove(ARRAY[
        CASE WHEN v_product.rei_hours IS NOT NULL AND v_new_rei IS NULL THEN 'rei_hours' END,
        CASE WHEN v_product.phi_days IS NOT NULL AND v_new_phi IS NULL THEN 'phi_days' END,
        CASE WHEN (v_product.max_label_rate IS NOT NULL OR v_product.max_label_rate_unit IS NOT NULL)
          AND v_new_mlr IS NULL AND v_new_mlru IS NULL THEN 'max_label_rate' END
      ], NULL);
    END IF;

    -- The products AFTER trigger records the old and new values in product_change_history.
    -- Write to products
    UPDATE products
    SET
      signal_word         = COALESCE(v_new_sw,   signal_word),
      rei_hours           = CASE WHEN v_epa_replaced THEN v_new_rei ELSE COALESCE(v_new_rei,  rei_hours) END,
      phi_days            = CASE WHEN v_epa_replaced THEN v_new_phi ELSE COALESCE(v_new_phi,  phi_days) END,
      epa_registration    = COALESCE(v_new_epa,  epa_registration),
      max_label_rate      = CASE WHEN v_epa_replaced THEN v_new_mlr ELSE COALESCE(v_new_mlr,  max_label_rate) END,
      max_label_rate_unit = CASE WHEN v_epa_replaced THEN v_new_mlru ELSE COALESCE(v_new_mlru, max_label_rate_unit) END,
      updated_at          = now()
    WHERE id = v_draft.product_id;
  END IF;

  -- Mark draft as decided. For accept/edit store the FINAL resolved values (v_new_*) that reflect what
  -- the product actually holds now (applied fields = the written value; skipped fields = the existing
  -- product value) — NEVER the raw proposed edits, so the queue can't display a value as saved when it
  -- was actually skipped. For 'rejected', leave the drafted values untouched.
  UPDATE product_label_drafts
  SET status      = p_decision,
      reviewed_by  = v_user_id,
      reviewed_at  = now(),
      signal_word          = CASE WHEN p_decision = 'rejected' THEN signal_word         ELSE v_new_sw   END,
      rei_hours            = CASE WHEN p_decision = 'rejected' THEN rei_hours            ELSE v_new_rei  END,
      phi_days             = CASE WHEN p_decision = 'rejected' THEN phi_days             ELSE v_new_phi  END,
      epa_registration     = CASE WHEN p_decision = 'rejected' THEN epa_registration     ELSE v_new_epa  END,
      max_label_rate       = CASE WHEN p_decision = 'rejected' THEN max_label_rate       ELSE v_new_mlr  END,
      max_label_rate_unit  = CASE WHEN p_decision = 'rejected' THEN max_label_rate_unit  ELSE v_new_mlru END
  WHERE id = p_draft_id;

  v_result := jsonb_build_object(
    'draft_id',   p_draft_id,
    'product_id', v_draft.product_id,
    'decision',   p_decision,
    'applied',    to_jsonb(v_applied),
    'skipped',    to_jsonb(v_skipped),
    'skip_reasons', v_skip_reasons,
    'cleared',    to_jsonb(v_cleared)
  );

  -- Store idempotency
  IF p_idempotency_key IS NOT NULL THEN
    INSERT INTO idempotency_keys (idempotency_key, operation, result)
    VALUES (p_idempotency_key, 'commit_label_draft', v_result)
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN v_result;
END;
$$;

DO $postflight$
DECLARE
  v_writer regprocedure;
BEGIN
  IF (SELECT count(*) FROM pg_trigger
       WHERE tgrelid = 'public.products'::regclass
         AND tgfoid = 'public.track_product_epa_label_fields()'::regprocedure
         AND tgenabled = 'O' AND NOT tgisinternal
         AND tgname IN ('trg_clear_product_interval_00_reset', 'trg_clear_product_interval_01_rei',
                        'trg_clear_product_interval_02_phi', 'trg_clear_product_interval_03_rate')) <> 4 THEN
    RAISE EXCEPTION 'POSTFLIGHT_PRODUCT_LABEL_TRACKERS: expected four enabled product label tracking triggers';
  END IF;

  FOR v_writer IN SELECT unnest(ARRAY[
    'public._apply_product_setup_update(jsonb,uuid,text)'::regprocedure,
    'public._commit_label_draft_replay_impl_20261015(uuid,text,text,integer,integer,text,numeric,text,boolean,text)'::regprocedure
  ]) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc
                   WHERE oid = v_writer AND prosecdef AND proowner = 'postgres'::regrole
                     AND proconfig = ARRAY['search_path=public, pg_temp'])
       OR EXISTS (SELECT 1 FROM pg_proc p,
                    aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                  WHERE p.oid = v_writer AND a.grantee <> p.proowner) THEN
      RAISE EXCEPTION 'POSTFLIGHT_PRODUCT_LABEL_WRITER_SECURITY: unexpected settings or grants on %', v_writer;
    END IF;
  END LOOP;
END;
$postflight$;
