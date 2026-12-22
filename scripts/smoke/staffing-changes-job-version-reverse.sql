-- Rollback for 20270429200200_staffing_changes_advance_job_version. Run as ONE transaction (psql -1).
-- Removes the crew-delete trigger and its function and restores the 20261215100000 activation body exactly (md5
-- checked at the end), so staffing changes stop refreshing open completion forms. Changes no rows.
SET LOCAL lock_timeout = '5s';

DO $pre$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (VALUES
        ('public._sync_job_location_dispatch_on_applicator_qualify()', '09c1925f6100d6a1c804e7f1f74fddcb'),
        ('public._advance_jobs_on_crew_delete()', '5f6e33d1632b077919c949ee66196faf')
      ) AS e(signature, body_md5)
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(e.signature)
     WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM e.body_md5
  ) THEN
    RAISE EXCEPTION 'STAFFING_VERSION_REVERSE: the migration is not in place, already rolled back, or changed since';
  END IF;
END
$pre$;

DROP TRIGGER trg_advance_jobs_on_crew_delete ON public.ground_crews;
DROP FUNCTION public._advance_jobs_on_crew_delete();

CREATE OR REPLACE FUNCTION public._sync_job_location_dispatch_on_applicator_qualify()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Lock the person's open jobs first, in their own statement; the INSERT below then reads their locations
  -- from a fresh snapshot (see CONCURRENCY in the header).
  PERFORM 1
    FROM jobs j
   WHERE j.applicator_id = NEW.id
     AND j.status IN ('scheduled', 'in_progress')
     AND j.deleted_at IS NULL
     FOR UPDATE;

  INSERT INTO job_location_dispatches
    (job_field_id, job_id, applicator_id, crew_id, dispatched_at, dispatch_status, dispatched_by)
  SELECT jf.id, j.id, NEW.id, NULL, now(), 'dispatched', COALESCE(auth.uid(), j.updated_by, j.created_by)
    FROM jobs j
    JOIN job_fields jf ON jf.job_id = j.id
   WHERE j.applicator_id = NEW.id
     AND j.status IN ('scheduled', 'in_progress')
     AND j.deleted_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM job_location_dispatches d WHERE d.job_field_id = jf.id)
  ON CONFLICT (job_field_id) DO NOTHING;

  RETURN NEW;
END;
$function$;

DO $post$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (VALUES
        ('public._sync_job_location_dispatch_on_applicator_qualify()', '1b57cf58088b249af7508883bdc8ea22')
      ) AS e(signature, body_md5)
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(e.signature)
     WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM e.body_md5
  ) THEN
    RAISE EXCEPTION 'STAFFING_VERSION_REVERSE: the restored body does not match';
  END IF;
END
$post$;
