-- Behavior rollback for 20270416030000_field_work_entries.sql.
-- This only stops creation of new batch-path jobs. It retains the work-entry schema,
-- RPCs, status guards, and close path so already-created batch jobs can finish safely.
-- Do not drop these objects after any batch job exists; finish and close those jobs first.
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
    RAISE EXCEPTION 'FIELD_WORK_ENTRIES_ROLLBACK_FAILED: new batch job creation is not disabled';
  END IF;
END
$rollback_check$;

COMMIT;
