-- #2952 part 2: clear prior-label values when a product changes EPA identity.
-- Written 2026-12-04. STATUS: NOT APPLIED (local candidate). See its migration record for apply status.
-- Order: after Product Detail #3074 and #2952 part 1 are deployed.
-- Rollback: re-emit the four predecessor bodies referenced below in a reviewed migration.
-- Keep product_label_value_history and its read access for existing report readers.
-- Values cleared by later product edits are not restored by rolling back the functions.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE epa_label_values_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE
  v_expected record;
BEGIN
  IF to_regclass('pg_temp.epa_label_values_tx') IS NULL THEN
    RAISE EXCEPTION 'EPA_LABEL_VALUES_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.epa_label_values_tx) IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'EPA_LABEL_VALUES_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF to_regprocedure('public._epa_norm(text)') IS NULL
     OR to_regprocedure('public._normalize_epa_registration(text)') IS NULL
     OR to_regclass('public.job_product_epa') IS NULL THEN
    RAISE EXCEPTION 'EPA_LABEL_VALUES_PREFLIGHT: KI-195 kept EPA history is required';
  END IF;

  -- The trigger is from 20270303130000. The label and workbook bodies were renamed in
  -- 20261114200000 and 20261107130000, respectively, with their original bodies intact.
  FOR v_expected IN SELECT * FROM (VALUES
    ('public.clear_product_interval_not_applicable()', '7158794eb32704271257d42cd61b28d6'),
    ('public._commit_label_draft_replay_impl_20261015(uuid,text,text,integer,integer,text,numeric,text,boolean,text)', 'dee9e34de43295efc9b7aa1bf6a8d809'),
    ('public._apply_product_setup_update(jsonb,uuid,text)', '9c1385aa3c9ce2c40f48415195db79b5'),
    ('public.get_job_proof_data(uuid,uuid)', '4cd0d1e134bef72ed51db34577629c2a') -- 20270225193000
  ) AS expected(signature, body_md5) LOOP
    IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
         WHERE oid = to_regprocedure(v_expected.signature)) IS DISTINCT FROM v_expected.body_md5 THEN
      RAISE EXCEPTION 'EPA_LABEL_VALUES_PREFLIGHT: predecessor body changed for %', v_expected.signature;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace AND proname = 'get_job_proof_data') <> 1
     OR NOT EXISTS (
       SELECT 1 FROM pg_proc p WHERE p.oid = 'public.get_job_proof_data(uuid,uuid)'::regprocedure
         AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.provolatile = 's'
         AND p.proconfig = ARRAY['search_path=public, extensions, pg_temp']
     ) THEN
    RAISE EXCEPTION 'EPA_LABEL_VALUES_PREFLIGHT: get_job_proof_data attributes changed';
  END IF;
END;
$preflight$;

CREATE TABLE public.product_label_value_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL, -- No foreign key: deleting a product must preserve its label history.
  epa_registration text,
  rei_hours integer,
  phi_days integer,
  rei_not_applicable boolean NOT NULL DEFAULT false,
  phi_not_applicable boolean NOT NULL DEFAULT false,
  signal_word text,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX product_label_value_history_product_recorded_idx
  ON public.product_label_value_history (product_id, recorded_at);
COMMENT ON TABLE public.product_label_value_history IS
  'Insert-only prior label values captured when a product changes EPA identity, for reprinting sprayed jobs.';
ALTER TABLE public.product_label_value_history ENABLE ROW LEVEL SECURITY;
-- These are public product label values, with no job, customer or pricing data.
CREATE POLICY product_label_value_history_select ON public.product_label_value_history
  FOR SELECT TO authenticated USING ((SELECT public.is_active_profile()));

-- Strip inherited default grants, including grants to reporting roles, as in KI-195.
DO $strip_grants$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT DISTINCT c.relname, CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(g.rolname) END AS who
             FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
             LEFT JOIN pg_roles g ON g.oid = a.grantee
            WHERE c.oid = 'public.product_label_value_history'::regclass
              AND a.grantee <> c.relowner LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM %s', r.relname, r.who);
  END LOOP;
END
$strip_grants$;
GRANT SELECT ON public.product_label_value_history TO authenticated;

-- CREATE OR REPLACE retains each function owner and EXECUTE grants.

-- The trigger owner can append history while product updates remain subject to the caller's permissions.
CREATE OR REPLACE FUNCTION public.clear_product_interval_not_applicable() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
BEGIN
  -- Preserve the existing product identity comparison. Store the EPA spelling that KI-195 keeps on jobs.
  IF TG_OP = 'UPDATE' AND NULLIF(upper(regexp_replace(COALESCE(NEW.epa_registration, ''), '\s', '', 'g')), '')
       IS DISTINCT FROM NULLIF(upper(regexp_replace(COALESCE(OLD.epa_registration, ''), '\s', '', 'g')), '') THEN
    INSERT INTO public.product_label_value_history
      (product_id, epa_registration, rei_hours, phi_days, rei_not_applicable, phi_not_applicable, signal_word)
    VALUES (OLD.id, public._epa_norm(OLD.epa_registration), OLD.rei_hours, OLD.phi_days,
            OLD.rei_not_applicable, OLD.phi_not_applicable, OLD.signal_word);
    IF NEW.rei_hours IS NOT DISTINCT FROM OLD.rei_hours THEN NEW.rei_hours := NULL; END IF;
    IF NEW.phi_days IS NOT DISTINCT FROM OLD.phi_days THEN NEW.phi_days := NULL; END IF;
    IF NEW.max_label_rate IS NOT DISTINCT FROM OLD.max_label_rate THEN NEW.max_label_rate := NULL; END IF;
    IF NEW.max_label_rate_unit IS NOT DISTINCT FROM OLD.max_label_rate_unit THEN NEW.max_label_rate_unit := NULL; END IF;
    IF NEW.rei_not_applicable IS NOT DISTINCT FROM OLD.rei_not_applicable THEN NEW.rei_not_applicable := false; END IF;
    IF NEW.phi_not_applicable IS NOT DISTINCT FROM OLD.phi_not_applicable THEN NEW.phi_not_applicable := false; END IF;
    IF NEW.signal_word IS NOT DISTINCT FROM OLD.signal_word THEN
      NEW.signal_word := NULL;
    END IF;
  END IF;
  IF NEW.rei_hours IS NOT NULL THEN NEW.rei_not_applicable := false; END IF;
  IF NEW.phi_days IS NOT NULL THEN NEW.phi_not_applicable := false; END IF;
  RETURN NEW;
END;
$function$;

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
  v_current_epa text;
  v_label_epa text;
  v_changes_epa boolean;
  v_has_values boolean;
  v_skipped  text[] := '{}';
  v_applied  text[] := '{}';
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

    v_has_values := v_new_sw IS NOT NULL OR v_new_rei IS NOT NULL OR v_new_phi IS NOT NULL
      OR v_new_epa IS NOT NULL OR v_new_mlr IS NOT NULL OR v_new_mlru IS NOT NULL;

    -- No-overwrite guard: if product field is non-empty and p_force_overwrite=false → skip that field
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
      IF v_product.rei_hours IS NULL OR p_force_overwrite THEN
        v_applied := array_append(v_applied, 'rei_hours');
      ELSE
        v_skipped := array_append(v_skipped, 'rei_hours');
        v_new_rei := v_product.rei_hours;
      END IF;
    END IF;
    -- phi_days
    IF v_new_phi IS NOT NULL THEN
      IF v_product.phi_days IS NULL OR p_force_overwrite THEN
        v_applied := array_append(v_applied, 'phi_days');
      ELSE
        v_skipped := array_append(v_skipped, 'phi_days');
        v_new_phi := v_product.phi_days;
      END IF;
    END IF;
    -- epa_registration
    IF v_new_epa IS NOT NULL THEN
      IF NULLIF(btrim(v_product.epa_registration), '') IS NULL OR p_force_overwrite THEN
        v_applied := array_append(v_applied, 'epa_registration');
      ELSE
        v_skipped := array_append(v_skipped, 'epa_registration');
        v_new_epa := v_product.epa_registration;
      END IF;
    END IF;
    -- max_label_rate + max_label_rate_unit (ATOMIC PAIR — only ever written TOGETHER, from ONE source.
    -- A one-sided draft (rate without unit, or unit without rate) is never partially applied, so a new
    -- unit can never glue onto an old rate (or vice versa), even under force-overwrite.)
    IF v_new_mlr IS NOT NULL OR v_new_mlru IS NOT NULL THEN
      IF v_new_mlr IS NOT NULL AND v_new_mlru IS NOT NULL
         AND ((v_product.max_label_rate IS NULL AND v_product.max_label_rate_unit IS NULL) OR p_force_overwrite) THEN
        -- both sides present AND (target pair empty OR explicit force): apply the pair together
        v_applied := array_append(v_applied, 'max_label_rate');
        v_applied := array_append(v_applied, 'max_label_rate_unit');
      ELSE
        -- one-sided draft, OR target pair non-empty without force: skip the pair, keep the existing pair intact
        IF v_new_mlr  IS NOT NULL THEN v_skipped := array_append(v_skipped, 'max_label_rate'); END IF;
        IF v_new_mlru IS NOT NULL THEN v_skipped := array_append(v_skipped, 'max_label_rate_unit'); END IF;
        v_new_mlr  := v_product.max_label_rate;       -- revert BOTH to existing so the stored pair stays consistent
        v_new_mlru := v_product.max_label_rate_unit;
      END IF;
    END IF;

    -- Empty-decision guard: an accept/edit with NO resolved values is a no-op that
    -- would mark the draft 'decided' while writing nothing. Reject it so a value-less
    -- draft (e.g. a fresh "New Draft" or a needs_manual row) can't leave the queue
    -- without the admin actually entering values first.
    IF NOT v_has_values THEN
      RAISE EXCEPTION 'NO_VALUES_TO_APPLY: % decision has no values to write — enter values before accepting', p_decision;
    END IF;

    -- The private snapshot anchors label identity even if an edited review omits or overrides EPA.
    v_current_epa := public._normalize_epa_registration(v_product.epa_registration);
    SELECT COALESCE(public._normalize_epa_registration(t.epa_registration),
                    public._normalize_epa_registration(t.product_epa_registration))
      INTO v_label_epa
      FROM public.label_draft_targets t WHERE t.draft_id = v_draft.id;
    IF NOT FOUND THEN
      v_label_epa := public._normalize_epa_registration(v_draft.epa_registration);
    END IF;
    v_changes_epa := 'epa_registration' = ANY(v_applied)
      AND (public._normalize_epa_registration(v_new_epa) IS DISTINCT FROM v_current_epa);
    -- A skipped label value would still be cleared by the EPA change. On a product with no
    -- EPA, a manual draft can set its first number if the edit carries only the EPA.
    IF (v_changes_epa AND (v_applied || v_skipped) && ARRAY['signal_word', 'rei_hours', 'phi_days',
                                                          'max_label_rate', 'max_label_rate_unit'])
       OR (v_label_epa IS NULL AND NOT (v_current_epa IS NULL AND v_changes_epa))
       OR (v_label_epa IS NOT NULL AND v_label_epa IS DISTINCT FROM v_current_epa
           AND NOT (v_changes_epa AND public._normalize_epa_registration(v_new_epa) IS NOT DISTINCT FROM v_label_epa)) THEN
      RAISE EXCEPTION 'save the new EPA number first, then review a fresh draft from that label';
    END IF;

    -- Nothing was actually applied (every proposed field was skipped as already-filled, or only a
    -- one-sided max-rate pair was supplied) -> reject so the draft is NOT closed without writing anything.
    -- (The earlier empty-decision guard catches a value-less draft; this catches a draft that HAD values
    -- but where all of them ended up skipped — e.g. a lone rate without a unit.)
    IF array_length(v_applied, 1) IS NULL THEN
      RAISE EXCEPTION 'NO_VALUES_TO_APPLY: nothing was applied (all proposed fields were skipped as already-filled, or formed a one-sided max-rate pair) — nothing to accept';
    END IF;

    -- Write to products
    UPDATE products
    SET
      signal_word         = COALESCE(v_new_sw,   signal_word),
      rei_hours           = COALESCE(v_new_rei,  rei_hours),
      phi_days            = COALESCE(v_new_phi,  phi_days),
      epa_registration    = COALESCE(v_new_epa,  epa_registration),
      max_label_rate      = COALESCE(v_new_mlr,  max_label_rate),
      max_label_rate_unit = COALESCE(v_new_mlru, max_label_rate_unit),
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
    'skipped',    to_jsonb(v_skipped)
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
  v_changes_epa boolean;
  v_product public.products%ROWTYPE;
  v_stale text[] := ARRAY[]::text[];
  v_invalid text[] := ARRAY[]::text[];
  v_bad_unit text[] := ARRAY[]::text[];
  v_epa_label_conflicts text[] := ARRAY[]::text[];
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
                    OR EXISTS (SELECT 1 FROM jsonb_object_keys(r->'changes') k
                               WHERE k <> ALL(c_fields))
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
    v_changes_epa := v_changes ? 'epa_registration'
      AND public._normalize_epa_registration(v_changes->>'epa_registration')
          IS DISTINCT FROM public._normalize_epa_registration(v_product.epa_registration);
    IF v_row->>'setup_fingerprint' IS DISTINCT FROM public._product_setup_fingerprint(v_product) THEN
      v_stale := v_stale || v_product.product_name;
    ELSIF v_changes_epa AND EXISTS (
      SELECT 1 FROM jsonb_each_text(v_changes) c
      WHERE c.key IN ('rei_hours', 'phi_days', 'max_label_rate', 'max_label_rate_unit', 'signal_word')
        AND c.value IS NOT NULL
    ) THEN
      v_epa_label_conflicts := v_epa_label_conflicts || v_product.product_name;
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
    -- when the row sets the maximum or its unit without changing EPA. An EPA change with only
    -- blanks clears every old label value, including a maximum whose unit is explicitly cleared.
    ELSIF NOT v_changes_epa AND (v_changes ? 'max_label_rate' OR v_changes ? 'max_label_rate_unit')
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
  IF cardinality(v_epa_label_conflicts) > 0 THEN
    RAISE EXCEPTION 'PRODUCT_SETUP_ROW_REFUSED: %: save the new EPA number first, then review a fresh draft from that label',
      array_to_string(v_epa_label_conflicts[1:20], ', ');
  END IF;
  IF cardinality(v_invalid) > 0 THEN
    RAISE EXCEPTION 'PRODUCT_SETUP_INVALID: a value has the wrong type (yes/no, whole number, decimal, or a container size above 0): %',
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

-- The proof RPC has already checked the active office role and job before this private read.
-- It calls as postgres, so the helper needs no SECURITY DEFINER of its own.
CREATE FUNCTION public._job_product_label_at_spray(p_job_id uuid, p_product_id uuid)
RETURNS TABLE (history_id uuid, rei_hours integer, phi_days integer, signal_word text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $function$
  SELECT h.id, h.rei_hours, h.phi_days, h.signal_word
  FROM public.job_product_epa k
  JOIN LATERAL (
    SELECT history.id, history.epa_registration, history.rei_hours, history.phi_days, history.signal_word
    FROM public.product_label_value_history history
    WHERE history.product_id = k.product_id AND history.recorded_at > k.recorded_at
    ORDER BY history.recorded_at, history.id
    LIMIT 1
  ) h ON public._normalize_epa_registration(h.epa_registration)
         IS NOT DISTINCT FROM public._normalize_epa_registration(k.epa_registration)
  WHERE k.job_id = p_job_id AND k.product_id = p_product_id AND NOT k.not_recorded;
$function$;
ALTER FUNCTION public._job_product_label_at_spray(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._job_product_label_at_spray(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

CREATE OR REPLACE FUNCTION public.get_job_proof_data(
  p_job_id      uuid,
  p_customer_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_actor               uuid;
  v_role                text;
  v_primary_customer_id uuid;
  v_job                 record;
  v_season              int;
  v_fields              jsonb := '[]'::jsonb;
  v_products            jsonb := '[]'::jsonb;
  v_weather             jsonb := NULL;
  v_result              jsonb;
BEGIN
  -- Role gate (office sending tool — admin/sales_rep). First executable statement.
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  SELECT role INTO v_role FROM profiles WHERE id = v_actor AND is_active = true;
  IF v_role IS NULL OR v_role NOT IN ('admin', 'sales_rep') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required';
  END IF;

  -- Job header + applicator display name. Validates the job exists.
  SELECT j.id, j.job_number, j.status, j.job_date, j.season, j.customer_id, j.applicator_id,
         pr.full_name AS applicator_name
  INTO v_job
  FROM jobs j
  LEFT JOIN profiles pr ON pr.id = j.applicator_id
  WHERE j.id = p_job_id AND j.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'JOB_NOT_FOUND: job % does not exist', p_job_id;
  END IF;
  v_season := v_job.season;
  v_primary_customer_id := v_job.customer_id;

  -- ── Resolve each job field to its OWNING customer (same precedence as the recipient
  -- resolver / get_job_billed_customers): explicit job_field_shares, else
  -- field_billing_defaults, else the job's primary customer. One row per (field) with the
  -- resolved customer_id, so we can filter to p_customer_id when scoping a recipient's proof.
  -- ── Per-field APPLIED acres come from job_applied_record_fields (the real sprayed acres,
  -- the §2/§5 source) joined via job_applied_records; fall back to the field's effective
  -- acres (override > measured > total) only when no applied record treated that field.
  SELECT COALESCE(jsonb_agg(fr ORDER BY (fr->>'sort_order')::int NULLS LAST, fr->>'field_name'), '[]'::jsonb)
  INTO v_fields
  FROM (
    SELECT jsonb_build_object(
      'field_id',         f.id,
      'field_name',       f.field_name,
      'county',           f.county,
      'state',            f.state,
      'acres',            CASE
                            WHEN applied.applied_acres IS NOT NULL
                              THEN GREATEST(applied.applied_acres, 0)
                            ELSE GREATEST(COALESCE(f.override_acres, f.measured_acres, f.total_acres, 0), 0)
                          END,
      'acres_source',     CASE
                            WHEN applied.applied_acres IS NOT NULL THEN 'applied'
                            WHEN f.override_acres IS NOT NULL THEN 'override'
                            WHEN f.measured_acres IS NOT NULL THEN 'measured'
                            WHEN f.total_acres   IS NOT NULL THEN 'total'
                            ELSE NULL END,
      'centroid_geojson', ST_AsGeoJSON(f.centroid)::text,
      'boundary_geojson', ST_AsGeoJSON(COALESCE(f.boundary_geom, f.boundary::geometry))::text,
      'harvest_date',     (
                            SELECT to_char(fch.harvest_date, 'YYYY-MM-DD')
                            FROM field_crop_history fch
                            WHERE fch.field_id = f.id
                              AND (v_season IS NULL OR fch.season = v_season)
                              AND fch.harvest_date IS NOT NULL
                            ORDER BY fch.season DESC NULLS LAST, fch.harvest_date DESC
                            LIMIT 1
                          ),
      'sort_order',       jf.sort_order
    ) AS fr
    FROM job_fields jf
    JOIN fields f ON f.id = jf.field_id
    -- the real sprayed acres for this field on this job (NULL when none recorded)
    LEFT JOIN LATERAL (
      SELECT SUM(rf.applied_acres) AS applied_acres
      FROM job_applied_records r
      JOIN job_applied_record_fields rf
        ON rf.application_record_id = r.id AND rf.field_id = f.id
      WHERE r.job_id = p_job_id AND rf.applied_acres IS NOT NULL
      HAVING SUM(rf.applied_acres) > 0
    ) applied ON true
    WHERE jf.job_id = p_job_id
      -- Scope to a recipient (P1 leak fix), but a field SHARED across MULTIPLE customers must
      -- appear for EACH of its billed customers (not collapse to one owner). Include field f for
      -- p_customer_id when: whole-job preview (NULL); OR p_customer_id holds an explicit share of f;
      -- OR f has NO explicit shares and p_customer_id is f's billing-default; OR f has neither and
      -- p_customer_id is the job's primary customer. A customer with NO claim to f never sees it.
      AND (
        p_customer_id IS NULL
        OR EXISTS (
             SELECT 1 FROM job_field_shares jfs
             WHERE jfs.job_id = p_job_id AND jfs.field_id = f.id AND jfs.customer_id = p_customer_id
           )
        OR (
          NOT EXISTS (SELECT 1 FROM job_field_shares jfs2 WHERE jfs2.job_id = p_job_id AND jfs2.field_id = f.id)
          AND (
            EXISTS (SELECT 1 FROM field_billing_defaults fbd WHERE fbd.field_id = f.id AND fbd.customer_id = p_customer_id)
            OR (
              NOT EXISTS (SELECT 1 FROM field_billing_defaults fbd2 WHERE fbd2.field_id = f.id)
              AND p_customer_id = v_primary_customer_id
            )
          )
        )
      )
  ) s;

  -- ── Products applied (job-wide — the same tank mix went on every field). REI/PHI prefer
  -- job-line values, then the sprayed label if found, then the current product. A history row
  -- can hold blank intervals. The EPA number continues to come from KI-195.
  SELECT COALESCE(jsonb_agg(pr ORDER BY (pr->>'sort_order')::int NULLS LAST, pr->>'product_name'), '[]'::jsonb)
  INTO v_products
  FROM (
    SELECT jsonb_build_object(
      'product_name',     p.product_name,
      'rate_per_acre',    jc.rate_per_acre,
      'rate_unit',        jc.rate_unit,
      'rei_hours',        COALESCE(jc.rei_hours, CASE WHEN h.history_id IS NOT NULL THEN h.rei_hours ELSE p.rei_hours END),
      'phi_days',         COALESCE(jc.phi_days, CASE WHEN h.history_id IS NOT NULL THEN h.phi_days ELSE p.phi_days END),
      'signal_word',      CASE WHEN h.history_id IS NOT NULL THEN h.signal_word ELSE p.signal_word END,
      -- KI-195: the number the job kept for this product (NULL kept too), else the catalog's.
      'epa_registration', CASE WHEN k.job_id IS NULL THEN _epa_norm(p.epa_registration) ELSE k.epa_registration END,
      'epa_kept',         k.job_id IS NOT NULL,
      'epa_not_recorded', COALESCE(k.not_recorded, false),
      'sort_order',       jc.sort_order
    ) AS pr
    FROM job_chemicals jc
    JOIN products p ON p.id = jc.product_id
    LEFT JOIN job_product_epa k ON k.job_id = jc.job_id AND k.product_id = jc.product_id
    LEFT JOIN LATERAL public._job_product_label_at_spray(jc.job_id, jc.product_id) h ON true
    WHERE jc.job_id = p_job_id
  ) s;

  -- ── Weather at application (job-wide). Graceful NULL when not captured. Unchanged.
  SELECT jsonb_build_object(
           'temperature',    ja.temperature,
           'wind_speed',     ja.wind_speed,
           'wind_direction', ja.wind_direction,
           'humidity',       ja.humidity,
           'actual_start',   ja.actual_start_time,
           'actual_end',     ja.actual_end_time
         )
  INTO v_weather
  FROM job_applied_info ja
  WHERE ja.job_id = p_job_id
    AND (ja.temperature IS NOT NULL
         OR ja.wind_speed IS NOT NULL
         OR ja.wind_direction IS NOT NULL
         OR ja.humidity IS NOT NULL)
  ORDER BY ja.updated_at DESC NULLS LAST, ja.created_at DESC
  LIMIT 1;

  v_result := jsonb_build_object(
    'job_id',           v_job.id,
    'job_number',       v_job.job_number,
    'status',           v_job.status,
    'application_date', to_char(v_job.job_date, 'YYYY-MM-DD'),
    'applicator_name',  v_job.applicator_name,
    'scoped_customer_id', p_customer_id,   -- echoes the scope (NULL = whole job)
    'fields',           v_fields,
    'products',         v_products,
    'weather',          v_weather
  );

  RETURN v_result;
END;
$$;

-- caller-analysis: get_job_proof_data :: grants unchanged from 20270225193000; its only callers (FieldApplicationInvoice.tsx preview and per-recipient send) run as authenticated admin/sales_rep and keep EXECUTE
REVOKE EXECUTE ON FUNCTION public.get_job_proof_data(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_job_proof_data(uuid, uuid) TO authenticated, service_role;

DO $postflight$
DECLARE
  v_expected record;
BEGIN
  FOR v_expected IN SELECT * FROM (VALUES
    ('public.clear_product_interval_not_applicable()', 'a5f709929a6fee7c8ddef981ee709a4b', true, 'trigger'::regtype),
    ('public._commit_label_draft_replay_impl_20261015(uuid,text,text,integer,integer,text,numeric,text,boolean,text)', '0e9d89beddd80f98a9d83c7f07285c61', true, 'jsonb'::regtype),
    ('public._apply_product_setup_update(jsonb,uuid,text)', '4319d1b69317e6891eb09975e98a573f', true, 'jsonb'::regtype)
  ) AS expected(signature, body_md5, security_definer, result_type) LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p
       WHERE p.oid = to_regprocedure(v_expected.signature)
         AND md5(replace(p.prosrc, chr(13), '')) = v_expected.body_md5
         AND p.proowner = 'postgres'::regrole AND p.prosecdef = v_expected.security_definer
         AND p.prokind = 'f' AND p.provolatile = 'v' AND p.prorettype = v_expected.result_type
         AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
         AND p.proconfig = ARRAY['search_path=public, pg_temp']
         AND p.proacl = ARRAY['postgres=X/postgres']::aclitem[]
    ) THEN
      RAISE EXCEPTION 'EPA_LABEL_VALUES_POSTFLIGHT: body or attributes changed for %', v_expected.signature;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p WHERE p.oid = 'public._job_product_label_at_spray(uuid,uuid)'::regprocedure
      AND md5(replace(p.prosrc, chr(13), '')) = '1228df6486fd3154db479e619564d343'
      AND p.proowner = 'postgres'::regrole AND NOT p.prosecdef AND p.provolatile = 's' AND p.proretset
      AND p.proconfig = ARRAY['search_path=public, pg_temp']
      AND p.proacl = ARRAY['postgres=X/postgres']::aclitem[]
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_proc p WHERE p.oid = 'public.get_job_proof_data(uuid,uuid)'::regprocedure
      AND md5(replace(p.prosrc, chr(13), '')) = '5f5312715ba37d961b5d516b1b4f3a5f'
      AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'jsonb'::regtype
      AND p.proconfig = ARRAY['search_path=public, extensions, pg_temp']
  ) OR has_function_privilege('anon', 'public.get_job_proof_data(uuid,uuid)', 'EXECUTE')
    OR NOT has_function_privilege('authenticated', 'public.get_job_proof_data(uuid,uuid)', 'EXECUTE')
    OR NOT has_function_privilege('service_role', 'public.get_job_proof_data(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'EPA_LABEL_VALUES_POSTFLIGHT: proof or private history reader body, attributes or grants changed';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
     WHERE c.oid = 'public.product_label_value_history'::regclass
       AND c.relowner = 'postgres'::regrole AND c.relrowsecurity
  ) OR EXISTS (
    SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'public.product_label_value_history'::regclass
       AND a.grantee <> c.relowner
       AND NOT (a.grantee = 'authenticated'::regrole AND a.privilege_type = 'SELECT' AND NOT a.is_grantable)
  ) OR NOT has_table_privilege('authenticated', 'public.product_label_value_history', 'SELECT') THEN
    RAISE EXCEPTION 'EPA_LABEL_VALUES_POSTFLIGHT: history must have RLS and only the authenticated read grant';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
     WHERE t.tgrelid = 'public.products'::regclass
       AND t.tgname = 'trg_clear_product_interval_not_applicable'
       AND t.tgfoid = 'public.clear_product_interval_not_applicable()'::regprocedure
       AND t.tgenabled = 'O' AND NOT t.tgisinternal AND t.tgnargs = 0 AND t.tgqual IS NULL
       AND t.tgtype = 23 -- BEFORE INSERT OR UPDATE FOR EACH ROW
       AND (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
             WHERE a.attrelid = t.tgrelid AND a.attnum = ANY(t.tgattr::smallint[]) AND NOT a.attisdropped)
           = ARRAY['epa_registration', 'phi_days', 'phi_not_applicable', 'rei_hours', 'rei_not_applicable']
  ) THEN
    RAISE EXCEPTION 'EPA_LABEL_VALUES_POSTFLIGHT: the enabled products trigger binding changed';
  END IF;
END;
$postflight$;
