-- Reverse of 20270504220000_field_tank_rates.sql.
-- Puts back get_field_job_usage as 20270502010000 wrote it (md5 checked below) and drops the private helper.
-- The screen may stay or go back, before or after: without tank_rates it shows the tank's own message, as before.
-- NEWEST FIRST: it is refused while the ledger (supabase_migrations.schema_migrations) holds any later migration. Undo that one
-- first. That counts by time applied too, so an unrelated migration that reached this database afterwards also holds it back;
-- then the way back is a new migration. This file takes out its own row, so the migration can be applied again and the undo of an earlier one can go on.
-- KEPT: everything. The migration stored nothing.
-- Run as the migration owner (postgres). The file is its own transaction.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $reverse_preflight$
DECLARE v_names text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = '20270504220000_field_tank_rates') THEN
    RAISE EXCEPTION 'FIELD_TANK_RATES_REVERSE: 20270504220000 is not in the ledger, so it is not applied here or what came later is unknown';
  END IF;
  -- Anything later may count on what this file takes back. A row's version is its stamp, or on production the time it was applied.
  SELECT string_agg(COALESCE(l.name, 'version ' || l.version), ', ' ORDER BY l.version) INTO v_names
    FROM supabase_migrations.schema_migrations l, supabase_migrations.schema_migrations me
   WHERE me.name = '20270504220000_field_tank_rates' AND (l.version > me.version OR (l.name ~ '^[0-9]{14}_' AND l.name > me.name));
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_TANK_RATES_REVERSE: later migrations are applied: %. Undo them first, newest first.', v_names;
  END IF;
  -- A body changed outside a migration would be overwritten.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('_field_job_tank_rates', 'public._field_job_tank_rates(uuid)', '035a96630f6710ef6aeed9a9668b54fe'),
      ('get_field_job_usage', 'public.get_field_job_usage(uuid)', '39b630699afc524871f3e129d6fa1f8a')
    ) AS pin(fn, sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
      OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_TANK_RATES_REVERSE: a function is not the body 20270504220000 wrote: %', v_names;
  END IF;
END
$reverse_preflight$;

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

DROP FUNCTION public._field_job_tank_rates(uuid);

DO $reverse_postflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public.get_field_job_usage(uuid)'::regprocedure) IS DISTINCT FROM '0817560a8b4671db605da9be6a48576c' THEN
    RAISE EXCEPTION 'FIELD_TANK_RATES_REVERSE: the body put back is not the one 20270502010000 wrote';
  END IF;
END
$reverse_postflight$;

DELETE FROM supabase_migrations.schema_migrations WHERE name = '20270504220000_field_tank_rates';
COMMIT;
