-- Only invented rows. The final exception rolls the whole statement back.
DO $smoke$
BEGIN

DECLARE
  v_admin uuid;
  pricing jsonb;
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'CMP2_FIXTURE_ADMIN_REQUIRED'; END IF;
  IF EXISTS (SELECT FROM public.product_parents WHERE id BETWEEN
      '7c7a0000-0000-4000-8000-000000000101'::uuid AND '7c7a0000-0000-4000-8000-000000000120'::uuid) THEN
    RAISE EXCEPTION 'CMP2_FIXTURE_ALREADY_INSTALLED: use a fresh local database';
  END IF;

  INSERT INTO public.active_ingredients
    (id, name, canonical_ingredient_id, canonical_fraction, fraction_basis, is_parent_form, created_by, updated_by)
  VALUES
    ('7c7a0000-0000-4000-8000-000000000001', 'CMP2 Proof Glyphosate', NULL, NULL, NULL, false, v_admin, v_admin),
    ('7c7a0000-0000-4000-8000-000000000002', 'CMP2 Proof S-Metolachlor', NULL, NULL, NULL, false, v_admin, v_admin),
    ('7c7a0000-0000-4000-8000-000000000003', 'CMP2 Proof Mesotrione', NULL, NULL, NULL, false, v_admin, v_admin),
    ('7c7a0000-0000-4000-8000-000000000006', 'CMP2 Proof Metolachlor', NULL, NULL, NULL, false, v_admin, v_admin);
  UPDATE public.active_ingredients SET cas='1071-83-6' WHERE id='7c7a0000-0000-4000-8000-000000000001';
  INSERT INTO public.active_ingredients(id,name,cas,created_by,updated_by)
    VALUES('7c7a0000-0000-4000-8000-000000000007','CMP2 Proof Glyphosate Salt','38641-94-0',v_admin,v_admin);
  INSERT INTO public.epa_registrations (epa_registration, registration_status, source, created_by, updated_by)
  SELECT reg, 'active', 'Invented CMP-2 local proof fixture', v_admin, v_admin
  FROM (VALUES
    ('90000-1001'), ('90000-1002'), ('90000-1003'), ('90000-1004'), ('90000-1005'),
    ('90000-1006'), ('90000-1007'), ('90000-1008'), ('90000-1009'), ('90000-1010'),
    ('90000-1011'), ('90000-1012'), ('90000-1013'), ('90000-1014'), ('90000-1015'), ('90000-1016')
  ) r(reg);

  UPDATE public.epa_registrations SET label_url='https://example.org/test.pdf' WHERE epa_registration='90000-1004';
  INSERT INTO public.product_parents
    (id, name, product_form, formulation_type, generic_epa_registration, category, is_active, created_by, updated_by)
  VALUES
    ('7c7a0000-0000-4000-8000-000000000101', '[CMP2 PROOF] Three-active brand', 'liquid', 'SC', '90000-1001', 'Herbicide', true, v_admin, v_admin),
    ('7c7a0000-0000-4000-8000-000000000104', '[CMP2 PROOF] Glyphosate reference', 'liquid', 'SL', '90000-1004', 'Herbicide', true, v_admin, v_admin),
    ('7c7a0000-0000-4000-8000-000000000105', '[CMP2 PROOF] S-Metolachlor reference', 'liquid', 'SL', '90000-1005', 'Herbicide', true, v_admin, v_admin),
    ('7c7a0000-0000-4000-8000-000000000106', '[CMP2 PROOF] Mesotrione reference', 'liquid', 'SL', '90000-1006', 'Herbicide', true, v_admin, v_admin);
  INSERT INTO public.products
    (id, product_name, sku, category, manufacturer, container_size, unit_size,
     is_active, epa_registration, product_form,
     inventory_unit, container_unit, container_type, rate_per_acre, rate_unit)
  VALUES
    ('7c7a0000-0000-4000-8000-000000000301', '[CMP2 PROOF] Brand 1 gal', 'CMP2-B-1', 'Herbicide', 'CMP2', 1, 'Gal', true, '90000-1001', 'liquid', 'Gal', 'Gal', 'Jug', 64, 'fl oz'),
    ('7c7a0000-0000-4000-8000-000000000302', '[CMP2 PROOF] Brand 2.5 gal', 'CMP2-B-25', 'Herbicide', 'CMP2', 2.5, 'Gal', true, '90000-1001', 'liquid', 'Gal', 'Gal', 'Jug', 64, 'fl oz'),
    ('7c7a0000-0000-4000-8000-000000000304', '[CMP2 PROOF] Brand bulk', 'CMP2-B-BULK', 'Herbicide', 'CMP2', NULL, 'Gal', true, '90000-1001', 'liquid', 'Gal', 'Gal', 'Mini-Bulk', 64, 'fl oz'),
    ('7c7a0000-0000-4000-8000-000000000331', '[CMP2 PROOF] Glyphosate ref', 'CMP2-G-GLY', 'Herbicide', 'CMP2', 1, 'Gal', true, '90000-1004', 'liquid', 'Gal', 'Gal', 'Jug', NULL, NULL),
    ('7c7a0000-0000-4000-8000-000000000341', '[CMP2 PROOF] S-Metolachlor ref', 'CMP2-G-SMET', 'Herbicide', 'CMP2', 1, 'Gal', true, '90000-1005', 'liquid', 'Gal', 'Gal', 'Jug', NULL, NULL),
    ('7c7a0000-0000-4000-8000-000000000351', '[CMP2 PROOF] Mesotrione ref', 'CMP2-G-MESO', 'Herbicide', 'CMP2', 1, 'Gal', true, '90000-1006', 'liquid', 'Gal', 'Gal', 'Jug', NULL, NULL);
  PERFORM set_config('request.jwt.claim.sub',v_admin::text,true);
  PERFORM set_config('request.jwt.claims',json_build_object('sub',v_admin,'role','authenticated')::text,true);
  SELECT public.preview_product_pricing_changes('product_page',NULL,
    jsonb_agg(jsonb_build_object('product_id',p.id,'row_version',p.pricing_version,'pricing_mode','price_driven',
      'new_cost',x.c,'tier1_price',x.t1,'tier2_price',x.t2,'tier3_price',x.t3,'change_reason','Synthetic price test')),
    v_admin,gen_random_uuid()::text) INTO pricing
  FROM (VALUES ('7c7a0000-0000-4000-8000-000000000301'::uuid,'8','20','22','7'),
    ('7c7a0000-0000-4000-8000-000000000302'::uuid,'8','36.35','36.65','36.95'),
    ('7c7a0000-0000-4000-8000-000000000304'::uuid,'8','36.45','36.75','37.05'),
    ('7c7a0000-0000-4000-8000-000000000331'::uuid,'20','36.53','36.83','37.13'),
    ('7c7a0000-0000-4000-8000-000000000341'::uuid,'20','36.63','36.93','37.23'),
    ('7c7a0000-0000-4000-8000-000000000351'::uuid,'20','36.85','37.15','37.45')) x(id,c,t1,t2,t3) JOIN public.products p ON p.id=x.id;
  IF pricing->>'apply_allowed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Pricing failed %',pricing; END IF;
  PERFORM public.apply_product_pricing_change_set((pricing->>'change_set_id')::uuid,pricing->>'request_fingerprint',v_admin,gen_random_uuid()::text);
  INSERT INTO public.product_parent_members (product_id, parent_id, size_role, added_by)
  VALUES
    ('7c7a0000-0000-4000-8000-000000000301', '7c7a0000-0000-4000-8000-000000000101', 'package', v_admin),
    ('7c7a0000-0000-4000-8000-000000000302', '7c7a0000-0000-4000-8000-000000000101', 'package', v_admin),
    ('7c7a0000-0000-4000-8000-000000000304', '7c7a0000-0000-4000-8000-000000000101', 'bulk', v_admin),
    ('7c7a0000-0000-4000-8000-000000000331', '7c7a0000-0000-4000-8000-000000000104', 'package', v_admin),
    ('7c7a0000-0000-4000-8000-000000000341', '7c7a0000-0000-4000-8000-000000000105', 'package', v_admin),
    ('7c7a0000-0000-4000-8000-000000000351', '7c7a0000-0000-4000-8000-000000000106', 'package', v_admin);
  INSERT INTO public.product_rates
    (parent_id, basis, source, low, recommended, high, unit, is_quoting_default, status, approved_by,
     approved_at, origin, basis_confirmed, created_by, updated_by)
  VALUES
    ('7c7a0000-0000-4000-8000-000000000101', 'per_acre', 'house_standard', 64, 64, 64, 'fl_oz', true, 'approved', v_admin, now(), 'manual', true, v_admin, v_admin);
END;


DECLARE
  actor uuid;
  spec jsonb;
  p uuid;
  review jsonb;
  request jsonb;
  result jsonb;
  r jsonb;
  val jsonb;
  tier int;
  seen int;
  k text;
BEGIN
  SELECT id INTO STRICT actor FROM public.profiles WHERE role='admin' AND is_active ORDER BY id LIMIT 1;
  PERFORM set_config('request.jwt.claim.sub',actor::text,true);
  PERFORM set_config('request.jwt.claims',json_build_object('sub',actor,'role','authenticated')::text,true);
  SET LOCAL ROLE authenticated;
  PERFORM public.list_cmp_label_options();
  -- A saved copy on the brand side does not depend on that brand's generic flag.
  BEGIN
    RESET ROLE;
    p := '7c7a0000-0000-4000-8000-000000000101';
    INSERT INTO public.cmp_copy_overrides(brand_parent_id,mode,product_id,picked_parent_id,set_by)
      VALUES(p,'selected','7c7a0000-0000-4000-8000-000000000331','7c7a0000-0000-4000-8000-000000000104',actor);
    val := public._cmp_impact(p);
    SET LOCAL ROLE authenticated;
    PERFORM public.set_cmp_generic_parent(p,true,val,1,gen_random_uuid()::text);
    RAISE SQLSTATE 'P9001';
  EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
  FOR spec IN SELECT value FROM jsonb_array_elements('[
  {
    "p": "7c7a0000-0000-4000-8000-000000000101",
    "acid": null,
    "request": {
      "action": "verify",
      "product_ids": [
        "7c7a0000-0000-4000-8000-000000000302",
        "7c7a0000-0000-4000-8000-000000000304"
      ],
      "label_url": "https://example.org/test.pdf",
      "registration": "90000-1001",
      "excerpt": "Synthetic full ingredient list for local proof",
      "reason": "QA test",
      "complete": true,
      "ingredients": [
        {
          "ingredient_id": "7c7a0000-0000-4000-8000-000000000001",
          "printed_strength": "2.09",
          "basis": "acid_equivalent",
          "unit": "lb_per_gal"
        },
        {
          "ingredient_id": "7c7a0000-0000-4000-8000-000000000002",
          "printed_strength": "2.09",
          "basis": "active_ingredient",
          "unit": "lb_per_gal"
        },
        {
          "ingredient_id": "7c7a0000-0000-4000-8000-000000000003",
          "printed_strength": "0.209",
          "basis": "active_ingredient",
          "unit": "lb_per_gal"
        }
      ]
    }
  },
  {
    "p": "7c7a0000-0000-4000-8000-000000000104",
    "acid": "7c7a0000-0000-4000-8000-000000000001",
    "request": {
      "action": "verify",
      "product_ids": [
        "7c7a0000-0000-4000-8000-000000000331"
      ],
      "label_url": "https://example.org/test.pdf",
      "registration": "90000-1004",
      "excerpt": "Synthetic full ingredient list for local proof",
      "reason": "QA test",
      "complete": true,
      "ingredients": [
        {
          "ingredient_id": "7c7a0000-0000-4000-8000-000000000007",
          "printed_strength": "5.4",
          "basis": "active_ingredient",
          "acid_id": "7c7a0000-0000-4000-8000-000000000001",
          "printed_acid_equivalent": "4.0",
          "printed_acid_unit": "lb_per_gal",
          "unit": "lb_per_gal"
        }
      ]
    }
  },
  {
    "p": "7c7a0000-0000-4000-8000-000000000105",
    "acid": "7c7a0000-0000-4000-8000-000000000002",
    "request": {
      "action": "verify",
      "product_ids": [
        "7c7a0000-0000-4000-8000-000000000341"
      ],
      "label_url": "https://example.org/test.pdf",
      "registration": "90000-1005",
      "excerpt": "Synthetic full ingredient list for local proof",
      "reason": "QA test",
      "complete": true,
      "ingredients": [
        {
          "ingredient_id": "7c7a0000-0000-4000-8000-000000000002",
          "printed_strength": "7.64",
          "basis": "active_ingredient",
          "unit": "lb_per_gal"
        }
      ]
    }
  },
  {
    "p": "7c7a0000-0000-4000-8000-000000000106",
    "acid": "7c7a0000-0000-4000-8000-000000000003",
    "request": {
      "action": "verify",
      "product_ids": [
        "7c7a0000-0000-4000-8000-000000000351"
      ],
      "label_url": "https://example.org/test.pdf",
      "registration": "90000-1006",
      "excerpt": "Synthetic full ingredient list for local proof",
      "reason": "QA test",
      "complete": true,
      "ingredients": [
        {
          "ingredient_id": "7c7a0000-0000-4000-8000-000000000003",
          "printed_strength": "4.0",
          "basis": "active_ingredient",
          "unit": "lb_per_gal"
        }
      ]
    }
  }
]'::jsonb) LOOP
    p := (spec->>'p')::uuid;
    request := spec->'request';
    k := gen_random_uuid()::text;
    review := public.preview_cmp_label(p,0,request);
    result := public.save_cmp_label(p,0,request,review->>'fingerprint',k);
    IF result->>'revision' IS DISTINCT FROM '1' OR result IS DISTINCT FROM public.save_cmp_label(p,0,request,review->>'fingerprint',k)
      THEN RAISE EXCEPTION 'Replay failed'; END IF;
    IF spec->>'acid' IS NOT NULL THEN
      SELECT j->'impact' INTO STRICT val FROM jsonb_array_elements(public.list_cmp_reference_generics_v2()->'generic_parents') j
        WHERE j->>'parent_id'=p::text;
      PERFORM public.set_cmp_generic_parent_v2(p,true,val,1,gen_random_uuid()::text);
      PERFORM public.set_cmp_reference_generic_v2((spec->>'acid')::uuid,(request->'product_ids'->>0)::uuid,p,1,gen_random_uuid()::text);
    END IF;
  END LOOP;
  PERFORM public.set_cmp_copy_v2('7c7a0000-0000-4000-8000-000000000101','suppressed',NULL,NULL,1,gen_random_uuid()::text);
  PERFORM public.set_cmp_copy_v2('7c7a0000-0000-4000-8000-000000000101','automatic',NULL,NULL,2,gen_random_uuid()::text);
  BEGIN
    PERFORM public.set_cmp_copy('7c7a0000-0000-4000-8000-000000000101','suppressed',NULL,NULL,1,gen_random_uuid()::text);
    RAISE EXCEPTION 'Old screen reported a shadowed copy save';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'CMP_STALE%' THEN RAISE; END IF; END;
  BEGIN
    PERFORM public.set_cmp_reference_generic('7c7a0000-0000-4000-8000-000000000001',NULL,NULL,1,gen_random_uuid()::text);
    RAISE EXCEPTION 'Old screen reported a shadowed reference save';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'CMP_STALE%' THEN RAISE; END IF; END;
  RESET ROLE;
  IF NOT EXISTS (SELECT FROM public.cmp_label_events WHERE parent_id='7c7a0000-0000-4000-8000-000000000104'
     AND chemistry @> '[{"strength":4,"precision_step":0.1,"strength_basis":"acid_equivalent"}]')
    THEN RAISE EXCEPTION 'Wrong separately printed strength'; END IF;
  IF (SELECT count(*) FROM public._cmp_brand_options_v2('[
    {"parent_id":"7c7a0000-0000-4000-8000-000000000101","active_count":0,"sizes":[{"epa_problem":"Missing"}]},
    {"parent_id":"7c7a0000-0000-4000-8000-000000000101","active_count":1,"evidence_count":1,"sizes":[{"epa_problem":"Missing"}]}
  ]','[]')) <> 2 THEN RAISE EXCEPTION 'Hidden unverified sibling'; END IF;
  SET LOCAL ROLE authenticated;
  -- A cached client must not withdraw a generic after reviewing an incomplete impact.
  SELECT j->'impact' INTO STRICT val FROM jsonb_array_elements(public.list_cmp_reference_generics()->'generic_parents') j
    WHERE j->>'parent_id'='7c7a0000-0000-4000-8000-000000000104';
  BEGIN
    PERFORM public.set_cmp_generic_parent('7c7a0000-0000-4000-8000-000000000104',false,val,2,gen_random_uuid()::text);
    RAISE EXCEPTION 'Legacy screen withdrew a family without seeing manual choices';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'CMP_IMPACT_CHANGED%' THEN RAISE; END IF; END;
  SELECT j->'impact' INTO STRICT val FROM jsonb_array_elements(public.list_cmp_reference_generics_v2()->'generic_parents') j
    WHERE j->>'parent_id'='7c7a0000-0000-4000-8000-000000000104';
  IF jsonb_array_length(val->'references')<>1 THEN RAISE EXCEPTION 'Missing manual reference'; END IF;
  PERFORM public.set_cmp_generic_parent_v2('7c7a0000-0000-4000-8000-000000000104',false,val,2,gen_random_uuid()::text);
  PERFORM public.set_cmp_generic_parent_v2('7c7a0000-0000-4000-8000-000000000104',true,val,3,gen_random_uuid()::text);
  PERFORM public.list_cmp_options_v2();
  FOR tier IN 1..3 LOOP
    seen := 0;
    result := public.get_brand_vs_generic_v2(ARRAY['7c7a0000-0000-4000-8000-000000000101'::uuid],NULL,tier);
    FOR r IN SELECT value FROM jsonb_array_elements(result->'rows') LOOP
      IF r->>'product_id'='7c7a0000-0000-4000-8000-000000000301' THEN
        IF r#>>'{build,price_per_acre,numerator}' IS NOT NULL THEN RAISE EXCEPTION 'Unreviewed size inherited price'; END IF;
        CONTINUE;
      END IF;
      seen := seen+1;
      val := r#>'{build,price_per_acre}';
      IF round((val->>'numerator')::numeric/(val->>'denominator')::numeric/100,2) IS DISTINCT FROM (ARRAY[15.52,15.64,15.77])[tier]
        OR r->>'warnings' NOT LIKE '%Manually verified%' THEN RAISE EXCEPTION 'Tier % build or source mismatch %',tier,r; END IF;
      val := r#>'{build,savings}';
      IF round((val->>'numerator')::numeric/(val->>'denominator')::numeric/100,2) IS DISTINCT FROM
        (CASE WHEN r->>'product_id'='7c7a0000-0000-4000-8000-000000000302' THEN ARRAY[2.66,2.68,2.70] ELSE ARRAY[2.71,2.73,2.75] END)[tier]
        THEN RAISE EXCEPTION 'Tier % savings mismatch %',tier,r; END IF;
    END LOOP;
    IF seen<>2 THEN RAISE EXCEPTION 'Missing sizes %',result; END IF;
  END LOOP;
  result := public.get_brand_vs_generic_v2(ARRAY['7c7a0000-0000-4000-8000-000000000101'::uuid],NULL,1,
    '[{"brand_product_id":"7c7a0000-0000-4000-8000-000000000302","acid_ingredient_id":"7c7a0000-0000-4000-8000-000000000006","product_id":"7c7a0000-0000-4000-8000-000000000331"}]');
  IF NOT EXISTS (SELECT FROM jsonb_array_elements(result->'rows') j WHERE j->>'product_id'='7c7a0000-0000-4000-8000-000000000302'
       AND j::text LIKE '%Swap unavailable%' AND j#>>'{build,price_per_acre,numerator}' IS NULL)
    OR NOT EXISTS (SELECT FROM jsonb_array_elements(result->'rows') j WHERE j->>'product_id'='7c7a0000-0000-4000-8000-000000000304'
       AND j#>>'{build,price_per_acre,numerator}' IS NOT NULL)
    THEN RAISE EXCEPTION 'Stale swap did not stay on its own row'; END IF;
  RESET ROLE;
  IF EXISTS(SELECT FROM public.cmp_reference_generics WHERE acid_ingredient_id='7c7a0000-0000-4000-8000-000000000001') THEN RAISE EXCEPTION 'Legacy pick changed'; END IF;
  SELECT id INTO STRICT actor FROM public.profiles WHERE role='sales_rep' AND is_active ORDER BY id LIMIT 1;
  PERFORM set_config('request.jwt.claim.sub',actor::text,true);
  PERFORM set_config('request.jwt.claims',json_build_object('sub',actor,'role','authenticated')::text,true);
  SET LOCAL ROLE authenticated;
  result := public.get_brand_vs_generic_v2(ARRAY['7c7a0000-0000-4000-8000-000000000101'::uuid],NULL,1);
  IF result::text ~ '"(cost_|profit_|margin)' OR result::text NOT LIKE '%Manually verified%' OR result::text LIKE '%example.org%'
    THEN RAISE EXCEPTION 'Rep result incorrect'; END IF;
  BEGIN
    PERFORM public.save_cmp_label(p,0,request,review->>'fingerprint',k);
    RAISE EXCEPTION 'Rep saved';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.list_cmp_label_options();
    RAISE EXCEPTION 'Rep listed label reviews';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.preview_cmp_label(p,0,request);
    RAISE EXCEPTION 'Rep previewed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  -- Office staff may use neither the reviews nor the comparison itself.
  BEGIN
    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub',(SELECT id::text FROM public.profiles WHERE role='admin' AND is_active ORDER BY id LIMIT 1),true);
    PERFORM set_config('request.jwt.claims',json_build_object('sub',current_setting('request.jwt.claim.sub'),'role','authenticated')::text,true);
    UPDATE public.profiles SET role='office' WHERE id=actor;
    PERFORM set_config('request.jwt.claim.sub',actor::text,true);
    PERFORM set_config('request.jwt.claims',json_build_object('sub',actor,'role','authenticated')::text,true);
    SET LOCAL ROLE authenticated;
    FOREACH k IN ARRAY ARRAY[
      'SELECT public.list_cmp_label_options()', 'SELECT public.preview_cmp_label($1,0,$2)',
      'SELECT public.save_cmp_label($1,0,$2,''x'',''office-save'')', 'SELECT public.list_cmp_options_v2()',
      'SELECT public.list_cmp_reference_generics_v2()', 'SELECT public.get_brand_vs_generic_v2(ARRAY[$1],NULL,1)'
    ] LOOP
      BEGIN
        EXECUTE k USING p,request;
        RAISE EXCEPTION 'Office allowed: %',k;
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    END LOOP;
    RAISE SQLSTATE 'P9001';
  EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
  BEGIN
    PERFORM actor_id FROM public.cmp_label_events LIMIT 1;
    RAISE EXCEPTION 'Rep read private reviews';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM before_values FROM public.cmp_label_choices LIMIT 1;
    RAISE EXCEPTION 'Rep read private choices';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.set_cmp_generic_parent_v2(p,false,'{}',1,gen_random_uuid()::text);
    RAISE EXCEPTION 'Unauthorized generic flag';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.set_cmp_copy_v2(p,'automatic',NULL,NULL,1,gen_random_uuid()::text);
    RAISE EXCEPTION 'Unauthorized copy';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.set_cmp_reference_generic_v2(p,NULL,NULL,1,gen_random_uuid()::text);
    RAISE EXCEPTION 'Unauthorized reference';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  RESET ROLE;
  IF EXISTS (SELECT FROM pg_proc f WHERE f.pronamespace='public'::regnamespace
      AND f.proname IN ('save_cmp_label','set_cmp_generic_parent_v2','set_cmp_copy_v2','set_cmp_reference_generic_v2')
      AND has_function_privilege('anon',f.oid,'EXECUTE')) THEN RAISE EXCEPTION 'Anonymous changes allowed'; END IF;
END;



DECLARE
  actor uuid;
  p uuid := '7c7a0000-0000-4000-8000-000000000101';
  covered uuid := '7c7a0000-0000-4000-8000-000000000302';
  sibling uuid := '7c7a0000-0000-4000-8000-000000000304';
  req jsonb := '{"action":"withdraw","reason":"QA withdrawal"}';
  review jsonb;
  k text := gen_random_uuid()::text;
BEGIN
  SELECT id INTO STRICT actor FROM public.profiles WHERE role='admin' AND is_active ORDER BY id LIMIT 1;
  PERFORM set_config('request.jwt.claim.sub',actor::text,true);
  PERFORM set_config('request.jwt.claims',json_build_object('sub',actor,'role','authenticated')::text,true);
  IF public._cmp_manual_chemistry(p,'7c7a0000-0000-4000-8000-000000000301') IS NOT NULL THEN RAISE EXCEPTION 'Unselected sibling verified'; END IF;
  IF EXISTS (SELECT FROM public.product_parent_ingredients WHERE parent_id=p) THEN RAISE EXCEPTION 'Catalog changed'; END IF;
  -- Change and restore in isolated subtransactions. The original review must stay stale.
  DECLARE
    original jsonb;
    previous jsonb;
    lookup uuid;
    sample uuid := '7c7a0000-0000-4000-8000-000000000301';
    ingredient uuid := '7c7a0000-0000-4000-8000-000000000001';
  BEGIN
    SELECT label INTO STRICT original FROM public.cmp_label_events WHERE parent_id=p AND revision=1;
    BEGIN
      INSERT INTO public.epa_lookups(parent_id,epa_registration,link_kind,link_id,registration_version,
        chemistry_version,status,requested_by,requested_at,recorded_at)
        VALUES('7c7a0000-0000-4000-8000-000000000105','90000-1001','parent','7c7a0000-0000-4000-8000-000000000105',
               1,1,'recorded',actor,now(),clock_timestamp()) RETURNING id INTO lookup;
      IF public._cmp_manual_chemistry(p,covered) IS NOT NULL THEN RAISE EXCEPTION 'Shared registration lookup did not expire review'; END IF;
      INSERT INTO public.epa_lookup_failures(lookup_id,parent_id,epa_registration,link_kind,link_id,registration_version,reason,created_by)
        SELECT id,parent_id,epa_registration,link_kind,link_id,registration_version,'upstream_error',actor
          FROM public.epa_lookups WHERE id=lookup;
      IF public._cmp_manual_chemistry(p,covered) IS NULL THEN RAISE EXCEPTION 'Failed lookup expired review'; END IF;
      RAISE SQLSTATE 'P9001';
    EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
    BEGIN
    BEGIN
      PERFORM public.preview_cmp_label(p,1,original||jsonb_build_object('reason',E'\t\n '));
      RAISE EXCEPTION 'Blank reason accepted';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'CMP_INVALID: Supply a reason%' THEN RAISE; END IF; END;
    BEGIN
      PERFORM public.preview_cmp_label(p,1,original||jsonb_build_object('excerpt',E' \n\t'));
      RAISE EXCEPTION 'Blank excerpt accepted';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'CMP_INVALID: Confirm%' THEN RAISE; END IF; END;
    PERFORM public.preview_cmp_label(p,1,original||jsonb_build_object('excerpt',E'First line\nSecond line'));
    IF NOT EXISTS (SELECT FROM public.cmp_label_events WHERE parent_id=p AND revision=1
        AND reviewed_impact ?& ARRAY['references','copies','current_product_ids']) THEN RAISE EXCEPTION 'Missing review impact'; END IF;
    BEGIN
      UPDATE public.epa_registrations SET registration_status='cancelled',cancelled_on=current_date
        WHERE epa_registration='90000-1001';
      IF public._cmp_label_dependency(p,covered,original) IS NOT NULL THEN RAISE EXCEPTION 'Cancelled registration accepted'; END IF;
      RAISE SQLSTATE 'P9001';
    EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
    BEGIN
      PERFORM public.preview_cmp_label(p,1,jsonb_set(original,'{ingredients}',jsonb_build_array(jsonb_build_object(
        'ingredient_id','7c7a0000-0000-4000-8000-000000000007','printed_strength','5.4','basis','active_ingredient',
        'unit','lb_per_gal','acid_id','7c7a0000-0000-4000-8000-000000000002','printed_acid_equivalent','4.0','printed_acid_unit','lb_per_gal'))));
      RAISE EXCEPTION 'Unrelated ingredient accepted as acid';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'CMP_INVALID: Check separately%' THEN RAISE; END IF; END;
    BEGIN
      PERFORM public.preview_cmp_label(p,1,jsonb_set(original,'{ingredients}',jsonb_build_array(jsonb_build_object(
        'ingredient_id','7c7a0000-0000-4000-8000-000000000007','printed_strength','5.4','basis','active_ingredient',
        'unit','lb_per_gal','acid_id','7c7a0000-0000-4000-8000-000000000001','printed_acid_equivalent','4.0','printed_acid_unit','pct_ww'))));
      RAISE EXCEPTION 'Mixed unit acid accepted';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'CMP_INVALID: Check separately%' THEN RAISE; END IF; END;
      RAISE SQLSTATE 'P9001';
    EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
    BEGIN
      PERFORM public.preview_cmp_label(p,1,jsonb_set(jsonb_set(original,'{ingredients,0,printed_strength}','"12"'),'{ingredients,1,printed_strength}','"12"'));
      RAISE EXCEPTION 'Combined liquid weight cap missed';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'CMP_INVALID: Combined strength%' THEN RAISE; END IF; END;
    BEGIN
      UPDATE public.products SET product_name=product_name||' changed',sku=sku||'-B' WHERE id=covered;
      IF public._cmp_manual_chemistry(p,covered) IS NOT NULL OR public._cmp_manual_chemistry(p,sibling) IS NULL
        THEN RAISE EXCEPTION 'Identity edit affected wrong sizes'; END IF;
      UPDATE public.products SET product_name=left(product_name,-8),sku=left(sku,-2) WHERE id=covered;
      IF public._cmp_manual_chemistry(p,covered) IS NOT NULL THEN RAISE EXCEPTION 'Reverting identity revived review'; END IF;
      RAISE SQLSTATE 'P9001';
    EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
    BEGIN
      UPDATE public.active_ingredients SET status='retired',retire_reason='Proof',row_version=row_version+1 WHERE id=ingredient;
      UPDATE public.active_ingredients SET status='active',retire_reason=NULL,row_version=row_version+1 WHERE id=ingredient;
      IF public._cmp_manual_chemistry(p,covered) IS NOT NULL THEN RAISE EXCEPTION 'Reactivated identity revived review'; END IF;
      RAISE SQLSTATE 'P9001';
    EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
    BEGIN
      DECLARE
        ref uuid := '7c7a0000-0000-4000-8000-000000000104';
        label_input jsonb;
      BEGIN
        SELECT label INTO STRICT label_input FROM public.cmp_label_events WHERE parent_id=ref AND revision=1;
        INSERT INTO public.product_parent_density_values(parent_id,lb_per_gal,entered_value,entered_unit,source,basis,review_state,reviewed_by,reviewed_at)
        VALUES(ref,5,5,'lb_per_gal','label','{}','approved',actor,now());
        BEGIN
          PERFORM public.preview_cmp_label(ref,1,label_input);
          RAISE EXCEPTION 'Salt mass above density accepted';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'CMP_INVALID: Combined strength%' THEN RAISE; END IF; END;
        -- 5 lb/gal * 80% by weight * 0.75 approved fraction = 3 lb/gal.
        UPDATE public.active_ingredients SET is_parent_form=true WHERE id=ingredient;
        UPDATE public.active_ingredients SET canonical_ingredient_id=ingredient,canonical_fraction=0.75,fraction_basis='acid_equivalent'
          WHERE id='7c7a0000-0000-4000-8000-000000000007';
        label_input := jsonb_set(label_input,'{ingredients}',
          '[{"ingredient_id":"7c7a0000-0000-4000-8000-000000000007","printed_strength":"80.0","basis":"active_ingredient","unit":"pct_ww"}]');
        review := public.preview_cmp_label(ref,1,req);
        PERFORM public.save_cmp_label(ref,1,req,review->>'fingerprint',gen_random_uuid()::text);
        review := public._cmp_label_prepare(ref,2,label_input);
        IF (review->'chemistry' @> '[{"strength":3,"precision_step":0.00375,"calculated":true}]') IS NOT TRUE
          THEN RAISE EXCEPTION 'Incorrect density or approved fraction %',review; END IF;
      END;
      RAISE SQLSTATE 'P9001';
    EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
    BEGIN
      UPDATE public.product_parents SET parent_version=parent_version+1 WHERE id=p;
      IF public._cmp_manual_chemistry(p,covered) IS NULL THEN RAISE EXCEPTION 'Routine family edit expired review'; END IF;
      UPDATE public.product_parents SET safener='Proof alternate' WHERE id=p;
      IF public._cmp_manual_chemistry(p,covered) IS NOT NULL THEN RAISE EXCEPTION 'Safener edit retained review'; END IF;
      UPDATE public.product_parents SET safener=NULL WHERE id=p;
      PERFORM public._product_parent_event(NULL,p,'identity_corrected','Test identity correction','Proof','{}','{}',NULL);
      IF public._cmp_manual_chemistry(p,covered) IS NOT NULL THEN RAISE EXCEPTION 'Family reversal revived review'; END IF;
      RAISE SQLSTATE 'P9001';
    EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
    BEGIN
      DECLARE
        candidate uuid := '7c7a0000-0000-4000-8000-000000000105';
        size_id uuid := '7c7a0000-0000-4000-8000-000000000341';
        mixed jsonb;
      BEGIN
        SELECT jsonb_set(label,'{ingredients}',original->'ingredients') INTO STRICT mixed FROM public.cmp_label_events
          WHERE parent_id=candidate AND revision=1;
        review := public.preview_cmp_label(candidate,1,req);
        PERFORM public.save_cmp_label(candidate,1,req,review->>'fingerprint',gen_random_uuid()::text);
        review := public.preview_cmp_label(candidate,2,mixed);
        PERFORM public.save_cmp_label(candidate,2,mixed,review->>'fingerprint',gen_random_uuid()::text);
        IF public._cmp_copy_problem_v2(p,size_id) IS NOT NULL THEN RAISE EXCEPTION 'Exact copy refused'; END IF;
        -- Same strengths, but metolachlor is not S-metolachlor.
        mixed := jsonb_set(mixed,'{ingredients,1,ingredient_id}','"7c7a0000-0000-4000-8000-000000000006"');
        review := public.preview_cmp_label(candidate,3,req);
        PERFORM public.save_cmp_label(candidate,3,req,review->>'fingerprint',gen_random_uuid()::text);
        review := public.preview_cmp_label(candidate,4,mixed);
        PERFORM public.save_cmp_label(candidate,4,mixed,review->>'fingerprint',gen_random_uuid()::text);
        IF public._cmp_copy_problem_v2(p,size_id) IS DISTINCT FROM 'Copy chemicals or strengths differ'
          THEN RAISE EXCEPTION 'Different ingredient treated as the same'; END IF;
      END;
      RAISE SQLSTATE 'P9001';
    EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
    BEGIN
      DECLARE
        replacement jsonb := jsonb_set(original,'{product_ids}',jsonb_build_array(sample));
      BEGIN
        review := public.preview_product_active_change(ARRAY[covered,sibling],false);
        PERFORM public.set_product_active(ARRAY[covered,sibling],false,review->>'review_token',gen_random_uuid()::text);
        IF NOT EXISTS (SELECT FROM jsonb_array_elements(public.list_cmp_label_options()->'parents') j
                       WHERE j->>'parent_id'=p::text AND j->>'can_withdraw'='true')
          THEN RAISE EXCEPTION 'Withdrawal lost after retirement'; END IF;
        PERFORM public.preview_cmp_label(p,1,replacement);
        PERFORM public.preview_cmp_label(p,1,jsonb_set(replacement,'{ingredients}',
          jsonb_build_array(original#>'{ingredients,2}',original#>'{ingredients,0}',original#>'{ingredients,1}')));
        BEGIN
          PERFORM public.preview_cmp_label(p,1,jsonb_set(replacement,'{ingredients,0,printed_strength}','"2.090"'));
          RAISE EXCEPTION 'Replacement changed printed precision';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'CMP_INVALID: Withdraw%' THEN RAISE; END IF; END;
        BEGIN
          PERFORM public.preview_cmp_label(p,1,replacement #- '{ingredients,2}');
          RAISE EXCEPTION 'Replacement review lost an ingredient';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'CMP_INVALID: Withdraw%' THEN RAISE; END IF; END;
        review := public.preview_cmp_label(p,1,req);
        PERFORM public.save_cmp_label(p,1,req,review->>'fingerprint',gen_random_uuid()::text);
        replacement := replacement #- '{ingredients,2}';
        review := public.preview_cmp_label(p,2,replacement);
        PERFORM public.save_cmp_label(p,2,replacement,review->>'fingerprint',gen_random_uuid()::text);
      END;
      RAISE SQLSTATE 'P9001';
    EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
    BEGIN
      PERFORM public.preview_cmp_label(p,1,jsonb_set(original,'{ingredients}',(original->'ingredients') ||
        '[{"ingredient_id":"7c7a0000-0000-4000-8000-000000000007","printed_strength":"5.4","basis":"active_ingredient","unit":"lb_per_gal"}]'::jsonb));
      RAISE EXCEPTION 'Duplicate acid and salt were accepted';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'CMP_INVALID: Enter the printed acid%' THEN RAISE; END IF; END;
    -- An independently verified sibling establishes the complete ingredient set for this registration.
    BEGIN
      review := public.preview_cmp_label(p,1,req);
      PERFORM public.save_cmp_label(p,1,req,review->>'fingerprint',gen_random_uuid()::text);
      INSERT INTO public.product_parent_ingredients
        (parent_id,ingredient_id,strength_value,strength_unit,strength_basis,source,source_note,created_by,updated_by)
        VALUES(p,'7c7a0000-0000-4000-8000-000000000003',0.209,'lb_per_gal','active_ingredient','label','Proof',actor,actor);
      INSERT INTO public.epa_lookups(parent_id,epa_registration,link_kind,link_id,registration_version,
        chemistry_version,status,requested_by,requested_at,recorded_at)
        VALUES(p,'90000-1001','size',sample,1,1,'recorded',actor,clock_timestamp(),clock_timestamp()) RETURNING id INTO lookup;
      INSERT INTO public.epa_chemistry_proposals(lookup_id,parent_id,epa_registration,link_kind,link_id,
        registration_version,chemistry_version,status,epa_input,items,epa_summary,decided_by,decided_at,created_by)
        VALUES(lookup,p,'90000-1001','size',sample,1,1,'committed',
          '{"ingredients":[{"name":"CMP2 Proof Mesotrione","key":"name:CMP2 Proof Mesotrione","conflict":false,"ambiguous":false}]}',
          '[]','{}',actor,clock_timestamp(),actor);
      IF public._cmp_epa_problem(p,sample) IS NOT NULL THEN RAISE EXCEPTION 'Expected confirmed sibling %',public._cmp_epa_problem(p,sample); END IF;
      PERFORM public.preview_cmp_label(p,2,jsonb_set(original,'{ingredients}',jsonb_build_array(original#>'{ingredients,2}')));
      BEGIN
        PERFORM public.preview_cmp_label(p,2,original);
        RAISE EXCEPTION 'Additional ingredients accepted beside a confirmed sibling';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'CMP_INVALID: Match the confirmed ingredient list%' THEN RAISE; END IF; END;
      review := public.preview_product_active_change(ARRAY[sample],false);
      PERFORM public.set_product_active(ARRAY[sample],false,review->>'review_token',gen_random_uuid()::text);
      IF NOT EXISTS (SELECT FROM public.products WHERE id=sample AND NOT is_active)
        THEN RAISE EXCEPTION 'Retired size fixture missing'; END IF;
      PERFORM public.preview_cmp_label(p,2,jsonb_set(original,'{ingredients}',jsonb_build_array(original#>'{ingredients,2}')));
      BEGIN
        PERFORM public.preview_cmp_label(p,2,original);
        RAISE EXCEPTION 'Additional ingredients accepted after last confirmed size retired';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'CMP_INVALID: Match the confirmed ingredient list%' THEN RAISE; END IF; END;
      RAISE SQLSTATE 'P9001';
    EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
    BEGIN
      review := public.preview_cmp_label(p,1,req);
      PERFORM public.save_cmp_label(p,1,req,review->>'fingerprint',gen_random_uuid()::text);
      UPDATE public.epa_registrations SET label_url=original->>'label_url' WHERE epa_registration='90000-1001';
      IF public._cmp_manual_chemistry(p,covered) IS NOT NULL THEN RAISE EXCEPTION 'New registry link retained review'; END IF;
      INSERT INTO public.product_parent_ingredients
        (parent_id,ingredient_id,strength_value,strength_unit,strength_basis,source,source_note,created_by,updated_by,
         label_decimal_places,label_precision_registration,label_precision_registration_version,label_precision_date,label_precision_url)
        SELECT p,ingredient,2.090,'lb_per_gal','acid_equivalent','label','Printed precision proof',actor,actor,
               3,epa_registration,registration_version,label_accepted_on,label_url
        FROM public.epa_registrations WHERE epa_registration='90000-1001';
      IF NOT EXISTS (SELECT FROM public.product_parent_ingredients r WHERE r.parent_id=p AND public._cmp_precision_current(r))
        THEN RAISE EXCEPTION 'Missing current printed precision fixture'; END IF;
      PERFORM public.preview_cmp_label(p,2,jsonb_set(original,'{ingredients,0,printed_strength}','"2.090"'));
      BEGIN
        PERFORM public.preview_cmp_label(p,2,original);
        RAISE EXCEPTION 'Verified printed precision was lost';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'CMP_INVALID: The saved strength%' THEN RAISE; END IF; END;
      RAISE SQLSTATE 'P9001';
    EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
    BEGIN
      FOR i IN 1..2 LOOP
        INSERT INTO public.product_parent_density_values(parent_id,lb_per_gal,entered_value,entered_unit,source,basis,review_state,reviewed_by,reviewed_at)
        VALUES(p,10,10,'lb_per_gal','label','{}','approved',actor,now());
        IF i=1 THEN
          previous := public._cmp_label_dependency(p,covered,original);
          UPDATE public.product_parent_density_values SET review_state='superseded',superseded_at=now() WHERE parent_id=p;
        END IF;
      END LOOP;
      IF previous IS NULL OR previous IS NOT DISTINCT FROM public._cmp_label_dependency(p,covered,original) THEN
        RAISE EXCEPTION 'Same numeric weight revived review';
      END IF;
      INSERT INTO public.product_parent_density_state(parent_id) VALUES(p) ON CONFLICT DO NOTHING;
      previous := public._cmp_label_dependency(p,covered,original);
      UPDATE public.product_parent_density_values SET review_state='draft',reviewed_at=NULL,reviewed_by=NULL
        WHERE parent_id=p AND review_state='approved';
      UPDATE public.product_parent_density_state SET density_version=density_version+1 WHERE parent_id=p;
      UPDATE public.product_parent_density_values SET review_state='approved',reviewed_at=now(),reviewed_by=actor
        WHERE parent_id=p AND review_state='draft';
      UPDATE public.product_parent_density_state SET density_version=density_version+1 WHERE parent_id=p;
      IF previous IS NOT DISTINCT FROM public._cmp_label_dependency(p,covered,original) THEN
        RAISE EXCEPTION 'Reapproval of same weight revived review';
      END IF;
      RAISE SQLSTATE 'P9001';
    EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
    BEGIN
      INSERT INTO public.epa_lookups(parent_id,epa_registration,link_kind,link_id,registration_version,
        chemistry_version,status,requested_by,requested_at,recorded_at)
        VALUES(p,'90000-1001','size',sample,1,1,'recorded',actor,now(),clock_timestamp()) RETURNING id INTO lookup;
      INSERT INTO public.epa_chemistry_proposals(lookup_id,parent_id,epa_registration,link_kind,link_id,
        registration_version,chemistry_version,status,epa_input,items,epa_summary,created_by)
        VALUES(lookup,p,'90000-1001','size',sample,1,1,'proposed','{"ingredients":[]}','[]','{}',actor);
      IF public._cmp_label_dependency(p,covered,original) IS NOT NULL THEN RAISE EXCEPTION 'Sibling proposal ignored'; END IF;
      RAISE SQLSTATE 'P9001';
    EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
  END;
  UPDATE public.product_parent_members SET cmp_verify_after=clock_timestamp() WHERE product_id=covered;
  IF public._cmp_manual_chemistry(p,covered) IS NOT NULL OR public._cmp_manual_chemistry(p,sibling) IS NULL
    THEN RAISE EXCEPTION 'Wrong expiry on package boundary'; END IF;
  SET LOCAL ROLE authenticated;
  review := public.preview_cmp_label(p,1,req);
  PERFORM public.save_cmp_label(p,1,req,review->>'fingerprint',k);
  PERFORM public.save_cmp_label(p,1,req,review->>'fingerprint',k);
  BEGIN
    PERFORM public.save_cmp_label(p,1,req,review->>'fingerprint',gen_random_uuid()::text);
    RAISE EXCEPTION 'Stale save accepted';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'CMP_STALE%' THEN RAISE; END IF; END;
  RESET ROLE;
  IF public._cmp_manual_chemistry(p,sibling) IS NOT NULL OR (SELECT count(*) FROM public.cmp_label_events WHERE parent_id=p)<>2
    THEN RAISE EXCEPTION 'Withdrawal or replay failed'; END IF;
END;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid IN
      ('public.cmp_label_events'::regclass,'public.cmp_label_choices'::regclass)
      AND tgfoid='public._cmp_history_append_only()'::regprocedure
      AND tgenabled='O' AND tgtype=58) <> 2 THEN
    RAISE EXCEPTION 'Each label history requires a statement guard for all three removal operations';
  END IF;
  IF EXISTS(SELECT FROM public.cmp_label_events WHERE actor_id<>auth.uid() AND parent_id='7c7a0000-0000-4000-8000-000000000101')
    OR EXISTS(SELECT FROM public.cmp_label_choices WHERE set_by<>auth.uid() AND target='7c7a0000-0000-4000-8000-000000000001')
    THEN RAISE EXCEPTION 'Incorrect audit actor'; END IF;
  -- A committed family result from before attachment can still contain a conflict.
  DECLARE
    p uuid := '7c7a0000-0000-4000-8000-000000000106';
    size_id uuid := '7c7a0000-0000-4000-8000-000000000351';
    actor uuid := auth.uid();
    lookup uuid;
    request jsonb;
    input jsonb := '{"ingredients":[{"name":"CMP2 Proof Mesotrione","key":"name:CMP2 Proof Mesotrione","strength":50,"conflict":false,"ambiguous":false}]}';
  BEGIN
    SELECT label INTO STRICT request FROM public.cmp_label_events WHERE parent_id=p AND revision=1;
    IF public._cmp_label_dependency(p,size_id,request) IS NULL THEN RAISE EXCEPTION 'Genuine outage blocked'; END IF;
    INSERT INTO public.product_parent_ingredients
      (parent_id,ingredient_id,strength_value,strength_unit,strength_basis,source,source_note,created_by,updated_by)
      VALUES(p,'7c7a0000-0000-4000-8000-000000000003',40,'pct_ww','active_ingredient','label','Invented discrepancy',actor,actor);
    BEGIN
      INSERT INTO public.epa_lookups(parent_id,epa_registration,link_kind,link_id,registration_version,
        chemistry_version,status,requested_by,requested_at,recorded_at)
        VALUES(p,'90000-1006','size',size_id,1,1,'recorded',actor,now()-interval '1 day',now()-interval '1 hour') RETURNING id INTO lookup;
      INSERT INTO public.epa_chemistry_proposals(lookup_id,parent_id,epa_registration,link_kind,link_id,
        registration_version,chemistry_version,status,epa_input,items,epa_summary,decided_by,decided_at,created_by)
        VALUES(lookup,p,'90000-1006','size',size_id,1,1,'committed',input,'[]','{}',actor,clock_timestamp(),actor);
      UPDATE public.product_parents SET generic_epa_registration='90000-1005' WHERE id=p;
      UPDATE public.product_parents SET generic_epa_registration='90000-1006' WHERE id=p;
      IF public._cmp_label_dependency(p,size_id,request) IS NOT NULL THEN RAISE EXCEPTION 'Restored package conflict accepted'; END IF;
      RAISE SQLSTATE 'P9001';
    EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL; END;
    INSERT INTO public.epa_lookups(parent_id,epa_registration,link_kind,link_id,registration_version,
      chemistry_version,status,requested_by,requested_at,recorded_at)
      VALUES(p,'90000-1006','parent',p,1,1,'recorded',actor,now()-interval '1 day',now()-interval '1 hour') RETURNING id INTO lookup;
    INSERT INTO public.epa_chemistry_proposals(lookup_id,parent_id,epa_registration,link_kind,link_id,
      registration_version,chemistry_version,status,epa_input,items,epa_summary,decided_by,decided_at,created_by)
      VALUES(lookup,p,'90000-1006','parent',p,1,1,'committed',input,'[]','{}',actor,clock_timestamp(),actor);
    IF NOT EXISTS (SELECT FROM public._cmp_epa_identity_check(p,input->'ingredients')
       WHERE problem IS NULL AND cardinality(manual_conflicts)>0) THEN RAISE EXCEPTION 'Missing conflict fixture'; END IF;
    IF public._cmp_label_dependency(p,size_id,request) IS NOT NULL THEN RAISE EXCEPTION 'Inherited conflict accepted'; END IF;
  END;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
