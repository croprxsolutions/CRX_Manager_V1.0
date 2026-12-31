-- Migration: products office read
-- STATUS: NOT APPLIED
-- Record: docs/reference/migrations.d/20270505020000_products_office_read.md
-- Contract: docs/plans/2026-12-30-crew-product-columns-CONTRACT.md, step 2.
--
-- WHAT: products, and the two product history tables that repeat its values (product_rate_events,
--   product_parent_events), are read by admin, Office and sales reps. Every other active user reads products_crew.
-- NOT CHANGED: write rules, grants, functions, data. All three role checks already require an active profile.
-- ORDER: on live, apply only after an app release that reads products_crew (20270504190000's PR) is live and crews have
--   reloaded. An older app would show crews blank product names, and its restricted-use check would find no products.
-- RECOVERY: correct the view or a screen; the reverse script puts the wider rule back and needs Mason's yes.

SET LOCAL lock_timeout = '1s';
-- The checks compare rule text, which names functions as this path sees them.
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE products_office_read_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE t text;
BEGIN
  IF to_regclass('pg_temp.products_office_read_tx') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.products_office_read_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  -- First, so the read rules cannot change, and the view's undo cannot run, after the checks below.
  LOCK TABLE public.products, public.product_rate_events, public.product_parent_events IN ACCESS EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
                  WHERE oid = to_regclass('public.products_crew') AND relkind = 'v' AND relowner = 'postgres'::regrole
                    AND reloptions = ARRAY['security_barrier=true'] AND has_table_privilege('authenticated', oid, 'SELECT')
                    AND has_table_privilege('service_role', oid, 'SELECT') AND NOT has_any_column_privilege('anon', oid, 'SELECT')
                    AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS g(role_name)
                                     WHERE has_table_privilege(g.role_name, pg_class.oid, 'DELETE,TRUNCATE,TRIGGER')
                                        OR has_any_column_privilege(g.role_name, pg_class.oid, 'INSERT,UPDATE,REFERENCES'))) THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: products_crew must exist as 20270504190000 made it';
  END IF;
  -- Still its 28 columns (no price) and every product to any active profile.
  IF (SELECT string_agg(attname, ',' ORDER BY attnum) FROM pg_catalog.pg_attribute
       WHERE attrelid = 'public.products_crew'::regclass AND attnum > 0 AND NOT attisdropped)
     IS DISTINCT FROM 'id,product_name,sku,category,manufacturer,container_size,unit_size,container_unit,container_type,inventory_unit,product_form,packaging_variant,return_policy,is_full_tote_only,is_active,product_family_id,epa_registration,is_rup,signal_word,rei_hours,phi_days,rei_not_applicable,phi_not_applicable,max_label_rate,max_label_rate_unit,rate_per_acre,rate_unit,suggested_rate'
     -- The whole definition, spacing aside, so no column can carry another column's value.
     OR md5(regexp_replace(pg_get_viewdef('public.products_crew'::regclass), '\s+', '', 'g')) IS DISTINCT FROM '9304a752991fc622e6169da891d0214d' THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: products_crew no longer has the columns or rows 20270504190000 gave it';
  END IF;
  IF (SELECT md5(replace(prosrc, E'\r', '')) FROM pg_catalog.pg_proc
       WHERE oid = to_regprocedure('public.get_loader_worksheet_weights(uuid[],uuid[])')) IS DISTINCT FROM '00470050a81417a33d118747fb7d5594' THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: get_loader_worksheet_weights is not the 20270504190000 body, which reads products_crew';
  END IF;
  FOREACH t IN ARRAY ARRAY['products', 'product_rate_events', 'product_parent_events'] LOOP
    IF (SELECT count(*) FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = t AND cmd IN ('SELECT', 'ALL')) <> 1
       OR (SELECT qual FROM pg_catalog.pg_policies
            WHERE schemaname = 'public' AND tablename = t AND policyname = t || '_select' AND cmd = 'SELECT'
              AND permissive = 'PERMISSIVE' AND roles = '{authenticated}'::name[])
          IS DISTINCT FROM '( SELECT is_active_profile() AS is_active_profile)' THEN
      RAISE EXCEPTION 'PREFLIGHT_FAIL: the read rule on % is not the one this file was written against (already applied?)', t;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
                    WHERE oid = format('public.%I', t)::regclass AND relrowsecurity AND NOT relforcerowsecurity) THEN
      RAISE EXCEPTION 'PREFLIGHT_FAIL: % must have row level security on and not forced', t;
    END IF;
  END LOOP;
END
$preflight$;

-- (SELECT ...) runs each check once per statement, as the earlier rule did.
ALTER POLICY products_select ON public.products
  USING ((SELECT public.is_admin()) OR (SELECT public.is_office()) OR (SELECT public.is_sales_rep()));
ALTER POLICY product_rate_events_select ON public.product_rate_events
  USING ((SELECT public.is_admin()) OR (SELECT public.is_office()) OR (SELECT public.is_sales_rep()));
ALTER POLICY product_parent_events_select ON public.product_parent_events
  USING ((SELECT public.is_admin()) OR (SELECT public.is_office()) OR (SELECT public.is_sales_rep()));

DO $postflight$
DECLARE t text;
BEGIN
  IF (SELECT transaction_id FROM pg_temp.products_office_read_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: not the transaction the preflight ran in';
  END IF;
  FOREACH t IN ARRAY ARRAY['products', 'product_rate_events', 'product_parent_events'] LOOP
    IF (SELECT count(*) FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = t AND cmd IN ('SELECT', 'ALL')) <> 1
       OR (SELECT qual FROM pg_catalog.pg_policies
            WHERE schemaname = 'public' AND tablename = t AND policyname = t || '_select' AND cmd = 'SELECT'
              AND permissive = 'PERMISSIVE' AND roles = '{authenticated}'::name[])
          IS DISTINCT FROM '(( SELECT is_admin() AS is_admin) OR ( SELECT is_office() AS is_office) OR ( SELECT is_sales_rep() AS is_sales_rep))' THEN
      RAISE EXCEPTION 'POSTFLIGHT_FAIL: expected one office-only read rule on %', t;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
                    WHERE oid = format('public.%I', t)::regclass AND relrowsecurity AND NOT relforcerowsecurity) THEN
      RAISE EXCEPTION 'POSTFLIGHT_FAIL: % must have row level security on and not forced', t;
    END IF;
  END LOOP;
  RAISE NOTICE 'POSTFLIGHT_OK';
END
$postflight$;
