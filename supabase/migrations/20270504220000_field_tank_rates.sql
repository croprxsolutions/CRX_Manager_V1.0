-- 20270504220000_field_tank_rates
-- A tank that ran dry, but whose gallons per acre do not add up (Mason, 2026-12-26: "Warn, still let them close").
-- For a tank the job already flags as not accounted for (TANK_UNACCOUNTED), get_field_job_usage now also says, per pass and
-- product, the rate the spray record counts and the higher rate it would be if the whole tank, less its recorded leftover,
-- went on the acres sprayed, and whether only that higher rate is over the label maximum.
-- Contract: docs/plans/2026-12-26-field-tank-rates-CONTRACT.md.
--
-- Information only. Nothing here writes, and closing, the filed record, billing, stock and label notes read none of it.
-- 1. _field_job_tank_rates(job): new, private, read only. It takes the flagged tanks from _field_job_flags, the record's own line
--    from _field_work_pass_products and the label maximum from _field_job_label_check, so it cannot disagree with any of the three.
--    It works on either body of _field_job_label_check (20270502010000 or a later one) and replaces none of them.
-- 2. get_field_job_usage(job): 20270502010000's body with one more key, tank_rates. Same arguments, owner, setting and grants.
--
-- caller-analysis: get_field_job_usage :: useFieldWork (the job page's Applied tab) calls it signed in; authenticated is granted again below, and anon and service_role never had it.
-- ROLLBACK: scripts/smoke/field-tank-rates-reverse.sql (one transaction). No data depends on this file.
-- actor-binding-check: exempt (no public RPC takes an actor; the caller is read from auth.uid())

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE _field_tank_rates_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
BEGIN
  -- Run statement by statement, the marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp._field_tank_rates_tx') IS NULL THEN
    RAISE EXCEPTION 'FIELD_TANK_RATES_PREFLIGHT: run this file as one transaction';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = '_field_job_tank_rates') THEN
    RAISE EXCEPTION 'FIELD_TANK_RATES_PREFLIGHT: this migration was already applied, or another function has its name';
  END IF;
  IF to_regprocedure('public.get_field_job_usage(uuid)') IS NULL OR to_regprocedure('public._field_job_flags(uuid)') IS NULL
     OR to_regprocedure('public._field_job_label_check(uuid)') IS NULL OR to_regprocedure('public._field_job_label_unit(text,text)') IS NULL
     OR to_regprocedure('public._field_work_pass_products(uuid)') IS NULL THEN
    RAISE EXCEPTION 'FIELD_TANK_RATES_PREFLIGHT: apply 20270502010000 (planned and actual usage) first';
  END IF;
  -- The body replaced below must be the reviewed one, with its owner, setting and grants.
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.get_field_job_usage(uuid)'::regprocedure
       AND md5(replace(p.prosrc, chr(13), '')) = '0817560a8b4671db605da9be6a48576c' AND p.prosecdef AND p.provolatile = 's'
       AND p.proowner = 'postgres'::regrole AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'authenticated=X/postgres postgres=X/postgres')
     OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = 'get_field_job_usage') <> 1 THEN
    RAISE EXCEPTION 'FIELD_TANK_RATES_PREFLIGHT: get_field_job_usage is not the body, setting or grants 20270502010000 wrote';
  END IF;
END
$preflight$;

-- One row per flagged tank, pass of this job that sprayed it, and product. All rates are per acre.
--   record_rate      what the spray record says for the pass and product, over every tank the pass used
--   tank_rate        the part of the pass sprayed from this tank, as the record counts it; the same number when the pass used one tank
--   whole_tank_rate  tank_rate x (gallons held - leftover) / (gallons all passes of all jobs sprayed from it)
--   rate_unit        the unit the record prints, for the three above
--   label_rate, label_whole_tank_rate   tank_rate and whole_tank_rate in the label maximum's unit; NULL without a maximum, or when
--                    the units cannot be compared (label_unchecked lists that pass)
--   over_only_if_whole   the pass is not over the label maximum as recorded, on any of its tanks, but would be at the higher rate
-- A pass that used two tanks is read tank by tank: only the flagged tank's own part is raised.
-- A product whose dose the record cannot work out has no row: the job cannot close until that is fixed.
CREATE FUNCTION public._field_job_tank_rates(p_job_id uuid)
RETURNS TABLE(load_id uuid, record_id uuid, product_id uuid, product_name text, record_rate numeric, tank_rate numeric,
  whole_tank_rate numeric, rate_unit text, label_rate numeric, label_whole_tank_rate numeric, max_rate numeric,
  max_rate_unit text, over_only_if_whole boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH flagged AS MATERIALIZED (
    SELECT l.id AS load_id, l.finished_gallons + l.carried_in_gallons AS held, l.carried_in_from_load_id, l.carried_in_gallons,
           l.finished_gallons + l.carried_in_gallons - COALESCE(l.leftover_gallons, 0) AS gone
      FROM jsonb_array_elements(public._field_job_flags(p_job_id)) x JOIN public.field_loads l ON l.id = (x ->> 'load_id')::uuid
     WHERE x ->> 'code' = 'TANK_UNACCOUNTED'
  ), sprayed AS (
    -- Every job's passes on the tank, as the flag counts them.
    SELECT s.load_id, sum(s.applied_acres * r.carrier_rate_gpa) AS gallons
      FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id = s.record_field_id
      JOIN public.job_applied_records r ON r.id = f.application_record_id
     WHERE s.load_id IN (SELECT flagged.load_id FROM flagged) AND r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres > 0
     GROUP BY s.load_id
  ), seg AS (
    SELECT r.id AS record_id, s.id AS segment_id, s.sprayed_revision_id, t.load_id, t.carried_in_from_load_id, t.carried_in_gallons,
           r.carrier_rate_gpa / t.held AS per_acre, t.gone / sp.gallons AS raise
      FROM flagged t JOIN sprayed sp ON sp.load_id = t.load_id JOIN public.job_applied_record_segments s ON s.load_id = t.load_id
      JOIN public.job_applied_record_fields f ON f.id = s.record_field_id JOIN public.job_applied_records r ON r.id = f.application_record_id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres > 0
  ), lines AS (
    -- The record's own line for each product: one per product, its unit and the unit it prints its rate in.
    SELECT p.record_id, (e ->> 'product_id')::uuid AS product_id, e ->> 'product_name' AS product_name, e ->> 'unit' AS unit,
           (e ->> 'rate_per_acre')::numeric AS rate, e ->> 'rate_unit' AS rate_unit, pr.product_form::text AS form
      FROM (SELECT DISTINCT seg.record_id FROM seg) p CROSS JOIN LATERAL jsonb_array_elements(public._field_work_pass_products(p.record_id)) e
      JOIN public.products pr ON pr.id = (e ->> 'product_id')::uuid
  ), doses AS (
    SELECT seg.segment_id, i.product_id, i.input_amount * seg.per_acre AS dose, i.input_unit AS unit
      FROM seg JOIN public.field_load_inputs i ON i.revision_id = public._field_work_effective_revision(seg.sprayed_revision_id)
       AND i.input_amount > 0
    UNION ALL
    SELECT seg.segment_id, c.product_id, c.amount * seg.per_acre, c.unit
      FROM seg CROSS JOIN LATERAL jsonb_to_recordset(public._field_load_carried_mix(seg.carried_in_from_load_id, seg.carried_in_gallons))
        AS c(product_id uuid, amount numeric, unit text)
     WHERE seg.carried_in_from_load_id IS NOT NULL AND seg.carried_in_gallons > 0 AND c.amount > 0
  ), per_segment AS (
    -- All of a product in the tank, fresh and carried in, in its line's unit; NULL when a part cannot be converted, as on the record.
    SELECT seg.load_id, seg.record_id, d.product_id, seg.raise, CASE WHEN count(*) = count(u.dose) THEN sum(u.dose) END AS dose
      FROM doses d JOIN seg ON seg.segment_id = d.segment_id JOIN lines n ON n.record_id = seg.record_id AND n.product_id = d.product_id
      CROSS JOIN LATERAL (SELECT CASE WHEN d.unit IS NOT DISTINCT FROM n.unit THEN d.dose
                                      ELSE public._field_load_convert_to_stock(d.dose, d.unit, n.unit, n.form) END AS dose) u
     GROUP BY seg.load_id, seg.record_id, d.product_id, seg.segment_id, seg.raise
  ), per_tank AS (
    SELECT g.load_id, g.record_id, g.product_id, g.raise, max(g.dose) AS dose
      FROM per_segment g GROUP BY g.load_id, g.record_id, g.product_id, g.raise HAVING count(*) = count(g.dose)
  )
  SELECT t.load_id, t.record_id, t.product_id, n.product_name, n.rate, r.rate, r.rate * t.raise, n.rate_unit,
         b.rate, b.rate * t.raise, c.max_rate, c.max_rate_unit,
         COALESCE(NOT c.over AND round(b.rate, 10) <= c.max_rate AND round(b.rate * t.raise, 10) > c.max_rate, false)
    FROM per_tank t JOIN lines n ON n.record_id = t.record_id AND n.product_id = t.product_id
    LEFT JOIN public._field_job_label_check(p_job_id) c ON c.record_id = t.record_id AND c.product_id = t.product_id
    -- The record prints its rate this way too: in the recipe's rate unit, or per acre of the line's unit when that cannot be converted.
    CROSS JOIN LATERAL (SELECT COALESCE(public._field_load_convert_to_stock(t.dose, n.unit, n.rate_unit, n.form), t.dose) AS rate) r
    CROSS JOIN LATERAL (SELECT public._field_load_convert_to_stock(t.dose, public._field_job_label_unit(n.unit, n.form),
                                 public._field_job_label_unit(c.max_rate_unit, n.form), n.form) AS rate) b
   WHERE n.rate IS NOT NULL
$function$;
REVOKE ALL ON FUNCTION public._field_job_tank_rates(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 20270502010000's body; only tank_rates is new.
CREATE OR REPLACE FUNCTION public.get_field_job_usage(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in to view job usage.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can view job usage.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  SELECT jsonb_build_object(
    'job_id',v_job.id,'status',v_job.status,'invoiced',public._field_job_is_invoiced(p_job_id),
    'products',COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id',u.product_id,'product_name',u.product_name,
        'customer_supplied',u.customer_supplied,'unit',u.unit,'planned',u.planned,'actual',u.actual,
        'difference_percent',CASE WHEN u.planned>0 AND u.actual IS NOT NULL THEN round((u.actual-u.planned)/u.planned*100,1) END,
        'flagged',u.flagged,'flag_reason',u.flag_reason,
        'decision',CASE WHEN u.decision_id IS NULL THEN NULL ELSE jsonb_build_object('choice',u.decision_choice,
          'quantity',u.decision_quantity,'reason',u.decision_reason,'decided_by',u.decided_by,
          'decided_by_name',(SELECT pr.full_name FROM public.profiles pr WHERE pr.id=u.decided_by),
          'decided_at',u.decided_at,'current',u.decision_current) END,
        'billable',u.billable,'has_price',u.has_price,'zero_price_confirmed',u.zero_price_confirmed,'state',u.state)
        ORDER BY u.product_name,u.product_id,u.customer_supplied) FROM public._field_job_usage_lines(p_job_id) u),'[]'::jsonb),
    'fields',COALESCE((SELECT jsonb_agg(jsonb_build_object('field_id',d.field_id,'field_name',fl.field_name,
        'product_id',d.product_id,'customer_supplied',d.customer_supplied,'planned',d.planned,'actual',d.actual)
        ORDER BY fl.field_name,d.field_id,d.product_id) FROM public._field_job_usage_detail(p_job_id) d
        LEFT JOIN public.fields fl ON fl.id=d.field_id),'[]'::jsonb),
    'tanks',COALESCE((SELECT jsonb_agg(jsonb_build_object('load_id',l.id,'confirmed_at',l.confirmed_at,'vehicle_id',l.vehicle_id,
        'mixed_by_name',l.mixed_by_name,'finished_gallons',l.finished_gallons,'carried_in_gallons',l.carried_in_gallons,
        'carried_in_from_load_id',l.carried_in_from_load_id,'leftover_gallons',l.leftover_gallons,
        'leftover_disposition',l.leftover_disposition,
        'contents',COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id',t.product_id,'customer_supplied',t.customer_supplied,
            'used',t.used) ORDER BY t.product_id) FROM public._field_job_tank_used(ARRAY[l.id]) t),'[]'::jsonb),
        'acres_by_job',COALESCE((SELECT jsonb_agg(jsonb_build_object('job_id',x.job_id,'job_number',x.job_number,'acres',x.acres)
            ORDER BY x.job_number) FROM (SELECT r.job_id,jj.job_number,sum(s.applied_acres) AS acres
              FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id=s.record_field_id
              JOIN public.job_applied_records r ON r.id=f.application_record_id JOIN public.jobs jj ON jj.id=r.job_id
             WHERE s.load_id=l.id AND r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres>0
             GROUP BY r.job_id,jj.job_number) x),'[]'::jsonb))
        ORDER BY l.confirmed_at,l.id) FROM public.field_loads l JOIN public.field_load_jobs lj ON lj.load_id=l.id
       WHERE lj.job_id=p_job_id),'[]'::jsonb),
    'flags',public._field_job_flags(p_job_id),
    -- Each flagged tank that was not accounted for: what the record counts and what it would be with the whole tank (a warning).
    'tank_rates',COALESCE((SELECT jsonb_agg(jsonb_build_object('load_id',w.load_id,'record_id',w.record_id,'product_id',w.product_id,
        'product_name',w.product_name,'record_rate',w.record_rate,'tank_rate',w.tank_rate,'whole_tank_rate',w.whole_tank_rate,
        'rate_unit',w.rate_unit,'label_rate',w.label_rate,'label_whole_tank_rate',w.label_whole_tank_rate,'max_rate',w.max_rate,
        'max_rate_unit',w.max_rate_unit,'over_only_if_whole',w.over_only_if_whole)
        ORDER BY w.product_name,w.product_id,w.record_id,w.load_id) FROM public._field_job_tank_rates(p_job_id) w),'[]'::jsonb),
    'label_notes',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',n.id,'product_id',n.product_id,'note',n.note,'created_by',n.created_by,
        'created_by_name',(SELECT pr.full_name FROM public.profiles pr WHERE pr.id=n.created_by),'created_at',n.created_at,
        'covers',n.covers)
        ORDER BY n.created_at DESC,n.id DESC) FROM public.field_job_label_notes n WHERE n.job_id=p_job_id),'[]'::jsonb),
    -- Each pass over a product's label maximum, and whether a note covers it (a warning; neither close nor Finish waits).
    'label_over',COALESCE((SELECT jsonb_agg(jsonb_build_object('record_id',c.record_id,'product_id',c.product_id,
        'product_name',c.product_name,'rate',c.rate,'max_rate',c.max_rate,'max_rate_unit',c.max_rate_unit,
        'state',md5(public._field_job_label_covers(p_job_id,c.product_id)::text),
        'covered',EXISTS (SELECT 1 FROM public.field_job_label_notes n CROSS JOIN LATERAL jsonb_array_elements(n.covers) e
                           WHERE n.job_id=p_job_id AND n.product_id=c.product_id AND e->>'record_id'=c.record_id::text
                             AND (e->>'rate')::numeric>=round(c.rate,10) AND (e->>'max_rate')::numeric=c.max_rate
                             AND e->>'max_rate_unit' IS NOT DISTINCT FROM c.max_rate_unit))
        ORDER BY c.product_name,c.record_id) FROM public._field_job_label_check(p_job_id) c WHERE c.over),'[]'::jsonb),
    -- Each pass whose dose could not be compared with its label maximum (Mason, 2026-12-21: shown with the over ones).
    'label_unchecked',COALESCE((SELECT jsonb_agg(jsonb_build_object('record_id',c.record_id,'product_id',c.product_id,
        'product_name',c.product_name,'max_rate',c.max_rate,'max_rate_unit',c.max_rate_unit)
        ORDER BY c.product_name,c.record_id) FROM public._field_job_label_check(p_job_id) c WHERE NOT c.comparable),'[]'::jsonb),
    'corrections',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',c.id,'reason',c.reason,'had_invoice',c.had_invoice,
        'opened_by',c.opened_by,'opened_by_name',(SELECT pr.full_name FROM public.profiles pr WHERE pr.id=c.opened_by),
        'opened_at',c.opened_at,'closed_by',c.closed_by,'closed_at',c.closed_at,
        'billable_before',c.billable_before,'billable_after',c.billable_after,
        'usage_changed',c.closed_at IS NOT NULL AND public._field_job_billable_changed(c.billable_before,c.billable_after,c.field_acres_before,c.field_acres_after))
        ORDER BY c.opened_at DESC,c.id DESC) FROM public.field_job_corrections c WHERE c.job_id=p_job_id),'[]'::jsonb),
    'open_correction_id',public._field_job_open_correction(p_job_id),
    'ready_reasons',public._field_job_ready_reasons(p_job_id)
  ) INTO v_result;
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_field_job_usage(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_field_job_usage(uuid) TO authenticated;

DO $postflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('_field_job_tank_rates', 'get_field_job_usage')
       AND p.prosecdef AND p.provolatile = 's' AND p.proowner = 'postgres'::regrole AND p.proconfig = ARRAY['search_path=public, pg_temp']) <> 2 THEN
    RAISE EXCEPTION 'FIELD_TANK_RATES_POSTFLIGHT: a function is missing, overloaded or set up wrong';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r(role)
              WHERE has_function_privilege(r.role, 'public._field_job_tank_rates(uuid)', 'EXECUTE')) THEN
    RAISE EXCEPTION 'FIELD_TANK_RATES_POSTFLIGHT: the private helper is executable by an API role';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.get_field_job_usage(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_field_job_usage(uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.get_field_job_usage(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FIELD_TANK_RATES_POSTFLIGHT: get_field_job_usage has the wrong grants';
  END IF;
END
$postflight$;
