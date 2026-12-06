-- Rollback for 20270417200000_mixable_job_recipe.sql: drops the read-only recipe reader. No data is touched.
DROP FUNCTION IF EXISTS public.get_mixable_job_recipe(uuid);
