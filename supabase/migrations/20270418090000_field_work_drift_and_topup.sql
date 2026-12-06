-- Field 2.2 follow-up (Taha review of #3027, MED 1 and MED 2). Contract:
-- docs/plans/field-application/2026-12-05-field-2.2-taha-meds-CONTRACT.md
-- MED 1: the gallons a tank's passes sprayed may run up to 5% over the gallons the tank actually used (calibration
-- drift) before the overdraw test refuses.
-- MED 2: a yard top-up (an addition before any spraying) no longer blocks close; an addition to a tank already
-- sprayed or carried on, or a pass citing a mix from before an addition, is refused at entry instead.

-- The source revision a later load's carry took, so close can tell an addition before the carry from one after it.
ALTER TABLE public.field_loads ADD COLUMN carried_out_revision_id uuid REFERENCES public.field_load_revisions(id) ON DELETE RESTRICT;
COMMENT ON COLUMN public.field_loads.carried_out_revision_id IS
  'Revision current when a later load took this load''s carry (set by trigger with carried_in_taken_by_load_id). NULL on carries taken before 20270418090000.';

CREATE FUNCTION public._field_load_stamp_carried_out_revision()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  -- confirm_field_load holds this source row FOR UPDATE while it claims the carry, so current_revision_id is the mix taken.
  IF NEW.carried_in_taken_by_load_id IS NOT NULL AND OLD.carried_in_taken_by_load_id IS NULL THEN
    NEW.carried_out_revision_id := NEW.current_revision_id;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_load_stamp_carried_out_revision() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER field_load_stamp_carried_out_revision BEFORE UPDATE OF carried_in_taken_by_load_id ON public.field_loads
  FOR EACH ROW EXECUTE FUNCTION public._field_load_stamp_carried_out_revision();

-- Unchanged from 20270417105000 except the drift allowance.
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
      -- Taha MED 1: sprayed gallons may exceed what the tank used (held less leftover) by 5%; a leftover above the
      -- tank still refuses. The allowance is on used gallons, not the whole tank, so a large leftover cannot hide it.
      AND (COALESCE(u.unrated,false)
           OR COALESCE(u.sprayed,0) > (l.finished_gallons+l.carried_in_gallons-COALESCE(l.leftover_gallons,0))*1.05
           OR COALESCE(l.leftover_gallons,0) > l.finished_gallons+l.carried_in_gallons))
$function$;
REVOKE ALL ON FUNCTION public._field_work_load_overdrawn(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Unchanged from 20270417105000 except the same drift allowance, so a closed job's tank uses the close test.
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
    WHERE COALESCE(u.unrated,false)
       OR COALESCE(u.sprayed,0) > (l.finished_gallons+l.carried_in_gallons-COALESCE(l.leftover_gallons,0))*1.05
       OR COALESCE(l.leftover_gallons,0) > l.finished_gallons+l.carried_in_gallons)
$function$;
REVOKE ALL ON FUNCTION public._field_work_filed_tank_overdrawn(uuid[]) FROM PUBLIC, anon, authenticated, service_role;

-- Taha MED 2: an addition blocks close only when spraying or a carry from that tank came before it: an active pass on
-- the load, or on any tank up its carry chain, cites a revision older than the addition; or the tank's carry was taken
-- at an older revision (or before this migration recorded which). A yard top-up before any spraying is one mix.
CREATE OR REPLACE FUNCTION public._field_work_load_has_add(p_load_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH RECURSIVE chain(load_id, depth) AS (
    SELECT p_load_id, 0
    UNION ALL
    SELECT l.carried_in_from_load_id, chain.depth+1 FROM chain JOIN public.field_loads l ON l.id=chain.load_id
     WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0 AND chain.depth<100
  )
  SELECT EXISTS(SELECT 1 FROM chain JOIN public.field_loads l ON l.id=chain.load_id
      JOIN public.field_load_revisions a ON a.load_id=l.id AND a.kind='add'
    WHERE EXISTS(SELECT 1 FROM public.job_applied_record_segments s
          JOIN public.field_load_revisions sr ON sr.id=s.sprayed_revision_id
          JOIN public.job_applied_record_fields f ON f.id=s.record_field_id
          JOIN public.job_applied_records r ON r.id=f.application_record_id
         WHERE s.load_id=l.id AND sr.revision_number<a.revision_number AND r.review_decision IS DISTINCT FROM 'removed')
       OR (l.carried_in_taken_by_load_id IS NOT NULL AND COALESCE(a.revision_number >
             (SELECT co.revision_number FROM public.field_load_revisions co WHERE co.id=l.carried_out_revision_id), true)))
$function$;
REVOKE ALL ON FUNCTION public._field_work_load_has_add(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Entry guard: no addition to a tank once a pass sprayed it (or a tank downstream), a later
-- load took its carry, or a linked job has an active positive-acre pass not yet attributed to any load.
-- add_to_field_load locks the load's jobs, then _field_load_create_revision the load row FOR UPDATE, before this insert;
-- pass save locks the same jobs and loads, and carry confirm the source load, before writing what this reads.
CREATE FUNCTION public._field_load_refuse_add_after_spray()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  IF EXISTS(SELECT 1 FROM public.field_loads l WHERE l.id=NEW.load_id
      AND (l.work_ever_linked_at IS NOT NULL OR l.carried_in_taken_by_load_id IS NOT NULL))
     OR EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.job_applied_records r ON r.job_id=lj.job_id
        JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
       WHERE lj.load_id=NEW.load_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
         AND NOT EXISTS(SELECT 1 FROM public.job_applied_record_segments s WHERE s.record_field_id=f.id)) THEN
    RAISE EXCEPTION 'FIELD_LOAD_ADD_AFTER_SPRAY: This tank was already sprayed or carried on, so product cannot be added to it. Put the added product on a new load.';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_load_refuse_add_after_spray() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER field_load_refuse_add_after_spray BEFORE INSERT ON public.field_load_revisions
  FOR EACH ROW WHEN (NEW.kind='add') EXECUTE FUNCTION public._field_load_refuse_add_after_spray();

-- Entry guard: a pass cannot cite a tank mix from before an addition (the dose cannot split it until slice 2.5).
CREATE FUNCTION public._field_work_refuse_pre_add_segment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  IF EXISTS(SELECT 1 FROM public.field_load_revisions sr JOIN public.field_load_revisions a
        ON a.load_id=sr.load_id AND a.kind='add' AND a.revision_number>sr.revision_number
      WHERE sr.id=NEW.sprayed_revision_id AND sr.load_id=NEW.load_id) THEN
    RAISE EXCEPTION 'FIELD_PASS_SPRAYED_BEFORE_ADD: Product was added to this load after the mix this pass cites. Spraying before a mid-tank addition cannot be filed yet.';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_work_refuse_pre_add_segment() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER field_work_refuse_pre_add_segment BEFORE INSERT OR UPDATE OF load_id,sprayed_revision_id
  ON public.job_applied_record_segments FOR EACH ROW EXECUTE FUNCTION public._field_work_refuse_pre_add_segment();
