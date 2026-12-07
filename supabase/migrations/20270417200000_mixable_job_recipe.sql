-- Field 2.x: mixer recipe reader (Mason, 2026-12-06: "Yes, add it").
-- Any active applicator may mix for any open batch job (get_mixable_jobs, Mason 2026-12-06 "Any active applicator"),
-- but job_chemicals_crew shows a job's planned lines only to that job's own crew. This adds one read-only function so
-- an unassigned mixer can read the tank recipe of a job get_mixable_jobs lists, with the same source flag
-- confirm_field_load uses (vendors.is_customer_source), so a Customer-supplied line is never proposed as CRX stock.
-- No prices, costs, margins, notes, memo or commission. Additive: no table, view or existing function changes.

DO $preflight$
BEGIN
  IF to_regprocedure('public.get_mixable_jobs()') IS NULL
     OR to_regprocedure('public.confirm_field_load(uuid,uuid,text,numeric,numeric,numeric,text,uuid[],jsonb,text)') IS NULL
     OR to_regprocedure('public._field_work_planned_acres(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT: field loads (20270413210000) and field work entries (20270417120000) must be applied first';
  END IF;
  IF to_regprocedure('public.get_mixable_job_recipe(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT: get_mixable_job_recipe(uuid) already exists';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'public.vendors'::regclass
                  AND a.attname = 'is_customer_source' AND NOT a.attisdropped) THEN
    RAISE EXCEPTION 'PREFLIGHT: vendors.is_customer_source is missing';
  END IF;
END
$preflight$;

CREATE FUNCTION public.get_mixable_job_recipe(p_job_id uuid)
RETURNS TABLE(job_chemical_id uuid, job_id uuid, product_id uuid, product_name text, rate_per_acre numeric,
  rate_unit text, unit text, diluent_rate numeric, sort_order integer, warehouse text,
  source_vendor_id uuid, source_label text, customer_supplied boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  -- Same callers as get_mixable_jobs and confirm_field_load.
  IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=auth.uid() AND p.is_active
      AND (p.role='admin' OR (p.role='sales_rep' AND NOT coalesce('jobs'=ANY(p.denied_pages),false)) OR p.role='applicator')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  -- Same jobs as get_mixable_jobs lists; a missing job gets the same answer as a closed one.
  IF NOT EXISTS(SELECT 1 FROM public.jobs j WHERE j.id=p_job_id AND j.stock_path='batch'
      AND j.status IN ('scheduled','in_progress') AND j.deleted_at IS NULL AND j.invoice_id IS NULL) THEN
    RAISE EXCEPTION 'JOB_NOT_MIXABLE: This job is not an open batch job.';
  END IF;
  RETURN QUERY
  SELECT jc.id, jc.job_id, jc.product_id, pr.product_name::text, jc.rate_per_acre::numeric, jc.rate_unit::text,
    jc.unit::text, jc.diluent_rate::numeric, jc.sort_order::integer,
    -- The stock location confirm_field_load draws from for this line.
    COALESCE(NULLIF(btrim(jc.warehouse),''),'Main Warehouse')::text,
    jc.source_vendor_id,
    (CASE WHEN sv.is_customer_source THEN '(customer)' ELSE sv.name END)::text,
    COALESCE(sv.is_customer_source,false)
  FROM public.job_chemicals jc
  LEFT JOIN public.products pr ON pr.id=jc.product_id
  LEFT JOIN public.vendors sv ON sv.id=jc.source_vendor_id
  WHERE jc.job_id=p_job_id
  ORDER BY jc.sort_order,jc.id;
END;
$function$;
ALTER FUNCTION public.get_mixable_job_recipe(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_mixable_job_recipe(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_mixable_job_recipe(uuid) TO authenticated;
COMMENT ON FUNCTION public.get_mixable_job_recipe(uuid) IS
  'Mixer tank recipe for one open batch job get_mixable_jobs lists: planned lines with product, rate, unit, diluent, stock location and source (customer_supplied from vendors.is_customer_source, as confirm_field_load). Active admin, jobs-page sales rep or applicator; no prices or costs (20270417200000, Mason 2026-12-06).';
