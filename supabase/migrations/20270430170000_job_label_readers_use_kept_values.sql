-- #2952 part 2, PR B: past-work readers in the database use the label values a sprayed job kept.
--
-- WHY: PR A (20270430090000_job_keeps_label_values) made job_product_epa keep, per sprayed or finished job and
-- product, the label values the product had then (label_source set). Two database readers about work already done
-- still read the live product: the customer proof (get_job_proof_data: REI, PHI, signal word) and the watchdog
-- (refresh_watchdog_flags: rate-over-label on completed/invoiced jobs, and the prior job's REI in REI-not-cleared).
-- A later catalog correction therefore rewrote what an old job's proof says and how its flags are judged.
-- Mason 2026-12-20: an already-sprayed job keeps the REI/PHI it was sprayed under; only new jobs use a corrected label.
--
-- WHAT: CREATE OR REPLACE of both functions from their latest bodies (get_job_proof_data from
-- 20270417120000_field_work_entries.sql; refresh_watchdog_flags from 20260630170000_watchdog_normalize_rate_unit.sql)
-- with only the label reads changed. Rule: a kept row with label_source set wins for every value it keeps (a kept
-- blank included); the max rate and its unit move as one pair; no row or label_source NULL reads the product, as
-- before. A job line's own REI/PHI still wins on the proof, as before. Signatures, owners, SECURITY DEFINER,
-- search_path settings and grants are unchanged (preflight pins them; postflight re-checks).
--
-- NOT CHANGED: tables, policies, grants, every other function. The watchdog's suggested-rate fallback (a catalog
-- recommendation, not a label value) stays live.
--
-- REVERSE: a reviewed migration re-emitting both functions from the files named above (bodies pinned below by md5).
-- Contract: docs/plans/2026-12-22-epa-job-label-readers-PR-B-CONTRACT.md

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $preflight$
DECLARE
  r record;
BEGIN
  IF to_regclass('public.job_product_epa') IS NULL
     OR (SELECT count(*) FROM pg_attribute WHERE attrelid = to_regclass('public.job_product_epa') AND NOT attisdropped
           AND attname IN ('label_source', 'rei_hours', 'phi_days', 'signal_word', 'max_label_rate', 'max_label_rate_unit')) <> 6 THEN
    RAISE EXCEPTION 'JOB_LABEL_READERS_PREFLIGHT: PR A (20270430090000_job_keeps_label_values) is not applied';
  END IF;
  -- Both functions must still be exactly the bodies this file was written from (a concurrent re-emit must not be
  -- overwritten silently).
  FOR r IN
    SELECT * FROM (VALUES
      ('public.get_job_proof_data(uuid,uuid)'::regprocedure, 'f06e31439f4fec3689153befa510e6f2', ARRAY['search_path=public, extensions, pg_temp']),
      ('public.refresh_watchdog_flags(uuid,numeric,numeric)'::regprocedure, '8b3bea70f6ab641efa40bc4ddce8a0ff', ARRAY['search_path=public, pg_temp'])
    ) v(fn, body_md5, cfg)
  LOOP
    IF (SELECT md5(replace(p.prosrc, E'\r', '')) FROM pg_proc p WHERE p.oid = r.fn) IS DISTINCT FROM r.body_md5
       OR (SELECT pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.oid = r.fn) IS DISTINCT FROM 'postgres'
       OR NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = r.fn)
       OR (SELECT p.proconfig FROM pg_proc p WHERE p.oid = r.fn) IS DISTINCT FROM r.cfg THEN
      RAISE EXCEPTION 'JOB_LABEL_READERS_PREFLIGHT: % is not the pinned body/owner/definer/search_path', r.fn;
    END IF;
  END LOOP;
END
$preflight$;

-- Grants before, compared by the postflight. Apply as one transaction (the live apply path sends one message);
-- run statement by statement, the postflight fails on this dropped table after the functions were already replaced.
CREATE TEMP TABLE job_label_readers_acl ON COMMIT DROP AS
  SELECT p.oid::regprocedure::text AS fn, p.proacl::text AS acl
    FROM pg_proc p
   WHERE p.oid IN ('public.get_job_proof_data(uuid,uuid)'::regprocedure,
                   'public.refresh_watchdog_flags(uuid,numeric,numeric)'::regprocedure);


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

-- ── 2. Watchdog ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION refresh_watchdog_flags(
  p_job_id                    uuid    DEFAULT NULL,
  p_acre_divergence_threshold numeric DEFAULT 10,
  p_rate_fallback_multiple    numeric DEFAULT 3
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor    uuid;
  v_inserted int := 0;
  v_deleted  int := 0;
BEGIN
  v_actor := auth.uid();

  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'WATCHDOG_ACCESS_DENIED: admin or sales_rep role required';
  END IF;

  IF p_acre_divergence_threshold IS NULL OR p_acre_divergence_threshold <= 0 THEN
    RAISE EXCEPTION 'INVALID_THRESHOLD: acre_divergence_threshold must be > 0';
  END IF;
  IF p_rate_fallback_multiple IS NULL OR p_rate_fallback_multiple <= 0 THEN
    RAISE EXCEPTION 'INVALID_THRESHOLD: rate_fallback_multiple must be > 0';
  END IF;

  -- ── Remove stale flags (non-dismissed) in scope ──────────────────────────
  IF p_job_id IS NOT NULL THEN
    DELETE FROM watchdog_flags wf
    WHERE wf.job_id = p_job_id
      AND NOT EXISTS (
        SELECT 1 FROM watchdog_flag_dismissals d WHERE d.flag_id = wf.id
      );
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
  ELSE
    DELETE FROM watchdog_flags wf
    WHERE NOT EXISTS (
      SELECT 1 FROM watchdog_flag_dismissals d WHERE d.flag_id = wf.id
    );
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
  END IF;

  -- ── FLAG 1: Acre Divergence (unchanged) ───────────────────────────────────
  INSERT INTO watchdog_flags (
    natural_key, flag_type, severity, entity_type, entity_id,
    job_id, customer_id, message, detail
  )
  SELECT
    'acre_divergence:job:' || j.id::text,
    'acre_divergence'::text,
    'warning'::text,
    'job'::text,
    j.id,
    j.id,
    j.customer_id,
    format(
      'Job %s applied acres (%s) diverge %s%% from total field boundary acres (%s)',
      j.job_number,
      j.applied_acres,
      ROUND(
        ABS(j.applied_acres - field_totals.boundary_acres)
          / NULLIF(field_totals.boundary_acres, 0) * 100,
        1
      ),
      ROUND(field_totals.boundary_acres, 2)
    ),
    jsonb_build_object(
      'applied_acres',    j.applied_acres,
      'boundary_acres',   ROUND(field_totals.boundary_acres, 2),
      'divergence_pct',
        ROUND(
          ABS(j.applied_acres - field_totals.boundary_acres)
          / NULLIF(field_totals.boundary_acres, 0) * 100,
          1
        ),
      'threshold_pct',    p_acre_divergence_threshold,
      'field_count',      field_totals.field_count
    )
  FROM jobs j
  JOIN LATERAL (
    SELECT
      SUM(COALESCE(f.override_acres, f.measured_acres, f.total_acres)) AS boundary_acres,
      COUNT(*)                                                          AS field_count,
      COUNT(*) FILTER (
        WHERE COALESCE(f.override_acres, f.measured_acres, f.total_acres) > 0
      )                                                                 AS fields_with_acres
    FROM job_fields jf
    JOIN fields f ON f.id = jf.field_id
    WHERE jf.job_id = j.id
  ) field_totals ON field_totals.boundary_acres IS NOT NULL
                 AND field_totals.boundary_acres > 0
                 AND field_totals.field_count = field_totals.fields_with_acres
  WHERE j.deleted_at IS NULL
    AND j.status IN ('completed','invoiced')
    AND j.applied_acres IS NOT NULL
    AND j.applied_acres > 0
    AND ABS(j.applied_acres - field_totals.boundary_acres)
        / field_totals.boundary_acres * 100
        >= p_acre_divergence_threshold
    AND (p_job_id IS NULL OR j.id = p_job_id)
  ON CONFLICT (natural_key) WHERE natural_key IS NOT NULL DO UPDATE
    SET message    = EXCLUDED.message,
        detail     = EXCLUDED.detail,
        created_at = now()
    WHERE watchdog_flags.natural_key IS NOT NULL;

  -- ── FLAG 2: Rate Over Label Max (#2952: kept max for finished jobs) ───────────────────────────────
  INSERT INTO watchdog_flags (
    natural_key, flag_type, severity, entity_type, entity_id,
    job_id, product_id, customer_id, message, detail
  )
  SELECT
    'rate_over_label:jc:' || jc.id::text,
    'rate_over_label'::text,
    'warning'::text,
    'job_chemical'::text,
    jc.id,
    jc.job_id,
    jc.product_id,
    j.customer_id,
    CASE
      WHEN lm.max_label_rate IS NOT NULL
           AND NULLIF(btrim(COALESCE(lm.max_label_rate_unit,'')), '') IS NOT NULL
           AND jc.rate_per_acre > lm.max_label_rate
           AND normalize_rate_unit(jc.rate_unit)
               = normalize_rate_unit(lm.max_label_rate_unit)
      THEN format(
        'Job %s: %s applied at %s %s/acre exceeds label max of %s %s/acre',
        j.job_number, p.product_name,
        jc.rate_per_acre, jc.rate_unit,
        lm.max_label_rate, lm.max_label_rate_unit
      )
      ELSE format(
        'Job %s: %s applied at %s %s/acre exceeds %s× suggested rate (%s %s/acre)',
        j.job_number, p.product_name,
        jc.rate_per_acre, COALESCE(jc.rate_unit,''),
        p_rate_fallback_multiple,
        p.rate_per_acre, COALESCE(p.rate_unit,'')
      )
    END,
    jsonb_build_object(
      'rate_per_acre',          jc.rate_per_acre,
      'rate_unit',              NULLIF(btrim(COALESCE(jc.rate_unit,'')), ''),
      'max_label_rate',         lm.max_label_rate,
      'max_label_rate_unit',    NULLIF(btrim(COALESCE(lm.max_label_rate_unit,'')), ''),
      'suggested_rate',         p.rate_per_acre,
      'suggested_rate_unit',    NULLIF(btrim(COALESCE(p.rate_unit,'')), ''),
      'fallback_multiple',      p_rate_fallback_multiple,
      'product_name',           p.product_name,
      'flag_reason',
        CASE
          WHEN lm.max_label_rate IS NOT NULL
               AND NULLIF(btrim(COALESCE(lm.max_label_rate_unit,'')), '') IS NOT NULL
               AND normalize_rate_unit(jc.rate_unit)
                   = normalize_rate_unit(lm.max_label_rate_unit)
          THEN 'label_max'
          ELSE 'fallback_multiple'
        END
    )
  FROM jobs j
  JOIN job_chemicals jc ON jc.job_id = j.id
  JOIN products p ON p.id = jc.product_id
  -- #2952: a finished job is judged by the max rate (and unit, as one pair) it kept, else the product's.
  LEFT JOIN job_product_epa k ON k.job_id = jc.job_id AND k.product_id = jc.product_id
  CROSS JOIN LATERAL (SELECT CASE WHEN k.label_source IS NOT NULL THEN k.max_label_rate ELSE p.max_label_rate END AS max_label_rate,
                             CASE WHEN k.label_source IS NOT NULL THEN k.max_label_rate_unit ELSE p.max_label_rate_unit END AS max_label_rate_unit) lm
  WHERE j.deleted_at IS NULL
    AND j.status IN ('completed','invoiced')
    AND jc.rate_per_acre IS NOT NULL
    AND jc.rate_per_acre > 0
    AND (p_job_id IS NULL OR j.id = p_job_id)
    AND (
      (
        lm.max_label_rate IS NOT NULL
        AND NULLIF(btrim(COALESCE(lm.max_label_rate_unit,'')), '') IS NOT NULL
        AND jc.rate_per_acre > lm.max_label_rate
        AND normalize_rate_unit(jc.rate_unit)
            = normalize_rate_unit(lm.max_label_rate_unit)
      )
      OR
      (
        (
          lm.max_label_rate IS NULL
          OR NULLIF(btrim(COALESCE(lm.max_label_rate_unit,'')), '') IS NULL
          OR normalize_rate_unit(jc.rate_unit)
             <> normalize_rate_unit(lm.max_label_rate_unit)
        )
        AND p.rate_per_acre IS NOT NULL
        AND p.rate_per_acre > 0
        AND jc.rate_per_acre > (p_rate_fallback_multiple * p.rate_per_acre)
        AND NULLIF(btrim(COALESCE(jc.rate_unit,'')), '') IS NOT NULL
        AND NULLIF(btrim(COALESCE(p.rate_unit,'')), '') IS NOT NULL
        AND normalize_rate_unit(jc.rate_unit)
            = normalize_rate_unit(p.rate_unit)
      )
    )
  ON CONFLICT (natural_key) WHERE natural_key IS NOT NULL DO UPDATE
    SET message    = EXCLUDED.message,
        detail     = EXCLUDED.detail,
        created_at = now()
    WHERE watchdog_flags.natural_key IS NOT NULL;

  -- ── FLAG 3: Double-Bill (job-level, unchanged) ────────────────────────────
  INSERT INTO watchdog_flags (
    natural_key, flag_type, severity, entity_type, entity_id,
    job_id, invoice_id, customer_id, message, detail
  )
  SELECT DISTINCT ON (i.id)
    'double_bill:job_invoice:' || i.id::text,
    'double_bill'::text,
    'warning'::text,
    'invoice'::text,
    i.id,
    i.job_id,
    i.id,
    i.customer_id,
    format(
      'Invoice %s may duplicate job %s — %s active invoices exist for this job',
      i.invoice_number,
      j.job_number,
      dup.cnt
    ),
    jsonb_build_object(
      'invoice_id',      i.id,
      'invoice_number',  i.invoice_number,
      'job_id',          i.job_id,
      'job_number',      j.job_number,
      'active_count',    dup.cnt
    )
  FROM invoices i
  JOIN jobs j ON j.id = i.job_id
  JOIN (
    SELECT job_id, COUNT(*) AS cnt
    FROM invoices
    WHERE job_id IS NOT NULL
      AND status NOT IN ('voided','cancelled')
      AND deleted_at IS NULL
    GROUP BY job_id
    HAVING COUNT(*) > 1
  ) dup ON dup.job_id = i.job_id
  WHERE i.status NOT IN ('voided','cancelled')
    AND i.deleted_at IS NULL
    AND j.deleted_at IS NULL
    AND (p_job_id IS NULL OR i.job_id = p_job_id)
  ON CONFLICT (natural_key) WHERE natural_key IS NOT NULL DO UPDATE
    SET message    = EXCLUDED.message,
        detail     = EXCLUDED.detail,
        created_at = now()
    WHERE watchdog_flags.natural_key IS NOT NULL;

  -- ── FLAG 3b: Double-Bill (blend-ticket level, unchanged) ──────────────────
  INSERT INTO watchdog_flags (
    natural_key, flag_type, severity, entity_type, entity_id,
    invoice_id, customer_id, message, detail
  )
  SELECT DISTINCT ON (i.id)
    'double_bill:bt_invoice:' || i.id::text,
    'double_bill'::text,
    'warning'::text,
    'invoice'::text,
    i.id,
    i.id,
    i.customer_id,
    format(
      'Invoice %s may duplicate blend ticket — %s distinct invoice groups exist for this blend ticket',
      i.invoice_number,
      dup.group_count
    ),
    jsonb_build_object(
      'invoice_id',        i.id,
      'invoice_number',    i.invoice_number,
      'blend_ticket_id',   i.blend_ticket_id,
      'group_count',       dup.group_count
    )
  FROM invoices i
  JOIN (
    SELECT
      blend_ticket_id,
      COUNT(DISTINCT COALESCE(invoice_group_id::text, id::text)) AS group_count
    FROM invoices
    WHERE blend_ticket_id IS NOT NULL
      AND status NOT IN ('voided','cancelled')
      AND deleted_at IS NULL
    GROUP BY blend_ticket_id
    HAVING COUNT(DISTINCT COALESCE(invoice_group_id::text, id::text)) > 1
  ) dup ON dup.blend_ticket_id = i.blend_ticket_id
  WHERE i.status NOT IN ('voided','cancelled')
    AND i.deleted_at IS NULL
    AND i.job_id IS NULL
    AND p_job_id IS NULL
  ON CONFLICT (natural_key) WHERE natural_key IS NOT NULL DO UPDATE
    SET message    = EXCLUDED.message,
        detail     = EXCLUDED.detail,
        created_at = now()
    WHERE watchdog_flags.natural_key IS NOT NULL;

  -- ── FLAG 4: REI Not Cleared — based on ACTUAL applied records (GAP 3) ──────
  -- The window is now measured between ACTUAL application timestamps, resolved per
  -- (job, field) with this precedence, degrading gracefully:
  --   1. field-specific applied record:
  --        job_applied_records.application_date (+ start_weather_time)
  --        for a record linked to THIS field via job_applied_record_fields
  --   2. job-level applied record: the latest applied record for that job (any field)
  --   3. fallback: job_date + scheduled_time (when no applied record exists)
  -- "Actual entry" of the CURRENT job is resolved the same way; the prior product's
  -- rei_hours decides whether the window had cleared.
  INSERT INTO watchdog_flags (
    natural_key, flag_type, severity, entity_type, entity_id,
    job_id, product_id, field_id, customer_id, message, detail
  )
  SELECT DISTINCT ON (j.id, jf.field_id)
    'rei_not_cleared:job:' || j.id::text || ':field:' || jf.field_id::text,
    'rei_not_cleared'::text,
    'warning'::text,
    'job'::text,
    j.id,
    j.id,
    prior_j.prior_product_id,
    jf.field_id,
    j.customer_id,
    format(
      'Job %s entered field "%s" but the REI from job %s (%s, %s hours) may not have cleared',
      j.job_number,
      f.field_name,
      prior_j.job_number,
      prior_j.prior_product_name,
      prior_j.prior_rei_hours
    ),
    jsonb_build_object(
      'field_name',        f.field_name,
      'prior_product',     prior_j.prior_product_name,
      'prior_rei_hours',   prior_j.prior_rei_hours,
      'prior_job_number',  prior_j.job_number,
      'prior_applied_ts',  prior_j.prior_ts,
      'prior_ts_source',   prior_j.prior_ts_source,
      'this_applied_ts',   cur.this_ts,
      'this_ts_source',    cur.this_ts_source,
      'hours_since_prior',
        ROUND((EXTRACT(EPOCH FROM (cur.this_ts - prior_j.prior_ts)) / 3600)::numeric, 1)
    )
  FROM jobs j
  JOIN job_fields jf ON jf.job_id = j.id
  JOIN fields f ON f.id = jf.field_id
  -- Actual entry time of the CURRENT job onto THIS field (precedence 1→2→3).
  -- Use the EARLIEST (MIN) pass: re-entry risk is the FIRST time someone re-entered
  -- the field, so a later pass that happened after the REI cleared must NOT mask an
  -- earlier pass that occurred while the prior product's REI was still open.
  JOIN LATERAL (
    SELECT
      COALESCE(jarf_ts.ts, jrec_ts.ts,
               (j.job_date + COALESCE(j.scheduled_time, '00:00:00'::time))::timestamptz) AS this_ts,
      CASE WHEN jarf_ts.ts IS NOT NULL THEN 'applied_record_field'
           WHEN jrec_ts.ts IS NOT NULL THEN 'applied_record_job'
           ELSE 'scheduled' END AS this_ts_source
    FROM (
      -- field-specific record for the current job + this field (earliest real pass);
      -- only count a row that actually treated this field (applied_acres > 0).
      -- Time-of-day precedence: the record's start_weather_time, else the job's
      -- scheduled_time, else midnight — so a date-only record keeps a real time and
      -- doesn't collapse to 00:00 (which would hide same-day re-entry).
      SELECT MIN((r.application_date + COALESCE(r.start_weather_time, j.scheduled_time, '00:00:00'::time))::timestamptz) AS ts
      FROM job_applied_records r
      JOIN job_applied_record_fields rf ON rf.application_record_id = r.id AND rf.field_id = jf.field_id
      WHERE r.job_id = j.id AND rf.applied_acres > 0
    ) jarf_ts
    CROSS JOIN (
      -- job-level record for the current job (any field, earliest real pass).
      -- ONLY a legacy fallback: when the job records per-field child rows, an absent
      -- child for THIS field means the field wasn't covered — so don't borrow another
      -- field's time. Gate the fallback to jobs that have NO per-field child data at all.
      SELECT MIN((r.application_date + COALESCE(r.start_weather_time, j.scheduled_time, '00:00:00'::time))::timestamptz) AS ts
      FROM job_applied_records r
      WHERE r.job_id = j.id AND COALESCE(r.applied_acres, 0) > 0
        AND NOT EXISTS (
          SELECT 1 FROM job_applied_records r2
          JOIN job_applied_record_fields rf2 ON rf2.application_record_id = r2.id
          WHERE r2.job_id = j.id
        )
    ) jrec_ts
  ) cur ON true
  -- Most-recent PRIOR application on this same field (ANY product) whose REI hasn't
  -- cleared, judged by the PRIOR product's rei_hours and the PRIOR actual applied time.
  JOIN LATERAL (
    SELECT pj.id, pj.job_number, pj.job_date,
           prior_ts.ts          AS prior_ts,
           prior_ts.ts_source   AS prior_ts_source,
           pp.id AS prior_product_id, pp.product_name AS prior_product_name, prl.rei_hours AS prior_rei_hours
    FROM jobs pj
    JOIN job_fields pjf ON pjf.job_id = pj.id AND pjf.field_id = jf.field_id
    JOIN job_chemicals pjc ON pjc.job_id = pj.id
    JOIN products pp ON pp.id = pjc.product_id
    -- #2952: the prior job's kept REI when it kept one, else the product's.
    LEFT JOIN job_product_epa pk ON pk.job_id = pj.id AND pk.product_id = pjc.product_id
    CROSS JOIN LATERAL (SELECT CASE WHEN pk.label_source IS NOT NULL THEN pk.rei_hours ELSE pp.rei_hours END AS rei_hours) prl
    -- prior job's ACTUAL applied time onto this field (precedence 1→2→3)
    JOIN LATERAL (
      SELECT
        COALESCE(
          pjarf_ts.ts,
          pjrec_ts.ts,
          -- Scheduled fallback ONLY when the prior job has NO applied records at all.
          -- If it HAS records but none usable here (e.g. all AFTER the current entry —
          -- the prior job was actually sprayed later — or all 0-acre), we must NOT fall
          -- back to its scheduled time, or a job sprayed after this entry would be
          -- mistaken for a prior application. NULL ts → the outer predicate drops it.
          CASE WHEN NOT EXISTS (
                 SELECT 1 FROM job_applied_records r WHERE r.job_id = pj.id
               )
               THEN (pj.job_date + COALESCE(pj.scheduled_time, '00:00:00'::time))::timestamptz
          END
        ) AS ts,
        CASE WHEN pjarf_ts.ts IS NOT NULL THEN 'applied_record_field'
             WHEN pjrec_ts.ts IS NOT NULL THEN 'applied_record_job'
             ELSE 'scheduled' END AS ts_source
      FROM (
        -- field-specific PRIOR record; only count a row that actually treated this
        -- field (applied_acres > 0) — a 0-acre location row is not a real application.
        -- Bound to passes BEFORE the current entry: a prior job with a later pass that
        -- post-dates this entry must not have that after-current pass picked by MAX
        -- (which the outer prior_ts < cur.this_ts predicate would then reject wholesale,
        -- masking an earlier pass that IS within the REI window).
        -- Time-of-day precedence: record start time, else the prior job's scheduled
        -- time, else midnight (same rationale as the current-job block above).
        SELECT MAX((r.application_date + COALESCE(r.start_weather_time, pj.scheduled_time, '00:00:00'::time))::timestamptz) AS ts
        FROM job_applied_records r
        JOIN job_applied_record_fields rf ON rf.application_record_id = r.id AND rf.field_id = jf.field_id
        WHERE r.job_id = pj.id AND rf.applied_acres > 0
          AND (r.application_date + COALESCE(r.start_weather_time, pj.scheduled_time, '00:00:00'::time))::timestamptz < cur.this_ts
      ) pjarf_ts
      CROSS JOIN (
        -- job-level PRIOR record; only count a record with positive applied acres,
        -- and only the latest one BEFORE the current entry (same reason as above).
        -- Legacy fallback only: gate to prior jobs with NO per-field child data at all,
        -- so a prior job that DID record per-field rows but not for this field (i.e. it
        -- didn't treat this field) doesn't manufacture a window from another field's time.
        SELECT MAX((r.application_date + COALESCE(r.start_weather_time, pj.scheduled_time, '00:00:00'::time))::timestamptz) AS ts
        FROM job_applied_records r
        WHERE r.job_id = pj.id AND COALESCE(r.applied_acres, 0) > 0
          AND (r.application_date + COALESCE(r.start_weather_time, pj.scheduled_time, '00:00:00'::time))::timestamptz < cur.this_ts
          AND NOT EXISTS (
            SELECT 1 FROM job_applied_records r2
            JOIN job_applied_record_fields rf2 ON rf2.application_record_id = r2.id
            WHERE r2.job_id = pj.id
          )
      ) pjrec_ts
    ) prior_ts ON true
    WHERE pj.id <> j.id
      AND pj.deleted_at IS NULL
      AND pj.status IN ('completed','invoiced')
      AND prl.rei_hours IS NOT NULL
      AND prl.rei_hours > 0
      -- Exclude a prior job that AFFIRMATIVELY recorded NO real application on this
      -- field. Once a job records per-field child rows (job_applied_record_fields),
      -- those rows ARE the authoritative coverage list — a field absent from them, or
      -- present only at 0 acres, was NOT treated. In that case the scheduled fallback
      -- must NOT manufacture an REI window for this field. (A prior job with NO child
      -- rows at all is a legacy record → scheduled fallback still applies; absence of
      -- ALL child data ≠ a recorded "not this field".)
      AND NOT (
        EXISTS (
          SELECT 1 FROM job_applied_records r
          JOIN job_applied_record_fields rf ON rf.application_record_id = r.id
          WHERE r.job_id = pj.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM job_applied_records r
          JOIN job_applied_record_fields rf
            ON rf.application_record_id = r.id AND rf.field_id = jf.field_id
          WHERE r.job_id = pj.id AND rf.applied_acres > 0
        )
      )
      -- prior application must be strictly before the current entry, by ACTUAL time
      AND prior_ts.ts < cur.this_ts
      -- and the REI window must not yet have cleared at the current entry time
      AND EXTRACT(EPOCH FROM (cur.this_ts - prior_ts.ts)) / 3600 < prl.rei_hours
    ORDER BY prior_ts.ts DESC, prl.rei_hours DESC
    LIMIT 1
  ) prior_j ON true
  WHERE j.deleted_at IS NULL
    AND j.status IN ('completed','invoiced')
    AND (p_job_id IS NULL OR j.id = p_job_id)
    -- Symmetric to the prior-job guard: once the CURRENT job records per-field child
    -- rows, those rows are the authoritative coverage list. If THIS field is absent
    -- from them (or present only at 0 acres), the job never entered this field — so
    -- don't flag REI for it. (cur.this_ts may have borrowed another field's pass via
    -- the job-level path; this stops that borrowed time manufacturing a warning. A job
    -- with NO child rows at all stays on the legacy scheduled path.)
    AND NOT (
      EXISTS (
        SELECT 1 FROM job_applied_records r
        JOIN job_applied_record_fields rf ON rf.application_record_id = r.id
        WHERE r.job_id = j.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM job_applied_records r
        JOIN job_applied_record_fields rf
          ON rf.application_record_id = r.id AND rf.field_id = jf.field_id
        WHERE r.job_id = j.id AND rf.applied_acres > 0
      )
    )
  ON CONFLICT (natural_key) WHERE natural_key IS NOT NULL DO UPDATE
    SET message    = EXCLUDED.message,
        detail     = EXCLUDED.detail,
        created_at = now()
    WHERE watchdog_flags.natural_key IS NOT NULL;

  -- ── Return summary (count only active non-dismissed flags in scope) ────────
  SELECT COUNT(*) INTO v_inserted
  FROM watchdog_flags wf
  WHERE NOT EXISTS (
    SELECT 1 FROM watchdog_flag_dismissals d WHERE d.flag_id = wf.id
  )
  AND (p_job_id IS NULL OR wf.job_id = p_job_id);

  RETURN jsonb_build_object(
    'flags_total',   v_inserted,
    'flags_deleted', v_deleted,
    'scope',         CASE WHEN p_job_id IS NOT NULL THEN 'job:' || p_job_id::text ELSE 'all' END
  );
END;
$$;
-- caller-analysis: refresh_watchdog_flags :: grants unchanged (re-stated as in 20260630170000)
REVOKE EXECUTE ON FUNCTION refresh_watchdog_flags(uuid, numeric, numeric) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION refresh_watchdog_flags(uuid, numeric, numeric) TO authenticated;

DO $postflight$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.get_job_proof_data(uuid,uuid)'::regprocedure, 'b88455f598ae92f75c7b5a8b6cd56afe', ARRAY['search_path=public, extensions, pg_temp']),
      ('public.refresh_watchdog_flags(uuid,numeric,numeric)'::regprocedure, '264e2c3ed8dafef5eaed66d54152974b', ARRAY['search_path=public, pg_temp'])
    ) v(fn, body_md5, cfg)
  LOOP
    IF (SELECT pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.oid = r.fn) IS DISTINCT FROM 'postgres'
       OR NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = r.fn)
       OR (SELECT p.proconfig FROM pg_proc p WHERE p.oid = r.fn) IS DISTINCT FROM r.cfg
       OR (SELECT p.proacl::text FROM pg_proc p WHERE p.oid = r.fn)
          IS DISTINCT FROM (SELECT a.acl FROM job_label_readers_acl a WHERE a.fn = r.fn::text)
       OR (SELECT md5(replace(p.prosrc, E'\r', '')) FROM pg_proc p WHERE p.oid = r.fn) IS DISTINCT FROM r.body_md5 THEN
      RAISE EXCEPTION 'JOB_LABEL_READERS_POSTFLIGHT: % lost its owner, definer, search_path or grants, or is not the new pinned body', r.fn;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.proname IN ('get_job_proof_data', 'refresh_watchdog_flags')
              AND p.pronamespace = 'public'::regnamespace GROUP BY p.proname HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'JOB_LABEL_READERS_POSTFLIGHT: an extra overload appeared';
  END IF;
END
$postflight$;
