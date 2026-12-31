-- Reverse of 20270504180000_field_season_acres_counts_settled_work.sql.
-- Puts both read-only field reports back to their earlier bodies: get_field_season_acres_report from 20270423140000 and
-- get_field_blend_report from 20270419180000, with the owner and grants they had. It reads and changes no table but the
-- ledger: it takes the migration's own row out, so the migration can be applied again and the undo of an earlier one
-- can go on. The Season acres tab refuses the old answer with "could not be loaded", so take that page back first.
-- Undo newest first: any later migration, then this file, then complete-job-takes-the-day-sprayed-reverse.sql (20270504140000).
-- Run as the migration owner (postgres). The file is its own transaction.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $reverse_preflight$
DECLARE v_names text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = '20270504180000_field_season_acres_counts_settled_work') THEN
    RAISE EXCEPTION 'SEASON_ACRES_REVERSE: 20270504180000 is not in the ledger, so what came later is unknown';
  END IF;
  -- Anything later may count on what this file takes back. A row's version is its stamp, or on production the time it was applied.
  SELECT string_agg(COALESCE(l.name, 'version ' || l.version), ', ' ORDER BY l.version) INTO v_names
    FROM supabase_migrations.schema_migrations l, supabase_migrations.schema_migrations me
   WHERE me.name = '20270504180000_field_season_acres_counts_settled_work' AND (l.version > me.version OR (l.name ~ '^[0-9]{14}_' AND l.name > me.name));
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'SEASON_ACRES_REVERSE: later migrations are applied: %. Undo them first, newest first.', v_names;
  END IF;
  -- A body changed outside a migration would be lost.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public.get_field_season_acres_report(integer,uuid)', '61329726143d7cb8e649a46d193dd851'),
      ('public.get_field_blend_report(integer,date,date)', '91ecdceeac9465047b1796f98cf40bb2')
    ) AS pin(sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'SEASON_ACRES_REVERSE: a function is not the body 20270504180000 wrote: %. Find out what changed it first.', v_names;
  END IF;
END
$reverse_preflight$;

-- From 20270423140000_season_acres_credit_payer.sql, unchanged.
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

  WITH entry AS (
    -- An older entry with acres only on the record (no per-field rows) is one row with no field (Sol gate r2).
    SELECT jar.id AS record_id, jarf.id AS record_field_id, COALESCE(jar.spray_date, jar.application_date) AS application_date,
           j.id AS job_id, j.job_number, c.id AS grower_id, c.farm_name AS grower_name,
           jarf.field_id, f.field_name, jarf.extra_field_note AS note,
           -- #3150 audit: each payer is credited their share of the field, as the invoice bills it (exact; a sole
           -- payer's row keeps the acres as stored)
           -- a split may total 99.99-100.01%; each share is its part of that total, as Create Invoice splits it
           CASE WHEN pay.split_pct IS NULL OR pay.split_pct = pay.pct_total
                THEN CASE WHEN jarf.id IS NULL THEN jar.applied_acres ELSE COALESCE(jarf.applied_acres, 0) END
                ELSE trim_scale(round(COALESCE(jarf.applied_acres, 0) * pay.split_pct / pay.pct_total, 6)) END AS acres,
           public._field_work_pass_products(jar.id) AS products,
           j.application_service_id, s.name AS application_service_name,
           j.application_service_vendor_id AS outside_vendor_id, vn.name AS outside_vendor_name,
           COALESCE(j.application_service_bills_customer, false) AS billed_by_crx  -- no service: no application fee
      FROM public.job_applied_records jar
      LEFT JOIN public.job_applied_record_fields jarf ON jarf.application_record_id = jar.id
      JOIN public.jobs j ON j.id = jar.job_id
      -- The grower is whoever pays for the field on this job (Mason, 2026-12-10: matches the invoice): the job's saved
      -- split, else the field's Field Setup split (_job_transfer_shares_20270207, what Create Invoice bills). A pass
      -- with no field, or a field with no split on this job, stays on the job's customer.
      LEFT JOIN LATERAL (SELECT s.customer_id, s.split_pct, sum(s.split_pct) OVER () AS pct_total
                           FROM public._job_transfer_shares_20270207(j.id) s
                          WHERE s.field_id = jarf.field_id) pay ON jarf.field_id IS NOT NULL
      JOIN public.customers c ON c.id = COALESCE(pay.customer_id, j.customer_id)
      LEFT JOIN public.fields f ON f.id = jarf.field_id
      LEFT JOIN public.application_services s ON s.id = j.application_service_id
      LEFT JOIN public.vendors vn ON vn.id = j.application_service_vendor_id
     -- a legacy job with no stored season counts in the season of its date (the season calendar's rule)
     WHERE COALESCE(j.season, public.compute_season(COALESCE(j.job_date, j.created_at::date))) = p_season AND j.deleted_at IS NULL AND j.status <> 'cancelled'
       AND (p_application_service_id IS NULL OR j.application_service_id = p_application_service_id)
       AND jar.review_decision IS DISTINCT FROM 'removed'
       AND (jarf.applied_acres > 0 OR (jarf.id IS NOT NULL AND jarf.field_id IS NULL)
            OR (jarf.id IS NULL AND jar.applied_acres > 0))
  )
  SELECT jsonb_build_object(
    'season', p_season,
    'application_service_id', p_application_service_id,
    'rows', COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.application_date, e.grower_name, e.field_name, e.record_field_id, e.grower_id)
                        FROM entry e), '[]'::jsonb),
    'totals_by_service', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'application_service_id', t.application_service_id, 'application_service_name', t.application_service_name,
          'acres', t.acres) ORDER BY t.application_service_name NULLS LAST)
        FROM (SELECT application_service_id, application_service_name, sum(acres) AS acres
                FROM entry GROUP BY application_service_id, application_service_name) t), '[]'::jsonb),
    'totals_by_grower', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'grower_id', t.grower_id, 'grower_name', t.grower_name, 'acres', t.acres) ORDER BY t.grower_name)
        FROM (SELECT grower_id, grower_name, sum(acres) AS acres FROM entry GROUP BY grower_id, grower_name) t), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$function$;
ALTER FUNCTION public.get_field_season_acres_report(integer, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_field_season_acres_report(integer, uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_field_season_acres_report(integer, uuid) TO authenticated;

-- From 20270419180000_field_application_services.sql, unchanged.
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
           l.vehicle_id, v.vehicle_name
      FROM public.field_loads l
      JOIN public.vehicles v ON v.id = l.vehicle_id
     WHERE (p_from IS NULL OR (l.confirmed_at AT TIME ZONE 'America/Chicago')::date >= p_from)
       AND (p_to IS NULL OR (l.confirmed_at AT TIME ZONE 'America/Chicago')::date <= p_to)
       AND EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
                    WHERE lj.load_id = l.id AND COALESCE(j.season, public.compute_season(COALESCE(j.job_date, j.created_at::date))) = p_season
                      AND j.deleted_at IS NULL AND j.status <> 'cancelled')
  ), line AS (
    SELECT ld.id AS load_id, ld.load_date, ld.confirmed_at, ld.vehicle_id, ld.vehicle_name,
           i.product_id, max(i.product_name) AS product_name, i.input_unit AS unit, sum(i.input_amount) AS amount,
           i.source_customer_supplied AS customer_supplied, i.source_vendor_id,
           CASE WHEN i.source_customer_supplied THEN '(customer)'
                WHEN i.source_vendor_id IS NULL THEN 'CRX stock'
                ELSE max(i.source_vendor_name) END AS sourced_from
      FROM load ld
      JOIN public.field_load_inputs i ON i.revision_id = ld.current_revision_id
     WHERE NOT i.is_carried_in AND i.input_amount > 0 -- a line corrected to zero was not in the tank
     -- grouped by ids, not stored names, so a renamed product or vendor stays one row
     GROUP BY ld.id, ld.load_date, ld.confirmed_at, ld.vehicle_id, ld.vehicle_name, i.product_id,
              i.input_unit, i.source_customer_supplied, i.source_vendor_id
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
      ORDER BY ln.confirmed_at, ln.load_id, ln.product_name, ln.sourced_from), '[]'::jsonb)
  ) INTO v_result
  FROM line ln;
  RETURN v_result;
END;
$function$;
ALTER FUNCTION public.get_field_blend_report(integer, date, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_field_blend_report(integer, date, date) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_field_blend_report(integer, date, date) TO authenticated;

DO $reverse_postflight$
DECLARE v_names text;
BEGIN
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public.get_field_season_acres_report(integer,uuid)', '0c5531c82fa7e161ba1b0d4e930828e5'),
      ('public.get_field_blend_report(integer,date,date)', '8759a881b378c212d843a3e7880d3636')
    ) AS pin(sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5 OR NOT p.prosecdef
      OR p.provolatile <> 's' OR p.proowner <> 'postgres'::regrole
      OR array_to_string(p.proconfig, ',') <> 'search_path=public, pg_temp'
      OR has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('service_role', p.oid, 'EXECUTE')
      OR NOT has_function_privilege('authenticated', p.oid, 'EXECUTE');
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'SEASON_ACRES_REVERSE: a restored function is not the earlier body, settings or grants: %', v_names;
  END IF;
END
$reverse_postflight$;

DELETE FROM supabase_migrations.schema_migrations WHERE name = '20270504180000_field_season_acres_counts_settled_work';
COMMIT;
