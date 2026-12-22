-- #3540: staffing changes made outside the Dispatch Board now advance the job version, so a phone completion
-- form opened before the change is refused (JOB_CHANGED_SINCE_LOADED, #3271) and reloads before any acres,
-- stock or billing are recorded. Two paths change dispatch rows without touching the job they sit on:
--   * deleting a crew cascades away its dispatch rows (job_location_dispatches.crew_id ON DELETE CASCADE);
--   * re-activating an applicator re-adds dispatch rows for their open jobs (KI-28 trigger).
-- This file advances only open jobs (scheduled / in_progress, not deleted) that really lose or gain a current
-- ('dispatched') row. A job whose own ground_crew_id is the deleted crew already advances through that foreign key. The bump is a plain updated_at update: it changes no applicator,
-- status, stock path or dispatch row, so no other job trigger acts on it.
-- Contract: docs/plans/2026-12-21-dispatch-db-fixes-CONTRACT.md part B.
-- caller-analysis: _sync_job_location_dispatch_on_applicator_qualify :: trigger-only; same rows inserted, jobs now locked in id order and bumped only when a row was added.
-- caller-analysis: _advance_jobs_on_crew_delete :: new trigger-only function; no RPC caller.
-- CONCURRENCY: the crew-delete trigger runs while the DELETE holds the crew row, then locks the affected jobs in
-- id order. Every dispatch route also locks its crews before jobs (20270429200100), so the two take turns. A job save
-- holds the job and then takes the crew it names, so it can still deadlock with a delete of that crew. PostgreSQL then aborts one whole transaction (nothing half-written) and the user retries. Same class as
-- the existing activation vs. assignment case (20261215100000 header).
-- ROLLBACK: scripts/smoke/staffing-changes-job-version-reverse.sql, shipped as a reviewed forward migration: drops the
-- crew-delete trigger and its function and restores the activation body from 20261215100000. Changes no rows.
SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF md5(replace((SELECT prosrc FROM pg_catalog.pg_proc
                   WHERE oid = to_regprocedure('public._sync_job_location_dispatch_on_applicator_qualify()')), chr(13), ''))
     IS DISTINCT FROM '1b57cf58088b249af7508883bdc8ea22' THEN
    RAISE EXCEPTION 'STAFFING_VERSION_PREFLIGHT: the reviewed activation trigger body changed; reconcile before applying #3540';
  END IF;
  IF to_regprocedure('public._advance_jobs_on_crew_delete()') IS NOT NULL THEN
    RAISE EXCEPTION 'STAFFING_VERSION_PREFLIGHT: _advance_jobs_on_crew_delete already exists';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint c
     WHERE c.conrelid = 'public.job_location_dispatches'::regclass AND c.contype = 'f'
       AND c.confrelid = 'public.ground_crews'::regclass AND c.confdeltype = 'c'
  ) THEN
    RAISE EXCEPTION 'STAFFING_VERSION_PREFLIGHT: job_location_dispatches.crew_id no longer cascades; recheck #3540';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public._sync_job_location_dispatch_on_applicator_qualify() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
BEGIN
  -- Lock the person's open jobs first, in their own statement and in id order; the INSERT below then reads
  -- their locations from a fresh snapshot (see CONCURRENCY in 20261215100000).
  PERFORM 1
    FROM jobs j
   WHERE j.applicator_id = NEW.id
     AND j.status IN ('scheduled', 'in_progress')
     AND j.deleted_at IS NULL
   ORDER BY j.id
     FOR UPDATE;

  WITH added AS (
    INSERT INTO job_location_dispatches
      (job_field_id, job_id, applicator_id, crew_id, dispatched_at, dispatch_status, dispatched_by)
    SELECT jf.id, j.id, NEW.id, NULL, now(), 'dispatched', COALESCE(auth.uid(), j.updated_by, j.created_by)
      FROM jobs j
      JOIN job_fields jf ON jf.job_id = j.id
     WHERE j.applicator_id = NEW.id
       AND j.status IN ('scheduled', 'in_progress')
       AND j.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM job_location_dispatches d WHERE d.job_field_id = jf.id)
    ON CONFLICT (job_field_id) DO NOTHING
    RETURNING job_id
  )
  -- #3540: an open phone form for a job that just gained locations must reload.
  UPDATE jobs SET updated_at = now() WHERE id IN (SELECT job_id FROM added);

  RETURN NEW;
END;
$function$;

CREATE FUNCTION public._advance_jobs_on_crew_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
BEGIN
  -- Lock the open jobs this crew is dispatched on, in id order, before the cascade removes the rows.
  PERFORM 1
    FROM jobs j
   WHERE j.status IN ('scheduled', 'in_progress')
     AND j.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM job_location_dispatches d
                  WHERE d.job_id = j.id AND d.crew_id = OLD.id AND d.dispatch_status = 'dispatched')
   ORDER BY j.id
     FOR UPDATE;

  -- Re-read after the locks: only jobs that still hold a current row for this crew lose staffing.
  UPDATE jobs j SET updated_at = now()
   WHERE j.status IN ('scheduled', 'in_progress')
     AND j.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM job_location_dispatches d
                  WHERE d.job_id = j.id AND d.crew_id = OLD.id AND d.dispatch_status = 'dispatched');

  RETURN OLD;
END;
$function$;

ALTER FUNCTION public._advance_jobs_on_crew_delete() OWNER TO postgres;
-- Trigger-only function (no .rpc() caller); triggers fire regardless of EXECUTE grants.
REVOKE ALL ON FUNCTION public._advance_jobs_on_crew_delete() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_advance_jobs_on_crew_delete
  BEFORE DELETE ON public.ground_crews
  FOR EACH ROW
  EXECUTE FUNCTION public._advance_jobs_on_crew_delete();

DO $postflight$
BEGIN
  IF has_function_privilege('authenticated', 'public._advance_jobs_on_crew_delete()', 'EXECUTE')
     OR has_function_privilege('anon', 'public._advance_jobs_on_crew_delete()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._sync_job_location_dispatch_on_applicator_qualify()', 'EXECUTE') THEN
    RAISE EXCEPTION 'STAFFING_VERSION_GRANT_MISMATCH';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_advance_jobs_on_crew_delete'
                   AND tgrelid = 'public.ground_crews'::regclass AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'STAFFING_VERSION_POSTFLIGHT: crew-delete trigger missing';
  END IF;
END
$postflight$;
