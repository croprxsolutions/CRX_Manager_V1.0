-- Season acres and blend reports do their own counting (#3231, Mason 2026-12-23).
-- Contract: docs/plans/2026-12-23-season-acres-report-CONTRACT.md
-- Record: docs/reference/migrations.d/20270504180000_field_season_acres_counts_settled_work.md
-- WHAT: re-creates two read-only office reports with the same names, arguments, owner and grants.
--   1. get_field_season_acres_report (from 20270423140000): only finished work with no open correction counts; an
--      undecided possible repeat, open work and work being corrected come back in a new `held` list with the reason;
--      Complete Job acres with no crew entry count field by field; a crew-added field is credited by its own split, or
--      to no grower when it has none; split shares add up to the pass exactly; acres only a blend ticket shows come
--      back in a new `blend_only` list, in no total; service totals keep each outside company apart.
--   2. get_field_blend_report (from 20270419180000): one line per unit whatever its letter case, a confirmed load whose
--      products were all corrected to zero stays listed, and products and vendors show their current name.
-- Read only: no table, column, row, price or permission changes. New keys only; every key returned before is still there.
-- ROLLBACK (its own reviewed forward migration): CREATE OR REPLACE both with the bodies named above.
SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
       WHERE p.oid = pg_catalog.to_regprocedure('public.get_field_season_acres_report(integer, uuid)'))
     IS DISTINCT FROM '0c5531c82fa7e161ba1b0d4e930828e5' THEN
    RAISE EXCEPTION 'SEASON_ACRES_SETTLED_PREFLIGHT: get_field_season_acres_report is not the 20270423140000 body';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
       WHERE p.oid = pg_catalog.to_regprocedure('public.get_field_blend_report(integer, date, date)'))
     IS DISTINCT FROM '8759a881b378c212d843a3e7880d3636' THEN
    RAISE EXCEPTION 'SEASON_ACRES_SETTLED_PREFLIGHT: get_field_blend_report is not the 20270419180000 body';
  END IF;
  IF pg_catalog.to_regprocedure('public._field_report_office_caller()') IS NULL
     OR pg_catalog.to_regprocedure('public.compute_season(date)') IS NULL
     OR pg_catalog.to_regprocedure('public._job_transfer_shares_20270207(uuid)') IS NULL
     OR pg_catalog.to_regprocedure('public._field_split_in_force_20270303(uuid, date)') IS NULL
     OR pg_catalog.to_regprocedure('public._field_job_open_correction(uuid)') IS NULL
     OR pg_catalog.to_regprocedure('public._field_work_pass_products(uuid)') IS NULL THEN
    RAISE EXCEPTION 'SEASON_ACRES_SETTLED_PREFLIGHT: a helper these reports read is missing';
  END IF;
END $preflight$;

-- One statement builds the whole answer, so rows, held passes, blend lines and totals are one snapshot.
--   rows        acres that count: one line per pass (or Complete Job field) and paying grower.
--   held        passes not counted, whole, with a reason: job_open, being_corrected, possible_repeat, no_field, office_filed_less.
--   blend_only  filed blend ticket acres its job does not show for that field. In no total.
--   acres, totals_by_grower, payer_not_known, totals_by_service   the totals of rows. The page shows these.
-- No price or cost column.
CREATE OR REPLACE FUNCTION public.get_field_season_acres_report(
  p_season integer,
  p_application_service_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT public._field_report_office_caller() THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  IF p_season IS NULL THEN RAISE EXCEPTION 'SEASON_REQUIRED'; END IF;

  WITH season_job AS MATERIALIZED (
    SELECT j.id, j.job_number, j.customer_id, c.farm_name AS customer_name,
           j.status IN ('completed', 'invoiced') AS finished,
           public._field_job_open_correction(j.id) IS NOT NULL AS being_corrected,
           j.application_service_id, s.name AS application_service_name,
           j.application_service_vendor_id AS outside_vendor_id, vn.name AS outside_vendor_name,
           COALESCE(j.application_service_bills_customer, false) AS billed_by_crx  -- no service: no application fee
      FROM public.jobs j
      JOIN public.customers c ON c.id = j.customer_id
      LEFT JOIN public.application_services s ON s.id = j.application_service_id
      LEFT JOIN public.vendors vn ON vn.id = j.application_service_vendor_id
     -- A legacy job with no stored season counts in the season of its date (the season calendar's rule). Written this way, and
     -- with `counts` below, so PostgreSQL can estimate the rows: guessing a handful made a large season take over 8 seconds.
     WHERE (j.season = p_season OR (j.season IS NULL AND public.compute_season(COALESCE(j.job_date, j.created_at::date)) = p_season))
       AND j.deleted_at IS NULL AND j.status <> 'cancelled'
       AND (p_application_service_id IS NULL OR j.application_service_id = p_application_service_id)
  ), crew AS (
    -- An older entry with acres only on the record (no per-field rows) is one line with no field (Sol gate r2).
    SELECT r.id AS record_id, f.id AS record_field_id, r.job_id, COALESCE(r.spray_date, r.application_date) AS day,
           f.field_id, COALESCE(f.extra_field, false) AS extra_field, f.extra_field_note AS note, r.review_decision,
           -- Acres are read to a millionth everywhere, so the lines sent back always add up to the totals sent back. Whether
           -- there were any is asked of the acres as saved, as the close check does.
           round(saved.acres, 6) AS acres, saved.acres AS saved_acres, saved.acres > 0 AS sprayed
      FROM public.job_applied_records r
      JOIN season_job j ON j.id = r.job_id
      LEFT JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
      CROSS JOIN LATERAL (SELECT COALESCE(CASE WHEN f.id IS NULL THEN r.applied_acres ELSE f.applied_acres END, 0) AS acres) saved
     WHERE r.review_decision IS DISTINCT FROM 'removed'
  ), completion AS MATERIALIZED (
    -- What Complete Job saved: one record for a job, because a job is completed once (its status only moves forward). A crew
    -- pass's own spray record names its pass and is not one of these.
    SELECT DISTINCT ON (ar.source_id) ar.id, ar.record_number, ar.source_id AS job_id, ar.application_date AS day, ar.total_acres,
           ar.sprayed_revision IS NOT NULL AS sprayed_acres_filed
      FROM public.application_records ar
      JOIN season_job j ON j.id = ar.source_id AND j.finished
     WHERE ar.source_type = 'job' AND ar.job_applied_record_id IS NULL
     ORDER BY ar.source_id, (ar.sprayed_revision IS NULL), ar.created_at, ar.id
  ), completed_field AS MATERIALIZED (
    SELECT cr.id AS record_id, cr.record_number, cr.job_id, cr.day, arf.field_id, round(sum(arf.acres), 6) AS acres
      FROM completion cr JOIN public.application_record_fields arf ON arf.application_record_id = cr.id
     GROUP BY cr.id, cr.record_number, cr.job_id, cr.day, arf.field_id HAVING sum(arf.acres) > 0
    UNION ALL
    -- A job with no fields: its record has one total, and names no field
    SELECT cr.id, cr.record_number, cr.job_id, cr.day, NULL, round(cr.total_acres, 6)
      FROM completion cr
     WHERE cr.total_acres > 0
       AND NOT EXISTS (SELECT 1 FROM public.application_record_fields arf WHERE arf.application_record_id = cr.id)
  ), filed AS MATERIALIZED (
    -- The acres each field was finished with, 0 included. A record from before sprayed acres were kept is billed from the plan: not here.
    SELECT cr.job_id, arf.field_id, sum(arf.acres) AS acres
      FROM completion cr JOIN public.application_record_fields arf ON arf.application_record_id = cr.id
     WHERE cr.sprayed_acres_filed GROUP BY cr.job_id, arf.field_id
  ), pass AS MATERIALIZED (
    SELECT c.*, j.finished, j.being_corrected,
           -- the rule the close check uses: an undecided pass while another live pass has its job, field and day
           c.review_decision IS NULL AND c.sprayed AND c.field_id IS NOT NULL
             AND count(*) FILTER (WHERE c.sprayed) OVER (PARTITION BY c.job_id, c.field_id, c.day) > 1 AS may_repeat,
           EXISTS (SELECT 1 FROM completed_field cf WHERE cf.job_id = c.job_id) AS has_completion
      FROM crew c JOIN season_job j ON j.id = c.job_id
     WHERE c.sprayed OR (c.record_field_id IS NOT NULL AND c.field_id IS NULL)  -- a note with no field stays listed
  ), sorted AS MATERIALIZED (
    SELECT p.*, CASE
             WHEN NOT p.finished THEN 'job_open'
             WHEN p.being_corrected THEN 'being_corrected'
             WHEN p.may_repeat THEN 'possible_repeat'
             -- Complete Job counts this job's acres, so these may be the same ones
             WHEN p.field_id IS NULL AND p.sprayed AND p.has_completion THEN 'no_field'
           END AS first_reason
      FROM pass p
  ), judged AS MATERIALIZED (
    -- Finished with fewer acres than its crew entries show: the filed acres count, as on the spray record, stock and bill (Mason,
    -- 2026-12-31). The entries are listed instead of counted, so the Complete Job line below is the whole field.
    SELECT q.*, q.held_reason IS NULL AS counts FROM (SELECT w.*,
             COALESCE(w.first_reason, CASE WHEN round(w.crew_acres, 6) > round(w.filed_acres, 6) THEN 'office_filed_less' END) AS held_reason
        FROM (SELECT s.*, fd.acres AS filed_acres,
                     sum(s.saved_acres) FILTER (WHERE s.first_reason IS NULL) OVER (PARTITION BY s.job_id, s.field_id) AS crew_acres
                FROM sorted s LEFT JOIN filed fd ON fd.job_id = s.job_id AND fd.field_id = s.field_id) w) q
  ), logged AS MATERIALIZED (
    SELECT g.job_id, g.field_id, sum(g.acres) AS acres FROM judged g WHERE g.counts GROUP BY g.job_id, g.field_id
  ), completed_left AS MATERIALIZED (
    -- Complete Job acres above what counted crew entries show for that field. A total with no field is the whole job's, so
    -- every counted entry on the job is part of it.
    SELECT cf.*, greatest(cf.acres - COALESCE(CASE WHEN cf.field_id IS NULL THEN on_job.acres ELSE on_field.acres END, 0), 0) AS acres_left
      FROM completed_field cf
      JOIN season_job j ON j.id = cf.job_id AND NOT j.being_corrected
      LEFT JOIN logged on_field ON on_field.job_id = cf.job_id AND on_field.field_id = cf.field_id
      LEFT JOIN (SELECT l.job_id, sum(l.acres) AS acres FROM logged l GROUP BY l.job_id) on_job ON on_job.job_id = cf.job_id
  ), counted AS MATERIALIZED (
    SELECT row_number() OVER () AS line_no, x.* FROM (
      SELECT 'crew'::text AS source, g.record_id, ar.record_number, g.record_field_id, g.job_id, g.day, g.field_id, g.extra_field, g.note, g.acres
        FROM judged g
        LEFT JOIN public.application_records ar ON ar.job_applied_record_id = g.record_id  -- a closed job's pass is filed under its own number
       WHERE g.counts
      UNION ALL
      SELECT 'complete_job', cl.record_id, cl.record_number, NULL, cl.job_id, cl.day, cl.field_id, false, NULL, cl.acres_left
        FROM completed_left cl WHERE cl.acres_left > 0
    ) x
  ), share AS MATERIALIZED (
    -- Who pays for each field on the job: the job's saved split, else Field Setup's, as Create Invoice bills a job
    -- finished with Complete Job. A field with no split is the job's customer's here; Create Invoice stops until one is set.
    SELECT jf.job_id, jf.field_id, COALESCE(s.customer_id, j.customer_id) AS customer_id,
           COALESCE(s.split_pct, 100) AS weight, COALESCE(s.is_primary, true) AS is_primary
      FROM season_job j
      JOIN public.job_fields jf ON jf.job_id = j.id
      LEFT JOIN LATERAL (SELECT ts.customer_id, ts.split_pct, ts.is_primary
                           FROM public._job_transfer_shares_20270207(j.id) ts
                          WHERE ts.field_id = jf.field_id) s ON true
     WHERE j.id IN (SELECT ct.job_id FROM counted ct)
  ), payer AS (
    SELECT ct.line_no, s.customer_id, s.weight, s.is_primary
      FROM counted ct JOIN share s ON s.job_id = ct.job_id AND s.field_id = ct.field_id
     WHERE NOT ct.extra_field
    UNION ALL
    -- A field the crew added, or one no longer on the job: its own split on the spray day. None: no payer. An imported split
    -- shows who paid on the day it was imported, so it proves nothing for that day or before (batchReportPayers.ts too).
    SELECT ct.line_no, sp.customer_id, sp.application_share_micro_pct, false
      FROM counted ct
      JOIN public.field_billing_split_payers sp
        ON sp.version_id = public._field_split_in_force_20270303(ct.field_id, ct.day) AND sp.application_share_micro_pct > 0
      JOIN public.field_billing_split_versions sv ON sv.id = sp.version_id
     WHERE ct.field_id IS NOT NULL AND (sv.history_known OR ct.day > (sv.created_at AT TIME ZONE 'America/Chicago')::date)
       AND (ct.extra_field OR NOT EXISTS (SELECT 1 FROM share s WHERE s.job_id = ct.job_id AND s.field_id = ct.field_id))
    UNION ALL
    -- No field named: known only when one grower pays for the whole job. A job with no fields is its customer's, as billed.
    SELECT ct.line_no, COALESCE(one.customer_id, j.customer_id), 100, true
      FROM counted ct
      JOIN season_job j ON j.id = ct.job_id
      CROSS JOIN LATERAL (SELECT count(DISTINCT s.customer_id) AS payers, min(s.customer_id::text)::uuid AS customer_id
                            FROM share s WHERE s.job_id = ct.job_id) one
     WHERE ct.field_id IS NULL AND one.payers <= 1
  ), portion AS (
    -- Whole millionths of an acre by largest remainder, so the shares always add up to the pass. div() is exact.
    SELECT d.line_no, d.customer_id, d.payers, d.whole, sum(d.whole) OVER (PARTITION BY d.line_no) AS whole_total,
           row_number() OVER (PARTITION BY d.line_no ORDER BY d.due - d.whole * d.total_weight DESC, d.is_primary DESC, d.customer_id) AS turn
      FROM (SELECT w.*, div(w.due, w.total_weight) AS whole
              FROM (SELECT p.line_no, p.customer_id, p.is_primary, ct.acres * 1000000 * p.weight AS due,
                           count(*) OVER (PARTITION BY p.line_no) AS payers, sum(p.weight) OVER (PARTITION BY p.line_no) AS total_weight
                      FROM payer p JOIN counted ct ON ct.line_no = p.line_no) w) d
  ), entry AS MATERIALIZED (
    SELECT ct.source, ct.record_id, ct.record_number, ct.record_field_id, ct.day AS application_date, ct.job_id, j.job_number,
           po.customer_id AS grower_id,
           COALESCE(gc.farm_name, CASE WHEN ct.field_id IS NULL THEN 'No field recorded: check who pays'
                                       WHEN ct.extra_field THEN 'Crew-added field: check who pays'
                                       ELSE 'Field not on the job: check who pays' END) AS grower_name,
           ct.field_id, fl.field_name, ct.note,
           trim_scale(CASE WHEN COALESCE(po.payers, 1) = 1 THEN ct.acres
                           ELSE (po.whole + CASE WHEN po.turn <= ct.acres * 1000000 - po.whole_total THEN 1 ELSE 0 END) / 1000000 END) AS acres,
           j.application_service_id, j.application_service_name, j.outside_vendor_id, j.outside_vendor_name, j.billed_by_crx
      FROM counted ct
      JOIN season_job j ON j.id = ct.job_id
      LEFT JOIN portion po ON po.line_no = ct.line_no
      LEFT JOIN public.customers gc ON gc.id = po.customer_id
      LEFT JOIN public.fields fl ON fl.id = ct.field_id
  ), tank AS MATERIALIZED (
    -- What was in the tank for each counted pass, once per pass; Complete Job has no tank.
    SELECT x.record_id, public._field_work_pass_products(x.record_id) AS products
      FROM (SELECT DISTINCT ct.record_id FROM counted ct WHERE ct.source = 'crew') x
  ), blend AS (
    SELECT ar.id AS record_id, ar.record_number, ar.application_date, j.id AS job_id, j.job_number, c.farm_name AS customer_name,
           b.field_id, fl.field_name, round(b.acres, 6) AS acres,
           s.id AS application_service_id, s.name AS application_service_name,
           vn.id AS outside_vendor_id, vn.name AS outside_vendor_name,
           -- The job has acres in the totals, and they or the ticket name no field: they may be the same acres
           CASE WHEN in_totals.job_id IS NOT NULL AND (b.field_id IS NULL OR in_totals.no_field) THEN 'may_be_job_acres' ELSE 'ticket_only' END AS reason
      FROM public.application_records ar
      LEFT JOIN public.blend_tickets bt ON bt.id = ar.source_id
      -- a cancelled or deleted job is no job here: its filed ticket still stands
      LEFT JOIN public.jobs j ON j.id = bt.job_id AND j.deleted_at IS NULL AND j.status <> 'cancelled'
      JOIN public.customers c ON c.id = ar.customer_id
      CROSS JOIN LATERAL (
        SELECT arf.field_id, sum(arf.acres) AS acres FROM public.application_record_fields arf
         WHERE arf.application_record_id = ar.id GROUP BY arf.field_id
        UNION ALL
        -- No acres by field: the ticket's own total. With fields listed at 0 nothing says which field it is for.
        SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM public.application_record_fields arf WHERE arf.application_record_id = ar.id) THEN ar.field_id END,
               ar.total_acres
         WHERE NOT EXISTS (SELECT 1 FROM public.application_record_fields arf WHERE arf.application_record_id = ar.id AND arf.acres > 0)) b
      LEFT JOIN (SELECT ct.job_id, bool_or(ct.field_id IS NULL) AS no_field FROM counted ct WHERE ct.acres > 0 GROUP BY ct.job_id) in_totals
             ON in_totals.job_id = j.id
      LEFT JOIN public.fields fl ON fl.id = b.field_id
      -- a ticket on a live job follows the job, even when the job picked no service; with no job, its own service's company
      LEFT JOIN public.application_services s ON s.id = CASE WHEN j.id IS NULL THEN bt.application_service_id ELSE j.application_service_id END
      LEFT JOIN public.vendors vn ON vn.id = CASE WHEN j.id IS NULL THEN s.outside_vendor_id ELSE j.application_service_vendor_id END
     WHERE ar.source_type = 'blend_ticket' AND b.acres > 0
       -- a ticket on a live job is in the job's season, beside the acres it may repeat
       AND CASE WHEN j.id IS NULL THEN COALESCE(ar.season, public.compute_season(ar.application_date))
                ELSE COALESCE(j.season, public.compute_season(COALESCE(j.job_date, j.created_at::date))) END = p_season
       AND (p_application_service_id IS NULL OR s.id = p_application_service_id)
       -- the job's own acres for the field are already in rows or held
       AND NOT EXISTS (SELECT 1 FROM (SELECT g.job_id, g.field_id FROM judged g WHERE g.sprayed
                                      UNION ALL SELECT cf.job_id, cf.field_id FROM completed_field cf) shown
                        WHERE shown.job_id = j.id AND shown.field_id = b.field_id)
  ), part AS MATERIALIZED (
    -- Counted acres by service, outside company and payer. Every total below adds these up.
    SELECT application_service_id, application_service_name, outside_vendor_id, outside_vendor_name, grower_id, grower_name, sum(acres) AS acres
      FROM entry GROUP BY 1, 2, 3, 4, 5, 6
  )
  SELECT jsonb_build_object(
    'season', p_season,
    'application_service_id', p_application_service_id,
    'rows', COALESCE((SELECT jsonb_agg(to_jsonb(e) || jsonb_build_object('products', COALESCE(t.products, '[]'::jsonb))
                               ORDER BY e.application_date, e.grower_name, e.field_name, e.job_number, e.record_id, e.record_field_id, e.grower_id)
                        FROM entry e LEFT JOIN tank t ON e.source = 'crew' AND t.record_id = e.record_id), '[]'::jsonb),
    'held', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'record_id', g.record_id, 'record_number', ar.record_number, 'record_field_id', g.record_field_id, 'application_date', g.day,
          'job_id', g.job_id, 'job_number', j.job_number, 'customer_name', j.customer_name,
          'field_id', g.field_id, 'field_name', fl.field_name, 'note', g.note, 'acres', trim_scale(g.acres),
          'reason', g.held_reason, 'may_repeat', g.may_repeat,
          -- a fact, not a verdict: Complete Job acres in rows for this field, or for the whole job when either names no field
          'completed_acres_in_totals', trim_scale(CASE WHEN g.field_id IS NULL THEN COALESCE(on_job.acres, 0)
             ELSE COALESCE(on_field.acres_left, 0) + COALESCE(on_job.no_field, 0) END),
          'application_service_id', j.application_service_id, 'application_service_name', j.application_service_name,
          'outside_vendor_id', j.outside_vendor_id, 'outside_vendor_name', j.outside_vendor_name)
          ORDER BY g.day, j.job_number, fl.field_name, g.record_id, g.record_field_id)
        FROM judged g JOIN season_job j ON j.id = g.job_id LEFT JOIN public.fields fl ON fl.id = g.field_id
        LEFT JOIN public.application_records ar ON ar.job_applied_record_id = g.record_id
        LEFT JOIN completed_left on_field ON on_field.job_id = g.job_id AND on_field.field_id = g.field_id
        LEFT JOIN (SELECT cl.job_id, sum(cl.acres_left) AS acres, sum(cl.acres_left) FILTER (WHERE cl.field_id IS NULL) AS no_field
                     FROM completed_left cl GROUP BY cl.job_id) on_job ON on_job.job_id = g.job_id
       WHERE g.held_reason IS NOT NULL), '[]'::jsonb),
    'blend_only', COALESCE((SELECT jsonb_agg(to_jsonb(b) || jsonb_build_object('acres', trim_scale(b.acres))
          ORDER BY b.application_date, b.record_number, b.field_name, b.field_id) FROM blend b), '[]'::jsonb),
    -- Totals: the whole report's, then the same three for each service and outside company. Acres whose payer is not known
    -- are in acres and in payer_not_known, never in totals_by_grower: acres = growers + payer_not_known.
    'acres', (SELECT COALESCE(trim_scale(sum(acres)), 0) FROM part),
    'totals_by_grower', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'grower_id', t.grower_id, 'grower_name', t.grower_name, 'acres', t.acres) ORDER BY t.grower_name, t.grower_id)
        FROM (SELECT grower_id, grower_name, trim_scale(sum(acres)) AS acres FROM part
               WHERE grower_id IS NOT NULL GROUP BY grower_id, grower_name) t), '[]'::jsonb),
    'payer_not_known', COALESCE((SELECT jsonb_agg(jsonb_build_object('reason', t.reason, 'acres', t.acres) ORDER BY t.reason)
        FROM (SELECT grower_name AS reason, trim_scale(sum(acres)) AS acres FROM part
               WHERE grower_id IS NULL GROUP BY grower_name) t), '[]'::jsonb),
    'totals_by_service', COALESCE((SELECT jsonb_agg(to_jsonb(t)
          ORDER BY t.application_service_name NULLS LAST, t.application_service_id, t.outside_vendor_name NULLS FIRST, t.outside_vendor_id)
        FROM (SELECT application_service_id, application_service_name, outside_vendor_id, outside_vendor_name,
                     trim_scale(sum(acres)) AS acres,
                     COALESCE(jsonb_agg(jsonb_build_object('grower_id', grower_id, 'grower_name', grower_name, 'acres', trim_scale(acres))
                       ORDER BY grower_name, grower_id) FILTER (WHERE grower_id IS NOT NULL), '[]'::jsonb) AS totals_by_grower,
                     COALESCE(jsonb_agg(jsonb_build_object('reason', grower_name, 'acres', trim_scale(acres))
                       ORDER BY grower_name) FILTER (WHERE grower_id IS NULL), '[]'::jsonb) AS payer_not_known
                FROM part GROUP BY 1, 2, 3, 4) t), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$function$;
ALTER FUNCTION public.get_field_season_acres_report(integer, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_field_season_acres_report(integer, uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_field_season_acres_report(integer, uuid) TO authenticated;

-- Blend report (S34): one row per load, product, unit and source from each load's current mix
-- (carried-in rows are counted on the load they were mixed in), for loads confirmed in the Central
-- date range that carried at least one job of the season. A shared load lists all its jobs and
-- growers in one row, so its amount is never repeated. work lists the passes that sprayed from the load (2.2
-- segments; review-removed passes and cancelled or deleted jobs left out), so a load with no work shows [].
CREATE OR REPLACE FUNCTION public.get_field_blend_report(
  p_season integer,
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT public._field_report_office_caller() THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  IF p_season IS NULL THEN RAISE EXCEPTION 'SEASON_REQUIRED'; END IF;
  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_to < p_from THEN RAISE EXCEPTION 'DATE_RANGE_INVALID'; END IF;

  WITH load AS (
    SELECT l.id, l.current_revision_id, l.confirmed_at,
           (l.confirmed_at AT TIME ZONE 'America/Chicago')::date AS load_date,
           l.vehicle_id, v.vehicle_name,
           -- did any tank its carried-in gallons came from hold product, as corrected? (carried water is not product)
           l.carried_in_gallons > 0 AND EXISTS (
             WITH RECURSIVE tank(id, depth) AS (
               SELECT l.carried_in_from_load_id, 1
               UNION ALL
               SELECT t.carried_in_from_load_id, tank.depth + 1 FROM tank JOIN public.field_loads t ON t.id = tank.id
                WHERE t.carried_in_gallons > 0 AND tank.depth < 100
             ) SELECT 1 FROM tank JOIN public.field_loads t ON t.id = tank.id
                 JOIN public.field_load_inputs ti ON ti.revision_id = t.current_revision_id AND ti.input_amount > 0) AS carried_product
      FROM public.field_loads l
      JOIN public.vehicles v ON v.id = l.vehicle_id
     WHERE (p_from IS NULL OR (l.confirmed_at AT TIME ZONE 'America/Chicago')::date >= p_from)
       AND (p_to IS NULL OR (l.confirmed_at AT TIME ZONE 'America/Chicago')::date <= p_to)
       AND EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
                    WHERE lj.load_id = l.id AND COALESCE(j.season, public.compute_season(COALESCE(j.job_date, j.created_at::date))) = p_season
                      AND j.deleted_at IS NULL AND j.status <> 'cancelled')
  ), input AS (
    -- Products and vendors by their current name, so a rename never shows two; the unit in the product's own spelling.
    SELECT ld.id AS load_id, ld.load_date, ld.confirmed_at, ld.vehicle_id, ld.vehicle_name,
           i.product_id, COALESCE(p.product_name, i.product_name) AS product_name, i.input_amount,
           CASE WHEN lower(btrim(p.inventory_unit)) = lower(btrim(i.input_unit)) THEN btrim(p.inventory_unit)
                ELSE lower(btrim(i.input_unit)) END AS unit,
           i.source_customer_supplied AS customer_supplied, i.source_vendor_id,
           CASE WHEN i.source_customer_supplied THEN '(customer)'
                WHEN i.source_vendor_id IS NULL THEN 'CRX stock'
                ELSE COALESCE(vn.name, i.source_vendor_name) END AS sourced_from,
           ld.carried_product OR bool_or(i.input_amount > 0) OVER (PARTITION BY ld.id) AS load_has_product
      FROM load ld
      JOIN public.field_load_inputs i ON i.revision_id = ld.current_revision_id
      LEFT JOIN public.products p ON p.id = i.product_id
      LEFT JOIN public.vendors vn ON vn.id = i.source_vendor_id
     WHERE NOT i.is_carried_in
  ), line AS (
    SELECT i.load_id, i.load_date, i.confirmed_at, i.vehicle_id, i.vehicle_name, i.product_id, max(i.product_name) AS product_name,
           i.unit, sum(i.input_amount) AS amount, i.customer_supplied, i.source_vendor_id, max(i.sourced_from) AS sourced_from
      FROM input i
     -- A line corrected to zero was not in the tank. A load where every line was is still a load, so it stays at zero, unless
     -- the tank held carried-in product: that counts on the load it was mixed in.
     WHERE i.input_amount > 0 OR NOT i.load_has_product
     GROUP BY i.load_id, i.load_date, i.confirmed_at, i.vehicle_id, i.vehicle_name, i.product_id, i.unit, i.customer_supplied, i.source_vendor_id
  )
  SELECT jsonb_build_object(
    'season', p_season, 'from', p_from, 'to', p_to,
    'rows', COALESCE(jsonb_agg(jsonb_build_object(
        'load_id', ln.load_id, 'load_date', ln.load_date, 'vehicle_id', ln.vehicle_id, 'vehicle_name', ln.vehicle_name,
        'jobs', (SELECT jsonb_agg(jsonb_build_object('job_id', j.id, 'job_number', j.job_number,
                    'grower_id', c.id, 'grower_name', c.farm_name) ORDER BY j.job_number)
                   FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
                   JOIN public.customers c ON c.id = j.customer_id
                  WHERE lj.load_id = ln.load_id AND j.deleted_at IS NULL AND j.status <> 'cancelled'),
        'work', COALESCE((SELECT jsonb_agg(jsonb_build_object('record_id', r.id, 'job_id', j.id, 'job_number', j.job_number,
                    'spray_date', COALESCE(r.spray_date, r.application_date), 'field_id', rf.field_id,
                    'field_name', f.field_name, 'acres', sg.applied_acres)
                    ORDER BY COALESCE(r.spray_date, r.application_date), j.job_number, f.field_name, sg.id)
                   FROM public.job_applied_record_segments sg
                   JOIN public.job_applied_record_fields rf ON rf.id = sg.record_field_id
                   JOIN public.job_applied_records r ON r.id = rf.application_record_id
                   JOIN public.jobs j ON j.id = r.job_id
                   LEFT JOIN public.fields f ON f.id = rf.field_id
                  WHERE sg.load_id = ln.load_id AND r.review_decision IS DISTINCT FROM 'removed'
                    AND j.deleted_at IS NULL AND j.status <> 'cancelled'), '[]'::jsonb),
        'product_id', ln.product_id, 'product_name', ln.product_name, 'amount', ln.amount, 'unit', ln.unit,
        'sourced_from', ln.sourced_from, 'source_vendor_id', ln.source_vendor_id,
        'customer_supplied', ln.customer_supplied)
      ORDER BY ln.confirmed_at, ln.load_id, ln.product_name, ln.sourced_from, ln.unit), '[]'::jsonb)
  ) INTO v_result
  FROM line ln;
  RETURN v_result;
END;
$function$;
ALTER FUNCTION public.get_field_blend_report(integer, date, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_field_blend_report(integer, date, date) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_field_blend_report(integer, date, date) TO authenticated;

DO $postflight$
DECLARE
  v_signature text;
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('get_field_season_acres_report', 'get_field_blend_report')) <> 2 THEN
    RAISE EXCEPTION 'SEASON_ACRES_SETTLED_POSTFLIGHT: each report must have exactly one version';
  END IF;
  FOREACH v_signature IN ARRAY ARRAY['public.get_field_season_acres_report(integer, uuid)', 'public.get_field_blend_report(integer, date, date)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid = v_signature::regprocedure AND p.prosecdef
                      AND p.provolatile = 's' AND p.proowner = 'postgres'::regrole AND p.proconfig @> ARRAY['search_path=public, pg_temp'])
       OR has_function_privilege('anon', v_signature, 'EXECUTE')
       OR has_function_privilege('service_role', v_signature, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', v_signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'SEASON_ACRES_SETTLED_POSTFLIGHT: % has the wrong owner, settings or grants', v_signature;
    END IF;
  END LOOP;
END $postflight$;
