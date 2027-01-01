-- 20270506190000_tank_lists_show_added_products
-- A product added at the tank (a row tied to no job) was missing from the applicator phone's list of the job's tanks and from the mixer's
-- "Last mix" line, though the office review, the spray record and the bill have it. Both lists kept only the rows tied to the job.
-- Now they also name what was added. It belongs to the whole tank, so every job on the tank lists it, also when it is a product that one
-- of the jobs plans. A row tied to another job of the same tank still does not show, and an added one that a correction took out again
-- (0) does not either.
-- Contract: docs/plans/2027-01-01-tank-list-products-CONTRACT.md.
--
-- Two function bodies, one condition in each. It also names carried-in rows as left out; nothing stores one today. Reads: no row changes. Arguments, answer shape, who may read, owners, grants and settings stay.
--
-- NEEDS FIRST: 20270505070000, which wrote get_mixable_jobs (get_job_field_loads is from 20270413210000). Without those bodies this
-- refuses and changes nothing.
-- caller-analysis: get_job_field_loads :: the applicator phone and the mixer tablet call it signed in; same argument and answer shape, grants untouched
-- caller-analysis: get_mixable_jobs :: the mixer tablet calls it signed in; same columns, grants untouched
-- ROLLBACK: scripts/smoke/tank-lists-show-added-products-reverse.sql (one transaction).

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE _added_products_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
BEGIN
  IF (SELECT transaction_id FROM _added_products_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'ADDED_PRODUCTS_PREFLIGHT: run this file as one transaction';
  END IF;
  IF (SELECT count(*) FROM (VALUES
        ('public.get_job_field_loads(uuid)', 'cedeabedcd5de06db3ffb3f06c134bd2'),
        ('public.get_mixable_jobs()', 'f4d28ed0fa1cb9c5cf9df9741d42131c')) AS pin(sig, body_md5)
      JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE md5(replace(p.prosrc, chr(13), '')) = pin.body_md5 AND p.prosecdef AND NOT p.proisstrict AND p.proparallel = 'u' AND p.provolatile = 's' AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'authenticated=X/postgres postgres=X/postgres') <> 2 THEN
    RAISE EXCEPTION 'ADDED_PRODUCTS_PREFLIGHT: a function is not the body, mode, owner, setting or grants it is known to have. Apply 20270505070000 first, or find out what changed it.';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.get_job_field_loads(p_job_id uuid)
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
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active
      AND (p.role = 'admin'
        OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false))
        OR (p.role = 'applicator' AND (public._is_job_applicator(p_job_id) OR public._is_dispatched_to_me(p_job_id))))) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = p_job_id) THEN RAISE EXCEPTION 'JOB_NOT_FOUND'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'load_id', l.id, 'job_id', p_job_id, 'vehicle_id', l.vehicle_id,
      'confirmed_at', l.confirmed_at, 'current_revision_id', l.current_revision_id,
      'revisions', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'revision_id', r.id, 'revision_number', r.revision_number, 'kind', r.kind,
          'reason', r.reason, 'created_at', r.created_at,
          'inputs', COALESCE((SELECT jsonb_agg(jsonb_build_object(
              'product_id', i.product_id, 'product_name', i.product_name,
              'rate_per_acre', i.rate_per_acre, 'rate_unit', i.rate_unit,
              'amount', i.input_amount, 'unit', i.input_unit,
              'source_vendor_id', i.source_vendor_id, 'source_vendor_name', i.source_vendor_name,
              'source_label', CASE WHEN i.source_customer_supplied THEN '(customer)' ELSE i.source_vendor_name END,
              'customer_supplied', i.source_customer_supplied,
              'warehouse', i.stock_location, 'conversion_missing', i.conversion_missing)
            ORDER BY i.product_name, i.id)
            FROM public.field_load_inputs i WHERE i.revision_id = r.id
              -- A row tied to no job was added at the tank: it is in the whole tank, so every job on it lists it, unless a
              -- correction took it out again (0).
              AND NOT i.is_carried_in AND (i.originating_job_id = p_job_id OR (i.originating_job_id IS NULL AND i.input_amount > 0))), '[]'::jsonb)) ORDER BY r.revision_number)
        FROM public.field_load_revisions r WHERE r.load_id = l.id), '[]'::jsonb)
    ) ORDER BY l.confirmed_at, l.id), '[]'::jsonb)
    INTO v_result
    FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id = lj.load_id
   WHERE lj.job_id = p_job_id;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_mixable_jobs()
RETURNS TABLE(job_id uuid,job_number text,customer_name text,field_names text[],rig_id uuid,rig_name text,
  planned_acres numeric,acres_sprayed_to_date numeric,acres_left numeric,latest_mix jsonb,rig_last_load jsonb,carried_leftover_gallons numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=auth.uid() AND p.is_active
      AND (p.role='admin' OR (p.role='sales_rep' AND NOT coalesce('jobs'=ANY(p.denied_pages),false)) OR p.role='applicator')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  RETURN QUERY
  SELECT j.id,j.job_number,c.farm_name,
    COALESCE((SELECT array_agg(f.field_name ORDER BY f.field_name) FROM public.job_fields jf JOIN public.fields f ON f.id=jf.field_id WHERE jf.job_id=j.id),'{}'),
    j.vehicle_id,v.vehicle_name,
    COALESCE(j.total_acres,(SELECT sum(public._field_work_planned_acres(jf.job_id,jf.field_id)) FROM public.job_fields jf WHERE jf.job_id=j.id),0),
    COALESCE((SELECT sum(f.applied_acres) FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
       WHERE r.job_id=j.id AND r.review_decision IS DISTINCT FROM 'removed'),0),
    -- Astra r3 #7: field by field, each planned field's sprayed plus closed acres count up to its planned acres only, so a
    -- late pass on a closed field or spraying on an unplanned extra never reduces what the other planned fields still need.
    GREATEST(0,COALESCE(j.total_acres,(SELECT sum(public._field_work_planned_acres(jf.job_id,jf.field_id)) FROM public.job_fields jf WHERE jf.job_id=j.id),0)
       -COALESCE((SELECT sum(LEAST(public._field_work_planned_acres(jf.job_id,jf.field_id),
            COALESCE((SELECT sum(f.applied_acres) FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
              WHERE r.job_id=j.id AND f.field_id=jf.field_id AND r.review_decision IS DISTINCT FROM 'removed'),0)
           +COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=j.id AND c.field_id=jf.field_id
              AND NOT EXISTS (SELECT 1 FROM (SELECT rf.acres_left,r.updated_at FROM public.job_applied_records r
                  JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
                 WHERE r.job_id=j.id AND rf.field_id=jf.field_id AND r.review_decision IS DISTINCT FROM 'removed'
                 ORDER BY r.start_at DESC NULLS LAST,r.id DESC LIMIT 1) latest WHERE latest.acres_left>0 AND latest.updated_at>=c.closed_at)
              ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0)))
          FROM public.job_fields jf WHERE jf.job_id=j.id),0)),
    COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id',i.product_id,'product_name',i.product_name,'rate_per_acre',i.rate_per_acre,
      'rate_unit',i.rate_unit,'amount',i.input_amount,'unit',i.input_unit,'source_vendor_id',i.source_vendor_id,
      'source_vendor_name',i.source_vendor_name,'source_label',CASE WHEN i.source_customer_supplied THEN '(customer)' ELSE i.source_vendor_name END,
      'customer_supplied',i.source_customer_supplied,'warehouse',i.stock_location) ORDER BY i.product_name,i.id)
      FROM (SELECT fl.current_revision_id FROM public.field_load_jobs lj JOIN public.field_loads fl ON fl.id=lj.load_id
        WHERE lj.job_id=j.id ORDER BY fl.confirmed_at DESC,fl.id DESC LIMIT 1) latest
        JOIN public.field_load_inputs i ON i.revision_id=latest.current_revision_id
          -- With what was added at the tank, as in get_job_field_loads.
          AND NOT i.is_carried_in AND (i.originating_job_id=j.id OR (i.originating_job_id IS NULL AND i.input_amount>0))),'[]'::jsonb),
    (SELECT public._field_load_public_json(ll.id) FROM public.field_loads ll JOIN public.field_load_jobs lj ON lj.load_id=ll.id
      WHERE lj.job_id=j.id AND NOT EXISTS(SELECT 1 FROM public.field_load_jobs ended_lj JOIN public.jobs ended_j ON ended_j.id=ended_lj.job_id
           WHERE ended_lj.load_id=ll.id AND (ended_j.invoice_id IS NOT NULL OR ended_j.status='invoiced'))
        AND (public._field_work_is_office(auth.uid()) OR ll.confirmed_by=auth.uid() OR EXISTS(
          SELECT 1 FROM public.field_load_jobs visible_lj WHERE visible_lj.load_id=ll.id AND
            (EXISTS(SELECT 1 FROM public.field_load_jobs open_lj JOIN public.jobs open_j ON open_j.id=open_lj.job_id
              WHERE open_lj.load_id=ll.id AND open_j.status IN ('scheduled','in_progress') AND open_j.stock_path='batch' AND open_j.deleted_at IS NULL)
             OR public._is_job_applicator(visible_lj.job_id) OR public._is_dispatched_to_me(visible_lj.job_id))))
      ORDER BY ll.confirmed_at DESC,ll.id DESC LIMIT 1),
    (SELECT ll.leftover_gallons FROM public.field_loads ll WHERE ll.vehicle_id=j.vehicle_id AND ll.leftover_disposition='carried'
      AND ll.carried_in_taken_by_load_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM public.field_load_jobs ended_lj JOIN public.jobs ended_j ON ended_j.id=ended_lj.job_id
        WHERE ended_lj.load_id=ll.id AND (ended_j.invoice_id IS NOT NULL OR ended_j.status='invoiced'))
      AND (public._field_work_is_office(auth.uid()) OR ll.confirmed_by=auth.uid() OR EXISTS(
        SELECT 1 FROM public.field_load_jobs visible_lj WHERE visible_lj.load_id=ll.id AND
          (EXISTS(SELECT 1 FROM public.field_load_jobs open_lj JOIN public.jobs open_j ON open_j.id=open_lj.job_id
            WHERE open_lj.load_id=ll.id AND open_j.status IN ('scheduled','in_progress') AND open_j.stock_path='batch' AND open_j.deleted_at IS NULL)
           OR public._is_job_applicator(visible_lj.job_id) OR public._is_dispatched_to_me(visible_lj.job_id))))
      ORDER BY ll.confirmed_at DESC,ll.id DESC LIMIT 1)
  FROM public.jobs j JOIN public.customers c ON c.id=j.customer_id LEFT JOIN public.vehicles v ON v.id=j.vehicle_id
  -- Mason 2026-12-06 ("Any active applicator"): every active applicator may mix for any open batch job, so the list is
  -- not narrowed to the caller's own assignments (the role check above admits only active staff).
  WHERE j.stock_path='batch' AND j.status IN ('scheduled','in_progress') AND j.deleted_at IS NULL AND j.invoice_id IS NULL
  ORDER BY j.job_date,j.job_number;
END;
$function$;

DO $postflight$
BEGIN
  IF (SELECT count(*) FROM (VALUES
        ('public.get_job_field_loads(uuid)', '1266f68d9ac571f4a447d9e69f096641'),
        ('public.get_mixable_jobs()', '324d7e47cd2afc759246d979a7746b7a')) AS pin(sig, body_md5)
      JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE md5(replace(p.prosrc, chr(13), '')) = pin.body_md5 AND p.prosecdef AND NOT p.proisstrict AND p.proparallel = 'u' AND p.provolatile = 's' AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'authenticated=X/postgres postgres=X/postgres') <> 2 THEN
    RAISE EXCEPTION 'ADDED_PRODUCTS_POSTFLIGHT: a function has another body, mode, owner, setting or grant';
  END IF;
END
$postflight$;
