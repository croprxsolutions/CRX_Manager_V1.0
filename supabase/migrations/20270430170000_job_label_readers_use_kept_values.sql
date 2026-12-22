-- #2952 part 2, PR B: the customer spray proof uses the label values a sprayed job kept.
--
-- WHY: PR A (20270430090000_job_keeps_label_values) made job_product_epa keep, per sprayed or finished job and
-- product, the label values the product had then (label_source set). The customer proof (get_job_proof_data) still
-- read REI, PHI and signal word from the live product, so a later catalog correction rewrote what an old job's proof
-- says. Mason 2026-12-20: an already-sprayed job keeps the REI/PHI it was sprayed under; only new jobs use a
-- corrected label. The screens move in the same PR; the watchdog (refresh_watchdog_flags) moves in its own
-- follow-up, because re-emitting it must also give it an idempotency key (a signature change).
--
-- WHAT: CREATE OR REPLACE of get_job_proof_data(uuid, uuid) from its latest body
-- (20270417120000_field_work_entries.sql) with only the label reads changed. Rule: a kept row with label_source set
-- wins for REI, PHI and signal word (a kept blank included); no row or label_source NULL reads the product, as
-- before. A job line's own REI/PHI still wins, as before. Signature, owner, SECURITY DEFINER, search_path and
-- grants are unchanged (preflight pins them; postflight re-checks).
--
-- NOT CHANGED: tables, policies, grants, every other function.
--
-- REVERSE: a reviewed migration re-emitting get_job_proof_data from 20270417120000_field_work_entries.sql (body
-- pinned below by md5). Contract: docs/plans/2026-12-22-epa-job-label-readers-PR-B-CONTRACT.md

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $preflight$
BEGIN
  IF to_regclass('public.job_product_epa') IS NULL
     OR (SELECT count(*) FROM pg_attribute WHERE attrelid = to_regclass('public.job_product_epa') AND NOT attisdropped
           AND attname IN ('label_source', 'rei_hours', 'phi_days', 'signal_word')) <> 4 THEN
    RAISE EXCEPTION 'JOB_LABEL_READERS_PREFLIGHT: PR A (20270430090000_job_keeps_label_values) is not applied';
  END IF;
  -- The function must still be exactly the body this file was written from (a concurrent re-emit must not be
  -- overwritten silently), or already this file's new body (a re-run after a statement-by-statement apply).
  IF (SELECT md5(replace(p.prosrc, E'\r', '')) FROM pg_proc p WHERE p.oid = 'public.get_job_proof_data(uuid,uuid)'::regprocedure)
       NOT IN ('f06e31439f4fec3689153befa510e6f2', 'b88455f598ae92f75c7b5a8b6cd56afe')
     OR (SELECT pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.oid = 'public.get_job_proof_data(uuid,uuid)'::regprocedure)
       IS DISTINCT FROM 'postgres'
     OR NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = 'public.get_job_proof_data(uuid,uuid)'::regprocedure)
     OR (SELECT p.proconfig FROM pg_proc p WHERE p.oid = 'public.get_job_proof_data(uuid,uuid)'::regprocedure)
       IS DISTINCT FROM ARRAY['search_path=public, extensions, pg_temp'] THEN
    RAISE EXCEPTION 'JOB_LABEL_READERS_PREFLIGHT: get_job_proof_data is not the pinned body/owner/definer/search_path';
  END IF;
END
$preflight$;


-- ── 1. Customer proof ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_job_proof_data(p_job_id uuid,p_customer_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,extensions,pg_temp
AS $function$
DECLARE
  v_actor uuid:=auth.uid(); v_role text; v_primary_customer_id uuid; v_job record; v_season integer;
  v_fields jsonb:='[]'::jsonb; v_products jsonb:='[]'::jsonb; v_weather jsonb:=NULL; v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  SELECT p.role INTO v_role FROM public.profiles p WHERE p.id=v_actor AND p.is_active;
  IF v_role IS NULL OR v_role NOT IN ('admin','sales_rep') THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required'; END IF;
  SELECT j.id,j.job_number,j.status,j.job_date,j.season,j.customer_id,j.applicator_id,j.stock_path,j.field_ended_unsprayed_at,
    pr.full_name AS applicator_name INTO v_job FROM public.jobs j LEFT JOIN public.profiles pr ON pr.id=j.applicator_id
    WHERE j.id=p_job_id AND j.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'JOB_NOT_FOUND: This job is unavailable.'; END IF;
  v_season:=v_job.season; v_primary_customer_id:=v_job.customer_id;

  IF v_job.stock_path='batch' THEN
    SELECT COALESCE(jsonb_agg(row_data ORDER BY (row_data->>'sort_order')::integer NULLS LAST,row_data->>'field_name'),'[]'::jsonb)
      INTO v_fields FROM (
      SELECT jsonb_build_object('field_id',rows.field_id,'field_name',rows.field_name,'county',rows.county,'state',rows.state,
        'acres',rows.acres,'acres_source',rows.acres_source,'centroid_geojson',rows.centroid_geojson,
        'boundary_geojson',rows.boundary_geojson,'harvest_date',rows.harvest_date,'sort_order',rows.sort_order) AS row_data
      FROM (
        SELECT f.id AS field_id,f.field_name,f.county,f.state,
          -- Luna r17 MED 9: a job ended unsprayed shows no applied acres for a field with no pass.
          CASE WHEN passes.any_pass THEN greatest(COALESCE(passes.active_acres,0),0)
               -- Astra r4 #15: once the job is closed, a field with no pass was not sprayed.
               WHEN closures.fully_closed OR v_job.field_ended_unsprayed_at IS NOT NULL OR v_job.status IN ('completed','invoiced') THEN 0
               ELSE greatest(COALESCE(f.override_acres,f.measured_acres,f.total_acres,0),0) END AS acres,
          CASE WHEN passes.any_pass THEN 'applied' WHEN closures.fully_closed THEN 'closed'
               WHEN v_job.field_ended_unsprayed_at IS NOT NULL OR v_job.status IN ('completed','invoiced') THEN 'unsprayed'
               WHEN f.override_acres IS NOT NULL THEN 'override' WHEN f.measured_acres IS NOT NULL THEN 'measured'
               WHEN f.total_acres IS NOT NULL THEN 'total' ELSE NULL END AS acres_source,
          ST_AsGeoJSON(f.centroid)::text AS centroid_geojson,
          ST_AsGeoJSON(COALESCE(f.boundary_geom,f.boundary::geometry))::text AS boundary_geojson,
          (SELECT to_char(fch.harvest_date,'YYYY-MM-DD') FROM public.field_crop_history fch WHERE fch.field_id=f.id
             AND (v_season IS NULL OR fch.season=v_season) AND fch.harvest_date IS NOT NULL
             ORDER BY fch.season DESC NULLS LAST,fch.harvest_date DESC LIMIT 1) AS harvest_date,
          jf.sort_order
        FROM public.job_fields jf JOIN public.fields f ON f.id=jf.field_id
        -- Luna r18 MED: a field whose only passes were removed counts as having no pass.
        LEFT JOIN LATERAL (SELECT bool_or(r.review_decision IS DISTINCT FROM 'removed') AS any_pass,
          sum(CASE WHEN r.review_decision IS DISTINCT FROM 'removed' AND (p_customer_id IS NULL
                OR EXISTS(SELECT 1 FROM public.job_field_shares js WHERE js.job_id=p_job_id AND js.field_id=f.id)
                OR public._field_work_pays_on(f.id,p_customer_id,COALESCE(r.spray_date,r.application_date),v_primary_customer_id))
               THEN rf.applied_acres ELSE 0 END) AS active_acres
          FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
          WHERE r.job_id=p_job_id AND rf.field_id=f.id AND NOT rf.extra_field) passes ON true
        LEFT JOIN LATERAL (SELECT COALESCE(c.acres_closed,0)>=public._field_work_planned_acres(jf.job_id,jf.field_id) AS fully_closed
          FROM public.field_job_acre_closures c WHERE c.job_id=p_job_id AND c.field_id=f.id
          ORDER BY c.closed_at DESC,c.id DESC LIMIT 1) closures ON true
        WHERE jf.job_id=p_job_id
          -- A field sprayed only as a saved extra is shown once, by the extra branch below with its stored payer (Codex App P2).
          AND (COALESCE(passes.any_pass,false) OR NOT EXISTS(SELECT 1 FROM public.job_applied_records rx
                 JOIN public.job_applied_record_fields rfx ON rfx.application_record_id=rx.id
                WHERE rx.job_id=p_job_id AND rfx.field_id=f.id AND rfx.extra_field AND rx.review_decision IS DISTINCT FROM 'removed'))
          AND (
          p_customer_id IS NULL OR EXISTS(SELECT 1 FROM public.job_field_shares jfs WHERE jfs.job_id=p_job_id AND jfs.field_id=f.id AND jfs.customer_id=p_customer_id)
          -- Mason 2026-12-06 ("Fix them first"): the payer is the split in force on each active pass's spray date (the
          -- job date before any pass), not today's billing defaults, so a later split change cannot move sprayed acres.
          OR (NOT EXISTS(SELECT 1 FROM public.job_field_shares jfs2 WHERE jfs2.job_id=p_job_id AND jfs2.field_id=f.id)
            AND EXISTS(SELECT 1 FROM (
                SELECT DISTINCT COALESCE(sr.spray_date,sr.application_date) AS d FROM public.job_applied_records sr
                  JOIN public.job_applied_record_fields srf ON srf.application_record_id=sr.id
                 WHERE sr.job_id=p_job_id AND srf.field_id=f.id AND sr.review_decision IS DISTINCT FROM 'removed'
                UNION ALL
                SELECT COALESCE(v_job.job_date,current_date) WHERE NOT COALESCE(passes.any_pass,false)) dd
              WHERE public._field_work_pays_on(f.id,p_customer_id,dd.d,v_primary_customer_id)))
        )
        UNION ALL
        SELECT f.id,f.field_name,f.county,f.state,greatest(sum(rf.applied_acres),0),'applied',
          ST_AsGeoJSON(f.centroid)::text,ST_AsGeoJSON(COALESCE(f.boundary_geom,f.boundary::geometry))::text,
          (SELECT to_char(fch.harvest_date,'YYYY-MM-DD') FROM public.field_crop_history fch WHERE fch.field_id=f.id
             AND (v_season IS NULL OR fch.season=v_season) AND fch.harvest_date IS NOT NULL
             ORDER BY fch.season DESC NULLS LAST,fch.harvest_date DESC LIMIT 1),NULL::integer
        FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
          JOIN public.fields f ON f.id=rf.field_id
        WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND rf.extra_field AND rf.field_id IS NOT NULL
          AND (p_customer_id IS NULL OR rf.extra_added_under_customer_id=p_customer_id)
          -- A saved extra keeps its stored payer even if the office later adds the field to the plan.
        GROUP BY f.id,f.field_name,f.county,f.state,f.centroid,f.boundary_geom,f.boundary
      ) rows
    ) fields;
  ELSE
    -- Legacy at_completion fields/products retain the 20270225193000 behavior.
    SELECT COALESCE(jsonb_agg(fr ORDER BY (fr->>'sort_order')::int NULLS LAST,fr->>'field_name'),'[]'::jsonb) INTO v_fields
    FROM (SELECT jsonb_build_object('field_id',f.id,'field_name',f.field_name,'county',f.county,'state',f.state,
      'acres',CASE WHEN applied.applied_acres IS NOT NULL THEN greatest(applied.applied_acres,0)
        ELSE greatest(COALESCE(f.override_acres,f.measured_acres,f.total_acres,0),0) END,
      'acres_source',CASE WHEN applied.applied_acres IS NOT NULL THEN 'applied' WHEN f.override_acres IS NOT NULL THEN 'override'
        WHEN f.measured_acres IS NOT NULL THEN 'measured' WHEN f.total_acres IS NOT NULL THEN 'total' ELSE NULL END,
      'centroid_geojson',ST_AsGeoJSON(f.centroid)::text,'boundary_geojson',ST_AsGeoJSON(COALESCE(f.boundary_geom,f.boundary::geometry))::text,
      'harvest_date',(SELECT to_char(fch.harvest_date,'YYYY-MM-DD') FROM public.field_crop_history fch WHERE fch.field_id=f.id
        AND (v_season IS NULL OR fch.season=v_season) AND fch.harvest_date IS NOT NULL ORDER BY fch.season DESC NULLS LAST,fch.harvest_date DESC LIMIT 1),
      'sort_order',jf.sort_order) AS fr
      FROM public.job_fields jf JOIN public.fields f ON f.id=jf.field_id
      LEFT JOIN LATERAL(SELECT sum(rf.applied_acres) AS applied_acres FROM public.job_applied_records r
        JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id AND rf.field_id=f.id
        WHERE r.job_id=p_job_id AND rf.applied_acres IS NOT NULL HAVING sum(rf.applied_acres)>0) applied ON true
      WHERE jf.job_id=p_job_id AND (p_customer_id IS NULL OR EXISTS(SELECT 1 FROM public.job_field_shares jfs
        WHERE jfs.job_id=p_job_id AND jfs.field_id=f.id AND jfs.customer_id=p_customer_id)
        OR (NOT EXISTS(SELECT 1 FROM public.job_field_shares jfs2 WHERE jfs2.job_id=p_job_id AND jfs2.field_id=f.id)
          AND (EXISTS(SELECT 1 FROM public.field_billing_defaults fbd WHERE fbd.field_id=f.id AND fbd.customer_id=p_customer_id)
            OR (NOT EXISTS(SELECT 1 FROM public.field_billing_defaults fbd2 WHERE fbd2.field_id=f.id) AND p_customer_id=v_primary_customer_id))))
    ) s;
  END IF;

  SELECT COALESCE(jsonb_agg(pr ORDER BY (pr->>'sort_order')::int NULLS LAST,pr->>'product_name'),'[]'::jsonb) INTO v_products
  FROM (SELECT jsonb_build_object('product_name',p.product_name,'rate_per_acre',jc.rate_per_acre,'rate_unit',jc.rate_unit,
    -- #2952: the job line's own value first (as before), then the label the job kept, else the product.
    'rei_hours',COALESCE(jc.rei_hours,CASE WHEN k.label_source IS NOT NULL THEN k.rei_hours ELSE p.rei_hours END),
    'phi_days',COALESCE(jc.phi_days,CASE WHEN k.label_source IS NOT NULL THEN k.phi_days ELSE p.phi_days END),
    'signal_word',CASE WHEN k.label_source IS NOT NULL THEN k.signal_word ELSE p.signal_word END,
    'epa_registration',CASE WHEN k.job_id IS NULL THEN public._epa_norm(p.epa_registration) ELSE k.epa_registration END,
    'epa_kept',k.job_id IS NOT NULL,'epa_not_recorded',COALESCE(k.not_recorded,false),'sort_order',jc.sort_order) AS pr
    FROM public.job_chemicals jc JOIN public.products p ON p.id=jc.product_id
      LEFT JOIN public.job_product_epa k ON k.job_id=jc.job_id AND k.product_id=jc.product_id WHERE jc.job_id=p_job_id) s;
  SELECT jsonb_build_object('temperature',ja.temperature,'wind_speed',ja.wind_speed,'wind_direction',ja.wind_direction,
      'humidity',ja.humidity,'actual_start',ja.actual_start_time,'actual_end',ja.actual_end_time) INTO v_weather
    FROM public.job_applied_info ja WHERE ja.job_id=p_job_id AND (ja.temperature IS NOT NULL OR ja.wind_speed IS NOT NULL
      OR ja.wind_direction IS NOT NULL OR ja.humidity IS NOT NULL) ORDER BY ja.updated_at DESC NULLS LAST,ja.created_at DESC LIMIT 1;
  RETURN jsonb_build_object('job_id',v_job.id,'job_number',v_job.job_number,'status',v_job.status,
    'application_date',to_char(v_job.job_date,'YYYY-MM-DD'),'applicator_name',v_job.applicator_name,
    'scoped_customer_id',p_customer_id,'fields',v_fields,'products',v_products,'weather',v_weather);
END;
$function$;
-- caller-analysis: get_job_proof_data :: grants unchanged (re-stated as in 20270417120000)
REVOKE EXECUTE ON FUNCTION public.get_job_proof_data(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_job_proof_data(uuid,uuid) TO authenticated,service_role;

DO $postflight$
BEGIN
  IF (SELECT pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.oid = 'public.get_job_proof_data(uuid,uuid)'::regprocedure)
       IS DISTINCT FROM 'postgres'
     OR NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = 'public.get_job_proof_data(uuid,uuid)'::regprocedure)
     OR (SELECT p.proconfig FROM pg_proc p WHERE p.oid = 'public.get_job_proof_data(uuid,uuid)'::regprocedure)
       IS DISTINCT FROM ARRAY['search_path=public, extensions, pg_temp']
     -- Grants as re-stated above (20270417120000's): signed-in users and the service role call it; anon and PUBLIC do not.
     OR NOT has_function_privilege('authenticated', 'public.get_job_proof_data(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.get_job_proof_data(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_job_proof_data(uuid,uuid)', 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a
                 WHERE p.oid = 'public.get_job_proof_data(uuid,uuid)'::regprocedure AND a.grantee = 0)
     OR (SELECT md5(replace(p.prosrc, E'\r', '')) FROM pg_proc p WHERE p.oid = 'public.get_job_proof_data(uuid,uuid)'::regprocedure)
       IS DISTINCT FROM 'b88455f598ae92f75c7b5a8b6cd56afe' THEN
    RAISE EXCEPTION 'JOB_LABEL_READERS_POSTFLIGHT: get_job_proof_data lost its owner, definer, search_path or grants, or is not the new pinned body';
  END IF;
  IF (SELECT count(*) FROM pg_proc p WHERE p.proname = 'get_job_proof_data' AND p.pronamespace = 'public'::regnamespace) <> 1 THEN
    RAISE EXCEPTION 'JOB_LABEL_READERS_POSTFLIGHT: an extra get_job_proof_data overload appeared';
  END IF;
END
$postflight$;
