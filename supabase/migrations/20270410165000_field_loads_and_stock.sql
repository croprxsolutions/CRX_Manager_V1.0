-- 20270410165000: field loads are the only stock-taking event for batch-path jobs.
-- Contract: docs/plans/field-application/CONTRACT-batch-stock.md, including D1-D5 and R1-R12.
-- ROLLBACK: stop creating batch jobs by setting the switch to false. Once a batch job exists,
-- reverting the migration is unsupported because it would restore completion-time deductions.
-- idempotency-body-check: exempt (save_job routes batch calls to _save_job_cost_step2_batch_impl, which carries the save_job key intent and receipt path)
-- actor-binding-check: exempt (p_actor only on private helpers revoked from every API role; public RPCs bind auth.uid())
-- caller-analysis: complete_job :: REVOKE is from PUBLIC/anon only; authenticated is re-granted, so FieldView.tsx, JobDetail.tsx and src/lib/offlineSync.ts callers are unaffected
-- caller-analysis: create_application_record_from_blend_ticket :: REVOKE is from PUBLIC/anon only; authenticated is re-granted, so BlendTicketDetail.tsx is unaffected
-- caller-analysis: save_job :: REVOKE is from PUBLIC/anon only; authenticated is re-granted, so JobDetail.tsx is unaffected
-- caller-analysis: reverse_application_record :: Undo Filing in BlendTicketDetail.tsx calls the single 3-arg form with p_expected_source_id; authenticated keeps EXECUTE

SET LOCAL lock_timeout = '5s';

DO $preflight$
DECLARE
  v_setting text;
BEGIN
  IF to_regclass('public.field_loads') IS NOT NULL
     OR EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'jobs' AND column_name = 'stock_path')
     OR EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'job_chemicals' AND column_name = 'source_vendor_id')
     OR EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'vendors' AND column_name = 'is_customer_source')
     OR to_regprocedure('public.confirm_field_load(uuid,uuid,text,numeric,numeric,numeric,text,uuid[],jsonb,text)') IS NOT NULL
     OR to_regprocedure('public.get_new_job_stock_path()') IS NOT NULL
     OR to_regprocedure('public.get_field_vendor_names(uuid[])') IS NOT NULL
     OR to_regprocedure('public._cost_step2_job_chemicals(uuid,jsonb,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_LOADS_PREFLIGHT: slice 2.1 objects already exist';
  END IF;

  -- Serialize the checked-off switch against any settings writer while this transaction installs
  -- the insert trigger. The setting row is created false below if it does not exist.
  LOCK TABLE public.app_settings IN SHARE ROW EXCLUSIVE MODE;
  SELECT setting_value INTO v_setting
    FROM public.app_settings
   WHERE setting_key = 'field_batch_stock_enabled';
  IF v_setting = 'true' THEN
    RAISE EXCEPTION 'FIELD_LOADS_PREFLIGHT: field_batch_stock_enabled is already true';
  END IF;

  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
       WHERE oid = 'public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text)'::regprocedure)
       IS DISTINCT FROM 'ff6d8fcaeae5d987e4cad4c188151237'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
          WHERE oid = 'public.complete_job(uuid,jsonb,uuid,text)'::regprocedure)
       IS DISTINCT FROM '3ed5ba8cc239789d4e08373bcf2ceb3a'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
          WHERE oid = 'public._lock_job_stock_rows_in_order()'::regprocedure)
       IS DISTINCT FROM 'e3344479412462cc3bdecee378f4d495'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
          WHERE oid = 'public._save_job_cost_step2_impl(uuid,jsonb,jsonb,jsonb,uuid,text)'::regprocedure)
       IS DISTINCT FROM '8acf34542105a90212ddb0a5e7c5d272'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
          WHERE oid = 'public._job_edit_version(uuid)'::regprocedure)
       IS DISTINCT FROM '048b84fa572e3be5c06c4a8940241dd4'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
          WHERE oid = 'public._cost_step2_job_chemicals(uuid,jsonb)'::regprocedure)
       IS DISTINCT FROM '5b5dfff699afa368f5f4a7cb72020f38'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
          WHERE oid = 'public.create_application_record_from_blend_ticket(uuid,uuid,text)'::regprocedure)
       IS DISTINCT FROM '7b905d6a2bb02c134ff1632a23cec099'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
          WHERE oid = 'public.reverse_application_record(uuid,text,uuid)'::regprocedure)
        IS DISTINCT FROM '642ac8f9e185f4eadbe948bdeee8b39f'
      OR (SELECT md5(replace(pg_get_viewdef('public.job_chemicals_crew'::regclass, true), chr(13), '')))
        IS DISTINCT FROM '7f116cccb16f0b1f5b605db671bb96fa' THEN
    RAISE EXCEPTION 'FIELD_LOADS_PREFLIGHT: a pinned function body or crew view changed; rebase and review';
  END IF;
END
$preflight$;

-- The protected Customer row is reserved for field sources. Never adopt or silently rename an
-- existing active or archived vendor into this role: the owner must resolve a normalized collision.
ALTER TABLE public.vendors
  ADD COLUMN is_customer_source boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX vendors_one_customer_source_idx
  ON public.vendors (is_customer_source) WHERE is_customer_source IS TRUE;

DO $customer_vendor_seed$
DECLARE
  v_conflicting_po text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.vendors v
     WHERE lower(btrim(regexp_replace(v.name, '[[:space:]]+', ' ', 'g'))) = 'customer'
  ) THEN
    RAISE EXCEPTION 'Cannot create the protected Customer vendor: an active or archived vendor already normalizes to "Customer". Resolve that vendor name before rerunning this migration.';
  END IF;
  SELECT po.po_number INTO v_conflicting_po
    FROM public.purchase_orders po
   WHERE lower(btrim(po.vendor)) = 'customer'
     AND (po.vendor_id IS NOT NULL OR EXISTS (
       SELECT 1 FROM public.vendor_bills vb
        WHERE vb.purchase_order_id = po.id AND vb.status <> 'voided' AND vb.deleted_at IS NULL
     ))
   ORDER BY po.po_number
   LIMIT 1;
  IF v_conflicting_po IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot create the protected Customer vendor: purchase order % is printed as Customer and is linked to a vendor or has a live bill from another vendor. Resolve that PO before rerunning this migration.', v_conflicting_po;
  END IF;
  INSERT INTO public.vendors (name, is_customer_source) VALUES ('Customer', true);
END
$customer_vendor_seed$;

CREATE FUNCTION public._protect_customer_source_vendor()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.is_customer_source THEN
      RAISE EXCEPTION 'CUSTOMER_VENDOR_PROTECTED: the Customer vendor cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.is_customer_source AND (TG_OP = 'INSERT' OR OLD.is_customer_source IS DISTINCT FROM true) THEN
    RAISE EXCEPTION 'CUSTOMER_VENDOR_PROTECTED: only the migration may create the Customer vendor';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.is_customer_source
     AND (NEW.is_customer_source IS DISTINCT FROM true
       OR NEW.name IS DISTINCT FROM 'Customer'
       OR NEW.deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'CUSTOMER_VENDOR_PROTECTED: the Customer vendor marker, name, and active state are permanent';
  END IF;
  IF (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.name IS DISTINCT FROM OLD.name))
     AND EXISTS (
       SELECT 1 FROM public.vendors customer
        WHERE customer.is_customer_source IS TRUE
          AND customer.id IS DISTINCT FROM NEW.id
          AND lower(btrim(regexp_replace(NEW.name, '[[:space:]]+', ' ', 'g')))
              = lower(btrim(regexp_replace(customer.name, '[[:space:]]+', ' ', 'g')))
     ) THEN
    RAISE EXCEPTION 'CUSTOMER_VENDOR_PROTECTED: the Customer vendor name is reserved';
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._protect_customer_source_vendor() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._protect_customer_source_vendor() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER vendors_protect_customer_source
  BEFORE INSERT OR UPDATE OR DELETE ON public.vendors
  FOR EACH ROW EXECUTE FUNCTION public._protect_customer_source_vendor();
COMMENT ON COLUMN public.vendors.is_customer_source IS
  'True only for the protected Customer vendor used on field job lines; at most one row may carry the marker.';

-- The purchase-order vendor-link trigger is the authority for the stored PO vendor id. Refuse new
-- Customer POs and vendor changes to Customer, but permit lifecycle updates to legacy Customer-text POs.
CREATE FUNCTION public._refuse_customer_vendor_purchase_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_customer_vendor_id uuid;
  v_new_vendor_text text := lower(btrim(regexp_replace(NEW.vendor, '[[:space:]]+', ' ', 'g')));
  v_old_vendor_text text;
BEGIN
  SELECT v.id INTO v_customer_vendor_id FROM public.vendors v WHERE v.is_customer_source;
  IF TG_OP = 'UPDATE' THEN
    v_old_vendor_text := lower(btrim(regexp_replace(OLD.vendor, '[[:space:]]+', ' ', 'g')));
  END IF;
  IF (TG_OP = 'INSERT' AND (NEW.vendor_id = v_customer_vendor_id OR v_new_vendor_text = 'customer'))
     OR (TG_OP = 'UPDATE' AND (
       (NEW.vendor_id IS DISTINCT FROM OLD.vendor_id AND NEW.vendor_id = v_customer_vendor_id)
       OR (v_new_vendor_text = 'customer' AND v_new_vendor_text IS DISTINCT FROM v_old_vendor_text)
     )) THEN
    RAISE EXCEPTION 'CUSTOMER_VENDOR_NOT_ALLOWED: the Customer vendor is reserved for field job lines';
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._refuse_customer_vendor_purchase_order() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._refuse_customer_vendor_purchase_order() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER trigger_01_refuse_customer_vendor_purchase_order
  BEFORE INSERT OR UPDATE OF vendor_id, vendor ON public.purchase_orders
  FOR EACH ROW EXECUTE FUNCTION public._refuse_customer_vendor_purchase_order();

CREATE FUNCTION public._refuse_customer_vendor_bill()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = NEW.vendor_id AND v.is_customer_source) THEN
    RAISE EXCEPTION 'CUSTOMER_VENDOR_NOT_ALLOWED: the Customer vendor is reserved for field job lines';
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._refuse_customer_vendor_bill() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._refuse_customer_vendor_bill() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER vendor_bills_refuse_customer_vendor
  BEFORE INSERT OR UPDATE OF vendor_id ON public.vendor_bills
  FOR EACH ROW EXECUTE FUNCTION public._refuse_customer_vendor_bill();

INSERT INTO public.app_settings (setting_key, setting_value)
VALUES ('field_batch_stock_enabled', 'false')
ON CONFLICT (setting_key) DO NOTHING;

ALTER TABLE public.jobs
  ADD COLUMN stock_path text NOT NULL DEFAULT 'at_completion',
  ADD CONSTRAINT jobs_stock_path_check CHECK (stock_path IN ('at_completion', 'batch'));

ALTER TABLE public.job_chemicals
  ADD COLUMN source_vendor_id uuid REFERENCES public.vendors(id);

COMMENT ON COLUMN public.job_chemicals.customer_supplied IS
  'On at_completion jobs this remains the free grower-supplied tick. On batch jobs it is derived from the source vendor and is true only for the protected Customer vendor.';

COMMENT ON COLUMN public.jobs.stock_path IS
  'Immutable stock treatment chosen at job insert from field_batch_stock_enabled: at_completion or batch (20270410165000).';
COMMENT ON COLUMN public.job_chemicals.source_vendor_id IS
  'Source label for a field product; on batch jobs NULL means CRX stock, the protected Customer vendor means customer-supplied, and any other vendor is a normal CRX sale.';

-- A blend-ticket invoice marks its ticket billed after creating the invoice rows. Stop batch jobs at
-- that required transition so the transaction rolls back before ticket rates can bill the job.
CREATE OR REPLACE FUNCTION public._refuse_batch_blend_ticket_direct_invoice()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF NEW.job_id IS DISTINCT FROM OLD.job_id
     AND EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = NEW.job_id AND j.stock_path = 'batch')
     AND (NEW.payment_status = 'billed'
          OR EXISTS (SELECT 1 FROM public.invoices i
                      WHERE i.blend_ticket_id = NEW.id AND i.deleted_at IS NULL
                        AND COALESCE(i.status, '') NOT IN ('voided','cancelled'))) THEN
    RAISE EXCEPTION 'BLEND_TICKET_BILLED_JOB_LOCKED: a billed blend ticket can''t move to another job. Void its invoice first.';
  END IF;
  IF NEW.payment_status = 'billed'
     AND EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = NEW.job_id AND j.stock_path = 'batch') THEN
    RAISE EXCEPTION 'This job is billed through field review, not from the blend ticket. Nothing was saved.';
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._refuse_batch_blend_ticket_direct_invoice() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._refuse_batch_blend_ticket_direct_invoice() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS a0_refuse_batch_blend_ticket_invoice ON public.blend_tickets;
CREATE TRIGGER a0_refuse_batch_blend_ticket_invoice
  BEFORE UPDATE OF payment_status, job_id ON public.blend_tickets
  FOR EACH ROW EXECUTE FUNCTION public._refuse_batch_blend_ticket_direct_invoice();

GRANT SELECT (stock_path) ON public.jobs TO authenticated;
GRANT SELECT (source_vendor_id) ON public.job_chemicals TO authenticated;
REVOKE REFERENCES (stock_path) ON public.jobs FROM PUBLIC, anon, authenticated, service_role;
REVOKE REFERENCES (source_vendor_id) ON public.job_chemicals FROM PUBLIC, anon, authenticated, service_role;
GRANT REFERENCES (stock_path) ON public.jobs TO authenticated;
GRANT REFERENCES (source_vendor_id) ON public.job_chemicals TO authenticated;

DROP TRIGGER IF EXISTS job_chemicals_price_required ON public.job_chemicals;
CREATE TRIGGER job_chemicals_price_required
  BEFORE INSERT OR UPDATE OF job_id, product_id, quantity, price_per_unit_cents, customer_supplied, source_vendor_id
  ON public.job_chemicals
  FOR EACH ROW EXECUTE FUNCTION public._job_chemical_price_required();

CREATE OR REPLACE FUNCTION public._field_batch_stock_path()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_enabled text;
BEGIN
  SELECT s.setting_value INTO v_enabled
    FROM public.app_settings s
   WHERE s.setting_key = 'field_batch_stock_enabled'
   FOR SHARE;
  RETURN CASE WHEN v_enabled = 'true' THEN 'batch' ELSE 'at_completion' END;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_batch_stock_path() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_new_job_stock_path()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_enabled text;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = auth.uid() AND p.is_active = true
       AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))
  ) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  SELECT s.setting_value INTO v_enabled
    FROM public.app_settings s
   WHERE s.setting_key = 'field_batch_stock_enabled';
  RETURN CASE WHEN v_enabled = 'true' THEN 'batch' ELSE 'at_completion' END;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_new_job_stock_path() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_new_job_stock_path() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_field_vendor_names(p_vendor_ids uuid[])
RETURNS TABLE(id uuid, name text, archived boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = auth.uid() AND p.is_active = true
       AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))
  ) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  RETURN QUERY
    SELECT v.id, v.name, v.deleted_at IS NOT NULL
      FROM public.vendors v
     WHERE v.id = ANY (COALESCE(p_vendor_ids, ARRAY[]::uuid[]))
     ORDER BY v.name, v.id;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_field_vendor_names(uuid[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_field_vendor_names(uuid[]) TO authenticated;

CREATE OR REPLACE FUNCTION public._field_load_convert_to_stock(
  p_amount numeric, p_from_unit text, p_stock_unit text, p_product_form text
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_from text := lower(public.normalize_rate_unit(p_from_unit));
  v_stock text := lower(public.normalize_rate_unit(p_stock_unit));
  v_ratio numeric;
BEGIN
  IF p_amount IS NULL OR v_from IS NULL OR v_stock IS NULL THEN RETURN NULL; END IF;
  -- normalize_rate_unit folds 'fl oz' to 'oz'; a fluid unit on a dry product has no weight, so flag it (no stock row).
  IF lower(COALESCE(p_product_form, '')) = 'dry'
     AND (lower(p_from_unit) ~ '(^|[^a-z])(fl|fluid)' OR lower(p_stock_unit) ~ '(^|[^a-z])(fl|fluid)') THEN
    RETURN NULL;
  END IF;
  IF v_from = v_stock THEN RETURN p_amount; END IF;
  SELECT from_unit.factor_oz / NULLIF(stock_unit.factor_oz, 0)
    INTO v_ratio
    FROM public.unit_conversions from_unit
    JOIN public.unit_conversions stock_unit
      ON lower(public.normalize_rate_unit(stock_unit.unit)) = v_stock
   WHERE lower(public.normalize_rate_unit(from_unit.unit)) = v_from
     AND (p_product_form IS NULL OR from_unit.unit_type IN (p_product_form, 'both'))
     AND (p_product_form IS NULL OR stock_unit.unit_type IN (p_product_form, 'both'))
     AND (from_unit.unit_type = stock_unit.unit_type OR from_unit.unit_type = 'both' OR stock_unit.unit_type = 'both')
   LIMIT 1;
  RETURN p_amount * v_ratio;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_load_convert_to_stock(numeric,text,text,text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._assign_and_lock_job_stock_path()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.stock_path := public._field_batch_stock_path();
    IF NEW.stock_path = 'batch' AND NEW.status NOT IN ('scheduled', 'in_progress') THEN
      RAISE EXCEPTION 'BATCH_JOB_MUST_BE_BORN_OPEN: a batch-path job must start scheduled or in progress';
    END IF;
  ELSIF NEW.stock_path IS DISTINCT FROM OLD.stock_path THEN
    RAISE EXCEPTION 'JOB_STOCK_PATH_IMMUTABLE: a job stock path cannot be changed';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._assign_and_lock_job_stock_path() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER a0_assign_and_lock_job_stock_path
  BEFORE INSERT OR UPDATE OF stock_path ON public.jobs
  FOR EACH ROW EXECUTE FUNCTION public._assign_and_lock_job_stock_path();

-- Save_job rewrites chemical rows. This transaction-private marker allows a vendor that was
-- already assigned to the job before the save to remain archived during that rewrite, while
-- keeping direct callers from granting themselves permission to assign an archived vendor.
CREATE TABLE public._field_batch_vendor_reuse_scope (
  transaction_id bigint NOT NULL,
  job_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  PRIMARY KEY (transaction_id, job_id, vendor_id)
);
ALTER TABLE public._field_batch_vendor_reuse_scope ENABLE ROW LEVEL SECURITY;
CREATE POLICY field_batch_vendor_reuse_scope_deny_api ON public._field_batch_vendor_reuse_scope
  FOR ALL TO PUBLIC USING (false) WITH CHECK (false);
REVOKE ALL ON public._field_batch_vendor_reuse_scope FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._guard_batch_job_chemical_source()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_path text;
  v_vendor_reusable boolean := false;
  v_customer_source boolean := false;
  v_vendor_active boolean := false;
BEGIN
  SELECT j.stock_path INTO v_path FROM public.jobs j WHERE j.id = NEW.job_id;
  IF v_path = 'batch' THEN
    IF NEW.source_vendor_id IS NOT NULL THEN
      SELECT v.is_customer_source, v.deleted_at IS NULL
        INTO v_customer_source, v_vendor_active
        FROM public.vendors v WHERE v.id = NEW.source_vendor_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_VENDOR_INACTIVE: choose an active vendor'; END IF;
    END IF;
    IF NEW.source_vendor_id IS NOT NULL AND v_vendor_active IS NOT TRUE THEN
      IF TG_OP = 'UPDATE' AND OLD.job_id = NEW.job_id AND OLD.source_vendor_id IS NOT DISTINCT FROM NEW.source_vendor_id THEN
        v_vendor_reusable := true;
      ELSE
        SELECT EXISTS (SELECT 1 FROM public._field_batch_vendor_reuse_scope s
                        WHERE s.transaction_id = txid_current() AND s.job_id = NEW.job_id
                          AND s.vendor_id = NEW.source_vendor_id)
          INTO v_vendor_reusable;
      END IF;
      IF NOT v_vendor_reusable THEN RAISE EXCEPTION 'FIELD_VENDOR_INACTIVE: choose an active vendor'; END IF;
    END IF;
    NEW.customer_supplied := COALESCE(v_customer_source, false);
  ELSIF v_path = 'at_completion' THEN
    IF NEW.source_vendor_id IS NOT NULL THEN
      RAISE EXCEPTION 'FIELD_VENDOR_OLD_PATH_NOT_ALLOWED: source vendors are only valid on batch jobs';
    END IF;
  ELSE
    RAISE EXCEPTION 'JOB_STOCK_PATH_UNKNOWN: the job stock path is not recognized';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._guard_batch_job_chemical_source() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER a0_guard_batch_job_chemical_source
  BEFORE INSERT OR UPDATE OF job_id, customer_supplied, source_vendor_id ON public.job_chemicals
  FOR EACH ROW EXECUTE FUNCTION public._guard_batch_job_chemical_source();

-- Preserve the crew view's security_barrier, owner, grants, and row predicate while exposing the
-- source id and the current vendor name for planned job lines.
CREATE OR REPLACE VIEW public.job_chemicals_crew WITH (security_barrier = true) AS
SELECT jc.id, jc.job_id, jc.product_id, jc.quantity, jc.unit, jc.rate_per_acre, jc.rate_unit,
       jc.sort_order, jc.diluent_rate, jc.rei_hours, jc.phi_days, jc.warehouse, jc.vendor,
       jc.customer_supplied, jc.driver, jc.source_vendor_id,
       CASE WHEN source_vendor.is_customer_source THEN '(customer)' ELSE source_vendor.name END AS source_label
  FROM public.job_chemicals jc
  LEFT JOIN public.vendors source_vendor ON source_vendor.id = jc.source_vendor_id
 WHERE (SELECT r.rolbypassrls FROM pg_catalog.pg_roles r WHERE r.rolname = current_user)
    OR ((EXISTS (SELECT 1 FROM public.jobs_crew jobs
                  WHERE jobs.id = jc.job_id
                    AND (public.is_admin() OR public.is_sales_rep()
                      OR (public.is_applicator() AND jobs.applicator_id = (SELECT auth.uid())))))
        OR public._is_dispatched_to_me(jc.job_id));
ALTER VIEW public.job_chemicals_crew OWNER TO postgres;
REVOKE ALL ON public.job_chemicals_crew FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.job_chemicals_crew TO authenticated, service_role;
COMMENT ON VIEW public.job_chemicals_crew IS
  'Crew read path: job_chemicals without price_per_unit_cents or cost_per_unit_cents; source_vendor_id is included and source_label uses the current vendor name (20270410165000).';

CREATE TABLE public.field_loads (
  id uuid PRIMARY KEY,
  vehicle_id uuid NOT NULL REFERENCES public.vehicles(id) ON DELETE RESTRICT,
  mixed_by_name text NOT NULL,
  mixed_by_profile_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  confirmed_by uuid NOT NULL REFERENCES public.profiles(id),
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  finished_gallons numeric NOT NULL CHECK (finished_gallons >= 0),
  water_gallons numeric NOT NULL DEFAULT 0 CHECK (water_gallons >= 0),
  carried_in_from_load_id uuid REFERENCES public.field_loads(id) ON DELETE RESTRICT,
  carried_in_gallons numeric NOT NULL DEFAULT 0 CHECK (carried_in_gallons >= 0),
  carried_in_taken_by_load_id uuid UNIQUE REFERENCES public.field_loads(id) ON DELETE RESTRICT,
  leftover_gallons numeric CHECK (leftover_gallons IS NULL OR leftover_gallons >= 0),
  leftover_disposition text CHECK (leftover_disposition IS NULL OR leftover_disposition IN ('ran_dry','carried','to_tote','none')),
  leftover_recorded_revision_id uuid,
  current_revision_id uuid,
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','closed')),
  requires_review boolean NOT NULL DEFAULT false,
  review_flags text[] NOT NULL DEFAULT '{}',
  confirmation_fingerprint text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((leftover_disposition IS DISTINCT FROM 'none') OR water_gallons = 0),
  CONSTRAINT field_loads_water_not_above_finished_check CHECK (water_gallons <= finished_gallons)
);

CREATE TABLE public.field_load_jobs (
  load_id uuid NOT NULL REFERENCES public.field_loads(id) ON DELETE RESTRICT,
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
  linked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (load_id, job_id)
);
CREATE INDEX field_load_jobs_job_idx ON public.field_load_jobs(job_id, load_id);

CREATE TABLE public.field_load_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  load_id uuid NOT NULL REFERENCES public.field_loads(id) ON DELETE RESTRICT,
  revision_number integer NOT NULL CHECK (revision_number > 0),
  kind text NOT NULL CHECK (kind IN ('confirm','add','correct')),
  corrects_revision_id uuid REFERENCES public.field_load_revisions(id) ON DELETE RESTRICT,
  reason text,
  performed_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (load_id, revision_number),
  UNIQUE (load_id, id)
);

CREATE TABLE public.field_load_inputs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  load_id uuid NOT NULL REFERENCES public.field_loads(id) ON DELETE RESTRICT,
  revision_id uuid NOT NULL REFERENCES public.field_load_revisions(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  product_name text NOT NULL,
  input_amount numeric NOT NULL CHECK (input_amount >= 0),
  input_unit text NOT NULL,
  stock_amount numeric CHECK (stock_amount IS NULL OR stock_amount >= 0),
  stock_unit text,
  rate_per_acre numeric,
  rate_unit text,
  originating_job_id uuid,
  originating_job_chemical_id uuid,
  source_customer_supplied boolean NOT NULL DEFAULT false,
  source_vendor_id uuid,
  source_vendor_name text,
  warehouse_id uuid REFERENCES public.warehouses(id) ON DELETE RESTRICT,
  stock_location text,
  substitute_for uuid,
  is_carried_in boolean NOT NULL DEFAULT false,
  conversion_missing boolean NOT NULL DEFAULT false,
  review_flags text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT field_load_inputs_source_customer_vendor_check
    CHECK (NOT source_customer_supplied OR source_vendor_id IS NOT NULL),
  CHECK ((conversion_missing AND stock_amount IS NULL) OR (NOT conversion_missing AND stock_amount IS NOT NULL))
);
COMMENT ON COLUMN public.field_load_inputs.source_customer_supplied IS
  'Snapshot of whether the source vendor was the protected Customer vendor when this load input was written; outside vendors are false.';
CREATE INDEX field_load_inputs_revision_idx ON public.field_load_inputs(revision_id, product_id, stock_location);
CREATE INDEX field_load_revisions_load_idx ON public.field_load_revisions(load_id, revision_number DESC);

ALTER TABLE public.field_loads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.field_load_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.field_load_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.field_load_inputs ENABLE ROW LEVEL SECURITY;

CREATE POLICY field_loads_office_select ON public.field_loads
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))
  ));
CREATE POLICY field_load_jobs_office_select ON public.field_load_jobs
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))
  ));
CREATE POLICY field_load_revisions_office_select ON public.field_load_revisions
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))
  ));
CREATE POLICY field_load_inputs_office_select ON public.field_load_inputs
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))
  ));

REVOKE ALL ON TABLE public.field_loads, public.field_load_jobs, public.field_load_revisions, public.field_load_inputs
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.field_loads, public.field_load_jobs, public.field_load_revisions, public.field_load_inputs TO authenticated;

-- Extend the existing deferred receipt guard with the four load writers. Pin its current list
-- before replacing the trigger so drift in the shared replay guard refuses this migration.
DO $extend_replay_guard$
DECLARE
  v_prior constant text[] := ARRAY[
    'void_payment', 'delete_prepay_credit', 'edit_prepay_credit', 'apply_write_off',
    'reverse_write_off', 'apply_prepay_to_invoice', 'create_prepay_check_splits',
    'batch_apply_prepayments', 'batch_void_invoices',
    'release_inventory_hold', 'retire_inventory_item', 'reconcile_negative_inventory',
    'manual_inventory_add', 'create_order_from_blend_ticket', 'create_direct_order',
    'create_rush_order', 'close_quote_as_applied', 'close_quote_as_short',
    'create_app_record_from_bt', 'batch_cancel_deliveries', 'reverse_completed_cycle_count',
    'create_planned_holds',
    'complete_delivery', 'complete_job',
    'cancel_delivery', 'void_delivery', 'void_order',
    'unpost_invoice', 'unpost_invoice_group', 'close_accounting_period', 'reopen_accounting_period',
    'transfer_invoice_to_job', 'save_field_app_invoice', 'update_field_app_invoice_billing',
    'consolidate_draft_invoices', 'update_blend_ticket_billing_status', 'create_rebate_claim',
    'transition_rebate_claim',
    'price_order', 'update_order_items', 'mark_inventory_row_verified',
    'submit_purchase_order', 'cancel_purchase_order', 'delete_purchase_order', 'duplicate_quote',
    'edit_delivery', 'reassign_delivery', 'batch_reschedule_deliveries', 'confirm_delivery',
    'create_delivery_with_items', 'create_followup_delivery', 'cancel_cycle_count',
    'reverse_blend_ticket_approval'];
  v_other constant text[] := ARRAY['admin_update_profile', 'batch_approve_blend_tickets', 'batch_reject_blend_tickets', 'bulk_create_label_drafts', 'commit_label_draft', 'create_label_draft', 'create_blend_ticket', 'save_blend_ticket', 'save_blend_ticket_fields', 'dismiss_watchdog_flag', 'delete_vendor', 'reactivate_vendor', 'save_vendor', 'link_fields_to_parent', 'unlink_field_from_parent', 'review_customer_fact', 'supersede_customer_fact', 'save_blend_recipe', 'save_field', 'save_field_crop_history', 'save_field_geometry', 'save_field_polygons', 'set_application_record_lots', 'set_field_boundary', 'set_field_override_acres'];
  v_this constant text[] := ARRAY['confirm_job_notification_sent', 'record_job_pre_notifications', 'record_job_post_notifications', 'log_failed_notification', 'apply_remaining_prepayments', 'batch_apply_all_prepayments', 'assign_job_applicator', 'dispatch_job_locations', 'undispatch_job_locations', 'start_job', 'create_job_from_quote_section', 'update_field_app_applied_info', 'create_quote_from_template', 'rollover_quote_to_season', 'save_quote_template'];
  v_def text;
  v_expected text;
  v_ops text[];
BEGIN
  LOCK TABLE public.idempotency_keys IN ACCESS EXCLUSIVE MODE;
  SELECT pg_get_triggerdef(t.oid) INTO v_def FROM pg_trigger t
   WHERE t.tgrelid='public.idempotency_keys'::regclass
     AND t.tgname='require_bound_replay_receipt_20261015'
     AND t.tgfoid=to_regprocedure('public._require_bound_replay_receipt_20261015()')
     AND t.tgenabled='O' AND t.tgconstraint<>0 AND t.tgdeferrable AND t.tginitdeferred;
  IF v_def IS NULL OR (SELECT count(*) FROM pg_trigger t
      WHERE t.tgfoid=to_regprocedure('public._require_bound_replay_receipt_20261015()')) <> 1 THEN
    RAISE EXCEPTION 'FIELD_LOADS_PREFLIGHT: replay receipt guard drift';
  END IF;
  v_expected := 'CREATE CONSTRAINT TRIGGER require_bound_replay_receipt_20261015 AFTER INSERT OR UPDATE ON public.idempotency_keys DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.operation = ANY (ARRAY['
    || (SELECT string_agg(quote_literal(o) || '::text', ', ' ORDER BY ord)
          FROM unnest(v_prior || v_other || v_this) WITH ORDINALITY AS u(o,ord))
    || ']))) EXECUTE FUNCTION _require_bound_replay_receipt_20261015()';
  IF v_def IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'FIELD_LOADS_PREFLIGHT: replay receipt guard operation list changed';
  END IF;
  v_ops := v_prior || v_other || v_this || ARRAY[
    'confirm_field_load', 'add_to_field_load', 'correct_field_load', 'record_field_load_leftover',
    'reverse_application_record'];
  DROP TRIGGER require_bound_replay_receipt_20261015 ON public.idempotency_keys;
  EXECUTE format('CREATE CONSTRAINT TRIGGER require_bound_replay_receipt_20261015 '
    || 'AFTER INSERT OR UPDATE ON public.idempotency_keys DEFERRABLE INITIALLY DEFERRED '
    || 'FOR EACH ROW WHEN (NEW.operation IN (%s)) '
    || 'EXECUTE FUNCTION public._require_bound_replay_receipt_20261015()',
    (SELECT string_agg(quote_literal(o), ', ' ORDER BY ord) FROM unnest(v_ops) WITH ORDINALITY AS u(o,ord)));
END
$extend_replay_guard$;

ALTER TABLE public.inventory_transactions
  ADD COLUMN field_load_id uuid REFERENCES public.field_loads(id) ON DELETE RESTRICT,
  ADD COLUMN field_load_revision_id uuid REFERENCES public.field_load_revisions(id) ON DELETE RESTRICT;
ALTER TABLE public.inventory_transactions DROP CONSTRAINT inventory_transactions_transaction_type_check;
ALTER TABLE public.inventory_transactions ADD CONSTRAINT inventory_transactions_transaction_type_check
  CHECK (transaction_type IN ('received','booked','delivered','returned','adjusted','transferred','job_applied',
    'cancelled_delivery_reversal','void_delivery_reversal','prebooked','released','prebook_reconciliation',
    'tote_fill_out','tote_fill_in','field_load'));
ALTER TABLE public.inventory_transactions ADD CONSTRAINT inventory_transactions_field_load_link_check
  CHECK ((transaction_type = 'field_load' AND field_load_id IS NOT NULL AND field_load_revision_id IS NOT NULL
          AND quantity > 0 AND ((from_location IS NULL) <> (to_location IS NULL)))
      OR (transaction_type <> 'field_load' AND field_load_id IS NULL AND field_load_revision_id IS NULL));

CREATE OR REPLACE FUNCTION public._lock_inventory_stock_keys(p_locations text[], p_product_ids uuid[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_key record;
BEGIN
  IF COALESCE(cardinality(p_locations), 0) <> COALESCE(cardinality(p_product_ids), 0) THEN
    RAISE EXCEPTION 'STOCK_KEY_LIST_INVALID';
  END IF;
  -- Receiving follows PO-item request order, so take its existing PO/stock serialization lock first.
  -- Delivery completion uses product-id order for Main Warehouse keys; this helper uses the same order
  -- within a location and locks all existing rows before creating any absent row.
  PERFORM pg_advisory_xact_lock(73492009);
  PERFORM i.id
    FROM public.inventory i
    JOIN (SELECT DISTINCT k.location COLLATE "C" AS location, k.product_id
            FROM unnest(p_locations, p_product_ids) AS k(location, product_id)
           WHERE k.location IS NOT NULL AND k.product_id IS NOT NULL) keys
      ON keys.location = i.location AND keys.product_id = i.product_id
   ORDER BY keys.location, keys.product_id
   FOR UPDATE OF i;

  FOR v_key IN
    SELECT DISTINCT k.location COLLATE "C" AS location, k.product_id
      FROM unnest(p_locations, p_product_ids) AS k(location, product_id)
     WHERE k.location IS NOT NULL AND k.product_id IS NOT NULL
     ORDER BY location, product_id
  LOOP
    INSERT INTO public.inventory(product_id, location, quantity_available, quantity_prebooked, quantity_on_order)
    VALUES (v_key.product_id, v_key.location, 0, 0, 0)
    ON CONFLICT (product_id, location) DO NOTHING;
    PERFORM 1 FROM public.inventory i
     WHERE i.product_id = v_key.product_id AND i.location = v_key.location
     FOR UPDATE;
  END LOOP;
END;
$function$;
REVOKE ALL ON FUNCTION public._lock_inventory_stock_keys(text[],uuid[]) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._lock_job_stock_rows_in_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_locations text[];
  v_products uuid[];
BEGIN
  IF NEW.stock_path = 'batch' THEN RETURN NULL; END IF;
  IF current_setting('crx.complete_job_rpc', true) IS DISTINCT FROM NEW.id::text THEN
    -- Preserve the deployed at_completion trigger's existing-row lock on status changes that
    -- did not come through complete_job; it never manufactured missing rows on that path.
    PERFORM 1 FROM public.inventory i
     WHERE i.location = 'Main Warehouse'
       AND i.product_id IN (SELECT jc.product_id FROM public.job_chemicals jc
                             WHERE jc.job_id = NEW.id AND jc.quantity > 0 AND jc.customer_supplied IS NOT TRUE)
     ORDER BY i.product_id, i.id FOR UPDATE;
    RETURN NULL;
  END IF;
  SELECT array_agg('Main Warehouse'::text ORDER BY x.product_id), array_agg(x.product_id ORDER BY x.product_id)
    INTO v_locations, v_products
    FROM (SELECT DISTINCT jc.product_id
            FROM public.job_chemicals jc
           WHERE jc.job_id = NEW.id AND jc.quantity > 0 AND jc.customer_supplied IS NOT TRUE) x;
  PERFORM public._lock_inventory_stock_keys(COALESCE(v_locations, '{}'), COALESCE(v_products, '{}'));
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public._lock_job_stock_rows_in_order() FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.field_loads
  ADD CONSTRAINT field_loads_current_revision_fk FOREIGN KEY (id, current_revision_id)
  REFERENCES public.field_load_revisions(load_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE public.field_loads
  ADD CONSTRAINT field_loads_leftover_revision_fk FOREIGN KEY (id, leftover_recorded_revision_id)
  REFERENCES public.field_load_revisions(load_id, id);

CREATE TRIGGER set_field_loads_updated_at
  BEFORE UPDATE ON public.field_loads
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

CREATE OR REPLACE FUNCTION public._field_load_store_inputs(p_load_id uuid, p_revision_id uuid, p_inputs jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_item jsonb;
  v_product_id uuid;
  v_line_id uuid;
  v_origin_job_id uuid;
  v_requested_job_id uuid;
  v_substitute_for uuid;
  v_amount numeric;
  v_input_unit text;
  v_stock_unit text;
  v_stock_amount numeric;
  v_rate numeric;
  v_rate_unit text;
  v_warehouse_id uuid;
  v_stock_location text;
  v_source_vendor_id uuid;
  v_source_vendor_name text;
  v_customer_supplied boolean;
  v_product_name text;
  v_product_form text;
  v_revision_kind text;
  v_previous_revision_id uuid;
  v_previous_input public.field_load_inputs%ROWTYPE;
  v_previous_match_count integer;
  v_previous_candidate_count integer;
  v_previous_match_mode text;
  v_previous_by_warehouse boolean;
  v_source_snapshot boolean := false;
  v_merged_add boolean;
  v_line record;
  v_flags text[];
BEGIN
  IF jsonb_typeof(p_inputs) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'FIELD_LOAD_INPUTS_INVALID: inputs must be a JSON array';
  END IF;
  IF jsonb_array_length(p_inputs) > 200 THEN
    RAISE EXCEPTION 'FIELD_LOAD_INPUTS_TOO_LARGE';
  END IF;
  SELECT r.kind INTO v_revision_kind
    FROM public.field_load_revisions r WHERE r.id = p_revision_id;
  SELECT l.current_revision_id INTO v_previous_revision_id
    FROM public.field_loads l WHERE l.id = p_load_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_inputs)
  LOOP
    IF jsonb_typeof(v_item) IS DISTINCT FROM 'object'
       OR (v_item->>'product_id') IS NULL
       OR (v_item->>'amount') IS NULL
       OR NULLIF(btrim(v_item->>'unit'), '') IS NULL THEN
      RAISE EXCEPTION 'FIELD_LOAD_INPUT_INVALID: each input needs product_id, amount and unit';
    END IF;
    v_product_id := (v_item->>'product_id')::uuid;
    v_amount := (v_item->>'amount')::numeric;
    v_input_unit := public.normalize_rate_unit(v_item->>'unit');
    IF v_amount < 0 OR v_amount::text IN ('NaN','Infinity','-Infinity') THEN
      RAISE EXCEPTION 'FIELD_LOAD_INPUT_AMOUNT_INVALID';
    END IF;

    v_substitute_for := NULLIF(v_item->>'substitute_for', '')::uuid;
    IF v_substitute_for IS NOT NULL AND NULLIF(v_item->>'job_chemical_id', '') IS NOT NULL
       AND NULLIF(v_item->>'job_chemical_id', '')::uuid IS DISTINCT FROM v_substitute_for THEN
      RAISE EXCEPTION 'FIELD_LOAD_SUBSTITUTE_LINE_INVALID: substitute_for must identify its originating job line';
    END IF;
    v_line_id := COALESCE(v_substitute_for, NULLIF(v_item->>'job_chemical_id', '')::uuid);
    v_requested_job_id := NULLIF(v_item->>'job_id', '')::uuid;
    v_origin_job_id := NULL;
    v_source_vendor_id := NULL;
    v_source_vendor_name := NULL;
    v_customer_supplied := false;
    v_source_snapshot := false;
    v_warehouse_id := NULL;
    v_product_name := NULL;
    v_stock_unit := NULL;
    v_product_form := NULL;
    v_stock_location := 'Main Warehouse';
    BEGIN
      v_rate := NULLIF(v_item->>'rate_per_acre', '')::numeric;
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'FIELD_LOAD_INPUT_RATE_INVALID';
    END;
    IF v_rate IS NOT NULL AND (v_rate < 0 OR v_rate::text IN ('NaN','Infinity','-Infinity')) THEN
      RAISE EXCEPTION 'FIELD_LOAD_INPUT_RATE_INVALID';
    END IF;
    v_rate_unit := NULLIF(v_item->>'rate_unit', '');

    IF v_revision_kind = 'correct' AND v_previous_revision_id IS NOT NULL AND v_line_id IS NULL THEN
      SELECT count(*)::integer INTO v_previous_match_count
        FROM public.field_load_inputs i
       WHERE i.revision_id = v_previous_revision_id
         AND i.product_id = v_product_id
         AND (v_requested_job_id IS NULL OR i.originating_job_id IS NOT DISTINCT FROM v_requested_job_id)
         AND i.substitute_for IS NULL
         AND i.rate_per_acre IS NOT DISTINCT FROM v_rate
         AND i.rate_unit IS NOT DISTINCT FROM v_rate_unit
         AND NOT i.is_carried_in;
      v_previous_match_mode := 'rate';
      v_previous_by_warehouse := false;
      IF v_previous_match_count = 0 THEN
        v_previous_match_mode := 'any';
        SELECT count(*)::integer INTO v_previous_match_count
          FROM public.field_load_inputs i
         WHERE i.revision_id = v_previous_revision_id
           AND i.product_id = v_product_id
           AND (v_requested_job_id IS NULL OR i.originating_job_id IS NOT DISTINCT FROM v_requested_job_id)
           AND i.substitute_for IS NULL
           AND NOT i.is_carried_in;
      END IF;
      IF v_previous_match_count > 1 AND NULLIF(v_item->>'warehouse_id', '') IS NOT NULL THEN
        v_previous_candidate_count := v_previous_match_count;
        v_previous_by_warehouse := true;
        SELECT count(*)::integer INTO v_previous_match_count
          FROM public.field_load_inputs i
         WHERE i.revision_id = v_previous_revision_id
           AND i.product_id = v_product_id
           AND (v_requested_job_id IS NULL OR i.originating_job_id IS NOT DISTINCT FROM v_requested_job_id)
           AND i.substitute_for IS NULL
           AND i.warehouse_id = (v_item->>'warehouse_id')::uuid
           -- Taha MED 4: narrow the rate-matched set by warehouse; never widen past the rate.
           AND (v_previous_match_mode = 'any' OR (i.rate_per_acre IS NOT DISTINCT FROM v_rate
                AND i.rate_unit IS NOT DISTINCT FROM v_rate_unit))
           AND NOT i.is_carried_in;
        IF v_previous_match_count = 0 THEN
          v_previous_match_count := v_previous_candidate_count;
        END IF;
      END IF;
      IF v_previous_match_count > 1 THEN
        RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_SOURCE_AMBIGUOUS: unlinked product has multiple prior snapshots';
      ELSIF v_previous_match_count = 1 THEN
        SELECT i.* INTO v_previous_input
          FROM public.field_load_inputs i
         WHERE i.revision_id = v_previous_revision_id
           AND i.product_id = v_product_id
           AND (v_requested_job_id IS NULL OR i.originating_job_id IS NOT DISTINCT FROM v_requested_job_id)
           AND i.substitute_for IS NULL
           AND NOT i.is_carried_in
           -- Codex P2 (717dfd3cf): pick the one snapshot the count above validated, never another source.
           AND (v_previous_match_mode = 'any' OR (i.rate_per_acre IS NOT DISTINCT FROM v_rate
                AND i.rate_unit IS NOT DISTINCT FROM v_rate_unit))
           AND (NOT v_previous_by_warehouse OR i.warehouse_id = (v_item->>'warehouse_id')::uuid);
        v_source_snapshot := true;
      END IF;
    ELSIF v_revision_kind = 'correct' AND v_previous_revision_id IS NOT NULL AND v_line_id IS NOT NULL THEN
      SELECT count(*)::integer INTO v_previous_match_count
        FROM public.field_load_inputs i
       WHERE i.revision_id = v_previous_revision_id
         AND i.originating_job_chemical_id = v_line_id
         AND i.product_id = v_product_id
         AND i.substitute_for IS NOT DISTINCT FROM v_substitute_for
         AND NOT i.is_carried_in;
      IF v_previous_match_count > 1 THEN
        RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_SOURCE_AMBIGUOUS: line has multiple prior snapshots';
      ELSIF v_previous_match_count = 1 THEN
        SELECT i.* INTO v_previous_input
          FROM public.field_load_inputs i
         WHERE i.revision_id = v_previous_revision_id
           AND i.originating_job_chemical_id = v_line_id
           AND i.product_id = v_product_id
           AND i.substitute_for IS NOT DISTINCT FROM v_substitute_for
           AND NOT i.is_carried_in;
        v_source_snapshot := true;
      END IF;
    END IF;

    IF v_source_snapshot THEN
      v_origin_job_id := v_previous_input.originating_job_id;
      IF v_requested_job_id IS NOT NULL AND v_requested_job_id IS DISTINCT FROM v_origin_job_id THEN
        RAISE EXCEPTION 'FIELD_LOAD_JOB_LINE_INVALID: line and job do not match';
      END IF;
      IF v_substitute_for IS NULL AND v_previous_input.product_id IS DISTINCT FROM v_product_id THEN
        RAISE EXCEPTION 'FIELD_LOAD_PRODUCT_LINE_MISMATCH: product does not match the selected job line';
      END IF;
      v_source_vendor_id := v_previous_input.source_vendor_id;
      v_source_vendor_name := v_previous_input.source_vendor_name;
      v_customer_supplied := v_previous_input.source_customer_supplied;
      v_rate := v_previous_input.rate_per_acre;
      v_rate_unit := v_previous_input.rate_unit;
      v_stock_location := v_previous_input.stock_location;
    ELSIF v_line_id IS NOT NULL THEN
      SELECT jc.job_id, jc.product_id, jc.source_vendor_id,
             COALESCE(source_vendor.is_customer_source, false) AS is_customer_source,
             jc.rate_per_acre, jc.rate_unit, NULLIF(btrim(jc.warehouse), '') AS warehouse
        INTO v_line
        FROM public.job_chemicals jc
        LEFT JOIN public.vendors source_vendor ON source_vendor.id = jc.source_vendor_id
        JOIN public.field_load_jobs lj ON lj.job_id = jc.job_id AND lj.load_id = p_load_id
       WHERE jc.id = v_line_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'FIELD_LOAD_JOB_LINE_INVALID: line must belong to a job on this load';
      END IF;
      v_origin_job_id := v_line.job_id;
      IF v_requested_job_id IS NOT NULL AND v_requested_job_id IS DISTINCT FROM v_origin_job_id THEN
        RAISE EXCEPTION 'FIELD_LOAD_JOB_LINE_INVALID: line and job do not match';
      END IF;
      IF v_substitute_for IS NULL AND v_line.product_id IS DISTINCT FROM v_product_id THEN
        RAISE EXCEPTION 'FIELD_LOAD_PRODUCT_LINE_MISMATCH: product does not match the selected job line';
      END IF;
      v_source_vendor_id := CASE WHEN v_substitute_for IS NULL THEN v_line.source_vendor_id ELSE NULL END;
      v_customer_supplied := CASE WHEN v_substitute_for IS NULL THEN v_line.is_customer_source ELSE false END;
      -- A linked recipe line is authoritative for its saved rate; caller JSON may
      -- describe a free input but cannot rewrite the recipe snapshot.
      v_rate := v_line.rate_per_acre;
      v_rate_unit := v_line.rate_unit;
      v_stock_location := COALESCE(v_line.warehouse, 'Main Warehouse');

      IF v_revision_kind = 'correct' AND v_previous_revision_id IS NOT NULL THEN
        SELECT count(*)::integer INTO v_previous_match_count
          FROM public.field_load_inputs i
         WHERE i.revision_id = v_previous_revision_id
           AND i.product_id = v_product_id
           AND i.originating_job_id IS NOT DISTINCT FROM v_origin_job_id
           AND i.substitute_for IS NOT DISTINCT FROM v_substitute_for
           AND i.rate_per_acre IS NOT DISTINCT FROM v_rate
           AND i.rate_unit IS NOT DISTINCT FROM v_rate_unit
           AND NOT i.is_carried_in;
        IF v_previous_match_count = 0 THEN
          SELECT count(*)::integer INTO v_previous_match_count
            FROM public.field_load_inputs i
           WHERE i.revision_id = v_previous_revision_id
             AND i.product_id = v_product_id
             AND i.originating_job_id IS NOT DISTINCT FROM v_origin_job_id
             AND i.substitute_for IS NOT DISTINCT FROM v_substitute_for
             AND NOT i.is_carried_in;
        END IF;
        IF v_previous_match_count > 1 THEN
          RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_SOURCE_AMBIGUOUS: product has multiple prior snapshots';
        ELSIF v_previous_match_count = 1 THEN
          SELECT i.* INTO v_previous_input
            FROM public.field_load_inputs i
           WHERE i.revision_id = v_previous_revision_id
             AND i.product_id = v_product_id
             AND i.originating_job_id IS NOT DISTINCT FROM v_origin_job_id
             AND i.substitute_for IS NOT DISTINCT FROM v_substitute_for
             AND NOT i.is_carried_in
           ORDER BY (i.rate_per_acre IS NOT DISTINCT FROM v_rate AND i.rate_unit IS NOT DISTINCT FROM v_rate_unit) DESC
           LIMIT 1;
          v_source_snapshot := true;
          v_line_id := v_previous_input.originating_job_chemical_id;
          v_source_vendor_id := v_previous_input.source_vendor_id;
          v_source_vendor_name := v_previous_input.source_vendor_name;
          v_customer_supplied := v_previous_input.source_customer_supplied;
          v_rate := v_previous_input.rate_per_acre;
          v_rate_unit := v_previous_input.rate_unit;
          v_stock_location := v_previous_input.stock_location;
        END IF;
      END IF;
    ELSE
      IF v_requested_job_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.field_load_jobs lj WHERE lj.load_id = p_load_id AND lj.job_id = v_requested_job_id
      ) THEN
        RAISE EXCEPTION 'FIELD_LOAD_JOB_INVALID: job must be linked to this load';
      END IF;
      v_origin_job_id := v_requested_job_id;
    END IF;

    SELECT p.product_name, NULLIF(p.inventory_unit, ''), p.product_form::text
      INTO v_product_name, v_stock_unit, v_product_form
      FROM public.products p WHERE p.id = v_product_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_PRODUCT_NOT_FOUND'; END IF;
    -- The product's inventory unit defines the ledger unit. The warehouse is selected
    -- independently and never taken from caller-supplied source fields.
    IF NULLIF(v_item->>'warehouse_id', '') IS NOT NULL THEN
      v_warehouse_id := (v_item->>'warehouse_id')::uuid;
      SELECT w.name INTO v_stock_location FROM public.warehouses w WHERE w.id = v_warehouse_id AND w.is_active;
    ELSIF v_source_snapshot AND v_previous_input.warehouse_id IS NOT NULL THEN
      v_warehouse_id := v_previous_input.warehouse_id;
      PERFORM 1 FROM public.warehouses w WHERE w.id = v_warehouse_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_WAREHOUSE_INVALID: prior warehouse snapshot is missing'; END IF;
    ELSE
      SELECT w.id, w.name INTO v_warehouse_id, v_stock_location
        FROM public.warehouses w WHERE w.name = v_stock_location AND w.is_active;
    END IF;
    IF v_warehouse_id IS NULL OR v_stock_location IS NULL THEN
      RAISE EXCEPTION 'FIELD_LOAD_WAREHOUSE_INVALID: select an active warehouse';
    END IF;

    v_stock_amount := NULL;
    IF v_stock_unit IS NOT NULL THEN
      -- Raw unit: normalize_rate_unit folds 'fl oz' to 'oz', which would hide a fluid unit on a dry product.
      v_stock_amount := public._field_load_convert_to_stock(v_amount, v_item->>'unit', v_stock_unit, v_product_form);
    END IF;
    v_flags := '{}';
    IF v_stock_amount IS NULL THEN v_flags := array_append(v_flags, 'UNIT_CONVERSION_MISSING'); END IF;
    IF v_source_vendor_id IS NOT NULL AND NOT v_source_snapshot THEN
      SELECT v.name INTO v_source_vendor_name FROM public.vendors v WHERE v.id = v_source_vendor_id;
    END IF;
    IF v_customer_supplied AND v_source_vendor_id IS NOT NULL THEN
      IF v_origin_job_id IS NOT NULL AND EXISTS (
        SELECT 1
          FROM public.field_load_jobs lj
          JOIN public.jobs other_job ON other_job.id = lj.job_id
          JOIN public.jobs source_job ON source_job.id = v_origin_job_id
         WHERE lj.load_id = p_load_id AND other_job.customer_id IS DISTINCT FROM source_job.customer_id
      ) THEN
        v_flags := array_append(v_flags, 'VENDOR_USED_FOR_ANOTHER_CUSTOMER');
      END IF;
    END IF;

    v_merged_add := false;
    IF v_revision_kind = 'add' THEN
      -- Add RPCs pass the delta. Fold a repeated product line into the copied
      -- full-content snapshot so revision 2 contains 61 rather than duplicate
      -- 58 and 3 rows for the same source/location.
      UPDATE public.field_load_inputs existing
         SET input_amount = existing.input_amount + v_amount,
             stock_amount = CASE WHEN existing.conversion_missing OR v_stock_amount IS NULL
                                 THEN NULL ELSE existing.stock_amount + v_stock_amount END,
             conversion_missing = existing.conversion_missing OR v_stock_amount IS NULL,
             review_flags = ARRAY(SELECT DISTINCT flag FROM unnest(existing.review_flags || v_flags) flag ORDER BY flag)
       WHERE existing.revision_id = p_revision_id
         AND existing.product_id = v_product_id
         AND existing.source_customer_supplied = v_customer_supplied
         AND existing.source_vendor_id IS NOT DISTINCT FROM v_source_vendor_id
         AND existing.stock_location = v_stock_location
         AND existing.warehouse_id IS NOT DISTINCT FROM v_warehouse_id
         AND existing.stock_unit IS NOT DISTINCT FROM v_stock_unit
         AND existing.originating_job_id IS NOT DISTINCT FROM v_origin_job_id
         AND existing.originating_job_chemical_id IS NOT DISTINCT FROM v_line_id
         AND existing.input_unit = v_item->>'unit'
         AND existing.rate_per_acre IS NOT DISTINCT FROM v_rate
         AND existing.rate_unit IS NOT DISTINCT FROM v_rate_unit
         AND existing.substitute_for IS NOT DISTINCT FROM v_substitute_for;
      v_merged_add := FOUND;
    END IF;

    IF NOT v_merged_add THEN
      INSERT INTO public.field_load_inputs (
      load_id, revision_id, product_id, product_name, input_amount, input_unit, stock_amount, stock_unit,
      rate_per_acre, rate_unit, originating_job_id, originating_job_chemical_id,
      source_customer_supplied, source_vendor_id, source_vendor_name, warehouse_id, stock_location,
      substitute_for, conversion_missing, review_flags
      ) VALUES (
      p_load_id, p_revision_id, v_product_id, v_product_name, v_amount, v_item->>'unit', v_stock_amount,
      v_stock_unit, v_rate, v_rate_unit, v_origin_job_id, v_line_id,
      v_customer_supplied, v_source_vendor_id, v_source_vendor_name, v_warehouse_id, v_stock_location,
      v_substitute_for, v_stock_amount IS NULL, v_flags
      );
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM public.field_load_inputs i
     WHERE i.revision_id = p_revision_id AND NOT i.is_carried_in
     GROUP BY i.product_id, i.source_vendor_id, i.stock_location,
              i.originating_job_id, i.originating_job_chemical_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'FIELD_LOAD_DUPLICATE_INPUT: repeat a product only with a different source line or warehouse';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_load_store_inputs(uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._field_load_write_stock_delta(p_load_id uuid, p_revision_id uuid, p_previous_revision_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_locations text[];
  v_products uuid[];
  v_key record;
  v_old numeric;
  v_new numeric;
  v_delta numeric;
  v_after numeric;
  v_job_id uuid;
  v_job_count integer;
  v_short boolean := false;
BEGIN
  SELECT count(*), (array_agg(lj.job_id ORDER BY lj.job_id))[1]
    INTO v_job_count, v_job_id
    FROM public.field_load_jobs lj WHERE lj.load_id = p_load_id;
  IF v_job_count <> 1 THEN v_job_id := NULL; END IF;

  WITH new_stock AS (
    SELECT i.product_id, i.stock_location, sum(i.stock_amount) AS qty
      FROM public.field_load_inputs i
     WHERE i.revision_id = p_revision_id AND i.stock_amount IS NOT NULL AND NOT i.conversion_missing
       AND i.source_customer_supplied IS NOT TRUE
     GROUP BY i.product_id, i.stock_location
  ), old_stock AS (
    SELECT i.product_id, i.stock_location, sum(i.stock_amount) AS qty
      FROM public.field_load_inputs i
     WHERE p_previous_revision_id IS NOT NULL AND i.revision_id = p_previous_revision_id
       AND i.stock_amount IS NOT NULL AND NOT i.conversion_missing
       AND i.source_customer_supplied IS NOT TRUE
     GROUP BY i.product_id, i.stock_location
  ), keys AS (
    SELECT product_id, stock_location FROM new_stock UNION SELECT product_id, stock_location FROM old_stock
  )
  SELECT array_agg(k.stock_location ORDER BY k.stock_location COLLATE "C", k.product_id),
         array_agg(k.product_id ORDER BY k.stock_location COLLATE "C", k.product_id)
    INTO v_locations, v_products FROM keys k;
  IF COALESCE(cardinality(v_products), 0) = 0 THEN RETURN false; END IF;
  PERFORM public._lock_inventory_stock_keys(v_locations, v_products);

  FOR v_key IN
    WITH new_stock AS (
      SELECT i.product_id, i.stock_location, sum(i.stock_amount) AS qty
        FROM public.field_load_inputs i
       WHERE i.revision_id = p_revision_id AND i.stock_amount IS NOT NULL AND NOT i.conversion_missing
         AND i.source_customer_supplied IS NOT TRUE
       GROUP BY i.product_id, i.stock_location
    ), old_stock AS (
      SELECT i.product_id, i.stock_location, sum(i.stock_amount) AS qty
        FROM public.field_load_inputs i
       WHERE p_previous_revision_id IS NOT NULL AND i.revision_id = p_previous_revision_id
         AND i.stock_amount IS NOT NULL AND NOT i.conversion_missing
         AND i.source_customer_supplied IS NOT TRUE
       GROUP BY i.product_id, i.stock_location
    ), keys AS (
      SELECT product_id, stock_location FROM new_stock UNION SELECT product_id, stock_location FROM old_stock
    )
    SELECT k.product_id, k.stock_location,
           COALESCE(o.qty, 0) AS old_qty, COALESCE(n.qty, 0) AS new_qty
      FROM keys k LEFT JOIN old_stock o USING (product_id, stock_location)
      LEFT JOIN new_stock n USING (product_id, stock_location)
     ORDER BY k.stock_location COLLATE "C", k.product_id
  LOOP
    v_old := v_key.old_qty;
    v_new := v_key.new_qty;
    v_delta := v_old - v_new;
    IF v_delta = 0 THEN CONTINUE; END IF;
    UPDATE public.inventory i
       SET quantity_available = i.quantity_available + v_delta, updated_at = now()
     WHERE i.product_id = v_key.product_id AND i.location = v_key.stock_location
     RETURNING i.quantity_available INTO v_after;
    IF v_after < 0 THEN v_short := true; END IF;
    INSERT INTO public.inventory_transactions (
      product_id, transaction_type, quantity, from_location, to_location, job_id,
      performed_by, notes, requires_review, field_load_id, field_load_revision_id
    ) VALUES (
      v_key.product_id, 'field_load', abs(v_delta),
      CASE WHEN v_delta < 0 THEN v_key.stock_location END,
      CASE WHEN v_delta > 0 THEN v_key.stock_location END,
      v_job_id, auth.uid(), 'Field load revision ' || p_revision_id::text,
      v_after < 0, p_load_id, p_revision_id
    );
  END LOOP;
  RETURN v_short;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_load_write_stock_delta(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._field_load_create_revision(
  p_load_id uuid, p_expected_revision_id uuid, p_kind text, p_reason text,
  p_inputs jsonb, p_actor uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_previous uuid;
  v_revision_id uuid;
  v_revision_number integer;
  v_short boolean;
  v_load jsonb;
  v_flags text[] := '{}';
BEGIN
  SELECT l.current_revision_id INTO v_previous FROM public.field_loads l WHERE l.id = p_load_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
  IF v_previous IS DISTINCT FROM p_expected_revision_id THEN
    RAISE EXCEPTION 'This load has changed since you opened it';
  END IF;
  SELECT COALESCE(max(r.revision_number), 0) + 1 INTO v_revision_number
    FROM public.field_load_revisions r WHERE r.load_id = p_load_id;
  INSERT INTO public.field_load_revisions(load_id, revision_number, kind, corrects_revision_id, reason, performed_by)
  VALUES (p_load_id, v_revision_number, p_kind,
          CASE WHEN p_kind = 'correct' THEN p_expected_revision_id END, NULLIF(btrim(p_reason), ''), p_actor)
  RETURNING id INTO v_revision_id;

  IF p_kind = 'add' THEN
    INSERT INTO public.field_load_inputs (
      load_id, revision_id, product_id, product_name, input_amount, input_unit, stock_amount, stock_unit,
      rate_per_acre, rate_unit, originating_job_id, originating_job_chemical_id,
      source_customer_supplied, source_vendor_id, source_vendor_name, warehouse_id, stock_location,
      substitute_for, is_carried_in, conversion_missing, review_flags
    )
    SELECT i.load_id, v_revision_id, i.product_id, i.product_name, i.input_amount, i.input_unit, i.stock_amount,
      i.stock_unit, i.rate_per_acre, i.rate_unit, i.originating_job_id, i.originating_job_chemical_id,
      i.source_customer_supplied, i.source_vendor_id, i.source_vendor_name, i.warehouse_id, i.stock_location,
      i.substitute_for, i.is_carried_in, i.conversion_missing, i.review_flags
      FROM public.field_load_inputs i WHERE i.revision_id = v_previous;
  END IF;
  PERFORM public._field_load_store_inputs(p_load_id, v_revision_id, p_inputs);
  SELECT COALESCE(array_agg(DISTINCT f.flag ORDER BY f.flag), '{}')
    INTO v_flags
    FROM public.field_load_inputs i CROSS JOIN LATERAL unnest(i.review_flags) f(flag)
   WHERE i.revision_id = v_revision_id;
  IF EXISTS (
    SELECT 1 FROM public.field_load_jobs lj
    JOIN public.jobs j ON j.id = lj.job_id
    WHERE lj.load_id = p_load_id AND EXISTS (
      SELECT 1 FROM public.job_chemicals jc
      WHERE jc.job_id = j.id AND NOT EXISTS (
        SELECT 1 FROM public.field_load_inputs i
        WHERE i.revision_id = v_revision_id AND i.product_id = jc.product_id
          AND i.rate_per_acre IS NOT DISTINCT FROM jc.rate_per_acre
          AND i.source_vendor_id IS NOT DISTINCT FROM jc.source_vendor_id
          AND i.source_customer_supplied IS NOT DISTINCT FROM COALESCE(jc.customer_supplied, false)
          AND i.originating_job_id IS NOT DISTINCT FROM j.id
      )
    )
  ) THEN v_flags := array_append(v_flags, 'MIX_DIFFERS_FROM_RECIPE'); END IF;
  IF EXISTS (SELECT 1 FROM public.field_load_inputs i WHERE i.revision_id = v_revision_id AND i.substitute_for IS NOT NULL) THEN
    v_flags := array_append(v_flags, 'SUBSTITUTE_REQUIRES_OFFICE_PRICE');
  END IF;
  v_short := public._field_load_write_stock_delta(p_load_id, v_revision_id, v_previous);
  IF v_short THEN v_flags := array_append(v_flags, 'SHORT_STOCK'); END IF;
  UPDATE public.field_loads l
     SET current_revision_id = v_revision_id,
         requires_review = l.requires_review OR cardinality(v_flags) > 0,
         review_flags = ARRAY(SELECT DISTINCT x FROM unnest(l.review_flags || v_flags) x ORDER BY x),
         updated_at = now()
   WHERE l.id = p_load_id;
  v_load := public._field_load_public_json(p_load_id);
  RETURN v_load;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_load_create_revision(uuid,uuid,text,text,jsonb,uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._field_load_carried_mix(p_source_load_id uuid, p_carried_gallons numeric)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  WITH RECURSIVE chain(load_id, scale, depth) AS (
    SELECT l.id, p_carried_gallons / NULLIF(l.finished_gallons, 0), 0
      FROM public.field_loads l WHERE l.id = p_source_load_id
    UNION ALL
    SELECT source.id, chain.scale * current_load.carried_in_gallons / NULLIF(source.finished_gallons, 0), chain.depth + 1
      FROM chain
      JOIN public.field_loads current_load ON current_load.id = chain.load_id
      JOIN public.field_loads source ON source.id = current_load.carried_in_from_load_id
     WHERE current_load.carried_in_gallons > 0 AND chain.depth < 100
  ), mix AS (
    SELECT i.product_id, i.product_name, i.stock_unit, i.rate_per_acre, i.rate_unit,
           i.source_customer_supplied, i.source_vendor_id, i.source_vendor_name, i.stock_location,
           sum(i.stock_amount * chain.scale) AS amount
      FROM chain
      JOIN public.field_loads l ON l.id = chain.load_id
      JOIN public.field_load_inputs i ON i.revision_id = l.current_revision_id
     WHERE i.stock_amount IS NOT NULL
     GROUP BY i.product_id, i.product_name, i.stock_unit, i.rate_per_acre, i.rate_unit,
              i.source_customer_supplied, i.source_vendor_id, i.source_vendor_name, i.stock_location
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'product_id', mix.product_id, 'product_name', mix.product_name, 'amount', mix.amount,
    'unit', mix.stock_unit, 'rate_per_acre', mix.rate_per_acre, 'rate_unit', mix.rate_unit,
    'source_vendor_id', mix.source_vendor_id, 'source_vendor_name', mix.source_vendor_name,
    'source_label', CASE WHEN mix.source_customer_supplied THEN '(customer)' ELSE mix.source_vendor_name END,
    'customer_supplied', mix.source_customer_supplied, 'warehouse', mix.stock_location)
    ORDER BY mix.product_name, mix.product_id, mix.stock_location), '[]'::jsonb)
    FROM mix
$function$;
REVOKE ALL ON FUNCTION public._field_load_carried_mix(uuid,numeric) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._field_load_public_json(p_load_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_build_object(
    'load_id', l.id, 'vehicle_id', l.vehicle_id, 'vehicle_name', v.vehicle_name,
    'mixed_by_name', l.mixed_by_name, 'confirmed_by', l.confirmed_by, 'confirmed_at', l.confirmed_at,
    'finished_gallons', l.finished_gallons, 'water_gallons', l.water_gallons,
    'carried_in_from_load_id', l.carried_in_from_load_id, 'carried_in_gallons', l.carried_in_gallons,
    'leftover_gallons', l.leftover_gallons, 'leftover_disposition', l.leftover_disposition,
    'status', l.status, 'current_revision_id', l.current_revision_id,
    'requires_review', l.requires_review, 'review_flags', l.review_flags,
    'jobs', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'job_id', j.id, 'job_number', j.job_number, 'customer_name', c.farm_name,
        'field_names', COALESCE((SELECT array_agg(f.field_name ORDER BY f.field_name)
                                  FROM public.job_fields jf JOIN public.fields f ON f.id = jf.field_id
                                 WHERE jf.job_id = j.id), '{}')) ORDER BY j.job_number)
      FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
      JOIN public.customers c ON c.id = j.customer_id WHERE lj.load_id = l.id), '[]'::jsonb),
    'revisions', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'revision_id', r.id, 'revision_number', r.revision_number, 'kind', r.kind,
        'corrects_revision_id', r.corrects_revision_id, 'reason', r.reason,
        'performed_by', r.performed_by, 'created_at', r.created_at,
        'inputs', COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'product_id', i.product_id, 'product_name', i.product_name, 'amount', i.input_amount,
            'unit', i.input_unit, 'stock_amount', i.stock_amount, 'stock_unit', i.stock_unit,
            'rate_per_acre', i.rate_per_acre, 'rate_unit', i.rate_unit,
            'source_vendor_id', i.source_vendor_id, 'source_vendor_name', i.source_vendor_name,
            'source_label', CASE WHEN i.source_customer_supplied THEN '(customer)' ELSE i.source_vendor_name END,
            'customer_supplied', i.source_customer_supplied, 'warehouse_id', i.warehouse_id,
            'warehouse', i.stock_location, 'originating_job_id', i.originating_job_id,
            'originating_job_chemical_id', i.originating_job_chemical_id,
            'substitute_for', i.substitute_for, 'conversion_missing', i.conversion_missing,
            'review_flags', i.review_flags) ORDER BY i.id)
          FROM public.field_load_inputs i WHERE i.revision_id = r.id), '[]'::jsonb))
        ORDER BY r.revision_number)
      FROM public.field_load_revisions r WHERE r.load_id = l.id), '[]'::jsonb),
    'carried_in_mix', CASE WHEN source.id IS NULL THEN '[]'::jsonb
      ELSE public._field_load_carried_mix(source.id, l.carried_in_gallons) END
  )
  FROM public.field_loads l
  JOIN public.vehicles v ON v.id = l.vehicle_id
  LEFT JOIN public.field_loads source ON source.id = l.carried_in_from_load_id
  WHERE l.id = p_load_id;
$function$;
REVOKE ALL ON FUNCTION public._field_load_public_json(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.confirm_field_load(
  p_load_id uuid, p_vehicle_id uuid, p_mixed_by_name text,
  p_finished_gallons numeric, p_water_gallons numeric,
  p_leftover_gallons numeric, p_leftover_disposition text,
  p_job_ids uuid[], p_inputs jsonb, p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
  v_vehicle record;
  v_member_profile uuid;
  v_matching_crew_count integer := 0;
  v_matching_profile_count integer := 0;
  v_source_id uuid;
  v_source_leftover numeric := 0;
  v_last record;
  v_job_count integer;
  v_flags text[] := '{}';
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false))
           OR p.role = 'applicator')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED' USING ERRCODE = '22023';
  END IF;
  IF p_load_id IS NULL OR p_vehicle_id IS NULL OR NULLIF(btrim(p_mixed_by_name), '') IS NULL
     OR p_finished_gallons IS NULL OR p_water_gallons IS NULL OR p_finished_gallons < 0 OR p_water_gallons < 0
     OR p_job_ids IS NULL OR cardinality(p_job_ids) = 0 OR p_inputs IS NULL THEN
    RAISE EXCEPTION 'FIELD_LOAD_REQUEST_INVALID';
  END IF;
  IF jsonb_typeof(p_inputs) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'FIELD_LOAD_INPUTS_INVALID: inputs must be a JSON array';
  END IF;
  IF jsonb_array_length(p_inputs) = 0 THEN
    RAISE EXCEPTION 'FIELD_LOAD_INPUTS_INVALID: at least one input is required';
  END IF;
  IF p_finished_gallons::text IN ('NaN','Infinity','-Infinity') OR p_water_gallons::text IN ('NaN','Infinity','-Infinity') THEN
    RAISE EXCEPTION 'FIELD_LOAD_GALLONS_INVALID';
  END IF;
  IF p_water_gallons > p_finished_gallons THEN RAISE EXCEPTION 'FIELD_LOAD_WATER_INVALID'; END IF;
  IF (p_leftover_disposition IS NULL) <> (p_leftover_gallons IS NULL)
     OR (p_leftover_disposition IS NOT NULL AND p_leftover_disposition NOT IN ('ran_dry','carried','to_tote','none'))
     OR (p_leftover_gallons IS NOT NULL AND (p_leftover_gallons < 0 OR p_leftover_gallons::text IN ('NaN','Infinity','-Infinity'))) THEN
    RAISE EXCEPTION 'FIELD_LOAD_LEFTOVER_INVALID';
  END IF;
  IF p_leftover_disposition = 'none' AND (p_water_gallons <> 0 OR p_leftover_gallons <> 0) THEN
    RAISE EXCEPTION 'LEFTOVER_NONE_REQUIRES_DRY_LOAD';
  END IF;
  IF p_leftover_disposition = 'ran_dry' AND p_leftover_gallons <> 0 THEN
    RAISE EXCEPTION 'RAN_DRY_REQUIRES_ZERO_GALLONS';
  END IF;
  IF p_leftover_disposition IN ('carried','to_tote') AND p_leftover_gallons = 0 THEN
    RAISE EXCEPTION 'LEFTOVER_GALLONS_REQUIRED';
  END IF;
  IF (SELECT count(DISTINCT x) FROM unnest(p_job_ids) x) <> cardinality(p_job_ids)
     OR array_position(p_job_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_LOAD_JOBS_DUPLICATE_OR_NULL';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_inputs) e WHERE (e->>'amount')::numeric <= 0) THEN
    RAISE EXCEPTION 'FIELD_LOAD_INPUT_AMOUNT_INVALID';
  END IF;

  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'load_id', p_load_id, 'vehicle_id', p_vehicle_id,
    'mixed_by_name', btrim(p_mixed_by_name), 'finished_gallons', p_finished_gallons,
    'water_gallons', p_water_gallons, 'leftover_gallons', p_leftover_gallons,
    'leftover_disposition', p_leftover_disposition,
    'job_ids', to_jsonb(ARRAY(SELECT x FROM unnest(p_job_ids) x ORDER BY x)), 'inputs', p_inputs
  ));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'confirm_field_load', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay->'result') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
    IF (SELECT count(*) FROM public.jobs j WHERE j.id = ANY(p_job_ids)) <> cardinality(p_job_ids) THEN
      RAISE EXCEPTION 'FIELD_LOAD_JOB_NOT_FOUND';
    END IF;
    IF EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = ANY(p_job_ids)
                AND (j.stock_path <> 'batch' OR j.deleted_at IS NOT NULL OR j.invoice_id IS NOT NULL
                     OR j.status NOT IN ('scheduled','in_progress'))) THEN
      RAISE EXCEPTION 'FIELD_LOAD_JOB_NOT_OPEN_BATCH: every job must be open on the batch stock path';
    END IF;
    IF EXISTS (
        SELECT 1 FROM public.blend_tickets bt
        JOIN public.invoices i ON i.blend_ticket_id = bt.id
        WHERE bt.job_id = ANY(p_job_ids) AND i.deleted_at IS NULL
          AND COALESCE(i.status, '') NOT IN ('voided','cancelled')) THEN
      RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED';
    END IF;
    RETURN v_replay->'result';
  END IF;

  -- Lock order: rig, job rows by id, load row, then global (warehouse, product) stock keys.
  -- Keep lifecycle and recipe writers serialized while allowing booking-draw FK checks to key-share a batch job.
  SELECT v.id, v.vehicle_name INTO v_vehicle
    FROM public.vehicles v WHERE v.id = p_vehicle_id AND v.status = 'active' FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_RIG_INVALID: select an active rig'; END IF;
  PERFORM j.id FROM public.jobs j WHERE j.id = ANY(p_job_ids) ORDER BY j.id FOR NO KEY UPDATE;
  GET DIAGNOSTICS v_job_count = ROW_COUNT;
  IF v_job_count <> cardinality(p_job_ids) THEN RAISE EXCEPTION 'FIELD_LOAD_JOB_NOT_FOUND'; END IF;
  IF EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = ANY(p_job_ids)
              AND (j.stock_path <> 'batch' OR j.deleted_at IS NOT NULL OR j.invoice_id IS NOT NULL
                   OR j.status NOT IN ('scheduled','in_progress'))) THEN
    RAISE EXCEPTION 'FIELD_LOAD_JOB_NOT_OPEN_BATCH: every job must be open on the batch stock path';
  END IF;
  IF EXISTS (
      SELECT 1 FROM public.blend_tickets bt
      JOIN public.invoices i ON i.blend_ticket_id = bt.id
      WHERE bt.job_id = ANY(p_job_ids) AND i.deleted_at IS NULL
        AND COALESCE(i.status, '') NOT IN ('voided','cancelled')) THEN
    RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED';
  END IF;

  SELECT count(*)::integer, CASE WHEN count(*) = 1 THEN min(gcm.profile_id::text)::uuid END
    INTO v_matching_crew_count, v_member_profile
    FROM public.ground_crew_members gcm
    JOIN public.ground_crews gc ON gc.id = gcm.crew_id AND gc.is_active
   WHERE lower(btrim(gcm.name)) = lower(btrim(p_mixed_by_name)) AND gcm.is_active;
  IF v_matching_crew_count = 0 THEN
    SELECT count(*)::integer, CASE WHEN count(*) = 1 THEN min(p.id::text)::uuid END
      INTO v_matching_profile_count, v_member_profile
      FROM public.profiles p
     WHERE p.role = 'applicator' AND p.is_active AND lower(btrim(p.full_name)) = lower(btrim(p_mixed_by_name));
  ELSE
    v_matching_profile_count := 0;
  END IF;
  IF v_matching_crew_count = 0 AND v_matching_profile_count = 0 THEN
    RAISE EXCEPTION 'FIELD_LOAD_MIXER_INVALID: mixer must be an active crew member or applicator';
  END IF;

  -- Carry is claimed while holding the rig row, so two next loads cannot both consume it.
  SELECT l.id, l.leftover_gallons, l.finished_gallons, l.current_revision_id,
         l.carried_in_from_load_id, l.carried_in_taken_by_load_id, l.leftover_disposition
    INTO v_last
    FROM public.field_loads l
   WHERE l.vehicle_id = p_vehicle_id
   ORDER BY l.confirmed_at DESC, l.id DESC LIMIT 1;
  IF v_last.id IS NOT NULL AND v_last.leftover_disposition = 'carried'
     AND COALESCE(v_last.leftover_gallons, 0) > 0 AND v_last.carried_in_taken_by_load_id IS NULL THEN
    SELECT l.id, l.leftover_gallons
      INTO v_source_id, v_source_leftover FROM public.field_loads l WHERE l.id = v_last.id FOR UPDATE;
    v_flags := array_append(v_flags, 'CARRIED_IN_PENDING');
  ELSIF v_last.leftover_disposition = 'carried' AND v_last.carried_in_taken_by_load_id IS NOT NULL THEN
    v_flags := array_append(v_flags, 'CARRIED_IN_ALREADY_TAKEN');
  ELSIF v_last.carried_in_from_load_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.field_loads source
       WHERE source.id = v_last.carried_in_from_load_id
         AND source.leftover_disposition = 'carried'
         AND source.carried_in_taken_by_load_id = v_last.id
  ) THEN
    -- A second load may arrive before the first carry-receiving load has its own
    -- leftover recorded. The rig lock makes that later load observe the consumed
    -- source and return zero with an explicit flag instead of silently losing it.
    v_flags := array_append(v_flags, 'CARRIED_IN_ALREADY_TAKEN');
  END IF;

  INSERT INTO public.field_loads (
    id, vehicle_id, mixed_by_name, mixed_by_profile_id, confirmed_by,
    finished_gallons, water_gallons, carried_in_from_load_id, carried_in_gallons,
    leftover_gallons, leftover_disposition, requires_review, review_flags, confirmation_fingerprint
  ) VALUES (
    p_load_id, p_vehicle_id, btrim(p_mixed_by_name), v_member_profile, v_actor,
    p_finished_gallons, p_water_gallons, v_source_id, COALESCE(v_source_leftover, 0),
    p_leftover_gallons, p_leftover_disposition,
    cardinality(v_flags) > 0 OR COALESCE(p_leftover_gallons > p_finished_gallons + COALESCE(v_source_leftover,0), false),
    CASE WHEN COALESCE(p_leftover_gallons > p_finished_gallons + COALESCE(v_source_leftover,0), false)
         THEN array_append(v_flags, 'LEFTOVER_EXCEEDS_TANK') ELSE v_flags END,
    v_fingerprint
  ) ON CONFLICT (id) DO NOTHING;
  IF NOT FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.field_loads l WHERE l.id = p_load_id AND l.confirmation_fingerprint = v_fingerprint) THEN
      RAISE EXCEPTION 'FIELD_LOAD_ID_REQUEST_MISMATCH: this load id was confirmed with a different request';
    END IF;
    v_result := public._field_load_public_json(p_load_id);
    PERFORM public.save_idempotency(p_idempotency_key, 'confirm_field_load', v_result);
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'confirm_field_load', v_fingerprint);
    RETURN v_result;
  END IF;
  INSERT INTO public.field_load_jobs(load_id, job_id)
  SELECT p_load_id, x FROM unnest(p_job_ids) x;
  IF v_source_id IS NOT NULL THEN
    UPDATE public.field_loads SET carried_in_taken_by_load_id = p_load_id WHERE id = v_source_id;
  END IF;
  v_result := public._field_load_create_revision(p_load_id, NULL, 'confirm', NULL, p_inputs, v_actor);
  IF p_leftover_gallons IS NOT NULL THEN
    UPDATE public.field_loads
       SET leftover_recorded_revision_id = current_revision_id, updated_at = now()
     WHERE id = p_load_id;
  END IF;
  IF COALESCE(p_leftover_gallons > p_finished_gallons + COALESCE(v_source_leftover,0), false) THEN
    UPDATE public.field_loads SET requires_review = true,
      review_flags = ARRAY(SELECT DISTINCT x FROM unnest(review_flags || ARRAY['LEFTOVER_EXCEEDS_TANK']) x ORDER BY x)
      WHERE id = p_load_id;
    v_result := v_result || jsonb_build_object('requires_review', true, 'review_flags',
      (SELECT to_jsonb(l.review_flags) FROM public.field_loads l WHERE l.id = p_load_id));
  END IF;
  PERFORM public.save_idempotency(p_idempotency_key, 'confirm_field_load', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'confirm_field_load', v_fingerprint);
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.add_to_field_load(
  p_load_id uuid, p_expected_revision_id uuid, p_inputs jsonb,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
  v_revision uuid;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false))
           OR p.role = 'applicator')) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED' USING ERRCODE = '22023'; END IF;
  IF p_load_id IS NULL OR p_expected_revision_id IS NULL THEN
    RAISE EXCEPTION 'FIELD_LOAD_ADD_INVALID';
  END IF;
  IF jsonb_typeof(p_inputs) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'FIELD_LOAD_INPUTS_INVALID: inputs must be a JSON array'; END IF;
  IF jsonb_array_length(p_inputs) = 0 THEN RAISE EXCEPTION 'FIELD_LOAD_INPUTS_INVALID: at least one input is required'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_inputs) e WHERE (e->>'amount')::numeric <= 0) THEN RAISE EXCEPTION 'FIELD_LOAD_INPUT_AMOUNT_INVALID'; END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'load_id', p_load_id, 'expected_revision_id', p_expected_revision_id, 'inputs', p_inputs));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'add_to_field_load', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay->'result') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.field_loads l WHERE l.id = p_load_id) THEN
      RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND';
    END IF;
    IF EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
                WHERE lj.load_id = p_load_id AND (j.stock_path <> 'batch' OR j.status NOT IN ('scheduled','in_progress')
                  OR j.deleted_at IS NOT NULL OR j.invoice_id IS NOT NULL)) THEN
      RAISE EXCEPTION 'FIELD_LOAD_JOB_NOT_OPEN_BATCH';
    END IF;
    IF EXISTS (
        SELECT 1 FROM public.field_load_jobs lj
        JOIN public.blend_tickets bt ON bt.job_id = lj.job_id
        JOIN public.invoices i ON i.blend_ticket_id = bt.id
        WHERE lj.load_id = p_load_id AND i.deleted_at IS NULL
          AND COALESCE(i.status, '') NOT IN ('voided','cancelled')) THEN
      RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED';
    END IF;
    RETURN v_replay->'result';
  END IF;

  -- Keep lifecycle and recipe writers serialized while allowing booking-draw FK checks to key-share a batch job.
  PERFORM j.id FROM public.jobs j JOIN public.field_load_jobs lj ON lj.job_id = j.id
   WHERE lj.load_id = p_load_id ORDER BY j.id FOR NO KEY UPDATE OF j;
  PERFORM 1 FROM public.field_loads l WHERE l.id = p_load_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
  IF EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
              WHERE lj.load_id = p_load_id AND (j.stock_path <> 'batch' OR j.status NOT IN ('scheduled','in_progress')
                OR j.deleted_at IS NOT NULL OR j.invoice_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'FIELD_LOAD_JOB_NOT_OPEN_BATCH';
  END IF;
  IF EXISTS (
      SELECT 1 FROM public.field_load_jobs lj
      JOIN public.blend_tickets bt ON bt.job_id = lj.job_id
      JOIN public.invoices i ON i.blend_ticket_id = bt.id
      WHERE lj.load_id = p_load_id AND i.deleted_at IS NULL
        AND COALESCE(i.status, '') NOT IN ('voided','cancelled')) THEN
    RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED';
  END IF;
  v_result := public._field_load_create_revision(p_load_id, p_expected_revision_id, 'add', NULL, p_inputs, v_actor);
  PERFORM public.save_idempotency(p_idempotency_key, 'add_to_field_load', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'add_to_field_load', v_fingerprint);
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.correct_field_load(
  p_load_id uuid, p_expected_revision_id uuid, p_reason text, p_inputs jsonb,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false))
           OR p.role = 'applicator')) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED' USING ERRCODE = '22023'; END IF;
  IF p_load_id IS NULL OR p_expected_revision_id IS NULL OR NULLIF(btrim(p_reason), '') IS NULL THEN
    RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_INVALID';
  END IF;
  IF jsonb_typeof(p_inputs) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'FIELD_LOAD_INPUTS_INVALID: inputs must be a JSON array'; END IF;
  IF jsonb_array_length(p_inputs) = 0 THEN RAISE EXCEPTION 'FIELD_LOAD_INPUTS_INVALID: at least one input is required'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_inputs) e WHERE (e->>'amount')::numeric < 0) THEN RAISE EXCEPTION 'FIELD_LOAD_INPUT_AMOUNT_INVALID'; END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'load_id', p_load_id, 'expected_revision_id', p_expected_revision_id,
    'reason', btrim(p_reason), 'inputs', p_inputs));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'correct_field_load', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay->'result') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.field_loads l WHERE l.id = p_load_id) THEN
      RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND';
    END IF;
    IF EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
                WHERE lj.load_id = p_load_id AND (j.stock_path <> 'batch' OR j.status NOT IN ('scheduled','in_progress')
                  OR j.deleted_at IS NOT NULL OR j.invoice_id IS NOT NULL)) THEN
      RAISE EXCEPTION 'FIELD_LOAD_JOB_NOT_OPEN_BATCH';
    END IF;
    IF EXISTS (
        SELECT 1 FROM public.field_load_jobs lj
        JOIN public.blend_tickets bt ON bt.job_id = lj.job_id
        JOIN public.invoices i ON i.blend_ticket_id = bt.id
        WHERE lj.load_id = p_load_id AND i.deleted_at IS NULL
          AND COALESCE(i.status, '') NOT IN ('voided','cancelled')) THEN
      RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED';
    END IF;
    RETURN v_replay->'result';
  END IF;
  -- Keep lifecycle and recipe writers serialized while allowing booking-draw FK checks to key-share a batch job.
  PERFORM j.id FROM public.jobs j JOIN public.field_load_jobs lj ON lj.job_id = j.id
   WHERE lj.load_id = p_load_id ORDER BY j.id FOR NO KEY UPDATE OF j;
  PERFORM 1 FROM public.field_loads l WHERE l.id = p_load_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
  IF EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
              WHERE lj.load_id = p_load_id AND (j.stock_path <> 'batch' OR j.status NOT IN ('scheduled','in_progress')
                OR j.deleted_at IS NOT NULL OR j.invoice_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'FIELD_LOAD_JOB_NOT_OPEN_BATCH';
  END IF;
  IF EXISTS (
      SELECT 1 FROM public.field_load_jobs lj
      JOIN public.blend_tickets bt ON bt.job_id = lj.job_id
      JOIN public.invoices i ON i.blend_ticket_id = bt.id
      WHERE lj.load_id = p_load_id AND i.deleted_at IS NULL
        AND COALESCE(i.status, '') NOT IN ('voided','cancelled')) THEN
    RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED';
  END IF;
  v_result := public._field_load_create_revision(p_load_id, p_expected_revision_id, 'correct', p_reason, p_inputs, v_actor);
  PERFORM public.save_idempotency(p_idempotency_key, 'correct_field_load', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'correct_field_load', v_fingerprint);
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_field_load_leftover(
  p_load_id uuid, p_expected_revision_id uuid, p_leftover_gallons numeric, p_disposition text,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
  v_load public.field_loads%ROWTYPE;
  v_vehicle_id uuid;
  v_exceeds boolean;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false))
           OR p.role = 'applicator')) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED' USING ERRCODE = '22023'; END IF;
  IF p_load_id IS NULL OR p_expected_revision_id IS NULL OR p_leftover_gallons IS NULL OR p_leftover_gallons < 0
     OR p_leftover_gallons::text IN ('NaN','Infinity','-Infinity')
     OR p_disposition IS NULL OR p_disposition NOT IN ('ran_dry','carried','to_tote','none') THEN RAISE EXCEPTION 'FIELD_LOAD_LEFTOVER_INVALID'; END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'load_id', p_load_id, 'expected_revision_id', p_expected_revision_id,
    'leftover_gallons', p_leftover_gallons, 'disposition', p_disposition));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'record_field_load_leftover', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay->'result') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
    SELECT l.* INTO v_load FROM public.field_loads l WHERE l.id = p_load_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
    IF NOT (public.is_admin() OR public.is_sales_rep()) AND NOT (
        v_load.confirmed_by = v_actor
        OR EXISTS (
          SELECT 1 FROM public.field_load_jobs lj
          JOIN public.jobs j ON j.id = lj.job_id
          WHERE lj.load_id = p_load_id
            AND j.stock_path = 'batch' AND j.status IN ('scheduled', 'in_progress')
            AND j.deleted_at IS NULL AND j.invoice_id IS NULL)
        OR EXISTS (
          SELECT 1 FROM public.field_load_jobs lj
          WHERE lj.load_id = p_load_id
            AND (public._is_job_applicator(lj.job_id) OR public._is_dispatched_to_me(lj.job_id)))) THEN
      RAISE EXCEPTION 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE';
    END IF;
    IF EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
                WHERE lj.load_id = p_load_id AND (j.invoice_id IS NOT NULL OR j.status = 'invoiced'))
       OR EXISTS (
        SELECT 1 FROM public.field_load_jobs lj
        JOIN public.blend_tickets bt ON bt.job_id = lj.job_id
        JOIN public.invoices i ON i.blend_ticket_id = bt.id
        WHERE lj.load_id = p_load_id AND i.deleted_at IS NULL
          AND COALESCE(i.status, '') NOT IN ('voided','cancelled')) THEN
      RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED';
    END IF;
    RETURN v_replay->'result';
  END IF;
  SELECT l.vehicle_id INTO v_vehicle_id FROM public.field_loads l WHERE l.id = p_load_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
  PERFORM 1 FROM public.vehicles v WHERE v.id = v_vehicle_id FOR NO KEY UPDATE;
  PERFORM j.id FROM public.jobs j JOIN public.field_load_jobs lj ON lj.job_id = j.id
   WHERE lj.load_id = p_load_id ORDER BY j.id FOR NO KEY UPDATE OF j;
  SELECT l.* INTO v_load FROM public.field_loads l WHERE l.id = p_load_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
  IF NOT (public.is_admin() OR public.is_sales_rep()) AND NOT (
      v_load.confirmed_by = v_actor
      OR EXISTS (
        SELECT 1
          FROM public.field_load_jobs lj
          JOIN public.jobs j ON j.id = lj.job_id
         WHERE lj.load_id = p_load_id
           AND j.stock_path = 'batch' AND j.status IN ('scheduled', 'in_progress')
           AND j.deleted_at IS NULL AND j.invoice_id IS NULL)
      OR EXISTS (
        SELECT 1 FROM public.field_load_jobs lj
         WHERE lj.load_id = p_load_id
           AND (public._is_job_applicator(lj.job_id) OR public._is_dispatched_to_me(lj.job_id)))) THEN
    RAISE EXCEPTION 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE';
  END IF;
  IF v_load.carried_in_taken_by_load_id IS NOT NULL
     AND (v_load.leftover_gallons IS DISTINCT FROM p_leftover_gallons
          OR v_load.leftover_disposition IS DISTINCT FROM p_disposition) THEN
    RAISE EXCEPTION 'FIELD_LOAD_CARRY_ALREADY_TAKEN: a later load already used this carry; leftover details cannot change';
  END IF;
  IF p_disposition = 'carried' AND NOT EXISTS (
      SELECT 1 FROM public.field_loads latest
       WHERE latest.id = p_load_id AND latest.vehicle_id = v_load.vehicle_id
         AND NOT EXISTS (SELECT 1 FROM public.field_loads newer
                          WHERE newer.vehicle_id = latest.vehicle_id
                            AND (newer.confirmed_at, newer.id) > (latest.confirmed_at, latest.id))) THEN
    RAISE EXCEPTION 'FIELD_LOAD_CARRY_REQUIRES_LAST: only the rig''s latest load can be marked carried';
  END IF;
  IF EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
              WHERE lj.load_id = p_load_id AND (j.invoice_id IS NOT NULL OR j.status = 'invoiced'))
     OR EXISTS (
      SELECT 1 FROM public.field_load_jobs lj
      JOIN public.blend_tickets bt ON bt.job_id = lj.job_id
      JOIN public.invoices i ON i.blend_ticket_id = bt.id
      WHERE lj.load_id = p_load_id AND i.deleted_at IS NULL
        AND COALESCE(i.status, '') NOT IN ('voided','cancelled')) THEN
    RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED';
  END IF;
  IF v_load.current_revision_id IS DISTINCT FROM p_expected_revision_id THEN
    RAISE EXCEPTION 'This load has changed since you opened it';
  END IF;
  IF v_load.leftover_recorded_revision_id IS NOT DISTINCT FROM p_expected_revision_id THEN
    RAISE EXCEPTION 'This load has changed since you opened it';
  END IF;
  IF p_disposition = 'none' AND (v_load.water_gallons <> 0 OR p_leftover_gallons <> 0) THEN
    RAISE EXCEPTION 'LEFTOVER_NONE_REQUIRES_DRY_LOAD';
  END IF;
  IF p_disposition = 'ran_dry' AND p_leftover_gallons <> 0 THEN RAISE EXCEPTION 'RAN_DRY_REQUIRES_ZERO_GALLONS'; END IF;
  IF p_disposition IN ('carried','to_tote') AND p_leftover_gallons = 0 THEN
    RAISE EXCEPTION 'LEFTOVER_GALLONS_REQUIRED';
  END IF;
  v_exceeds := p_leftover_gallons > v_load.finished_gallons + v_load.carried_in_gallons;
  UPDATE public.field_loads l
     SET leftover_gallons = p_leftover_gallons,
         leftover_disposition = p_disposition,
         leftover_recorded_revision_id = p_expected_revision_id,
         requires_review = l.requires_review OR v_exceeds,
         review_flags = CASE WHEN v_exceeds THEN ARRAY(SELECT DISTINCT x FROM unnest(l.review_flags || ARRAY['LEFTOVER_EXCEEDS_TANK']) x ORDER BY x)
                             ELSE l.review_flags END,
         updated_at = now()
   WHERE l.id = p_load_id;
  v_result := public._field_load_public_json(p_load_id);
  PERFORM public.save_idempotency(p_idempotency_key, 'record_field_load_leftover', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'record_field_load_leftover', v_fingerprint);
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.confirm_field_load(uuid,uuid,text,numeric,numeric,numeric,text,uuid[],jsonb,text) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.add_to_field_load(uuid,uuid,jsonb,text) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.correct_field_load(uuid,uuid,text,jsonb,text) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.record_field_load_leftover(uuid,uuid,numeric,text,text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_field_load(uuid,uuid,text,numeric,numeric,numeric,text,uuid[],jsonb,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.add_to_field_load(uuid,uuid,jsonb,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.correct_field_load(uuid,uuid,text,jsonb,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_field_load_leftover(uuid,uuid,numeric,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_mixable_jobs()
RETURNS TABLE (
  job_id uuid, job_number text, customer_name text, field_names text[],
  rig_id uuid, rig_name text, planned_acres numeric,
  acres_sprayed_to_date numeric, acres_left numeric,
  latest_mix jsonb, rig_last_load jsonb, carried_leftover_gallons numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false))
           OR p.role = 'applicator')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  RETURN QUERY
  SELECT j.id, j.job_number, c.farm_name,
    COALESCE((SELECT array_agg(f.field_name ORDER BY f.field_name)
                FROM public.job_fields jf JOIN public.fields f ON f.id = jf.field_id WHERE jf.job_id = j.id), '{}'),
    j.vehicle_id, v.vehicle_name,
    COALESCE(j.total_acres, (SELECT sum(jf.acres_to_treat) FROM public.job_fields jf WHERE jf.job_id = j.id), 0),
    0::numeric,
    COALESCE(j.total_acres, (SELECT sum(jf.acres_to_treat) FROM public.job_fields jf WHERE jf.job_id = j.id), 0),
    COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'product_id', i.product_id, 'product_name', i.product_name,
          'rate_per_acre', i.rate_per_acre, 'rate_unit', i.rate_unit,
          'amount', i.input_amount, 'unit', i.input_unit,
          'source_vendor_id', i.source_vendor_id, 'source_vendor_name', i.source_vendor_name,
          'source_label', CASE WHEN i.source_customer_supplied THEN '(customer)' ELSE i.source_vendor_name END,
          'customer_supplied', i.source_customer_supplied, 'warehouse', i.stock_location)
        ORDER BY i.product_name, i.id)
      FROM (SELECT fl.current_revision_id FROM public.field_load_jobs lj
             JOIN public.field_loads fl ON fl.id = lj.load_id
            WHERE lj.job_id = j.id ORDER BY fl.confirmed_at DESC, fl.id DESC LIMIT 1) latest
      JOIN public.field_load_inputs i ON i.revision_id = latest.current_revision_id AND i.originating_job_id = j.id), '[]'::jsonb),
    (SELECT jsonb_build_object('load_id', last_load.id, 'finished_gallons', last_load.finished_gallons,
             'leftover_gallons', last_load.leftover_gallons, 'leftover_disposition', last_load.leftover_disposition,
             'carried_in_gallons', last_load.carried_in_gallons,
             'carried_in_mix', CASE WHEN last_load.carried_in_from_load_id IS NULL THEN '[]'::jsonb
               ELSE public._field_load_carried_mix(last_load.carried_in_from_load_id, last_load.carried_in_gallons) END,
             'mix', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                 'product_id', i.product_id, 'product_name', i.product_name, 'amount', i.input_amount,
                 'unit', i.input_unit, 'source_vendor_id', i.source_vendor_id,
                 'source_vendor_name', i.source_vendor_name,
                 'source_label', CASE WHEN i.source_customer_supplied THEN '(customer)' ELSE i.source_vendor_name END,
                 'customer_supplied', i.source_customer_supplied,
                 'warehouse', i.stock_location) ORDER BY i.product_name, i.id)
               FROM public.field_load_inputs i WHERE i.revision_id = last_load.current_revision_id), '[]'::jsonb),
             'confirmed_at', last_load.confirmed_at)
       FROM public.field_loads last_load WHERE last_load.vehicle_id = j.vehicle_id
         AND NOT EXISTS (SELECT 1 FROM public.field_load_jobs ended_lj JOIN public.jobs ended_j ON ended_j.id = ended_lj.job_id
                          WHERE ended_lj.load_id = last_load.id AND (ended_j.invoice_id IS NOT NULL OR ended_j.status = 'invoiced'))
         AND (public.is_admin() OR public.is_sales_rep() OR last_load.confirmed_by = auth.uid()
              OR EXISTS (SELECT 1 FROM public.field_load_jobs visible_lj
                          WHERE visible_lj.load_id = last_load.id AND
                           ((SELECT count(*) FROM public.field_load_jobs open_lj JOIN public.jobs open_j ON open_j.id = open_lj.job_id
                              WHERE open_lj.load_id = last_load.id AND open_j.status IN ('scheduled','in_progress')
                                AND open_j.stock_path = 'batch' AND open_j.deleted_at IS NULL) > 0
                            OR public._is_job_applicator(visible_lj.job_id) OR public._is_dispatched_to_me(visible_lj.job_id))))
       ORDER BY last_load.confirmed_at DESC, last_load.id DESC LIMIT 1),
    (SELECT last_load.leftover_gallons FROM public.field_loads last_load
      WHERE last_load.vehicle_id = j.vehicle_id AND last_load.leftover_disposition = 'carried'
        AND last_load.carried_in_taken_by_load_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.field_load_jobs ended_lj JOIN public.jobs ended_j ON ended_j.id = ended_lj.job_id
                         WHERE ended_lj.load_id = last_load.id AND (ended_j.invoice_id IS NOT NULL OR ended_j.status = 'invoiced'))
        AND (public.is_admin() OR public.is_sales_rep() OR last_load.confirmed_by = auth.uid()
             OR EXISTS (SELECT 1 FROM public.field_load_jobs visible_lj
                         WHERE visible_lj.load_id = last_load.id AND
                          ((SELECT count(*) FROM public.field_load_jobs open_lj JOIN public.jobs open_j ON open_j.id = open_lj.job_id
                             WHERE open_lj.load_id = last_load.id AND open_j.status IN ('scheduled','in_progress')
                               AND open_j.stock_path = 'batch' AND open_j.deleted_at IS NULL) > 0
                           OR public._is_job_applicator(visible_lj.job_id) OR public._is_dispatched_to_me(visible_lj.job_id))))
      ORDER BY last_load.confirmed_at DESC, last_load.id DESC LIMIT 1)
  FROM public.jobs j
  JOIN public.customers c ON c.id = j.customer_id
  LEFT JOIN public.vehicles v ON v.id = j.vehicle_id
  WHERE j.stock_path = 'batch' AND j.status IN ('scheduled','in_progress')
    AND j.deleted_at IS NULL AND j.invoice_id IS NULL
  ORDER BY j.job_date, j.job_number;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_field_load(p_load_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_confirmed_by uuid;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false))
           OR p.role = 'applicator')) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  SELECT l.confirmed_by INTO v_confirmed_by FROM public.field_loads l WHERE l.id = p_load_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
  IF NOT (public.is_admin() OR public.is_sales_rep()) AND v_confirmed_by IS DISTINCT FROM v_actor
     AND NOT EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
                      WHERE lj.load_id = p_load_id AND j.deleted_at IS NULL
                        AND j.invoice_id IS NULL AND j.status IN ('scheduled','in_progress') AND j.stock_path = 'batch')
     AND NOT EXISTS (SELECT 1 FROM public.field_load_jobs lj
                      WHERE lj.load_id = p_load_id
                        AND (public._is_job_applicator(lj.job_id) OR public._is_dispatched_to_me(lj.job_id))) THEN
    RAISE EXCEPTION 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE';
  END IF;
  IF EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
              WHERE lj.load_id = p_load_id AND (j.invoice_id IS NOT NULL OR j.status = 'invoiced')) THEN
    RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED';
  END IF;
  RETURN public._field_load_public_json(p_load_id);
END;
$function$;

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
              AND i.originating_job_id = p_job_id), '[]'::jsonb)) ORDER BY r.revision_number)
        FROM public.field_load_revisions r WHERE r.load_id = l.id), '[]'::jsonb)
    ) ORDER BY l.confirmed_at, l.id), '[]'::jsonb)
    INTO v_result
    FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id = lj.load_id
   WHERE lj.job_id = p_job_id;
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_mixable_jobs() FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.get_field_load(uuid) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.get_job_field_loads(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_mixable_jobs() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_field_load(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_job_field_loads(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public._refuse_cancel_or_delete_loaded_job()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF ((NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled')
      OR (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL))
     AND EXISTS (SELECT 1 FROM public.field_load_jobs lj WHERE lj.job_id = OLD.id) THEN
    RAISE EXCEPTION 'JOB_HAS_FIELD_LOAD: this job is linked to a field load; it cannot be cancelled or deleted';
  END IF;
  -- Sol r8 HIGH: sprayed acres on a batch job mean product left before its load was entered.
  IF ((NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled')
      OR (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL))
     AND OLD.stock_path = 'batch'
     AND (COALESCE(OLD.applied_acres, 0) > 0
          OR EXISTS (SELECT 1 FROM public.job_applied_records r WHERE r.job_id = OLD.id AND r.applied_acres > 0)) THEN
    RAISE EXCEPTION 'JOB_HAS_SPRAYED_ACRES: this batch job has sprayed acres recorded; enter its load instead of cancelling or deleting it';
  END IF;
  -- Sol r9 HIGH: a filed blend ticket is recorded work too; Undo Filing removes the record first.
  IF ((NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled')
      OR (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL))
     AND OLD.stock_path = 'batch'
     AND EXISTS (SELECT 1 FROM public.application_records ar
                   JOIN public.blend_tickets bt ON bt.id = ar.source_id
                  WHERE ar.source_type = 'blend_ticket' AND bt.job_id = OLD.id) THEN
    RAISE EXCEPTION 'JOB_HAS_FILED_BLEND_TICKET: this batch job has a filed blend ticket; enter its load, or undo the filing, before cancelling or deleting it';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._refuse_cancel_or_delete_loaded_job() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER a1_refuse_cancel_or_delete_loaded_job
  BEFORE UPDATE OF status, deleted_at ON public.jobs
  FOR EACH ROW EXECUTE FUNCTION public._refuse_cancel_or_delete_loaded_job();

CREATE OR REPLACE FUNCTION public._refuse_batch_job_completion_without_field_review()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  -- Keep open batch jobs from skipping field review, while preserving billing and invoice voids.
  IF NEW.stock_path = 'batch'
     AND OLD.status IN ('scheduled', 'in_progress')
     AND NEW.status IN ('completed', 'invoiced')
     AND current_setting('crx.field_review_close', true) IS DISTINCT FROM NEW.id::text THEN
    RAISE EXCEPTION 'BATCH_JOB_COMPLETION_FORBIDDEN: This batch job must close through field review before it can be completed or invoiced. Nothing was saved.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._refuse_batch_job_completion_without_field_review() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._refuse_batch_job_completion_without_field_review() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS a2_refuse_batch_job_completion_without_field_review ON public.jobs;
CREATE TRIGGER a2_refuse_batch_job_completion_without_field_review
  BEFORE UPDATE OF status ON public.jobs
  FOR EACH ROW EXECUTE FUNCTION public._refuse_batch_job_completion_without_field_review();

CREATE OR REPLACE FUNCTION public.complete_job(
  p_job_id uuid, p_applied_info jsonb, p_performed_by uuid,
  p_idempotency_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: complete_job requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match authenticated user';
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'job_id', p_job_id, 'applied_info', p_applied_info));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'complete_job', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  IF v_replay IS NULL THEN
    IF NOT (public.is_admin() OR public.is_sales_rep() OR public.is_applicator()) THEN
      RAISE EXCEPTION 'Not authorized to complete this job';
    END IF;
    PERFORM 1 FROM public.jobs j WHERE j.id = p_job_id FOR NO KEY UPDATE;
    IF EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = p_job_id AND j.stock_path = 'batch') THEN
      RAISE EXCEPTION 'BATCH_JOB_COMPLETION_FORBIDDEN: batch jobs close through field review';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('next_application_record_number'));
    -- Taha review (a46ae0e) MED: take the PO/stock lock before the hold-sync trigger locks any stock
    -- row, so receiving (73492009, then rows) and loads cannot invert against this completion.
    PERFORM pg_advisory_xact_lock(73492009);
  END IF;
  PERFORM set_config('crx.complete_job_rpc', p_job_id::text, true);
  v_result := public._complete_job_replay_impl_20261015(p_job_id, p_applied_info, p_performed_by, p_idempotency_key);
  PERFORM set_config('crx.complete_job_rpc', '', true);
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'complete_job', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.complete_job(uuid,jsonb,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_job(uuid,jsonb,uuid,text) TO authenticated, service_role;

ALTER TABLE public.application_records
  ADD COLUMN stock_deducted boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN public.application_records.stock_deducted IS
  'Whether the source operation actually deducted inventory; batch-path blend-ticket records are false so reversal restores exactly what was taken.';

CREATE OR REPLACE FUNCTION public.create_application_record_from_blend_ticket(
  p_blend_ticket_id uuid, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text
)
RETURNS uuid[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result uuid[];
  v_job_id uuid;
  v_job_path text;
  v_ticket record;
  v_record_id uuid;
  v_record_ids uuid[] := '{}';
  v_record_number text;
  v_product_data jsonb;
  v_season integer;
  v_applicator_id uuid;
  v_app_time time;
  v_first_field_id uuid;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active
      AND p.role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role required to create application records from blend tickets';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: create_application_record_from_blend_ticket requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- Recheck batch page access before returning a cached result; this read intentionally takes no lock.
  SELECT j.stock_path INTO v_job_path
    FROM public.blend_tickets bt
    JOIN public.jobs j ON j.id = bt.job_id
   WHERE bt.id = p_blend_ticket_id;
  IF v_job_path = 'batch' AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role with jobs access required for batch blend tickets';
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'blend_ticket_id', p_blend_ticket_id));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'create_app_record_from_bt', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay->'result') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
    RETURN ARRAY(SELECT jsonb_array_elements_text(v_replay->'result'))::uuid[];
  END IF;

  -- Codex App P2: lock the job row before the ticket, the order Undo Filing and job completion use,
  -- then recheck the ticket's job link under both locks.
  SELECT bt.job_id INTO v_job_id FROM public.blend_tickets bt WHERE bt.id = p_blend_ticket_id;
  v_job_path := NULL; -- discard the unlocked pre-replay read; only the locked read decides the path
  IF v_job_id IS NOT NULL THEN
    SELECT j.stock_path INTO v_job_path FROM public.jobs j WHERE j.id = v_job_id FOR NO KEY UPDATE;
  END IF;
  SELECT bt.* INTO v_ticket FROM public.blend_tickets bt WHERE bt.id = p_blend_ticket_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Blend ticket not found: %', p_blend_ticket_id; END IF;
  IF v_ticket.job_id IS DISTINCT FROM v_job_id THEN
    -- Relinked while we waited (rare): the ticket lock now pins the link, so lock and read the new job.
    v_job_id := v_ticket.job_id;
    v_job_path := NULL;
    IF v_job_id IS NOT NULL THEN
      SELECT j.stock_path INTO v_job_path FROM public.jobs j WHERE j.id = v_job_id FOR NO KEY UPDATE;
    END IF;
  END IF;
  IF v_job_path IS DISTINCT FROM 'batch' THEN
    -- The deployed implementation remains the complete at_completion path.
    v_result := public._create_app_record_from_bt_replay_impl_20261015(p_blend_ticket_id, p_performed_by, p_idempotency_key);
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'create_app_record_from_bt', v_fingerprint);
    RETURN v_result;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role with jobs access required for batch blend tickets';
  END IF;
  -- Sol r7 HIGH: same own-name rule as create_invoice_from_blend_ticket (20261015130000): a rep files
  -- only their own or an unassigned ticket; admins unrestricted.
  IF v_ticket.salesman_id IS NOT NULL AND v_ticket.salesman_id IS DISTINCT FROM v_actor
     AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active AND p.role = 'admin') THEN
    RAISE EXCEPTION 'SALESMAN_SCOPE_DENIED: this blend ticket belongs to another salesperson';
  END IF;
  -- Sol r8 HIGH: same deleted-ticket refusal as the base writer (20270410150000).
  IF v_ticket.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'BLEND_TICKET_DELETED: blend ticket % was deleted; nothing was filed', p_blend_ticket_id;
  END IF;
  -- Codex App P2 (a7487492e): the job row is locked, so a cancelled or deleted batch job cannot take a filing
  -- whose load could then never be entered (the mirror of the cancel guard).
  IF EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = v_job_id AND (j.status = 'cancelled' OR j.deleted_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'BATCH_JOB_ENDED: this blend ticket''s batch job was cancelled or deleted; nothing was filed';
  END IF;
  IF v_ticket.review_status <> 'approved' THEN
    RAISE EXCEPTION 'Blend ticket must be approved. Current status: %', v_ticket.review_status;
  END IF;
  IF EXISTS (SELECT 1 FROM public.application_records ar WHERE ar.source_type = 'blend_ticket' AND ar.source_id = p_blend_ticket_id) THEN
    RAISE EXCEPTION 'Application record(s) already exist for this blend ticket';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'product_id', btp.product_id, 'product_name', btp.product_name,
      'quantity', btp.quantity, 'unit', btp.unit, 'rate_per_acre', btp.rate_per_acre,
      'rate_unit', btp.rate_per_acre_unit, 'epa_registration', p.epa_registration,
      'is_rup', COALESCE(p.is_rup, false)) ORDER BY btp.sequence_order), '[]'::jsonb)
    INTO v_product_data
    FROM public.blend_ticket_products btp LEFT JOIN public.products p ON p.id = btp.product_id
   WHERE btp.blend_ticket_id = p_blend_ticket_id;
  v_season := CASE WHEN EXTRACT(MONTH FROM COALESCE(v_ticket.ticket_date, v_ticket.upload_date)::date) >= 10
                   THEN EXTRACT(YEAR FROM COALESCE(v_ticket.ticket_date, v_ticket.upload_date)::date) + 1
                   ELSE EXTRACT(YEAR FROM COALESCE(v_ticket.ticket_date, v_ticket.upload_date)::date) END;
  BEGIN v_app_time := NULLIF(btrim(v_ticket.ticket_time), '')::time;
  EXCEPTION WHEN OTHERS THEN v_app_time := NULL; END;
  v_applicator_id := v_ticket.applicator_id;
  IF v_applicator_id IS NULL AND v_ticket.applicator_name IS NOT NULL THEN
    SELECT p.id INTO v_applicator_id FROM public.profiles p
     WHERE p.full_name = v_ticket.applicator_name AND p.role = 'applicator' ORDER BY p.id LIMIT 1;
  END IF;
  SELECT btf.field_id INTO v_first_field_id FROM public.blend_ticket_fields btf
   WHERE btf.blend_ticket_id = p_blend_ticket_id ORDER BY btf.sort_order LIMIT 1;
  v_record_number := public.next_application_record_number();
  INSERT INTO public.application_records (
    record_number, source_type, source_id, customer_id, applicator_id, field_id,
    application_date, application_time, product_data, total_acres,
    total_volume, total_volume_unit, weather_conditions, notes, season, created_by, stock_deducted
  ) VALUES (
    v_record_number, 'blend_ticket', p_blend_ticket_id,
    v_ticket.customer_id, v_applicator_id, COALESCE(v_first_field_id, v_ticket.field_id),
    COALESCE(v_ticket.ticket_date, v_ticket.upload_date)::date, v_app_time, v_product_data, v_ticket.total_acres,
    v_ticket.total_volume, v_ticket.total_volume_unit, NULL, v_ticket.notes, v_season, v_actor, false
  ) RETURNING id INTO v_record_id;
  v_record_ids := ARRAY[v_record_id];
  INSERT INTO public.application_record_lots(application_record_id, product_id, lot_number, created_by)
  SELECT v_record_id, d.product_id, d.lot_number, v_actor FROM (
    SELECT DISTINCT ON (btp.product_id, lower(btrim(btp.lot_number))) btp.product_id, btrim(btp.lot_number) AS lot_number
      FROM public.blend_ticket_products btp WHERE btp.blend_ticket_id = p_blend_ticket_id
       AND btp.product_id IS NOT NULL AND btp.lot_number IS NOT NULL AND btrim(btp.lot_number) <> ''
     ORDER BY btp.product_id, lower(btrim(btp.lot_number))) d;
  INSERT INTO public.application_record_fields(application_record_id, field_id, acres, sort_order)
  SELECT v_record_id, btf.field_id, COALESCE(btf.actual_acres, btf.planned_acres, f.total_acres, 0), COALESCE(btf.sort_order, 0)
    FROM public.blend_ticket_fields btf LEFT JOIN public.fields f ON f.id = btf.field_id
   WHERE btf.blend_ticket_id = p_blend_ticket_id ORDER BY btf.sort_order;
  INSERT INTO public.activity_feed(event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES ('application_record_created',
    'Application record ' || v_record_number || ' (' || v_record_id::text || ') created from blend ticket ' || v_ticket.ticket_number || ' (batch path; no inventory deducted)'
      -- Mason 2026-11-30 (Sol r4 HIGH, "warn now"): saved, but say when no load has taken this job's stock yet.
      || CASE WHEN NOT EXISTS (SELECT 1 FROM public.field_load_jobs flj WHERE flj.job_id = v_job_id)
              THEN '; warning: no field load entered yet for this job' ELSE '' END,
    v_actor, 'blend_ticket', p_blend_ticket_id, v_ticket.customer_id);
  PERFORM public.save_idempotency(p_idempotency_key, 'create_app_record_from_bt', to_jsonb(v_record_ids));
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'create_app_record_from_bt', v_fingerprint);
  RETURN v_record_ids;
END;
$function$;
REVOKE ALL ON FUNCTION public.create_application_record_from_blend_ticket(uuid,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_application_record_from_blend_ticket(uuid,uuid,text) TO authenticated, service_role;

-- One 3-argument undo on #2679's body (20270410150000) plus #2769's key binding, stock_deducted gating and
-- PO/stock lock; no 2-argument overload exists after #2679, and none is re-created here.
CREATE OR REPLACE FUNCTION public.reverse_application_record(
  p_application_record_id uuid, p_idempotency_key text DEFAULT NULL::text, p_expected_source_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_cached jsonb;
  v_fingerprint text;
  v_record record;
  v_original_txn record;
  v_inventory record;
  v_expected_deductions integer := 0;
  v_ledger_deductions integer := 0;
  v_reversed_count integer := 0;
  v_result jsonb;
  v_prior_reversal boolean := false;
  v_job_id uuid;
  v_lock_job_id uuid;
  v_job_record_id uuid;
  v_keep record;
  v_keep_qty numeric;
  v_over_qty numeric;
  v_kept_count integer := 0;
  v_over_count integer := 0;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin role required to reverse application records'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: reverse_application_record requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The expected ticket is part of the request: a key reused for another ticket's record is an intent mismatch.
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'application_record_id', p_application_record_id, 'expected_source_id', p_expected_source_id));
  -- check_idempotency_intent holds the key's advisory lock to commit, so a same-key request waits here and replays.
  v_cached := public.check_idempotency_intent(p_idempotency_key, 'reverse_application_record', v_actor, v_fingerprint);
  IF v_cached IS NOT NULL THEN
    IF jsonb_typeof(v_cached->'result') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
    RETURN v_cached->'result';
  END IF;

  -- #2679 Sol r10: job row FOR SHARE before the number lock (job completion's order).
  SELECT bt.job_id INTO v_lock_job_id
    FROM public.application_records ar JOIN public.blend_tickets bt ON bt.id = ar.source_id
   WHERE ar.id = p_application_record_id AND ar.source_type = 'blend_ticket';
  IF v_lock_job_id IS NOT NULL THEN
    PERFORM 1 FROM public.jobs j WHERE j.id = v_lock_job_id FOR SHARE;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('next_application_record_number'));

  SELECT ar.* INTO v_record FROM public.application_records ar WHERE ar.id = p_application_record_id FOR UPDATE;
  IF FOUND AND p_expected_source_id IS NOT NULL
     AND (v_record.source_type IS DISTINCT FROM 'blend_ticket' OR v_record.source_id IS DISTINCT FROM p_expected_source_id) THEN
    RAISE EXCEPTION 'UNDO_WRONG_TICKET: application record % is not this blend ticket''s filing; nothing was undone', p_application_record_id;
  END IF;
  IF NOT FOUND THEN
    SELECT EXISTS (SELECT 1 FROM public.inventory_transactions it
        WHERE it.transaction_type = 'adjusted'
          AND strpos(COALESCE(it.notes,''), '(reversed application record ' || p_application_record_id::text || ')') > 0)
      OR EXISTS (SELECT 1 FROM public.inventory_transactions it
        WHERE it.transaction_type = 'job_applied' AND it.application_record_id = p_application_record_id)
      -- A batch record moved no stock, so only its activity entry proves the reversal (#2769).
      OR EXISTS (SELECT 1 FROM public.activity_feed af
        WHERE af.event_type = 'application_record_reversed'
          AND strpos(COALESCE(af.description,''), 'application record id (' || p_application_record_id::text || ')') > 0)
      INTO v_prior_reversal;
    v_result := jsonb_build_object('success', true,
      'status', CASE WHEN v_prior_reversal THEN 'already_reversed' ELSE 'not_found' END,
      'application_record_id', p_application_record_id, 'inventory_transactions_reversed', 0,
      'already_reversed', v_prior_reversal);
    PERFORM public.save_idempotency(p_idempotency_key, 'reverse_application_record', v_result);
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'reverse_application_record', v_fingerprint);
    RETURN v_result;
  END IF;
  IF v_record.source_type IS DISTINCT FROM 'blend_ticket' THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_NOT_REVERSIBLE: only blend_ticket application records can be reversed by this RPC';
  END IF;

  PERFORM 1 FROM public.blend_tickets bt WHERE bt.id = v_record.source_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.blend_tickets bt WHERE bt.id = v_record.source_id AND bt.payment_status = 'billed')
     OR EXISTS (SELECT 1 FROM public.invoices i
                 WHERE i.blend_ticket_id = v_record.source_id
                   AND COALESCE(i.status, '') NOT IN ('voided', 'cancelled') AND i.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_TICKET_INVOICED: this blend ticket has an active invoice. Void the invoice first, then undo the filing.'
      USING ERRCODE = 'P0001';
  END IF;
  SELECT bt.job_id INTO v_job_id FROM public.blend_tickets bt WHERE bt.id = v_record.source_id;
  IF v_job_id IS DISTINCT FROM v_lock_job_id THEN
    RAISE EXCEPTION 'UNDO_RETRY: this blend ticket''s job changed while undoing; nothing was undone. Try again.' USING ERRCODE = 'P0001';
  END IF;
  IF v_job_id IS NOT NULL AND public._job_has_live_invoice_20270317(v_job_id) THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_JOB_INVOICED: this blend ticket''s job is already invoiced. Correct it through billing (void the job''s invoice first), then undo the filing.'
      USING ERRCODE = 'P0001';
  END IF;
  IF v_job_id IS NOT NULL
     AND v_record.customer_id IS NOT DISTINCT FROM public._job_stock_customer_20270310(v_job_id) THEN
    SELECT jr.id INTO v_job_record_id FROM public.application_records jr
     WHERE jr.source_type = 'job' AND jr.source_id = v_job_id ORDER BY jr.created_at, jr.id LIMIT 1;
  END IF;

  -- #2769: a batch record (stock_deducted = false) wrote no deduction rows, so it expects none.
  IF v_record.stock_deducted IS NOT FALSE THEN
    SELECT count(*)::integer INTO v_expected_deductions
      FROM jsonb_array_elements(COALESCE(v_record.product_data, '[]'::jsonb)) AS item
     WHERE NULLIF(item->>'product_id', '') IS NOT NULL AND COALESCE((item->>'quantity')::numeric, 0) > 0;
  END IF;
  SELECT count(*)::integer INTO v_ledger_deductions
    FROM public.inventory_transactions it
   WHERE it.transaction_type = 'job_applied' AND it.from_location = 'Main Warehouse'
     AND it.quantity >= 0  -- count once: a line counted in full posts a zero row
     AND it.notes LIKE 'Blend ticket application:%'
     AND strpos(COALESCE(it.notes,''), '(application record ' || p_application_record_id::text || ')') > 0;
  IF v_ledger_deductions IS DISTINCT FROM v_expected_deductions THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_REVERSAL_LEDGER_MISMATCH: record % expects % deduction row(s), found %; record was not deleted',
      p_application_record_id, v_expected_deductions, v_ledger_deductions;
  END IF;

  -- #2769 (Taha a46ae0e): the PO/stock lock, then this record's existing Main Warehouse rows in product order,
  -- before any stock write (credit, kept-on-job or returned rows). Missing rows are created under that lock.
  PERFORM pg_advisory_xact_lock(73492009);
  PERFORM 1 FROM public.inventory inv
   WHERE inv.location = 'Main Warehouse'
     AND inv.product_id IN (SELECT it.product_id FROM public.inventory_transactions it
                             WHERE it.transaction_type = 'job_applied' AND it.notes LIKE 'Blend ticket application:%'
                               AND strpos(COALESCE(it.notes,''), '(application record ' || p_application_record_id::text || ')') > 0)
   ORDER BY inv.product_id, inv.id FOR UPDATE;

  FOR v_original_txn IN
    SELECT it.id, it.product_id, it.quantity FROM public.inventory_transactions it
     WHERE it.transaction_type = 'job_applied' AND it.from_location = 'Main Warehouse' AND it.quantity > 0
       AND it.notes LIKE 'Blend ticket application:%'
       AND strpos(COALESCE(it.notes,''), '(application record ' || p_application_record_id::text || ')') > 0
     ORDER BY it.product_id, it.id FOR UPDATE
  LOOP
    SELECT inv.* INTO v_inventory FROM public.inventory inv
     WHERE inv.product_id = v_original_txn.product_id AND inv.location = 'Main Warehouse' FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO public.inventory(product_id, location, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES (v_original_txn.product_id, 'Main Warehouse', v_original_txn.quantity, 0, 0)
      ON CONFLICT (product_id, location) DO UPDATE
        SET quantity_available = public.inventory.quantity_available + EXCLUDED.quantity_available, updated_at = now();
    ELSE
      UPDATE public.inventory SET quantity_available = quantity_available + v_original_txn.quantity, updated_at = now()
       WHERE id = v_inventory.id;
    END IF;
    INSERT INTO public.inventory_transactions(product_id, transaction_type, quantity, to_location, performed_by, notes, requires_review)
    VALUES (v_original_txn.product_id, 'adjusted', v_original_txn.quantity, 'Main Warehouse', v_actor,
      'Reversed blend ticket application record ' || v_record.record_number || '; original inventory transaction ' ||
      v_original_txn.id::text || ' (reversed application record ' || p_application_record_id::text || ')', false);
    v_reversed_count := v_reversed_count + 1;
  END LOOP;

  -- #2679 smart undo, unchanged.
  IF v_job_record_id IS NOT NULL THEN
    FOR v_keep IN
      SELECT x.product_id, x.q, x.claim, g.job_claim, g.ticket_claim, g.taken
        FROM (SELECT it.product_id, sum(it.quantity) AS q, sum(it.quantity + COALESCE(it.already_counted, 0)) AS claim
                FROM public.inventory_transactions it
               WHERE it.transaction_type = 'job_applied'
                 AND it.notes LIKE 'Blend ticket application:%'
                 AND strpos(COALESCE(it.notes, ''), '(application record ' || p_application_record_id::text || ')') > 0
               GROUP BY it.product_id) x
        CROSS JOIN LATERAL public._job_stock_group_20270310(v_job_id, x.product_id) g
       ORDER BY x.product_id
    LOOP
      v_keep_qty := LEAST(v_keep.q, GREATEST(0, GREATEST(v_keep.job_claim, v_keep.ticket_claim - v_keep.claim) - (v_keep.taken - v_keep.q)));
      v_over_qty := GREATEST(0, (v_keep.taken - v_keep.q) - GREATEST(v_keep.job_claim, v_keep.ticket_claim - v_keep.claim));
      IF v_keep_qty > 0 THEN
        UPDATE public.inventory SET quantity_available = quantity_available - v_keep_qty, updated_at = now()
         WHERE product_id = v_keep.product_id AND location = 'Main Warehouse';
        INSERT INTO public.inventory_transactions(product_id, transaction_type, quantity, from_location,
          performed_by, notes, job_id, requires_review, application_record_id, already_counted)
        VALUES (v_keep.product_id, 'job_applied', v_keep_qty, 'Main Warehouse', v_actor,
          'Kept on the job: ' || v_keep_qty || ' its completion still needs after blend ticket application record ' ||
            v_record.record_number || ' was reversed — review',
          v_job_id, true, v_job_record_id, -v_keep_qty);
        v_kept_count := v_kept_count + 1;
      END IF;
      IF v_over_qty > 0 THEN
        INSERT INTO public.inventory(product_id, location, quantity_available, quantity_prebooked, quantity_on_order)
        VALUES (v_keep.product_id, 'Main Warehouse', v_over_qty, 0, 0)
        ON CONFLICT (product_id, location) DO UPDATE
          SET quantity_available = public.inventory.quantity_available + EXCLUDED.quantity_available, updated_at = now();
        INSERT INTO public.inventory_transactions(product_id, transaction_type, quantity, to_location,
          performed_by, notes, job_id, requires_review, application_record_id, already_counted)
        VALUES (v_keep.product_id, 'adjusted', v_over_qty, 'Main Warehouse', v_actor,
          'Returned from the job: other blend tickets took ' || v_over_qty || ' more than the job needs after application record ' ||
            v_record.record_number || ' was reversed — review',
          v_job_id, true, v_job_record_id, NULL);
        v_over_count := v_over_count + 1;
      END IF;
    END LOOP;
  END IF;

  DELETE FROM public.application_record_lots WHERE application_record_id = p_application_record_id;
  DELETE FROM public.application_record_fields WHERE application_record_id = p_application_record_id;
  DELETE FROM public.application_records WHERE id = p_application_record_id;
  INSERT INTO public.activity_feed(event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES ('application_record_reversed',
    'Application record ' || v_record.record_number || ' reversed; application record id (' || p_application_record_id::text || '); ' ||
      v_reversed_count || ' inventory deduction(s) restored' ||
      CASE WHEN v_kept_count > 0 THEN '; ' || v_kept_count || ' chemical line(s) kept on its completed job — review' ELSE '' END ||
      CASE WHEN v_over_count > 0 THEN '; ' || v_over_count || ' chemical line(s) over-taken by other tickets returned — review' ELSE '' END,
    v_actor, 'blend_ticket', v_record.source_id, v_record.customer_id);
  v_result := jsonb_build_object('success', true, 'status', 'reversed',
    'application_record_id', p_application_record_id, 'blend_ticket_id', v_record.source_id,
    'record_number', v_record.record_number, 'inventory_transactions_reversed', v_reversed_count,
    'kept_on_job_lines', v_kept_count, 'over_taken_lines', v_over_count, 'already_reversed', false);
  PERFORM public.save_idempotency(p_idempotency_key, 'reverse_application_record', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'reverse_application_record', v_fingerprint);
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.reverse_application_record(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reverse_application_record(uuid, text, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public._job_edit_version(p_job_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT CASE WHEN j.id IS NULL THEN NULL ELSE jsonb_build_object(
    'core', md5(jsonb_build_array(
      jsonb_build_array(j.id, j.status, j.customer_id, j.job_date, j.scheduled_time, j.applicator_id, j.vehicle_id,
        j.recipe_id, j.application_service_id, j.notes, j.batch_id, j.total_acres, j.total_price_cents, j.call_date,
        j.date_proposed, j.time_proposed, j.schedule_date, j.date_expires, j.consultant_id, j.loader_comment,
        j.additional_info, j.internal_memo, j.ground_crew_id, j.carrier_rate_gpa, j.loader_tank_capacity,
        j.invoice_id, j.deleted_at AT TIME ZONE 'UTC', j.tags),
      (SELECT COALESCE(jsonb_agg(jsonb_build_array(f.id, f.field_id, f.acres_to_treat, f.planted_acres, f.crop,
                f.strip, f.pests, f.sort_order) ORDER BY f.id), '[]'::jsonb) FROM public.job_fields f WHERE f.job_id = j.id),
      (SELECT COALESCE(jsonb_agg(jsonb_build_array(s.id, s.field_id, s.customer_id, s.split_pct, s.is_primary)
                ORDER BY s.id), '[]'::jsonb) FROM public.job_field_shares s WHERE s.job_id = j.id),
      (SELECT COALESCE(jsonb_agg(jsonb_build_array(c.id, c.product_id, c.quantity, c.unit, c.rate_per_acre,
                c.rate_unit, c.price_per_unit_cents, c.sort_order, c.diluent_rate, c.rei_hours, c.phi_days,
                c.warehouse, c.vendor, c.customer_supplied, c.source_vendor_id, c.driver) ORDER BY c.id), '[]'::jsonb)
         FROM public.job_chemicals c WHERE c.job_id = j.id)
    )::text),
    'dispatches', (SELECT COALESCE(jsonb_agg(x.t ORDER BY x.t), '[]'::jsonb) FROM (
      SELECT d.job_field_id || '|' || COALESCE(d.applicator_id::text, '') || '|' || COALESCE(d.crew_id::text, '')
             || '|' || d.dispatch_status AS t FROM public.job_location_dispatches d WHERE d.job_id = j.id) x),
    'rev', md5(jsonb_build_array(j.xmin::text,
      (SELECT COALESCE(jsonb_agg(x.t ORDER BY x.t), '[]'::jsonb) FROM (
         SELECT 'f' || f.id || ':' || f.xmin AS t FROM public.job_fields f WHERE f.job_id = j.id
         UNION ALL SELECT 's' || s.id || ':' || s.xmin FROM public.job_field_shares s WHERE s.job_id = j.id
         UNION ALL SELECT 'c' || c.id || ':' || c.xmin FROM public.job_chemicals c WHERE c.job_id = j.id
         UNION ALL SELECT 'd' || d.id || ':' || d.xmin FROM public.job_location_dispatches d WHERE d.job_id = j.id) x))::text)
  ) END
  FROM (SELECT p_job_id AS id) k LEFT JOIN public.jobs j ON j.id = k.id
$function$;
REVOKE ALL ON FUNCTION public._job_edit_version(uuid) FROM PUBLIC, anon, authenticated, service_role;

DROP FUNCTION IF EXISTS public._cost_step2_job_chemicals(uuid,jsonb);
CREATE OR REPLACE FUNCTION public._cost_step2_job_chemicals(p_job_id uuid, p_chemicals jsonb, p_stock_path text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_out jsonb := '[]'::jsonb;
  v_chem jsonb;
  v_product_id uuid;
  v_source_vendor_id uuid;
  v_customer_source boolean;
  v_unit text;
  v_sort integer;
  v_cost bigint;
  v_current_cost numeric;
  v_stock text;
  v_form text;
  v_batch boolean := false;
  v_found boolean;
  v_factor numeric;
BEGIN
  IF jsonb_typeof(p_chemicals) IS DISTINCT FROM 'array' THEN RETURN p_chemicals; END IF;
  v_batch := COALESCE(p_stock_path = 'batch', false);
  FOR v_chem IN SELECT e.value FROM jsonb_array_elements(p_chemicals) WITH ORDINALITY AS e(value, ord) ORDER BY e.ord
  LOOP
    IF jsonb_typeof(v_chem) IS DISTINCT FROM 'object' THEN v_out := v_out || jsonb_build_array(v_chem); CONTINUE; END IF;
    v_product_id := public._cost_step2_try_uuid(v_chem->>'product_id');
    v_source_vendor_id := CASE WHEN v_batch THEN public._cost_step2_try_uuid(v_chem->>'source_vendor_id') END;
    v_customer_source := false;
    IF v_source_vendor_id IS NOT NULL THEN
      SELECT COALESCE(v.is_customer_source, false) INTO v_customer_source
        FROM public.vendors v WHERE v.id = v_source_vendor_id;
    END IF;
    v_unit := lower(btrim(COALESCE(v_chem->>'unit', '')));
    v_sort := CASE WHEN (v_chem->>'sort_order') ~ '^-?[0-9]{1,9}$' THEN (v_chem->>'sort_order')::integer END;
    v_cost := NULL;
    IF v_customer_source THEN
      v_cost := 0;
    ELSIF p_job_id IS NOT NULL AND v_product_id IS NOT NULL THEN
      IF v_batch THEN
        SELECT jc.cost_per_unit_cents INTO v_cost FROM public.job_chemicals jc
         WHERE jc.job_id = p_job_id AND jc.product_id = v_product_id
           AND lower(btrim(COALESCE(jc.unit, ''))) = v_unit
           AND COALESCE(jc.customer_supplied, false) = false
         ORDER BY (jc.sort_order IS NOT DISTINCT FROM v_sort) DESC, jc.sort_order, jc.id LIMIT 1;
      ELSE
        SELECT jc.cost_per_unit_cents INTO v_cost FROM public.job_chemicals jc
         WHERE jc.job_id = p_job_id AND jc.product_id = v_product_id
           AND lower(btrim(COALESCE(jc.unit, ''))) = v_unit
         ORDER BY (jc.sort_order IS NOT DISTINCT FROM v_sort) DESC, jc.sort_order, jc.id LIMIT 1;
      END IF;
    END IF;
    IF v_cost IS NULL AND v_product_id IS NOT NULL THEN
      v_found := false;
      SELECT p.current_cost, lower(btrim(COALESCE(p.unit_size, ''))), p.product_form::text, true
        INTO v_current_cost, v_stock, v_form, v_found FROM public.products p WHERE p.id = v_product_id;
      IF v_found THEN
        v_cost := COALESCE(round(v_current_cost * 100)::bigint, 0);
        IF v_unit <> '' AND v_stock <> '' AND v_unit <> v_stock THEN
          v_form := COALESCE(v_form, CASE WHEN v_stock IN ('lb','lbs','pound','pounds','ton','tons') THEN 'dry' END);
          v_factor := public.field_app_priced_quantity(1, v_unit, v_stock, v_form);
          IF v_factor IS NOT NULL THEN v_cost := round(v_cost * v_factor)::bigint; END IF;
        END IF;
      END IF;
    END IF;
    v_out := v_out || jsonb_build_array(v_chem || jsonb_build_object('cost_per_unit_cents', COALESCE(v_cost, 0)));
  END LOOP;
  RETURN v_out;
END;
$function$;
REVOKE ALL ON FUNCTION public._cost_step2_job_chemicals(uuid,jsonb,text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._save_job_cost_step2_batch_impl(
  p_job_id uuid, p_job_payload jsonb, p_fields jsonb, p_chemicals jsonb,
  p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid;
  v_job_id uuid;
  v_is_new boolean := (p_job_id IS NULL);
  v_field jsonb;
  v_chem jsonb;
  v_share jsonb;
  v_field_id uuid;
  v_season integer;
  v_job_date date;
  v_existing jsonb;
  v_fingerprint text;
  v_result jsonb;
  v_share_total numeric;
  -- Chemical-unit invariant + derived totals (this migration).
  v_acres numeric;
  v_raw_rate_unit text;
  v_rate_base text;
  v_denom_probe text;
  v_denom_canon text;
  v_base_folded text;
  v_stock_canon text;
  v_qty_unit text;
  v_price_unit text;
  v_qty numeric;
  v_rate numeric;
  v_carried numeric;
  v_form text;
  v_product_name text;
  v_driver text;
  v_total_cost_cents bigint;
  v_total_price_cents bigint;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM profiles WHERE id = v_actor AND is_active = true
      AND role IN ('admin', 'sales_rep')
  ) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  -- Idempotency: replay with the same key returns the original result without
  -- creating a second job (the create-path double-submit hazard).
  --
  -- This now routes through the canonical check_idempotency helper family the rest
  -- of the app already uses -- specifically check_idempotency_intent, the same helper
  -- nine live money RPCs call today (the whole return family plus create/post/void
  -- commission payment; read read-only from pg_proc 2026-08-24). Round 8 landed the
  -- plain key+operation helper here and round 9 tightened it to the intent form; the
  -- reasoning for both is kept below rather than rewritten, because the round-8 hole
  -- is still the reason the raw lookup can never come back.
  -- The previous code -- carried unchanged from the live body, so this
  -- is a PRE-EXISTING defect this migration closes rather than one it caused --
  -- did its own unlocked lookup filtered to operation = 'save_job', and then
  -- recorded with ON CONFLICT (idempotency_key) DO NOTHING. The live uniqueness
  -- constraint is idempotency_keys_idempotency_key_key, on the KEY ALONE and NOT
  -- on (key, operation) -- read read-only 2026-08-24. Those two facts together
  -- are the bug: a key already spent by ANOTHER operation is invisible to a
  -- lookup filtered by operation, so the job is created, the receipt INSERT is
  -- swallowed by the conflict, and the NEXT retry with that key finds nothing
  -- again and creates a SECOND JOB. A duplicate job is a duplicate bill.
  -- Two callers racing on one key could likewise both pass the unlocked lookup.
  --
  -- check_idempotency closes both: it takes pg_advisory_xact_lock on the key, so
  -- concurrent callers serialize, and it RAISES IDEMPOTENCY_CROSS_OP_KEY_REUSE
  -- rather than letting a foreign key silently through. Found by the exact-SHA
  -- gpt-5.6-sol proof gate (2026-08-24); Mason approved closing it here rather
  -- than in a follow-up, because a second migration replacing this same body is
  -- the non-atomic hazard round 3 already caught. No grant change is needed:
  -- check_idempotency is executable by postgres and service_role only, and this
  -- function is SECURITY DEFINER owned by postgres, so the inner call runs with
  -- the owner's rights. T26 pins the cross-operation refusal, T27 the replay.
  -- ROUND 9: bound to the ACTOR and to a FINGERPRINT of what was actually asked for,
  -- not merely to the key. check_idempotency alone still let a completed key be reused
  -- for a DIFFERENT job or a CHANGED payload: it matches on the key, so the caller got
  -- back the earlier success and the current request was never saved. The operator sees
  -- "saved" while the edited quantities, cents or job details went nowhere.
  --
  -- Reachability, stated honestly because the gate overstated it: one in-repository CRX
  -- Manager browser caller is JobDetail.tsx (performSave near line 2360; save_job call
  -- near line 2468). runJobSave
  -- normally resets its key for a new save; the license-override direct performSave path
  -- may deliberately reuse one after an uncertain outcome. What remains real is the
  -- hardening gap itself -- any caller presenting a spent key gets the old result -- and
  -- that is worth closing on a SECURITY DEFINER money path regardless of today's client.
  --
  -- Like the rest of this block, the weakness is PRE-EXISTING: the live body binds
  -- nothing either. Mason approved closing it here (2026-08-24) rather than in a
  -- follow-up migration.
  --
  -- extensions.digest, not digest: pgcrypto is installed in the `extensions` schema
  -- (read read-only 2026-08-24) and this function pins search_path to public, pg_temp,
  -- so an unqualified call would not resolve at run time.
  --
  -- The arrays are canonicalised by sorting their elements before hashing, so a resend
  -- that merely reorders the chemical or field rows is still recognised as the SAME
  -- intent. jsonb already normalises object key order, so only array order needed it.
  --
  -- The claimed totals inside p_job_payload are deliberately left IN the fingerprint
  -- even though the money is derived and they are ignored: two requests that differ
  -- there are different requests, and failing closed is the safe direction.
  --
  -- Lock ordering is unchanged by this swap. check_idempotency and
  -- check_idempotency_intent take the SAME transaction-scoped advisory lock on the same
  -- key, at the same point -- before any business write -- so save_job acquires locks in
  -- the same order it always did. (20260819232000 warns that moving save_quote or
  -- convert_quote_to_order onto the intent helper needs a fresh same-key deadlock
  -- review; save_job is not named there, and it takes no barrier or row lock ahead of
  -- this point.)
  IF p_idempotency_key IS NOT NULL THEN
    v_fingerprint := encode(
      extensions.digest(
        convert_to(
          jsonb_build_object(
            'actor_id',   v_actor,
            -- p_performed_by is fingerprinted SEPARATELY from v_actor because it is a
            -- DIFFERENT input with a different effect: it is written to jobs.created_by at
            -- the INSERT below, so it is the audit identity the row ends up carrying. Line
            -- 337 only refuses it when it is non-NULL AND disagrees with the caller, so
            -- flipping it between NULL and the authenticated actor passes that check while
            -- changing what gets recorded. Omitted from the fingerprint, a retry on the same
            -- key with a changed p_performed_by replayed the earlier receipt and silently
            -- discarded the new audit identity -- the same silent-discard shape round 9
            -- fixed for the payload, missed here because this parameter is not part of the
            -- payload. Found by the gate on 2026-08-24 (MEDIUM).
            'performed_by', p_performed_by,
            'job_id',     p_job_id,
            'job_payload', COALESCE(p_job_payload, '{}'::jsonb),
            'fields', (
              SELECT COALESCE(jsonb_agg(e ORDER BY e::text), '[]'::jsonb)
                FROM jsonb_array_elements(COALESCE(p_fields, '[]'::jsonb)) e
            ),
            'chemicals', (
              SELECT COALESCE(jsonb_agg(e ORDER BY e::text), '[]'::jsonb)
                FROM jsonb_array_elements(COALESCE(p_chemicals, '[]'::jsonb)) e
            )
          )::text,
          'UTF8'
        ),
        'sha256'
      ),
      'hex'
    );

    -- Returns NULL for a first call. On a valid replay it returns a WRAPPER --
    -- {"found": true, "result": ...} -- NOT the bare result that check_idempotency
    -- returns. Returning it unwrapped would hand the browser a payload shaped nothing
    -- like a save result, and assertRpcResult would reject it. Read from the installed
    -- body on 2026-08-24, not assumed from the name.
    v_existing := check_idempotency_intent(p_idempotency_key, 'save_job', v_actor, v_fingerprint);
    IF v_existing IS NOT NULL THEN
      IF v_existing -> 'result' IS NULL
         OR jsonb_typeof(v_existing -> 'result') IS DISTINCT FROM 'object'
         OR NULLIF(v_existing -> 'result' ->> 'job_id', '') IS NULL THEN
        RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
      END IF;
      RETURN v_existing -> 'result';
    END IF;
  END IF;

  v_job_date := (p_job_payload->>'job_date')::date;
  -- U3 (Codex R2 P2): the live body used a JULY season cutoff (>= 7) while the
  -- system canon is Oct 1 (CLAUDE.md; create_job_from_quote_section and
  -- allocate_payment both use >= 10). transfer_job_to_invoice passes jobs.season
  -- to compute_application_service_fee for customer-specific rates, so a
  -- Jul-Sep job stamped into next season would look up the WRONG season's rate.
  -- Use the canonical live helper.
  v_season := compute_season(v_job_date);

  -- BODY MARKER: chem_unit_invariant_v4
  -- 2026-09-04: missing and JSON-null field acreage are refused before any write.
  -- NEW direct-RPC compatibility: non-null empty acreage stores as numeric zero; UI already sends zero.
  -- ==========================================================================
  -- CHEMICAL UNIT INVARIANT. Runs BEFORE any write, so a refusal leaves the job
  -- exactly as it was. This predicate is SERVER-AUTHORED AND HAS NO SHIPPED CLIENT
  -- COUNTERPART -- see the retraction in the file header. An earlier draft of this
  -- comment claimed it mirrored chemLineBillingHazard condition for condition; that
  -- function does not exist on `main`, and the claim is retracted. Until PR #436
  -- lands there is NO on-screen warning before this refusal, which is precisely why
  -- that PR is an ordering prerequisite.
  --
  -- The acreage is the one the page uses: sumAcres(fieldRows), i.e. the sum of
  -- acres_to_treat over the fields being saved -- NOT p_job_payload.total_acres,
  -- which is caller-supplied and is exactly the kind of number this migration
  -- stops trusting.
  -- ==========================================================================
  -- JOB FIELD ACREAGE SHAPE GUARD: missing and JSON-null are invalid and
  -- diagnosed separately. Both checks precede every acres COALESCE; non-null
  -- empty acreage is newly stored as numeric zero.
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(COALESCE(p_fields, '[]'::jsonb)) f
     WHERE NOT (f ? 'acres_to_treat')
  ) THEN
    RAISE EXCEPTION
      'JOB_ACRES_NOT_FINITE: One of the fields on this job is missing the acreage key. Every field must carry a finite, non-negative acreage; an intentional blank is stored as zero.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(COALESCE(p_fields, '[]'::jsonb)) f
     WHERE jsonb_typeof(f->'acres_to_treat') = 'null'
  ) THEN
    RAISE EXCEPTION
      'JOB_ACRES_NOT_FINITE: One of the fields on this job carries JSON null acreage. Every field must carry a finite, non-negative acreage; an intentional blank is stored as zero.';
  END IF;

  SELECT COALESCE(SUM(COALESCE(NULLIF(f->>'acres_to_treat','')::numeric, 0)), 0)
    INTO v_acres
    FROM jsonb_array_elements(COALESCE(p_fields, '[]'::jsonb)) f;

  -- THE ACREAGE IS NOW VALIDATED, not merely summed, and round 24 is why (HIGH,
  -- gpt-5.6-sol, 2026-08-24). Every field acreage must be a finite, non-negative number.
  --
  -- Checked PER ELEMENT rather than on the total, because a negative acreage on one field
  -- can be cancelled by a positive one on another and a sum test would never see it. The
  -- range form also excludes NaN and Infinity in a single comparison, for the reason
  -- recorded throughout this file: numeric NaN sorts ABOVE every value, so `>= 0` admits it.
  --
  -- This is the residual earlier rounds recorded and left open -- job_fields.acres_to_treat
  -- carries no CHECK anywhere in the live schema -- closed on the RPC path. It does not
  -- replace the column constraint; it stops THIS entry point storing the shape.
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(COALESCE(p_fields, '[]'::jsonb)) f
     WHERE NOT (COALESCE(NULLIF(f->>'acres_to_treat','')::numeric, 0) >= 0
                AND COALESCE(NULLIF(f->>'acres_to_treat','')::numeric, 0) < 'Infinity'::numeric)
  ) THEN
    RAISE EXCEPTION
      'JOB_ACRES_NOT_FINITE: One of the fields on this job carries an acreage that is negative or not a number. Every field must carry a real, non-negative number of acres to treat.';
  END IF;

  FOR v_chem IN SELECT * FROM jsonb_array_elements(COALESCE(p_chemicals, '[]'::jsonb)) LOOP
    -- F06 (2026-09-03): WHICH FIELD THE OPERATOR TYPED on this line. The client's 3-way
    -- calculator back-solves the other field either way, so a saved (rate, quantity) pair
    -- is the same row whether the operator typed the rate or the total -- and on a later
    -- acreage change the client must know which side to hold. Stored, never interpreted
    -- here: none of the refusals below read it, and the money derivation is unchanged.
    -- NULL / '' means unknown (every pre-F06 row, and rows written by the close-quote and
    -- recipe paths, which never send it); the client leaves an unknown row exactly as
    -- saved. Anything else is REFUSED rather than coerced or dropped: a mis-attributed
    -- driver makes the client silently rewrite a hand-typed total on the next acreage
    -- change, which is the exact harm the column exists to prevent. Raised before any
    -- write, like every other refusal in this loop. The idempotency fingerprint above
    -- hashes whole chemical elements, so the driver is bound into it with no change.
    v_driver := NULLIF(v_chem->>'driver', '');
    IF v_driver IS NOT NULL AND v_driver NOT IN ('rate', 'qty') THEN
      v_product_name := NULL;
      IF COALESCE(v_chem->>'product_id', '') <> '' THEN
        SELECT p.product_name INTO v_product_name
          FROM products p WHERE p.id = (v_chem->>'product_id')::uuid;
      END IF;
      RAISE EXCEPTION
        'CHEM_DRIVER_INVALID: % carries a calculator driver of "%", which is neither "rate" nor "qty", so the line cannot record which field was typed. Re-enter the rate per acre or the quantity on that line and save again.',
        COALESCE(v_product_name, 'This product'), v_driver;
    END IF;
    -- QUANTITY MUST BE FINITE AND NON-NEGATIVE, and it is checked FIRST -- ahead of every
    -- skip below, including the missing-product skip. A negative or non-finite quantity is
    -- a money defect in its own right, independent of the units: it flows into
    -- safe_cents_qty at the derived-totals step whether or not the units agree, so
    -- checking it only on the units path would leave the matching-units case open.
    --
    -- It also has to precede the product_id skip specifically, because the derived-totals
    -- SELECT sums EVERY element of p_chemicals -- including the ones this loop skips. With
    -- the check placed after that skip, a row carrying no product_id and a NaN quantity
    -- bypassed it entirely and then aborted inside safe_cents_qty with a raw "cannot
    -- convert NaN to bigint" instead of the operator-facing refusal. Fail-closed either
    -- way, but the wrong message (compliance review, round 3).
    --
    -- Written as a finite RANGE test, never as a NaN test. In PostgreSQL numeric, NaN is
    -- ordered ABOVE every other value, so `NaN > 0` is TRUE, and NaN is equal to itself,
    -- so `NaN <= NaN` is TRUE. A naive positivity test therefore admits NaN, and the
    -- tolerance comparison further down admits it a second time (Codex P1, round 3).
    v_qty := COALESCE(NULLIF(v_chem->>'quantity', '')::numeric, 0);
    IF NOT (v_qty >= 0 AND v_qty < 'Infinity'::numeric) THEN
      -- The name lookup is guarded: this arm now runs for rows with no product_id, and
      -- casting an empty string to uuid would replace the business error with a cast error.
      v_product_name := NULL;
      IF COALESCE(v_chem->>'product_id', '') <> '' THEN
        SELECT p.product_name INTO v_product_name
          FROM products p WHERE p.id = (v_chem->>'product_id')::uuid;
      END IF;
      RAISE EXCEPTION
        'CHEM_QUANTITY_NOT_FINITE: % has a quantity of "%", which is not a finite, non-negative number, so it cannot be priced.',
        COALESCE(v_product_name, 'This product'), COALESCE(v_chem->>'quantity', '');
    END IF;

    -- A row with no product cannot have its UNITS checked: the conversion needs
    -- products.product_form. It is not silently accepted either -- job_chemicals.product_id
    -- is NOT NULL, so such a row aborts the whole save at the INSERT below.
    -- (buildJobChemicalsPayload does NOT filter these out, so this is a real path, not a
    -- theoretical one.)
    CONTINUE WHEN COALESCE(v_chem->>'product_id', '') = '';

    v_raw_rate_unit := lower(btrim(COALESCE(v_chem->>'rate_unit', '')));

    -- (2) A rate measured per something other than an acre. 'quantity = rate x acres'
    -- cannot be derived from it, so the quantity is simply the wrong amount. Refused
    -- rather than silently treated as per-acre.
    --
    -- BOTH denominator spellings are caught. Checking only for '/' left a real hole
    -- (Codex P1): 'oz per cwt' has no slash, so it fell through to the unit comparison --
    -- and when `unit` carried the SAME text it compared EQUAL and the row was accepted,
    -- with its quantity already derived as rate x acres against a denominator that is not
    -- acres. The word form is therefore refused too. A genuine per-acre rate in either
    -- spelling ('pt/ac', 'gal per acre') is excluded first and is unaffected.
    -- The two acre spellings accept the SAME set of abbreviations, in the same order.
    -- Three asymmetries were found across two review rounds, and every one of them was a
    -- FALSE REFUSAL of a legitimate per-acre rate, which matters more here than it looks:
    -- a refusal blocks the whole job, not the line. (i) the slash form accepted 'acres'
    -- while the word form took only 'acre'; (ii) neither form saw a hyphen, so 'oz-per-cwt'
    -- fell through to the unit comparison and passed whenever `unit` carried the same
    -- text; (iii) the word form took only 'acre'/'acres' while the slash form also took
    -- 'ac' and 'a', so 'pt per ac' -- an ordinary spelling -- was refused as non-acre.
    -- Alternation is longest-first because PostgreSQL regexps are POSIX. 'per' must still
    -- appear as a whole word between separators, so a plain hyphenated unit such as
    -- 'fl-oz' is untouched.
    -- STACKED denominators, and the reason this test is written subtractively rather than
    -- as a set of exclusions. Codex found (BLOCKER, 2026-08-24) that asking "does the rate
    -- unit END in a per-acre suffix?" and stopping there accepts 'oz/cwt/ac': it does end
    -- in '/ac', so every exclusion above was satisfied, and the base derivation below then
    -- took everything before the FIRST slash and silently discarded 'cwt'. The line
    -- normalised to a plain 'oz', compared EQUAL to a stock unit of 'oz', and SAVED -- a
    -- per-hundredweight rate billed as though it were per-acre, which is exactly the money
    -- error this rule exists to stop. 'oz per cwt per acre' was the same hole one spelling
    -- away. Reproduced in the container before the fix: T24 reported refused=f.
    --
    -- So: remove ONE trailing per-acre suffix, in either spelling, and then ask whether a
    -- denominator separator SURVIVES that removal. Anything still carrying a '/' or a
    -- whole-word 'per' is measured per something that is not acres, however many
    -- denominators deep it is. This is strictly stronger than the exclusion form and
    -- refuses nothing the exclusion form accepted: every legitimate spelling reduces to a
    -- bare unit ('pt/ac' -> 'pt', 'gal-per-acre' -> 'gal'), and a hyphenated unit such as
    -- 'fl-oz' carries no separator to survive. T24 and T25 pin both stacked forms.
    -- EXACTLY ONE suffix comes off, and the IF is what makes that true. Running both
    -- regexes unconditionally strips TWO, which was a BLOCKER the exact-SHA gpt-5.6-sol
    -- gate found on 2026-08-24: 'oz per acre/ac' lost '/ac' to the first pattern and
    -- ' per acre' to the second, the probe came back a bare 'oz' with no denominator
    -- left to catch, and a rate of oz per acre PER ACRE normalised to 'oz', matched a
    -- stock unit of 'oz' and was BILLED. 'oz-per-acre/ac' was the same hole one
    -- separator away. The stacked-denominator rule the round before was written to
    -- close only holds if the strip is singular -- 'remove one, refuse whatever
    -- survives' is not the same rule as 'remove every spelling, then look'.
    -- SEPARATORS ARE CANONICALISED BEFORE THE DENOMINATOR IS CLASSIFIED, for exactly the
    -- reason the fluid-ounce rule stopped enumerating them (round 16). This test used to look
    -- for `per` bounded by whitespace or hyphens, so 'oz_per_cwt' and 'oz.per.cwt' matched
    -- nothing, survived normalisation unchanged, and -- with a stock unit carrying the same
    -- text -- reached the equality branch and billed a per-hundredweight rate as per-acre
    -- (HIGH, gpt-5.6-sol 2026-08-24). Same class of defect, same fix: fold the separators
    -- instead of listing them.
    --
    -- '/' is deliberately PRESERVED by the fold, because here it is not a separator -- it is
    -- the denominator marker the rule is looking for. Everything else that is not a letter or
    -- a digit becomes a single space, after which the existing subtractive logic runs on a
    -- form with exactly one spelling: strip ONE trailing per-acre suffix, then refuse
    -- whatever denominator SURVIVES.
    --
    -- The canonical form also subsumes the leading-`per` arm added in round 15 -- 'per acre'
    -- folds to itself and is caught by the word-boundary test below -- so that arm is gone
    -- rather than left as a second way of saying the same thing.
    v_denom_canon := btrim(regexp_replace(lower(v_raw_rate_unit), '[^a-z0-9/]+', ' ', 'g'));
    v_denom_probe := regexp_replace(v_denom_canon, '\s*/\s*(acres|acre|ac|a)\s*$', '');
    IF v_denom_probe = v_denom_canon THEN
      v_denom_probe := regexp_replace(v_denom_probe, '\s+per\s+(acres|acre|ac|a)$', '');
    END IF;
    -- The LEADING form is caught too, and it was a real bypass: both patterns above and the
    -- surviving-'per' test below require whitespace or a hyphen BEFORE 'per', so a rate unit
    -- that STARTS with the denominator -- 'per cwt', 'per acre', 'per-acre' -- matched none of
    -- them. It then survived normalisation unchanged, and a stock `unit` carrying the same text
    -- reached the equality shortcut and billed. Worse, such a rate names no unit at all, so
    -- there was nothing to bill per in the first place. Found by the exact-SHA gpt-5.6-sol gate
    -- on 2026-08-24 (HIGH), after an earlier round had added this same shape to the PRE-APPLY
    -- query but NOT to the runtime guard -- fixing the report and leaving the enforcement is
    -- the same half-fix pattern this file has now been caught in three times.
    IF v_raw_rate_unit <> ''
       AND (position('/' IN v_denom_probe) > 0
            OR v_denom_probe ~ '(^| )per( |$)') THEN
      SELECT p.product_name INTO v_product_name
        FROM products p WHERE p.id = (v_chem->>'product_id')::uuid;
      RAISE EXCEPTION
        'CHEM_RATE_DENOMINATOR_NOT_ACRES: % has a rate unit of "%", which is measured per something other than acres, so a per-acre quantity cannot be derived from it.',
        COALESCE(v_product_name, 'This product'), v_raw_rate_unit;
    END IF;

    -- The unit the QUANTITY is counted in, and the unit the money is quoted in.
    -- baseUnitOfRate: take everything before the first '/', then drop a spelled-out
    -- ' per acre'. normalize_rate_unit then canonicalises synonyms (lbs -> lb, gl -> gal).
    v_rate_base := btrim(split_part(v_raw_rate_unit, '/', 1));
    -- The per-acre STRIPPER below stays character-for-character identical to the word-form
    -- pattern used in the probe above -- what deliberately differs is only that the probe
    -- takes ONE suffix while this takes a split_part plus one strip. That is sound because
    -- anything reaching here has already been PROVED to carry at most one per-acre
    -- denominator in one spelling; a stacked or mixed form was refused above and never
    -- arrives. If the two patterns ever
    -- disagree, a rate unit can be excluded from the non-acre refusal and then NOT
    -- stripped, so it reaches normalize_rate_unit whole, comes back unrecognised, and the
    -- line is refused by the unit comparison instead -- a refusal with the wrong message.
    v_rate_base := btrim(regexp_replace(v_rate_base, '[\s-]+per[\s-]+(acres|acre|ac|a)$', ''));
    v_qty_unit  := normalize_rate_unit(v_rate_base);
    v_price_unit := normalize_rate_unit(v_chem->>'unit');

    -- Note precisely what the blank handling below does NOT cover: normalize_rate_unit
    -- returns NULL only for
    -- BLANK input; an UNRECOGNISED unit comes back as itself (its ELSE branch). So an
    -- unrecognised unit is NOT skipped here -- it flows on, field_app_priced_quantity
    -- cannot size it, and the row is REFUSED. That is deliberate (an unpriceable unit
    -- must not bill), but it also means a metric pair such as 'g/ac' against 'kg' is
    -- refused even though the conversion is arithmetically well defined, because the
    -- live size tables carry no metric entries. Widening them is a separate change.
    -- A ZERO quantity bills nothing, so there is nothing to prove or disprove and nothing
    -- that can be billed wrongly. This skip has to sit ABOVE the blank-unit refusal, not
    -- below it: with it below, a line carrying a blank unit, a price, and quantity 0 was
    -- REFUSED even though transfer_job_to_invoice bills it as safe_cents_qty(price, 0) = 0.
    -- That contradicted the exemption rule stated below, and it was reachable from the
    -- ordinary UI -- reconcileChemAutofillUnits leaves `unit` blank on its fallback path
    -- while the tier price is already filled in, so a product picked before any acreage is
    -- entered produces exactly that shape and would have blocked the WHOLE job save.
    -- Found by the security review of this very change; T20 pins it.
    -- Negative and non-finite quantities were refused outright at the top of the loop.
    --
    -- ROUND 17: the skip is no longer UNCONDITIONAL, because as an unconditional exit it was
    -- the mirror image of the equality shortcut and leaked money the other way (HIGH,
    -- gpt-5.6-sol 2026-08-24). A line with a real price, a real rate and real acreage but
    -- quantity 0 saved and billed NOTHING -- so where the equality shortcut let a caller
    -- OVER-charge, this let one UNDER-charge, and the zero propagates into the invoice.
    --
    -- Mason's rule (2026-08-24): refuse only where a customer's money is actually at stake.
    -- Three exits stay, and each is a case where zero is genuinely the right answer:
    --   * customer_supplied -- contributes 0 to both totals by definition;
    --   * no PRICE -- nothing can be under-charged. This is the exemption that keeps live
    --     JOB-2026-0001 saveable: it carries quantity 0 against a 5/ac rate over 178.31
    --     acres with a cost but price 0. Its cost still misstates margin, which is a known
    --     and accepted residual, not an oversight;
    --   * no usable rate or acreage -- nothing was EXPECTED, so zero is not a shortfall.
    --     This is the one that matters operationally: it is the ordinary-UI path T20 was
    --     written for, where a product is picked before any acreage is entered. There
    --     acres = 0, so the expected quantity is 0 too and the line is simply correct.
    --
    -- What is left is exactly the harmful shape: priced, a positive quantity was expected,
    -- and none was recorded.
    --
    -- RE-RAISED AND RE-SETTLED (Mason, 2026-08-24). A later gate round asked for the third
    -- exemption to be narrowed to "acreage is genuinely zero", so that a priced line with
    -- POSITIVE acreage and no usable rate would be refused as unverifiable. Mason declined,
    -- and the reason is operational rather than theoretical: that shape is what the screen
    -- produces MID-ENTRY. The ordinary order of work is fields first, then products --
    -- choosing the fields sets the acreage, adding a product auto-fills the tier price, and
    -- the rate is typed afterwards. Between those two moments the line is priced, has
    -- acreage, has no rate, and carries quantity 0. Refusing it does not refuse a line; it
    -- rolls back the WHOLE job save, which is the round-7 defect three separate reviews
    -- already caught on this very migration. A zero-quantity line bills zero and appears on
    -- the invoice as a zero line, so nothing is charged wrongly and the operator can see it.
    -- Recorded in docs/manual/DECISION_LOG.md; do not re-narrow this without him.
    IF v_qty = 0 THEN
      CONTINUE WHEN COALESCE((v_chem->>'customer_supplied')::boolean, false);
      CONTINUE WHEN COALESCE(NULLIF(v_chem->>'price_per_unit_cents', '')::bigint, 0) = 0;
      v_rate := NULLIF(v_chem->>'rate_per_acre','')::numeric;
      CONTINUE WHEN NOT (v_rate IS NOT NULL AND v_rate > 0 AND v_rate < 'Infinity'::numeric
                         AND v_acres > 0 AND v_acres < 'Infinity'::numeric);
      SELECT p.product_name INTO v_product_name
        FROM products p WHERE p.id = (v_chem->>'product_id')::uuid;
      RAISE EXCEPTION
        'CHEM_QUANTITY_ZERO_BUT_EXPECTED: % is quoted at % per acre over % acres, so % should have been applied, but the line records a quantity of 0 while still carrying a price. The invoice bills the quantity, so this would charge the customer nothing. Enter the quantity actually applied, or clear the rate and the price if none was used.',
        COALESCE(v_product_name, 'This product'), v_rate, v_acres, v_rate * v_acres;
    END IF;

    -- A BLANK unit on either side proves nothing -- and until Mason settled it on
    -- 2026-08-23 such a row was simply SKIPPED. That was the largest remaining hole, and
    -- the security review was right to call it out: transfer_job_to_invoice goes on to
    -- bill the line at price_per_unit_cents x quantity regardless, so an unprovable line
    -- that still BILLS is the same hazard class this whole migration exists to close, and
    -- one live row was sitting in exactly that shape.
    --
    -- So it is now REFUSED -- but only when the line actually bills. Two exemptions, both
    -- deliberate: a customer-supplied line contributes 0 to both totals, and a line with
    -- neither a cost nor a price bills nothing. Refusing either would be pure friction,
    -- because a line that cannot bill cannot bill WRONGLY. The cost side is included in
    -- the test, not just the price: total_cost_cents feeds margin, so a blank-unit line
    -- with a cost and no price is still a wrong number.
    IF v_qty_unit IS NULL OR v_price_unit IS NULL THEN
      CONTINUE WHEN COALESCE((v_chem->>'customer_supplied')::boolean, false);
      CONTINUE WHEN COALESCE(NULLIF(v_chem->>'cost_per_unit_cents', '')::bigint, 0) = 0
                AND COALESCE(NULLIF(v_chem->>'price_per_unit_cents', '')::bigint, 0) = 0;

      SELECT p.product_name INTO v_product_name
        FROM products p WHERE p.id = (v_chem->>'product_id')::uuid;
      RAISE EXCEPTION
        'CHEM_UNIT_UNSPECIFIED: % is priced per unit but %, so the amount to bill cannot be checked. Fill in both the rate unit and the stock Unit, then re-enter the cost and price for that unit.',
        COALESCE(v_product_name, 'This product'),
        CASE WHEN v_qty_unit IS NULL AND v_raw_rate_unit <> '' THEN 'its rate unit names no unit to count the quantity in'
             WHEN v_qty_unit IS NULL AND v_price_unit IS NULL  THEN 'neither its rate unit nor its Unit is filled in'
             WHEN v_qty_unit IS NULL                           THEN 'its rate unit is blank'
             ELSE                                                   'its Unit is blank'
        END;
    END IF;

    -- (the zero-quantity skip moved ABOVE the blank-unit refusal -- see the comment there)

    -- The product's FORM is loaded BEFORE the equality shortcut, not after it. That
    -- ordering is the fix for a BLOCKER the exact-SHA gpt-5.6-sol proof gate found on
    -- 2026-08-24, and the ordering is the whole of it.
    --
    -- normalize_rate_unit collapses 'fl oz' -> 'oz' knowing nothing about the product.
    -- On a LIQUID product that alias is exactly right: the live unit_conversions table
    -- records 'oz' as "alias for fl oz", both liquid, both factor 1. On a DRY product it
    -- is wrong -- there 'oz' means a dry ounce, a WEIGHT, while 'fl oz' is a VOLUME --
    -- and field_app_priced_quantity, the authoritative converter the rest of the app
    -- bills through, agrees: its dry branch sizes 'fl oz' as NULL, i.e. not convertible,
    -- so the caller must error. This guard was collapsing the pair to oz = oz, taking the
    -- shortcut, and billing a line with NOTHING proven -- passing a shape its own
    -- converter calls unpriceable. A guard must never be more lenient than the SQL that
    -- does the billing.
    --
    -- Reachability, stated at its real size rather than inflated: no live product carries
    -- 'fl oz' on a dry form today (read read-only 2026-08-24 -- the 85 dry products use
    -- 'dry oz', 'lb', 'mg' and 'oz'). But the units compared here come from p_chemicals,
    -- NOT from the product catalog, and EXECUTE on this function is granted to
    -- authenticated -- which is the premise of this entire migration. A hand-built call
    -- reaches the shape regardless of how clean the catalog is.
    SELECT p.product_name, lower(COALESCE(p.product_form, ''))
      INTO v_product_name, v_form
      FROM products p WHERE p.id = (v_chem->>'product_id')::uuid;

    -- On a DRY product a FLUID ounce is refused OUTRIGHT, on either side, whatever the
    -- other side says and whether or not the two sides normalise equal. The first
    -- version of this rule fired only when the normalised units were EQUAL, and that
    -- was a half-fix the gate returned as a fresh HIGH one round later: the equality
    -- shortcut is not the only way a fluid ounce reaches the money.
    --
    -- The path it missed is the CONVERSION path below, and it is worse than the one it
    -- closed. field_app_priced_quantity is called with v_qty_unit and v_price_unit --
    -- the NORMALISED units -- so 'fl oz' has already become 'oz' before the converter
    -- ever sees it. Handed the raw 'fl oz' the converter's dry branch sizes it NULL and
    -- refuses; handed 'oz' it sizes it 1 and happily converts 16:1 into pounds. So a dry
    -- product with rate 'fl oz/ac' against a stock unit of 'lb' did not take the
    -- shortcut at all -- it went through the conversion, turned a VOLUME into a WEIGHT,
    -- and derived authoritative cost and price totals from it. Normalisation erased the
    -- very distinction the converter would have refused on.
    --
    -- Hence the unconditional form. It is both simpler and strictly stronger than the
    -- equality-gated version, and it has no precondition left to get wrong: a dry
    -- product has no density in this system, so NOTHING downstream can carry a fluid
    -- ounce into a weight honestly. That includes 'fl oz' on BOTH sides -- self-
    -- consistent arithmetic on a unit the inventory and invoice sides cannot convert is
    -- not a saving grace, and an earlier test that required that shape to SAVE was
    -- wrong and is now inverted.
    --
    -- It stays gated on v_form = 'dry' and touches LIQUID lines not at all, which is the
    -- line that must not move: on a liquid product 'oz' IS 'fl oz' (the live
    -- unit_conversions table records exactly that, both factor 1) and T33 pins it. A
    -- NULL or blank product_form is treated as liquid here, matching the converter.
    -- Widening the rule beyond fluid ounces -- "the converter must agree" -- was
    -- considered and REJECTED: on a liquid product 'lbs/ac' against 'lb' normalises
    -- equal while the liquid size table carries no pound at all, so that form REFUSES an
    -- ordinary line, and one refused line blocks the WHOLE job save (performSave
    -- re-sends the entire grid). That is the round-7 defect three reviewers caught.
    --
    -- THE SPELLING TEST IS A CONCEPT TEST, NOT A LIST. The first version of this rule
    -- matched three literal strings -- 'fl oz', 'floz', 'fluid ounce' -- and the gate
    -- returned that as a fresh P1 one round later, which is the THIRD time this same
    -- rule has been caught incomplete. The escape is the PERIOD form: 'fl. oz'.
    -- normalize_rate_unit knows nothing about it (its CASE has no arm for it, so it
    -- falls through to ELSE base and hands the string BACK unchanged), so a dry line
    -- quoted 'fl. oz/ac' against a stock unit of 'fl. oz' normalises to 'fl. oz' on both
    -- sides, missed this test, hit the equality shortcut below, and derived
    -- authoritative cost and price totals from a VOLUME on a product billed by weight.
    -- That is not an exotic spelling: src/lib/blendMathValidator.ts documents in so many
    -- words that periods are insignificant and "'fl. oz' is 'fl oz'".
    --
    -- THE FOLD HAS NO CHARACTER LIST, AND THAT IS THE WHOLE POINT. Four consecutive rounds
    -- of this rule were defeated by a separator nobody had thought of yet:
    --
    --   round 12  three literal spellings          defeated by 'fl. oz'      (period)
    --   round 13  + periods and whitespace         defeated by 'fl<ZWSP>oz'  (zero-width)
    --   round 14  + zero-width and NBSP            defeated by 'fl-oz'       (ASCII hyphen)
    --   round 15  + ASCII hyphen                   defeated by 'fl<U+2010>oz' (Unicode hyphen)
    --
    -- Every one of those fixes enumerated the characters that had been NAMED, and every one
    -- was beaten by the next character along -- U+2010 and U+2011 are hyphens, U+202F is a
    -- narrow no-break space, and Unicode has plenty more where those came from. Enumeration
    -- cannot converge here, because the attacker picks the character and the list is always
    -- written afterwards.
    --
    -- So the list is gone. Everything that is not a letter or a digit is DELETED, and what
    -- remains must BE the word: 'floz', 'fluidounce'. There is no separator to smuggle in,
    -- because no separator survives -- which is why this form ends the class of bug rather
    -- than closing one more instance of it.
    --
    -- Verified on live PostgreSQL 17.6 over 31 spellings. All 19 fluid-ounce forms refuse,
    -- including every escape found in rounds 12-15 (period, ZWSP, ZWNJ, ZWJ, BOM, NBSP,
    -- U+2010, U+2011, U+202F), plus 'fl_oz' and even 'f l o z'. All 12 legitimate units pass
    -- untouched: 'oz', 'dry oz', 'dry<NBSP>oz', 'dry-oz', 'lb', 'ton', 'mg', 'gal', 'gal.',
    -- 'pt', 'ozs' -- and 'flour oz', the near-miss that a sloppier rule would eat, since it
    -- folds to 'flouroz' and the anchors require the word to be exactly fl|fluid + the unit.
    --
    -- The deletion also makes the NBSP question moot, which is worth saying because an
    -- earlier round reasoned carefully about it and that reasoning no longer applies: it does
    -- not matter whether a separator "separates", since 'dry oz' folds to 'dryoz' and simply
    -- fails the fl|fluid anchor. T41 still pins that the NBSP line saves.
    --
    -- So each side is folded to letters and digits only, and then matched as a concept:
    -- {fl|fluid} x {oz|ozs|ounce|ounces}, optional separator. 'fl. oz', 'fl.oz',
    -- 'fluid oz', 'fl ounces' and 'fl oz.' all land on the rule; a bare 'oz' does NOT,
    -- because on a dry product that is a legitimate dry ounce and refusing it would
    -- block ordinary jobs.
    --
    -- The expression is written ONCE and applied to both sides through a VALUES list
    -- rather than being spelled out twice. Two copies of a rule are two things that can
    -- drift apart, and a half-updated pair is exactly how this rule regressed before.
    IF v_form = 'dry'
       AND EXISTS (
         SELECT 1
           FROM unnest(ARRAY[v_rate_base, v_chem->>'unit']) AS raw_unit
          -- ANY DENOMINATOR IS STRIPPED FIRST, on BOTH sides. The rate side arrives already
          -- stripped (v_rate_base), but the stock side was passed in RAW -- so a dry line
          -- with rate_unit 'oz/ac' against a stock unit of 'fl oz/ac' folded to 'flozac',
          -- missed the anchored pattern, and then normalise_rate_unit collapsed BOTH sides to
          -- 'oz' anyway, so the equality branch accepted it and derived money from a volume
          -- price on a weight product (HIGH, gpt-5.6-sol 2026-08-24). The asymmetry was the
          -- whole defect: one side was being tested in a different form from the other.
          --
          -- 'fl oz/ac' still DENOTES fluid ounces -- the denominator says per what, not what.
          -- So each side is reduced to the unit it names before the concept test runs: fold
          -- separators (keeping '/' meaningful), drop everything from the first '/', drop a
          -- spelled-out 'per ...' tail, then delete every remaining non-alphanumeric.
          WHERE regexp_replace(
                  regexp_replace(
                    split_part(
                      btrim(regexp_replace(lower(COALESCE(raw_unit, '')), '[^a-z0-9/]+', ' ', 'g')),
                      '/', 1),
                    '\s+per\s+.*$', ''),
                  '[^a-z0-9]', '', 'g')
                ~ '^(fl|fluid)(oz|ozs|ounce|ounces)$'
       ) THEN
      RAISE EXCEPTION
        'CHEM_UNIT_FORM_MISMATCH: % is a DRY product, so it cannot be measured or priced in fluid ounces -- a fluid ounce measures volume and a dry product is billed by weight, so "%" against "%" cannot be converted and the amount to bill cannot be checked. Re-enter the rate and the stock Unit in the same dry unit (oz, lb or ton), then re-enter the cost and price for that unit.',
        COALESCE(v_product_name, 'This product'), v_raw_rate_unit, COALESCE(v_chem->>'unit', '');
    END IF;

    -- FAIL CLOSED ON CHARACTERS THIS FILE CANNOT INTERPRET.
    --
    -- The round-20 backstop was defeated by making the DELETION do the attacker's work
    -- (HIGH, gpt-5.6-sol 2026-08-24). `oz<U+2215>сԝт` -- a Unicode division slash followed by
    -- CYRILLIC homoglyphs for "cwt" -- folds under '[^a-z0-9]' to plain 'oz', because every
    -- non-ASCII character is DELETED. The denominator does not survive as a residue for the
    -- rule to catch; it is erased outright. 'oz' is then a perfectly recognised unit, both
    -- sides match, and a per-hundredweight rate bills as per-acre. Every previous round of
    -- this rule assumed folding leaves SOMETHING behind. Against non-ASCII it leaves nothing.
    --
    -- So the fold is no longer allowed to discard anything silently. A small, deliberately
    -- enumerated set is normalised first -- Unicode spaces become a space, zero-width
    -- characters are deleted -- and then ANY remaining character outside the supported ASCII
    -- set refuses the line. The enumeration is for CONVENIENCE and the allowlist is for
    -- SAFETY: getting the convenience list wrong can only cause a refusal, never an
    -- acceptance, which is the opposite of every separator round before this one.
    --
    -- Ordering is deliberate. This sits AFTER the fluid-ounce rule so a dry line written
    -- 'fl<U+2010>oz' still reports the specific CHEM_UNIT_FORM_MISMATCH that tells the
    -- operator what is actually wrong, rather than a generic character complaint.
    --
    -- Gated on PRICE, per Mason's 2026-08-24 rule. Every live unit is plain ASCII
    -- (read read-only 2026-08-24: Gal, Pt, oz, dry oz, fl oz, lb, qt, g, mg, ea, unit), so
    -- this refuses nothing that exists.
    IF COALESCE(NULLIF(v_chem->>'price_per_unit_cents', '')::bigint, 0) <> 0
       AND EXISTS (
         SELECT 1
           FROM unnest(ARRAY[v_raw_rate_unit, v_chem->>'unit']) AS raw_unit
          WHERE translate(lower(COALESCE(raw_unit, '')),
                          chr(160) || chr(8239) || chr(8203) || chr(8204) || chr(8205) || chr(65279),
                          '  ') ~ '[^a-z0-9 ./-]'
       ) THEN
      SELECT p.product_name INTO v_product_name
        FROM products p WHERE p.id = (v_chem->>'product_id')::uuid;
      RAISE EXCEPTION
        'CHEM_UNIT_UNSUPPORTED_CHARACTER: % has a unit containing a character this system cannot read ("%" against "%"). That is usually a copy-and-paste from a spreadsheet or a web page carrying a lookalike letter or symbol. Re-type both the rate unit and the stock Unit using plain letters.',
        COALESCE(v_product_name, 'This product'), v_raw_rate_unit, COALESCE(v_chem->>'unit', '');
    END IF;

    -- STRUCTURAL BACKSTOP: A PRICED LINE MUST NAME A UNIT THIS SYSTEM KNOWS.
    --
    -- This exists because the gate found a FOURTH separator bypass -- 'oz<U+2215>cwt', a
    -- Unicode DIVISION SLASH -- and patching one more character would have been the fifth
    -- round of the same losing game. The denominator canon preserves ASCII '/' and folds
    -- every other punctuation mark to a space, so a slash homoglyph became 'oz cwt': no '/'
    -- and no whole-word 'per' survived, the denominator rule saw nothing, and a
    -- PER-HUNDREDWEIGHT rate would then be billed as per-acre.
    --
    -- Enumerating slash lookalikes loses the same way the fluid-ounce list lost four times.
    -- What actually distinguishes 'oz cwt' from a legitimate 'fl oz' is not the character
    -- between the words -- it is that 'oz cwt' IS NOT A UNIT. So the rule asks that instead.
    -- Whatever remains after the per-acre suffix is stripped must be a unit the system
    -- recognises: either normalize_rate_unit maps it to a canonical unit, or it is a spelling
    -- carried in the live unit_conversions table. A denominator smuggled in behind ANY
    -- separator, present or future, leaves a residue that is not a unit -- and is refused.
    --
    -- Verified read-only on live PostgreSQL 17.6: all 12 spellings in unit_conversions match
    -- under this fold, including 'fl. oz' -> 'fl oz' and 'dry oz'; 'ton', 'kg', 'l' and 'ml'
    -- are covered by the canonical-output arm even though the conversions table has no row
    -- for them; and 'oz cwt', 'cwt', 'oz bu' and 'bu' do not match, which is the point.
    --
    -- Gated on PRICE, following Mason's 2026-08-24 rule: refuse only where a customer's money
    -- is at stake. An unrecognised unit on a line that bills nothing cannot bill wrongly. The
    -- known consequence, recorded rather than buried: a cost-only line can still carry an
    -- unrecognised rate unit and misstate MARGIN -- the same accepted residual as the
    -- zero-quantity and unverifiable-quantity rules, following from the same decision. Live
    -- JOB-2026-0001 carries rate_unit '32' with price 0 and is exempt for exactly that
    -- reason; T3 and T47 pin that it still saves.
    -- The '' arm below is NOT an exemption -- round 26 (P1, 2026-08-25). It used to be:
    -- `v_base_folded <> '' AND ...` skipped this whole check when the fold left nothing,
    -- reading an empty fold as "the blank-unit rule's territory". That was true only for a
    -- unit that was blank BEFORE folding. A punctuation-only unit -- rate_unit '.' against
    -- stock '.' -- is nonblank raw (so CHEM_UNIT_UNSPECIFIED passed it), folds to '' (so
    -- this check skipped it), survives the unsupported-character probe (periods are
    -- allowed), and the two sides then compare EQUAL -- a priced line whose unit names no
    -- measurement saved, and job completion cannot convert what it deducts. A nonblank
    -- base that folds to nothing IS the strongest form of "not a unit the system
    -- recognises", so it now takes this refusal; a raw-blank base still belongs to the
    -- blank-unit rule and its deliberate zero-quantity/customer-supplied exemptions.
    IF COALESCE(NULLIF(v_chem->>'price_per_unit_cents', '')::bigint, 0) <> 0 THEN
      v_base_folded := btrim(regexp_replace(lower(COALESCE(v_rate_base, '')), '[^a-z0-9]+', ' ', 'g'));
      IF (v_base_folded = '' AND btrim(COALESCE(v_rate_base, '')) <> '')
         OR (v_base_folded <> ''
             AND normalize_rate_unit(v_base_folded) NOT IN
                 ('oz', 'pt', 'qt', 'gal', 'lb', 'ton', 'g', 'kg', 'l', 'ml')
             AND NOT EXISTS (
                   SELECT 1 FROM unit_conversions uc
                    WHERE btrim(regexp_replace(lower(COALESCE(uc.unit, '')), '[^a-z0-9]+', ' ', 'g'))
                          = v_base_folded))
      THEN
        SELECT p.product_name INTO v_product_name
          FROM products p WHERE p.id = (v_chem->>'product_id')::uuid;
        RAISE EXCEPTION
          'CHEM_RATE_UNIT_UNRECOGNIZED: % has a rate unit of "%", which does not name a unit this system recognises, so the amount to bill cannot be derived from it. Re-enter the rate using one of the units on the product.',
          COALESCE(v_product_name, 'This product'), v_raw_rate_unit;
      END IF;
    END IF;

    -- A STOCK UNIT MUST NAME A QUANTITY, NOT A RATE -- round 25 (HIGH, gpt-5.6-sol,
    -- 2026-08-24), and it is the denominator rule's missing half.
    --
    -- Every denominator rule in this file, through five rounds of hardening, examined
    -- `rate_unit` and nothing else. The stock `unit` was handed straight to
    -- normalize_rate_unit, whose FIRST action is to strip a trailing per-acre suffix -- so a
    -- caller-supplied stock unit of 'oz/ac' quietly became 'oz', matched a rate side that
    -- also reduced to 'oz', passed the quantity check, and derived authoritative money from
    -- a line whose stored unit is a RATE. The two sides were being held to different rules,
    -- which is the same asymmetry round 19 found in the fluid-ounce test and the same shape
    -- the file has now been caught in more than once.
    --
    -- The stock unit answers "how many of what", and 'oz/ac' is not a what -- it is a rate.
    -- On the rate side '/ac' is legitimate and gets stripped; here ANY denominator, per-acre
    -- included, is refused. The two rules differ because the two fields mean different
    -- things, and that difference is the reason this could not be fixed by reusing the rate
    -- rule verbatim.
    --
    -- Same canon as the rate probe -- fold everything that is not a letter, a digit or '/'
    -- to a space, keeping '/' because here too it is the marker rather than a separator --
    -- so the two rules cannot drift into recognising different spellings.
    --
    -- Gated on PRICE per Mason's 2026-08-24 rule, and the live blast radius is ZERO: read
    -- read-only 2026-08-24, every stock unit in the catalogue and on every job_chemicals row
    -- is a bare unit (Gal, Pt, oz, Dry oz, Lb, Qt, MG, Unit, Ea), and not one carries a
    -- slash or a 'per'.
    IF COALESCE(NULLIF(v_chem->>'price_per_unit_cents', '')::bigint, 0) <> 0 THEN
      v_stock_canon := btrim(regexp_replace(lower(COALESCE(v_chem->>'unit', '')),
                                            '[^a-z0-9/]+', ' ', 'g'));
      IF v_stock_canon <> ''
         AND (position('/' IN v_stock_canon) > 0
              OR v_stock_canon ~ '(^| )per( |$)') THEN
        SELECT p.product_name INTO v_product_name
          FROM products p WHERE p.id = (v_chem->>'product_id')::uuid;
        RAISE EXCEPTION
          'CHEM_STOCK_UNIT_IS_A_RATE: % carries a stock Unit of "%", which is measured per something. The Unit says what the quantity counts and what the price is quoted per, so it has to name a plain unit -- put the per-acre part in the rate unit instead.',
          COALESCE(v_product_name, 'This product'), COALESCE(v_chem->>'unit', '');
      END IF;
    END IF;

    -- EQUAL UNITS ARE NOT A FREE PASS FOR THE QUANTITY. This used to be a bare
    -- `CONTINUE WHEN v_qty_unit = v_price_unit`, and the gate found the money hole that left
    -- open (HIGH, gpt-5.6-sol, 2026-08-24): matching units proved the two sides were counted
    -- in the SAME unit, and nothing at all about HOW MANY. A hand-built call sending 10 acres
    -- at 2 oz/ac with quantity 200 oz passed -- both sides 'oz' -- and the derived totals then
    -- authoritatively stored 20,000 cents instead of 2,000. The caller controlled the money
    -- directly, on the exact path this migration exists to close.
    --
    -- The rule already existed for the mismatched branch below, which refuses when the
    -- quantity is not what rate x acres reads. Applying it only when the units DIFFER was the
    -- inconsistency; the quantity reaches the totals either way.
    --
    -- No converter is called here on purpose. The units are identical, so the carried quantity
    -- IS rate x acres and a conversion would add nothing but a failure mode: an exotic-but-
    -- self-consistent unit the conversion tables do not carry ('cc' against 'cc') would size
    -- NULL and start REFUSING a line that is perfectly well formed, and one refused line
    -- blocks the whole job save. Same tolerance as the mismatched branch: quantity is stored
    -- through fmt4, so the slack is EXACTLY that storage precision and nothing more.
    --
    -- The tolerance is ABSOLUTE, and it used to be RELATIVE -- GREATEST(0.0001, |expected| *
    -- 1e-6) -- which is a money bug at scale (HIGH, gpt-5.6-sol 2026-08-24). A proportional
    -- slack means the larger the number, the more the guard lets through: at 5,000 acres and
    -- a rate of 1e9 the accepted difference is 5 million units, so at $1 a unit the check
    -- would wave a $5,000,000 discrepancy straight past. Nothing bounds rate, acreage or
    -- quantity, so "one part per million" is not a small quantity here -- it is a percentage
    -- of whatever the caller chose.
    --
    -- WHAT THE TOLERANCE IS NOW, after rounds 23 and 24 and stated once here so the block
    -- below is read against the current rule and not an earlier one: GREATEST(0.0001,
    -- LEAST(0.00005 * acres, 0.1)). Every term earns its place -- 0.0001 is the quantity's
    -- own storage precision, 0.00005 * acres is the error a 4-decimal RATE introduces when
    -- the operator drives the line by total instead of by rate, and the 0.1 ceiling is what
    -- stops that second term from being sized by caller-supplied acreage. No term scales
    -- with the number under test, and no term is unbounded.
    IF v_qty_unit = v_price_unit THEN
      v_rate := NULLIF(v_chem->>'rate_per_acre','')::numeric;
      IF v_rate IS NOT NULL AND v_rate > 0 AND v_rate < 'Infinity'::numeric
         AND v_acres > 0 AND v_acres < 'Infinity'::numeric THEN
        -- THE TOLERANCE MODELS THE RATE'S OWN STORED PRECISION, and round 23 is why.
        --
        -- The app supports TWO calculation directions and does not tell the server which one
        -- the operator used for THIS check (chemCalculator.applyChemEdit tracks a `driver` of
        -- 'rate' or 'qty'; since F06 the payload sends it and the row stores it, but this
        -- check deliberately does not read it -- see the driver note at the top of the
        -- loop). Entering a RATE derives the
        -- quantity; entering a QUANTITY derives the rate as fmt4(quantity / acres) and HOLDS
        -- the typed total. The second direction cannot reproduce quantity = rate x acres,
        -- because the rate it stores has been rounded to four decimals.
        --
        -- The gate's example is an ordinary job, not an attack: 178.31 acres, operator types
        -- quantity 10, the UI stores rate 0.0561, and 0.0561 x 178.31 = 10.003191. A flat
        -- 0.0001 refuses it -- and refusing one line rolls back the WHOLE job save. That is
        -- the round-7 defect again, reached by tightening rather than by loosening, which is
        -- exactly the failure mode T51 was written to watch for and did not cover.
        --
        -- So the slack is the error the rate's own rounding can introduce and nothing more:
        -- a rate stored to 4 dp can be wrong by up to 0.00005, which over v_acres acres is
        -- 0.00005 * v_acres.
        --
        -- AND IT IS CAPPED, because round 24 caught me repeating round 18's mistake in a new
        -- shape (HIGH, gpt-5.6-sol, 2026-08-24). The round-23 message claimed acreage is
        -- "physically bounded by the field". THE SERVER DOES NOT KNOW THAT. Acreage is summed
        -- out of p_fields, which the caller writes, so an uncapped 0.00005 * v_acres is a
        -- caller-sized allowance exactly like the relative term round 18 deleted -- it just
        -- reads a different number out of the same payload. The gate's arithmetic: 1e12 acres
        -- at a rate of 1e-9 expects 1,000 units and opens a slack of 50,000,000, so a
        -- submitted quantity of 50,001,000 passes and bills every one of them.
        --
        -- LEAST(..., 0.1) is that ceiling, and a tenth of a unit is not a guess. The largest
        -- job in the live data covers 178.31 acres and needs 0.0089; the cap does not begin
        -- to bind until 2,000 acres, more than ten times the largest job ever recorded here.
        -- It is also the WHOLE exposure of this exit: whatever the caller claims its acreage
        -- to be, no quantity further than 0.1 from rate x acres is accepted.
        --
        -- A job past the knee is not stuck, and the message now says how: enter the RATE
        -- instead of the total. That is the other direction, where the app derives the
        -- quantity as fmt4(rate x acres) and lands within 0.00005 of it at ANY acreage.
        CONTINUE WHEN abs(v_qty - (v_rate * v_acres))
                      <= GREATEST(0.0001::numeric,
                                  LEAST(0.00005::numeric * v_acres, 0.1::numeric));
        SELECT p.product_name INTO v_product_name
          FROM products p WHERE p.id = (v_chem->>'product_id')::uuid;
        RAISE EXCEPTION
          'CHEM_QUANTITY_NOT_DERIVED: % is quoted at % per acre over % acres, which is %, but the line carries a quantity of %. The amount billed comes from the quantity, so these must agree. Re-enter the rate per acre and let the total fill itself in, or correct the quantity.',
          COALESCE(v_product_name, 'This product'), v_rate, v_acres, v_rate * v_acres, v_qty;
      END IF;
      -- ROUND 17 closed what round 15 left open here, on Mason's decision of 2026-08-24.
      --
      -- The gap mattered more than round 15 admitted: with no usable rate there is nothing to
      -- derive from, and a hand-built call chooses its own payload -- so it could defeat the
      -- whole check by simply OMITTING the rate and naming any quantity it liked. A guard a
      -- caller can switch off is not a guard.
      --
      -- Mason's rule is to refuse only where a customer's money is at stake, so the refusal
      -- is conditioned on the line carrying a PRICE. A line with no price bills the customer
      -- nothing, so an unverifiable quantity on it cannot over-charge anyone; its cost can
      -- still misstate margin, which is the same accepted residual recorded at the
      -- zero-quantity exit above.
      IF COALESCE(NULLIF(v_chem->>'price_per_unit_cents', '')::bigint, 0) <> 0 THEN
        SELECT p.product_name INTO v_product_name
          FROM products p WHERE p.id = (v_chem->>'product_id')::uuid;
        RAISE EXCEPTION
          'CHEM_QUANTITY_UNVERIFIABLE: % is priced per unit and carries a quantity of %, but without both a rate per acre and field acreage there is nothing to check that quantity against, and the invoice bills it. Enter the rate per acre and the acres treated, or clear the price.',
          COALESCE(v_product_name, 'This product'), v_qty;
      END IF;
      CONTINUE;
    END IF;

    -- PROOF OF SAFETY, and the only one: the quantity is what rate x acres reads once
    -- carried into the unit the price is quoted in. Without a usable rate and acreage
    -- nothing is proven, so the row is refused rather than escaping.
    v_rate := NULLIF(v_chem->>'rate_per_acre','')::numeric;
    -- EVERY operand is range-checked for FINITENESS, not merely for NULL or NaN. This
    -- closes the bypass Codex found (P1, round 3): with a single field carrying
    -- acres_to_treat = 'NaN', the old test `v_acres > 0` PASSED, because PostgreSQL
    -- orders numeric NaN above every other value. v_carried then came back NaN, and the
    -- tolerance line compared NaN <= GREATEST(0.0001, NaN) -- that is, NaN <= NaN, which
    -- is TRUE, since NaN is equal to itself. A mismatched line was therefore waved
    -- through AND the NaN acreage stored. A `< 'Infinity'` bound excludes NaN and
    -- Infinity in one test; a NaN test alone would still admit Infinity.
    IF v_rate IS NOT NULL AND v_rate > 0 AND v_rate < 'Infinity'::numeric
       AND v_acres > 0 AND v_acres < 'Infinity'::numeric THEN
      v_carried := field_app_priced_quantity(v_rate * v_acres, v_qty_unit, v_price_unit, v_form);
      -- quantity is stored through fmt4, so the slack is exactly that storage precision.
      -- v_carried is bounded for the same reason as its inputs: the helper can return a
      -- non-finite value, and a NaN tolerance compares TRUE against a NaN difference.
      IF v_carried IS NOT NULL
         AND v_carried > '-Infinity'::numeric
         AND v_carried < 'Infinity'::numeric
         AND abs(v_qty - v_carried)
             <= GREATEST(
                  0.0001::numeric,
                  -- The same rate-rounding slack as the equal-units branch, CARRIED THROUGH
                  -- THE CONVERTER because here the quantity lives in a different unit from
                  -- the rate. Converting 0.00005 * acres gives the error in the unit actually
                  -- being compared -- the unconverted figure would be far too generous in one
                  -- direction (oz -> gal divides by 128) and too tight in the other.
                  --
                  -- AND THE SAME ABSOLUTE CEILING, converted the same way, so the round-24
                  -- hole is closed on BOTH branches. Capping only the equal-units exit would
                  -- have left the identical caller-sized allowance one line further down: a
                  -- 1e12-acre payload whose units merely happen to differ. Converting the cap
                  -- rather than applying a flat 0.1 keeps it the SAME PHYSICAL AMOUNT on both
                  -- sides -- 0.1 gal is 12.8 oz, and the money exposure is what must match,
                  -- not the digits.
                  --
                  -- Both terms fall back to the flat 0.0001 if the converter cannot size
                  -- them, which is the strict reading, not the lax one; and LEAST of a real
                  -- conversion against that fallback is still 0.0001, so an unconvertible
                  -- cap tightens this exit rather than widening it.
                  LEAST(
                    COALESCE(
                      field_app_priced_quantity(0.00005::numeric * v_acres,
                                                v_qty_unit, v_price_unit, v_form),
                      0.0001::numeric),
                    COALESCE(
                      field_app_priced_quantity(0.1::numeric,
                                                v_qty_unit, v_price_unit, v_form),
                      0.0001::numeric))) THEN
        CONTINUE;
      END IF;
    END IF;

    -- The remedy text must not teach a quieter version of the same bug. An earlier draft
    -- said only "Set Unit to <qty_unit>" -- but changing the unit while LEAVING the
    -- per-pound cost and price in place applies a per-pound price per ounce: a 16x
    -- UNDER-bill that also silences this guard, because the units then agree. Both
    -- branches now say explicitly which numbers must be re-entered.
    RAISE EXCEPTION
      'CHEM_UNIT_MISMATCH: % is measured in % but its cost and price are quoted per %. Either set Unit to % AND re-enter the cost and price per %, or change the rate unit to %/ac AND re-enter the rate. Changing one without the other bills the wrong amount.',
      COALESCE(v_product_name, 'This product'), v_qty_unit, v_price_unit, v_qty_unit, v_qty_unit, v_price_unit;
  END LOOP;

  -- ==========================================================================
  -- (3) DERIVED MONEY TOTALS. The caller's total_cost_cents / total_price_cents are
  -- ignored outright. safe_cents_qty is an EXACT numeric multiply with ROUND half away
  -- from zero, applied PER LINE and then summed. customer_supplied product is applied
  -- but not billed, contributing 0.
  --
  -- THE PAGE AND THIS DO NOT AGREE TO THE CENT, and an earlier draft of this comment
  -- wrongly said they did. On `main`, JobDetail.tsx computes its displayed totals as
  -- Math.round(parseFloat(qty) * parseInt(cents)) -- IEEE-754 binary multiply, and
  -- Math.round is half-UP, not half-away-from-zero. Two divergences follow: float
  -- representation error (25c x 0.58 displays 14c, exact arithmetic gives 15c) and
  -- negative half-cents. From here on the SERVER value is the authoritative one and is
  -- what transfer_job_to_invoice bills, so the money is right -- but until PR #436 lands
  -- the exact-cents client path, the operator can see a figure one cent off what is
  -- stored. Per-line-then-sum ordering DOES match the page; only the arithmetic base
  -- differs. This is the second reason PR #436 is an ordering prerequisite.
  -- ==========================================================================
  SELECT
    COALESCE(SUM(
      CASE WHEN COALESCE((c->>'customer_supplied')::boolean, false) THEN 0
           ELSE safe_cents_qty(
                  COALESCE(NULLIF(c->>'cost_per_unit_cents','')::bigint, 0),
                  COALESCE(NULLIF(c->>'quantity','')::numeric, 0))
      END), 0)::bigint,
    COALESCE(SUM(
      CASE WHEN COALESCE((c->>'customer_supplied')::boolean, false) THEN 0
           ELSE safe_cents_qty(
                  COALESCE(NULLIF(c->>'price_per_unit_cents','')::bigint, 0),
                  COALESCE(NULLIF(c->>'quantity','')::numeric, 0))
      END), 0)::bigint
    INTO v_total_cost_cents, v_total_price_cents
    FROM jsonb_array_elements(COALESCE(p_chemicals, '[]'::jsonb)) c;

  IF v_is_new THEN
    INSERT INTO jobs (
      job_number, customer_id, status, job_date, scheduled_time,
      applicator_id, vehicle_id, recipe_id, application_service_id,
      notes, tags, batch_id, season,
      total_acres, total_cost_cents, total_price_cents,
      call_date, date_proposed, time_proposed, schedule_date, date_expires,
      consultant_id, loader_comment, additional_info, internal_memo,
      created_by, updated_by
    ) VALUES (
      next_job_number(),
      (p_job_payload->>'customer_id')::uuid,
      COALESCE(p_job_payload->>'status', 'scheduled'),
      v_job_date,
      CASE WHEN p_job_payload->>'scheduled_time' IS NOT NULL
        THEN (p_job_payload->>'scheduled_time')::time ELSE NULL END,
      CASE WHEN p_job_payload->>'applicator_id' IS NOT NULL AND p_job_payload->>'applicator_id' != ''
        THEN (p_job_payload->>'applicator_id')::uuid ELSE NULL END,
      CASE WHEN p_job_payload->>'vehicle_id' IS NOT NULL AND p_job_payload->>'vehicle_id' != ''
        THEN (p_job_payload->>'vehicle_id')::uuid ELSE NULL END,
      CASE WHEN p_job_payload->>'recipe_id' IS NOT NULL AND p_job_payload->>'recipe_id' != ''
        THEN (p_job_payload->>'recipe_id')::uuid ELSE NULL END,
      CASE WHEN p_job_payload->>'application_service_id' IS NOT NULL AND p_job_payload->>'application_service_id' != ''
        THEN (p_job_payload->>'application_service_id')::uuid ELSE NULL END,
      p_job_payload->>'notes',
      CASE WHEN p_job_payload->'tags' IS NOT NULL
        THEN ARRAY(SELECT jsonb_array_elements_text(p_job_payload->'tags'))
        ELSE NULL END,
      p_job_payload->>'batch_id',
      v_season,
      -- DERIVED, not taken from the caller -- round 24, and the reason is the same one that
      -- makes the totals derived. The caller used to set `total_acres` independently of the
      -- field rows it sent, so a payload could claim a ten-acre job while sending zero
      -- billable acreage: the header read as real work, every per-acre check saw nothing to
      -- expect, and a priced line saved billing nothing. v_acres is the SUM OF THE FIELDS
      -- BEING SAVED, which is exactly what the page computes (sumAcres over acres_to_treat)
      -- and what every check above already reasons about. Live agreement verified read-only
      -- on 2026-08-24: all four jobs carry total_acres equal to their summed field acreage to
      -- the hundredth, so this changes no existing row and no ordinary save.
      v_acres,
      -- DERIVED, not taken from the caller.
      v_total_cost_cents,
      v_total_price_cents,
      NULLIF(p_job_payload->>'call_date','')::date,
      NULLIF(p_job_payload->>'date_proposed','')::date,
      NULLIF(p_job_payload->>'time_proposed','')::time,
      NULLIF(p_job_payload->>'schedule_date','')::date,
      NULLIF(p_job_payload->>'date_expires','')::date,
      CASE WHEN p_job_payload->>'consultant_id' IS NOT NULL AND p_job_payload->>'consultant_id' != ''
        THEN (p_job_payload->>'consultant_id')::uuid ELSE NULL END,
      p_job_payload->>'loader_comment',
      p_job_payload->>'additional_info',
      p_job_payload->>'internal_memo',
      p_performed_by,
      v_actor
    )
    RETURNING id INTO v_job_id;
  ELSE
    SELECT id INTO v_job_id FROM jobs WHERE id = p_job_id FOR UPDATE;
    IF v_job_id IS NULL THEN
      RAISE EXCEPTION 'Job not found: %', p_job_id;
    END IF;

    UPDATE jobs SET
      customer_id = (p_job_payload->>'customer_id')::uuid,
      job_date = v_job_date,
      scheduled_time = CASE WHEN p_job_payload->>'scheduled_time' IS NOT NULL
        THEN (p_job_payload->>'scheduled_time')::time ELSE NULL END,
      applicator_id = CASE WHEN p_job_payload->>'applicator_id' IS NOT NULL AND p_job_payload->>'applicator_id' != ''
        THEN (p_job_payload->>'applicator_id')::uuid ELSE NULL END,
      vehicle_id = CASE WHEN p_job_payload->>'vehicle_id' IS NOT NULL AND p_job_payload->>'vehicle_id' != ''
        THEN (p_job_payload->>'vehicle_id')::uuid ELSE NULL END,
      recipe_id = CASE WHEN p_job_payload->>'recipe_id' IS NOT NULL AND p_job_payload->>'recipe_id' != ''
        THEN (p_job_payload->>'recipe_id')::uuid ELSE NULL END,
      -- U3 (Codex R3 P2): three-way — key ABSENT (stale/cached client on the old
      -- payload shape) preserves the saved service; key present-but-empty is an
      -- explicit clear; a uuid sets it. Prevents an old client's ordinary save
      -- from silently wiping a billing-impacting field.
      application_service_id = CASE
        WHEN NOT (p_job_payload ? 'application_service_id') THEN application_service_id
        WHEN p_job_payload->>'application_service_id' IS NOT NULL AND p_job_payload->>'application_service_id' != ''
          THEN (p_job_payload->>'application_service_id')::uuid
        ELSE NULL END,
      notes = p_job_payload->>'notes',
      tags = CASE WHEN p_job_payload->'tags' IS NOT NULL
        THEN ARRAY(SELECT jsonb_array_elements_text(p_job_payload->'tags'))
        ELSE NULL END,
      batch_id = p_job_payload->>'batch_id',
      season = v_season,
      -- DERIVED on the UPDATE path too, for the same reason as the INSERT above. Deriving it
      -- on one path only would leave the whole gap open on the other -- an EDIT is how a job
      -- would most plausibly acquire a header acreage its fields do not support.
      total_acres = v_acres,
      -- DERIVED, not taken from the caller.
      total_cost_cents = v_total_cost_cents,
      total_price_cents = v_total_price_cents,
      call_date = NULLIF(p_job_payload->>'call_date','')::date,
      date_proposed = NULLIF(p_job_payload->>'date_proposed','')::date,
      time_proposed = NULLIF(p_job_payload->>'time_proposed','')::time,
      schedule_date = NULLIF(p_job_payload->>'schedule_date','')::date,
      date_expires = NULLIF(p_job_payload->>'date_expires','')::date,
      consultant_id = CASE WHEN p_job_payload->>'consultant_id' IS NOT NULL AND p_job_payload->>'consultant_id' != ''
        THEN (p_job_payload->>'consultant_id')::uuid ELSE NULL END,
      loader_comment = p_job_payload->>'loader_comment',
      additional_info = p_job_payload->>'additional_info',
      internal_memo = p_job_payload->>'internal_memo',
      updated_by = v_actor
    WHERE id = v_job_id;
  END IF;

  -- Replace fields (now incl. agronomy: planted_acres, crop, strip, pests)
  DELETE FROM job_fields WHERE job_id = v_job_id;
  FOR v_field IN SELECT * FROM jsonb_array_elements(p_fields) LOOP
    INSERT INTO job_fields (job_id, field_id, acres_to_treat, planted_acres, crop, strip, pests, sort_order)
    VALUES (
      v_job_id,
      (v_field->>'field_id')::uuid,
      COALESCE(NULLIF(v_field->>'acres_to_treat','')::numeric, 0),
      NULLIF(v_field->>'planted_acres','')::numeric,
      v_field->>'crop',
      v_field->>'strip',
      v_field->>'pests',
      COALESCE((v_field->>'sort_order')::integer, 0)
    );
  END LOOP;

  -- Replace per-field customer shares. Each field's shares must total 100%
  -- (mirrors the field-app split invariant so section #26 can split cleanly).
  -- A share whose field_id is NOT one of the job's fields (a stale defaults
  -- response or a hand-built payload) is REJECTED — otherwise the Jobs list /
  -- the #26 split would surface a customer/field that is not on the job (Codex P2).
  DELETE FROM job_field_shares WHERE job_id = v_job_id;
  IF p_job_payload->'field_shares' IS NOT NULL THEN
    -- Reject any share pointing at a field not in p_fields.
    IF EXISTS (
      SELECT 1
        FROM jsonb_array_elements(p_job_payload->'field_shares') s
       WHERE (s->>'field_id')::uuid NOT IN (
         SELECT (f->>'field_id')::uuid FROM jsonb_array_elements(p_fields) f
       )
    ) THEN
      RAISE EXCEPTION 'SHARE_FIELD_NOT_ON_JOB';
    END IF;

    -- Validate: per field, the sum of split_pct == 100 (within rounding).
    FOR v_field_id IN
      SELECT DISTINCT (s->>'field_id')::uuid
      FROM jsonb_array_elements(p_job_payload->'field_shares') s
    LOOP
      SELECT COALESCE(SUM((s->>'split_pct')::numeric), 0)
        INTO v_share_total
        FROM jsonb_array_elements(p_job_payload->'field_shares') s
       WHERE (s->>'field_id')::uuid = v_field_id;
      IF ROUND(v_share_total, 2) <> 100 THEN
        RAISE EXCEPTION 'SHARE_NOT_100' USING DETAIL = 'Field shares must total 100%; got ' || v_share_total;
      END IF;
    END LOOP;

    FOR v_share IN SELECT * FROM jsonb_array_elements(p_job_payload->'field_shares') LOOP
      INSERT INTO job_field_shares (job_id, field_id, customer_id, split_pct, is_primary)
      VALUES (
        v_job_id,
        (v_share->>'field_id')::uuid,
        (v_share->>'customer_id')::uuid,
        (v_share->>'split_pct')::numeric,
        COALESCE((v_share->>'is_primary')::boolean, false)
      );
    END LOOP;
  END IF;

  -- Replace chemicals (now incl. extras: diluent_rate, rei_hours, phi_days,
  -- warehouse, vendor)
  DELETE FROM job_chemicals WHERE job_id = v_job_id;
  FOR v_chem IN SELECT * FROM jsonb_array_elements(p_chemicals) LOOP
    INSERT INTO job_chemicals (
      job_id, product_id, quantity, unit, rate_per_acre, rate_unit,
      cost_per_unit_cents, price_per_unit_cents,
      diluent_rate, rei_hours, phi_days, warehouse, vendor, customer_supplied,
      source_vendor_id, sort_order, driver
    )
    VALUES (
      v_job_id,
      (v_chem->>'product_id')::uuid,
      COALESCE((v_chem->>'quantity')::numeric, 0),
      v_chem->>'unit',
      (v_chem->>'rate_per_acre')::numeric,
      v_chem->>'rate_unit',
      COALESCE((v_chem->>'cost_per_unit_cents')::bigint, 0),
      COALESCE((v_chem->>'price_per_unit_cents')::bigint, 0),
      NULLIF(v_chem->>'diluent_rate','')::numeric,
      NULLIF(v_chem->>'rei_hours','')::integer,
      NULLIF(v_chem->>'phi_days','')::integer,
      v_chem->>'warehouse',
      v_chem->>'vendor',
      -- U4<<< customer-supplied product: applied but not drawn/deducted/billed. (#53/#54)
      COALESCE((v_chem->>'customer_supplied')::boolean, false),
      NULLIF(v_chem->>'source_vendor_id', '')::uuid,
      -- >>>U4
      COALESCE((v_chem->>'sort_order')::integer, 0),
      -- F06: validated at the top of the invariant loop (NULL, 'rate' or 'qty'; '' folds
      -- to NULL). The table CHECK job_chemicals_driver_chk is the second line of defence.
      NULLIF(v_chem->>'driver', '')
    );
  END LOOP;

  v_result := jsonb_build_object('success', true, 'job_id', v_job_id, 'is_new', v_is_new);

  -- The receipt MUST carry the binding columns, or the next replay of this very key
  -- hits check_idempotency_intent's deployment bridge -- an unbound receipt whose intent
  -- cannot be reconstructed fails closed with IDEMPOTENCY_INTENT_MISMATCH -- and a
  -- legitimate retry would be refused. Writing the row and then binding it mirrors
  -- 20260819232000 exactly. IDEMPOTENCY_RECEIPT_MISSING is not decorative: it fires if
  -- the INSERT was swallowed and no row is there to bind, which would otherwise leave a
  -- silently unbindable receipt behind.
  IF p_idempotency_key IS NOT NULL THEN
    INSERT INTO idempotency_keys (idempotency_key, operation, result, expires_at)
    VALUES (p_idempotency_key, 'save_job', v_result, now() + interval '24 hours')
    ON CONFLICT (idempotency_key) DO NOTHING;

    UPDATE idempotency_keys
       SET request_fingerprint = v_fingerprint,
           request_actor_id    = v_actor
     WHERE idempotency_key = p_idempotency_key
       AND operation = 'save_job';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'IDEMPOTENCY_RECEIPT_MISSING';
    END IF;
  END IF;

  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public._save_job_cost_step2_batch_impl(uuid,jsonb,jsonb,jsonb,uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.save_job(
  p_job_id uuid, p_job_payload jsonb, p_fields jsonb, p_chemicals jsonb,
  p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_chemicals jsonb := p_chemicals;
  v_source_payload jsonb;
  v_line jsonb;
  v_completed boolean := false;
  v_result jsonb;
  v_before jsonb;
  v_expected jsonb := p_job_payload -> 'expected_version';
  v_replay boolean := false;
  v_current jsonb;
  v_stock_path text;
  v_source_vendor_id uuid;
  v_active_vendor boolean;
  v_customer_source boolean := false;
  v_existing_vendor_ids uuid[] := '{}';
BEGIN
  IF auth.uid() IS NULL OR p_performed_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH: p_performed_by must match auth.uid()' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active = true
       AND (role = 'admin' OR (role = 'sales_rep' AND NOT coalesce('jobs' = ANY (denied_pages), false)))) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  IF p_job_id IS NULL OR jsonb_typeof(v_expected) = 'null' THEN v_expected := NULL; END IF;
  IF v_expected IS NOT NULL AND (jsonb_typeof(v_expected) <> 'object'
       OR jsonb_typeof(v_expected -> 'core') IS DISTINCT FROM 'string'
       OR CASE WHEN jsonb_typeof(v_expected -> 'dispatches') = 'array'
               THEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_expected -> 'dispatches') e WHERE jsonb_typeof(e) <> 'string')
               ELSE true END) THEN
    RAISE EXCEPTION 'EXPECTED_VERSION_INVALID: expected_version must be what job_edit_version returned' USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_typeof(p_chemicals) = 'array' THEN
    SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(t.e -> 'rate_unit') = 'string'
      THEN jsonb_set(t.e, '{rate_unit}', to_jsonb(public.unit_fold_invisible(t.e ->> 'rate_unit'))) ELSE t.e END ORDER BY t.o), '[]'::jsonb)
      INTO v_chemicals FROM jsonb_array_elements(p_chemicals) WITH ORDINALITY AS t(e, o);
  END IF;
  IF p_idempotency_key IS NOT NULL AND btrim(p_idempotency_key) <> '' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('crx:idempotency:' || p_idempotency_key, 0));
    PERFORM 1 FROM public.idempotency_keys WHERE idempotency_key = p_idempotency_key AND operation = 'save_job'
      AND (expires_at IS NULL OR expires_at >= now()) FOR SHARE;
    v_replay := FOUND;
  END IF;
  IF p_job_id IS NOT NULL THEN
    SELECT j.status = 'completed', j.stock_path INTO v_completed, v_stock_path
      FROM public.jobs j WHERE j.id = p_job_id FOR UPDATE;
    SELECT COALESCE(array_agg(DISTINCT jc.source_vendor_id ORDER BY jc.source_vendor_id), '{}')
      INTO v_existing_vendor_ids FROM public.job_chemicals jc
     WHERE jc.job_id = p_job_id AND jc.source_vendor_id IS NOT NULL;
  ELSE
    -- Holds the setting row shared through insertion, so the save and its BEFORE INSERT trigger
    -- choose the same stock path even when the release switch is changing.
    v_stock_path := public._field_batch_stock_path();
  END IF;
  -- A new-job retry belongs to the path chosen by the original insert, even if the
  -- release switch has since changed. Resolve that path from the committed receipt's
  -- job row so a batch receipt continues through the same fingerprinting writer.
  IF v_replay AND p_job_id IS NULL THEN
    SELECT j.stock_path INTO v_stock_path
      FROM public.idempotency_keys k
      JOIN public.jobs j ON j.id = NULLIF(k.result->>'job_id', '')::uuid
     WHERE k.idempotency_key = p_idempotency_key
       AND k.operation = 'save_job'
       AND (k.expires_at IS NULL OR k.expires_at >= now());
    IF NOT FOUND THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
  END IF;
  PERFORM 1 FROM public.profiles WHERE id = auth.uid() AND is_active = true
    AND (role = 'admin' OR (role = 'sales_rep' AND NOT coalesce('jobs' = ANY (denied_pages), false))) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;

  IF v_stock_path = 'batch' THEN
    IF NOT v_replay THEN
      IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: batch save_job requires p_idempotency_key' USING ERRCODE = '22023';
      END IF;
      IF p_job_payload->'chemicals_source_aware' IS DISTINCT FROM 'true'::jsonb THEN
        RAISE EXCEPTION 'BATCH_SOURCE_AWARE_SAVE_REQUIRED: reload this batch job in the current office screen';
      END IF;
      IF p_job_id IS NOT NULL AND v_expected IS NULL THEN
        RAISE EXCEPTION 'EXPECTED_VERSION_REQUIRED: reload this batch job before saving';
      END IF;
      IF jsonb_typeof(v_chemicals) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'BATCH_CHEMICALS_INVALID'; END IF;
    ELSIF jsonb_typeof(v_chemicals) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'BATCH_CHEMICALS_INVALID';
    END IF;
    v_source_payload := v_chemicals;
    v_chemicals := '[]'::jsonb;
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_source_payload)
    LOOP
      IF jsonb_typeof(v_line) IS DISTINCT FROM 'object' THEN
        v_chemicals := v_chemicals || jsonb_build_array(v_line);
        CONTINUE;
      END IF;
      IF NOT (v_line ? 'source_vendor_id') THEN
        RAISE EXCEPTION 'This screen is out of date. Reload the page. Nothing was saved.' USING ERRCODE = 'P0001';
      END IF;
      v_source_vendor_id := NULLIF(v_line->>'source_vendor_id', '')::uuid;
      IF v_source_vendor_id IS NOT NULL THEN
        SELECT v.is_customer_source, v.deleted_at IS NULL
          INTO v_customer_source, v_active_vendor
          FROM public.vendors v WHERE v.id = v_source_vendor_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_VENDOR_INACTIVE: choose an active vendor'; END IF;
        IF NOT v_replay AND NOT v_active_vendor AND NOT EXISTS (
          SELECT 1 FROM public.job_chemicals jc WHERE jc.job_id = p_job_id AND jc.source_vendor_id = v_source_vendor_id
        ) THEN
          RAISE EXCEPTION 'FIELD_VENDOR_INACTIVE: choose an active vendor';
        END IF;
      ELSE
        v_customer_source := false;
      END IF;
      v_chemicals := v_chemicals || jsonb_build_array(
        v_line || jsonb_build_object(
          'customer_supplied', v_customer_source,
          'cost_per_unit_cents', CASE WHEN v_customer_source THEN '0'::jsonb ELSE v_line->'cost_per_unit_cents' END,
          'price_per_unit_cents', CASE WHEN v_customer_source THEN '0'::jsonb ELSE v_line->'price_per_unit_cents' END));
    END LOOP;
  ELSIF v_stock_path = 'at_completion' AND NOT v_replay AND jsonb_typeof(v_chemicals) = 'array' THEN
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_chemicals)
    LOOP
      IF jsonb_typeof(v_line) = 'object'
         AND NULLIF(v_line->>'source_vendor_id', '') IS NOT NULL THEN
        RAISE EXCEPTION 'FIELD_VENDOR_OLD_PATH_NOT_ALLOWED: source vendors are only valid on batch jobs';
      END IF;
    END LOOP;
  END IF;

  IF p_job_id IS NOT NULL AND v_expected IS NOT NULL AND NOT v_replay THEN
    PERFORM 1 FROM public.job_location_dispatches d WHERE d.job_id = p_job_id FOR SHARE;
    v_current := public._job_edit_version(p_job_id);
    IF v_current IS NOT NULL AND (
         v_current ->> 'core' IS DISTINCT FROM v_expected ->> 'core'
         OR ARRAY(SELECT jsonb_array_elements_text(v_current -> 'dispatches') ORDER BY 1)
            IS DISTINCT FROM ARRAY(SELECT jsonb_array_elements_text(v_expected -> 'dispatches') ORDER BY 1)) THEN
      RAISE EXCEPTION 'JOB_CHANGED_SINCE_LOADED: This job changed after you opened it. Nothing was saved. Reload the page to see the job as it is now, then make your edits again.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF v_completed THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', jc.product_id, 'quantity', jc.quantity, 'unit', jc.unit,
      'customer_supplied', jc.customer_supplied, 'source_vendor_id', jc.source_vendor_id)), '[]'::jsonb)
      INTO v_before FROM public.job_chemicals jc WHERE jc.job_id = p_job_id;
  END IF;
  IF v_stock_path = 'batch' THEN
    IF p_job_id IS NOT NULL AND cardinality(v_existing_vendor_ids) > 0 THEN
      INSERT INTO public._field_batch_vendor_reuse_scope(transaction_id, job_id, vendor_id)
      SELECT txid_current(), p_job_id, vendor_id FROM unnest(v_existing_vendor_ids) AS vendor_id
      ON CONFLICT DO NOTHING;
    END IF;
    IF public.is_admin() THEN
      v_result := public._save_job_cost_step2_batch_impl(p_job_id, p_job_payload, p_fields, v_chemicals, p_performed_by, p_idempotency_key);
    ELSE
      v_result := public._save_job_cost_step2_batch_impl(p_job_id, p_job_payload, p_fields,
        public._cost_step2_job_chemicals(p_job_id, v_chemicals, v_stock_path), p_performed_by, p_idempotency_key);
    END IF;
    IF p_job_id IS NOT NULL THEN
      DELETE FROM public._field_batch_vendor_reuse_scope
       WHERE transaction_id = txid_current() AND job_id = p_job_id;
    END IF;
  ELSIF public.is_admin() THEN
    v_result := public._save_job_cost_step2_impl(p_job_id, p_job_payload, p_fields, v_chemicals, p_performed_by, p_idempotency_key);
  ELSE
    v_result := public._save_job_cost_step2_impl(p_job_id, p_job_payload, p_fields,
      public._cost_step2_job_chemicals(p_job_id, v_chemicals, v_stock_path), p_performed_by, p_idempotency_key);
  END IF;
  IF v_completed AND EXISTS (
       (SELECT product_id, quantity, unit, customer_supplied, source_vendor_id FROM jsonb_to_recordset(v_before)
         AS b(product_id uuid, quantity numeric, unit text, customer_supplied boolean, source_vendor_id uuid)
        EXCEPT ALL SELECT jc.product_id, jc.quantity, jc.unit, jc.customer_supplied, jc.source_vendor_id
          FROM public.job_chemicals jc WHERE jc.job_id = p_job_id)
       UNION ALL
       (SELECT jc.product_id, jc.quantity, jc.unit, jc.customer_supplied, jc.source_vendor_id
          FROM public.job_chemicals jc WHERE jc.job_id = p_job_id
        EXCEPT ALL SELECT product_id, quantity, unit, customer_supplied, source_vendor_id FROM jsonb_to_recordset(v_before)
          AS b(product_id uuid, quantity numeric, unit text, customer_supplied boolean, source_vendor_id uuid))) THEN
    RAISE EXCEPTION 'JOB_COMPLETED_CHEMICALS_LOCKED: This job is complete, so its chemicals can''t be changed: completion already took them from stock. Nothing was saved.' USING ERRCODE = 'P0001';
  END IF;
  IF v_replay AND jsonb_typeof(v_result) = 'object' THEN v_result := v_result || jsonb_build_object('replayed', true); END IF;
  RETURN v_result;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text) TO authenticated, service_role;

COMMENT ON TABLE public.field_loads IS
  'A confirmed applicator tank load; stock movement is recorded by immutable revision-linked inventory_transactions.';
COMMENT ON TABLE public.field_load_jobs IS
  'Jobs served by a confirmed field load; links remain even when a correction reduces its contents to zero.';
COMMENT ON TABLE public.field_load_revisions IS
  'Append-only full-content snapshots of a field load at confirmation, addition, or correction.';
COMMENT ON TABLE public.field_load_inputs IS
  'Per-revision product inputs and source/location snapshots; originating job IDs are informational and intentionally have no foreign keys.';
COMMENT ON FUNCTION public.get_mixable_jobs() IS
  'Safe picker for office and active applicator users: open batch-path jobs, acres awaiting item 2.2 work entries, latest mix and rig history.';
COMMENT ON FUNCTION public.get_field_load(uuid) IS
  'Safe tablet load reader with current and past mixing revisions; ended-load access is limited to office, confirmer, or applicators in #1650 job scope until invoicing.';
COMMENT ON FUNCTION public.get_job_field_loads(uuid) IS
  'Applicator-safe load revision history for a job in the caller''s #1650 scope; returns mixing and source fields only.';
COMMENT ON FUNCTION public.get_new_job_stock_path() IS
  'Safe new-job stock-path lookup for admins and active sales reps with the jobs page enabled; reads the release switch without locking it.';
COMMENT ON FUNCTION public.get_field_vendor_names(uuid[]) IS
  'Safe vendor name lookup for admins and active sales reps; includes archived state and returns no other vendor columns.';

NOTIFY pgrst, 'reload schema';

DO $postflight$
DECLARE
  v_bad text;
  v_table text;
  v_role text;
  v_privilege text;
BEGIN
  IF (SELECT setting_value FROM public.app_settings WHERE setting_key = 'field_batch_stock_enabled') IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: batch switch is not false after install';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.jobs'::regclass AND attname = 'stock_path' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.job_chemicals'::regclass AND attname = 'source_vendor_id' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.vendors'::regclass AND attname = 'is_customer_source' AND NOT attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.jobs'::regclass AND conname = 'jobs_stock_path_check')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.field_load_inputs'::regclass
                      AND conname = 'field_load_inputs_source_customer_vendor_check')
     OR (SELECT count(*) FROM public.vendors WHERE is_customer_source IS TRUE) <> 1
     OR NOT EXISTS (SELECT 1 FROM public.vendors WHERE is_customer_source IS TRUE AND name = 'Customer' AND deleted_at IS NULL)
     OR NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_class idx ON idx.oid = i.indexrelid
                     WHERE i.indrelid = 'public.vendors'::regclass AND i.indisunique
                       AND idx.relname = 'vendors_one_customer_source_idx' AND i.indpred IS NOT NULL) THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: stock path, source invariant, or protected Customer vendor is missing';
  END IF;
  IF EXISTS (SELECT 1 FROM (VALUES
      ('public.vendors'::regclass, 'vendors_protect_customer_source'),
      ('public.purchase_orders'::regclass, 'trigger_01_refuse_customer_vendor_purchase_order'),
      ('public.vendor_bills'::regclass, 'vendor_bills_refuse_customer_vendor'),
      ('public.job_chemicals'::regclass, 'a0_guard_batch_job_chemical_source'),
      ('public.job_chemicals'::regclass, 'job_chemicals_price_required')) AS expected(relid, trigger_name)
      LEFT JOIN pg_trigger t ON t.tgrelid = expected.relid AND t.tgname = expected.trigger_name
                            AND NOT t.tgisinternal AND t.tgenabled = 'O'
     WHERE t.oid IS NULL) THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: Customer protection, purchasing refusal, source, or price-guard trigger is missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p
       WHERE p.oid = 'public._job_chemical_price_required()'::regprocedure
         AND p.prosecdef AND p.proowner = 'postgres'::regrole
         AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[])
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t
       WHERE t.tgrelid = 'public.job_chemicals'::regclass AND t.tgname = 'job_chemicals_price_required'
         AND NOT t.tgisinternal AND t.tgenabled = 'O'
         AND position('source_vendor_id' IN pg_get_triggerdef(t.oid)) > 0)
     OR NOT EXISTS (SELECT 1 FROM pg_class c
       WHERE c.oid = 'public.job_chemicals_crew'::regclass
         AND c.reloptions @> ARRAY['security_barrier=true']::text[])
     OR NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'public.job_chemicals_crew'::regclass
         AND a.attname = 'source_vendor_id' AND NOT a.attisdropped)
     OR NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'public.job_chemicals_crew'::regclass
         AND a.attname = 'source_label' AND NOT a.attisdropped)
     OR position('source_label' IN COALESCE((SELECT p.prosrc FROM pg_proc p
          WHERE p.oid = 'public._field_load_public_json(uuid)'::regprocedure), '')) = 0
     OR position('source_label' IN COALESCE((SELECT p.prosrc FROM pg_proc p
          WHERE p.oid = 'public.get_mixable_jobs()'::regprocedure), '')) = 0 THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: sourced readers or the source-aware price-guard trigger lost their reviewed shape';
  END IF;
  IF (SELECT count(*) FROM pg_class c WHERE c.oid IN ('public.field_loads'::regclass,
         'public.field_load_jobs'::regclass, 'public.field_load_revisions'::regclass, 'public.field_load_inputs'::regclass)
       AND c.relrowsecurity) <> 4
     OR (SELECT count(*) FROM pg_policy p WHERE p.polrelid IN ('public.field_loads'::regclass,
         'public.field_load_jobs'::regclass, 'public.field_load_revisions'::regclass, 'public.field_load_inputs'::regclass)
       AND p.polcmd = 'r') <> 4 THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: load row security or office reader policies are missing';
  END IF;
  IF EXISTS (SELECT 1 FROM (VALUES
      ('public.field_loads'::regclass, 'field_loads_office_select'),
      ('public.field_load_jobs'::regclass, 'field_load_jobs_office_select'),
      ('public.field_load_revisions'::regclass, 'field_load_revisions_office_select'),
      ('public.field_load_inputs'::regclass, 'field_load_inputs_office_select')) AS expected(relid, policy_name)
      LEFT JOIN pg_policy p ON p.polrelid = expected.relid AND p.polname = expected.policy_name AND p.polcmd = 'r'
     WHERE p.oid IS NULL OR position('denied_pages' IN pg_get_expr(p.polqual, p.polrelid)) = 0
       OR position('jobs' IN pg_get_expr(p.polqual, p.polrelid)) = 0) THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: field-load SELECT policies must deny sales reps without Jobs-page access';
  END IF;
  FOREACH v_table IN ARRAY ARRAY['public.field_loads','public.field_load_jobs','public.field_load_revisions','public.field_load_inputs'] LOOP
    FOREACH v_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      FOREACH v_privilege IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
        IF (v_role = 'authenticated' AND v_privilege = 'SELECT')
           IS DISTINCT FROM has_table_privilege(v_role, v_table, v_privilege) THEN
          RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: unexpected % privilege on % for %', v_privilege, v_table, v_role;
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
  IF NOT has_column_privilege('authenticated', 'public.jobs', 'stock_path', 'REFERENCES')
     OR NOT has_column_privilege('authenticated', 'public.job_chemicals', 'source_vendor_id', 'REFERENCES') THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: new job columns must grant authenticated REFERENCES';
  END IF;
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.oid IN (
         'public.confirm_field_load(uuid,uuid,text,numeric,numeric,numeric,text,uuid[],jsonb,text)'::regprocedure,
         'public.add_to_field_load(uuid,uuid,jsonb,text)'::regprocedure,
         'public.correct_field_load(uuid,uuid,text,jsonb,text)'::regprocedure,
         'public.record_field_load_leftover(uuid,uuid,numeric,text,text)'::regprocedure,
         'public.get_mixable_jobs()'::regprocedure, 'public.get_field_load(uuid)'::regprocedure,
         'public.get_job_field_loads(uuid)'::regprocedure,
         'public.get_new_job_stock_path()'::regprocedure,
         'public.get_field_vendor_names(uuid[])'::regprocedure)
         AND p.prosecdef AND p.proowner = 'postgres'::regrole
         AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]) <> 9 THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: an RPC is not SECURITY DEFINER with the expected owner and search_path';
  END IF;
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.oid IN ('public.get_new_job_stock_path()'::regprocedure,
                       'public.get_field_vendor_names(uuid[])'::regprocedure)
         AND p.prosecdef AND p.provolatile = 's') <> 2 THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: field setup readers are not STABLE SECURITY DEFINER functions';
  END IF;
  IF to_regprocedure('public.reverse_application_record(uuid, text)') IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: a 2-argument reverse_application_record overload exists';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.get_new_job_stock_path()'::regprocedure
              AND position('FOR SHARE' IN upper(p.prosrc)) > 0) THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: new-job stock-path reader must not lock the setting row';
  END IF;
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.oid IN ('public.complete_job(uuid,jsonb,uuid,text)'::regprocedure,
                       'public.create_application_record_from_blend_ticket(uuid,uuid,text)'::regprocedure,
                       'public.reverse_application_record(uuid,text,uuid)'::regprocedure,
                       'public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text)'::regprocedure)
         AND p.prosecdef AND p.proowner = 'postgres'::regrole
         AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]) <> 4 THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: a replaced public RPC lost its SECURITY DEFINER/search_path contract';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
       WHERE p.oid = 'public._save_job_cost_step2_batch_impl(uuid,jsonb,jsonb,jsonb,uuid,text)'::regprocedure)
       IS DISTINCT FROM '4c4dc8fb15794c7dcc6e2fe81e9cd6ec' THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: batch save implementation differs from its literal reviewed body';
  END IF;
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname = '_cost_step2_job_chemicals') IS DISTINCT FROM 1
     OR to_regprocedure('public._cost_step2_job_chemicals(uuid,jsonb)') IS NOT NULL
     OR to_regprocedure('public._cost_step2_job_chemicals(uuid,jsonb,text)') IS NULL THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: cost helper must have exactly one stock-path-aware overload';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
       WHERE p.oid = 'public._cost_step2_job_chemicals(uuid,jsonb,text)'::regprocedure)
       IS DISTINCT FROM 'b49d29cba52d5625bf26945e996b831d'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
          WHERE p.oid = 'public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text)'::regprocedure)
       IS DISTINCT FROM '99e4c69b930256bcc2207439d878f4b7' THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: save_job or its cost helper differs from the resolved stock-path implementation';
  END IF;
  IF EXISTS (SELECT 1 FROM (VALUES
      ('public.confirm_field_load(uuid,uuid,text,numeric,numeric,numeric,text,uuid[],jsonb,text)'),
      ('public.add_to_field_load(uuid,uuid,jsonb,text)'),
      ('public.correct_field_load(uuid,uuid,text,jsonb,text)'),
      ('public.record_field_load_leftover(uuid,uuid,numeric,text,text)'),
      ('public.get_mixable_jobs()'), ('public.get_field_load(uuid)'),
      ('public.get_job_field_loads(uuid)'), ('public.get_new_job_stock_path()'),
      ('public.get_field_vendor_names(uuid[])')) AS rpc(signature)
    WHERE has_function_privilege('anon', rpc.signature, 'EXECUTE')
       OR has_function_privilege('service_role', rpc.signature, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', rpc.signature, 'EXECUTE')) THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: crew and office RPC grants are not as reviewed';
  END IF;
  IF EXISTS (SELECT 1 FROM (VALUES
      ('public.complete_job(uuid,jsonb,uuid,text)'),
      ('public.create_application_record_from_blend_ticket(uuid,uuid,text)'),
      ('public.reverse_application_record(uuid,text,uuid)'),
      ('public.save_job(uuid,jsonb,jsonb,jsonb,uuid,text)')) AS rpc(signature)
    WHERE has_function_privilege('anon', rpc.signature, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', rpc.signature, 'EXECUTE')
       OR NOT has_function_privilege('service_role', rpc.signature, 'EXECUTE')) THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: replaced public RPC grants changed unexpectedly';
  END IF;
  IF NOT COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid='public._field_batch_vendor_reuse_scope'::regclass), false)
     OR NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid='public._field_batch_vendor_reuse_scope'::regclass
                      AND polname='field_batch_vendor_reuse_scope_deny_api' AND polcmd='*')
     OR EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) AS r(role_name)
         CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p(privilege_name)
        WHERE has_table_privilege(r.role_name, 'public._field_batch_vendor_reuse_scope', p.privilege_name)) THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: archived-vendor transaction scope is not private';
  END IF;
  IF NOT has_column_privilege('authenticated', 'public.jobs', 'stock_path', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.job_chemicals', 'source_vendor_id', 'SELECT') THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: crew-safe source/path read columns are not granted';
  END IF;
  IF (SELECT count(*) FROM public.inventory_transactions WHERE transaction_type = 'field_load') <> 0 THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: a ledger row was written during schema install';
  END IF;
  SELECT string_agg(expected.signature, ', ' ORDER BY expected.signature) INTO v_bad
    FROM (VALUES
      ('public._field_batch_stock_path()'),
      ('public._field_load_convert_to_stock(numeric,text,text,text)'),
      ('public._lock_inventory_stock_keys(text[],uuid[])'),
      ('public._field_load_write_stock_delta(uuid,uuid,uuid)'),
      ('public._field_load_carried_mix(uuid,numeric)'),
      ('public._save_job_cost_step2_batch_impl(uuid,jsonb,jsonb,jsonb,uuid,text)')
    ) AS expected(signature)
   WHERE to_regprocedure(expected.signature) IS NULL;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: missing private helpers: %', v_bad; END IF;
  SELECT string_agg(h.signature, ', ' ORDER BY h.signature) INTO v_bad
    FROM (VALUES
      ('public._field_batch_stock_path()'),
      ('public._field_load_convert_to_stock(numeric,text,text,text)'),
      ('public._lock_inventory_stock_keys(text[],uuid[])'),
      ('public._lock_job_stock_rows_in_order()'),
      ('public._field_load_store_inputs(uuid,uuid,jsonb)'),
      ('public._field_load_write_stock_delta(uuid,uuid,uuid)'),
      ('public._field_load_create_revision(uuid,uuid,text,text,jsonb,uuid)'),
      ('public._field_load_carried_mix(uuid,numeric)'),
      ('public._field_load_public_json(uuid)'),
      ('public._refuse_batch_blend_ticket_direct_invoice()'),
      ('public._assign_and_lock_job_stock_path()'),
      ('public._guard_batch_job_chemical_source()'),
      ('public._protect_customer_source_vendor()'),
      ('public._refuse_customer_vendor_purchase_order()'),
      ('public._refuse_customer_vendor_bill()'),
      ('public._job_chemical_price_required()'),
      ('public._refuse_cancel_or_delete_loaded_job()'),
      ('public._refuse_batch_job_completion_without_field_review()'),
      ('public._job_edit_version(uuid)'),
      ('public._save_job_cost_step2_batch_impl(uuid,jsonb,jsonb,jsonb,uuid,text)'),
      ('public._cost_step2_job_chemicals(uuid,jsonb,text)')) AS h(signature)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(h.signature)
   WHERE p.oid IS NULL OR NOT p.prosecdef OR p.proowner <> 'postgres'::regrole
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
      OR has_function_privilege('anon', p.oid, 'EXECUTE')
      OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
      OR has_function_privilege('service_role', p.oid, 'EXECUTE');
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: unsafe private helper(s): %', v_bad; END IF;
  IF EXISTS (SELECT 1 FROM (VALUES
      ('public.jobs'::regclass, 'a0_assign_and_lock_job_stock_path'),
      ('public.jobs'::regclass, 'a1_refuse_cancel_or_delete_loaded_job'),
      ('public.jobs'::regclass, 'a2_refuse_batch_job_completion_without_field_review'),
      ('public.job_chemicals'::regclass, 'a0_guard_batch_job_chemical_source'),
      ('public.blend_tickets'::regclass, 'a0_refuse_batch_blend_ticket_invoice'),
      ('public.jobs'::regclass, 'trg_zz_lock_job_stock_rows'),
      ('public.field_loads'::regclass, 'set_field_loads_updated_at'),
      ('public.idempotency_keys'::regclass, 'require_bound_replay_receipt_20261015')) AS expected(relid, trigger_name)
      LEFT JOIN pg_trigger t ON t.tgrelid = expected.relid AND t.tgname = expected.trigger_name
                            AND NOT t.tgisinternal AND t.tgenabled = 'O'
     WHERE t.oid IS NULL) THEN
      RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: required stock-path, source, completion, cancellation, stock-lock, or receipt trigger is missing';
  END IF;
   IF NOT EXISTS (SELECT 1 FROM pg_trigger t
       WHERE t.tgrelid = 'public.jobs'::regclass
         AND t.tgname = 'a2_refuse_batch_job_completion_without_field_review'
         AND t.tgfoid = 'public._refuse_batch_job_completion_without_field_review()'::regprocedure
         AND NOT t.tgisinternal AND t.tgenabled = 'O'
         AND position('BEFORE UPDATE OF status' IN pg_get_triggerdef(t.oid)) > 0) THEN
     RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: batch completion guard is not attached to status updates';
   END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
      WHERE t.tgrelid = 'public.blend_tickets'::regclass
        AND t.tgname = 'a0_refuse_batch_blend_ticket_invoice'
        AND t.tgfoid = 'public._refuse_batch_blend_ticket_direct_invoice()'::regprocedure
        AND t.tgenabled = 'O'
        AND position('UPDATE OF payment_status, job_id' IN pg_get_triggerdef(t.oid)) > 0) THEN
    RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: batch blend-ticket invoice refusal must guard billed and relink updates';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
      WHERE t.tgrelid='public.idempotency_keys'::regclass
        AND t.tgname='require_bound_replay_receipt_20261015'
        AND t.tgfoid='public._require_bound_replay_receipt_20261015()'::regprocedure
        AND t.tgenabled='O' AND t.tgconstraint<>0 AND t.tgdeferrable AND t.tginitdeferred
        AND position('confirm_field_load' IN pg_get_triggerdef(t.oid)) > 0
        AND position('add_to_field_load' IN pg_get_triggerdef(t.oid)) > 0
        AND position('correct_field_load' IN pg_get_triggerdef(t.oid)) > 0
        AND position('record_field_load_leftover' IN pg_get_triggerdef(t.oid)) > 0
        AND position('reverse_application_record' IN pg_get_triggerdef(t.oid)) > 0) THEN
     RAISE EXCEPTION 'FIELD_LOADS_POSTFLIGHT: field-load or reversal receipt operations are not in the deferred guard';
  END IF;
END
$postflight$;
