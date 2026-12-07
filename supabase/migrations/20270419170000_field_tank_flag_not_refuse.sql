-- 20270418040000: Field 2.2 tank check flags a mismatch instead of refusing crew work.
-- Contract: docs/plans/2026-12-06-field-tank-check-flag-not-refuse-CONTRACT.md (Mason 2026-12-06: "we need to not refuse
-- any work ... or offer 10% just incase"; gallons-used base "Yes, gallons used"; office accepts before close; closed jobs flag).
-- ROLLBACK: scripts/smoke/field-tank-flag-not-refuse-reverse.sql restores the 20270417120000 tank-check helpers and
-- drops the new table and RPCs. Saves made while this was live stay saved; accepted-mismatch history is kept in the dropped table's backup only if it is exported first.
-- actor-binding-check: exempt (no p_actor parameter; every function binds auth.uid())

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF to_regprocedure('public._field_work_load_overdrawn(uuid)') IS NULL
     OR to_regprocedure('public._field_work_filed_tank_overdrawn(uuid[])') IS NULL THEN
    RAISE EXCEPTION 'FIELD_TANK_FLAG_PREFLIGHT: apply slice 2.2 (20270417120000) first';
  END IF;
  IF to_regclass('public.field_tank_mismatch_acceptances') IS NOT NULL
     OR to_regprocedure('public.accept_field_tank_mismatch(uuid,uuid,text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_TANK_FLAG_PREFLIGHT: this migration was already applied';
  END IF;
END
$preflight$;

-- The office's "I reviewed this tank and accept the mismatch" record. One row per job, tank and exact tank state.
CREATE TABLE public.field_tank_mismatch_acceptances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
  load_id uuid NOT NULL REFERENCES public.field_loads(id) ON DELETE RESTRICT,
  state_hash text NOT NULL CHECK (length(state_hash) > 0),
  used_gallons numeric NOT NULL,
  sprayed_gallons numeric NOT NULL,
  unrated boolean NOT NULL,
  accepted_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, load_id, state_hash)
);
CREATE INDEX field_tank_mismatch_acceptances_load_idx ON public.field_tank_mismatch_acceptances(load_id);
CREATE INDEX field_tank_mismatch_acceptances_accepted_by_idx ON public.field_tank_mismatch_acceptances(accepted_by);
ALTER TABLE public.field_tank_mismatch_acceptances ENABLE ROW LEVEL SECURITY;
CREATE POLICY field_tank_mismatch_acceptances_office_select ON public.field_tank_mismatch_acceptances
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))));
REVOKE ALL ON TABLE public.field_tank_mismatch_acceptances FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.field_tank_mismatch_acceptances TO authenticated;
CREATE TRIGGER set_field_tank_mismatch_acceptances_updated_at BEFORE UPDATE ON public.field_tank_mismatch_acceptances
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

-- One tank per row for a job: the tanks its active passes sprayed plus every tank upstream in their carry chains (the
-- same scope the 120000 close test used). used = gallons that left the tank (held less leftover); sprayed = acres x
-- carrier rate over every job's active passes on it. A tank is a mismatch when known spray is more than 10% over used
-- (Mason 2026-12-06), or any active pass on it has no carrier rate so its use is unknown, or its leftover is more than it held (used below zero: gallons that cannot exist). state_hash identifies the
-- exact inputs (never row ids), so an acceptance only counts for the state the office saw.
CREATE FUNCTION public._field_work_tank_state(p_job_id uuid)
RETURNS TABLE(load_id uuid, held_gallons numeric, carried_in_gallons numeric, leftover_gallons numeric, used_gallons numeric,
  sprayed_gallons numeric, unrated boolean, state_hash text, mismatch boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH RECURSIVE tanks AS (
    SELECT s.load_id AS id FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
     WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
    UNION
    SELECT l.carried_in_from_load_id FROM public.field_loads l JOIN tanks t ON t.id=l.id
     WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0
  ), used AS (
    SELECT s2.load_id AS id, bool_or(COALESCE(r2.carrier_rate_gpa,0)<=0) AS unrated,
           COALESCE(sum(s2.applied_acres*r2.carrier_rate_gpa) FILTER (WHERE r2.carrier_rate_gpa>0),0) AS sprayed,
           string_agg(trim_scale(s2.applied_acres)::text||'@'||COALESCE(trim_scale(r2.carrier_rate_gpa)::text,'null'),',' ORDER BY s2.applied_acres,r2.carrier_rate_gpa) AS sig
      FROM public.job_applied_record_segments s2 JOIN public.job_applied_record_fields f2 ON f2.id=s2.record_field_id
      JOIN public.job_applied_records r2 ON r2.id=f2.application_record_id
     WHERE s2.load_id IN (SELECT id FROM tanks) AND r2.review_decision IS DISTINCT FROM 'removed' AND s2.applied_acres>0
     GROUP BY s2.load_id
  ), calc AS (
    SELECT l.id, l.finished_gallons+l.carried_in_gallons AS held, l.carried_in_gallons AS carried, l.leftover_gallons AS leftover,
           l.finished_gallons+l.carried_in_gallons-COALESCE(l.leftover_gallons,0) AS used_g,
           COALESCE(u.sprayed,0) AS sprayed_g, COALESCE(u.unrated,false) AS unrated_g,
           md5(concat_ws('|',trim_scale(l.finished_gallons)::text,trim_scale(l.carried_in_gallons)::text,COALESCE(l.carried_in_from_load_id::text,'-'),
             COALESCE(trim_scale(l.leftover_gallons)::text,'-'),COALESCE(u.sig,'-'))) AS h
      FROM public.field_loads l LEFT JOIN used u ON u.id=l.id WHERE l.id IN (SELECT id FROM tanks)
  )
  SELECT c.id,c.held,c.carried,c.leftover,c.used_g,c.sprayed_g,c.unrated_g,c.h,
         (c.unrated_g OR c.used_g<0 OR (c.sprayed_g>0 AND c.sprayed_g>c.used_g*1.10))
    FROM calc c
$function$;
REVOKE ALL ON FUNCTION public._field_work_tank_state(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Same name and signature as 120000, so close_field_job and get_field_job_work keep working unchanged:
-- "this job has a tank mismatch the office has not accepted".
CREATE OR REPLACE FUNCTION public._field_work_load_overdrawn(p_job_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS(SELECT 1 FROM public._field_work_tank_state(p_job_id) t WHERE t.mismatch
    AND NOT EXISTS(SELECT 1 FROM public.field_tank_mismatch_acceptances a
      WHERE a.job_id=p_job_id AND a.load_id=t.load_id AND a.state_hash=t.state_hash))
$function$;

-- Crew saves and office restores no longer refuse over the tank check (Mason 2026-12-06). save_field_work_pass and
-- review_field_work_pass still call this helper (#3145 re-emits both, so they are not touched here); it now never reports
-- a tank, so neither can raise FIELD_LOAD_FILED_TANK_OVERDRAWN. A closed job's tank is flagged by the reader below instead.
CREATE OR REPLACE FUNCTION public._field_work_filed_tank_overdrawn(p_load_ids uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$ SELECT false $function$;

CREATE FUNCTION public.get_field_job_tank_flags(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in to view tank flags.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can view tank flags.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('load_id',t.load_id,'held_gallons',t.held_gallons,'carried_in_gallons',t.carried_in_gallons,
      'leftover_gallons',t.leftover_gallons,'used_gallons',t.used_gallons,'sprayed_gallons',t.sprayed_gallons,
      'percent_over',CASE WHEN t.used_gallons>0 THEN round((t.sprayed_gallons/t.used_gallons-1)*100,1) END,
      'unrated',t.unrated,'state_hash',t.state_hash,'confirmed_at',l.confirmed_at,'vehicle_id',l.vehicle_id,
      'accepted',a.id IS NOT NULL,'accepted_by',a.accepted_by,'accepted_at',a.accepted_at)
      ORDER BY l.confirmed_at,t.load_id),'[]'::jsonb) INTO v_result
    FROM public._field_work_tank_state(p_job_id) t JOIN public.field_loads l ON l.id=t.load_id
    LEFT JOIN public.field_tank_mismatch_acceptances a ON a.job_id=p_job_id AND a.load_id=t.load_id AND a.state_hash=t.state_hash
   WHERE t.mismatch;
  RETURN v_result;
END;
$function$;

CREATE FUNCTION public.accept_field_tank_mismatch(p_job_id uuid, p_load_id uuid, p_state_hash text, p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb; v_t record; v_a public.field_tank_mismatch_acceptances%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before accepting a tank mismatch.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can accept a tank mismatch.'; END IF;
  -- Sol r2 HIGH: accepting clears a close gate on any job, so it is admin-only (closing stays an office action).
  IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active AND p.role='admin') THEN RAISE EXCEPTION 'FIELD_TANK_ADMIN_ONLY: Only an admin can accept a tank mismatch.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF p_load_id IS NULL OR NULLIF(btrim(p_state_hash),'') IS NULL THEN RAISE EXCEPTION 'FIELD_TANK_STATE_CHANGED: Reload the job and review the tank again.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id,'load_id',p_load_id,'state_hash',p_state_hash));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'accept_field_tank_mismatch',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=p_job_id FOR NO KEY UPDATE;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'accept_field_tank_mismatch',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active AND p.role='admin') THEN RAISE EXCEPTION 'FIELD_TANK_ADMIN_ONLY: Only an admin can accept a tank mismatch.'; END IF;
  -- Lock the job's tanks in id order (as close does), then read the state: it is what the office is accepting.
  PERFORM l.id FROM public.field_loads l WHERE l.id IN (SELECT load_id FROM public._field_work_tank_state(p_job_id)) ORDER BY l.id FOR UPDATE;
  -- Access can be revoked while waiting on the locks above: check again now that they are held.
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active AND p.role='admin') THEN RAISE EXCEPTION 'FIELD_TANK_ADMIN_ONLY: Only an admin can accept a tank mismatch.'; END IF;
  SELECT * INTO v_t FROM public._field_work_tank_state(p_job_id) t WHERE t.load_id=p_load_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_TANK_NOT_ON_JOB: This tank is not part of this job.'; END IF;
  IF v_t.state_hash IS DISTINCT FROM p_state_hash THEN
    RAISE EXCEPTION 'FIELD_TANK_STATE_CHANGED: This tank changed after you opened it. Reload the job and review it again.';
  END IF;
  IF NOT v_t.mismatch THEN RAISE EXCEPTION 'FIELD_TANK_NOTHING_TO_ACCEPT: This tank no longer has a mismatch.'; END IF;
  INSERT INTO public.field_tank_mismatch_acceptances(job_id,load_id,state_hash,used_gallons,sprayed_gallons,unrated,accepted_by)
    VALUES(p_job_id,p_load_id,p_state_hash,v_t.used_gallons,v_t.sprayed_gallons,v_t.unrated,v_actor)
    ON CONFLICT (job_id,load_id,state_hash) DO NOTHING;
  SELECT * INTO v_a FROM public.field_tank_mismatch_acceptances WHERE job_id=p_job_id AND load_id=p_load_id AND state_hash=p_state_hash;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'load_id',p_load_id,'state_hash',p_state_hash,
    'accepted_by',v_a.accepted_by,'accepted_at',v_a.accepted_at);
  PERFORM public.save_idempotency(p_idempotency_key,'accept_field_tank_mismatch',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'accept_field_tank_mismatch',v_fp);
  -- A retry after the shared receipt expires lands on the same (job, tank, state) row above and returns it unchanged.
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_field_job_tank_flags(uuid) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.accept_field_tank_mismatch(uuid,uuid,text,text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_field_job_tank_flags(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accept_field_tank_mismatch(uuid,uuid,text,text) TO authenticated;

DO $postflight$
BEGIN
  IF to_regprocedure('public.accept_field_tank_mismatch(uuid,uuid,text,text)') IS NULL
     OR to_regprocedure('public.get_field_job_tank_flags(uuid)') IS NULL
     OR to_regprocedure('public._field_work_tank_state(uuid)') IS NULL
     OR public._field_work_filed_tank_overdrawn(ARRAY[]::uuid[]) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'FIELD_TANK_FLAG_POSTFLIGHT: expected objects are not as designed';
  END IF;
END
$postflight$;
