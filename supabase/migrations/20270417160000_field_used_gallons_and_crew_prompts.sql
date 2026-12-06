-- Field 2.2 follow-up review fixes (PR #3027 merged on 687e53958; batch switch field_batch_stock_enabled stays off).
-- 1. The tank overdraw checks (_field_work_load_overdrawn, _field_work_filed_tank_overdrawn) applied Mason's 5% allowance
--    to the full tank, so a large leftover let the filed spray record overstate the chemical used by far more than 5%.
--    The 5% is now measured on gallons used (tank minus leftover). New: a leftover above the tank is refused (the old check
--    let a leftover up to 5% over the tank pass). These checks gate pass save, office restore, close and the work reader.
-- 2. get_field_job_work and get_field_extra_field_choices return each field's state and its active restricted-use
--    questions, so a crew can answer them on a first pass, extras included (restricted_use_state_prompts stays
--    admin-read only).
-- Re-emits the four functions from 20270417120000 (md5 pinned before and after; owner, settings and grants unchanged).
-- No schema, row, grant or money change.

DO $preflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public._field_work_load_overdrawn(uuid)'::regprocedure) IS DISTINCT FROM '815882afa860c352e8fd8ea4cd14ee61' THEN
    RAISE EXCEPTION 'FIELD_USED_GALLONS_PREFLIGHT: _field_work_load_overdrawn is not the reviewed 20270417120000 body';
  END IF;
  PERFORM set_config('crx.field_used_gallons_meta_0', (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public._field_work_load_overdrawn(uuid)'::regprocedure), true);
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public._field_work_filed_tank_overdrawn(uuid[])'::regprocedure) IS DISTINCT FROM 'ef2aad118d7a0f5b6fcbb05132f8b8c5' THEN
    RAISE EXCEPTION 'FIELD_USED_GALLONS_PREFLIGHT: _field_work_filed_tank_overdrawn is not the reviewed 20270417120000 body';
  END IF;
  PERFORM set_config('crx.field_used_gallons_meta_1', (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public._field_work_filed_tank_overdrawn(uuid[])'::regprocedure), true);
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public.get_field_job_work(uuid)'::regprocedure) IS DISTINCT FROM '670cd7bae01657f9ad4c820786068e0f' THEN
    RAISE EXCEPTION 'FIELD_USED_GALLONS_PREFLIGHT: get_field_job_work is not the reviewed 20270417120000 body';
  END IF;
  PERFORM set_config('crx.field_used_gallons_meta_2', (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.get_field_job_work(uuid)'::regprocedure), true);
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public.get_field_extra_field_choices(uuid)'::regprocedure) IS DISTINCT FROM 'c4486905d4fc3a4e53a03e4861bda517' THEN
    RAISE EXCEPTION 'FIELD_USED_GALLONS_PREFLIGHT: get_field_extra_field_choices is not the reviewed 20270417120000 body';
  END IF;
  PERFORM set_config('crx.field_used_gallons_meta_3', (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.get_field_extra_field_choices(uuid)'::regprocedure), true);
END;
$preflight$;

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
      -- Taha review MED 1 (Mason "Up to 5%"): calibration drift up to 5% over the gallons used (tank minus leftover) is accepted.
      AND (COALESCE(u.unrated,false) OR COALESCE(l.leftover_gallons,0) > l.finished_gallons+l.carried_in_gallons
        -- 20270417160000: Mason's 5% is measured on the gallons that left the tank (tank minus leftover), not the full tank.
        OR COALESCE(u.sprayed,0) > (l.finished_gallons+l.carried_in_gallons-COALESCE(l.leftover_gallons,0))*1.05))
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
    WHERE COALESCE(u.unrated,false) OR COALESCE(l.leftover_gallons,0) > l.finished_gallons+l.carried_in_gallons
        -- 20270417160000: Mason's 5% is measured on the gallons that left the tank (tank minus leftover), not the full tank.
        OR COALESCE(u.sprayed,0) > (l.finished_gallons+l.carried_in_gallons-COALESCE(l.leftover_gallons,0))*1.05)
$function$;

CREATE OR REPLACE FUNCTION public.get_field_job_work(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in to view field work.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  SELECT jsonb_build_object(
    'job_id',v_job.id,'job_number',v_job.job_number,'status',v_job.status,
    'ready_for_review',(v_job.status='in_progress' AND v_job.field_work_done_at IS NOT NULL),
    'field_work_done_at',v_job.field_work_done_at,
    'planned_acres',COALESCE((SELECT sum(public._field_work_planned_acres(jf.job_id,jf.field_id)) FROM public.job_fields jf WHERE jf.job_id=v_job.id),0),
    'applied_acres',COALESCE((SELECT sum(f.applied_acres) FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
       WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed'),0),
    'fields',COALESCE((SELECT jsonb_agg(jsonb_build_object('field_id',x.field_id,'field_name',x.field_name,
      'planned_acres',x.planned_acres,'sprayed_acres',x.sprayed_acres,'closed_acres',x.closed_acres,
      'acres_left',greatest(0,x.planned_acres-x.sprayed_acres-x.closed_acres),'reported_acres_left',x.reported_left,
      'state',x.state,'rup_prompts',x.rup_prompts)
      ORDER BY x.field_name) FROM (
      -- Astra r2: an unplanned extra has no planned acres; the catalog acreage would show acres left that were never planned.
      -- 20270417160000: the field's active restricted-use questions for its state, so a crew can answer them on the first
      -- pass (the prompt table is admin-read only).
      SELECT scope.field_id,f.field_name,f.state,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('prompt_id',rp.id,'field_key',rp.field_key,'label',rp.label) ORDER BY rp.sort_order,rp.field_key)
          FROM public.restricted_use_state_prompts rp WHERE rp.is_active AND rp.state=f.state),'[]'::jsonb) AS rup_prompts,
        CASE WHEN jf.field_id IS NULL THEN 0
          ELSE COALESCE(jf.acres_to_treat,f.override_acres,f.measured_acres,f.total_acres,0) END AS planned_acres,
        COALESCE((SELECT sum(rf.applied_acres) FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
          WHERE r.job_id=v_job.id AND rf.field_id=scope.field_id AND r.review_decision IS DISTINCT FROM 'removed'),0) AS sprayed_acres,
        COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=v_job.id AND c.field_id=scope.field_id
          ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0) AS closed_acres,
        COALESCE((SELECT rf.acres_left FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
          WHERE r.job_id=v_job.id AND rf.field_id=scope.field_id AND r.review_decision IS DISTINCT FROM 'removed'
          ORDER BY r.start_at DESC NULLS LAST,r.id DESC LIMIT 1),0) AS reported_left
       FROM (SELECT jf.field_id FROM public.job_fields jf WHERE jf.job_id=v_job.id UNION
             SELECT DISTINCT f.field_id FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
              -- Astra r3 #12: any field with an active pass, so a field that left the plan still shows its reported acres.
              WHERE r.job_id=v_job.id AND f.field_id IS NOT NULL AND r.review_decision IS DISTINCT FROM 'removed') scope
       JOIN public.fields f ON f.id=scope.field_id LEFT JOIN public.job_fields jf ON jf.job_id=v_job.id AND jf.field_id=scope.field_id
    ) x),'[]'::jsonb),
    'passes',COALESCE((SELECT jsonb_agg(jsonb_build_object('record_id',r.id,'applicator_id',r.applicator_id,'vehicle_id',r.vehicle_id,
      'application_date',r.application_date,'spray_date',COALESCE(r.spray_date,r.application_date),'start_at',r.start_at,'end_at',r.end_at,
      'entry_source',r.entry_source,'entry_version',r.entry_version,'review_decision',r.review_decision,'review_reason',r.review_reason,
      'notes',r.notes,'created_by',r.created_by,'applied_acres',r.applied_acres,'carrier_rate_gpa',r.carrier_rate_gpa,
      -- Same shape save_field_work_pass takes, so an edit can send these back unchanged (it replaces them).
      'start_weather',jsonb_build_object('time',r.start_weather_time,'temp_f',r.start_temp_f,'wind_direction',r.start_wind_direction,
        'wind_mph',r.start_wind_mph,'humidity_pct',r.start_humidity_pct,'source',r.start_weather_source),
      'end_weather',jsonb_build_object('time',r.end_weather_time,'temp_f',r.end_temp_f,'wind_direction',r.end_wind_direction,
        'wind_mph',r.end_wind_mph,'humidity_pct',r.end_humidity_pct,'source',r.end_weather_source),
      'beginning_tach',r.beginning_tach,'end_tach',r.end_tach,
      'crew_member_ids',COALESCE((SELECT jsonb_agg(c.member_id ORDER BY c.member_id) FROM public.job_applied_record_crew c
        WHERE c.application_record_id=r.id),'[]'::jsonb),
      'duplicate',
      r.review_decision IS NULL AND
      EXISTS(SELECT 1 FROM public.job_applied_records other JOIN public.job_applied_record_fields ofl ON ofl.application_record_id=other.id
        JOIN public.job_applied_record_fields thisf ON thisf.application_record_id=r.id
        -- Sol r16 HIGH 2 / Luna r17 HIGH 1: an undecided pass stays flagged while a live pass shares its field and date;
        -- keeping the other pass does not clear this one. Same rule close applies.
        WHERE other.job_id=v_job.id AND other.id<>r.id AND other.review_decision IS DISTINCT FROM 'removed'
          AND thisf.applied_acres>0 AND ofl.applied_acres>0 AND ofl.field_id=thisf.field_id
          AND COALESCE(other.spray_date,other.application_date)=COALESCE(r.spray_date,r.application_date)),
      'field',jsonb_build_object('field_id',f.field_id,'extra_field',f.extra_field,'extra_field_note',f.extra_field_note,
        'extra_added_under_customer_id',f.extra_added_under_customer_id,'acres_left',f.acres_left,'resume_note',f.resume_note,
        'rup_values',f.rup_values,'field_name',fld.field_name,
        'rup_prompts',COALESCE((SELECT jsonb_agg(jsonb_build_object('prompt_id',p.id,'field_key',p.field_key,'label',p.label)
          ORDER BY p.sort_order,p.field_key) FROM public.restricted_use_state_prompts p WHERE p.state=fld.state AND p.is_active),'[]'::jsonb)),
      'segments',COALESCE((SELECT jsonb_agg(jsonb_build_object('segment_id',s.id,'load_id',s.load_id,
        'sprayed_revision_id',s.sprayed_revision_id,'applied_acres',s.applied_acres,'current_revision_id',l.current_revision_id,
        'changed',s.sprayed_revision_id IS DISTINCT FROM l.current_revision_id)
        ORDER BY s.created_at,s.id) FROM public.job_applied_record_segments s JOIN public.field_loads l ON l.id=s.load_id
          WHERE s.record_field_id=f.id),'[]'::jsonb)) ORDER BY r.start_at,r.id)
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      LEFT JOIN public.fields fld ON fld.id=f.field_id WHERE r.job_id=v_job.id),'[]'::jsonb),
    -- Astra r2 LOW: a closed job shows no open-job close blockers.
    'close_blockers',CASE WHEN v_job.status IN ('completed','invoiced') THEN '[]'::jsonb ELSE COALESCE((SELECT jsonb_agg(msg) FROM (VALUES
      (CASE WHEN COALESCE((SELECT sum(f.applied_acres) FROM public.job_applied_records r
        JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed'),0)<=0
        THEN 'There are no active sprayed acres. Use Ended unsprayed to finish the job.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_fields jf WHERE jf.job_id=v_job.id AND NOT EXISTS(
        SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
         WHERE r.job_id=v_job.id AND f.field_id=jf.field_id AND r.review_decision IS DISTINCT FROM 'removed')
        AND COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=v_job.id AND c.field_id=jf.field_id ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0)<public._field_work_planned_acres(jf.job_id,jf.field_id))
        THEN 'A planned field needs a pass or a full-acre closure.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id WHERE lj.job_id=v_job.id
        AND (l.leftover_disposition IS NULL OR l.leftover_recorded_revision_id IS DISTINCT FROM l.current_revision_id)) THEN 'A load needs a current leftover disposition.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id JOIN public.field_loads l ON l.id=s.load_id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0 AND COALESCE(r.carrier_rate_gpa,0)<=0
          AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0)
        THEN 'A pass with carried-in mix needs a carrier rate: set the job rate, then re-save the pass.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed'
          AND r.applied_acres>0 AND EXISTS(SELECT 1 FROM jsonb_array_elements(public._field_work_pass_products(r.id)) e
        WHERE jsonb_typeof(e->'quantity') IS DISTINCT FROM 'number' OR jsonb_typeof(e->'rate_per_acre') IS DISTINCT FROM 'number'))
        THEN 'A product on a pass has no rate: set the job carrier rate and re-save the pass, or correct the load.' END),
      -- Luna r22 MED 6: mirror close's FIELD_JOB_CLOSE_RUP_PRODUCT check.
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(f.rup_values,'[]'::jsonb)) e WHERE NULLIF(e->>'product_id','') IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(public._field_work_pass_products(r.id)) pr WHERE pr->>'product_id'=e->>'product_id')))
        THEN 'A pass has a restricted-use answer for a product it did not spray: correct that pass first.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id JOIN public.field_loads l ON l.id=s.load_id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0
          AND public._field_work_carried_unconverted(l.carried_in_from_load_id))
        THEN 'Carried-in mix holds a product with no stock-unit conversion: correct that load first.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id
          JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id
        WHERE lj.job_id=v_job.id AND i.stock_amount IS NULL AND i.input_amount>0 AND NOT COALESCE(i.source_customer_supplied,false))
        THEN 'A load holds a product with no stock-unit conversion, so no stock was taken: correct that load first.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND public._field_work_load_has_add(s.load_id))
        THEN 'A pass sprayed a load that had product added mid-tank: closing such a job is not supported yet.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
          JOIN public.job_applied_records o ON o.job_id=r.job_id AND o.id<>r.id AND o.review_decision IS DISTINCT FROM 'removed'
          JOIN public.job_applied_record_fields ofl ON ofl.application_record_id=o.id AND ofl.field_id=f.field_id
        WHERE r.job_id=v_job.id AND r.review_decision IS NULL AND f.applied_acres>0 AND ofl.applied_acres>0
          AND COALESCE(o.spray_date,o.application_date)=COALESCE(r.spray_date,r.application_date))
        THEN 'A pass may duplicate another on the same field and date: keep or remove it first.' END),
      (CASE WHEN public._field_work_history_too_long(v_job.id)
        THEN 'A sprayed tank has more than 100 carried-in tanks or corrections behind it, so its dose cannot be filed yet.' END),
      (CASE WHEN public._field_work_dose_unmeasured(v_job.id)
        THEN 'Every pass needs a carrier rate and every load it sprayed needs its tank gallons: set the job carrier rate and re-save the pass, or correct the load.' END),
      (CASE WHEN public._field_work_load_overdrawn(v_job.id)
        THEN 'A tank this job sprayed or carried from has more gallons sprayed plus leftover than it held, or a pass with no carrier rate: correct the pass acres, rate or leftover.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.application_records ar JOIN public.blend_tickets bt ON bt.id=ar.source_id
          WHERE ar.source_type='blend_ticket' AND bt.job_id=v_job.id)
        THEN 'The blend ticket is already filed as a spray record: undo that filing before closing.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND (f.field_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.job_applied_record_segments s WHERE s.record_field_id=f.id)))
        THEN 'A positive-acre pass needs a field and a load segment.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM (
        SELECT DISTINCT ON (f.field_id) f.field_id,f.acres_left,r.updated_at
          FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
         WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.field_id IS NOT NULL
         ORDER BY f.field_id,r.start_at DESC NULLS LAST,r.id DESC
      ) latest WHERE COALESCE(latest.acres_left,0)>
        COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=v_job.id AND c.field_id=latest.field_id AND c.closed_at>latest.updated_at ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0))
        THEN 'Reported acres remain open.' END)) AS blockers(msg) WHERE msg IS NOT NULL),'[]'::jsonb) END
  ) INTO v_result;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_field_extra_field_choices(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in to view eligible fields.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('field_id',f.id,'field_name',f.field_name,
    'acres',COALESCE(f.override_acres,f.measured_acres,f.total_acres,0),
    -- 20270417160000: the field's active restricted-use questions, so a first pass on a new extra can answer them.
    'state',f.state,'rup_prompts',COALESCE((SELECT jsonb_agg(jsonb_build_object('prompt_id',rp.id,'field_key',rp.field_key,'label',rp.label)
      ORDER BY rp.sort_order,rp.field_key) FROM public.restricted_use_state_prompts rp WHERE rp.is_active AND rp.state=f.state),'[]'::jsonb))
    ORDER BY f.field_name),'[]'::jsonb)
    INTO v_result FROM public.fields f WHERE f.is_active
      AND NOT EXISTS(SELECT 1 FROM public.job_fields jf WHERE jf.job_id=p_job_id AND jf.field_id=f.id)
      AND public._field_work_extra_eligible(p_job_id,f.id,(now() AT TIME ZONE 'America/Chicago')::date);
  RETURN v_result;
END;
$function$;

DO $postflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public._field_work_load_overdrawn(uuid)'::regprocedure) IS DISTINCT FROM '7b10ef1d78481919e06af8932879a40f'
     OR (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public._field_work_load_overdrawn(uuid)'::regprocedure) IS DISTINCT FROM current_setting('crx.field_used_gallons_meta_0', true) THEN
    RAISE EXCEPTION 'FIELD_USED_GALLONS_POSTFLIGHT: _field_work_load_overdrawn body, owner, settings or grants are not as reviewed';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public._field_work_filed_tank_overdrawn(uuid[])'::regprocedure) IS DISTINCT FROM '8bc25e7f3ac448ba56b057c2c3656fc1'
     OR (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public._field_work_filed_tank_overdrawn(uuid[])'::regprocedure) IS DISTINCT FROM current_setting('crx.field_used_gallons_meta_1', true) THEN
    RAISE EXCEPTION 'FIELD_USED_GALLONS_POSTFLIGHT: _field_work_filed_tank_overdrawn body, owner, settings or grants are not as reviewed';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public.get_field_job_work(uuid)'::regprocedure) IS DISTINCT FROM '5fc8c1100c512fb2fec13c485ce8a235'
     OR (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.get_field_job_work(uuid)'::regprocedure) IS DISTINCT FROM current_setting('crx.field_used_gallons_meta_2', true) THEN
    RAISE EXCEPTION 'FIELD_USED_GALLONS_POSTFLIGHT: get_field_job_work body, owner, settings or grants are not as reviewed';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public.get_field_extra_field_choices(uuid)'::regprocedure) IS DISTINCT FROM 'abd1158b0b2a0c085ee6bbab1b349fc6'
     OR (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.get_field_extra_field_choices(uuid)'::regprocedure) IS DISTINCT FROM current_setting('crx.field_used_gallons_meta_3', true) THEN
    RAISE EXCEPTION 'FIELD_USED_GALLONS_POSTFLIGHT: get_field_extra_field_choices body, owner, settings or grants are not as reviewed';
  END IF;
  IF has_function_privilege('anon', 'public.get_field_job_work(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_field_job_work(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_field_extra_field_choices(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_field_extra_field_choices(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._field_work_load_overdrawn(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._field_work_filed_tank_overdrawn(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'FIELD_USED_GALLONS_POSTFLIGHT: grants are not as reviewed';
  END IF;
END;
$postflight$;
