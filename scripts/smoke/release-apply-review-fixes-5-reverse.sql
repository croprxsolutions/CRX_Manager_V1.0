-- Reverse of 20270429120000_release_apply_review_fixes_5: restores the stock-path guard body from 20270413210000 and its
-- trigger as created there (BEFORE INSERT OR UPDATE OF stock_path), and drops the activity_feed override-text trigger and
-- its function. Override entries already rewritten to the generic text keep it (the old text named the earlier receipt).
-- It also removes the migration's ledger row, so the next deploy applies 20270429120000 again instead of skipping it.
-- Run in one transaction (psql -1) as postgres, only while the preflight matches; it refuses to run in autocommit.
SET LOCAL lock_timeout = '5s';
CREATE TEMP TABLE release_apply_review_fixes_5_reverse_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  -- Two steps: in autocommit the temp table is already gone, and a query naming it would fail before the clear refusal.
  IF to_regclass('pg_temp.release_apply_review_fixes_5_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_5_REVERSE_PREFLIGHT: run as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.release_apply_review_fixes_5_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_5_REVERSE_PREFLIGHT: run as one transaction';
  END IF;
  IF (SELECT count(*) FROM (VALUES
        ('public._assign_and_lock_job_stock_path()', '8551e04e2a7b61bff5b77fa22602c655'),
        ('public._activity_duplicate_override_generic_text()', '3f0b4878062d77746f55ebb098e66789')) AS e(sig, body_md5)
        JOIN pg_proc p ON p.oid = to_regprocedure(e.sig) AND md5(replace(p.prosrc, chr(13), '')) = e.body_md5) <> 2 THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_5_REVERSE_PREFLIGHT: 20270429120000 is not in place as applied';
  END IF;
END;
$preflight$;

DROP TRIGGER a0_duplicate_override_generic_text ON public.activity_feed;
DROP FUNCTION public._activity_duplicate_override_generic_text();

CREATE OR REPLACE FUNCTION public._assign_and_lock_job_stock_path()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.stock_path := public._field_batch_stock_path();
    IF NEW.stock_path = 'batch' AND NEW.status NOT IN ('scheduled', 'in_progress') THEN
      RAISE EXCEPTION 'BATCH_JOB_MUST_BE_BORN_OPEN: a batch-path job must start scheduled or in progress';
    END IF;
  ELSIF NEW.stock_path IS DISTINCT FROM OLD.stock_path THEN
    RAISE EXCEPTION 'JOB_STOCK_PATH_IMMUTABLE: a job stock path cannot be changed';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._assign_and_lock_job_stock_path() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER a0_assign_and_lock_job_stock_path ON public.jobs;
CREATE TRIGGER a0_assign_and_lock_job_stock_path
  BEFORE INSERT OR UPDATE OF stock_path ON public.jobs
  FOR EACH ROW EXECUTE FUNCTION public._assign_and_lock_job_stock_path();

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20270429120000';

DO $postflight$
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public._assign_and_lock_job_stock_path()'::regprocedure)
       IS DISTINCT FROM 'b683f6324edb48c0d4403c8dea2926a0'
     OR to_regprocedure('public._activity_duplicate_override_generic_text()') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.activity_feed'::regclass AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.jobs'::regclass AND t.tgname = 'a0_assign_and_lock_job_stock_path'
                      AND t.tgtype = 23 AND (SELECT array_agg(a.attname::text) FROM pg_attribute a
                        WHERE a.attrelid = t.tgrelid AND a.attnum = ANY (t.tgattr::int2[])) = ARRAY['stock_path']) THEN
    RAISE EXCEPTION 'RELEASE_APPLY_REVIEW_5_REVERSE_POSTFLIGHT: the earlier state was not restored';
  END IF;
END;
$postflight$;
