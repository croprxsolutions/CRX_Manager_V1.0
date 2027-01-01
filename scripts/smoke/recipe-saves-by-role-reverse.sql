-- Reverse of 20270505050000_recipe_saves_by_role.sql, for the proof's throwaway database. A correction on live goes
-- forward instead and keeps the role test.
SET LOCAL lock_timeout = '1s';
-- The checks compare rule text, which names functions as this path sees them.
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE recipe_saves_by_role_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $reverse$
BEGIN
  IF current_setting('crx.proof_database', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'REVERSE_FAIL: for the proof database only';
  END IF;
  IF to_regclass('pg_temp.recipe_saves_by_role_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'REVERSE_FAIL: run this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.recipe_saves_by_role_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'REVERSE_FAIL: run this file as one transaction';
  END IF;
  LOCK TABLE public.blend_recipes, public.blend_recipe_items IN ACCESS EXCLUSIVE MODE;
  IF (SELECT count(*) FROM pg_catalog.pg_policies
       WHERE schemaname = 'public'
         AND policyname IN ('blend_recipes_insert', 'blend_recipes_update',
                            'blend_recipe_items_insert', 'blend_recipe_items_update', 'blend_recipe_items_delete')
         AND CASE cmd WHEN 'INSERT' THEN qual ELSE with_check END IS NULL
         AND regexp_replace(CASE cmd WHEN 'INSERT' THEN with_check ELSE qual END, '\s+', ' ', 'g') = CASE tablename
           WHEN 'blend_recipes' THEN '(( SELECT is_admin() AS is_admin) OR (( SELECT is_sales_rep() AS is_sales_rep) AND (created_by = ( SELECT auth.uid() AS uid))))'
           ELSE '(( SELECT is_admin() AS is_admin) OR (( SELECT is_sales_rep() AS is_sales_rep) AND (EXISTS ( SELECT 1 FROM blend_recipes br WHERE ((br.id = blend_recipe_items.recipe_id) AND (br.created_by = ( SELECT auth.uid() AS uid)))))))' END) <> 5 THEN
    RAISE EXCEPTION 'REVERSE_FAIL: the recipe write rules are not the 20270505050000 rules';
  END IF;
  -- Inside this block, so a refusal above covers it.
  ALTER POLICY blend_recipes_insert ON public.blend_recipes
    WITH CHECK (public.is_admin() OR created_by = (SELECT auth.uid()));
  ALTER POLICY blend_recipes_update ON public.blend_recipes
    USING (public.is_admin() OR created_by = (SELECT auth.uid()));
  ALTER POLICY blend_recipe_items_insert ON public.blend_recipe_items
    WITH CHECK (public.is_admin() OR EXISTS (
      SELECT 1 FROM public.blend_recipes br WHERE br.id = blend_recipe_items.recipe_id AND br.created_by = (SELECT auth.uid())));
  ALTER POLICY blend_recipe_items_update ON public.blend_recipe_items
    USING (public.is_admin() OR EXISTS (
      SELECT 1 FROM public.blend_recipes br WHERE br.id = blend_recipe_items.recipe_id AND br.created_by = (SELECT auth.uid())));
  ALTER POLICY blend_recipe_items_delete ON public.blend_recipe_items
    USING (public.is_admin() OR EXISTS (
      SELECT 1 FROM public.blend_recipes br WHERE br.id = blend_recipe_items.recipe_id AND br.created_by = (SELECT auth.uid())));
END
$reverse$;

DO $reverse_postflight$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_policies
       WHERE schemaname = 'public'
         AND policyname IN ('blend_recipes_insert', 'blend_recipes_update',
                            'blend_recipe_items_insert', 'blend_recipe_items_update', 'blend_recipe_items_delete')
         AND CASE cmd WHEN 'INSERT' THEN qual ELSE with_check END IS NULL
         AND regexp_replace(CASE cmd WHEN 'INSERT' THEN with_check ELSE qual END, '\s+', ' ', 'g') = CASE tablename
           WHEN 'blend_recipes' THEN '(is_admin() OR (created_by = ( SELECT auth.uid() AS uid)))'
           ELSE '(is_admin() OR (EXISTS ( SELECT 1 FROM blend_recipes br WHERE ((br.id = blend_recipe_items.recipe_id) AND (br.created_by = ( SELECT auth.uid() AS uid))))))' END) <> 5 THEN
    RAISE EXCEPTION 'REVERSE_FAIL: the earlier recipe write rules did not come back';
  END IF;
  RAISE NOTICE 'REVERSE_OK';
END
$reverse_postflight$;
