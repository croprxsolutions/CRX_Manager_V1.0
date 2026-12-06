-- 20270417170000: field application slice 2.3, application services.
-- Plan: docs/plans/field-application/BUILD-PLAN.md (Application services row), SPEC.md stage 1.8,
-- CONTRACT-field-billing.md B15, SCENARIOS.md S32-S34.
-- WHAT:
--   1. application_services gains bills_customer (default true: every existing service keeps billing)
--      and outside_vendor_id (an existing, non-archived vendor that is not the protected Customer row).
--      Both are written only through admin_save_application_service; browser writes stay revoked.
--      Saving bills_customer = false is refused until the parked unbilled-service fee change makes
--      invoices skip the fee (Mason, 2026-12-06), so every service stays billed for now.
--   2. vehicles gains default_carrier_gpa (the rig's normal finished gallons per acre; the office
--      screen prefills jobs.carrier_rate_gpa from it, the job keeps its own value).
--   3. jobs gains application_service_bills_customer and application_service_vendor_id, copied from
--      the service whenever a job's service is set or changed (insert trigger on every creation route,
--      so no quote or booking writer is edited). A later change to the service never moves an old job.
--      Picking a service whose vehicle_id is set fills the job's rig when the job has none.
--      Only the job's own rep (created_by) or an admin may change an existing job's service (Mason, 2026-12-06).
--   4. Read-only, office-only report functions: get_field_season_acres_report and
--      get_field_blend_report.
-- NOT CHANGED: commission writers, quotes, bookings, holds, invoice/posting functions, chemical billing.
-- ROLLBACK: a forward migration dropping the two report functions, the trigger, its function
--   _copy_job_application_service, _field_report_office_caller, the 11-argument
--   admin_save_application_service and the five columns, then re-creating the 8-argument
--   admin_save_application_service from 20260729035923. No existing row is rewritten
--   except the one-time copy of each existing job's service flag (true) onto that job.
-- caller-analysis: admin_save_application_service :: the 8-argument form is replaced by an 11-argument
--   form whose three new arguments default to NULL, so ApplicationServiceDetail.tsx (named arguments)
--   and positional 8-argument callers resolve unchanged

SET LOCAL lock_timeout = '5s';

-- Taha LOW 2 + MED: refuse unless the whole file runs as one transaction, so the jobs updated_at trigger
-- pause below can never be left on. An ON COMMIT DROP marker holding this transaction's id works both for
-- psql -1 and for the apply script's single BEGIN ... COMMIT message (the pattern of 20270417180000);
-- under autocommit the marker is already gone, so this refuses before any change.
CREATE TEMP TABLE field_application_services_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $one_transaction$
BEGIN
  -- Two checks, not one OR: the second reads the marker, which must exist before it is planned.
  IF to_regclass('pg_temp.field_application_services_tx') IS NULL THEN
    RAISE EXCEPTION 'FIELD_APPLICATION_SERVICES_ONE_TRANSACTION: apply this migration as a single transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.field_application_services_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'FIELD_APPLICATION_SERVICES_ONE_TRANSACTION: apply this migration as a single transaction';
  END IF;
END
$one_transaction$;

DO $preflight$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
               AND ((table_name = 'application_services' AND column_name IN ('bills_customer', 'outside_vendor_id'))
                 OR (table_name = 'vehicles' AND column_name = 'default_carrier_gpa')
                 OR (table_name = 'jobs' AND column_name IN ('application_service_bills_customer', 'application_service_vendor_id'))))
     OR to_regprocedure('public.get_field_season_acres_report(integer,uuid)') IS NOT NULL
     OR to_regprocedure('public.get_field_blend_report(integer,date,date)') IS NOT NULL
     OR to_regprocedure('public._copy_job_application_service()') IS NOT NULL
     OR to_regprocedure('public._field_report_office_caller()') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.jobs'::regclass AND tgname = 'a0_copy_job_application_service') THEN
    RAISE EXCEPTION 'FIELD_APPLICATION_SERVICES_PREFLIGHT: slice 2.3 objects already exist';
  END IF;
  IF to_regclass('public.field_loads') IS NULL OR to_regclass('public.field_load_inputs') IS NULL THEN
    RAISE EXCEPTION 'FIELD_APPLICATION_SERVICES_PREFLIGHT: slice 2.1 field loads are missing';
  END IF;
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
       WHERE oid = 'public.admin_save_application_service(uuid,text,bigint,bigint,boolean,integer,uuid,text)'::regprocedure)
     IS DISTINCT FROM 'b00b87b612e394c7a62580fadcf6aab4' THEN
    RAISE EXCEPTION 'FIELD_APPLICATION_SERVICES_PREFLIGHT: admin_save_application_service changed; rebase and review';
  END IF;
END
$preflight$;

-- 1. Service billing settings --------------------------------------------------------------------

ALTER TABLE public.application_services
  ADD COLUMN bills_customer boolean NOT NULL DEFAULT true,
  ADD COLUMN outside_vendor_id uuid REFERENCES public.vendors(id) ON DELETE RESTRICT;
CREATE INDEX application_services_outside_vendor_idx
  ON public.application_services (outside_vendor_id) WHERE outside_vendor_id IS NOT NULL;
COMMENT ON COLUMN public.application_services.bills_customer IS
  'Whether CRX bills the customer for this service. Copied onto a job when the service is picked (20270417170000).';
COMMENT ON COLUMN public.application_services.outside_vendor_id IS
  'The outside company (an existing vendor) that does the work for a custom applicator service. Copied onto a job when picked.';

-- Read only: both columns are written through admin_save_application_service.
GRANT SELECT (bills_customer, outside_vendor_id), REFERENCES (bills_customer, outside_vendor_id)
  ON public.application_services TO authenticated;

-- 2. Rig carrier default ---------------------------------------------------------------------------

ALTER TABLE public.vehicles
  ADD COLUMN default_carrier_gpa numeric
    CONSTRAINT vehicles_default_carrier_gpa_positive CHECK (default_carrier_gpa IS NULL OR default_carrier_gpa BETWEEN 0.001 AND 1000000);
COMMENT ON COLUMN public.vehicles.default_carrier_gpa IS
  'The rig''s normal finished gallons per acre (water plus product). Prefills a new job''s carrier_rate_gpa; the job keeps its own value.';

-- 3. Job copy of the service flag and outside company ----------------------------------------------

ALTER TABLE public.jobs
  ADD COLUMN application_service_bills_customer boolean,
  ADD COLUMN application_service_vendor_id uuid REFERENCES public.vendors(id) ON DELETE RESTRICT;
CREATE INDEX jobs_application_service_vendor_idx
  ON public.jobs (application_service_vendor_id) WHERE application_service_vendor_id IS NOT NULL;
COMMENT ON COLUMN public.jobs.application_service_bills_customer IS
  'Copy of application_services.bills_customer taken when the job''s service was set; NULL when the job has no service.';
COMMENT ON COLUMN public.jobs.application_service_vendor_id IS
  'Copy of application_services.outside_vendor_id taken when the job''s service was set.';

GRANT SELECT (application_service_bills_customer, application_service_vendor_id) ON public.jobs TO authenticated;
REVOKE REFERENCES (application_service_bills_customer, application_service_vendor_id) ON public.jobs
  FROM PUBLIC, anon, authenticated, service_role;
GRANT REFERENCES (application_service_bills_customer, application_service_vendor_id) ON public.jobs TO authenticated;

-- One-time copy for jobs that already have a service. Every existing service bills (the new column's
-- default) and has no outside company, so the copy is a constant. Only the jobs updated_at trigger is
-- paused: no other value on these rows changes, and the copy must not look like an edit to open screens.
-- The one-transaction guard at the top of this file means a failed copy can never leave it disabled.
ALTER TABLE public.jobs DISABLE TRIGGER set_jobs_updated_at;
UPDATE public.jobs SET application_service_bills_customer = true
 WHERE application_service_id IS NOT NULL;
ALTER TABLE public.jobs ENABLE TRIGGER set_jobs_updated_at;

CREATE OR REPLACE FUNCTION public._copy_job_application_service()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_service record;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.application_service_id IS NOT DISTINCT FROM OLD.application_service_id THEN
    -- The copy only changes with the service; nothing writes it directly.
    NEW.application_service_bills_customer := OLD.application_service_bills_customer;
    NEW.application_service_vendor_id := OLD.application_service_vendor_id;
    RETURN NEW;
  END IF;

  -- Mason 2026-12-06 ("fix it", Sol gate HIGH 1): a sales rep may edit any job, but only the job's own rep
  -- (jobs.created_by, as 2.2's review step uses) or an admin changes its service, which moves its billing copy
  -- and can fill its rig. System sessions (no auth.uid()) and inserts are not checked.
  -- Any signed-in non-admin who is not the job's creator is refused, whatever the role (Luna HIGH).
  IF TG_OP = 'UPDATE' AND auth.uid() IS NOT NULL AND NOT public.is_admin()
     AND OLD.created_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'APPLICATION_SERVICE_OWNER_ONLY: only the job''s rep or an admin can change its application service'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  NEW.application_service_bills_customer := NULL;
  NEW.application_service_vendor_id := NULL;
  IF NEW.application_service_id IS NOT NULL THEN
    SELECT s.bills_customer, s.outside_vendor_id, s.vehicle_id, s.is_active INTO v_service
      FROM public.application_services s WHERE s.id = NEW.application_service_id;
    IF FOUND THEN
      NEW.application_service_bills_customer := v_service.bills_customer;
      NEW.application_service_vendor_id := v_service.outside_vendor_id;
      -- The service's rig fills an empty rig only; an office choice is never replaced. A retired service
      -- fills nothing (Sol gate r3 HIGH 2).
      IF NEW.vehicle_id IS NULL AND v_service.vehicle_id IS NOT NULL AND v_service.is_active
         AND EXISTS (SELECT 1 FROM public.vehicles v WHERE v.id = v_service.vehicle_id AND v.status = 'active') THEN
        NEW.vehicle_id := v_service.vehicle_id;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._copy_job_application_service() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._copy_job_application_service() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER a0_copy_job_application_service
  BEFORE INSERT OR UPDATE OF application_service_id, application_service_bills_customer, application_service_vendor_id
  ON public.jobs
  FOR EACH ROW EXECUTE FUNCTION public._copy_job_application_service();

-- 4. Service save carries the billing settings -----------------------------------------------------
-- p_bills_customer NULL keeps the saved flag (a new service starts true); false is refused for now. Outside company:
-- (NULL, false/NULL) keeps it, (NULL, true) clears it, (id, false/NULL) sets it, (id, true) is refused.

DROP FUNCTION public.admin_save_application_service(uuid, text, bigint, bigint, boolean, integer, uuid, text);

CREATE FUNCTION public.admin_save_application_service(
  p_service_id                  uuid,     -- NULL = create a new service
  p_name                        text,
  p_default_rate_per_acre_cents bigint,
  p_cost_per_acre_cents         bigint,   -- NULL = leave the cost unchanged
  p_is_active                   boolean,
  p_sort_order                  integer,
  p_vehicle_id                  uuid,
  p_idempotency_key             text DEFAULT NULL,
  p_bills_customer              boolean DEFAULT NULL,
  p_outside_vendor_id           uuid DEFAULT NULL,
  p_clear_outside_vendor        boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor        uuid;
  v_op           text;
  v_name         text;
  v_payload      jsonb;
  v_existing     jsonb;
  v_result       jsonb;
  v_service      record;
  v_service_id   uuid;
  v_created      boolean := false;
  v_cost_changed boolean := false;
  v_final_cost   bigint;
  v_final_bills  boolean;
  v_final_vendor uuid;
  v_prior_vendor uuid;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NOT is_admin() THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: application services are admin-only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_name := btrim(coalesce(p_name, ''));
  IF v_name = '' THEN
    RAISE EXCEPTION 'INVALID_NAME: service name is required';
  END IF;

  IF p_default_rate_per_acre_cents IS NULL OR p_default_rate_per_acre_cents < 0 THEN
    RAISE EXCEPTION 'INVALID_RATE: default_rate_per_acre_cents must be a non-negative integer number of cents';
  END IF;

  IF p_cost_per_acre_cents IS NOT NULL AND p_cost_per_acre_cents < 0 THEN
    RAISE EXCEPTION 'INVALID_COST: cost_per_acre_cents must be a non-negative integer number of cents';
  END IF;

  IF p_is_active IS NULL THEN
    RAISE EXCEPTION 'INVALID_IS_ACTIVE: is_active is required';
  END IF;

  IF p_sort_order IS NULL THEN
    RAISE EXCEPTION 'INVALID_SORT_ORDER: sort_order is required';
  END IF;

  -- Mason 2026-12-06 ("Yes, block it"): the invoice writer still charges every service's fee, so "not
  -- billed by CRX" waits for the parked unbilled-service fee change, which lifts this block.
  IF p_bills_customer IS FALSE THEN
    RAISE EXCEPTION 'SERVICE_NOT_BILLED_NOT_YET: a service cannot be marked not billed by CRX until invoices skip its fee';
  END IF;

  IF p_outside_vendor_id IS NOT NULL AND p_clear_outside_vendor IS TRUE THEN
    RAISE EXCEPTION 'OUTSIDE_VENDOR_CONFLICT: set or clear the outside company, not both';
  END IF;

  -- Idempotency scope: see 20260729035923. EDIT hashes the whole payload (a corrected value under a
  -- live key fails loudly instead of replaying); CREATE is a constant (one key creates at most one
  -- service). The billing arguments join the edit payload for the same reason.
  IF p_service_id IS NULL THEN
    IF p_idempotency_key IS NULL THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: creating an application service requires an idempotency key';
    END IF;
    v_op := 'admin_save_application_service:new';
  ELSE
    v_payload := jsonb_build_object(
      'name',       v_name,
      'rate',       p_default_rate_per_acre_cents,
      'cost',       p_cost_per_acre_cents,
      'is_active',  p_is_active,
      'sort_order', p_sort_order,
      'vehicle_id', p_vehicle_id
    );
    -- Appended only when sent, so an 8-argument save keeps its earlier operation string.
    IF p_bills_customer IS NOT NULL OR p_outside_vendor_id IS NOT NULL OR p_clear_outside_vendor IS NOT NULL THEN
      v_payload := v_payload || jsonb_build_object(
        'bills_customer', p_bills_customer,
        'outside_vendor_id', p_outside_vendor_id,
        'clear_outside_vendor', p_clear_outside_vendor);
    END IF;
    -- idempotency_keys is unreadable by clients (FOR ALL USING (false)); see 20260729035923.
    v_op := 'admin_save_application_service:' || p_service_id::text
            || ':' || md5(v_payload::text);
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, v_op);
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  IF p_service_id IS NULL THEN
    v_final_vendor := p_outside_vendor_id;
  ELSE
    SELECT id, name, cost_per_acre_cents, outside_vendor_id INTO v_service
    FROM application_services
    WHERE id = p_service_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'SERVICE_NOT_FOUND: %', p_service_id;
    END IF;
    v_final_vendor := CASE
      WHEN p_clear_outside_vendor IS TRUE THEN NULL
      WHEN p_outside_vendor_id IS NOT NULL THEN p_outside_vendor_id
      ELSE v_service.outside_vendor_id END;
    v_prior_vendor := v_service.outside_vendor_id;
  END IF;

  -- A newly chosen company must be a live vendor and not the protected Customer source row. A kept
  -- company is not re-checked, so archiving a vendor never blocks other edits to its service.
  -- FOR SHARE holds the vendor row, so an archive racing this save waits and the check sees its result.
  IF v_final_vendor IS NOT NULL AND v_final_vendor IS DISTINCT FROM v_prior_vendor THEN
    PERFORM 1 FROM vendors vn WHERE vn.id = v_final_vendor
       AND vn.deleted_at IS NULL AND vn.is_customer_source IS NOT TRUE
       FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'OUTSIDE_VENDOR_INVALID: pick an active outside company';
    END IF;
  END IF;

  IF p_service_id IS NULL THEN
    INSERT INTO application_services (
      name, vehicle_id, default_rate_per_acre_cents,
      cost_per_acre_cents, is_active, sort_order, created_by,
      bills_customer, outside_vendor_id
    ) VALUES (
      v_name, p_vehicle_id, p_default_rate_per_acre_cents,
      coalesce(p_cost_per_acre_cents, 0), p_is_active, p_sort_order, v_actor,
      coalesce(p_bills_customer, true), v_final_vendor
    )
    RETURNING id, cost_per_acre_cents, bills_customer INTO v_service_id, v_final_cost, v_final_bills;

    v_created := true;
    v_cost_changed := coalesce(p_cost_per_acre_cents, 0) <> 0;
  ELSE
    v_service_id := v_service.id;
    v_cost_changed := p_cost_per_acre_cents IS NOT NULL
                      AND v_service.cost_per_acre_cents IS DISTINCT FROM p_cost_per_acre_cents;

    UPDATE application_services
       SET name                        = v_name,
           vehicle_id                  = p_vehicle_id,
           default_rate_per_acre_cents = p_default_rate_per_acre_cents,
           is_active                   = p_is_active,
           sort_order                  = p_sort_order,
           cost_per_acre_cents         = coalesce(p_cost_per_acre_cents, cost_per_acre_cents),
           bills_customer              = coalesce(p_bills_customer, bills_customer),
           outside_vendor_id           = v_final_vendor
     WHERE id = p_service_id
    RETURNING cost_per_acre_cents, bills_customer INTO v_final_cost, v_final_bills;
  END IF;

  IF v_cost_changed THEN
    -- Figures deliberately absent: activity_feed is readable by every active profile (20260729035923).
    INSERT INTO activity_feed (
      event_type, description, performed_by,
      related_entity_type, related_entity_id
    ) VALUES (
      'application_service_cost_updated',
      'Application service ' || v_name || ' cost/acre updated',
      v_actor, 'application_service', v_service_id
    );
  END IF;

  v_result := jsonb_build_object(
    'success',             true,
    'service_id',          v_service_id,
    'created',             v_created,
    'cost_changed',        v_cost_changed,
    'cost_per_acre_cents', v_final_cost,
    'bills_customer',      v_final_bills,
    'outside_vendor_id',   v_final_vendor
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, v_op, v_result);
  END IF;

  RETURN v_result;
END;
$$;

ALTER FUNCTION public.admin_save_application_service(uuid, text, bigint, bigint, boolean, integer, uuid, text, boolean, uuid, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_save_application_service(uuid, text, bigint, bigint, boolean, integer, uuid, text, boolean, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_save_application_service(uuid, text, bigint, bigint, boolean, integer, uuid, text, boolean, uuid, boolean) TO authenticated, service_role;

-- 5. Office reports (read-only) --------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public._field_report_office_caller()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active
    AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false))));
$function$;
ALTER FUNCTION public._field_report_office_caller() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._field_report_office_caller() FROM PUBLIC, anon, authenticated, service_role;

-- Season acres (S34): one row per work-entry field with sprayed acres (plus 2.2 note-only passes, no field and
-- no acres), on the season's jobs that are neither deleted nor cancelled, optionally one service. Passes the
-- office removed in review are left out. The date is the pass's spray day when set. products lists what was in
-- the tank for that pass, from its load segments (2.2); a pass with no segments lists none. billed_by_crx is the
-- job's copied flag. No price or cost column.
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
           j.id AS job_id, j.job_number, j.customer_id AS grower_id, c.farm_name AS grower_name,
           jarf.field_id, f.field_name, jarf.extra_field_note AS note, CASE WHEN jarf.id IS NULL THEN jar.applied_acres ELSE COALESCE(jarf.applied_acres, 0) END AS acres,
           public._field_work_pass_products(jar.id) AS products,
           j.application_service_id, s.name AS application_service_name,
           j.application_service_vendor_id AS outside_vendor_id, vn.name AS outside_vendor_name,
           COALESCE(j.application_service_bills_customer, false) AS billed_by_crx  -- no service: no application fee
      FROM public.job_applied_records jar
      LEFT JOIN public.job_applied_record_fields jarf ON jarf.application_record_id = jar.id
      JOIN public.jobs j ON j.id = jar.job_id
      JOIN public.customers c ON c.id = j.customer_id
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
    'rows', COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.application_date, e.grower_name, e.field_name, e.record_field_id)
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

DO $postflight$
BEGIN
  IF to_regprocedure('public.admin_save_application_service(uuid,text,bigint,bigint,boolean,integer,uuid,text)') IS NOT NULL
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
           AND proname = 'admin_save_application_service') <> 1 THEN
    RAISE EXCEPTION 'FIELD_APPLICATION_SERVICES_POSTFLIGHT: exactly one admin_save_application_service must exist';
  END IF;
  IF has_function_privilege('anon', 'public.admin_save_application_service(uuid,text,bigint,bigint,boolean,integer,uuid,text,boolean,uuid,boolean)', 'EXECUTE')
     OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.admin_save_application_service(uuid,text,bigint,bigint,boolean,integer,uuid,text,boolean,uuid,boolean)'::regprocedure
                     AND p.prosecdef AND p.proowner = 'postgres'::regrole
                     AND p.proconfig @> ARRAY['search_path=public, pg_temp']) THEN
    RAISE EXCEPTION 'FIELD_APPLICATION_SERVICES_POSTFLIGHT: admin_save_application_service security settings drifted';
  END IF;
  IF EXISTS (SELECT 1 FROM public.jobs j JOIN public.application_services s ON s.id = j.application_service_id
              WHERE j.application_service_bills_customer IS DISTINCT FROM s.bills_customer
                 OR j.application_service_vendor_id IS DISTINCT FROM s.outside_vendor_id)
     OR EXISTS (SELECT 1 FROM public.jobs WHERE application_service_id IS NULL
                 AND (application_service_bills_customer IS NOT NULL OR application_service_vendor_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'FIELD_APPLICATION_SERVICES_POSTFLIGHT: a job copy does not match its service';
  END IF;
END
$postflight$;
