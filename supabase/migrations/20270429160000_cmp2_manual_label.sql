-- Manual label evidence is comparison-only. A new revision replaces the complete selection.
CREATE TABLE public.cmp_label_events (
  parent_id uuid NOT NULL REFERENCES public.product_parents(id),
  revision integer NOT NULL CHECK (revision > 0),
  actor_id uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  label jsonb NOT NULL,
  chemistry jsonb NOT NULL,
  dependencies jsonb NOT NULL,
  reviewed_impact jsonb NOT NULL,
  PRIMARY KEY (parent_id, revision)
);
ALTER TABLE public.cmp_label_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY cmp_label_private ON public.cmp_label_events FOR ALL USING (false) WITH CHECK (false);
REVOKE ALL ON public.cmp_label_events FROM PUBLIC, authenticated, anon, service_role, metabase_ro;
CREATE TRIGGER immutable_cmp_label BEFORE UPDATE OR DELETE OR TRUNCATE ON public.cmp_label_events
FOR EACH STATEMENT EXECUTE FUNCTION public._cmp_history_append_only();

-- Only a missing verification may be filled. Never clear a conflict or count a timeout as evidence.
CREATE FUNCTION public._cmp_label_dependency(p_parent uuid, p_product uuid, p_label jsonb)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    -- Existing identity history keeps name/SKU reversals stale without invalidating price changes.
    'identity_edits', (SELECT count(*) FROM public.product_change_history h
      WHERE h.product_id=p.id AND h.field_name IN ('product_name','sku','is_active','manufacturer','container_size',
        'container_unit','container_type','packaging_variant','unit_size','inventory_unit','product_form')),
    'registration', n.reg, 'member', extract(epoch FROM m.cmp_verify_after), 'form', pp.product_form,
    'family', jsonb_build_array(pp.formulation_type,pp.safener,
      (SELECT count(*) FROM public.product_parent_events e WHERE e.parent_id=p_parent AND e.event_type='identity_corrected')),
    'label', jsonb_build_array(r.epa_registration,r.label_url,r.label_accepted_on,public._cmp_registration_label_version(n.reg),
                              r.registration_status,r.registration_version),
    'ingredients', (SELECT jsonb_agg(jsonb_build_array(i.id,i.row_version,i.status) ORDER BY i.id)
      FROM public.active_ingredients i WHERE i.id IN (
        SELECT unnest(ARRAY[(j->>'ingredient_id')::uuid,(j->>'acid_id')::uuid,f.canonical_ingredient_id])
        FROM jsonb_array_elements(p_label->'ingredients') j
        JOIN public.active_ingredients f ON f.id=(j->>'ingredient_id')::uuid)),
    -- A successful result applies to the registration even when requested from a different family.
    'registration_checks', (SELECT jsonb_agg(l.id ORDER BY l.id) FROM public.epa_lookups l
      WHERE l.epa_registration=n.reg AND l.status='recorded'
        AND NOT EXISTS (SELECT FROM public.epa_lookup_failures f WHERE f.lookup_id=l.id)),
    'proposals', (SELECT jsonb_agg(jsonb_build_array(c.id,c.proposal_version) ORDER BY c.id)
       FROM public.epa_chemistry_proposals c WHERE c.epa_registration=n.reg
       AND (c.parent_id=p_parent OR (c.link_kind='size' AND c.link_id=p_product))),
    'catalog', (SELECT jsonb_agg(jsonb_build_array(c.id,c.row_version,c.status) ORDER BY c.id)
      FROM public.product_parent_ingredients c WHERE c.parent_id=p_parent),
    'density', d.lb_per_gal, 'density_id', d.weight_row_id,
    'density_version', coalesce((SELECT density_version FROM public.product_parent_density_state
                                WHERE parent_id=p_parent),0))
  FROM public.product_parent_members m JOIN public.products p ON p.id=m.product_id
  JOIN public.product_parents pp ON pp.id=m.parent_id
  CROSS JOIN LATERAL (SELECT COALESCE(public._normalize_epa_registration(p.epa_registration),
    public._normalize_epa_registration(pp.generic_epa_registration)) AS reg) n
  CROSS JOIN LATERAL public._approved_parent_lb_per_gal(p_parent) d
  LEFT JOIN public.epa_registrations r ON r.epa_registration=n.reg
  WHERE m.parent_id=p_parent AND m.product_id=p_product AND p.is_active AND pp.is_active
    AND n.reg=p_label->>'registration' AND pp.product_form IN ('liquid','dry')
    AND r.registration_status IS DISTINCT FROM 'cancelled'
    AND (r.label_url IS NULL OR btrim(r.label_url)=btrim(p_label->>'label_url'))
    AND public._cmp_epa_problem(p_parent,p_product) =
      'Ingredient list not confirmed: verification required for this registration and package'
    AND NOT EXISTS (SELECT FROM public.epa_lookup_failures f WHERE f.epa_registration=n.reg AND f.reason='transferred')
    -- Membership dates limit positive proof, never unresolved conflicts. Require a
    -- later committed resolution on the original link, including after a reversal.
    AND NOT EXISTS (
      SELECT FROM public.epa_chemistry_proposals c JOIN public.epa_lookups l ON l.id=c.lookup_id
      WHERE c.epa_registration=n.reg AND (c.parent_id=p_parent OR (c.link_kind='size' AND c.link_id=p_product))
        AND (c.status IN ('proposed','held') OR (
          (c.status='rejected' OR (c.status IN ('superseded','committed')
            AND EXISTS (SELECT FROM public._cmp_epa_identity_check(p_parent,c.epa_input->'ingredients') checked
                        WHERE checked.problem IS NOT NULL OR cardinality(checked.manual_conflicts)>0)))
          AND NOT EXISTS (
            SELECT FROM public.epa_chemistry_proposals resolved JOIN public.epa_lookups lr ON lr.id=resolved.lookup_id
            WHERE resolved.epa_registration=n.reg AND (c.link_kind='size' OR resolved.parent_id=c.parent_id)
              AND resolved.link_kind=c.link_kind AND resolved.link_id=c.link_id
              AND resolved.status='committed' AND lr.status='recorded' AND lr.requested_at>l.requested_at
          )
        ))
    )
$$;

CREATE FUNCTION public._cmp_manual_chemistry(p_parent uuid,p_product uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT e.chemistry FROM (
    SELECT * FROM public.cmp_label_events WHERE parent_id=p_parent ORDER BY revision DESC LIMIT 1
  ) e WHERE e.dependencies ? p_product::text
    AND e.dependencies->p_product::text = public._cmp_label_dependency(p_parent,p_product,e.label)
$$;

CREATE FUNCTION public.list_cmp_label_options()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public._cmp_authorize(true);
  RETURN jsonb_build_object('parents',COALESCE((
    SELECT jsonb_agg(jsonb_build_object('parent_id',pp.id,'name',pp.name,'revision',COALESCE(e.revision,0),
      'can_withdraw',coalesce(e.dependencies <> '{}'::jsonb,false),
      'sizes',coalesce(s.sizes,'[]'::jsonb)) ORDER BY pp.name,pp.id)
    FROM public.product_parents pp
    LEFT JOIN LATERAL (SELECT revision,dependencies FROM public.cmp_label_events WHERE parent_id=pp.id
       ORDER BY revision DESC LIMIT 1) e ON true
    CROSS JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('product_id',p.id,'name',p.product_name,'code',coalesce(nullif(p.sku,''),p.id::text),
        'registration',n.reg,'label_url',r.label_url,'verified',public._cmp_manual_chemistry(pp.id,p.id) IS NOT NULL,
        'selected',coalesce(e.dependencies ? p.id::text,false)) ORDER BY p.product_name,p.id) sizes
      FROM public.product_parent_members m JOIN public.products p ON p.id=m.product_id
      CROSS JOIN LATERAL (SELECT COALESCE(public._normalize_epa_registration(p.epa_registration),
        public._normalize_epa_registration(pp.generic_epa_registration)) reg) n
      LEFT JOIN public.epa_registrations r ON r.epa_registration=n.reg
      WHERE m.parent_id=pp.id AND p.is_active AND n.reg IS NOT NULL
    ) s WHERE (pp.is_active AND s.sizes IS NOT NULL) OR e.dependencies <> '{}'::jsonb
  ),'[]'::jsonb),'ingredients',COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id',i.id,'name',i.name,'cas',i.cas,'acid_id',i.canonical_ingredient_id,
      'is_parent_form',i.is_parent_form) ORDER BY i.name,i.id)
    FROM public.active_ingredients i WHERE i.status='active'
  ),'[]'::jsonb));
END;
$$;

-- A manual-aware choice never overwrites the last choice a legacy screen can use.
CREATE TABLE public.cmp_label_choices (
  kind text NOT NULL CHECK (kind IN ('reference','copy')),
  target uuid NOT NULL,
  row_version int NOT NULL CHECK (row_version>1),
  set_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  before_values jsonb NOT NULL,
  after_values jsonb NOT NULL,
  PRIMARY KEY(kind,target,row_version)
);
ALTER TABLE public.cmp_label_choices ENABLE ROW LEVEL SECURITY;
CREATE POLICY cmp_label_choices_private ON public.cmp_label_choices FOR ALL USING(false) WITH CHECK(false);
REVOKE ALL ON public.cmp_label_choices FROM PUBLIC, authenticated, anon, service_role, metabase_ro;
CREATE TRIGGER immutable_cmp_label_choice BEFORE UPDATE OR DELETE OR TRUNCATE ON public.cmp_label_choices
FOR EACH STATEMENT EXECUTE FUNCTION public._cmp_history_append_only();
CREATE VIEW public.cmp_effective_references WITH (security_invoker=true) AS
WITH current_choice AS (
  SELECT DISTINCT ON (target) * FROM public.cmp_label_choices WHERE kind='reference' ORDER BY target,row_version DESC
)
SELECT * FROM public.cmp_reference_generics old
WHERE NOT EXISTS (SELECT FROM current_choice c WHERE c.target=old.acid_ingredient_id)
UNION ALL
SELECT target, (after_values->>'product_id')::uuid,(after_values->>'parent_id')::uuid,
  row_version,set_by,created_at,created_at FROM current_choice;
REVOKE ALL ON public.cmp_effective_references FROM PUBLIC, authenticated, anon, service_role, metabase_ro;
CREATE VIEW public.cmp_effective_copies WITH (security_invoker=true) AS
WITH current_choice AS (
  SELECT DISTINCT ON (target) * FROM public.cmp_label_choices WHERE kind='copy' ORDER BY target,row_version DESC
)
SELECT * FROM public.cmp_copy_overrides old
WHERE NOT EXISTS (SELECT FROM current_choice c WHERE c.target=old.brand_parent_id)
UNION ALL
SELECT target, after_values->>'mode', (after_values->>'product_id')::uuid,(after_values->>'parent_id')::uuid,
  row_version,set_by,created_at,created_at FROM current_choice;
REVOKE ALL ON public.cmp_effective_copies FROM PUBLIC, authenticated, anon, service_role, metabase_ro;

CREATE OR REPLACE FUNCTION public._cmp_generic_problem_v2(p_product uuid, p_ignore_withdrawal boolean DEFAULT false)
RETURNS text LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN p.id IS NULL OR p.is_active IS NOT TRUE THEN 'Product is inactive or missing'
    WHEN pp.id IS NULL OR pp.is_active IS NOT TRUE THEN 'Product has no active parent'
    WHEN p_ignore_withdrawal IS NOT TRUE AND g.enabled IS NOT TRUE THEN 'Parent is not a reviewed generic'
    WHEN public._cmp_manual_chemistry(pp.id,p.id) IS NOT NULL THEN NULL ELSE public._cmp_epa_problem(pp.id, p.id) END
  FROM (SELECT 1) one LEFT JOIN public.products p ON p.id = p_product
  LEFT JOIN public.product_parent_members m ON m.product_id = p.id
  LEFT JOIN public.product_parents pp ON pp.id = m.parent_id
  LEFT JOIN public.cmp_generic_parents g ON g.parent_id = pp.id;
$$;

CREATE OR REPLACE FUNCTION public._cmp_reference_problem_with_status_v2(p_acid uuid, p_product uuid, p_ignore_withdrawal boolean)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  v_parent uuid;
  v_count integer;
  v_strength record;
  v_problem text;
BEGIN
  v_problem := public._cmp_generic_problem_v2(p_product, p_ignore_withdrawal);
  IF v_problem IS NOT NULL THEN RETURN v_problem; END IF;
  SELECT parent_id INTO v_parent FROM public.product_parent_members WHERE product_id = p_product;
  IF public._cmp_manual_chemistry(v_parent,p_product) IS NOT NULL THEN
    DECLARE
      chem jsonb := public._cmp_manual_chemistry(v_parent,p_product);
    BEGIN
      IF jsonb_array_length(chem)<>1 OR chem->0->>'acid_id' IS DISTINCT FROM p_acid::text THEN
        RETURN 'Reference must have exactly one matching ingredient';
      END IF;
      RETURN public._cmp_reference_unit_problem(p_product);
    END;
  END IF;
  SELECT count(*) INTO v_count
    FROM public.product_parent_ingredients r JOIN public.active_ingredients i ON i.id = r.ingredient_id
   WHERE r.parent_id = v_parent AND r.status = 'active' AND i.status = 'active';
  IF v_count <> 1 THEN RETURN 'Reference must have exactly one active ingredient'; END IF;
  SELECT * INTO v_strength FROM public._cmp_strengths(v_parent) WHERE acid_id = p_acid;
  IF NOT FOUND THEN RETURN 'Reference is for a different chemical'; END IF;
  RETURN COALESCE(v_strength.problem, public._cmp_reference_unit_problem(p_product));
END;
$$;

CREATE OR REPLACE FUNCTION public._cmp_reference_problem_v2(p_acid uuid, p_product uuid)
RETURNS text LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT public._cmp_reference_problem_with_status_v2(p_acid, p_product, false);
$$;

CREATE OR REPLACE FUNCTION public._cmp_copy_problem_with_status_v2(p_brand uuid, p_product uuid, p_ignore_withdrawal boolean)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  v_parent uuid;
  v_problem text;
  v_brand_chemistry jsonb;
BEGIN
  SELECT parent_id INTO v_parent FROM public.product_parent_members WHERE product_id = p_product;
  IF v_parent = p_brand THEN RETURN 'Same parent cannot be its own copy'; END IF;
  v_problem := public._cmp_generic_problem_v2(p_product, p_ignore_withdrawal);
  IF v_problem IS NOT NULL THEN RETURN v_problem; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.product_parents b JOIN public.product_parents c ON c.id = v_parent
    WHERE b.id = p_brand AND b.is_active AND b.product_form = c.product_form AND b.product_form IN ('liquid', 'dry')
  ) THEN RETURN 'Copy physical basis differs or brand parent is unavailable'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.product_parent_members m JOIN public.products s ON s.id = m.product_id
    WHERE m.parent_id = p_brand AND s.is_active AND (public._cmp_epa_problem(p_brand,s.id) IS NULL OR public._cmp_manual_chemistry(p_brand,s.id) IS NOT NULL)
  ) THEN RETURN 'Brand ingredient list not confirmed'; END IF;
  v_brand_chemistry := coalesce(public._cmp_manual_chemistry(v_parent,p_product),public._cmp_chemistry(v_parent));
  IF EXISTS (
    SELECT FROM public.product_parent_members m JOIN public.products s ON s.id=m.product_id
    WHERE m.parent_id=p_brand AND s.is_active
      AND (public._cmp_epa_problem(p_brand,s.id) IS NULL OR public._cmp_manual_chemistry(p_brand,s.id) IS NOT NULL)
      AND NOT public._cmp_match(coalesce(public._cmp_manual_chemistry(p_brand,s.id),public._cmp_chemistry(p_brand)),v_brand_chemistry)
  ) THEN
    RETURN 'Copy chemicals or strengths differ';
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public._cmp_copy_problem_v2(p_brand uuid, p_product uuid)
RETURNS text LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT public._cmp_copy_problem_with_status_v2(p_brand, p_product, false);
$$;

CREATE OR REPLACE FUNCTION public._cmp_label_impact(p_parent uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'references', COALESCE((SELECT jsonb_agg(jsonb_build_object('acid_ingredient_id', r.acid_ingredient_id,
      'picked_parent_id', r.picked_parent_id, 'current_parent_id', m.parent_id,
      'product_id', r.product_id, 'row_version', r.row_version, 'eligible', v.problem IS NULL,
      'problem', v.problem) ORDER BY r.acid_ingredient_id)
      FROM public.cmp_effective_references r
      LEFT JOIN public.product_parent_members m ON m.product_id = r.product_id
      CROSS JOIN LATERAL (SELECT CASE WHEN m.parent_id IS DISTINCT FROM r.picked_parent_id
        THEN 'Saved size moved to another parent' ELSE public._cmp_reference_problem_with_status_v2(r.acid_ingredient_id, r.product_id, true) END AS problem) v
      WHERE r.product_id IS NOT NULL AND (r.picked_parent_id = p_parent OR m.parent_id = p_parent)), '[]'::jsonb),
    'copies', COALESCE((SELECT jsonb_agg(jsonb_build_object('brand_parent_id', c.brand_parent_id,
      'picked_parent_id', c.picked_parent_id, 'current_parent_id', m.parent_id,
      'product_id', c.product_id, 'row_version', c.row_version, 'eligible', v.problem IS NULL,
      'problem', v.problem) ORDER BY c.brand_parent_id)
      FROM public.cmp_effective_copies c
      LEFT JOIN public.product_parent_members m ON m.product_id = c.product_id
      CROSS JOIN LATERAL (SELECT CASE WHEN m.parent_id IS DISTINCT FROM c.picked_parent_id
        THEN 'Saved size moved to another parent' ELSE public._cmp_copy_problem_with_status_v2(c.brand_parent_id, c.product_id, true) END AS problem) v
      WHERE c.mode = 'selected' AND c.product_id IS NOT NULL
        AND (c.brand_parent_id = p_parent OR c.picked_parent_id = p_parent OR m.parent_id = p_parent)), '[]'::jsonb));
$$;


-- The family flag is shared. Include both screens' picks even after their choices diverge.
-- Keep an identical list byte-compatible when the two screens agree.
CREATE FUNCTION public._cmp_impact_v2(p_parent uuid, p_label_review boolean DEFAULT false) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH impacts AS MATERIALIZED (
    SELECT public._cmp_impact(p_parent) legacy, public._cmp_label_impact(p_parent) current_picks
  )
  SELECT jsonb_object_agg(k, (
    SELECT coalesce(jsonb_agg(item ORDER BY position),'[]'::jsonb)
    FROM (
      SELECT item,min(n) position
      FROM jsonb_array_elements((legacy->k)||(current_picks->k)) WITH ORDINALITY AS choices(item,n)
      -- Only a label review affects a copy where this family is the brand.
      WHERE p_label_review OR k <> 'copies' OR item->>'brand_parent_id' IS DISTINCT FROM p_parent::text
      GROUP BY item
    ) distinct_choices
  ))
  FROM impacts CROSS JOIN unnest(ARRAY['references','copies']) k
$$;
REVOKE ALL ON FUNCTION public._cmp_label_impact(uuid) FROM PUBLIC,anon,authenticated,service_role,metabase_ro;

CREATE FUNCTION public._cmp_label_prepare(p_parent_id uuid,p_expected_revision int,p_label jsonb)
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
    has_precision := dep->'label'->>1 IS NOT NULL;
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

CREATE FUNCTION public.preview_cmp_label(p_parent_id uuid,p_expected_revision integer,p_label jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public._cmp_authorize(true);
  RETURN public._cmp_label_prepare(p_parent_id,p_expected_revision,p_label)-'dependencies'-'chemistry';
END;
$$;

CREATE FUNCTION public.save_cmp_label(p_parent_id uuid,p_expected_revision integer,p_label jsonb,p_fingerprint text,
  p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET lock_timeout = '1ms' AS $$
DECLARE
  fp text;
  result jsonb;
  plan jsonb;
BEGIN
  PERFORM public._cmp_authorize(true);
  fp := encode(sha256(convert_to(jsonb_build_array('cmp_label',p_parent_id,p_expected_revision,p_label,p_fingerprint)::text,'UTF8')),'hex');
  IF NOT pg_try_advisory_xact_lock(hashtextextended('crx.cmp_choices',0)) THEN
    RAISE EXCEPTION 'CMP_BUSY: A comparison is being edited. Try again.';
  END IF;
  result := public._cmp_choice(fp,NULL,p_idempotency_key);
  IF result IS NOT NULL THEN RETURN result; END IF;
  PERFORM public._cmp_lock_choices(p_parent_id,NULL);
  PERFORM 1 FROM public.product_parents WHERE id IN (
    SELECT brand_parent_id FROM public.cmp_effective_copies WHERE picked_parent_id=p_parent_id
  ) ORDER BY id FOR SHARE NOWAIT;
  PERFORM 1 FROM public.epa_registrations WHERE epa_registration=p_label->>'registration' FOR SHARE NOWAIT;
  plan := public._cmp_label_prepare(p_parent_id,p_expected_revision,p_label);
  IF p_fingerprint IS DISTINCT FROM plan->>'fingerprint' THEN RAISE EXCEPTION 'CMP_STALE: Preview the current label again.'; END IF;
  INSERT INTO public.cmp_label_events(parent_id,revision,actor_id,label,chemistry,dependencies,reviewed_impact)
    VALUES (p_parent_id,p_expected_revision+1,auth.uid(),p_label,plan->'chemistry',plan->'dependencies',plan->'impact');
  RETURN public._cmp_choice(fp,jsonb_build_object('success',true,'revision',p_expected_revision+1),p_idempotency_key);
EXCEPTION WHEN lock_not_available THEN
  RAISE EXCEPTION 'CMP_BUSY: The label or package is being edited. Try again.';
END;
$$;

CREATE OR REPLACE FUNCTION public._cmp_catalog_v2(p_ids uuid[], p_category text)
RETURNS TABLE (parent_id uuid, parent_name text, category text, form text, formulation text, safener text,
  active_count bigint, evidence_count integer, chemistry jsonb, chemicals jsonb, groups text[],
  sizes jsonb, parent_is_generic boolean, component_unit text)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT c.parent_id,c.parent_name,c.category,c.form,c.formulation,c.safener,
    CASE WHEN l.chem IS NULL THEN c.active_count ELSE jsonb_array_length(l.chem) END,
    c.evidence_count,coalesce(l.chem,c.chemistry),
    CASE WHEN l.chem IS NULL THEN c.chemicals ELSE (
      SELECT jsonb_agg(jsonb_build_object('id',j->'acid_id','name',j->'acid_name') ORDER BY j->>'acid_name')
      FROM jsonb_array_elements(l.chem) j) END,
    CASE WHEN l.chem IS NULL THEN c.groups ELSE ARRAY(
      SELECT DISTINCT a.scheme || ':' || public._moa_group_code_key(a.group_code)
      FROM public.active_ingredient_modes_of_action a
      WHERE a.status='active' AND EXISTS (SELECT FROM jsonb_array_elements(l.chem) j
          WHERE a.ingredient_id::text=j->>'acid_id' OR j->'form_ids' ? a.ingredient_id::text)
      UNION SELECT unnest(c.groups) ORDER BY 1
    ) END,jsonb_build_array(CASE WHEN l.chem IS NULL THEN s ELSE s ||
      jsonb_build_object('epa_problem',NULL,'manual_warning','Manually verified','manual_verified',true) END),
    c.parent_is_generic,c.component_unit
  FROM public._cmp_catalog(p_ids,p_category) c
  CROSS JOIN LATERAL jsonb_array_elements(c.sizes) s
  CROSS JOIN LATERAL (SELECT public._cmp_manual_chemistry(c.parent_id,(s->>'product_id')::uuid) chem OFFSET 0) l
$$;
CREATE OR REPLACE FUNCTION public._cmp_snapshot_v2(p_ids uuid[] DEFAULT NULL, p_category text DEFAULT NULL)
RETURNS TABLE (catalog jsonb, generics jsonb)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH parents AS MATERIALIZED (SELECT * FROM public._cmp_catalog_v2(p_ids,p_category))
  SELECT COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.parent_id) FROM parents p), '[]'::jsonb),
         COALESCE((SELECT jsonb_agg(jsonb_build_object('size', s - 'epa_problem' - 'manual_warning',
                  'manual_warning', s->>'manual_warning',
                  'form', p.form, 'formulation', p.formulation, 'safener', p.safener, 'component_unit', p.component_unit,
                  'active_count', p.active_count, 'chemistry', p.chemistry,
                  'reference_problem', CASE WHEN p.active_count = 1 THEN public._cmp_reference_unit_problem((s->>'product_id')::uuid) END)
                  ORDER BY s->>'product_id')
         FROM parents p CROSS JOIN LATERAL jsonb_array_elements(p.sizes) s
         WHERE p.parent_is_generic AND s->>'epa_problem' IS NULL AND p.active_count > 0
           AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p.chemistry) c WHERE c->>'problem' IS NOT NULL)), '[]'::jsonb);
$$;

CREATE OR REPLACE FUNCTION public._cmp_brand_options_v2(p_catalog jsonb, p_generics jsonb)
RETURNS TABLE (brand jsonb, candidates jsonb) LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  -- Eligibility is per family. Never hide a problem size or borrow a sibling's candidates.
  SELECT item, inspected FROM (
    SELECT p AS item, c.inspected, bool_or(
      (p->>'active_count')::int <> 1 OR jsonb_array_length(c.inspected) > 0
      OR ((p->>'evidence_count')::int > 1 AND EXISTS (
        SELECT FROM jsonb_array_elements(p->'sizes') s WHERE s->>'epa_problem' IS NOT NULL))
      OR EXISTS (SELECT 1 FROM public.cmp_effective_copies o WHERE o.brand_parent_id::text = p->>'parent_id' AND o.mode <> 'automatic')
    ) OVER (PARTITION BY p->>'parent_id') AS eligible
    FROM jsonb_array_elements(p_catalog) p
    CROSS JOIN LATERAL (
      SELECT CASE WHEN (p->>'active_count')::int > 0
            AND EXISTS (SELECT 1 FROM jsonb_array_elements(p->'sizes') s WHERE s->>'epa_problem' IS NULL)
        THEN public._cmp_copy_candidates((p->>'parent_id')::uuid, p->>'form', p->'chemistry', p_generics)
        ELSE '[]'::jsonb END AS inspected OFFSET 0
    ) c
  ) families WHERE eligible;
$$;

CREATE OR REPLACE FUNCTION public.list_cmp_options_v2()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_catalog jsonb;
  v_generics jsonb;
  v_result jsonb;
BEGIN
  PERFORM public._cmp_authorize(false);
  SELECT catalog, generics INTO v_catalog, v_generics FROM public._cmp_snapshot_v2();
  WITH packages AS MATERIALIZED (SELECT brand,brand->>'parent_id' parent_key FROM public._cmp_brand_options_v2(v_catalog,v_generics)),
  brands AS MATERIALIZED (
    SELECT (array_agg(brand ORDER BY (brand->>'active_count')::int DESC))[1] ||
      jsonb_build_object('sizes',jsonb_agg(brand->'sizes'->0 ORDER BY brand->'sizes'->0->>'product_id'),
        'groups',(SELECT coalesce(jsonb_agg(DISTINCT g),'[]'::jsonb) FROM packages b
          CROSS JOIN LATERAL jsonb_array_elements(b.brand->'groups') g WHERE b.parent_key=a.parent_key),
        'chemicals',(SELECT coalesce(jsonb_agg(DISTINCT j),'[]'::jsonb) FROM packages b
          CROSS JOIN LATERAL jsonb_array_elements(b.brand->'chemicals') j WHERE b.parent_key=a.parent_key)) brand
    FROM packages a GROUP BY a.parent_key
  ),
  chemicals AS (
    SELECT DISTINCT c FROM brands CROSS JOIN LATERAL jsonb_array_elements(brand->'chemicals') c
  ), groups AS (
    SELECT DISTINCT g FROM brands CROSS JOIN LATERAL jsonb_array_elements_text(brand->'groups') g
  )
  SELECT jsonb_build_object(
    'brands', COALESCE((SELECT jsonb_agg(jsonb_build_object('parent_id', brand->'parent_id',
      'parent_name', brand->'parent_name', 'category', brand->'category',
      'can_build', (brand->>'active_count')::int >= 2,
      'chemicals', brand->'chemicals', 'groups', brand->'groups',
      'sizes', (SELECT jsonb_agg(s - 'epa_problem' - 'manual_warning' ORDER BY s->>'product_id') FROM jsonb_array_elements(brand->'sizes') s))
      ORDER BY brand->>'parent_name', brand->>'parent_id') FROM brands), '[]'::jsonb),
    'categories', ARRAY(SELECT name FROM public.product_categories ORDER BY name),
    'chemicals', COALESCE((SELECT jsonb_agg(c ORDER BY c->>'name', c->>'id') FROM chemicals), '[]'::jsonb),
    'groups', ARRAY(SELECT g FROM groups ORDER BY g),
    'generics', COALESCE((SELECT jsonb_agg(jsonb_build_object('acid_ingredient_id', g->'chemistry'->0->'acid_id',
      'product', g->'size') ORDER BY g->'size'->>'product_id')
      FROM jsonb_array_elements(v_generics) g WHERE (g->>'active_count')::int = 1 AND g->>'reference_problem' IS NULL), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.list_cmp_reference_generics_v2()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_catalog jsonb;
  v_generics jsonb;
  v_result jsonb;
BEGIN
  PERFORM public._cmp_authorize(true);
  SELECT catalog, generics INTO v_catalog, v_generics FROM public._cmp_snapshot_v2();
  WITH brands AS MATERIALIZED (
    SELECT (array_agg(brand))[1] brand, coalesce(jsonb_agg(DISTINCT s) FILTER (WHERE s IS NOT NULL
      AND public._cmp_copy_problem_v2((brand->>'parent_id')::uuid,(s->>'product_id')::uuid) IS NULL),'[]'::jsonb) candidates
    FROM public._cmp_brand_options_v2(v_catalog,v_generics) b LEFT JOIN LATERAL jsonb_array_elements(candidates) s ON true
    GROUP BY brand->>'parent_id'
  ), saved_copies AS (
    SELECT pp.id AS brand_id, pp.name, pp.is_active, b.candidates, c.mode, c.product_id, c.picked_parent_id, c.row_version, m.parent_id
    FROM public.product_parents pp
    LEFT JOIN brands b ON b.brand->>'parent_id' = pp.id::text
    LEFT JOIN public.cmp_effective_copies c ON c.brand_parent_id = pp.id
    LEFT JOIN public.product_parent_members m ON m.product_id = c.product_id
    WHERE c.brand_parent_id IS NOT NULL OR jsonb_array_length(b.candidates) > 0
  )
  SELECT jsonb_build_object(
    'references', COALESCE((SELECT jsonb_agg(jsonb_build_object('acid_ingredient_id', i.id,
      'acid_name', i.name, 'product', public._cmp_size(r.product_id, r.picked_parent_id),
      'picked_parent_id', r.picked_parent_id, 'current_parent_id', m.parent_id, 'row_version', COALESCE(r.row_version, 1),
      'problem', CASE WHEN r.product_id IS NOT NULL THEN CASE WHEN m.parent_id IS DISTINCT FROM r.picked_parent_id
          THEN 'Saved size moved to another parent' ELSE public._cmp_reference_problem_v2(i.id, r.product_id) END END,
      'candidates', COALESCE((SELECT jsonb_agg(g->'size' ORDER BY g->'size'->>'product_id') FROM jsonb_array_elements(v_generics) g
        WHERE (g->>'active_count')::int = 1 AND g->>'reference_problem' IS NULL AND g->'chemistry'->0->>'acid_id' = i.id::text), '[]'::jsonb))
      ORDER BY i.name, i.id)
      FROM public.active_ingredients i LEFT JOIN public.cmp_effective_references r ON r.acid_ingredient_id = i.id
      LEFT JOIN public.product_parent_members m ON m.product_id = r.product_id
      WHERE (i.status = 'active' AND i.canonical_ingredient_id IS NULL) OR r.acid_ingredient_id IS NOT NULL), '[]'::jsonb),
    'generic_parents', COALESCE((SELECT jsonb_agg(jsonb_build_object('parent_id', pp.id, 'parent_name', pp.name,
      'is_active', pp.is_active, 'enabled', COALESCE(g.enabled, false), 'row_version', COALESCE(g.row_version, 1),
      'impact', public._cmp_impact_v2(pp.id)) ORDER BY pp.name, pp.id)
      FROM public.product_parents pp LEFT JOIN public.cmp_generic_parents g ON g.parent_id = pp.id
      WHERE pp.is_active OR g.parent_id IS NOT NULL), '[]'::jsonb),
    'copies', COALESCE((SELECT jsonb_agg(jsonb_build_object('brand_parent_id', c.brand_id, 'parent_name', c.name,
      'mode', COALESCE(c.mode, 'automatic'), 'product', public._cmp_size(c.product_id, c.picked_parent_id),
      'is_active', c.is_active, 'picked_parent_id', c.picked_parent_id, 'current_parent_id', c.parent_id,
      'row_version', COALESCE(c.row_version, 1),
      'problem', CASE WHEN c.product_id IS NOT NULL THEN CASE WHEN c.parent_id IS DISTINCT FROM c.picked_parent_id
          THEN 'Saved size moved to another parent' ELSE public._cmp_copy_problem_v2(c.brand_id, c.product_id) END END,
      'candidates', COALESCE(c.candidates, '[]'::jsonb)) ORDER BY c.name, c.brand_id) FROM saved_copies c), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$$;


CREATE FUNCTION public._cmp_manual_warning_v2(p_option text,p_size jsonb,p_warning text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN p_warning='Manually verified' THEN format('Manually verified · %s · %s',p_option,p_size->>'product_name')
         ELSE public._cmp_manual_warning(p_option,p_size,p_warning) END
$$;
CREATE OR REPLACE FUNCTION public._cmp_row_v2(
  p_brand jsonb, p_size jsonb, p_candidates jsonb, p_generics jsonb, p_rate_edit jsonb, p_swaps jsonb,
  p_tier int, p_admin boolean
) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  v_parent uuid := (p_brand->>'parent_id')::uuid;
  v_product uuid := (p_size->>'product_id')::uuid;
  v_form text := p_brand->>'form';
  v_base_unit text := CASE v_form WHEN 'liquid' THEN 'gal' WHEN 'dry' THEN 'lb' END;
  v_count int := (p_brand->>'active_count')::int;
  v_base_problem text;
  v_approved record;
  v_approved_json jsonb;
  v_rate_value numeric;
  v_rate_info jsonb;
  v_rate numeric[];
  v_basis numeric[];
  v_may_edit boolean;
  v_brand_price record;
  v_brand_cost record;
  v_brand jsonb;
  v_build jsonb;
  v_copy jsonb;
  v_copy_status text := 'none';
  v_copy_problem text;
  v_copy_size jsonb;
  v_copy_selected public.cmp_effective_copies%ROWTYPE;
  v_copy_price record;
  v_copy_cost record;
  v_warnings text[] := ARRAY[
    'Adjuvants excluded. This can disadvantage premium options whose package includes adjuvants.',
    'Built-in surfactant and premium quality are unverified unless stated in the catalog.',
    'Ingredient benchmarks do not verify label use or restricted-use status.'
  ];
  v_problems text[] := '{}';
  v_components jsonb := '[]';
  v_component jsonb;
  v_chemical jsonb;
  v_swap jsonb;
  v_reference public.cmp_effective_references%ROWTYPE;
  v_candidate jsonb;
  v_reference_parent uuid;
  v_reference_size jsonb;
  v_reference_product uuid;
  v_reference_form text;
  v_reference_basis text;
  v_reference_strength numeric;
  v_reference_problem text;
  v_target numeric[];
  v_qty numeric[];
  v_unit text;
  v_display_qty numeric[];
  v_price record;
  v_cost record;
  v_build_price numeric[] := ARRAY[0,1];
  v_build_cost numeric[] := ARRAY[0,1];
  v_build_price_reasons text[] := '{}';
  v_build_cost_reasons text[] := '{}';
  v_result jsonb;
  v_profit_winners text[];
  v_profit_missing text[];
BEGIN
  v_base_problem := CASE WHEN v_count = 0 THEN concat_ws(' · ', 'No chemistry entered', p_size->>'epa_problem') ELSE p_size->>'epa_problem' END;
  -- The caller may still have a swap for an ingredient removed by the latest review.
  -- Use current public comparison facts only. Do not expose any previous label contents.
  IF EXISTS (SELECT FROM jsonb_array_elements(p_swaps) sw
    WHERE sw->>'brand_product_id'=p_size->>'product_id' AND (v_count<2 OR NOT EXISTS (
      SELECT FROM jsonb_array_elements(p_brand->'chemistry') c WHERE c->>'acid_id'=sw->>'acid_ingredient_id'
    ))) THEN
    v_base_problem := concat_ws(' · ', v_base_problem, 'Swap unavailable. Reset this size and compare again.');
  END IF;
  IF EXISTS (SELECT FROM jsonb_array_elements(p_brand->'chemistry') c
             WHERE (c->>'exceeds_density')::boolean) THEN
    v_base_problem := concat_ws(' · ', v_base_problem, 'Ingredient weight exceeds approved density');
  END IF;
  IF v_base_problem IS NOT NULL THEN v_problems := array_append(v_problems, v_base_problem); END IF;
  IF p_size->>'manual_warning' IS NOT NULL THEN
    v_warnings := array_append(v_warnings, public._cmp_manual_warning_v2('brand', p_size, p_size->>'manual_warning'));
  END IF;
  v_warnings := v_warnings || ARRAY[
    'Brand formulation: ' || COALESCE(p_brand->>'formulation', 'unknown'),
    'Brand safener: ' || COALESCE(p_brand->>'safener', 'unknown')
  ];

  SELECT r.recommended, r.unit, r.basis, u.kind, u.factor INTO v_approved
    FROM public.product_rates r JOIN public.product_rate_units u ON u.code = r.unit
   WHERE r.parent_id = v_parent AND r.status = 'approved' AND r.is_quoting_default
     AND r.basis_confirmed AND r.basis = 'per_acre';
  IF v_approved.unit IS NULL THEN
    v_problems := array_append(v_problems, 'No approved comparison default');
  ELSE
    v_approved_json := jsonb_build_object('value', trim_scale(v_approved.recommended)::text,
      'unit', v_approved.unit, 'basis', v_approved.basis);
    v_may_edit := p_rate_edit IS NOT NULL AND p_rate_edit->>'unit' = v_approved.unit;
    v_rate_value := CASE WHEN v_may_edit THEN (p_rate_edit->>'rate')::numeric ELSE v_approved.recommended END;
    v_rate_info := jsonb_build_object('value', trim_scale(v_rate_value)::text, 'unit', v_approved.unit, 'what_if', v_may_edit);
    v_rate := CASE WHEN v_rate_value > 0 AND v_form = 'liquid' AND v_approved.kind = 'volume'
             AND v_approved.unit IN ('gal','qt','pt','fl_oz') AND v_approved.factor > 0
          THEN public._cmp_fraction(v_rate_value * v_approved.factor, 128)
        WHEN v_rate_value > 0 AND v_form = 'dry' AND v_approved.kind = 'weight'
             AND v_approved.unit IN ('lb','dry_oz','oz','g','mg') AND v_approved.factor > 0
          THEN public._cmp_fraction(v_rate_value * v_approved.factor, 453592.37) END;
    IF v_rate IS NULL THEN v_problems := array_append(v_problems, 'Comparison rate required or unit unsupported'); END IF;
  END IF;

  IF v_base_problem IS NULL THEN v_basis := v_rate; END IF;
  SELECT * INTO v_brand_price FROM public._cmp_price_for_size(p_size, v_form, v_rate, p_tier);
  IF p_admin THEN
    SELECT * INTO v_brand_cost FROM public._cmp_price_for_size(p_size, v_form, v_rate, 0);
  ELSE
    SELECT NULL::numeric[] AS amount, NULL::text AS reason INTO v_brand_cost;
  END IF;
  v_brand := public._cmp_program(p_size - 'epa_problem' - 'manual_warning', v_brand_price.amount, v_brand_cost.amount, v_rate, NULL, NULL,
    v_brand_price.reason, v_brand_cost.reason, v_brand_price.price_date, p_admin);

  -- Older lists can keep an incomplete row visible, never turn a single active into a build.
  IF v_count >= 2 THEN
    FOR v_chemical IN SELECT c FROM jsonb_array_elements(p_brand->'chemistry') c ORDER BY c->>'acid_name', c->>'acid_id' LOOP
      SELECT s INTO v_swap FROM jsonb_array_elements(p_swaps) s
      WHERE s->>'brand_product_id' = v_product::text AND s->>'acid_ingredient_id' = v_chemical->>'acid_id';
      SELECT * INTO v_reference FROM public.cmp_effective_references WHERE acid_ingredient_id = (v_chemical->>'acid_id')::uuid;
      v_reference_product := COALESCE((v_swap->>'product_id')::uuid, v_reference.product_id);
      SELECT parent_id INTO v_reference_parent FROM public.product_parent_members WHERE product_id = v_reference_product;
      SELECT g INTO v_candidate FROM jsonb_array_elements(p_generics) g WHERE g->'size'->>'product_id' = v_reference_product::text;
      v_reference_size := public._cmp_size(v_reference_product, CASE WHEN v_swap IS NULL THEN v_reference.picked_parent_id END);
      v_reference_problem := CASE
        WHEN v_reference_product IS NULL THEN 'No reference generic chosen'
        WHEN v_swap IS NULL AND v_reference_parent IS DISTINCT FROM v_reference.picked_parent_id THEN 'Saved size moved to another parent'
        WHEN v_candidate IS NULL THEN public._cmp_reference_problem_v2((v_chemical->>'acid_id')::uuid, v_reference_product)
        WHEN (v_candidate->>'active_count')::int <> 1 THEN 'Reference must have exactly one active ingredient'
        WHEN v_candidate->'chemistry'->0->>'acid_id' <> v_chemical->>'acid_id' THEN 'Reference is for a different chemical'
        ELSE v_candidate->>'reference_problem'
      END;
      v_reference_form := v_candidate->'chemistry'->0->'forms'->>0;
      IF v_candidate->'size'->>'manual_verified'='true' THEN
        v_reference_size := v_reference_size || jsonb_build_object('manual_verified',true);
      END IF;
      v_reference_basis := v_candidate->'chemistry'->0->>'strength_basis';
      v_reference_strength := (v_candidate->'chemistry'->0->>'strength')::numeric;
      IF v_reference_problem IS NULL AND v_chemical->>'strength_basis' IS DISTINCT FROM v_reference_basis THEN
        v_reference_problem := 'Reference and brand use incompatible strength bases';
      END IF;
      v_reference_problem := NULLIF(concat_ws(' · ', v_chemical->>'problem', v_reference_problem), '');
      IF v_reference_problem IS NOT NULL THEN
        v_problems := array_append(v_problems, (v_chemical->>'acid_name') || ': ' || v_reference_problem);
      END IF;
      IF v_reference_problem IS NOT NULL THEN
        v_reference_form := NULL;
        v_reference_basis := NULL;
        v_reference_strength := NULL;
      ELSIF v_chemical->'form_ids' IS DISTINCT FROM v_candidate#>'{chemistry,0,form_ids}' THEN
        v_warnings := array_append(v_warnings, 'Form differs: premix uses ' ||
          (SELECT string_agg(f, ', ' ORDER BY f) FROM jsonb_array_elements_text(v_chemical->'forms') f) ||
          ', build uses ' || v_reference_form || '. Equal active amounts do not establish the same label use.');
      END IF;

      IF v_reference_problem IS NULL AND p_brand->>'safener' <> v_candidate->>'safener' THEN
        v_warnings := array_append(v_warnings, format('Safener differs for %s. Brand %s, reference %s.',
          v_chemical->>'acid_name', p_brand->>'safener', v_candidate->>'safener'));
      END IF;
      v_target := public._cmp_fraction(v_basis[1] * (v_chemical->>'strength')::numeric, v_basis[2]);
      v_qty := CASE WHEN v_reference_problem IS NULL
        THEN public._cmp_fraction(v_target[1], v_target[2] * v_reference_strength) END;
      IF v_reference_strength IS NOT NULL AND v_candidate->>'manual_warning' IS NOT NULL THEN
        v_warnings := array_append(v_warnings, public._cmp_manual_warning_v2('build ingredient', v_reference_size, v_candidate->>'manual_warning'));
      END IF;
      v_unit := CASE WHEN v_candidate->>'component_unit' IN ('gal', 'qt', 'pt', 'fl_oz', 'lb')
                     THEN v_candidate->>'component_unit' WHEN v_candidate->>'form' = 'dry' THEN 'lb' ELSE 'fl_oz' END;
      v_display_qty := public._cmp_fraction(v_qty[1] * CASE v_unit WHEN 'fl_oz' THEN 128 WHEN 'pt' THEN 8 WHEN 'qt' THEN 4 ELSE 1 END, v_qty[2]);
      SELECT * INTO v_price FROM public._cmp_price_for_size(v_reference_size, v_candidate->>'form', v_qty, p_tier);
      v_build_price := public._cmp_sum(v_build_price, v_price.amount);
      IF v_price.reason IS NOT NULL THEN
        v_build_price_reasons := array_append(v_build_price_reasons,
          (v_chemical->>'acid_name') || ': ' || COALESCE(v_reference_problem, v_price.reason));
      END IF;
      v_component := jsonb_build_object(
        'acid_ingredient_id', v_chemical->'acid_id', 'acid_name', v_chemical->'acid_name',
        'product', v_reference_size, 'target', public._cmp_ratio(v_target),
        'strength', public._cmp_ratio(public._cmp_fraction(v_reference_strength, 1)),
        'strength_unit', CASE v_candidate->>'form' WHEN 'liquid' THEN 'lb_per_gal' WHEN 'dry' THEN 'lb_per_lb' END,
        'strength_basis', v_reference_basis, 'strength_calculated', v_candidate->'chemistry'->0->'calculated',
        'target_basis', v_chemical->'strength_basis', 'target_calculated', v_chemical->'calculated',
        'quantity', public._cmp_ratio(v_display_qty), 'quantity_unit', CASE WHEN v_qty IS NOT NULL THEN v_unit END,
        'swapped', v_swap IS NOT NULL, 'problem', v_reference_problem,
        'forms', v_chemical->'forms', 'reference_form', v_reference_form,
        'reference_formulation', v_candidate->>'formulation', 'reference_safener', v_candidate->>'safener',
        'price_per_acre', public._cmp_ratio(v_price.amount),
        'price_reason', COALESCE(v_reference_problem, v_price.reason));
      IF p_admin THEN
        SELECT * INTO v_cost FROM public._cmp_price_for_size(v_reference_size, v_candidate->>'form', v_qty, 0);
        v_build_cost := public._cmp_sum(v_build_cost, v_cost.amount);
        IF v_cost.reason IS NOT NULL THEN
          v_build_cost_reasons := array_append(v_build_cost_reasons,
            (v_chemical->>'acid_name') || ': ' || COALESCE(v_reference_problem, v_cost.reason));
        END IF;
        v_component := v_component || jsonb_build_object(
          'price_date', v_price.price_date,
          'cost_per_acre', public._cmp_ratio(v_cost.amount),
          'cost_reason', COALESCE(v_reference_problem, v_cost.reason));
      END IF;
      v_components := v_components || jsonb_build_array(v_component);
    END LOOP;
    v_build := public._cmp_program(NULL,
      CASE WHEN v_basis IS NOT NULL THEN v_build_price END,
      CASE WHEN p_admin AND v_basis IS NOT NULL THEN v_build_cost END,
      v_rate, v_brand_price.amount, v_brand_cost.amount,
      COALESCE(v_base_problem, NULLIF(array_to_string(v_build_price_reasons, '; '), '')),
      COALESCE(v_base_problem, NULLIF(array_to_string(v_build_cost_reasons, '; '), '')),
      NULL, p_admin);
  END IF;

  SELECT * INTO v_copy_selected FROM public.cmp_effective_copies WHERE brand_parent_id = v_parent;
  IF v_copy_selected.mode = 'suppressed' THEN
    v_copy_status := 'suppressed';
  ELSIF v_copy_selected.mode = 'selected' THEN
    v_copy_size := public._cmp_size(v_copy_selected.product_id, v_copy_selected.picked_parent_id);
    SELECT parent_id INTO v_reference_parent FROM public.product_parent_members WHERE product_id = v_copy_selected.product_id;
    IF v_reference_parent IS DISTINCT FROM v_copy_selected.picked_parent_id THEN
      v_copy_problem := 'Saved size moved to another parent';
    ELSIF v_base_problem IS NOT NULL THEN
      v_copy_problem := v_base_problem;
    ELSIF public._cmp_copy_problem_v2(v_parent, v_copy_selected.product_id) IS NOT NULL THEN
      v_copy_problem := 'Saved copy no longer matches all verified sizes';
    ELSIF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c
                      WHERE c->>'product_id' = v_copy_selected.product_id::text) THEN
      v_copy_problem := COALESCE(public._cmp_copy_problem_v2(v_parent, v_copy_selected.product_id), 'Saved copy unavailable');
    END IF;
    v_copy_status := CASE WHEN v_copy_problem IS NOT NULL THEN 'invalid' ELSE 'selected' END;
  ELSIF v_base_problem IS NULL AND jsonb_array_length(p_candidates) = 1 THEN
    v_copy_size := p_candidates->0;
    v_copy_status := 'automatic';
  ELSIF v_base_problem IS NULL AND jsonb_array_length(p_candidates) > 1 THEN
    v_copy_status := 'ambiguous';
  END IF;
  IF v_copy_size IS NOT NULL THEN
    SELECT g INTO v_candidate FROM jsonb_array_elements(p_generics) g
      WHERE g->'size'->>'product_id' = v_copy_size->>'product_id';
    IF v_copy_problem IS NULL THEN
      IF v_candidate->>'manual_warning' IS NOT NULL THEN
        v_warnings := array_append(v_warnings, public._cmp_manual_warning_v2('generic copy', v_copy_size, v_candidate->>'manual_warning'));
      END IF;
      v_warnings := v_warnings || ARRAY[
        'Copy formulation: ' || COALESCE(v_candidate->>'formulation', 'unknown'),
        'Copy safener: ' || COALESCE(v_candidate->>'safener', 'unknown')
      ];
      IF p_brand->>'safener' <> v_candidate->>'safener' THEN
        v_warnings := array_append(v_warnings, 'The generic copy and brand have different safeners.');
      END IF;
      IF v_count = 1 THEN
        v_warnings := array_append(v_warnings, format('Brand form %s. Copy form %s.',
          p_brand#>>'{chemistry,0,forms,0}', v_candidate#>>'{chemistry,0,forms,0}'));
      END IF;
      IF EXISTS (SELECT FROM jsonb_array_elements(v_candidate->'chemistry') c WHERE c->>'calculated' = 'true') THEN
        v_warnings := array_append(v_warnings, 'Copy strength calculated from weight percentage and approved density.');
      END IF;
      IF v_count = 1 AND p_brand#>>'{chemistry,0,calculated}' = 'true' THEN
        v_warnings := array_append(v_warnings, 'Brand strength calculated from weight percentage and approved density.');
      END IF;
      FOR v_chemical IN SELECT b || jsonb_build_object('copy_forms', c->'forms') FROM jsonb_array_elements(p_brand->'chemistry') b
        JOIN jsonb_array_elements(v_candidate->'chemistry') c ON c->>'acid_id' = b->>'acid_id'
        WHERE c->'form_ids' IS DISTINCT FROM b->'form_ids'
        ORDER BY b->>'acid_name', b->>'acid_id' LOOP
        v_warnings := array_append(v_warnings, format('Ingredient form differs in copy: %s (%s). Brand %s, copy %s',
          v_chemical->>'acid_name', v_chemical->>'strength_basis',
          (SELECT string_agg(f, ', ') FROM jsonb_array_elements_text(v_chemical->'forms') f),
          (SELECT string_agg(f, ', ') FROM jsonb_array_elements_text(v_chemical->'copy_forms') f)));
      END LOOP;
    END IF;
    SELECT * INTO v_copy_price FROM public._cmp_price_for_size(v_copy_size, v_form,
      CASE WHEN v_copy_problem IS NULL THEN v_rate END, p_tier);
    IF p_admin THEN
      SELECT * INTO v_copy_cost FROM public._cmp_price_for_size(v_copy_size, v_form,
        CASE WHEN v_copy_problem IS NULL THEN v_rate END, 0);
    ELSE
      SELECT NULL::numeric[] AS amount, NULL::text AS reason INTO v_copy_cost;
    END IF;
    v_copy := public._cmp_program(v_copy_size, v_copy_price.amount, v_copy_cost.amount, v_rate,
      v_brand_price.amount, v_brand_cost.amount, COALESCE(v_copy_problem, v_copy_price.reason),
      COALESCE(v_copy_problem, v_copy_cost.reason), v_copy_price.price_date, p_admin);
  END IF;

  v_result := jsonb_build_object('parent_id', p_brand->'parent_id', 'parent_name', p_brand->'parent_name',
    'product_id', p_size->'product_id', 'product_name', p_size->'product_name', 'category', p_brand->'category',
    'chemicals', p_brand->'chemicals', 'groups', p_brand->'groups', 'warnings', to_jsonb(v_warnings), 'problems', to_jsonb(v_problems),
    'base_unit', v_base_unit, 'approved_rate', v_approved_json, 'rate', v_rate_info,
    'brand', v_brand, 'build', v_build, 'copy', v_copy, 'copy_status', v_copy_status,
    'copy_candidates', CASE WHEN v_base_problem IS NULL THEN p_candidates ELSE '[]'::jsonb END,
    'components', v_components, 'copy_problem', v_copy_problem);
  IF p_admin THEN
    IF v_base_problem IS NOT NULL OR (v_build IS NULL AND v_copy IS NULL AND v_copy_status <> 'ambiguous') THEN
      RETURN v_result || jsonb_build_object('profit_winners', '[]'::jsonb, 'profit_missing', '[]'::jsonb);
    END IF;
    WITH options AS (
      SELECT n, (program->'profit_per_acre'->>'numerator')::numeric AS profit_n,
        (program->'profit_per_acre'->>'denominator')::numeric AS profit_d
      FROM (VALUES ('brand', v_brand), ('build', v_build), ('copy', v_copy)) p(n, program)
      WHERE program IS NOT NULL OR (n = 'copy' AND v_copy_status IN ('ambiguous', 'invalid'))
    )
    SELECT ARRAY(SELECT o.n FROM options o WHERE o.profit_n IS NOT NULL AND NOT EXISTS
           (SELECT 1 FROM options b WHERE b.profit_n * o.profit_d > o.profit_n * b.profit_d) ORDER BY o.n),
           ARRAY(SELECT o.n FROM options o WHERE o.profit_n IS NULL ORDER BY o.n)
      INTO v_profit_winners, v_profit_missing;
    RETURN v_result || jsonb_build_object('profit_winners', v_profit_winners, 'profit_missing', v_profit_missing);
  END IF;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_brand_vs_generic_v2(
  p_parent_ids uuid[], p_category text, p_tier int, p_swaps jsonb DEFAULT '[]', p_rates jsonb DEFAULT '[]'
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_admin boolean := public._cmp_authorize(false);
  v_catalog jsonb;
  v_generics jsonb;
  v_selected jsonb;
  v_rows jsonb;
  v_unknown_category text;
  v_unknown uuid[];
  v_duplicate uuid[];
  v_dropped uuid[];
  v_edit jsonb;
  v_uuid_pattern constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  IF p_tier IS NULL OR p_tier NOT BETWEEN 1 AND 3 THEN RAISE EXCEPTION 'CMP_INVALID_TIER'; END IF;
  IF p_category IS NOT NULL AND COALESCE(cardinality(p_parent_ids), 0) > 0 THEN
    RAISE EXCEPTION 'CMP_CHOOSE_PARENTS_OR_CATEGORY';
  END IF;
  IF COALESCE(array_ndims(p_parent_ids), 1) > 1 OR array_position(p_parent_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'CMP_INVALID_PARENT_IDS';
  END IF;
  IF jsonb_typeof(p_swaps) IS DISTINCT FROM 'array' OR jsonb_typeof(p_rates) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'CMP_INVALID_SCENARIO';
  END IF;
  IF p_category IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.product_categories WHERE name = p_category) THEN
    v_unknown_category := p_category;
  END IF;

  SELECT catalog, generics INTO v_catalog, v_generics
    FROM public._cmp_snapshot_v2(COALESCE(p_parent_ids, '{}'::uuid[]), p_category);
  SELECT COALESCE(jsonb_agg(brand || jsonb_build_object('candidates', candidates) ORDER BY brand->>'parent_id'), '[]'::jsonb)
    INTO v_selected
    FROM public._cmp_brand_options_v2(v_catalog, v_generics)
   WHERE (brand->>'category' = p_category AND v_unknown_category IS NULL)
      OR (p_category IS NULL AND (brand->>'parent_id')::uuid = ANY(p_parent_ids));
  SELECT ARRAY(SELECT DISTINCT requested.id FROM unnest(p_parent_ids) requested(id)
      WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_selected) s WHERE s->>'parent_id' = requested.id::text)
      ORDER BY requested.id),
    ARRAY(SELECT requested.id FROM unnest(p_parent_ids) requested(id)
      GROUP BY requested.id HAVING count(*) > 1 ORDER BY requested.id)
    INTO v_unknown, v_duplicate;

  IF jsonb_array_length(p_rates) > jsonb_array_length(v_selected)
     OR jsonb_array_length(p_swaps) > (
       SELECT COALESCE(sum(jsonb_array_length(s->'sizes') * greatest(50,jsonb_array_length(s->'chemistry'))), 0)
       FROM jsonb_array_elements(v_selected) s
     ) THEN RAISE EXCEPTION 'CMP_SCENARIO_OUTSIDE_SELECTION'; END IF;
  FOR v_edit IN SELECT e FROM jsonb_array_elements(p_rates) e LOOP
    IF jsonb_typeof(v_edit) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'CMP_INVALID_RATE'; END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(v_edit)) <> 3
       OR jsonb_typeof(v_edit->'parent_id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_edit->'rate') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_edit->'unit') IS DISTINCT FROM 'string'
       OR (v_edit->>'parent_id') !~ v_uuid_pattern
       OR (v_edit->>'rate') !~ '^[0-9]{1,9}(\.[0-9]{1,6})?$'
       OR NOT EXISTS (SELECT 1 FROM public.product_rate_units WHERE code = v_edit->>'unit') THEN
      RAISE EXCEPTION 'CMP_INVALID_RATE';
    END IF;
    IF (v_edit->>'rate')::numeric <= 0 THEN RAISE EXCEPTION 'CMP_INVALID_RATE'; END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_selected) s WHERE s->>'parent_id' = v_edit->>'parent_id') THEN
      RAISE EXCEPTION 'CMP_RATE_OUTSIDE_SELECTION';
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rates) e GROUP BY e->>'parent_id' HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'CMP_DUPLICATE_RATE';
  END IF;

  FOR v_edit IN SELECT e FROM jsonb_array_elements(p_swaps) e LOOP
    IF jsonb_typeof(v_edit) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'CMP_INVALID_SWAP'; END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(v_edit)) <> 3
       OR jsonb_typeof(v_edit->'brand_product_id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_edit->'acid_ingredient_id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_edit->'product_id') IS DISTINCT FROM 'string'
       OR (v_edit->>'brand_product_id') !~ v_uuid_pattern OR (v_edit->>'acid_ingredient_id') !~ v_uuid_pattern
       OR (v_edit->>'product_id') !~ v_uuid_pattern THEN
      RAISE EXCEPTION 'CMP_INVALID_SWAP';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_selected) s
       CROSS JOIN LATERAL jsonb_array_elements(s->'sizes') b
       WHERE b->>'product_id' = v_edit->>'brand_product_id'
    ) THEN RAISE EXCEPTION 'CMP_SWAP_OUTSIDE_SELECTION'; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_swaps) e GROUP BY e->>'brand_product_id', e->>'acid_ingredient_id' HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'CMP_DUPLICATE_SWAP';
  END IF;

  SELECT ARRAY(
    SELECT (e->>'parent_id')::uuid FROM jsonb_array_elements(p_rates) e
    WHERE NOT EXISTS (SELECT 1 FROM public.product_rates r WHERE r.parent_id = (e->>'parent_id')::uuid
      AND r.status = 'approved' AND r.is_quoting_default AND r.basis_confirmed AND r.basis = 'per_acre' AND r.unit = e->>'unit')
    ORDER BY e->>'parent_id'
  ) INTO v_dropped;
  SELECT COALESCE(jsonb_agg(public._cmp_row_v2(s, b, s->'candidates', v_generics,
    (SELECT r FROM jsonb_array_elements(p_rates) r WHERE r->>'parent_id' = s->>'parent_id'),
    p_swaps, p_tier, v_admin) ORDER BY s->>'parent_id', b->>'product_id'), '[]'::jsonb)
    INTO v_rows
    FROM jsonb_array_elements(v_selected) s CROSS JOIN LATERAL jsonb_array_elements(s->'sizes') b;

  RETURN jsonb_build_object('is_admin', v_admin, 'rows', v_rows,
    'unknown_parent_ids', v_unknown, 'duplicate_parent_ids', v_duplicate,
    'unknown_category', v_unknown_category, 'dropped_rate_parent_ids', v_dropped);
END;
$$;

REVOKE ALL ON FUNCTION
  public._cmp_label_dependency(uuid,uuid,jsonb),
  public._cmp_manual_chemistry(uuid,uuid),
  public._cmp_label_prepare(uuid,integer,jsonb),
  public.list_cmp_label_options(),
  public.preview_cmp_label(uuid,integer,jsonb),
  public.save_cmp_label(uuid,integer,jsonb,text,text),
  public._cmp_manual_warning_v2(text,jsonb,text),
  public._cmp_generic_problem_v2(uuid,boolean),
  public._cmp_reference_problem_with_status_v2(uuid,uuid,boolean),
  public._cmp_reference_problem_v2(uuid,uuid),
  public._cmp_copy_problem_with_status_v2(uuid,uuid,boolean),
  public._cmp_copy_problem_v2(uuid,uuid),
  public._cmp_impact_v2(uuid,boolean),
  public._cmp_catalog_v2(uuid[],text),
  public._cmp_snapshot_v2(uuid[],text),
  public._cmp_brand_options_v2(jsonb,jsonb),
  public._cmp_row_v2(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,int,boolean),
  public.get_brand_vs_generic_v2(uuid[],text,int,jsonb,jsonb),
  public.list_cmp_options_v2(),
  public.list_cmp_reference_generics_v2()
FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

GRANT EXECUTE ON FUNCTION public.get_brand_vs_generic_v2(uuid[],text,int,jsonb,jsonb),
  public.list_cmp_options_v2(), public.list_cmp_reference_generics_v2() TO authenticated;

GRANT EXECUTE ON FUNCTION public.list_cmp_label_options(),public.preview_cmp_label(uuid,integer,jsonb),
  public.save_cmp_label(uuid,integer,jsonb,text,text) TO authenticated;

-- The previous screen keeps its original reader and must refresh if its preview omits a pick.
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
  IF public._cmp_impact_v2(p_parent_id) IS DISTINCT FROM p_expected_impact OR p_expected_impact IS NULL THEN
    RAISE EXCEPTION 'CMP_IMPACT_CHANGED: Open the current comparison page and review every affected choice.';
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

CREATE OR REPLACE FUNCTION public.set_cmp_generic_parent_v2(p_parent_id uuid, p_enabled boolean, p_expected_impact jsonb,
  p_expected_row_version integer, p_idempotency_key text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET lock_timeout = '1ms' AS $function$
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
  v_fp := encode(sha256(convert_to(jsonb_build_array('cmp_v2_generic_parent', p_parent_id,
    p_enabled, p_expected_impact, p_expected_row_version)::text, 'UTF8')), 'hex');
  -- Serialize before reading a receipt. A simultaneous caller can retry the same key.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('crx.cmp_choices',0)) THEN
    RAISE EXCEPTION 'CMP_BUSY: A comparison is being edited. Try again.';
  END IF;
  v_result := public._cmp_choice(v_fp, NULL, p_idempotency_key);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;

  PERFORM public._cmp_lock_choices(p_parent_id, NULL);
  PERFORM 1 FROM public.product_parents WHERE id IN (
    SELECT brand_parent_id FROM public.cmp_effective_copies WHERE picked_parent_id=p_parent_id
  ) ORDER BY id FOR SHARE NOWAIT;
  SELECT * INTO v_row FROM public.cmp_generic_parents WHERE parent_id = p_parent_id FOR UPDATE;
  v_version := coalesce(v_row.row_version, 1);
  IF p_expected_row_version IS DISTINCT FROM v_version THEN
    RAISE EXCEPTION 'CMP_STALE: Another admin changed this choice. Reload and try again.';
  END IF;
  IF p_enabled IS NULL OR NOT EXISTS (
    SELECT FROM public.product_parents WHERE id = p_parent_id AND (is_active OR NOT p_enabled)
  ) THEN RAISE EXCEPTION 'CMP_INVALID: Choose an active parent to confirm as generic.'; END IF;
  IF public._cmp_impact_v2(p_parent_id) IS DISTINCT FROM p_expected_impact OR p_expected_impact IS NULL THEN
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
EXCEPTION WHEN lock_not_available THEN
  RAISE EXCEPTION 'CMP_BUSY: A comparison is being edited. Try again.';
END;
$function$;
REVOKE ALL ON FUNCTION public.set_cmp_generic_parent_v2(uuid, boolean, jsonb, integer, text) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
GRANT EXECUTE ON FUNCTION public.set_cmp_generic_parent_v2(uuid, boolean, jsonb, integer, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_cmp_reference_generic_v2(p_acid_ingredient_id uuid, p_product_id uuid, p_expected_parent_id uuid,
  p_expected_row_version integer, p_idempotency_key text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET lock_timeout = '1ms' AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_row public.cmp_effective_references;
  v_version integer;
  v_fp text;
  v_result jsonb;
  v_old jsonb;
  v_new jsonb;
  v_parent uuid;
  v_problem text;
BEGIN
  PERFORM public._cmp_authorize(true);
  v_fp := encode(sha256(convert_to(jsonb_build_array('cmp_v2_reference_generic', p_acid_ingredient_id,
    p_product_id, p_expected_parent_id, p_expected_row_version)::text, 'UTF8')), 'hex');
  -- Serialize before reading a receipt. A simultaneous caller can retry the same key.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('crx.cmp_choices',0)) THEN
    RAISE EXCEPTION 'CMP_BUSY: A comparison is being edited. Try again.';
  END IF;
  v_result := public._cmp_choice(v_fp, NULL, p_idempotency_key);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;

  v_parent := public._cmp_lock_choices(NULL, p_product_id);
  IF p_expected_parent_id IS DISTINCT FROM v_parent THEN
    RAISE EXCEPTION 'CMP_INVALID: Size moved. Reload the comparison.';
  END IF;
  SELECT * INTO v_row FROM public.cmp_effective_references WHERE acid_ingredient_id = p_acid_ingredient_id;
  v_version := coalesce(v_row.row_version, 1);
  IF p_expected_row_version IS DISTINCT FROM v_version THEN
    RAISE EXCEPTION 'CMP_STALE: Another admin changed this choice. Reload and try again.';
  END IF;
  IF p_product_id IS NOT NULL THEN
    v_problem := public._cmp_reference_problem_v2(p_acid_ingredient_id, p_product_id);
    IF v_problem IS NOT NULL THEN RAISE EXCEPTION 'CMP_INVALID: %', v_problem; END IF;
  ELSIF v_row.acid_ingredient_id IS NULL AND NOT EXISTS (
    SELECT FROM public.active_ingredients WHERE id = p_acid_ingredient_id
      AND canonical_ingredient_id IS NULL AND status = 'active'
  ) THEN RAISE EXCEPTION 'CMP_INVALID: Unknown chemical.'; END IF;

  v_old := jsonb_build_object('product_id', v_row.product_id, 'parent_id', v_row.picked_parent_id);
  v_new := jsonb_build_object('product_id', p_product_id, 'parent_id', v_parent);
  IF v_old IS DISTINCT FROM v_new THEN
    v_version := v_version + 1;
    INSERT INTO public.cmp_label_choices(kind,target,row_version,set_by,before_values,after_values)
    VALUES ('reference',p_acid_ingredient_id,v_version,v_actor,v_old,v_new);
  END IF;
  v_result := jsonb_build_object('success', true, 'changed', v_old IS DISTINCT FROM v_new,
    'no_op', v_old IS NOT DISTINCT FROM v_new, 'row_version', v_version);
  RETURN public._cmp_choice(v_fp, v_result, p_idempotency_key);
EXCEPTION WHEN lock_not_available THEN
  RAISE EXCEPTION 'CMP_BUSY: A comparison is being edited. Try again.';
END;
$function$;
REVOKE ALL ON FUNCTION public.set_cmp_reference_generic_v2(uuid, uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
GRANT EXECUTE ON FUNCTION public.set_cmp_reference_generic_v2(uuid, uuid, uuid, integer, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_cmp_copy_v2(p_brand_parent_id uuid, p_mode text, p_product_id uuid, p_expected_parent_id uuid,
  p_expected_row_version integer, p_idempotency_key text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET lock_timeout = '1ms' AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_row public.cmp_effective_copies;
  v_version integer;
  v_fp text;
  v_result jsonb;
  v_old jsonb;
  v_new jsonb;
  v_parent uuid;
  v_problem text;
BEGIN
  PERFORM public._cmp_authorize(true);
  v_fp := encode(sha256(convert_to(jsonb_build_array('cmp_v2_copy', p_brand_parent_id,
    p_mode, p_product_id, p_expected_parent_id, p_expected_row_version)::text, 'UTF8')), 'hex');
  -- Serialize before reading a receipt. A simultaneous caller can retry the same key.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('crx.cmp_choices',0)) THEN
    RAISE EXCEPTION 'CMP_BUSY: A comparison is being edited. Try again.';
  END IF;
  v_result := public._cmp_choice(v_fp, NULL, p_idempotency_key);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;

  v_parent := public._cmp_lock_choices(p_brand_parent_id, p_product_id);
  IF p_expected_parent_id IS DISTINCT FROM v_parent THEN
    RAISE EXCEPTION 'CMP_INVALID: Size moved. Reload the comparison.';
  END IF;
  SELECT * INTO v_row FROM public.cmp_effective_copies WHERE brand_parent_id = p_brand_parent_id;
  v_version := coalesce(v_row.row_version, 1);
  IF p_expected_row_version IS DISTINCT FROM v_version THEN
    RAISE EXCEPTION 'CMP_STALE: Another admin changed this choice. Reload and try again.';
  END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('automatic','selected','suppressed')
     OR (p_mode = 'selected') <> (p_product_id IS NOT NULL) THEN
    RAISE EXCEPTION 'CMP_INVALID: Choose one copy, suppress matching or restore automatic matching.';
  END IF;
  IF p_mode = 'selected' THEN
    v_problem := public._cmp_copy_problem_v2(p_brand_parent_id, p_product_id);
    IF v_problem IS NOT NULL THEN RAISE EXCEPTION 'CMP_INVALID: %', v_problem; END IF;
  ELSIF NOT EXISTS (SELECT FROM public.product_parents WHERE id = p_brand_parent_id
                     AND (is_active OR p_mode = 'automatic')) THEN
    RAISE EXCEPTION 'CMP_INVALID: Brand unavailable.';
  END IF;

  v_old := jsonb_build_object('mode', coalesce(v_row.mode, 'automatic'), 'product_id', v_row.product_id,
    'parent_id', v_row.picked_parent_id);
  v_new := jsonb_build_object('mode', p_mode, 'product_id', p_product_id, 'parent_id', v_parent);
  IF v_old IS DISTINCT FROM v_new THEN
    v_version := v_version + 1;
    INSERT INTO public.cmp_label_choices(kind,target,row_version,set_by,before_values,after_values)
    VALUES ('copy',p_brand_parent_id,v_version,v_actor,v_old,v_new);
  END IF;
  v_result := jsonb_build_object('success', true, 'changed', v_old IS DISTINCT FROM v_new,
    'no_op', v_old IS NOT DISTINCT FROM v_new, 'row_version', v_version);
  RETURN public._cmp_choice(v_fp, v_result, p_idempotency_key);
EXCEPTION WHEN lock_not_available THEN
  RAISE EXCEPTION 'CMP_BUSY: A comparison is being edited. Try again.';
END;
$function$;
REVOKE ALL ON FUNCTION public.set_cmp_copy_v2(uuid, text, uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
GRANT EXECUTE ON FUNCTION public.set_cmp_copy_v2(uuid, text, uuid, uuid, integer, text) TO authenticated;

-- Cached clients cannot acknowledge edits hidden by a newer choice. The reverse script restores v1 operation.
CREATE OR REPLACE FUNCTION public.set_cmp_reference_generic(p_acid_ingredient_id uuid, p_product_id uuid, p_expected_parent_id uuid,
  p_expected_row_version integer, p_idempotency_key text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_row public.cmp_reference_generics;
  v_version integer;
  v_fp text;
  v_result jsonb;
  v_old jsonb;
  v_new jsonb;
  v_parent uuid;
  v_problem text;
BEGIN
  PERFORM public._cmp_authorize(true);
  v_fp := encode(sha256(convert_to(jsonb_build_array('cmp_reference_generic', p_acid_ingredient_id,
    p_product_id, p_expected_parent_id, p_expected_row_version)::text, 'UTF8')), 'hex');
  v_result := public._cmp_choice(v_fp, NULL, p_idempotency_key);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;

  v_parent := public._cmp_lock_choices(NULL, p_product_id);
  IF has_function_privilege('authenticated','public.list_cmp_label_options()','EXECUTE')
     AND EXISTS (SELECT FROM public.cmp_label_choices WHERE kind='reference' AND target=p_acid_ingredient_id) THEN
    RAISE EXCEPTION 'CMP_STALE: Reload the comparison page before changing this choice.';
  END IF;
  IF p_expected_parent_id IS DISTINCT FROM v_parent THEN
    RAISE EXCEPTION 'CMP_INVALID: Size moved. Reload the comparison.';
  END IF;
  SELECT * INTO v_row FROM public.cmp_reference_generics WHERE acid_ingredient_id = p_acid_ingredient_id FOR UPDATE;
  v_version := coalesce(v_row.row_version, 1);
  IF p_expected_row_version IS DISTINCT FROM v_version THEN
    RAISE EXCEPTION 'CMP_STALE: Another admin changed this choice. Reload and try again.';
  END IF;
  IF p_product_id IS NOT NULL THEN
    v_problem := public._cmp_reference_problem(p_acid_ingredient_id, p_product_id);
    IF v_problem IS NOT NULL THEN RAISE EXCEPTION 'CMP_INVALID: %', v_problem; END IF;
  ELSIF v_row.acid_ingredient_id IS NULL AND NOT EXISTS (
    SELECT FROM public.active_ingredients WHERE id = p_acid_ingredient_id
      AND canonical_ingredient_id IS NULL AND status = 'active'
  ) THEN RAISE EXCEPTION 'CMP_INVALID: Unknown chemical.'; END IF;

  v_old := jsonb_build_object('product_id', v_row.product_id, 'parent_id', v_row.picked_parent_id);
  v_new := jsonb_build_object('product_id', p_product_id, 'parent_id', v_parent);
  IF v_old IS DISTINCT FROM v_new THEN
    v_version := v_version + 1;
    INSERT INTO public.cmp_reference_generics (acid_ingredient_id, product_id, picked_parent_id, row_version, set_by)
    VALUES (p_acid_ingredient_id, p_product_id, v_parent, v_version, v_actor)
    ON CONFLICT (acid_ingredient_id) DO UPDATE SET product_id = excluded.product_id, picked_parent_id = excluded.picked_parent_id,
      row_version = excluded.row_version, set_by = excluded.set_by;
    INSERT INTO public.cmp_choice_history(event_type, related_entity_id, row_version, performed_by, before_values, after_values)
    VALUES ('cmp_reference_generic', p_acid_ingredient_id, v_version, v_actor, v_old, v_new);
  END IF;
  v_result := jsonb_build_object('success', true, 'changed', v_old IS DISTINCT FROM v_new,
    'no_op', v_old IS NOT DISTINCT FROM v_new, 'row_version', v_version);
  RETURN public._cmp_choice(v_fp, v_result, p_idempotency_key);
END;
$function$;
REVOKE ALL ON FUNCTION public.set_cmp_reference_generic(uuid, uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
GRANT EXECUTE ON FUNCTION public.set_cmp_reference_generic(uuid, uuid, uuid, integer, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_cmp_copy(p_brand_parent_id uuid, p_mode text, p_product_id uuid, p_expected_parent_id uuid,
  p_expected_row_version integer, p_idempotency_key text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_row public.cmp_copy_overrides;
  v_version integer;
  v_fp text;
  v_result jsonb;
  v_old jsonb;
  v_new jsonb;
  v_parent uuid;
  v_problem text;
BEGIN
  PERFORM public._cmp_authorize(true);
  v_fp := encode(sha256(convert_to(jsonb_build_array('cmp_copy', p_brand_parent_id,
    p_mode, p_product_id, p_expected_parent_id, p_expected_row_version)::text, 'UTF8')), 'hex');
  v_result := public._cmp_choice(v_fp, NULL, p_idempotency_key);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;

  v_parent := public._cmp_lock_choices(p_brand_parent_id, p_product_id);
  IF has_function_privilege('authenticated','public.list_cmp_label_options()','EXECUTE')
     AND EXISTS (SELECT FROM public.cmp_label_choices WHERE kind='copy' AND target=p_brand_parent_id) THEN
    RAISE EXCEPTION 'CMP_STALE: Reload the comparison page before changing this choice.';
  END IF;
  IF p_expected_parent_id IS DISTINCT FROM v_parent THEN
    RAISE EXCEPTION 'CMP_INVALID: Size moved. Reload the comparison.';
  END IF;
  SELECT * INTO v_row FROM public.cmp_copy_overrides WHERE brand_parent_id = p_brand_parent_id FOR UPDATE;
  v_version := coalesce(v_row.row_version, 1);
  IF p_expected_row_version IS DISTINCT FROM v_version THEN
    RAISE EXCEPTION 'CMP_STALE: Another admin changed this choice. Reload and try again.';
  END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('automatic','selected','suppressed')
     OR (p_mode = 'selected') <> (p_product_id IS NOT NULL) THEN
    RAISE EXCEPTION 'CMP_INVALID: Choose one copy, suppress matching or restore automatic matching.';
  END IF;
  IF p_mode = 'selected' THEN
    v_problem := public._cmp_copy_problem(p_brand_parent_id, p_product_id);
    IF v_problem IS NOT NULL THEN RAISE EXCEPTION 'CMP_INVALID: %', v_problem; END IF;
  ELSIF NOT EXISTS (SELECT FROM public.product_parents WHERE id = p_brand_parent_id
                     AND (is_active OR p_mode = 'automatic')) THEN
    RAISE EXCEPTION 'CMP_INVALID: Brand unavailable.';
  END IF;

  v_old := jsonb_build_object('mode', coalesce(v_row.mode, 'automatic'), 'product_id', v_row.product_id,
    'parent_id', v_row.picked_parent_id);
  v_new := jsonb_build_object('mode', p_mode, 'product_id', p_product_id, 'parent_id', v_parent);
  IF v_old IS DISTINCT FROM v_new THEN
    v_version := v_version + 1;
    INSERT INTO public.cmp_copy_overrides (brand_parent_id, mode, product_id, picked_parent_id, row_version, set_by)
    VALUES (p_brand_parent_id, p_mode, p_product_id, v_parent, v_version, v_actor)
    ON CONFLICT (brand_parent_id) DO UPDATE SET mode = excluded.mode, product_id = excluded.product_id, picked_parent_id = excluded.picked_parent_id,
      row_version = excluded.row_version, set_by = excluded.set_by;
    INSERT INTO public.cmp_choice_history(event_type, related_entity_id, row_version, performed_by, before_values, after_values)
    VALUES ('cmp_copy', p_brand_parent_id, v_version, v_actor, v_old, v_new);
  END IF;
  v_result := jsonb_build_object('success', true, 'changed', v_old IS DISTINCT FROM v_new,
    'no_op', v_old IS NOT DISTINCT FROM v_new, 'row_version', v_version);
  RETURN public._cmp_choice(v_fp, v_result, p_idempotency_key);
END;
$function$;
REVOKE ALL ON FUNCTION public.set_cmp_copy(uuid, text, uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
GRANT EXECUTE ON FUNCTION public.set_cmp_copy(uuid, text, uuid, uuid, integer, text) TO authenticated;
