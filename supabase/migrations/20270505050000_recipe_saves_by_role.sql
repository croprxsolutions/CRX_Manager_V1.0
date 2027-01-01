-- Migration: recipe saves by role
-- STATUS: NOT APPLIED
-- Record: docs/reference/migrations.d/20270505050000_recipe_saves_by_role.md
-- Contract: docs/plans/2026-12-31-invoice-reads-recipe-saves-by-role-CONTRACT.md
--
-- WHAT: blend_recipes (insert, update) and blend_recipe_items (insert, update, delete) are written by an admin, or by the
--   sales rep who created the recipe: the rule save_blend_recipe already uses.
-- NOT CHANGED: read rules, blend_recipes_delete (admin), grants, functions, data. The role checks require an active profile.
-- ORDER: works with the app already deployed; its only direct write is the Blend Recipes page's delete (admin, sales reps).
-- RECOVERY: a reviewed forward migration that keeps the role test. scripts/smoke/recipe-saves-by-role-reverse.sql is for the
--   proof's throwaway database.

SET LOCAL lock_timeout = '1s';
-- The checks compare rule text, which names functions as this path sees them.
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE recipe_saves_by_role_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE v record;
BEGIN
  IF to_regclass('pg_temp.recipe_saves_by_role_tx') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.recipe_saves_by_role_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  -- First, so the rules cannot change after the checks below.
  LOCK TABLE public.blend_recipes, public.blend_recipe_items IN ACCESS EXCLUSIVE MODE;
  FOR v IN SELECT x.*, CASE x.tbl WHEN 'blend_recipes' THEN '(is_admin() OR (created_by = ( SELECT auth.uid() AS uid)))'
        ELSE '(is_admin() OR (EXISTS ( SELECT 1 FROM blend_recipes br WHERE ((br.id = blend_recipe_items.recipe_id) AND (br.created_by = ( SELECT auth.uid() AS uid))))))' END AS rule
      FROM (VALUES ('blend_recipes', 'insert'), ('blend_recipes', 'update'),
        ('blend_recipe_items', 'insert'), ('blend_recipe_items', 'update'), ('blend_recipe_items', 'delete')) x(tbl, op) LOOP
    IF (SELECT count(*) FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = v.tbl AND cmd IN (upper(v.op), 'ALL')) <> 1
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies
            WHERE schemaname = 'public' AND tablename = v.tbl AND policyname = v.tbl || '_' || v.op AND cmd = upper(v.op)
              AND permissive = 'PERMISSIVE' AND roles = ARRAY['public']::name[]
              AND regexp_replace(CASE v.op WHEN 'insert' THEN with_check ELSE qual END, '\s+', ' ', 'g') = v.rule
              AND CASE v.op WHEN 'insert' THEN qual ELSE with_check END IS NULL) THEN
      RAISE EXCEPTION 'PREFLIGHT_FAIL: the % rule on % is not the one this file was written against (already applied?)', v.op, v.tbl;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_catalog.pg_class
       WHERE oid IN ('public.blend_recipes'::regclass, 'public.blend_recipe_items'::regclass) AND relrowsecurity AND NOT relforcerowsecurity) <> 2 THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: both recipe tables must have row level security on and not forced';
  END IF;
END
$preflight$;

-- (SELECT ...) runs each check once per statement. An update rule without WITH CHECK also tests the row as changed.
ALTER POLICY blend_recipes_insert ON public.blend_recipes
  WITH CHECK ((SELECT public.is_admin()) OR ((SELECT public.is_sales_rep()) AND created_by = (SELECT auth.uid())));
ALTER POLICY blend_recipes_update ON public.blend_recipes
  USING ((SELECT public.is_admin()) OR ((SELECT public.is_sales_rep()) AND created_by = (SELECT auth.uid())));
ALTER POLICY blend_recipe_items_insert ON public.blend_recipe_items
  WITH CHECK ((SELECT public.is_admin()) OR ((SELECT public.is_sales_rep()) AND EXISTS (
    SELECT 1 FROM public.blend_recipes br WHERE br.id = blend_recipe_items.recipe_id AND br.created_by = (SELECT auth.uid()))));
ALTER POLICY blend_recipe_items_update ON public.blend_recipe_items
  USING ((SELECT public.is_admin()) OR ((SELECT public.is_sales_rep()) AND EXISTS (
    SELECT 1 FROM public.blend_recipes br WHERE br.id = blend_recipe_items.recipe_id AND br.created_by = (SELECT auth.uid()))));
ALTER POLICY blend_recipe_items_delete ON public.blend_recipe_items
  USING ((SELECT public.is_admin()) OR ((SELECT public.is_sales_rep()) AND EXISTS (
    SELECT 1 FROM public.blend_recipes br WHERE br.id = blend_recipe_items.recipe_id AND br.created_by = (SELECT auth.uid()))));

DO $postflight$
DECLARE v record;
BEGIN
  IF (SELECT transaction_id FROM pg_temp.recipe_saves_by_role_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: not the transaction the preflight ran in';
  END IF;
  FOR v IN SELECT x.*, CASE x.tbl WHEN 'blend_recipes' THEN '(( SELECT is_admin() AS is_admin) OR (( SELECT is_sales_rep() AS is_sales_rep) AND (created_by = ( SELECT auth.uid() AS uid))))'
        ELSE '(( SELECT is_admin() AS is_admin) OR (( SELECT is_sales_rep() AS is_sales_rep) AND (EXISTS ( SELECT 1 FROM blend_recipes br WHERE ((br.id = blend_recipe_items.recipe_id) AND (br.created_by = ( SELECT auth.uid() AS uid)))))))' END AS rule
      FROM (VALUES ('blend_recipes', 'insert'), ('blend_recipes', 'update'),
        ('blend_recipe_items', 'insert'), ('blend_recipe_items', 'update'), ('blend_recipe_items', 'delete')) x(tbl, op) LOOP
    IF (SELECT count(*) FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = v.tbl AND cmd IN (upper(v.op), 'ALL')) <> 1
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies
            WHERE schemaname = 'public' AND tablename = v.tbl AND policyname = v.tbl || '_' || v.op AND cmd = upper(v.op)
              AND permissive = 'PERMISSIVE' AND roles = ARRAY['public']::name[]
              AND regexp_replace(CASE v.op WHEN 'insert' THEN with_check ELSE qual END, '\s+', ' ', 'g') = v.rule
              AND CASE v.op WHEN 'insert' THEN qual ELSE with_check END IS NULL) THEN
      RAISE EXCEPTION 'POSTFLIGHT_FAIL: expected one admin-or-creating-rep % rule on %', v.op, v.tbl;
    END IF;
  END LOOP;
  RAISE NOTICE 'POSTFLIGHT_OK';
END
$postflight$;
