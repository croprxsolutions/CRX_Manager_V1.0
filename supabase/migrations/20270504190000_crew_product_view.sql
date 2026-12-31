-- Migration: crew product view
-- STATUS: NOT APPLIED
-- Record: docs/reference/migrations.d/20270504190000_crew_product_view.md
-- Contract: docs/plans/2026-12-30-crew-product-columns-CONTRACT.md (same pattern as 20270417190000_crew_customer_columns).
--
-- WHAT: adds only; no existing read, rule, grant or row changes.
--   1. New read-only view products_crew: the product fields field work uses. Rows: every product, to any active
--      profile (the products read rule today) or a role that bypasses RLS.
--   2. get_loader_worksheet_weights takes the product name and form from products_crew instead of products. Same payload.
-- NEXT STEP: 20270504110000_products_office_read.sql, applied only after the app that reads products_crew is live.
-- ROLLBACK: scripts/smoke/crew-product-view-reverse.sql, only while no live app reads the view.

SET LOCAL lock_timeout = '1s';

CREATE TEMP TABLE crew_product_view_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.crew_product_view_tx') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.crew_product_view_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF to_regclass('public.products_crew') IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: products_crew already exists (already applied?)';
  END IF;
  -- The function this file replaces, exactly as it was read (line endings aside).
  IF (SELECT md5(replace(p.prosrc, E'\r', '')) FROM pg_catalog.pg_proc p
       WHERE p.oid = to_regprocedure('public.get_loader_worksheet_weights(uuid[],uuid[])'))
     IS DISTINCT FROM 'be4611c5b52083fad495888822d2e28f' THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: get_loader_worksheet_weights is not the 20270308040000 body';
  END IF;
  -- The view repeats the read rule on products, so that rule must be the one it was written from, and the only one.
  IF (SELECT count(*) FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'products' AND cmd IN ('SELECT', 'ALL')) <> 1
     OR (SELECT qual FROM pg_catalog.pg_policies
          WHERE schemaname = 'public' AND tablename = 'products' AND policyname = 'products_select' AND cmd = 'SELECT'
            AND permissive = 'PERMISSIVE' AND roles = '{authenticated}'::name[])
        IS DISTINCT FROM '( SELECT is_active_profile() AS is_active_profile)' THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: products_select is not the rule products_crew repeats';
  END IF;
  -- The view reads products as its owner; that only filters correctly while products keeps RLS on, unforced.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
                  WHERE oid = 'public.products'::regclass AND relrowsecurity AND NOT relforcerowsecurity) THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: products must have row level security on and not forced';
  END IF;
END
$preflight$;

-- 1. The crew read path.
CREATE VIEW public.products_crew WITH (security_barrier = true) AS
SELECT p.id, p.product_name, p.sku, p.category, p.manufacturer, p.container_size, p.unit_size, p.container_unit, p.container_type, p.inventory_unit, p.product_form, p.packaging_variant, p.return_policy, p.is_full_tote_only, p.is_active, p.product_family_id, p.epa_registration, p.is_rup, p.signal_word, p.rei_hours, p.phi_days, p.rei_not_applicable, p.phi_not_applicable, p.max_label_rate, p.max_label_rate_unit, p.rate_per_acre, p.rate_unit, p.suggested_rate
  FROM public.products p
 WHERE (SELECT r.rolbypassrls FROM pg_catalog.pg_roles r WHERE r.rolname = current_user)  -- owner inside definer functions, service_role
    OR (SELECT public.is_active_profile());
ALTER VIEW public.products_crew OWNER TO postgres;
REVOKE ALL ON public.products_crew FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.products_crew TO authenticated, service_role;
COMMENT ON VIEW public.products_crew IS 'Crew read path (2026-12-30): the product fields field work uses. Rows = every product, to any active profile.';

-- 2. The loader worksheet payload, unchanged except where the product name and form come from.
CREATE OR REPLACE FUNCTION public.get_loader_worksheet_weights(p_worksheet_ids uuid[] DEFAULT NULL::uuid[], p_job_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ids uuid[];
  v_jobs uuid[];
  v_pids uuid[];
  v_units jsonb;
  v_current jsonb := '{}'::jsonb;
  v_r jsonb;
  v_i int := 1;
BEGIN
  IF (p_worksheet_ids IS NULL) = (p_job_ids IS NULL) THEN
    RAISE EXCEPTION 'PRODUCT_WEIGHT_BAD_REQUEST: send worksheet IDs or job IDs, exactly one';
  END IF;
  v_ids := ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(p_worksheet_ids, p_job_ids)) x WHERE x IS NOT NULL);
  IF cardinality(v_ids) > 200 THEN
    RAISE EXCEPTION 'PRODUCT_WEIGHT_TOO_MANY: at most 200 worksheets or jobs at once';
  END IF;
  IF p_worksheet_ids IS NOT NULL THEN
    v_jobs := ARRAY(SELECT DISTINCT w.job_id FROM public.job_loader_worksheets w WHERE w.id = ANY (v_ids));
  ELSE
    v_jobs := v_ids;
  END IF;
  v_pids := ARRAY(SELECT DISTINCT c.product_id FROM public.job_chemicals_crew c
                   WHERE c.job_id = ANY (v_jobs) AND c.product_id IS NOT NULL ORDER BY 1);
  LOOP
    v_r := public.get_product_weights(COALESCE(v_pids[v_i:v_i + 499], '{}'::uuid[]));
    v_units := COALESCE(v_units, v_r->'units');
    v_current := v_current || COALESCE(v_r->'products', '{}'::jsonb);
    v_i := v_i + 500;
    EXIT WHEN v_i > COALESCE(cardinality(v_pids), 0);
  END LOOP;

  RETURN jsonb_build_object(
    'read_at', statement_timestamp(),
    'unit_factors', v_units,
    'worksheets', CASE WHEN p_worksheet_ids IS NULL THEN NULL ELSE COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
          'worksheet_id', w.id, 'job_id', w.job_id, 'worksheet', to_jsonb(w),
          'vehicle_name', CASE WHEN w.vehicle_id IS NULL THEN 'Manual'
                               ELSE COALESCE((SELECT v.vehicle_name FROM public.vehicles v WHERE v.id = w.vehicle_id), 'Manual') END,
          'acres', (SELECT COALESCE(sum(f.acres_to_treat), 0) FROM public.job_fields f WHERE f.job_id = w.job_id),
          'lines', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'product_id', c.product_id,
                        'quantity', c.quantity, 'unit', c.unit,
                        'product_name', COALESCE(NULLIF(p.product_name, ''), 'Product'), 'product_form', p.product_form)
                      ORDER BY c.sort_order NULLS LAST, c.id), '[]'::jsonb)
                      FROM public.job_chemicals_crew c LEFT JOIN public.products_crew p ON p.id = c.product_id
                     WHERE c.job_id = w.job_id),
          'weights', (SELECT COALESCE(jsonb_object_agg(pc.product_id::text, jsonb_build_object(
                          'saved', (SELECT to_jsonb(s) FROM public.job_loader_worksheet_weights s
                                     WHERE s.worksheet_id = w.id AND s.product_id = pc.product_id
                                       AND public.worksheet_weight_is_valid(s)),
                          'current', v_current->(pc.product_id::text)->'weight')), '{}'::jsonb)
                        FROM (SELECT DISTINCT c.product_id FROM public.job_chemicals_crew c
                               WHERE c.job_id = w.job_id AND c.product_id IS NOT NULL) pc))
          ORDER BY w.id)
        FROM public.job_loader_worksheets w WHERE w.id = ANY (v_ids)), '[]'::jsonb) END,
    'jobs', CASE WHEN p_job_ids IS NULL THEN NULL ELSE COALESCE((
      SELECT jsonb_agg(CASE WHEN j.id IS NULL THEN jsonb_build_object('job_id', i.id, 'found', false)
        ELSE jsonb_build_object(
          'job_id', j.id, 'found', true,
          'job', jsonb_build_object('job_number', j.job_number, 'job_date', j.job_date, 'scheduled_time', j.scheduled_time,
            'applicator_id', j.applicator_id, 'carrier_rate_gpa', j.carrier_rate_gpa,
            'loader_tank_capacity', j.loader_tank_capacity, 'loader_comment', j.loader_comment,
            'vehicle', (SELECT jsonb_build_object('vehicle_name', v.vehicle_name, 'capacity_gallons', v.capacity_gallons,
                          'capacity_unit', v.capacity_unit) FROM public.vehicles v WHERE v.id = j.vehicle_id)),
          'acres', (SELECT COALESCE(sum(f.acres_to_treat), 0) FROM public.job_fields f WHERE f.job_id = j.id),
          'lines', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.id, 'product_id', c.product_id,
                        'quantity', c.quantity, 'unit', c.unit,
                        'product_name', COALESCE(NULLIF(p.product_name, ''), 'Product'), 'product_form', p.product_form)
                      ORDER BY c.sort_order NULLS LAST, c.id), '[]'::jsonb)
                      FROM public.job_chemicals_crew c LEFT JOIN public.products_crew p ON p.id = c.product_id
                     WHERE c.job_id = j.id),
          'current', (SELECT COALESCE(jsonb_object_agg(pc.product_id::text, v_current->(pc.product_id::text)->'weight'), '{}'::jsonb)
                        FROM (SELECT DISTINCT c.product_id FROM public.job_chemicals_crew c
                               WHERE c.job_id = j.id AND c.product_id IS NOT NULL) pc),
          'worksheet', (SELECT jsonb_build_object(
              'id', w.id, 'worksheet', to_jsonb(w),
              'vehicle_name', CASE WHEN w.vehicle_id IS NULL THEN 'Manual'
                                   ELSE COALESCE((SELECT v.vehicle_name FROM public.vehicles v WHERE v.id = w.vehicle_id), 'Manual') END,
              'saved', (SELECT COALESCE(jsonb_object_agg(s.product_id::text, to_jsonb(s)), '{}'::jsonb)
                          FROM public.job_loader_worksheet_weights s
                         WHERE s.worksheet_id = w.id AND public.worksheet_weight_is_valid(s)))
            FROM public.job_loader_worksheets w WHERE w.job_id = j.id AND w.is_selected))
        END ORDER BY i.ord)
        FROM unnest(v_ids) WITH ORDINALITY i(id, ord)
        LEFT JOIN public.jobs_crew j ON j.id = i.id), '[]'::jsonb) END);
END;
$function$;

DO $postflight$
BEGIN
  IF (SELECT transaction_id FROM pg_temp.crew_product_view_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: not the transaction the preflight ran in';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_roles r ON r.oid = c.relowner
                  WHERE c.oid = 'public.products_crew'::regclass AND r.rolname = 'postgres' AND r.rolbypassrls
                    AND c.reloptions @> ARRAY['security_barrier=true']
                    AND NOT COALESCE(c.reloptions @> ARRAY['security_invoker=true'], false)) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: products_crew must be a postgres-owned security_barrier view';
  END IF;
  IF (SELECT string_agg(attname, ',' ORDER BY attnum) FROM pg_catalog.pg_attribute
       WHERE attrelid = 'public.products_crew'::regclass AND attnum > 0 AND NOT attisdropped)
     IS DISTINCT FROM 'id,product_name,sku,category,manufacturer,container_size,unit_size,container_unit,container_type,inventory_unit,product_form,packaging_variant,return_policy,is_full_tote_only,is_active,product_family_id,epa_registration,is_rup,signal_word,rei_hours,phi_days,rei_not_applicable,phi_not_applicable,max_label_rate,max_label_rate_unit,rate_per_acre,rate_unit,suggested_rate' THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: products_crew does not have exactly its 28 columns';
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.products_crew', 'SELECT')
     OR has_table_privilege('anon', 'public.products_crew', 'SELECT')
     OR has_table_privilege('authenticated', 'public.products_crew', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: products_crew grants are wrong';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = to_regprocedure('public.get_loader_worksheet_weights(uuid[],uuid[])')
                    AND NOT p.prosecdef AND md5(replace(p.prosrc, E'\r', '')) = '00470050a81417a33d118747fb7d5594'
                    AND p.proconfig = ARRAY['search_path=public, pg_temp']
                    AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                    AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: get_loader_worksheet_weights is not the expected caller-rights function';
  END IF;
  RAISE NOTICE 'POSTFLIGHT_OK';
END
$postflight$;

NOTIFY pgrst, 'reload schema';
