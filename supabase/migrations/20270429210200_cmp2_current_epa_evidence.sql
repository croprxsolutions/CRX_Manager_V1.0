-- ============================================================================
-- 20270429210200_cmp2_current_epa_evidence
-- Brand vs Generic uses only current EPA evidence (#4068, #3989, #3984, #4070, #4167).
-- STATUS: NOT APPLIED. Main restamps at merge time. Needs 20270429160000 first (preflight checks it).
-- ============================================================================
-- WHAT: one private read helper, _cmp_registration_evidence, and six re-emitted private helpers:
--   _cmp_epa_check, _cmp_price_for_size: a registration cancelled in our registry, or in EPA's latest answer,
--     supports no match, build, price or cost in either reader.
--   _cmp_precision_current, _cmp_label_prepare: printed digits read from a label EPA has since replaced
--     need a fresh check. Exact matches stay.
--   _cmp_epa_check, _cmp_manual_warning: a plain notice when a later lookup found no match, or when
--     saved printed digits have not been checked against the current label.
--   _cmp_impact_v2: the generic switch counts a saved copy whose size moved into the brand's own family.
--   Contract: docs/plans/2026-12-21-cmp2-current-evidence-CONTRACT.md.
--
-- NOT CHANGED: signatures, volatility, grants, entry points, JSON shape, tables, stored rows, selling, quoting.
--
-- APPLY: as ONE transaction, straight after 20270429160000, before anyone saves a manual label review.
-- ROLLBACK: scripts/smoke/cmp2-current-epa-evidence-reverse.sql restores the earlier
--   bodies, which can price a cancelled registration, so it also closes both comparison readers to every role.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE cmp2_current_epa_evidence_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;
DO $tx$
BEGIN
  IF to_regclass('pg_temp.cmp2_current_epa_evidence_tx') IS NULL
     OR (SELECT transaction_id FROM pg_temp.cmp2_current_epa_evidence_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'CMP2_CURRENT_EPA_EVIDENCE_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
END
$tx$;

DO $preflight$
BEGIN
  IF EXISTS (
    SELECT FROM (VALUES
      ('public._cmp_precision_current(public.product_parent_ingredients)', '8798e7d2684ed59f1438bb6754f1127b', 's', false),
      ('public._cmp_epa_check(uuid,uuid)', 'aed1c760bf86d62a293b70d15b2bc348', 's', false),
      ('public._cmp_manual_warning(text,jsonb,text)', '303197bffdade39ff51e4b48cfbae15d', 'i', true),
      ('public._cmp_price_for_size(jsonb,text,numeric[],int)', '8b0932d97aa64b9ba0155bdf96f7d09a', 's', false),
      ('public._cmp_impact_v2(uuid,boolean)', 'dc433459f02bf5cf6d2ad035840d77d4', 's', false),
      ('public._cmp_label_prepare(uuid,integer,jsonb)', '25a0cde14902eee3673db9cccd893a73', 's', false)
    ) AS pin(sig, body_md5, volatile, strict)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
    WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
       OR p.proowner <> 'postgres'::regrole OR p.prosecdef
       OR p.provolatile <> pin.volatile::"char" OR p.proisstrict <> pin.strict
       OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
       OR has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR has_function_privilege('service_role', p.oid, 'EXECUTE') OR has_function_privilege('metabase_ro', p.oid, 'EXECUTE')
  ) THEN RAISE EXCEPTION 'PREFLIGHT_CMP2_CURRENT_EPA_EVIDENCE: a comparison function differs from its pinned body, owner, mode, search_path or grants'; END IF;
END
$preflight$;

-- What EPA's own answers and our registry say about one registration number today. An answer counts whichever
-- family asked for it. Answers can arrive out of order, so only an answer that says Active, asked for after a
-- cancellation was recorded, can clear it. An older label or an answer that names no label never clears a replacement.
CREATE FUNCTION public._cmp_registration_evidence(p_registration text,
  OUT cancelled boolean, OUT label_replaced boolean, OUT no_match boolean)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $function$
  WITH answers AS MATERIALIZED (
    SELECT l.requested_at, l.recorded_at, (c.epa_input->'label'->>'is_cancelled')::boolean AS is_cancelled,
           lower(btrim(c.epa_summary->>'productStatus')) = 'active' AS says_active,
           (c.epa_input->'label'->>'label_accepted_on')::date AS accepted_on,
           NULLIF(btrim(c.epa_input->'label'->>'label_url'), '') AS url
      FROM public.epa_lookups l JOIN public.epa_chemistry_proposals c ON c.lookup_id = l.id
     WHERE l.epa_registration = p_registration AND l.status = 'recorded'
  )
  SELECT
    EXISTS (SELECT FROM public.epa_registrations r
             WHERE r.epa_registration = p_registration AND r.registration_status = 'cancelled')
    OR EXISTS (SELECT FROM answers a WHERE a.is_cancelled AND NOT EXISTS (
         SELECT FROM answers later WHERE later.says_active AND NOT later.is_cancelled AND later.requested_at > a.recorded_at)),
    EXISTS (
      SELECT FROM public.epa_registrations r CROSS JOIN answers a
       WHERE r.epa_registration = p_registration AND CASE
         -- A later label is settled only when the registry reaches its date.
         WHEN a.accepted_on > r.label_accepted_on THEN true
         WHEN a.accepted_on < r.label_accepted_on THEN false
         WHEN a.url IS NULL THEN a.accepted_on IS NOT NULL AND r.label_accepted_on IS NULL
         WHEN a.url IS NOT DISTINCT FROM btrim(r.label_url) THEN false
         -- Another link is settled when the registry takes it, or by a later answer that names ours.
         ELSE NOT EXISTS (SELECT FROM answers later WHERE later.url = btrim(r.label_url) AND later.requested_at > a.recorded_at)
       END),
    EXISTS (
      SELECT FROM public.epa_lookup_failures f JOIN public.epa_lookups l ON l.id = f.lookup_id
       WHERE f.epa_registration = p_registration AND f.reason = 'not_found'
         AND NOT EXISTS (SELECT FROM answers later WHERE later.requested_at > l.recorded_at));
$function$;
REVOKE ALL ON FUNCTION public._cmp_registration_evidence(text) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

CREATE OR REPLACE FUNCTION public._cmp_precision_current(r public.product_parent_ingredients) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $function$
  SELECT r.label_decimal_places IS NOT NULL AND EXISTS (
    SELECT FROM public.product_parents pp JOIN public.epa_registrations reg
      ON reg.epa_registration = r.label_precision_registration
    WHERE pp.id = r.parent_id AND reg.label_accepted_on IS NOT DISTINCT FROM r.label_precision_date
      AND reg.label_url IS NOT DISTINCT FROM r.label_precision_url
      AND r.label_precision_registration_version BETWEEN
          public._cmp_registration_label_version(reg.epa_registration) AND reg.registration_version
      -- Digits read from a label EPA has since replaced need a fresh check.
      AND NOT (SELECT evidence.label_replaced FROM public._cmp_registration_evidence(reg.epa_registration) evidence)
      AND (r.label_precision_registration = public._normalize_epa_registration(pp.generic_epa_registration)
        OR (public._normalize_epa_registration(pp.generic_epa_registration) IS NULL AND NOT EXISTS (
          SELECT FROM public.product_parent_members m JOIN public.products p ON p.id = m.product_id
           WHERE m.parent_id = pp.id AND p.is_active
             AND public._normalize_epa_registration(p.epa_registration) IS DISTINCT FROM r.label_precision_registration
        )))
  );
$function$;

CREATE OR REPLACE FUNCTION public._cmp_epa_check(p_parent uuid, p_product uuid,
  OUT problem text, OUT manual_warning text)
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  v_size text;
  v_parent text;
  v_number text;
  v_added timestamptz;
  v_proposal public.epa_chemistry_proposals%ROWTYPE;
  v_verified boolean := false;
  v_problem text;
  v_requested timestamptz;
  v_conflicts text[] := '{}';
  v_current text[];
  v_evidence record;
BEGIN
  SELECT public._normalize_epa_registration(p.epa_registration),
         public._normalize_epa_registration(pp.generic_epa_registration),
         -- Existing memberships retain their original boundary. New checks must start strictly after attachment.
         COALESCE(m.cmp_verify_after + interval '1 microsecond', m.added_at)
    INTO v_size, v_parent, v_added
    FROM public.product_parent_members m JOIN public.products p ON p.id = m.product_id
    JOIN public.product_parents pp ON pp.id = m.parent_id
   WHERE m.parent_id = p_parent AND m.product_id = p_product;
  v_number := COALESCE(v_size, v_parent);
  IF v_number IS NULL OR (v_parent IS NOT NULL AND v_size IS NOT NULL AND v_parent <> v_size) THEN
    problem := 'Ingredient list not confirmed: current package registration unavailable or conflicts with parent'; RETURN;
  END IF;
  SELECT * INTO v_evidence FROM public._cmp_registration_evidence(v_number);
  IF v_evidence.cancelled THEN
    problem := 'EPA registration cancelled: current label evidence required'; RETURN;
  END IF;

  FOR v_proposal IN
  SELECT DISTINCT ON (c.link_kind) c.*
    FROM public.epa_chemistry_proposals c JOIN public.epa_lookups l ON l.id = c.lookup_id
   WHERE c.parent_id = p_parent AND c.epa_registration = v_number AND c.status = 'committed'
     AND l.status = 'recorded'
     AND ((c.link_kind = 'parent' AND c.link_id = p_parent AND v_parent = v_number)
       OR (c.link_kind = 'size' AND c.link_id = p_product AND v_size = v_number AND l.requested_at >= v_added))
     AND public._epa_link_carries(p_parent, v_number, c.link_kind, c.link_id)
   ORDER BY c.link_kind, l.requested_at DESC, l.id DESC
  LOOP
    SELECT requested_at INTO v_requested FROM public.epa_lookups WHERE id = v_proposal.lookup_id;
    -- Check parent conflicts even when the size joined after that lookup. Only evidence
    -- for the current membership can qualify the package.
    v_verified := v_verified OR v_requested >= v_added;

    IF EXISTS (
      SELECT 1 FROM public.epa_lookup_failures f JOIN public.epa_lookups l ON l.id = f.lookup_id
       WHERE f.epa_registration = v_number AND f.reason = 'transferred' AND l.requested_at > v_requested
    ) THEN
      problem := 'Ingredient list not confirmed: registration transferred after verification'; RETURN;
    END IF;

    SELECT check_result.problem, check_result.manual_conflicts INTO problem, v_current
      FROM public._cmp_epa_identity_check(p_parent, v_proposal.epa_input->'ingredients') check_result;
    IF problem IS NOT NULL THEN RETURN; END IF;
    v_conflicts := v_conflicts || v_current;
  END LOOP;

  -- Rejecting or superseding a proposal does not confirm the older ingredient list.
  SELECT public._cmp_epa_identity_problem(p_parent, c.epa_input->'ingredients') INTO v_problem
    FROM public.epa_chemistry_proposals c JOIN public.epa_lookups l ON l.id = c.lookup_id
     WHERE c.parent_id = p_parent AND c.epa_registration = v_number
       AND (c.link_kind = 'parent' OR l.requested_at >= v_added)
       AND c.status IN ('proposed','held','rejected','superseded')
       AND ((c.link_kind = 'parent' AND c.link_id = p_parent AND v_parent = v_number)
         OR (c.link_kind = 'size' AND c.link_id = p_product AND v_size = v_number))
       AND ((c.status = 'held' AND c.hold_reason IS DISTINCT FROM 'chemistry_changed')
         OR public._cmp_epa_identity_problem(p_parent, c.epa_input->'ingredients') IS NOT NULL)
       AND NOT EXISTS (
         SELECT FROM public.epa_chemistry_proposals resolved JOIN public.epa_lookups lr ON lr.id = resolved.lookup_id
         WHERE resolved.parent_id = p_parent AND resolved.epa_registration = v_number
           AND resolved.link_kind = c.link_kind AND resolved.link_id = c.link_id
           AND resolved.status = 'committed' AND lr.status = 'recorded' AND lr.requested_at > l.requested_at
       )
   ORDER BY l.requested_at DESC, l.id DESC LIMIT 1;
  IF FOUND THEN
    problem := concat_ws(' — ', 'Ingredient list not confirmed: newer EPA evidence unresolved', v_problem); RETURN;
  END IF;
  IF NOT v_verified THEN
    problem := 'Ingredient list not confirmed: verification required for this registration and package'; RETURN;
  END IF;
  SELECT string_agg(DISTINCT detail, ', ' ORDER BY detail) INTO manual_warning FROM unnest(v_conflicts) detail;
  -- The figures stay. A strength conflict already asks for a label check, so it needs no second notice.
  IF manual_warning IS NULL AND v_evidence.no_match THEN
    manual_warning := 'Label check needed: a later EPA lookup found no match for this registration';
  -- Lasts until the digits are checked again, not only until the registry takes the new label.
  ELSIF manual_warning IS NULL AND EXISTS (
    SELECT FROM public.product_parent_ingredients r WHERE r.parent_id = p_parent AND r.status = 'active'
       AND r.label_decimal_places IS NOT NULL AND public._cmp_precision_current(r) IS NOT TRUE
  ) THEN
    manual_warning := 'Label check needed: the printed strength has not been checked against the current label';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public._cmp_manual_warning(p_option text, p_size jsonb, p_warning text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN p_warning LIKE 'Label check needed: %' THEN
    format('%s · %s %s. Ask an admin to check the current label.', p_warning, p_option, p_size->>'product_name')
  ELSE format('Manual strength differs from EPA for %s %s · %s. Any figures shown use the manual strength and are provisional. Ask an admin to check the label.',
    p_option, p_size->>'product_name', p_warning) END;
$$;

CREATE OR REPLACE FUNCTION public._cmp_price_for_size(p_size jsonb, p_form text, p_quantity numeric[], p_field int)
RETURNS TABLE (amount numeric[], reason text, price_date date)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN evidence.cancelled THEN NULL
           ELSE public._cmp_fraction(money.cents * p_quantity[1], unit.factor * p_quantity[2]) END,
         CASE WHEN evidence.cancelled THEN 'EPA registration cancelled' ELSE COALESCE(money.reason, CASE WHEN unit.factor IS NULL THEN 'Unsupported inventory unit'
           WHEN p_quantity IS NULL THEN 'Comparison rate or eligible chemistry missing' END) END,
         CASE WHEN evidence.cancelled THEN NULL ELSE money.price_date END
  FROM public._cmp_catalog_money((p_size->>'product_id')::uuid, p_field) money
  CROSS JOIN LATERAL (SELECT public._cmp_sold_factor((p_size->>'product_id')::uuid, p_form, p_size->>'unit') AS factor) unit
  -- Read the current family from the product: a saved choice can still name the family it was picked in.
  CROSS JOIN LATERAL public._cmp_registration_evidence((
    SELECT COALESCE(public._normalize_epa_registration(p.epa_registration), public._normalize_epa_registration(pp.generic_epa_registration))
      FROM public.products p LEFT JOIN public.product_parent_members m ON m.product_id = p.id
      LEFT JOIN public.product_parents pp ON pp.id = m.parent_id
     WHERE p.id = (p_size->>'product_id')::uuid)) evidence;
$$;

CREATE OR REPLACE FUNCTION public._cmp_impact_v2(p_parent uuid, p_label_review boolean DEFAULT false) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH impacts AS MATERIALIZED (
    SELECT public._cmp_impact(p_parent) legacy, public._cmp_label_impact(p_parent) current_picks
  )
  SELECT jsonb_object_agg(k, (
    SELECT coalesce(jsonb_agg(item ORDER BY position),'[]'::jsonb)
    FROM (
      SELECT item,min(n) position
      FROM jsonb_array_elements((legacy->k)||(current_picks->k)) WITH ORDINALITY AS choices(item,n)
      -- Only a label review affects a copy where this family is just the brand. A saved copy whose size
      -- has moved into this family also depends on the family's generic switch.
      WHERE p_label_review OR k <> 'copies' OR item->>'brand_parent_id' IS DISTINCT FROM p_parent::text
        OR item->>'current_parent_id' = p_parent::text
      GROUP BY item
    ) distinct_choices
  ))
  FROM impacts CROSS JOIN unnest(ARRAY['references','copies']) k
$$;

CREATE OR REPLACE FUNCTION public._cmp_label_prepare(p_parent_id uuid,p_expected_revision int,p_label jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  prior public.cmp_label_events;
  deps jsonb := '{}';
  chem jsonb := '[]';
  ids uuid[] := '{}';
  pid uuid;
  item jsonb;
  dep jsonb;
  form text;
  density numeric;
  actual numeric;
  strength numeric;
  mass numeric := 0;
  acid uuid;
  ai public.active_ingredients;
  target public.active_ingredients;
  unit text;
  basis text;
  printed text;
  factor numeric;
  impact jsonb;
  has_precision boolean;
BEGIN
  SELECT * INTO prior FROM public.cmp_label_events WHERE parent_id=p_parent_id ORDER BY revision DESC LIMIT 1;
  IF coalesce(prior.revision,0) IS DISTINCT FROM p_expected_revision THEN RAISE EXCEPTION 'CMP_STALE: Reload label review.'; END IF;
  IF jsonb_typeof(p_label->'reason') IS DISTINCT FROM 'string' OR (p_label->>'reason') !~ '[^[:space:]]' OR length(p_label->>'reason')>1000
     OR length(p_label::text)>30000 THEN RAISE EXCEPTION 'CMP_INVALID: Supply a reason.'; END IF;
  IF p_label->>'action'='withdraw' THEN
    IF prior.revision IS NULL OR prior.dependencies='{}' THEN RAISE EXCEPTION 'CMP_INVALID: No review to withdraw.'; END IF;
  ELSIF p_label->>'action'='verify' THEN
    IF (p_label->'complete'='true' AND jsonb_typeof(p_label->'ingredients')='array'
        AND jsonb_array_length(p_label->'ingredients') BETWEEN 1 AND 50
        AND jsonb_typeof(p_label->'product_ids')='array' AND jsonb_array_length(p_label->'product_ids')>0
        AND jsonb_typeof(p_label->'excerpt')='string' AND (p_label->>'excerpt') ~ '[^[:space:]]' AND length(p_label->>'excerpt')<=5000
        AND length(p_label->>'label_url')<=1000 AND btrim(p_label->>'label_url') ~ '^https://[A-Za-z0-9.-]+\.[A-Za-z]{2,}(:[0-9]{1,5})?(/[^[:space:]]*)?$'
        AND p_label->>'registration' ~ '^[1-9][0-9]{0,5}-[1-9][0-9]{0,4}(-[1-9][0-9]{0,5})?$') IS NOT TRUE
    THEN RAISE EXCEPTION 'CMP_INVALID: Confirm the complete list, packages, registration, label link and supporting text.'; END IF;
    FOR pid IN SELECT value::uuid FROM jsonb_array_elements_text(p_label->'product_ids') LOOP
      dep := public._cmp_label_dependency(p_parent_id,pid,p_label);
      IF dep IS NULL OR deps ? pid::text THEN
        RAISE EXCEPTION 'CMP_INVALID: Recheck package, current label link and registration. Existing verification or conflicting evidence cannot be replaced.';
      END IF;
      deps := deps || jsonb_build_object(pid,dep);
    END LOOP;
    form := dep->>'form';
    density := (dep->>'density')::numeric;
    -- A review of a label EPA has since replaced supports exact matches only.
    has_precision := dep->'label'->>1 IS NOT NULL AND NOT (
      SELECT evidence.label_replaced FROM public._cmp_registration_evidence(p_label->>'registration') evidence);
    FOR item IN SELECT value FROM jsonb_array_elements(p_label->'ingredients') LOOP
      SELECT * INTO ai FROM public.active_ingredients WHERE id=(item->>'ingredient_id')::uuid AND status='active';
      IF NOT FOUND OR ai.id=ANY(ids) THEN RAISE EXCEPTION 'CMP_INVALID: Missing or duplicate ingredient.'; END IF;
      ids := array_append(ids,ai.id);
      unit := item->>'unit';
      basis := item->>'basis';
      printed := item->>'printed_strength';
      IF (jsonb_typeof(item->'printed_strength')='string' AND printed ~ '^[0-9]{1,3}(\.[0-9]{1,10})?$'
        AND basis IN ('active_ingredient','acid_equivalent') AND (unit='pct_ww' OR (form='liquid' AND unit='lb_per_gal'))) IS NOT TRUE
        THEN RAISE EXCEPTION 'CMP_INVALID: Check printed strength, unit and basis.'; END IF;
      actual := printed::numeric;
      factor := CASE WHEN unit='lb_per_gal' THEN 1 WHEN form='dry' THEN 0.01 ELSE density*0.01 END;
      IF factor IS NULL OR actual<=0 OR actual>(CASE WHEN unit='lb_per_gal' THEN 20 ELSE 100 END)
        THEN RAISE EXCEPTION 'CMP_INVALID: Check strength and approved density.'; END IF;
      acid := coalesce(ai.canonical_ingredient_id,ai.id);
      strength := actual;
      IF item ? 'acid_id' OR item ? 'printed_acid_equivalent' OR item ? 'printed_acid_unit' THEN
        acid := (item->>'acid_id')::uuid;
        printed := item->>'printed_acid_equivalent';
        -- The only approved label-local pair is glyphosate IPA salt and glyphosate acid.
        -- Require two explicitly printed pounds-per-gallon amounts. Never infer a conversion.
        IF ai.cas IS DISTINCT FROM '38641-94-0' OR unit<>'lb_per_gal'
           OR item->>'printed_acid_unit' IS DISTINCT FROM 'lb_per_gal'
           OR NOT EXISTS (SELECT FROM public.active_ingredients WHERE id=acid AND cas='1071-83-6')
           OR ai.canonical_ingredient_id IS NOT NULL OR ai.is_parent_form OR acid IS NULL OR acid=ai.id
           OR basis<>'active_ingredient' OR jsonb_typeof(item->'printed_acid_equivalent') IS DISTINCT FROM 'string'
           OR printed !~ '^[0-9]{1,3}(\.[0-9]{1,10})?$'
        THEN RAISE EXCEPTION 'CMP_INVALID: Check separately printed acid equivalent and form.'; END IF;
        strength := printed::numeric;
        IF strength<=0 OR strength>actual THEN RAISE EXCEPTION 'CMP_INVALID: Invalid acid equivalent.'; END IF;
        basis := 'acid_equivalent';
      ELSIF ai.canonical_ingredient_id IS NOT NULL THEN
        IF ai.canonical_fraction IS NULL OR ai.fraction_basis IS DISTINCT FROM 'acid_equivalent' THEN
          RAISE EXCEPTION 'CMP_INVALID: Missing approved acid fraction.'; END IF;
        IF basis='active_ingredient' THEN factor := factor*ai.canonical_fraction;
        ELSE actual := actual/ai.canonical_fraction; END IF;
        basis := 'acid_equivalent';
      ELSIF ai.is_parent_form THEN basis := 'acid_equivalent';
      -- A label may print the acid itself even when the directory does not mark it
      -- as a parent form. Keep that explicit basis on this exact ID only. Never
      -- derive another identity or convert a salt from its name or concentration.
      END IF;
      SELECT * INTO target FROM public.active_ingredients WHERE id=acid AND status='active' AND canonical_ingredient_id IS NULL;
      IF NOT FOUND OR EXISTS (SELECT FROM jsonb_array_elements(chem) c WHERE c->>'acid_id'=acid::text) THEN
        RAISE EXCEPTION 'CMP_INVALID: Unavailable or repeated chemical.'; END IF;
      mass := mass + actual*CASE WHEN unit='lb_per_gal' THEN 1 WHEN form='dry' THEN 0.01 ELSE density*0.01 END;
      chem := chem || jsonb_build_array(jsonb_build_object('acid_id',acid,'acid_name',target.name,
        'strength',strength*factor,'precision_step',CASE WHEN has_precision THEN factor*power(10::numeric,-scale(printed::numeric)) END,
        'forms',ARRAY[ai.name],'form_ids',ARRAY[ai.id],'problem',NULL,'calculated',form='liquid' AND unit='pct_ww',
        'strength_basis',basis,'exceeds_density',false));
    END LOOP;
    IF EXISTS (
      SELECT FROM public.product_parent_ingredients r
      JOIN jsonb_array_elements(p_label->'ingredients') j ON (j->>'ingredient_id')::uuid=r.ingredient_id
      WHERE r.parent_id=p_parent_id AND r.status='active' AND NOT r.strength_unknown
        AND (r.strength_basis IS DISTINCT FROM j->>'basis' OR r.strength_unit IS DISTINCT FROM j->>'unit'
          OR r.strength_value IS DISTINCT FROM (j->>'printed_strength')::numeric
          OR (r.label_decimal_places IS NOT NULL AND public._cmp_precision_current(r)
              AND r.label_decimal_places <> scale((j->>'printed_strength')::numeric)))
    ) THEN RAISE EXCEPTION 'CMP_INVALID: The saved strength or printed decimal places differ. Correct it from the label before verification.'; END IF;
    IF (SELECT count(DISTINCT cas) FROM public.active_ingredients
        WHERE id=ANY(ids) AND cas IN ('38641-94-0','1071-83-6'))=2 THEN
      RAISE EXCEPTION 'CMP_INVALID: Enter the printed acid equivalent on the glyphosate salt row.';
    END IF;
    -- The confirmed list belongs to this family and registration, even if the
    -- original package was retired. The omission check below also prevents swaps.
    IF cardinality(ids) > (SELECT count(*) FROM public.product_parent_ingredients
                            WHERE parent_id=p_parent_id AND status='active')
       AND EXISTS (
         SELECT FROM public.epa_chemistry_proposals c
         WHERE c.parent_id=p_parent_id AND c.epa_registration=p_label->>'registration'
           AND c.status='committed'
       ) THEN RAISE EXCEPTION 'CMP_INVALID: Match the confirmed ingredient list for this registration.'; END IF;
    -- Apply the same total cap as product weights when the label prints pounds directly.
    IF mass>(CASE WHEN form='dry' THEN 1 ELSE coalesce(density,20) END) THEN RAISE EXCEPTION 'CMP_INVALID: Combined strength exceeds product weight.'; END IF;
    IF EXISTS (SELECT FROM public.product_parent_ingredients WHERE parent_id=p_parent_id AND status='active'
               AND NOT (ingredient_id=ANY(ids))) THEN RAISE EXCEPTION 'CMP_INVALID: Existing ingredient omitted.'; END IF;
    -- A package replacement can change covered sizes, never the last manual list.
    -- Sort the rows so order is immaterial. Printed strengths stay exact strings.
    IF prior.dependencies <> '{}'::jsonb AND
       (SELECT jsonb_agg(i ORDER BY i) FROM jsonb_array_elements(prior.label->'ingredients') i)
       IS DISTINCT FROM
       (SELECT jsonb_agg(i ORDER BY i) FROM jsonb_array_elements(p_label->'ingredients') i)
    THEN RAISE EXCEPTION 'CMP_INVALID: Withdraw the previous verification before correcting label facts.'; END IF;
  ELSE RAISE EXCEPTION 'CMP_INVALID: Unknown action.';
  END IF;
  impact := public._cmp_impact_v2(p_parent_id,true) || jsonb_build_object('current_product_ids',
    ARRAY(SELECT jsonb_object_keys(prior.dependencies) ORDER BY 1));
  RETURN jsonb_build_object('revision',p_expected_revision,'impact',impact,'dependencies',deps,'chemistry',chem,
    'fingerprint',encode(sha256(convert_to(jsonb_build_array(auth.uid(),p_parent_id,p_expected_revision,p_label,deps,chem,impact)::text,'UTF8')),'hex'));
END;
$$;

DO $postflight$
BEGIN
  IF EXISTS (
    SELECT FROM (VALUES
      ('public._cmp_precision_current(public.product_parent_ingredients)', 'acf9124efa8989748fbc67e0dda0862b', 's', false),
      ('public._cmp_epa_check(uuid,uuid)', 'cb1535be181a5e56250bf2b83cc79c5b', 's', false),
      ('public._cmp_manual_warning(text,jsonb,text)', 'c6b1856408a7155a8214a0ace2fa6ae0', 'i', true),
      ('public._cmp_price_for_size(jsonb,text,numeric[],int)', 'efeb1627786469b79b3a7ec92771acf4', 's', false),
      ('public._cmp_impact_v2(uuid,boolean)', '525948a9032d4a7d1016179499f5ce27', 's', false),
      ('public._cmp_label_prepare(uuid,integer,jsonb)', 'dced3e11a2696c6f80e8251a868ef4bb', 's', false),
      ('public._cmp_registration_evidence(text)', 'd8a749144c6ee3716119214223a5e6bc', 's', false)
    ) AS pin(sig, body_md5, volatile, strict)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
    WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
       OR p.proowner <> 'postgres'::regrole OR p.prosecdef
       OR p.provolatile <> pin.volatile::"char" OR p.proisstrict <> pin.strict
       OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
       OR has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR has_function_privilege('service_role', p.oid, 'EXECUTE') OR has_function_privilege('metabase_ro', p.oid, 'EXECUTE')
  ) THEN RAISE EXCEPTION 'POSTFLIGHT_CMP2_CURRENT_EPA_EVIDENCE: a comparison function did not take its new body or privileges'; END IF;
END
$postflight$;
