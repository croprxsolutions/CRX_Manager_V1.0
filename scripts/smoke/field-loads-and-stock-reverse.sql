-- Behavior rollback for 20270405120000_field_loads_and_stock.sql.
-- This only stops new jobs from entering the batch path. It deliberately retains the load schema,
-- immutable stock_path, completion guards and stock skips so existing batch jobs cannot be charged
-- at completion if this behavior is rolled back. Dropping those objects is unsupported once any
-- batch job exists; use a separately reviewed migration only after every batch job has drained.
-- Do not run against a remote database as part of the local proof harness.
BEGIN;
SET LOCAL lock_timeout = '5s';

UPDATE public.app_settings
   SET setting_value = 'false'
 WHERE setting_key = 'field_batch_stock_enabled';

DO $rollback_check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.app_settings
                  WHERE setting_key = 'field_batch_stock_enabled' AND setting_value = 'false') THEN
    RAISE EXCEPTION 'FIELD_LOADS_ROLLBACK_FAILED: new batch job creation is not disabled';
  END IF;
END
$rollback_check$;

COMMIT;
