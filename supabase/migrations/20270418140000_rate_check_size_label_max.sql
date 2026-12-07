-- #2428: the parent rate applies to every active member size. Use the same saved maximum
-- as the field app, alongside the current EPA registry maximum.
DO $preflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
        WHERE p.oid = to_regprocedure('public._product_rate_check_values(uuid,text,text,text,numeric,numeric,numeric,boolean,text)'))
       IS DISTINCT FROM '24d3e1454ff18158ab990fab9c6882d6'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
          WHERE p.oid = to_regprocedure('public.save_draft_product_rate(uuid,uuid,bigint,text,text,numeric,numeric,numeric,text,boolean,text,text)'))
       IS DISTINCT FROM 'e7dae9d40279e3cd3e0e4a806514ba2c'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
          WHERE p.oid = to_regprocedure('public._product_rate_review_approve(uuid,bigint,uuid)'))
       IS DISTINCT FROM '8fd6021b25f1cfb55d856b84e3d0bac6'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
          WHERE p.oid = to_regprocedure('public._rate_cutover_recheck(uuid,jsonb,text)'))
       IS DISTINCT FROM '34151801c44c88ef875d1d1613358733' THEN
    RAISE EXCEPTION 'RATE_CHECK_SIZE_LABEL_MAX_PREFLIGHT: the rate check functions are not the reviewed versions';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public._product_rate_check_values(p_parent_id uuid, p_source text, p_basis text, p_unit text,
  p_low numeric, p_recommended numeric, p_high numeric, p_basis_confirmed boolean, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  v_numbers text[];
  v_seeded boolean := false;
  v_unit public.product_rate_units%ROWTYPE;
  v_highest numeric := greatest(p_low, p_recommended, p_high);
  v_limit record;
  v_entry jsonb;
  v_max jsonb;
  v_max_factor numeric;
  v_normalized_max numeric;
  v_strictest_max numeric;
  v_strictest_above jsonb;
  v_size_checked boolean := false;
  v_sizes_checked integer := 0;
  v_active_sizes integer;
  v_all_sizes_checked boolean;
  v_above jsonb := '[]';
  v_unchecked jsonb := '[]';
  v_unreadable jsonb := '[]';
BEGIN
  IF p_source = 'label' THEN RETURN jsonb_build_object('status', 'not_applicable'); END IF;
  IF p_basis = 'per_unit' THEN RETURN jsonb_build_object('status', 'not_checked', 'why', 'basis_has_no_label_max'); END IF;
  IF NOT COALESCE(p_basis_confirmed, false) THEN RETURN jsonb_build_object('status', 'not_checked', 'why', 'basis_unconfirmed'); END IF;
  PERFORM pg_advisory_xact_lock_shared(20261210, hashtext('crx_epa_registration'));
  v_numbers := public._product_rate_epa_numbers(p_parent_id);
  -- Use the registry only after its seed check, and only call the postgres-owned check.
  IF cardinality(v_numbers) > 0 AND EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure('public._epa_registrations_seeded()') AND p.proowner = 'postgres'::regrole) THEN
    EXECUTE 'SELECT public._epa_registrations_seeded()' INTO v_seeded;
  END IF;
  SELECT * INTO v_unit FROM public.product_rate_units u WHERE u.code = p_unit;
  SELECT count(*) INTO v_active_sizes
    FROM public.product_parent_members m JOIN public.products p ON p.id = m.product_id
   WHERE m.parent_id = p_parent_id AND p.is_active;

  FOR v_limit IN
    SELECT n AS epa_number, r.epa_registration IS NOT NULL AS registered, NULL::uuid AS product_id,
           NULL::text AS product_name, r.max_label_rate, r.max_label_rate_unit, NULL::boolean AS size_active
      FROM unnest(v_numbers) n LEFT JOIN public.epa_registrations r ON r.epa_registration = n
     WHERE v_seeded
    UNION ALL
    -- Inactive sizes too: the switch copies the rate to them and reactivation does not recheck it (Sol r5).
    SELECT NULL, false, p.id, p.product_name, p.max_label_rate, p.max_label_rate_unit, p.is_active
      FROM public.product_parent_members m JOIN public.products p ON p.id = m.product_id
     WHERE m.parent_id = p_parent_id
       AND p.max_label_rate > 0 AND p.max_label_rate < 'Infinity'::numeric
    ORDER BY epa_number NULLS LAST, product_id
  LOOP
    IF v_limit.product_id IS NULL THEN
      v_entry := jsonb_build_object('epa_registration', v_limit.epa_number);
      IF v_limit.max_label_rate IS NULL THEN
        v_unchecked := v_unchecked || (v_entry || jsonb_build_object('why',
          CASE WHEN v_limit.registered THEN 'no_label_max' ELSE 'registration_missing' END));
        CONTINUE;
      END IF;
    ELSE
      v_entry := jsonb_build_object('product_id', v_limit.product_id, 'product_name', v_limit.product_name);
    END IF;

    v_entry := v_entry || jsonb_build_object('max_label_rate', v_limit.max_label_rate,
      'max_label_rate_unit', v_limit.max_label_rate_unit);
    -- Fold pasted invisible characters first, as Product Setup and the field app do (Sol r2).
    v_max := public._product_rate_max_unit(public.unit_fold_invisible(v_limit.max_label_rate_unit), v_unit.kind);
    -- An inactive size counts only when its maximum is readable, on this basis and exceeded.
    IF v_limit.product_id IS NOT NULL AND NOT v_limit.size_active AND (v_max->>'basis' IS DISTINCT FROM p_basis
        OR NOT EXISTS (SELECT 1 FROM public.product_rate_units u WHERE u.code = v_max->>'unit')) THEN
      CONTINUE;
    END IF;
    -- A size maximum whose unit or per-area basis cannot be read or compared with the rate's unit needs an over-label
    -- reason like an exceeded one
    -- (Mason, 2026-12-06, "2428-unit A"). A readable maximum on another basis, or an EPA entry, stays not_checked.
    IF v_limit.product_id IS NOT NULL AND (v_max->>'basis' IS NULL
        OR NOT EXISTS (SELECT 1 FROM public.product_rate_units u WHERE u.code = v_max->>'unit')) THEN
      v_unreadable := v_unreadable || (v_entry || jsonb_build_object('why', 'max_unit_not_comparable'));
      CONTINUE;
    END IF;
    IF v_max->>'basis' IS DISTINCT FROM p_basis THEN
      v_unchecked := v_unchecked || (v_entry || jsonb_build_object('why', 'max_basis_differs'));
      CONTINUE;
    END IF;
    SELECT u.factor INTO v_max_factor FROM public.product_rate_units u WHERE u.code = v_max->>'unit';
    IF NOT FOUND THEN
      v_unchecked := v_unchecked || (v_entry || jsonb_build_object('why', 'max_unit_not_comparable'));
      CONTINUE;
    END IF;

    IF v_limit.product_id IS NOT NULL THEN
      v_size_checked := true;
      IF v_limit.size_active THEN v_sizes_checked := v_sizes_checked + 1; END IF;
    END IF;
    -- Compare in the unit family's base unit using exact numeric factors. Equal is within.
    v_normalized_max := v_limit.max_label_rate * v_max_factor;
    IF v_highest * v_unit.factor > v_normalized_max THEN
      v_above := v_above || v_entry;
      IF v_strictest_max IS NULL OR v_normalized_max < v_strictest_max THEN
        v_strictest_max := v_normalized_max;
        v_strictest_above := v_entry;
      END IF;
    END IF;
  END LOOP;

  -- Size maxima stand in for the registry only when every active size has a comparable one (#2428, Codex):
  -- a size with no saved maximum is covered by the registry alone, so its gaps still leave the group unchecked.
  v_all_sizes_checked := v_active_sizes > 0 AND v_sizes_checked = v_active_sizes;
  IF v_all_sizes_checked THEN
    SELECT COALESCE(jsonb_agg(entry ORDER BY position), '[]') INTO v_unchecked
      FROM jsonb_array_elements(v_unchecked) WITH ORDINALITY AS entries(entry, position)
     WHERE entry->>'why' NOT IN ('registration_missing', 'no_label_max');
  END IF;
  -- An exceeded maximum comes first (the messages name above[0]); unreadable size maxima follow.
  IF v_strictest_above IS NOT NULL OR jsonb_array_length(v_unreadable) > 0 THEN
    RETURN jsonb_build_object('status', 'above',
      'above', CASE WHEN v_strictest_above IS NULL THEN '[]'::jsonb
                    WHEN v_size_checked THEN jsonb_build_array(v_strictest_above) ELSE v_above END || v_unreadable,
      'not_checked', v_unchecked, 'reason_missing', p_reason IS NULL);
  ELSIF jsonb_array_length(v_unchecked) > 0 THEN
    RETURN jsonb_build_object('status', 'not_checked', 'why', 'max_not_comparable', 'not_checked', v_unchecked);
  ELSIF NOT v_all_sizes_checked AND cardinality(v_numbers) = 0 THEN
    RETURN jsonb_build_object('status', 'not_checked', 'why', 'no_registration');
  ELSIF NOT v_all_sizes_checked AND NOT COALESCE(v_seeded, false) THEN
    RETURN jsonb_build_object('status', 'not_checked', 'why', 'registrations_not_seeded');
  END IF;
  RETURN jsonb_build_object('status', 'within');
END;
$function$;

-- Keep the existing refusal codes and name the source of the maximum in the message.
CREATE OR REPLACE FUNCTION public.save_draft_product_rate(p_parent_id uuid, p_rate_id uuid, p_expected_row_version bigint, p_basis text, p_source text, p_low numeric, p_recommended numeric, p_high numeric, p_unit text, p_is_quoting_default boolean, p_over_label_reason text, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_fp text;
  v_existing jsonb;
  v_unit public.product_rate_units%ROWTYPE;
  v_unit_text text := btrim(COALESCE(p_unit, ''));
  v_reason text := NULLIF(public._product_rate_reason_trim(COALESCE(p_over_label_reason, '')), '');
  v_default boolean := COALESCE(p_is_quoting_default, false);
  v_parent public.product_parents%ROWTYPE;
  v_old public.product_rates%ROWTYPE;
  v_new public.product_rates%ROWTYPE;
  v_other uuid;
  v_check jsonb;
  v_result jsonb;
BEGIN
  v_actor := public._product_parent_require_admin();
  v_fp := md5(jsonb_build_object('actor_id', v_actor, 'parent_id', p_parent_id, 'rate_id', p_rate_id,
    'expected_row_version', p_expected_row_version, 'basis', p_basis, 'source', p_source, 'low', p_low,
    'recommended', p_recommended, 'high', p_high, 'unit', p_unit, 'is_quoting_default', p_is_quoting_default,
    'over_label_reason', p_over_label_reason)::text);
  v_existing := public._product_parent_replay(p_idempotency_key, 'save_draft_product_rate', v_fp);
  IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;

  -- Shapes. A negative value passes here and is refused as a range below (sheet 3.4 and R6).
  IF p_basis IS NULL OR p_basis NOT IN ('per_acre', 'per_100_gal', 'per_unit', 'per_cwt_seed', 'per_seed_unit') THEN
    RAISE EXCEPTION 'PRODUCT_RATE_INVALID: basis must be per_acre, per_100_gal, per_unit, per_cwt_seed or per_seed_unit';
  END IF;
  IF p_source IS NULL OR p_source NOT IN ('label', 'house_standard') THEN
    RAISE EXCEPTION 'PRODUCT_RATE_INVALID: source must be label or house_standard';
  END IF;
  IF NOT (public._product_rate_number_ok(abs(p_low)) AND public._product_rate_number_ok(abs(p_recommended))
          AND public._product_rate_number_ok(abs(p_high))) THEN
    RAISE EXCEPTION 'PRODUCT_RATE_INVALID: a rate must be a number below 1000000000 with at most 6 decimals';
  END IF;
  SELECT * INTO v_unit FROM public.product_rate_units u WHERE u.code = v_unit_text;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCT_RATE_UNIT_UNKNOWN: "%" is not a rate unit', v_unit_text; END IF;
  IF length(v_reason) > 500 THEN RAISE EXCEPTION 'PRODUCT_RATE_INVALID: keep the over-label reason to 500 characters'; END IF;

  -- Locks (sheet 3.6): REG-1 pair shared, the parent, the parent's rate rows.
  PERFORM pg_advisory_xact_lock_shared(20261210, hashtext('crx_epa_registration'));
  SELECT * INTO v_parent FROM public.product_parents WHERE id = p_parent_id AND is_active FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PARENT_NOT_FOUND'; END IF;
  PERFORM 1 FROM public.product_rates WHERE parent_id = p_parent_id ORDER BY id FOR UPDATE;

  IF p_rate_id IS NOT NULL THEN
    SELECT * INTO v_old FROM public.product_rates WHERE id = p_rate_id AND parent_id = p_parent_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCT_RATE_NOT_FOUND'; END IF;
    IF v_old.status <> 'draft' THEN RAISE EXCEPTION 'PRODUCT_RATE_APPROVED: send it back to draft first'; END IF;
    IF p_expected_row_version IS DISTINCT FROM v_old.row_version THEN
      RAISE EXCEPTION 'PRODUCT_RATE_STALE: this rate changed since you opened it; reload and try again';
    END IF;
  END IF;

  -- Sheet 3.4, in table order (the unit's existence was checked above).
  IF v_default THEN
    SELECT id INTO v_other FROM public.product_rates
     WHERE parent_id = p_parent_id AND is_quoting_default AND id IS DISTINCT FROM p_rate_id;
    IF FOUND THEN
      RAISE EXCEPTION 'PRODUCT_RATE_DEFAULT_EXISTS: % already has a quoting default (rate %); clear it first', v_parent.name, v_other;
    END IF;
    IF p_basis <> 'per_acre' THEN RAISE EXCEPTION 'PRODUCT_RATE_DEFAULT_NOT_PER_ACRE: only a per-acre rate can be the quoting default'; END IF;
    IF p_recommended IS NULL THEN RAISE EXCEPTION 'PRODUCT_RATE_DEFAULT_NEEDS_RECOMMENDED: the quoting default needs a recommended rate'; END IF;
    -- Only a house rate is checked against the label maximum, so only a house rate may be quoted by default.
    IF p_source <> 'house_standard' THEN
      RAISE EXCEPTION 'PRODUCT_RATE_DEFAULT_NOT_HOUSE: only a house rate can be the quoting default';
    END IF;
  END IF;
  IF NOT public._product_rate_unit_fits(v_parent.product_form, p_basis, v_unit.kind) THEN
    RAISE EXCEPTION 'PRODUCT_RATE_UNIT_NOT_FOR_BASIS: % is not allowed for % on a % product', v_unit.code, p_basis, v_parent.product_form;
  END IF;
  IF (p_low IS NULL AND p_recommended IS NULL AND p_high IS NULL)
     OR p_low < 0 OR p_recommended < 0 OR p_high < 0
     OR p_low > p_high OR p_low > p_recommended OR p_recommended > p_high THEN
    RAISE EXCEPTION 'PRODUCT_RATE_RANGE_INVALID: give at least one rate, none below 0, with low <= recommended <= high';
  END IF;
  IF EXISTS (SELECT 1 FROM public.product_rates WHERE parent_id = p_parent_id AND source = p_source AND basis = p_basis
              AND id IS DISTINCT FROM p_rate_id) THEN
    RAISE EXCEPTION 'PRODUCT_RATE_DUPLICATE: % already has a % % rate', v_parent.name, p_source, p_basis;
  END IF;

  -- Label check on the proposed values (a save confirms the basis). Warns, never blocks, once a reason is given.
  v_check := public._product_rate_check_values(p_parent_id, p_source, p_basis, v_unit.code, p_low, p_recommended, p_high,
    true, v_reason);
  IF v_check->>'status' = 'above' AND v_reason IS NULL AND v_check->'above'->0 ? 'why' THEN
    RAISE EXCEPTION 'PRODUCT_RATE_ABOVE_LABEL_REASON_REQUIRED: the label maximum % % on product size "%" cannot be compared with this rate; fix its unit in Product Setup or give a reason to save it',
      v_check->'above'->0->>'max_label_rate', v_check->'above'->0->>'max_label_rate_unit', v_check->'above'->0->>'product_name';
  ELSIF v_check->>'status' = 'above' AND v_reason IS NULL THEN
    RAISE EXCEPTION 'PRODUCT_RATE_ABOVE_LABEL_REASON_REQUIRED: % % is above the label maximum % % on %; give a reason to save it',
      greatest(p_low, p_recommended, p_high), v_unit.label, v_check->'above'->0->>'max_label_rate',
      v_check->'above'->0->>'max_label_rate_unit', COALESCE('EPA ' || (v_check->'above'->0->>'epa_registration'), 'product size "' || (v_check->'above'->0->>'product_name') || '"');
  END IF;

  IF p_rate_id IS NULL THEN
    INSERT INTO public.product_rates (parent_id, basis, source, low, recommended, high, unit, is_quoting_default,
      origin, basis_confirmed, over_label_reason, created_by, updated_by)
    VALUES (p_parent_id, p_basis, p_source, p_low, p_recommended, p_high, v_unit.code, v_default,
      'manual', true, v_reason, v_actor, v_actor)
    RETURNING * INTO v_new;
  ELSE
    UPDATE public.product_rates SET basis = p_basis, source = p_source, low = p_low, recommended = p_recommended,
      high = p_high, unit = v_unit.code, is_quoting_default = v_default, basis_confirmed = true,
      over_label_reason = v_reason, row_version = row_version + 1, updated_by = v_actor
     WHERE id = p_rate_id
    RETURNING * INTO v_new;
  END IF;
  INSERT INTO public.product_rate_draft_events (parent_id, rate_id, event_type, before_values, after_values, changed_by)
  VALUES (p_parent_id, v_new.id, 'saved', CASE WHEN p_rate_id IS NOT NULL THEN to_jsonb(v_old) END, to_jsonb(v_new), v_actor);

  v_result := jsonb_build_object('rate_id', v_new.id, 'row_version', v_new.row_version, 'label_check', v_check);
  PERFORM public.save_idempotency(p_idempotency_key, 'save_draft_product_rate',
    jsonb_build_object('actor_id', v_actor, 'request_fingerprint', v_fp, 'response', v_result));
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public._product_rate_review_approve(p_rate_id uuid, p_expected_row_version bigint, p_actor uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  v_old public.product_rates%ROWTYPE;
  v_new public.product_rates%ROWTYPE;
  v_form text;
  v_kind text;
  v_check jsonb;
  v_parent public.product_parents%ROWTYPE;
  v_was text;
  v_now text;
  v_num text;
  v_unit_was text;
  v_unit_now text;
  v_same boolean;
  v_warn jsonb := '{}'::jsonb;
BEGIN
  v_old := public._product_rate_review_lock(p_rate_id);
  IF NOT EXISTS (SELECT 1 FROM public.product_parents WHERE id = v_old.parent_id AND is_active) THEN
    RAISE EXCEPTION 'PRODUCT_RATE_PARENT_INACTIVE: this product group is inactive; its rates are for history and cleanup only';
  END IF;
  IF v_old.status <> 'draft' THEN RAISE EXCEPTION 'PRODUCT_RATE_NOT_DRAFT: this rate is already approved'; END IF;
  IF p_expected_row_version IS DISTINCT FROM v_old.row_version THEN
    RAISE EXCEPTION 'PRODUCT_RATE_STALE: this rate changed since you opened it; reload and try again';
  END IF;
  IF NOT v_old.basis_confirmed THEN
    RAISE EXCEPTION 'PRODUCT_RATE_BASIS_UNCONFIRMED: check its basis and save it before approving';
  END IF;
  SELECT pp.product_form INTO v_form FROM public.product_parents pp WHERE pp.id = v_old.parent_id;
  SELECT u.kind INTO v_kind FROM public.product_rate_units u WHERE u.code = v_old.unit;
  IF NOT public._product_rate_unit_fits(v_form, v_old.basis, v_kind) THEN
    RAISE EXCEPTION 'PRODUCT_RATE_UNIT_NOT_FOR_BASIS: % is not allowed for % on a % product', v_old.unit, v_old.basis, v_form;
  END IF;
  v_check := public._product_rate_check_values(v_old.parent_id, v_old.source, v_old.basis, v_old.unit, v_old.low,
    v_old.recommended, v_old.high, v_old.basis_confirmed, v_old.over_label_reason);
  IF v_check->>'status' = 'above' AND v_old.over_label_reason IS NULL AND v_check->'above'->0 ? 'why' THEN
    RAISE EXCEPTION 'PRODUCT_RATE_ABOVE_LABEL_REASON_REQUIRED: the label maximum % % on product size "%" cannot be compared with this rate; fix its unit in Product Setup or save the rate with a reason first',
      v_check->'above'->0->>'max_label_rate', v_check->'above'->0->>'max_label_rate_unit', v_check->'above'->0->>'product_name';
  ELSIF v_check->>'status' = 'above' AND v_old.over_label_reason IS NULL THEN
    RAISE EXCEPTION 'PRODUCT_RATE_ABOVE_LABEL_REASON_REQUIRED: above the label maximum on %; save it with a reason or a lower rate first',
      COALESCE('EPA ' || (v_check->'above'->0->>'epa_registration'), 'product size "' || (v_check->'above'->0->>'product_name') || '"');
  END IF;
  -- #1722: does the parent still carry the value this draft was derived from? Read under the parent lock taken by
  -- _product_rate_review_lock, so it describes the parent this approval commits against. A house row compares the
  -- number as a number (1.5 = 1.50) and, for liquid/dry, the unit (a seed/each house unit is its sizes' stock unit);
  -- a text row compares the trimmed text. Warn only: nothing below refuses.
  v_was := NULLIF(btrim(v_old.source_text), '');
  IF v_old.origin IN ('derived_house', 'derived_text') AND v_was IS NOT NULL THEN
    SELECT * INTO v_parent FROM public.product_parents WHERE id = v_old.parent_id;
    IF v_old.origin = 'derived_text' THEN
      v_now := NULLIF(btrim(v_parent.suggested_rate), '');
      v_same := v_now IS NOT DISTINCT FROM v_was;
    ELSE
      v_num := split_part(v_was, ' ', 1);
      v_unit_was := NULLIF(btrim(substr(v_was, length(v_num) + 2)), '');
      v_unit_now := CASE WHEN v_parent.product_form IN ('liquid', 'dry') THEN NULLIF(btrim(v_parent.rate_unit), '') ELSE v_unit_was END;
      v_same := (CASE WHEN v_num ~ '^-?[0-9]+(\.[0-9]+)?$' THEN v_num::numeric END) = v_parent.rate_per_acre
                AND v_unit_now IS NOT DISTINCT FROM v_unit_was;
      v_now := CASE WHEN v_parent.rate_per_acre IS NOT NULL THEN concat_ws(' ', v_parent.rate_per_acre::text, v_unit_now) END;
    END IF;
    IF NOT COALESCE(v_same, false) THEN
      v_warn := jsonb_build_object('parent_changed', jsonb_build_object('was', v_was, 'now', v_now));
    END IF;
  END IF;
  UPDATE public.product_rates SET status = 'approved', approved_by = p_actor, approved_at = now(),
         row_version = row_version + 1, updated_by = p_actor
   WHERE id = p_rate_id
  RETURNING * INTO v_new;
  INSERT INTO public.product_rate_draft_events (parent_id, rate_id, event_type, before_values, after_values, changed_by)
  VALUES (v_new.parent_id, v_new.id, 'approved', to_jsonb(v_old),
    to_jsonb(v_new) || jsonb_build_object('label_check', v_check) || v_warn, p_actor);
  RETURN jsonb_build_object('rate_id', v_new.id, 'row_version', v_new.row_version, 'label_check', v_check) || v_warn;
END;
$function$;

CREATE OR REPLACE FUNCTION public._rate_cutover_recheck(p_parent_id uuid, p_plan jsonb, p_over_label_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  v_rate public.product_rates%ROWTYPE;
  v_check jsonb;
  -- Use the same boundary trimming as Rate Review. The switch also requires a letter or digit.
  v_reason text := NULLIF(public._product_rate_reason_trim(p_over_label_reason), '');
BEGIN
  IF p_plan->>'direction' IS DISTINCT FROM 'promote' THEN
    RETURN p_plan;
  END IF;
  IF v_reason !~ '[[:alnum:]]' THEN v_reason := NULL; END IF;
  -- D2 again, under the plan's parent, size and RT-3 row locks (held to commit), so the form and rows stay as read.
  PERFORM public._rate_cutover_reapprove_check(p_parent_id);

  -- D1: the rate being published (the quoting default's recommended rate) against the label maximum as it is now.
  IF p_plan->>'outcome' = 'approved_default' THEN
    SELECT * INTO v_rate FROM public.product_rates WHERE id = (p_plan->'snapshot'->'approved'->>'rate_id')::uuid
      AND parent_id = p_parent_id AND status = 'approved' AND is_quoting_default;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'PRODUCT_PARENT_CUTOVER_STALE: "%" has no approved quoting default to check; preview again', p_plan->>'name';
    END IF;
    v_check := public._product_rate_check_values(p_parent_id, v_rate.source, v_rate.basis, v_rate.unit, NULL,
      v_rate.recommended, NULL, v_rate.basis_confirmed, v_reason);
    -- Each maximum as text, so the screen shows the exact maximum the reason covers (a JSON number may be rounded).
    v_check := v_check || jsonb_build_object('above', (SELECT COALESCE(jsonb_agg(a || jsonb_build_object('max_label_rate',
        a->>'max_label_rate') ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(COALESCE(v_check->'above', '[]'::jsonb)) WITH ORDINALITY x(a, o)));
    -- Only 'above' (which includes a size maximum that cannot be compared, Mason 2026-12-06) needs a reason. 'not_checked'
    -- (an EPA maximum, or a size maximum on another basis, that cannot be compared) passes without
    -- one, as Rate Review's approval does: Mason, 2026-11-24, "No, keep as is".
    IF v_check->>'status' = 'above' AND v_reason IS NULL AND v_check->'above'->0 ? 'why' THEN
      RAISE EXCEPTION 'PRODUCT_PARENT_CUTOVER_OVER_LABEL: the label maximum on product size "%" (% %) cannot be compared with the approved rate of "%"; fix its unit in Product Setup or type an over-label reason to switch',
        v_check->'above'->0->>'product_name', v_check->'above'->0->>'max_label_rate', v_check->'above'->0->>'max_label_rate_unit', p_plan->>'name';
    ELSIF v_check->>'status' = 'above' AND v_reason IS NULL THEN
      RAISE EXCEPTION 'PRODUCT_PARENT_CUTOVER_OVER_LABEL: the approved rate of "%" (% %/acre) is above the current label maximum on % (% %); type an over-label reason to switch',
        p_plan->>'name', trim_scale(v_rate.recommended), p_plan->'target'->>'rate_unit',
        COALESCE('EPA ' || (v_check->'above'->0->>'epa_registration'), 'product size "' || (v_check->'above'->0->>'product_name') || '"'), v_check->'above'->0->>'max_label_rate', v_check->'above'->0->>'max_label_rate_unit';
    END IF;
    IF v_check->>'status' = 'above' AND length(v_reason) > 500 THEN
      RAISE EXCEPTION 'PRODUCT_PARENT_CUTOVER_OVER_LABEL_REASON_TOO_LONG: keep the over-label reason to 500 characters';
    END IF;
  END IF;
  -- A fingerprint of the label check joins `expected` (text, so no digit is lost on its way through the browser):
  -- commit refuses as stale when the label check's result changed after the preview (its status, or for an
  -- over-label rate the maximum and registration it is above), even if a reason was given for the maximum the admin saw.
  RETURN p_plan || jsonb_build_object('label_check', v_check,
      'over_label_reason', CASE WHEN v_check->>'status' = 'above' THEN v_reason END)
    || CASE WHEN v_check IS NULL THEN '{}'::jsonb
            ELSE jsonb_build_object('expected', (p_plan->'expected') || jsonb_build_object('label_check_md5', md5(v_check::text))) END;
END;
$function$;
