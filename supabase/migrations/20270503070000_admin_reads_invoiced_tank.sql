-- An admin can open a tank on an invoiced field job, so it can be corrected (#3941).
-- Contract: docs/plans/2026-12-24-field-closed-job-fixes-CONTRACT.md.
--
-- correct_field_load (20270502010000) already lets an admin correct such a tank while a correction is open on the job. The
-- tablet reads the tank through get_field_load first, which refused every invoiced job. This re-emits get_field_load from its
-- only definition (20270413210000, body pinned below): an active admin now gets the tank; everyone else gets the same
-- refusals as before, in the same order. Read only. Owner, settings and grants are unchanged. No row, schema or money change.
--
-- ROLLBACK: put the 20270413210000 body of get_field_load back. No data depends on this file.

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'get_field_load') <> 1
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_field_load(uuid)'))
          IS DISTINCT FROM '3449c4c05410e59dbeb0a38b3793de2a' THEN
    RAISE EXCEPTION 'INVOICED_TANK_READ_PREFLIGHT: get_field_load is not the reviewed 20270413210000 body (or this file is already applied)';
  END IF;
  PERFORM set_config('crx.invoiced_tank_read_meta', (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.get_field_load(uuid)'::regprocedure), true);
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.get_field_load(p_load_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_confirmed_by uuid;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false))
           OR p.role = 'applicator')) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  SELECT l.confirmed_by INTO v_confirmed_by FROM public.field_loads l WHERE l.id = p_load_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
  IF NOT (public.is_admin() OR public.is_sales_rep()) AND v_confirmed_by IS DISTINCT FROM v_actor
     AND NOT EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
                      WHERE lj.load_id = p_load_id AND j.deleted_at IS NULL
                        AND j.invoice_id IS NULL AND j.status IN ('scheduled','in_progress') AND j.stock_path = 'batch')
     AND NOT EXISTS (SELECT 1 FROM public.field_load_jobs lj
                      WHERE lj.load_id = p_load_id
                        AND (public._is_job_applicator(lj.job_id) OR public._is_dispatched_to_me(lj.job_id))) THEN
    RAISE EXCEPTION 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE';
  END IF;
  -- An admin reads it: correct_field_load lets an admin, and only an admin, correct a tank on an invoiced job (#3941).
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active AND p.role = 'admin')
     AND EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
              WHERE lj.load_id = p_load_id AND (j.invoice_id IS NOT NULL OR j.status = 'invoiced')) THEN
    RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED';
  END IF;
  RETURN public._field_load_public_json(p_load_id);
END;
$function$;

-- caller-analysis: get_field_load :: the mixer tablet, the applicator phone and the office job page call it signed in; EXECUTE is unchanged (these statements repeat 20270413210000)
REVOKE ALL ON FUNCTION public.get_field_load(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_field_load(uuid) TO authenticated;

DO $postflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public.get_field_load(uuid)'::regprocedure)
       IS DISTINCT FROM '4d4bb79c077eea0bcf377ccb7b8d317e'
     OR (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.get_field_load(uuid)'::regprocedure) IS DISTINCT FROM current_setting('crx.invoiced_tank_read_meta', true) THEN
    RAISE EXCEPTION 'INVOICED_TANK_READ_POSTFLIGHT: get_field_load body, owner, settings or grants are not as reviewed';
  END IF;
  IF has_function_privilege('anon', 'public.get_field_load(uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.get_field_load(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_field_load(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'INVOICED_TANK_READ_POSTFLIGHT: get_field_load grants are not as reviewed';
  END IF;
END;
$postflight$;
