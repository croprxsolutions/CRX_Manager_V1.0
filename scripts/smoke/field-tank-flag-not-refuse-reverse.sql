-- Reverse of 20270419170000_field_tank_flag_not_refuse.sql: restores the 20270417120000 tank-check helpers (crew saves and office
-- restores refuse again; close refuses any tank over 105%) and drops the accept table and RPCs.
-- Saves made while the flag version was live stay saved and may now be refused on their next edit.
-- Export public.field_tank_mismatch_acceptances first if its history matters; this drops it.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE OR REPLACE FUNCTION public._field_work_load_overdrawn(p_job_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH RECURSIVE tanks AS (
    SELECT s.load_id AS id FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
     WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
    UNION
    SELECT l.carried_in_from_load_id FROM public.field_loads l JOIN tanks t ON t.id=l.id
     WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0
  ), used AS (
    SELECT s2.load_id,bool_or(COALESCE(r2.carrier_rate_gpa,0)<=0) AS unrated,sum(s2.applied_acres*r2.carrier_rate_gpa) AS sprayed
      FROM public.job_applied_record_segments s2 JOIN public.job_applied_record_fields f2 ON f2.id=s2.record_field_id
      JOIN public.job_applied_records r2 ON r2.id=f2.application_record_id
     WHERE s2.load_id IN (SELECT id FROM tanks) AND r2.review_decision IS DISTINCT FROM 'removed' AND s2.applied_acres>0
     GROUP BY s2.load_id
  )
  SELECT EXISTS(SELECT 1 FROM public.field_loads l LEFT JOIN used u ON u.load_id=l.id
    WHERE l.id IN (SELECT id FROM tanks)
      -- Taha review MED 1 (Mason "Up to 5%"): calibration drift up to 5% over what the tank held is accepted.
      AND (COALESCE(u.unrated,false) OR COALESCE(l.leftover_gallons,0)+COALESCE(u.sprayed,0) > (l.finished_gallons+l.carried_in_gallons)*1.05))
$function$;
CREATE OR REPLACE FUNCTION public._field_work_filed_tank_overdrawn(p_load_ids uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH RECURSIVE down AS (
    SELECT l.id AS root,l.id FROM public.field_loads l WHERE l.id=ANY(p_load_ids)
    UNION
    SELECT d.root,l.id FROM public.field_loads l JOIN down d ON l.carried_in_from_load_id=d.id AND l.carried_in_gallons>0
  ), filed AS (
    SELECT DISTINCT d.root AS id FROM down d JOIN public.field_load_jobs lj ON lj.load_id=d.id
      -- Astra r2: a job ended unsprayed filed no doses from the tank, so it does not hold it.
      JOIN public.jobs j ON j.id=lj.job_id WHERE j.status IN ('completed','invoiced') AND j.field_ended_unsprayed_at IS NULL
  ), used AS (
    SELECT s.load_id,bool_or(COALESCE(r.carrier_rate_gpa,0)<=0) AS unrated,sum(s.applied_acres*r.carrier_rate_gpa) AS sprayed
      FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id=s.record_field_id
      JOIN public.job_applied_records r ON r.id=f.application_record_id
     WHERE s.load_id IN (SELECT id FROM filed) AND r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres>0
     GROUP BY s.load_id
  )
  SELECT EXISTS(SELECT 1 FROM public.field_loads l JOIN filed fi ON fi.id=l.id LEFT JOIN used u ON u.load_id=l.id
    WHERE COALESCE(u.unrated,false) OR COALESCE(l.leftover_gallons,0)+COALESCE(u.sprayed,0) > (l.finished_gallons+l.carried_in_gallons)*1.05)
$function$;
DROP FUNCTION public.accept_field_tank_mismatch(uuid,uuid,text,text);
DROP FUNCTION public.get_field_job_tank_flags(uuid);
DROP FUNCTION public._field_work_tank_state(uuid);
DROP TABLE public.field_tank_mismatch_acceptances;
-- Retry receipts for the dropped accept RPC would replay success for an acceptance that no longer exists.
DELETE FROM public.idempotency_keys WHERE operation='accept_field_tank_mismatch';
COMMIT;
