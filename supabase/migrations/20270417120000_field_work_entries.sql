-- 20270417120000: batch-path work entries, field review, legal records and price snapshots.
-- Contract: docs/plans/2026-11-29-field-work-entries-CONTRACT.md (including Re-check settlements v3).
-- ROLLBACK: stop creating batch-path jobs by leaving field_batch_stock_enabled off. Existing batch
-- jobs must finish through these RPCs; removing this migration would lose the only safe close path.
-- No legacy rows are backfilled. New columns stay nullable where legacy records have no equivalent.
-- actor-binding-check: exempt (p_actor only on the re-emitted private helper _field_load_create_revision, revoked from every API role; its public callers bind auth.uid())

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF to_regclass('public.field_loads') IS NULL
     OR to_regclass('public.field_load_jobs') IS NULL
     OR to_regclass('public.job_applied_records') IS NULL
     OR to_regclass('public.job_applied_record_fields') IS NULL
     OR to_regclass('public.application_records') IS NULL
     OR to_regclass('public.field_billing_split_versions') IS NULL
     OR to_regclass('public.field_billing_split_payers') IS NULL THEN
    RAISE EXCEPTION 'FIELD_WORK_ENTRIES_PREFLIGHT: apply slice 2.1 and FP-1 before this migration';
  END IF;
  IF to_regprocedure('public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)') IS NOT NULL
     OR to_regclass('public.job_applied_record_segments') IS NOT NULL
     OR to_regclass('public.field_job_acre_closures') IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_WORK_ENTRIES_PREFLIGHT: slice 2.2 objects already exist';
  END IF;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'correct_field_load') <> 1
     OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'get_mixable_jobs') <> 1 THEN
    RAISE EXCEPTION 'FIELD_WORK_ENTRIES_PREFLIGHT: a pinned 2.1 RPC has overload drift';
  END IF;
  -- Luna r17 MED 3: a batch job already holding sprayed passes would have no load segments and could never close.
  IF EXISTS(SELECT 1 FROM public.jobs j JOIN public.job_applied_records r ON r.job_id=j.id
       JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
     WHERE j.stock_path='batch' AND j.deleted_at IS NULL AND j.status IN ('scheduled','in_progress') -- Taha 12-06 LOW: open jobs only
       -- Luna r22 MED 4: a 2.2 pass holds exactly one field row, so a legacy pass with several is refused too.
       AND (f.applied_acres>0 OR (SELECT count(*) FROM public.job_applied_record_fields f2 WHERE f2.application_record_id=r.id)>1)) THEN
    RAISE EXCEPTION 'FIELD_WORK_ENTRIES_PREFLIGHT: a batch job already has sprayed passes from before slice 2.2';
  END IF;
END
$preflight$;

-- Batch jobs retain the five existing stored statuses. A set Job done marker means "Ready for review".
ALTER TABLE public.jobs
  ADD COLUMN field_work_done_at timestamptz,
  ADD COLUMN field_work_done_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN field_price_captured_on date,
  ADD COLUMN field_ended_unsprayed_at timestamptz,
  ADD COLUMN field_ended_unsprayed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN field_ended_unsprayed_reason text;

COMMENT ON COLUMN public.jobs.field_work_done_at IS
  'Batch field work is ready for office review when this is set; stored status remains in_progress until office close (D5c).';
COMMENT ON COLUMN public.jobs.field_price_captured_on IS
  'Central date the first non-removed positive-acre work pass captured the job catalog prices.';
COMMENT ON COLUMN public.jobs.field_ended_unsprayed_at IS
  'Office record that a batch job with confirmed load(s) ended with no active sprayed acres.';

-- jobs is column-carved: new columns need explicit read grants or select('*') on jobs fails.
GRANT SELECT (field_work_done_at, field_work_done_by, field_price_captured_on,
  field_ended_unsprayed_at, field_ended_unsprayed_by, field_ended_unsprayed_reason) ON public.jobs TO authenticated;
REVOKE REFERENCES (field_work_done_at, field_work_done_by, field_price_captured_on,
  field_ended_unsprayed_at, field_ended_unsprayed_by, field_ended_unsprayed_reason) ON public.jobs FROM PUBLIC, anon, authenticated, service_role;
GRANT REFERENCES (field_work_done_at, field_work_done_by, field_price_captured_on,
  field_ended_unsprayed_at, field_ended_unsprayed_by, field_ended_unsprayed_reason) ON public.jobs TO authenticated;

ALTER TABLE public.field_loads
  ADD COLUMN work_ever_linked_at timestamptz;
COMMENT ON COLUMN public.field_loads.work_ever_linked_at IS
  'Set once a work segment names this load; corrections are admin-only from then on, even if the pass is later removed.';

ALTER TABLE public.job_applied_records
  ADD COLUMN start_at timestamptz,
  ADD COLUMN end_at timestamptz,
  ADD COLUMN spray_date date,
  -- Astra r3 #17: NULL = entered before 2.2 or by the legacy path (unknown); the batch writer always sets it.
  ADD COLUMN entry_source text,
  ADD COLUMN entry_version integer NOT NULL DEFAULT 1,
  ADD COLUMN review_decision text,
  ADD COLUMN review_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN review_at timestamptz,
  ADD COLUMN review_reason text,
  -- Sol r7: the job's carrier rate when the pass was first saved; a later job edit does not change a filed dose.
  ADD COLUMN carrier_rate_gpa numeric,
  ADD CONSTRAINT job_applied_records_entry_source_check CHECK (entry_source IS NULL OR entry_source IN ('phone','office')),
  ADD CONSTRAINT job_applied_records_entry_version_check CHECK (entry_version > 0),
  ADD CONSTRAINT job_applied_records_review_decision_check CHECK (review_decision IS NULL OR review_decision IN ('removed','kept')),
  ADD CONSTRAINT job_applied_records_review_actor_check CHECK (
    (review_decision IS NULL AND review_by IS NULL AND review_at IS NULL)
    OR (review_decision IS NOT NULL AND review_by IS NOT NULL AND review_at IS NOT NULL)),
  ADD CONSTRAINT job_applied_records_time_order_check CHECK (start_at IS NULL OR end_at IS NULL OR end_at >= start_at);

ALTER TABLE public.job_applied_record_fields
  ALTER COLUMN field_id DROP NOT NULL,
  ADD COLUMN extra_field boolean NOT NULL DEFAULT false,
  ADD COLUMN extra_field_note text,
  ADD COLUMN extra_added_under_customer_id uuid REFERENCES public.customers(id) ON DELETE RESTRICT,
  ADD COLUMN acres_left numeric CHECK (acres_left IS NULL OR acres_left >= 0),
  ADD COLUMN resume_note text,
  ADD COLUMN rup_values jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD CONSTRAINT job_applied_record_fields_rup_array_check CHECK (jsonb_typeof(rup_values) = 'array'),
  ADD CONSTRAINT job_applied_record_fields_field_or_note_check CHECK (
    field_id IS NOT NULL OR NULLIF(btrim(extra_field_note), '') IS NOT NULL);

ALTER TABLE public.application_records
  ADD COLUMN job_applied_record_id uuid REFERENCES public.job_applied_records(id) ON DELETE RESTRICT,
  ADD COLUMN start_at timestamptz,
  ADD COLUMN end_at timestamptz,
  ADD COLUMN crew_members jsonb,
  ADD COLUMN rup_values jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD CONSTRAINT application_records_crew_members_array_check CHECK (crew_members IS NULL OR jsonb_typeof(crew_members) = 'array'),
  ADD CONSTRAINT application_records_rup_array_check CHECK (jsonb_typeof(rup_values) = 'array'),
  ADD CONSTRAINT application_records_time_order_check CHECK (start_at IS NULL OR end_at IS NULL OR end_at >= start_at);
CREATE UNIQUE INDEX application_records_job_pass_unique_idx
  ON public.application_records(job_applied_record_id) WHERE job_applied_record_id IS NOT NULL;
COMMENT ON COLUMN public.application_records.job_applied_record_id IS
  'The one legal application record written when this batch-path work pass closes.';
GRANT SELECT (crew_members) ON public.application_records TO authenticated, service_role;
COMMENT ON COLUMN public.application_records.crew_members IS
  'Crew member and ground-crew name snapshots from the batch work pass at office close.';
COMMENT ON COLUMN public.application_records.rup_values IS
  'RUP values captured from the work pass at office close; retained as the legal record.';

CREATE TABLE public.job_applied_record_segments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_field_id uuid NOT NULL REFERENCES public.job_applied_record_fields(id) ON DELETE CASCADE,
  load_id uuid NOT NULL REFERENCES public.field_loads(id) ON DELETE RESTRICT,
  sprayed_revision_id uuid NOT NULL REFERENCES public.field_load_revisions(id) ON DELETE RESTRICT,
  applied_acres numeric NOT NULL CHECK (applied_acres > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_applied_record_segments_field_idx ON public.job_applied_record_segments(record_field_id, load_id, sprayed_revision_id);
CREATE INDEX job_applied_record_segments_load_idx ON public.job_applied_record_segments(load_id, record_field_id);

CREATE TABLE public.job_applied_record_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_record_id uuid NOT NULL REFERENCES public.job_applied_records(id) ON DELETE CASCADE,
  decision text NOT NULL CHECK (decision IN ('removed','kept','clear')),
  reason text,
  review_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  review_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_applied_record_reviews_record_idx
  ON public.job_applied_record_reviews(application_record_id, review_at DESC, id DESC);

CREATE TABLE public.field_job_acre_closures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
  field_id uuid NOT NULL REFERENCES public.fields(id) ON DELETE RESTRICT,
  acres_closed numeric NOT NULL CHECK (acres_closed >= 0),
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  closed_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  closed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX field_job_acre_closures_latest_idx
  ON public.field_job_acre_closures(job_id, field_id, closed_at DESC, id DESC);

CREATE TABLE public.field_job_price_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  tier1_price_cents bigint,
  tier2_price_cents bigint,
  tier3_price_cents bigint,
  customer_tier smallint NOT NULL CHECK (customer_tier BETWEEN 1 AND 3),
  unit_price_cents bigint,
  captured_on date NOT NULL,
  source text NOT NULL CHECK (source IN ('first_spray','load_add')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, product_id)
);
CREATE INDEX field_job_price_snapshots_product_idx ON public.field_job_price_snapshots(product_id, job_id);
COMMENT ON COLUMN public.field_job_price_snapshots.unit_price_cents IS
  'The job customer tier price on capture; NULL means the catalog did not have a price.';

CREATE TABLE public.field_job_service_rate_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
  service_id uuid NOT NULL REFERENCES public.application_services(id) ON DELETE RESTRICT,
  rate_per_acre_cents bigint NOT NULL CHECK (rate_per_acre_cents >= 0),
  basis text NOT NULL CHECK (basis IN ('customer_season','service_default')),
  captured_on date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id)
);
CREATE INDEX field_job_service_rate_snapshots_service_idx ON public.field_job_service_rate_snapshots(service_id, job_id);

CREATE TABLE public.restricted_use_state_prompts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state text NOT NULL CHECK (state ~ '^[A-Z]{2}$'),
  field_key text NOT NULL CHECK (length(btrim(field_key)) > 0),
  label text NOT NULL CHECK (length(btrim(label)) > 0),
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (state, field_key)
);

-- New tables are read-only to authenticated clients. Crew reads pass/segment data through scoped DEFINER readers.
ALTER TABLE public.job_applied_record_segments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_applied_record_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.field_job_acre_closures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.field_job_price_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.field_job_service_rate_snapshots ENABLE ROW LEVEL SECURITY;
-- Mason 2026-12-06 ("Fix them first"): a new pass keeps its save key for good, so a phone retry after the shared
-- 24-hour receipt expires returns the saved pass instead of creating a second one.
CREATE TABLE public.field_work_pass_receipts (
  actor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) > 0),
  -- Astra r4 #18: mark done, review, note link and remaining-acres closure keep theirs too, so an expired retry cannot
  -- reverse a newer office decision.
  operation text NOT NULL CHECK (operation IN ('save_field_work_pass','set_field_job_done','review_field_work_pass',
    'link_field_work_pass_field','close_field_remaining_acres')),
  fingerprint text NOT NULL,
  record_id uuid REFERENCES public.job_applied_records(id) ON DELETE CASCADE,
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, operation, idempotency_key)
);
CREATE INDEX field_work_pass_receipts_record_idx ON public.field_work_pass_receipts(record_id);
ALTER TABLE public.field_work_pass_receipts ENABLE ROW LEVEL SECURITY;
CREATE POLICY field_work_pass_receipts_admin_select ON public.field_work_pass_receipts
  FOR SELECT TO authenticated USING ((SELECT public.is_admin()));
REVOKE ALL ON TABLE public.field_work_pass_receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.field_work_pass_receipts TO authenticated;
CREATE TRIGGER set_field_work_pass_receipts_updated_at BEFORE UPDATE ON public.field_work_pass_receipts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

-- The saved result of this caller's earlier request with this key, or NULL; a different body under the key is refused.
CREATE FUNCTION public._field_work_receipt(p_key text, p_operation text, p_fingerprint text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_row public.field_work_pass_receipts%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM public.field_work_pass_receipts
   WHERE actor_id = auth.uid() AND operation = p_operation AND idempotency_key = p_key;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_row.fingerprint IS DISTINCT FROM p_fingerprint THEN
    RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY_REUSED: This retry key was already used for different work.';
  END IF;
  RETURN v_row.result;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_work_receipt(text,text,text) FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.restricted_use_state_prompts ENABLE ROW LEVEL SECURITY;

CREATE POLICY job_applied_record_segments_office_select ON public.job_applied_record_segments
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))));
CREATE POLICY job_applied_record_reviews_office_select ON public.job_applied_record_reviews
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))));
CREATE POLICY field_job_acre_closures_office_select ON public.field_job_acre_closures
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))));
CREATE POLICY field_job_price_snapshots_office_select ON public.field_job_price_snapshots
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))));
CREATE POLICY field_job_service_rate_snapshots_office_select ON public.field_job_service_rate_snapshots
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))));
CREATE POLICY restricted_use_state_prompts_admin_select ON public.restricted_use_state_prompts
  FOR SELECT TO authenticated USING ((SELECT public.is_admin()));

REVOKE ALL ON TABLE public.job_applied_record_segments, public.job_applied_record_reviews,
  public.field_job_acre_closures, public.field_job_price_snapshots,
  public.field_job_service_rate_snapshots, public.restricted_use_state_prompts
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.job_applied_record_segments, public.job_applied_record_reviews,
  public.field_job_acre_closures, public.field_job_price_snapshots,
  public.field_job_service_rate_snapshots, public.restricted_use_state_prompts TO authenticated;

CREATE TRIGGER set_job_applied_record_segments_updated_at BEFORE UPDATE ON public.job_applied_record_segments
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
CREATE TRIGGER set_job_applied_record_reviews_updated_at BEFORE UPDATE ON public.job_applied_record_reviews
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
CREATE TRIGGER set_field_job_acre_closures_updated_at BEFORE UPDATE ON public.field_job_acre_closures
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
CREATE TRIGGER set_field_job_price_snapshots_updated_at BEFORE UPDATE ON public.field_job_price_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
CREATE TRIGGER set_field_job_service_rate_snapshots_updated_at BEFORE UPDATE ON public.field_job_service_rate_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
CREATE TRIGGER set_restricted_use_state_prompts_updated_at BEFORE UPDATE ON public.restricted_use_state_prompts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

-- Shared access and accounting helpers. These are private to the RPCs below.
CREATE FUNCTION public._field_work_is_office(p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_actor AND p.is_active
    AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false))))
$function$;
REVOKE ALL ON FUNCTION public._field_work_is_office(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Sol r16 HIGH 1: a split-job dispatch to the caller (or an active crew they belong to). p_field_id NULL = any field;
-- p_active_only limits it to a still-open ('dispatched') assignment, as Field View scopes writes.
CREATE FUNCTION public._field_work_my_dispatch(p_job_id uuid, p_field_id uuid, p_active_only boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.job_location_dispatches d JOIN public.job_fields jf ON jf.id=d.job_field_id
    WHERE d.job_id=p_job_id AND (p_field_id IS NULL OR jf.field_id=p_field_id)
      AND (d.dispatch_status='dispatched' OR (NOT p_active_only AND d.dispatch_status='completed'))
      AND (d.applicator_id=(SELECT auth.uid()) OR EXISTS (SELECT 1 FROM public.ground_crew_members gcm
        JOIN public.ground_crews gc ON gc.id=gcm.crew_id
        WHERE gcm.crew_id=d.crew_id AND gcm.profile_id=(SELECT auth.uid()) AND gcm.is_active AND gc.is_active)))
$function$;
REVOKE ALL ON FUNCTION public._field_work_my_dispatch(uuid,uuid,boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._field_work_assert_access(p_job_id uuid, p_actor uuid, p_write boolean)
RETURNS public.jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_job public.jobs%ROWTYPE; v_role text;
BEGIN
  SELECT p.role INTO v_role FROM public.profiles p WHERE p.id = p_actor AND p.is_active;
  IF v_role IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_ACCESS: An active signed-in user is required.'; END IF;
  SELECT j.* INTO v_job FROM public.jobs j WHERE j.id = p_job_id AND j.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_WORK_JOB_NOT_FOUND: This job is unavailable.'; END IF;
  IF v_job.stock_path <> 'batch' THEN RAISE EXCEPTION 'FIELD_WORK_BATCH_ONLY: Work entries are only available for batch jobs.'; END IF;
  IF public._field_work_is_office(p_actor) THEN
    IF p_write AND (v_job.status NOT IN ('scheduled','in_progress') OR v_job.invoice_id IS NOT NULL) THEN
      RAISE EXCEPTION 'FIELD_WORK_JOB_CLOSED: This job is closed to new work changes.';
    END IF;
    RETURN v_job;
  END IF;
  IF v_role <> 'applicator' OR NOT (public._is_job_applicator(p_job_id) OR public._is_dispatched_to_me(p_job_id)) THEN
    RAISE EXCEPTION 'FIELD_WORK_SCOPE: You do not have access to this job.';
  END IF;
  IF p_write THEN
    IF v_job.status NOT IN ('scheduled','in_progress') OR v_job.invoice_id IS NOT NULL THEN
      RAISE EXCEPTION 'FIELD_WORK_JOB_CLOSED: This job is closed to new work changes.';
    END IF;
    -- Sol r16 HIGH 1: the 7-day completed-dispatch window is for reading only; writing needs an open assignment.
    IF NOT public._is_job_applicator(p_job_id) AND NOT public._field_work_my_dispatch(p_job_id,NULL,true) THEN
      RAISE EXCEPTION 'FIELD_WORK_SCOPE_EXPIRED: Your assignment on this job is finished. Ask the office to record more work.';
    END IF;
  ELSIF v_job.status NOT IN ('scheduled','in_progress') AND
        (v_job.completed_at IS NULL OR v_job.completed_at < now() - interval '7 days') THEN
    RAISE EXCEPTION 'FIELD_WORK_SCOPE_EXPIRED: This job is outside the crew read window.';
  END IF;
  RETURN v_job;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_work_assert_access(uuid,uuid,boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._field_work_parse_finite_numeric(p_value text)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog
AS $function$
DECLARE v_text text := btrim(p_value); v_value numeric;
BEGIN
  IF v_text !~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$' THEN
    RAISE EXCEPTION 'FIELD_WORK_NUMBER_INVALID: Enter a finite numeric value.';
  END IF;
  BEGIN
    v_value := v_text::numeric;
  EXCEPTION WHEN numeric_value_out_of_range THEN
    RAISE EXCEPTION 'FIELD_WORK_NUMBER_INVALID: Enter a finite numeric value.';
  END;
  IF v_value::text IN ('NaN','Infinity','-Infinity') THEN
    RAISE EXCEPTION 'FIELD_WORK_NUMBER_INVALID: Enter a finite numeric value.';
  END IF;
  RETURN v_value;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_work_parse_finite_numeric(text) FROM PUBLIC, anon, authenticated, service_role;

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
  -- Changes from 20270413210000 (Field 2.2): Astra r2 #4, a load input is a tank total. normalize_rate_unit folds
  -- 'gal/ac' to 'gal', so a per-acre unit would be stored as a total and draw the wrong stock and dose; refuse any
  -- denominator, after folding invisible characters as normalize_rate_unit does (Sol r15).
  IF jsonb_typeof(p_inputs)='array' AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_inputs) e
      WHERE lower(btrim(public.unit_fold_invisible(COALESCE(e->>'unit','')))) ~ '(/|(^|[^a-z])per([^a-z]|$)|gpa$)') THEN
    RAISE EXCEPTION 'FIELD_LOAD_INPUT_UNIT_TOTAL: Enter the amount put in the tank (for example gal or oz), not a per-acre rate.';
  END IF;
  SELECT l.current_revision_id INTO v_previous FROM public.field_loads l WHERE l.id = p_load_id FOR UPDATE;
  -- Mason 2026-12-06 ("Block adds after mixing"): a confirmed tank takes no added product; mix a new tank instead (its
  -- leftover carries in). Corrections still work. The checks below stay for rows written before this rule.
  IF p_kind = 'add' THEN
    RAISE EXCEPTION 'FIELD_LOAD_ADD_BLOCKED: Product cannot be added to a mixed tank. Mix a new tank instead; its leftover carries in.';
  END IF;
  -- Sol r15 HIGH 4 (Mason "Fix both"): a closed job already filed a dose from this tank's carryover (directly or down a
  -- chain), so an addition would change the mix that dose came from. Downstream close locks this tank, so this check
  -- runs after any close in flight commits.
  IF p_kind = 'add' AND EXISTS(WITH RECURSIVE down AS (
        SELECT l.id FROM public.field_loads l WHERE l.carried_in_from_load_id=p_load_id AND l.carried_in_gallons>0
        UNION SELECT l.id FROM public.field_loads l JOIN down d ON l.carried_in_from_load_id=d.id AND l.carried_in_gallons>0)
      -- Astra r3 #5: only a closed job that filed a dose from a tank in the chain (an active positive-acre pass sprayed it,
      -- not ended unsprayed) blocks; a mere link or an unsprayed end does not.
      SELECT 1 FROM down JOIN public.job_applied_record_segments s ON s.load_id=down.id AND s.applied_acres>0
        JOIN public.job_applied_record_fields f ON f.id=s.record_field_id JOIN public.job_applied_records r ON r.id=f.application_record_id
        JOIN public.jobs j ON j.id=r.job_id
       WHERE j.status IN ('completed','invoiced') AND j.field_ended_unsprayed_at IS NULL AND r.review_decision IS DISTINCT FROM 'removed') THEN
    RAISE EXCEPTION 'FIELD_LOAD_CARRY_FILED: A job that took carryover from this load is already closed. Adding to this load is not supported yet.';
  END IF;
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

CREATE FUNCTION public._field_work_extra_eligible(p_job_id uuid, p_field_id uuid, p_on_date date)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH job_payers AS (
    SELECT j.customer_id AS customer_id FROM public.jobs j WHERE j.id = p_job_id
    UNION
    SELECT DISTINCT p.customer_id
      FROM public.job_fields jf
      CROSS JOIN LATERAL (SELECT public._field_split_in_force_20270303(jf.field_id, p_on_date) AS version_id) v
      JOIN public.field_billing_split_payers p ON p.version_id = v.version_id
     WHERE jf.job_id = p_job_id AND (p.product_share_micro_pct > 0 OR p.application_share_micro_pct > 0)
       AND NOT EXISTS (SELECT 1 FROM public.job_field_shares jfs WHERE jfs.job_id = jf.job_id AND jfs.field_id = jf.field_id)
    -- Astra r3 #3: a planned field's job-specific shares (job_field_shares), when it has any, say who pays on it for this
    -- job, as the customer proof reads them; otherwise its normal split does.
    UNION
    SELECT jfs.customer_id FROM public.job_field_shares jfs JOIN public.job_fields jf ON jf.job_id=jfs.job_id AND jf.field_id=jfs.field_id
     WHERE jfs.job_id=p_job_id
  ), target AS (
    SELECT f.id, f.customer_id AS owner_id,
           public._field_split_in_force_20270303(f.id, p_on_date) AS version_id
      FROM public.fields f WHERE f.id = p_field_id
  )
  SELECT CASE
    WHEN t.version_id IS NOT NULL THEN EXISTS (
      SELECT 1 FROM public.field_billing_split_payers p JOIN job_payers jp USING (customer_id)
       WHERE p.version_id = t.version_id AND (p.product_share_micro_pct > 0 OR p.application_share_micro_pct > 0))
    -- field_billing_defaults is only today's copy. A past spray date with no
    -- split must use the field owner fallback, never today's payer list.
    ELSE EXISTS (SELECT 1 FROM job_payers jp WHERE jp.customer_id = t.owner_id)
  END FROM target t
$function$;
REVOKE ALL ON FUNCTION public._field_work_extra_eligible(uuid,uuid,date) FROM PUBLIC, anon, authenticated, service_role;

-- Planned acres for a job field: the plan amount, else the field's own acreage (matches get_field_job_work).
CREATE FUNCTION public._field_work_planned_acres(p_job_id uuid,p_field_id uuid)
RETURNS numeric LANGUAGE sql STABLE SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(jf.acres_to_treat,f.override_acres,f.measured_acres,f.total_acres,0)
    FROM public.job_fields jf JOIN public.fields f ON f.id=jf.field_id
   WHERE jf.job_id=p_job_id AND jf.field_id=p_field_id;
$function$;
REVOKE ALL ON FUNCTION public._field_work_planned_acres(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._field_work_extra_payer(p_job_id uuid,p_field_id uuid,p_on_date date)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
  WITH job_payers AS (
    SELECT j.customer_id AS customer_id FROM public.jobs j WHERE j.id=p_job_id
    UNION SELECT DISTINCT p.customer_id FROM public.job_fields jf
      JOIN public.field_billing_split_payers p ON p.version_id=public._field_split_in_force_20270303(jf.field_id,p_on_date)
     WHERE jf.job_id=p_job_id AND (p.product_share_micro_pct>0 OR p.application_share_micro_pct>0)
       AND NOT EXISTS (SELECT 1 FROM public.job_field_shares jfs WHERE jfs.job_id=jf.job_id AND jfs.field_id=jf.field_id)
    -- Astra r3 #3: a planned field's job-specific shares (job_field_shares), when it has any, say who pays on it for this
    -- job, as the customer proof reads them; otherwise its normal split does.
    UNION
    SELECT jfs.customer_id FROM public.job_field_shares jfs JOIN public.job_fields jf ON jf.job_id=jfs.job_id AND jf.field_id=jfs.field_id
     WHERE jfs.job_id=p_job_id
  ), target AS (
    SELECT f.id,f.customer_id AS owner_id,public._field_split_in_force_20270303(f.id,p_on_date) AS version_id
      FROM public.fields f WHERE f.id=p_field_id
  ), paying AS (
    -- Crew eligibility guarantees a job payer here; office links to any field fall back to any split payer, never NULL.
    SELECT p.customer_id FROM target t JOIN public.field_billing_split_payers p ON p.version_id=t.version_id
     WHERE p.product_share_micro_pct>0 OR p.application_share_micro_pct>0
    UNION
    SELECT t.owner_id FROM target t WHERE t.version_id IS NULL
  ) SELECT customer_id FROM paying ORDER BY (customer_id=(SELECT customer_id FROM public.jobs WHERE id=p_job_id)) DESC,
    (customer_id IN (SELECT customer_id FROM job_payers)) DESC,customer_id LIMIT 1
$function$;
REVOKE ALL ON FUNCTION public._field_work_extra_payer(uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role;

-- Mason 2026-12-06 ("Spray-day price"): a pass is priced at the catalog in force on its spray day. cost_history already
-- records every tier-price change (prices change only through the governed pricing path, which writes it, with a
-- starting snapshot per product, 20261026140000), so the price in force at the end of a Central-time day is the latest
-- recorded change before then; before the first recorded change, that change's old prices; with no history at all, the
-- current catalog price.
CREATE FUNCTION public._field_work_price_on(p_product_id uuid, p_on date)
RETURNS TABLE(tier1_price numeric, tier2_price numeric, tier3_price numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH h AS (
    SELECT ch.* FROM public.cost_history ch
     WHERE ch.product_id = p_product_id
       AND (ch.new_tier1_price IS NOT NULL OR ch.new_tier2_price IS NOT NULL OR ch.new_tier3_price IS NOT NULL
            OR ch.old_tier1_price IS NOT NULL OR ch.old_tier2_price IS NOT NULL OR ch.old_tier3_price IS NOT NULL)
  )
  SELECT x.tier1_price, x.tier2_price, x.tier3_price FROM (
    SELECT h.new_tier1_price AS tier1_price, h.new_tier2_price AS tier2_price, h.new_tier3_price AS tier3_price,
           0 AS pick, h.changed_at AS at, h.id FROM h
     WHERE h.changed_at < ((p_on + 1)::timestamp AT TIME ZONE 'America/Chicago')
    UNION ALL
    (SELECT h.old_tier1_price, h.old_tier2_price, h.old_tier3_price, 1, h.changed_at, h.id FROM h
      ORDER BY h.changed_at, h.id LIMIT 1)
    UNION ALL
    SELECT p.tier1_price, p.tier2_price, p.tier3_price, 2, NULL, NULL FROM public.products p WHERE p.id = p_product_id
  ) x ORDER BY x.pick, x.at DESC, x.id DESC LIMIT 1
$function$;
REVOKE ALL ON FUNCTION public._field_work_price_on(uuid,date) FROM PUBLIC, anon, authenticated, service_role;

-- Astra r4 #7 / Luna r21 HIGH 2: whether a customer pays on a field on a date (the split in force then; with no split,
-- the job's customer). The proof counts each pass's acres only for its own date's payers.
CREATE FUNCTION public._field_work_pays_on(p_field_id uuid, p_customer_id uuid, p_on date, p_fallback uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT CASE WHEN v.vid IS NULL THEN p_customer_id = p_fallback
    ELSE EXISTS (SELECT 1 FROM public.field_billing_split_payers sp WHERE sp.version_id = v.vid AND sp.customer_id = p_customer_id
                  AND (sp.product_share_micro_pct > 0 OR sp.application_share_micro_pct > 0)) END
    FROM (SELECT public._field_split_in_force_20270303(p_field_id, p_on) AS vid) v
$function$;
REVOKE ALL ON FUNCTION public._field_work_pays_on(uuid,uuid,date,uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._field_work_price_cents(p_price numeric)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = pg_catalog
AS $function$
BEGIN
  IF p_price <> round(p_price, 2) THEN
    RAISE EXCEPTION 'FIELD_PRICE_NOT_WHOLE_CENTS: A catalog price is not in whole cents. Fix the product price before field work.';
  END IF;
  RETURN (p_price * 100)::bigint;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_work_price_cents(numeric) FROM PUBLIC, anon, authenticated, service_role;
-- Luna r17 MED 6: only the customer's own tier must be whole cents; another tier's fractional price is stored as NULL.

CREATE FUNCTION public._field_work_capture_prices(p_job_id uuid, p_capture_date date, p_source text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_job public.jobs%ROWTYPE; v_tier integer;
BEGIN
  SELECT * INTO v_job FROM public.jobs WHERE id = p_job_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF v_job.field_price_captured_on IS NULL THEN
  SELECT c.assigned_tier INTO v_tier FROM public.customers c WHERE c.id = v_job.customer_id;
  v_tier := coalesce(v_tier, 1);
  INSERT INTO public.field_job_price_snapshots(job_id, product_id, tier1_price_cents, tier2_price_cents,
    tier3_price_cents, customer_tier, unit_price_cents, captured_on, source)
  SELECT v_job.id, p.id,
         CASE WHEN pp.tier1_price=round(pp.tier1_price,2) THEN (pp.tier1_price*100)::bigint END,
         CASE WHEN pp.tier2_price=round(pp.tier2_price,2) THEN (pp.tier2_price*100)::bigint END,
         CASE WHEN pp.tier3_price=round(pp.tier3_price,2) THEN (pp.tier3_price*100)::bigint END,
         v_tier,
         CASE v_tier WHEN 1 THEN CASE WHEN pp.tier1_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier1_price) END
                     WHEN 2 THEN CASE WHEN pp.tier2_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier2_price) END
                     ELSE CASE WHEN pp.tier3_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier3_price) END END,
         -- Luna r19 HIGH / Mason 2026-12-06: the price is the catalog in force on the spray day, so the row carries that day.
         p_capture_date, p_source
    -- Codex App P2: the recipe plus every product actually on the job's loads, so a loaded product the office later
    -- removed from the recipe still gets its price frozen.
    FROM (SELECT jc.product_id FROM public.job_chemicals jc WHERE jc.job_id = v_job.id
          UNION
          SELECT i.product_id FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id = lj.load_id
            JOIN public.field_load_inputs i ON i.revision_id = l.current_revision_id
           WHERE lj.job_id = v_job.id AND i.input_amount > 0) src
    JOIN public.products p ON p.id = src.product_id
    CROSS JOIN LATERAL public._field_work_price_on(p.id, p_capture_date) pp
  ON CONFLICT (job_id, product_id) DO NOTHING;
  END IF;
  -- Astra r2: a service added after the first spray still gets its rate frozen, dated to the first spray.
  IF v_job.application_service_id IS NOT NULL THEN
    INSERT INTO public.field_job_service_rate_snapshots(job_id, service_id, rate_per_acre_cents, basis, captured_on)
    SELECT v_job.id, s.id, coalesce(car.rate_per_acre_cents, s.default_rate_per_acre_cents),
           CASE WHEN car.rate_per_acre_cents IS NULL THEN 'service_default' ELSE 'customer_season' END,
           COALESCE(v_job.field_price_captured_on, p_capture_date)
      FROM public.application_services s
      LEFT JOIN public.customer_application_rates car ON car.application_service_id = s.id
       AND car.customer_id = v_job.customer_id AND car.season = v_job.season
     WHERE s.id = v_job.application_service_id
    ON CONFLICT (job_id) DO NOTHING;
  END IF;
  UPDATE public.jobs SET field_price_captured_on = p_capture_date WHERE id = v_job.id AND field_price_captured_on IS NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_work_capture_prices(uuid,date,text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._field_work_capture_load_add()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_job record; v_customer_tier integer; v_capture_date date;
BEGIN
  -- Every linked job whose own recipe lacks this product gets a load-add snapshot, even when another job originated it.
  -- Once a job's first-spray capture ran, a recipe product still missing a snapshot (added to the recipe later) gets one too (Codex App P2).
  -- Astra r3 #9: a zero amount was never put in the tank, so it must not freeze a price before the product is used.
  IF COALESCE(NEW.input_amount,0) <= 0 THEN RETURN NEW; END IF;
  SELECT (l.confirmed_at AT TIME ZONE 'America/Chicago')::date INTO v_capture_date
    FROM public.field_loads l WHERE l.id = NEW.load_id;
  FOR v_job IN SELECT j.id, j.customer_id, j.field_price_captured_on FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
    WHERE lj.load_id = NEW.load_id AND j.stock_path = 'batch' ORDER BY j.id
  LOOP
    IF v_job.field_price_captured_on IS NULL
       AND EXISTS (SELECT 1 FROM public.job_chemicals jc WHERE jc.job_id = v_job.id AND jc.product_id = NEW.product_id) THEN CONTINUE; END IF;
    SELECT c.assigned_tier INTO v_customer_tier FROM public.customers c WHERE c.id = v_job.customer_id;
    v_customer_tier := coalesce(v_customer_tier, 1);
    INSERT INTO public.field_job_price_snapshots(job_id, product_id, tier1_price_cents, tier2_price_cents,
      tier3_price_cents, customer_tier, unit_price_cents, captured_on, source)
    SELECT v_job.id, p.id,
      CASE WHEN pp.tier1_price=round(pp.tier1_price,2) THEN (pp.tier1_price*100)::bigint END,
      CASE WHEN pp.tier2_price=round(pp.tier2_price,2) THEN (pp.tier2_price*100)::bigint END,
      CASE WHEN pp.tier3_price=round(pp.tier3_price,2) THEN (pp.tier3_price*100)::bigint END,
      v_customer_tier,
      CASE v_customer_tier WHEN 1 THEN CASE WHEN pp.tier1_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier1_price) END
                           WHEN 2 THEN CASE WHEN pp.tier2_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier2_price) END
                           ELSE CASE WHEN pp.tier3_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier3_price) END END,
      v_capture_date, 'load_add' FROM public.products p
      CROSS JOIN LATERAL public._field_work_price_on(p.id, v_capture_date) pp WHERE p.id = NEW.product_id
    ON CONFLICT (job_id, product_id) DO NOTHING;
  END LOOP;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_work_capture_load_add() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER field_work_capture_load_add AFTER INSERT ON public.field_load_inputs
  FOR EACH ROW EXECUTE FUNCTION public._field_work_capture_load_add();

-- One JARF is the pass's field-or-note shell; enforce even a caller that bypasses RPCs.
-- Taha review HIGH 2 (mirror of Mason's "Block close until filing undone"): once a batch job is closed or ended
-- unsprayed it already has its legal record, so its blend ticket cannot be filed as a second one.
CREATE FUNCTION public._field_work_refuse_ticket_on_closed_job()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  IF NEW.source_type='blend_ticket' AND EXISTS (SELECT 1 FROM public.blend_tickets bt JOIN public.jobs j ON j.id=bt.job_id
      WHERE bt.id=NEW.source_id AND j.stock_path='batch'
        AND (j.status IN ('completed','invoiced')
          OR EXISTS (SELECT 1 FROM public.application_records ar WHERE ar.source_type='job' AND ar.source_id=j.id))) THEN
    RAISE EXCEPTION 'BATCH_JOB_CLOSED: This batch job is already closed with its spray record; its blend ticket cannot be filed.';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_work_refuse_ticket_on_closed_job() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER field_work_refuse_ticket_on_closed_job BEFORE INSERT ON public.application_records
  FOR EACH ROW EXECUTE FUNCTION public._field_work_refuse_ticket_on_closed_job();

CREATE FUNCTION public._field_work_one_field_deferred()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_record_id uuid; v_job_id uuid; v_stock_path text; v_count integer;
BEGIN
  IF TG_TABLE_NAME = 'job_applied_records' THEN
    v_record_id := COALESCE(NEW.id, OLD.id);
  ELSE
    v_record_id := COALESCE(NEW.application_record_id, OLD.application_record_id);
  END IF;
  IF v_record_id IS NULL THEN RETURN NULL; END IF;
  SELECT r.job_id, j.stock_path INTO v_job_id, v_stock_path FROM public.job_applied_records r
    JOIN public.jobs j ON j.id = r.job_id WHERE r.id = v_record_id;
  IF v_job_id IS NULL OR v_stock_path <> 'batch' THEN RETURN NULL; END IF;
  SELECT count(*) INTO v_count FROM public.job_applied_record_fields f WHERE f.application_record_id = v_record_id;
  IF v_count <> 1 THEN RAISE EXCEPTION 'FIELD_PASS_CHILD_COUNT: A batch work pass must have exactly one field or note entry.'; END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_work_one_field_deferred() FROM PUBLIC, anon, authenticated, service_role;
CREATE CONSTRAINT TRIGGER field_work_one_field_jar AFTER INSERT OR UPDATE ON public.job_applied_records
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public._field_work_one_field_deferred();
CREATE CONSTRAINT TRIGGER field_work_one_field_jarf AFTER INSERT OR UPDATE OR DELETE ON public.job_applied_record_fields
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public._field_work_one_field_deferred();

-- Legacy table writes remain available for at_completion jobs and are fenced for batch jobs.
CREATE FUNCTION public._field_work_guard_old_path()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_job_id uuid; v_record_id uuid; v_parent_job uuid;
BEGIN
  IF TG_TABLE_NAME = 'job_applied_records' THEN
    IF TG_OP <> 'INSERT' THEN v_job_id := OLD.job_id; END IF;
    IF TG_OP <> 'DELETE' THEN v_job_id := COALESCE(v_job_id, NEW.job_id); END IF;
  ELSIF TG_TABLE_NAME = 'job_applied_record_fields' OR TG_TABLE_NAME = 'job_applied_record_crew' THEN
    IF TG_OP <> 'INSERT' THEN v_record_id := OLD.application_record_id; END IF;
    IF TG_OP <> 'DELETE' THEN v_record_id := COALESCE(v_record_id, NEW.application_record_id); END IF;
    SELECT r.job_id INTO v_job_id FROM public.job_applied_records r WHERE r.id = v_record_id;
  ELSIF TG_TABLE_NAME = 'job_applied_record_segments' THEN
    IF TG_OP <> 'INSERT' THEN v_record_id := OLD.record_field_id; END IF;
    IF TG_OP <> 'DELETE' THEN v_record_id := COALESCE(v_record_id, NEW.record_field_id); END IF;
    SELECT r.job_id INTO v_job_id FROM public.job_applied_record_fields f
      JOIN public.job_applied_records r ON r.id = f.application_record_id WHERE f.id = v_record_id;
  END IF;
  IF v_job_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = v_job_id AND j.stock_path = 'batch')
     AND current_setting('crx.field_work_entry', true) IS DISTINCT FROM v_job_id::text THEN
    RAISE EXCEPTION 'FIELD_WORK_RPC_REQUIRED: Batch work entries must be changed through the field work RPCs.';
  END IF;
  -- Astra r3 #16: field_id lost NOT NULL for batch note-only passes; a legacy (non-batch) field row still needs its field.
  IF TG_TABLE_NAME = 'job_applied_record_fields' AND TG_OP <> 'DELETE' THEN -- nested: NEW.field_id exists only on this table
    IF NEW.field_id IS NULL AND NOT EXISTS (SELECT 1 FROM public.job_applied_records r JOIN public.jobs j ON j.id=r.job_id
        WHERE r.id=NEW.application_record_id AND j.stock_path='batch') THEN
      RAISE EXCEPTION 'FIELD_WORK_FIELD_REQUIRED: A field row on this job must name its field.';
    END IF;
  END IF;
  -- Check the second parent too when a row is moved. A deleted parent on cascade has no batch parent to protect.
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME IN ('job_applied_records','job_applied_record_fields','job_applied_record_crew','job_applied_record_segments') THEN
    IF TG_TABLE_NAME = 'job_applied_records' THEN
      v_parent_job := NEW.job_id;
    ELSIF TG_TABLE_NAME = 'job_applied_record_segments' THEN
      SELECT r.job_id INTO v_parent_job FROM public.job_applied_record_fields f
        JOIN public.job_applied_records r ON r.id = f.application_record_id WHERE f.id = NEW.record_field_id;
    ELSE
      SELECT job_id INTO v_parent_job FROM public.job_applied_records WHERE id = NEW.application_record_id;
    END IF;
    IF v_parent_job IS NOT NULL AND EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = v_parent_job AND j.stock_path = 'batch')
       AND current_setting('crx.field_work_entry', true) IS DISTINCT FROM v_parent_job::text THEN
      RAISE EXCEPTION 'FIELD_WORK_RPC_REQUIRED: Batch work entries must be changed through the field work RPCs.';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_work_guard_old_path() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER field_work_guard_jar BEFORE INSERT OR UPDATE OR DELETE ON public.job_applied_records
  FOR EACH ROW EXECUTE FUNCTION public._field_work_guard_old_path();
CREATE TRIGGER field_work_guard_jarf BEFORE INSERT OR UPDATE OR DELETE ON public.job_applied_record_fields
  FOR EACH ROW EXECUTE FUNCTION public._field_work_guard_old_path();
CREATE TRIGGER field_work_guard_crew BEFORE INSERT OR UPDATE OR DELETE ON public.job_applied_record_crew
  FOR EACH ROW EXECUTE FUNCTION public._field_work_guard_old_path();
CREATE TRIGGER field_work_guard_segments BEFORE INSERT OR UPDATE OR DELETE ON public.job_applied_record_segments
  FOR EACH ROW EXECUTE FUNCTION public._field_work_guard_old_path();

CREATE FUNCTION public._field_work_reviews_append_only()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
BEGIN
  RAISE EXCEPTION 'FIELD_WORK_REVIEW_HISTORY_APPEND_ONLY: Review history cannot be changed or deleted.';
END;
$function$;
REVOKE ALL ON FUNCTION public._field_work_reviews_append_only() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER field_work_reviews_append_only BEFORE UPDATE OR DELETE ON public.job_applied_record_reviews
  FOR EACH ROW EXECUTE FUNCTION public._field_work_reviews_append_only();

CREATE FUNCTION public._field_work_validate_segments()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_record_id uuid; v_job_id uuid; v_path text; v_record_field_id uuid; v_field_id uuid; v_acres numeric;
  v_start timestamptz; v_spray_date date; v_count integer; v_sum numeric;
BEGIN
  IF TG_TABLE_NAME='job_applied_records' THEN v_record_id:=COALESCE(NEW.id,OLD.id);
  ELSIF TG_TABLE_NAME='job_applied_record_fields' THEN v_record_id:=COALESCE(NEW.application_record_id,OLD.application_record_id);
  ELSE
    SELECT application_record_id INTO v_record_id FROM public.job_applied_record_fields
      WHERE id=COALESCE(NEW.record_field_id,OLD.record_field_id);
  END IF;
  SELECT r.job_id,j.stock_path,f.id,f.field_id,f.applied_acres,r.start_at,r.spray_date
    INTO v_job_id,v_path,v_record_field_id,v_field_id,v_acres,v_start,v_spray_date
    FROM public.job_applied_records r JOIN public.jobs j ON j.id=r.job_id
    LEFT JOIN public.job_applied_record_fields f ON f.application_record_id=r.id WHERE r.id=v_record_id;
  IF v_job_id IS NULL OR v_path<>'batch' THEN RETURN NULL; END IF;
  SELECT count(*),COALESCE(sum(s.applied_acres),0) INTO v_count,v_sum
    FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id=s.record_field_id
    WHERE f.application_record_id=v_record_id;
  IF v_count>0 AND v_sum IS DISTINCT FROM v_acres THEN
    RAISE EXCEPTION 'FIELD_PASS_SEGMENT_TOTAL: Segment acres must equal the pass acres.';
  END IF;
  IF v_acres>0 AND v_field_id IS NULL THEN RAISE EXCEPTION 'FIELD_PASS_FIELD_REQUIRED: Positive acres require a named field.'; END IF;
  IF v_spray_date IS DISTINCT FROM (v_start AT TIME ZONE 'America/Chicago')::date THEN
    RAISE EXCEPTION 'FIELD_PASS_DATE_SERVER_SET: Spray date must match the Central date of the pass start.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.job_applied_record_segments s
      JOIN public.job_applied_record_fields f ON f.id=s.record_field_id
      JOIN public.field_loads l ON l.id=s.load_id
      JOIN public.field_load_revisions rev ON rev.id=s.sprayed_revision_id
      WHERE f.application_record_id=v_record_id AND (rev.load_id<>s.load_id OR NOT EXISTS(
        SELECT 1 FROM public.field_load_jobs lj WHERE lj.load_id=s.load_id AND lj.job_id=v_job_id))) THEN
    RAISE EXCEPTION 'FIELD_PASS_SEGMENT_LINK: Each segment must reference a revision on a load linked to this job.';
  END IF;
  -- Sol r12 HIGH 5 (Mason "Block all 4 now"): a pass's rig must be the rig that carried every load it sprayed.
  IF EXISTS (SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      JOIN public.job_applied_record_segments s ON s.record_field_id=f.id JOIN public.field_loads l ON l.id=s.load_id
      WHERE r.id=v_record_id AND r.vehicle_id IS DISTINCT FROM l.vehicle_id) THEN -- Astra r1 #7: a blank rig is a mismatch too
    RAISE EXCEPTION 'FIELD_PASS_RIG_MISMATCH: Choose the rig that carried the load this pass sprayed.';
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_work_validate_segments() FROM PUBLIC,anon,authenticated,service_role;
CREATE CONSTRAINT TRIGGER field_work_validate_segments_jar AFTER INSERT OR UPDATE ON public.job_applied_records
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public._field_work_validate_segments();
CREATE CONSTRAINT TRIGGER field_work_validate_segments_jarf AFTER INSERT OR UPDATE OR DELETE ON public.job_applied_record_fields
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public._field_work_validate_segments();
CREATE CONSTRAINT TRIGGER field_work_validate_segments_segment AFTER INSERT OR UPDATE OR DELETE ON public.job_applied_record_segments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public._field_work_validate_segments();

CREATE FUNCTION public._field_work_advance_on_load_link()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.jobs WHERE id = NEW.job_id AND stock_path = 'batch' AND status = 'scheduled') THEN
    -- Taha review MED 3: the PO/stock lock before the hold-sync trigger locks stock rows, as complete_job does.
    PERFORM pg_advisory_xact_lock(73492009);
    UPDATE public.jobs SET status = 'in_progress'
     WHERE id = NEW.job_id AND stock_path = 'batch' AND status = 'scheduled';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_work_advance_on_load_link() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER field_work_advance_on_first_load AFTER INSERT ON public.field_load_jobs
  FOR EACH ROW EXECUTE FUNCTION public._field_work_advance_on_load_link();

CREATE OR REPLACE FUNCTION public.correct_field_load(
  p_load_id uuid,p_expected_revision_id uuid,p_reason text,p_inputs jsonb,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_fp text; v_replay jsonb; v_result jsonb; v_linked boolean;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active
      AND (p.role='admin' OR (p.role='sales_rep' AND NOT coalesce('jobs'=ANY(p.denied_pages),false)) OR p.role='applicator')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED' USING ERRCODE='22023'; END IF;
  IF p_load_id IS NULL OR p_expected_revision_id IS NULL OR NULLIF(btrim(p_reason),'') IS NULL THEN
    RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_INVALID: Enter a reason and at least one corrected load input.';
  END IF;
  IF jsonb_typeof(p_inputs) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'FIELD_LOAD_INPUTS_INVALID: inputs must be a JSON array';
  END IF;
  IF jsonb_array_length(p_inputs)=0 THEN
    RAISE EXCEPTION 'FIELD_LOAD_INPUTS_INVALID: at least one input is required';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_inputs) e WHERE (e->>'amount')::numeric<0) THEN RAISE EXCEPTION 'FIELD_LOAD_INPUT_AMOUNT_INVALID'; END IF;
  SELECT l.work_ever_linked_at IS NOT NULL INTO v_linked FROM public.field_loads l WHERE l.id=p_load_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
  -- Luna r17 MED 4: the linked-load admin rule is checked after the lock below, so a retry of a correction that
  -- committed before a pass linked the load still gets its saved result.
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'load_id',p_load_id,
    'expected_revision_id',p_expected_revision_id,'reason',btrim(p_reason),'inputs',p_inputs));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'correct_field_load',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay->'result') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
    IF NOT public._field_work_is_office(v_actor) AND NOT EXISTS(SELECT 1 FROM public.field_loads l WHERE l.id=p_load_id AND l.confirmed_by=v_actor)
      AND NOT EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id=lj.job_id
        WHERE lj.load_id=p_load_id AND (j.status IN ('scheduled','in_progress')
          OR (j.status IN ('completed','invoiced') AND j.completed_at>=now()-interval '7 days'))
          AND (public._is_job_applicator(lj.job_id) OR public._is_dispatched_to_me(lj.job_id))) THEN
      RAISE EXCEPTION 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE';
    END IF;
    RETURN v_replay->'result';
  END IF;
  -- Codex App P2: also lock every job that took carryover from this load (down any chain), in the same id order, so a
  -- downstream close and this correction serialize and FIELD_LOAD_CARRY_FILED below reads their status under the lock.
  PERFORM j.id FROM public.jobs j WHERE j.id IN (
      SELECT lj.job_id FROM public.field_load_jobs lj WHERE lj.load_id=p_load_id
      UNION SELECT lj.job_id FROM public.field_load_jobs lj WHERE lj.load_id IN (
        WITH RECURSIVE down AS (
          SELECT l.id FROM public.field_loads l WHERE l.carried_in_from_load_id=p_load_id AND l.carried_in_gallons>0
          UNION SELECT l.id FROM public.field_loads l JOIN down d ON l.carried_in_from_load_id=d.id AND l.carried_in_gallons>0)
        SELECT id FROM down))
    ORDER BY j.id FOR NO KEY UPDATE;
  PERFORM 1 FROM public.field_loads l WHERE l.id=p_load_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
  -- Astra r3 #11: re-check the caller after the lock wait, so an account deactivated meanwhile cannot change stock.
  IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active
      AND (p.role='admin' OR (p.role='sales_rep' AND NOT coalesce('jobs'=ANY(p.denied_pages),false)) OR p.role='applicator')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  -- Security review (2.1 gap): a crew member corrects only a load they confirmed or one on a job they hold now (job
  -- applicator, or an open dispatch); the office may correct any.
  IF NOT public._field_work_is_office(v_actor) AND NOT EXISTS(SELECT 1 FROM public.field_loads l WHERE l.id=p_load_id AND l.confirmed_by=v_actor)
     AND NOT EXISTS(SELECT 1 FROM public.field_load_jobs lj WHERE lj.load_id=p_load_id
       AND (public._is_job_applicator(lj.job_id) OR public._field_work_my_dispatch(lj.job_id,NULL,true))) THEN
    RAISE EXCEPTION 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE';
  END IF;
  SELECT l.work_ever_linked_at IS NOT NULL INTO v_linked FROM public.field_loads l WHERE l.id=p_load_id;
  IF v_linked AND NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.role='admin' AND p.is_active) THEN
    RAISE EXCEPTION 'FIELD_LOAD_LINKED_CORRECTION_ADMIN: Once a load has work linked, only an admin can correct it.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id=lj.job_id
       WHERE lj.load_id=p_load_id AND (j.stock_path<>'batch' OR j.status NOT IN ('scheduled','in_progress') OR j.deleted_at IS NOT NULL OR j.invoice_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'FIELD_LOAD_JOB_NOT_OPEN_BATCH';
  END IF;
  IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.blend_tickets bt ON bt.job_id=lj.job_id
      JOIN public.invoices i ON i.blend_ticket_id=bt.id WHERE lj.load_id=p_load_id AND i.deleted_at IS NULL
       AND COALESCE(i.status,'') NOT IN ('voided','cancelled')) THEN RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED'; END IF;
  -- Sol r12 HIGH 2 (Mason "Block all 4 now"): a closed job already filed a dose from this tank's carryover (directly or down a chain).
  IF EXISTS(WITH RECURSIVE down AS (
        SELECT l.id FROM public.field_loads l WHERE l.carried_in_from_load_id=p_load_id AND l.carried_in_gallons>0
        UNION SELECT l.id FROM public.field_loads l JOIN down d ON l.carried_in_from_load_id=d.id AND l.carried_in_gallons>0)
      -- Astra r3 #5: only a closed job that filed a dose from a tank in the chain (an active positive-acre pass sprayed it,
      -- not ended unsprayed) blocks; a mere link or an unsprayed end does not.
      SELECT 1 FROM down JOIN public.job_applied_record_segments s ON s.load_id=down.id AND s.applied_acres>0
        JOIN public.job_applied_record_fields f ON f.id=s.record_field_id JOIN public.job_applied_records r ON r.id=f.application_record_id
        JOIN public.jobs j ON j.id=r.job_id
       WHERE j.status IN ('completed','invoiced') AND j.field_ended_unsprayed_at IS NULL AND r.review_decision IS DISTINCT FROM 'removed') THEN
    RAISE EXCEPTION 'FIELD_LOAD_CARRY_FILED: A job that took carryover from this load is already closed. Correcting this load is not supported yet.';
  END IF;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'correct_field_load',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  v_result:=public._field_load_create_revision(p_load_id,p_expected_revision_id,'correct',p_reason,p_inputs,v_actor);
  PERFORM public.save_idempotency(p_idempotency_key,'correct_field_load',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'correct_field_load',v_fp);
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.correct_field_load(uuid,uuid,text,jsonb,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.correct_field_load(uuid,uuid,text,jsonb,text) TO authenticated;

CREATE OR REPLACE VIEW public.jobs_crew WITH (security_barrier = true) AS
SELECT jobs.id,jobs.job_number,jobs.customer_id,jobs.status,jobs.job_date,jobs.scheduled_time,jobs.applicator_id,jobs.vehicle_id,
  jobs.recipe_id,jobs.notes,jobs.tags,jobs.batch_id,jobs.season,jobs.total_acres,jobs.invoice_id,jobs.created_by,jobs.deleted_at,
  jobs.created_at,jobs.updated_at,jobs.priority,jobs.estimated_hours,jobs.quote_id,jobs.quote_section_id,jobs.application_service_id,
  jobs.call_date,jobs.date_proposed,jobs.time_proposed,jobs.schedule_date,jobs.date_expires,jobs.consultant_id,jobs.loader_comment,
  jobs.additional_info,jobs.applied_acres,jobs.updated_by,jobs.printed_at,jobs.remaining_acres,jobs.ground_crew_id,jobs.batch_ref,
  jobs.last_printed_by,jobs.carrier_rate_gpa,jobs.loader_tank_capacity,jobs.completed_at,jobs.field_work_done_at
FROM public.jobs jobs
WHERE (SELECT r.rolbypassrls FROM pg_catalog.pg_roles r WHERE r.rolname=current_user)
   OR public.is_admin() OR public.is_sales_rep() OR public._is_job_applicator(jobs.id) OR public._is_dispatched_to_me(jobs.id);
ALTER VIEW public.jobs_crew OWNER TO postgres;
REVOKE ALL ON public.jobs_crew FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.jobs_crew TO authenticated,service_role;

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
    'rei_hours',COALESCE(jc.rei_hours,p.rei_hours),'phi_days',COALESCE(jc.phi_days,p.phi_days),'signal_word',p.signal_word,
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
-- caller-analysis: get_job_proof_data :: grants unchanged from 20270225193000 (REVOKE PUBLIC/anon, re-GRANT authenticated); FieldApplicationInvoice.tsx preview and per-recipient send run as authenticated and keep EXECUTE
REVOKE EXECUTE ON FUNCTION public.get_job_proof_data(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_job_proof_data(uuid,uuid) TO authenticated,service_role;

DO $postflight$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.job_applied_record_segments'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.job_applied_record_reviews'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.field_job_acre_closures'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.field_job_price_snapshots'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.field_job_service_rate_snapshots'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.restricted_use_state_prompts'::regclass) THEN
    RAISE EXCEPTION 'FIELD_WORK_ENTRIES_POSTFLIGHT: every new table must have RLS enabled';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='field_work_one_field_jar' AND tgdeferrable AND tginitdeferred)
     OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='field_work_validate_segments_segment' AND tgdeferrable AND tginitdeferred)
     OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='field_work_advance_on_first_load') THEN
    RAISE EXCEPTION 'FIELD_WORK_ENTRIES_POSTFLIGHT: required deferred or status triggers are missing';
  END IF;
END
$postflight$;


CREATE FUNCTION public.save_field_work_pass(
  p_job_id uuid, p_pass jsonb, p_record_id uuid DEFAULT NULL,
  p_expected_version integer DEFAULT NULL, p_load_finished jsonb DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid(); v_job public.jobs%ROWTYPE; v_existing public.job_applied_records%ROWTYPE;
  v_fingerprint text; v_replay jsonb; v_result jsonb; v_record_id uuid; v_field_id uuid;
  v_start timestamptz; v_end timestamptz; v_spray_date date; v_acres numeric; v_acres_left numeric;
  v_field_note text; v_extra boolean := false; v_added_under uuid;
  v_segments jsonb; v_segment jsonb; v_load_id uuid; v_revision uuid; v_observed uuid;
  v_segment_acres numeric; v_segment_total numeric := 0; v_application_record_field_id uuid;
  v_current_field uuid; v_current_date date; v_current_acres numeric;
  v_member_id uuid; v_member record; v_gauge jsonb; v_gauge_load public.field_loads%ROWTYPE;
  v_exceeds boolean; v_lock_count integer; v_review_reset boolean; v_rate numeric;
  v_rup jsonb; v_rup_count bigint; v_receipt jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before saving field work.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.' USING ERRCODE = '22023';
  END IF;
  IF p_pass IS NULL OR jsonb_typeof(p_pass) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'FIELD_PASS_INVALID: Pass details must be an object.';
  END IF;
  v_job := public._field_work_assert_access(p_job_id, v_actor, false);
  IF p_record_id IS NOT NULL AND (p_expected_version IS NULL OR p_expected_version < 1) THEN
    RAISE EXCEPTION 'FIELD_PASS_CHANGED: Reload this pass before editing it.';
  END IF;
  IF p_record_id IS NULL AND p_expected_version IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_PASS_INVALID: A new pass cannot include an expected version.';
  END IF;
  IF COALESCE(p_pass->>'start_at','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN
    RAISE EXCEPTION 'FIELD_PASS_TIME_INVALID: Start time must be an ISO date and time with its UTC offset.';
  END IF;
  v_start := (p_pass->>'start_at')::timestamptz;
  IF COALESCE(p_pass->>'end_at','') <> '' THEN
    IF p_pass->>'end_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN
      RAISE EXCEPTION 'FIELD_PASS_TIME_INVALID: End time must be an ISO date and time with its UTC offset.';
    END IF;
    v_end := (p_pass->>'end_at')::timestamptz;
  END IF;
  IF v_end IS NOT NULL AND v_end < v_start THEN RAISE EXCEPTION 'FIELD_PASS_TIME_INVALID: End time cannot be before start time.'; END IF;
  -- Astra r3 #6: a late office paper entry names who really sprayed, with what rig and crew, even if since deactivated
  -- or retired; crew saving their own work must be active.
  IF NULLIF(p_pass->>'applicator_id','') IS NULL THEN
    RAISE EXCEPTION 'FIELD_PASS_APPLICATOR_INVALID: Choose an active applicator for the pass.';
  END IF;
  IF NOT public._field_work_is_office(v_actor) AND (p_pass->>'applicator_id')::uuid IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'FIELD_PASS_APPLICATOR_SCOPE: You can only save work under your own applicator name.';
  END IF;
  v_spray_date := (v_start AT TIME ZONE 'America/Chicago')::date;
  v_field_id := NULLIF(p_pass->>'field_id','')::uuid;
  v_field_note := NULLIF(btrim(p_pass->>'extra_field_note'),'');
  v_acres := COALESCE(public._field_work_parse_finite_numeric(NULLIF(p_pass->>'applied_acres','')), 0);
  v_acres_left := public._field_work_parse_finite_numeric(NULLIF(p_pass->>'acres_left',''));
  IF v_acres < 0 THEN
    RAISE EXCEPTION 'FIELD_PASS_ACRES_INVALID: Applied acres must be zero or greater.';
  END IF;
  IF v_acres_left < 0 THEN RAISE EXCEPTION 'FIELD_PASS_ACRES_INVALID: Acres left must be zero or greater.'; END IF;
  -- Sol r15 HIGH 3 (Mason "Fix both"): the pass records the rate it was sprayed at; omitted, it keeps its saved rate or
  -- takes the job's, so a paper pass entered after a job-rate change can carry its own.
  v_rate := public._field_work_parse_finite_numeric(NULLIF(p_pass->>'carrier_rate_gpa',''));
  IF v_rate IS NOT NULL AND v_rate <= 0 THEN RAISE EXCEPTION 'FIELD_PASS_RATE_INVALID: Gallons per acre must be greater than zero.'; END IF;
  v_segments := COALESCE(p_pass->'segments','[]'::jsonb);
  -- An edit that omits segments would otherwise delete the pass's load attribution; require them explicitly.
  IF p_record_id IS NOT NULL AND NOT (p_pass ? 'segments') AND EXISTS(SELECT 1 FROM public.job_applied_record_segments s
      JOIN public.job_applied_record_fields f ON f.id=s.record_field_id
      -- Luna r17 LOW 15: only a pass on this (access-checked) job is probed.
      JOIN public.job_applied_records r0 ON r0.id=f.application_record_id AND r0.job_id=p_job_id
      WHERE f.application_record_id=p_record_id) THEN
    RAISE EXCEPTION 'FIELD_PASS_SEGMENTS_REQUIRED: Send this pass''s load segments with the edit.';
  END IF;
  IF jsonb_typeof(v_segments) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'FIELD_PASS_SEGMENTS_INVALID: Segments must be a JSON array.'; END IF;
  IF p_pass ? 'rup_values' AND jsonb_typeof(p_pass->'rup_values') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'FIELD_PASS_RUP_INVALID: Restricted-use answers must be an array.';
  END IF;

  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id',v_actor,'job_id',p_job_id,'pass',p_pass,'record_id',p_record_id,
    'expected_version',p_expected_version,'load_finished',p_load_finished));
  v_replay := public.check_idempotency_intent(p_idempotency_key,'save_field_work_pass',v_actor,v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay->'result') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY_RESULT: Saved retry result is invalid.'; END IF;
    RETURN v_replay->'result';
  END IF;
  v_receipt := public._field_work_receipt(p_idempotency_key,'save_field_work_pass',v_fingerprint);
  IF v_receipt IS NOT NULL THEN RETURN v_receipt; END IF;

  -- Codex App P2: a gauge takes the gauge load's rig lock first, like record_field_load_leftover and confirm_field_load
  -- (rig, then jobs, then loads), so a 'carried' gauge and the rig's next load confirm serialize.
  IF p_load_finished IS NOT NULL THEN
    PERFORM 1 FROM public.vehicles v WHERE v.id=(SELECT l.vehicle_id FROM public.field_loads l
      WHERE l.id=NULLIF(p_load_finished->>'load_id','')::uuid) FOR NO KEY UPDATE;
  END IF;
  -- Lock every job affected by this pass or by a shared segment/gauge load, then all loads by id.
  PERFORM j.id FROM public.jobs j WHERE j.id = p_job_id OR j.id IN (
    SELECT lj.job_id FROM public.field_load_jobs lj WHERE lj.load_id IN (
      SELECT NULLIF(s->>'load_id','')::uuid FROM jsonb_array_elements(v_segments) s
      UNION SELECT NULLIF(p_load_finished->>'load_id','')::uuid WHERE p_load_finished IS NOT NULL))
    ORDER BY j.id FOR NO KEY UPDATE;
  SELECT count(*) INTO v_lock_count FROM public.jobs j WHERE j.id = p_job_id;
  IF v_lock_count <> 1 THEN RAISE EXCEPTION 'FIELD_WORK_JOB_NOT_FOUND: This job is unavailable.'; END IF;
  v_job := public._field_work_assert_access(p_job_id,v_actor,false);
  v_replay := public.check_idempotency_intent(p_idempotency_key,'save_field_work_pass',v_actor,v_fingerprint);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  v_receipt := public._field_work_receipt(p_idempotency_key,'save_field_work_pass',v_fingerprint);
  IF v_receipt IS NOT NULL THEN RETURN v_receipt; END IF;
  v_job := public._field_work_assert_access(p_job_id,v_actor,true);
  -- Astra r3 #11 / Luna r18 MED: applicator and rig are checked after the replay lookup and the lock wait, so a
  -- retry of a committed save still gets its receipt after either is deactivated.
  -- Astra r4 #17: so is the crew's own-name rule, in case the caller's role changed while waiting.
  IF NOT public._field_work_is_office(v_actor) AND (p_pass->>'applicator_id')::uuid IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'FIELD_PASS_APPLICATOR_SCOPE: You can only save work under your own applicator name.';
  END IF;
  IF NULLIF(p_pass->>'applicator_id','') IS NULL OR NOT EXISTS(SELECT 1 FROM public.profiles p
      WHERE p.id=(p_pass->>'applicator_id')::uuid AND p.role='applicator' AND (p.is_active OR public._field_work_is_office(v_actor))) THEN
    RAISE EXCEPTION 'FIELD_PASS_APPLICATOR_INVALID: Choose an active applicator for the pass.';
  END IF;
  IF NULLIF(p_pass->>'vehicle_id','') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.vehicles v
      WHERE v.id=(p_pass->>'vehicle_id')::uuid AND (v.status='active' OR public._field_work_is_office(v_actor))) THEN
    RAISE EXCEPTION 'FIELD_PASS_RIG_INVALID: Choose an active rig for the pass.';
  END IF;
  -- Luna r18 HIGH (checked after the replay lookup, Luna r19 MED, so a retry survives a deactivated prompt): each answer must name an active prompt for the field's state (and, if given, a restricted-use
  -- product), once, with a text value; the stored prompt key and label come from the prompt, not the phone.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(p_pass->'rup_values','[]'::jsonb)) e
      WHERE jsonb_typeof(e) IS DISTINCT FROM 'object' OR jsonb_typeof(e->'value') IS DISTINCT FROM 'string'
        OR COALESCE(e->>'prompt_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        OR (NULLIF(e->>'product_id','') IS NOT NULL AND e->>'product_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')) THEN
    RAISE EXCEPTION 'FIELD_PASS_RUP_INVALID: Each restricted-use answer needs a prompt and a text value.';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('prompt_id',rp.id,'field_key',rp.field_key,'label',rp.label,
      'product_id',NULLIF(x.e->>'product_id','')::uuid,'value',x.e->>'value') ORDER BY x.ord),'[]'::jsonb), count(*)
    INTO v_rup, v_rup_count
    FROM jsonb_array_elements(COALESCE(p_pass->'rup_values','[]'::jsonb)) WITH ORDINALITY x(e,ord)
    JOIN public.fields fld ON fld.id=v_field_id
    JOIN public.restricted_use_state_prompts rp ON rp.id=(x.e->>'prompt_id')::uuid AND rp.is_active AND rp.state=fld.state
   WHERE NULLIF(x.e->>'product_id','') IS NULL
      OR EXISTS(SELECT 1 FROM public.products pr WHERE pr.id=(x.e->>'product_id')::uuid AND pr.is_rup);
  IF v_rup_count<>jsonb_array_length(COALESCE(p_pass->'rup_values','[]'::jsonb))
     OR (SELECT count(*) FROM (SELECT DISTINCT e->>'prompt_id',COALESCE(e->>'product_id','') FROM jsonb_array_elements(v_rup) e) d)<>v_rup_count THEN
    RAISE EXCEPTION 'FIELD_PASS_RUP_INVALID: A restricted-use answer names a prompt not active for this field''s state, a product that is not restricted-use, or repeats an answer.';
  END IF;
  -- Astra r2 #8: the tanks upstream in their carry chains too (as close locks them), since this save stamps them.
  PERFORM l.id FROM public.field_loads l WHERE l.id IN (
    WITH RECURSIVE chain AS (
      SELECT NULLIF(s->>'load_id','')::uuid AS id FROM jsonb_array_elements(v_segments) s
      UNION SELECT NULLIF(p_load_finished->>'load_id','')::uuid WHERE p_load_finished IS NOT NULL
      UNION
      SELECT up.carried_in_from_load_id FROM public.field_loads up JOIN chain c ON c.id=up.id
       WHERE up.carried_in_from_load_id IS NOT NULL AND up.carried_in_gallons>0)
    SELECT id FROM chain)
    ORDER BY l.id FOR UPDATE;

  IF p_record_id IS NOT NULL THEN
    SELECT r.* INTO v_existing FROM public.job_applied_records r WHERE r.id = p_record_id AND r.job_id = p_job_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_PASS_NOT_FOUND: This work pass is unavailable.'; END IF;
    IF v_existing.entry_version IS DISTINCT FROM p_expected_version THEN RAISE EXCEPTION 'FIELD_PASS_CHANGED: This pass changed on another device. Reload it.'; END IF;
    -- Sol r8 HIGH 3 (Mason "Yes, same rule"): other office users edit only as an admin or the job's creator, like removal.
    IF v_existing.created_by IS DISTINCT FROM v_actor AND v_existing.applicator_id IS DISTINCT FROM v_actor
       AND NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active AND p.role='admin')
       AND NOT (public._field_work_is_office(v_actor)
                AND EXISTS(SELECT 1 FROM public.jobs j WHERE j.id=p_job_id AND j.created_by=v_actor)) THEN
      RAISE EXCEPTION 'FIELD_PASS_EDITOR: Only an admin, the job''s creator, whoever entered this pass or its named applicator can edit it.';
    END IF;
    -- Sol r10 HIGH 1: an edit must not quietly undo the office's removal and count the acres again.
    IF v_existing.review_decision='removed' THEN
      RAISE EXCEPTION 'FIELD_PASS_REMOVED: The office removed this pass. Ask the office to undo the removal before editing it.';
    END IF;
    SELECT f.field_id,r.spray_date,f.applied_acres,f.extra_added_under_customer_id
      INTO v_current_field,v_current_date,v_current_acres,v_added_under
      FROM public.job_applied_record_fields f JOIN public.job_applied_records r ON r.id=f.application_record_id
     WHERE f.application_record_id=p_record_id;
  END IF;
  -- Sol r16 HIGH 1: a crew sent to one field of a split job records passes on its own open fields only (an unplanned
  -- extra stays allowed under its open assignment); the job's applicator and the office are not limited.
  IF NOT public._field_work_is_office(v_actor) AND NOT public._is_job_applicator(p_job_id) AND EXISTS (
      SELECT 1 FROM public.job_fields jf WHERE jf.job_id=p_job_id AND jf.field_id IN (v_field_id,v_current_field)
        AND NOT public._field_work_my_dispatch(p_job_id,jf.field_id,true)) THEN
    RAISE EXCEPTION 'FIELD_WORK_FIELD_SCOPE: This field is not assigned to you on this job.';
  END IF;
  IF v_field_id IS NOT NULL THEN
    -- Astra r2 #13: split writers hold the field row FOR UPDATE; share-lock the target and planned fields (id order) so
    -- extra eligibility and the stored payer read one committed split.
    PERFORM 1 FROM public.fields fl WHERE fl.id=v_field_id OR fl.id IN (SELECT jf.field_id FROM public.job_fields jf WHERE jf.job_id=p_job_id)
      ORDER BY fl.id FOR SHARE;
    -- A saved extra stays an extra on its stored payer even if the office later plans the field.
    IF p_record_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.job_applied_record_fields f
        WHERE f.application_record_id=p_record_id AND f.field_id=v_field_id AND f.extra_field) THEN
      v_extra := true;
    ELSIF NOT EXISTS (SELECT 1 FROM public.job_fields jf WHERE jf.job_id=p_job_id AND jf.field_id=v_field_id) THEN
      -- Luna r22 LOW 7: a crew's newly named extra must still be an active field, as the picker shows.
      IF public._field_work_is_office(v_actor) OR (EXISTS(SELECT 1 FROM public.fields fa WHERE fa.id=v_field_id AND fa.is_active)
          AND public._field_work_extra_eligible(p_job_id,v_field_id,v_spray_date)) THEN
        v_extra := true;
      ELSE
        RAISE EXCEPTION 'FIELD_EXTRA_NOT_ELIGIBLE: This field is not available for the job payer group.';
      END IF;
      -- Astra r2 #12: a planned pass whose field left the plan has no stored payer yet; resolve it now.
      IF v_extra AND (p_record_id IS NULL OR v_current_field IS DISTINCT FROM v_field_id OR v_added_under IS NULL) THEN
        v_added_under:=COALESCE(public._field_work_extra_payer(p_job_id,v_field_id,v_spray_date),
          CASE WHEN public._field_work_is_office(v_actor) THEN v_job.customer_id END);
      END IF;
    END IF;
  ELSIF v_field_note IS NULL THEN
    RAISE EXCEPTION 'FIELD_PASS_FIELD_REQUIRED: Choose a field or enter a note for the location.';
  END IF;
  IF v_field_id IS NULL THEN v_extra := false; END IF;

  FOR v_segment IN SELECT value FROM jsonb_array_elements(v_segments)
  LOOP
    v_load_id := NULLIF(v_segment->>'load_id','')::uuid;
    v_revision := NULLIF(v_segment->>'sprayed_revision_id','')::uuid;
    v_observed := NULLIF(v_segment->>'observed_revision_id','')::uuid;
    v_segment_acres := public._field_work_parse_finite_numeric(NULLIF(v_segment->>'applied_acres',''));
    IF v_load_id IS NULL OR v_revision IS NULL OR v_observed IS NULL OR v_segment_acres IS NULL OR v_segment_acres <= 0 THEN
      RAISE EXCEPTION 'FIELD_PASS_SEGMENT_INVALID: Each load segment needs a load, revision, observed revision, and positive acres.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.field_load_jobs lj WHERE lj.load_id=v_load_id AND lj.job_id=p_job_id) THEN
      RAISE EXCEPTION 'FIELD_PASS_LOAD_SCOPE: This load is not linked to the job.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.field_load_revisions r WHERE r.id=v_revision AND r.load_id=v_load_id) THEN
      RAISE EXCEPTION 'FIELD_PASS_SEGMENT_INVALID: The sprayed revision does not belong to this load.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.field_loads l WHERE l.id=v_load_id AND l.current_revision_id=v_observed) THEN
      RAISE EXCEPTION 'FIELD_LOAD_CHANGED: This load changed. Reload its current mix before saving.';
    END IF;
    v_segment_total := v_segment_total + v_segment_acres;
  END LOOP;
  IF jsonb_array_length(v_segments) > 0 THEN v_acres := v_segment_total; END IF;
  IF v_acres > 0 AND v_field_id IS NULL THEN RAISE EXCEPTION 'FIELD_PASS_FIELD_REQUIRED: Applied acres require a named field.'; END IF;

  PERFORM set_config('crx.field_work_entry',p_job_id::text,true);
  IF p_record_id IS NULL THEN
    INSERT INTO public.job_applied_records(job_id,applicator_id,vehicle_id,application_date,spray_date,start_at,end_at,
      applied_acres,notes,created_by,entry_source,start_weather_time,start_temp_f,start_wind_direction,start_wind_mph,
      start_humidity_pct,start_weather_source,end_weather_time,end_temp_f,end_wind_direction,end_wind_mph,end_humidity_pct,
      end_weather_source,beginning_tach,end_tach,carrier_rate_gpa)
    VALUES (p_job_id,NULLIF(p_pass->>'applicator_id','')::uuid,NULLIF(p_pass->>'vehicle_id','')::uuid,
      v_spray_date,v_spray_date,v_start,v_end,v_acres,NULLIF(p_pass->>'notes',''),v_actor,
      CASE WHEN public._field_work_is_office(v_actor) THEN 'office' ELSE 'phone' END,
      NULLIF(p_pass#>>'{start_weather,time}','')::time,public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{start_weather,temp_f}','')),
      NULLIF(p_pass#>>'{start_weather,wind_direction}',''),public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{start_weather,wind_mph}','')),
      public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{start_weather,humidity_pct}','')),NULLIF(p_pass#>>'{start_weather,source}',''),
      NULLIF(p_pass#>>'{end_weather,time}','')::time,public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{end_weather,temp_f}','')),
      NULLIF(p_pass#>>'{end_weather,wind_direction}',''),public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{end_weather,wind_mph}','')),
      public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{end_weather,humidity_pct}','')),NULLIF(p_pass#>>'{end_weather,source}',''),
      public._field_work_parse_finite_numeric(NULLIF(p_pass->>'beginning_tach','')),public._field_work_parse_finite_numeric(NULLIF(p_pass->>'end_tach','')),
      COALESCE(v_rate,v_job.carrier_rate_gpa))
    RETURNING id INTO v_record_id;
  ELSE
    v_record_id := p_record_id; -- v_current_* and v_added_under were read under the row lock above; never re-read here.
    -- Astra r3 #8: the rate this edit stores, computed once, so a repaired missing or zero rate also clears a kept review.
    v_rate := COALESCE(v_rate,NULLIF(v_existing.carrier_rate_gpa,0),v_job.carrier_rate_gpa);
    -- Astra r2: an office review covers what it saw; a new field, date, acres, applicator, rig or load split clears it.
    v_review_reset := v_current_field IS DISTINCT FROM v_field_id OR v_current_date IS DISTINCT FROM v_spray_date
      OR v_current_acres IS DISTINCT FROM v_acres
      OR v_existing.applicator_id IS DISTINCT FROM NULLIF(p_pass->>'applicator_id','')::uuid
      OR v_existing.vehicle_id IS DISTINCT FROM NULLIF(p_pass->>'vehicle_id','')::uuid
      OR v_existing.carrier_rate_gpa IS DISTINCT FROM v_rate
      OR COALESCE((SELECT jsonb_agg(jsonb_build_array(s.load_id,s.sprayed_revision_id,s.applied_acres) ORDER BY s.load_id,s.sprayed_revision_id,s.applied_acres)
           FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id=s.record_field_id
          WHERE f.application_record_id=p_record_id),'[]'::jsonb)
         IS DISTINCT FROM COALESCE((SELECT jsonb_agg(jsonb_build_array(NULLIF(e->>'load_id','')::uuid,NULLIF(e->>'sprayed_revision_id','')::uuid,
           public._field_work_parse_finite_numeric(NULLIF(e->>'applied_acres','')))
           ORDER BY NULLIF(e->>'load_id','')::uuid,NULLIF(e->>'sprayed_revision_id','')::uuid,public._field_work_parse_finite_numeric(NULLIF(e->>'applied_acres','')))
           FROM jsonb_array_elements(v_segments) e),'[]'::jsonb);
    UPDATE public.job_applied_records SET
      applicator_id=NULLIF(p_pass->>'applicator_id','')::uuid,
      vehicle_id=NULLIF(p_pass->>'vehicle_id','')::uuid, application_date=v_spray_date,spray_date=v_spray_date,
      start_at=v_start,end_at=v_end,applied_acres=v_acres,notes=NULLIF(p_pass->>'notes',''),
      start_weather_time=NULLIF(p_pass#>>'{start_weather,time}','')::time,start_temp_f=public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{start_weather,temp_f}','')),
      start_wind_direction=NULLIF(p_pass#>>'{start_weather,wind_direction}',''),start_wind_mph=public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{start_weather,wind_mph}','')),
      start_humidity_pct=public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{start_weather,humidity_pct}','')),start_weather_source=NULLIF(p_pass#>>'{start_weather,source}',''),
      end_weather_time=NULLIF(p_pass#>>'{end_weather,time}','')::time,end_temp_f=public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{end_weather,temp_f}','')),
      end_wind_direction=NULLIF(p_pass#>>'{end_weather,wind_direction}',''),end_wind_mph=public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{end_weather,wind_mph}','')),
      end_humidity_pct=public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{end_weather,humidity_pct}','')),end_weather_source=NULLIF(p_pass#>>'{end_weather,source}',''),
      beginning_tach=public._field_work_parse_finite_numeric(NULLIF(p_pass->>'beginning_tach','')),end_tach=public._field_work_parse_finite_numeric(NULLIF(p_pass->>'end_tach','')),
      entry_version=entry_version+1,
      -- A re-save fills a missing or zero snapshot (Codex App P2, Sol r15 MED); a sent rate replaces it.
      carrier_rate_gpa=v_rate,
      review_decision=CASE WHEN v_review_reset THEN NULL ELSE review_decision END,
      review_by=CASE WHEN v_review_reset THEN NULL ELSE review_by END,
      review_at=CASE WHEN v_review_reset THEN NULL ELSE review_at END,
      review_reason=CASE WHEN v_review_reset THEN NULL ELSE review_reason END
     WHERE id=p_record_id;
    DELETE FROM public.job_applied_record_fields WHERE application_record_id=p_record_id;
  END IF;
  INSERT INTO public.job_applied_record_fields(application_record_id,field_id,applied_acres,extra_field,
    extra_field_note,extra_added_under_customer_id,acres_left,resume_note,rup_values)
  VALUES (v_record_id,v_field_id,v_acres,v_extra,v_field_note,
    CASE WHEN v_extra THEN COALESCE(v_added_under,v_job.customer_id) END,
    v_acres_left,NULLIF(p_pass->>'resume_note',''),v_rup)
  RETURNING id INTO v_application_record_field_id;
  INSERT INTO public.job_applied_record_segments(record_field_id,load_id,sprayed_revision_id,applied_acres)
  SELECT v_application_record_field_id,NULLIF(s->>'load_id','')::uuid,NULLIF(s->>'sprayed_revision_id','')::uuid,
         NULLIF(s->>'applied_acres','')::numeric FROM jsonb_array_elements(v_segments) s;
  -- Astra r2 #8: a tank used only through carry-over was sprayed too, so mark every tank upstream in the chain.
  UPDATE public.field_loads l SET work_ever_linked_at=COALESCE(l.work_ever_linked_at,now())
   WHERE l.work_ever_linked_at IS NULL AND l.id IN (
     WITH RECURSIVE chain AS (
       SELECT s.load_id AS id FROM public.job_applied_record_segments s WHERE s.record_field_id=v_application_record_field_id
       UNION
       SELECT up.carried_in_from_load_id FROM public.field_loads up JOIN chain c ON c.id=up.id
        WHERE up.carried_in_from_load_id IS NOT NULL AND up.carried_in_gallons>0)
     SELECT id FROM chain);
  DELETE FROM public.job_applied_record_crew WHERE application_record_id=v_record_id;
  IF jsonb_typeof(COALESCE(p_pass->'crew_member_ids','[]'::jsonb)) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'FIELD_PASS_CREW_INVALID: Crew members must be an array.';
  END IF;
  FOR v_member_id IN SELECT value::text::uuid FROM jsonb_array_elements_text(COALESCE(p_pass->'crew_member_ids','[]'::jsonb))
  LOOP
    SELECT gm.id,gm.name AS member_name,gc.id AS crew_id,gc.name AS crew_name INTO v_member
      FROM public.ground_crew_members gm LEFT JOIN public.ground_crews gc ON gc.id=gm.crew_id
     WHERE gm.id=v_member_id AND (gm.is_active OR public._field_work_is_office(v_actor));
    IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_PASS_CREW_INVALID: A selected crew member is unavailable.'; END IF;
    INSERT INTO public.job_applied_record_crew(application_record_id,member_id,member_name_snapshot,crew_id_snapshot,crew_name_snapshot)
    VALUES(v_record_id,v_member.id,v_member.member_name,v_member.crew_id,v_member.crew_name);
  END LOOP;
  IF p_load_finished IS NOT NULL THEN
    IF jsonb_typeof(p_load_finished) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'FIELD_LOAD_LEFTOVER_INVALID: Gauge details must be an object.'; END IF;
    v_load_id := NULLIF(p_load_finished->>'load_id','')::uuid;
    v_observed := NULLIF(p_load_finished->>'observed_revision_id','')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.field_load_jobs lj WHERE lj.load_id=v_load_id AND lj.job_id=p_job_id) THEN
      RAISE EXCEPTION 'FIELD_PASS_LOAD_SCOPE: The gauge load is not linked to the job.';
    END IF;
    SELECT l.* INTO v_gauge_load FROM public.field_loads l WHERE l.id=v_load_id FOR UPDATE;
    IF NOT FOUND OR v_gauge_load.current_revision_id IS DISTINCT FROM v_observed
       OR v_gauge_load.leftover_recorded_revision_id IS NOT DISTINCT FROM v_observed THEN
      RAISE EXCEPTION 'FIELD_LOAD_CHANGED: This load changed. Reload its current mix before recording the gauge.';
    END IF;
    IF v_gauge_load.vehicle_id IS DISTINCT FROM NULLIF(p_pass->>'vehicle_id','')::uuid THEN -- Astra r2 #10
      RAISE EXCEPTION 'FIELD_PASS_RIG_MISMATCH: Record the gauge on a load this pass''s rig carried.';
    END IF;
    v_segment_acres := public._field_work_parse_finite_numeric(NULLIF(p_load_finished->>'leftover_gallons',''));
    IF v_segment_acres IS NULL OR v_segment_acres < 0
       OR COALESCE(p_load_finished->>'disposition','') NOT IN ('ran_dry','carried','to_tote','none') THEN
      RAISE EXCEPTION 'FIELD_LOAD_LEFTOVER_INVALID: Enter a valid leftover amount and disposition.';
    END IF;
    -- Luna r18 MED: carried-in mix is liquid in the tank too, so 'none' needs neither water nor carry.
    IF (p_load_finished->>'disposition'='none' AND (v_gauge_load.water_gallons<>0 OR v_gauge_load.carried_in_gallons<>0 OR v_segment_acres<>0))
       OR (p_load_finished->>'disposition'='ran_dry' AND v_segment_acres<>0)
       OR (p_load_finished->>'disposition' IN ('carried','to_tote') AND v_segment_acres=0) THEN
      RAISE EXCEPTION 'FIELD_LOAD_LEFTOVER_INVALID: The leftover amount does not match its disposition.';
    END IF;
    IF p_load_finished->>'disposition'='carried' AND EXISTS (SELECT 1 FROM public.field_loads newer
      WHERE newer.vehicle_id=v_gauge_load.vehicle_id AND (newer.confirmed_at,newer.id)>(v_gauge_load.confirmed_at,v_gauge_load.id)) THEN
      RAISE EXCEPTION 'FIELD_LOAD_CARRY_REQUIRES_LAST: Only the rig''s latest load can be marked carried.';
    END IF;
    IF v_gauge_load.carried_in_taken_by_load_id IS NOT NULL AND
      (v_gauge_load.leftover_gallons IS DISTINCT FROM v_segment_acres OR v_gauge_load.leftover_disposition IS DISTINCT FROM p_load_finished->>'disposition') THEN
      RAISE EXCEPTION 'FIELD_LOAD_CARRY_ALREADY_TAKEN: A later load already used this carry; leftover details cannot change.';
    END IF;
    -- Luna r17 MED 11: same shared-load invoice guard as record_field_load_leftover.
    IF EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id=lj.job_id
                WHERE lj.load_id=v_load_id AND (j.invoice_id IS NOT NULL OR j.status='invoiced'))
       OR EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.blend_tickets bt ON bt.job_id=lj.job_id
        JOIN public.invoices i ON i.blend_ticket_id=bt.id
        WHERE lj.load_id=v_load_id AND i.deleted_at IS NULL AND COALESCE(i.status,'') NOT IN ('voided','cancelled')) THEN
      RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED: A job sharing this load is already invoiced, so its leftover cannot change.';
    END IF;
    v_exceeds := v_segment_acres > v_gauge_load.finished_gallons + v_gauge_load.carried_in_gallons;
    UPDATE public.field_loads SET leftover_gallons=v_segment_acres,leftover_disposition=p_load_finished->>'disposition',
      leftover_recorded_revision_id=v_observed,requires_review=requires_review OR v_exceeds,
      review_flags=CASE WHEN v_exceeds THEN ARRAY(SELECT DISTINCT x FROM unnest(review_flags||ARRAY['LEFTOVER_EXCEEDS_TANK']) x ORDER BY x) ELSE review_flags END
      WHERE id=v_load_id;
  END IF;
  -- Astra r1 #4: these loads are locked above, so a closed job's filing can no longer be outrun by this save.
  IF public._field_work_filed_tank_overdrawn(ARRAY(SELECT NULLIF(s->>'load_id','')::uuid FROM jsonb_array_elements(v_segments) s
      UNION SELECT NULLIF(p_load_finished->>'load_id','')::uuid WHERE p_load_finished IS NOT NULL)) THEN
    RAISE EXCEPTION 'FIELD_LOAD_FILED_TANK_OVERDRAWN: A closed job already used this tank. This change would spray more from it than it held, or has no carrier rate; set the job rate, or correct the acres or leftover.';
  END IF;
  -- Taha review MED 3: the PO/stock lock before the hold-sync trigger locks stock rows, as complete_job does.
  PERFORM pg_advisory_xact_lock(73492009);
  UPDATE public.jobs SET status='in_progress' WHERE id=p_job_id AND status='scheduled';
  PERFORM public.recompute_job_applied_acres(p_job_id);
  IF v_acres > 0 AND EXISTS(SELECT 1 FROM public.job_applied_records r WHERE r.id=v_record_id AND r.review_decision IS DISTINCT FROM 'removed') THEN
    PERFORM public._field_work_capture_prices(p_job_id,v_spray_date,'first_spray');
    -- Codex App P2: a product that reached this job only in carried-in mix gets a load-add snapshot dated to the
    -- receiving load's confirmation, like a product added to a load (the load-add trigger sees only fresh inputs).
    INSERT INTO public.field_job_price_snapshots(job_id, product_id, tier1_price_cents, tier2_price_cents,
      tier3_price_cents, customer_tier, unit_price_cents, captured_on, source)
    SELECT DISTINCT ON (p.id) p_job_id, p.id,
      CASE WHEN pp.tier1_price=round(pp.tier1_price,2) THEN (pp.tier1_price*100)::bigint END,
      CASE WHEN pp.tier2_price=round(pp.tier2_price,2) THEN (pp.tier2_price*100)::bigint END,
      CASE WHEN pp.tier3_price=round(pp.tier3_price,2) THEN (pp.tier3_price*100)::bigint END,
      t.tier,
      CASE t.tier WHEN 1 THEN CASE WHEN pp.tier1_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier1_price) END
                  WHEN 2 THEN CASE WHEN pp.tier2_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier2_price) END
                  ELSE CASE WHEN pp.tier3_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier3_price) END END,
      (l.confirmed_at AT TIME ZONE 'America/Chicago')::date, 'load_add'
      FROM public.job_applied_record_fields f
      JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
      JOIN public.field_loads l ON l.id=s.load_id
      CROSS JOIN LATERAL jsonb_to_recordset(public._field_load_carried_mix(l.carried_in_from_load_id,l.carried_in_gallons)) AS c(product_id uuid, amount numeric)
      JOIN public.products p ON p.id=c.product_id
      CROSS JOIN LATERAL public._field_work_price_on(p.id,(l.confirmed_at AT TIME ZONE 'America/Chicago')::date) pp
      CROSS JOIN LATERAL (SELECT COALESCE((SELECT cu.assigned_tier FROM public.jobs j JOIN public.customers cu ON cu.id=j.customer_id
                                            WHERE j.id=p_job_id),1) AS tier) t
     WHERE f.application_record_id=v_record_id AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0
       AND c.amount>0 -- Astra r4 #14: a carried product corrected to zero gets no price.
     ORDER BY p.id,l.confirmed_at
    ON CONFLICT (job_id, product_id) DO NOTHING;
  END IF;
  SELECT jsonb_build_object('success',true,'job_id',p_job_id,'record_id',v_record_id,
    'entry_version',(SELECT entry_version FROM public.job_applied_records WHERE id=v_record_id),
    'applied_acres',v_acres,'spray_date',v_spray_date,
    -- Luna r18 LOW: same rule as the reader and close (both passes with acres, this one undecided).
    'duplicate',v_acres>0 AND (SELECT review_decision FROM public.job_applied_records WHERE id=v_record_id) IS NULL
      AND EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      WHERE r.job_id=p_job_id AND r.id<>v_record_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
        AND f.field_id=v_field_id AND COALESCE(r.spray_date,r.application_date)=v_spray_date)) INTO v_result;
  PERFORM public.save_idempotency(p_idempotency_key,'save_field_work_pass',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'save_field_work_pass',v_fingerprint);
  IF p_record_id IS NULL THEN
    INSERT INTO public.field_work_pass_receipts(actor_id,idempotency_key,operation,fingerprint,record_id,result)
      VALUES (v_actor,p_idempotency_key,'save_field_work_pass',v_fingerprint,v_record_id,v_result);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE FUNCTION public.set_field_job_done(p_job_id uuid,p_done boolean,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before updating job readiness.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF p_done IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_DONE_INVALID: Choose whether work is done.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  IF NOT p_done AND NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_DONE_OFFICE: Only the office can clear Ready for review.'; END IF;
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id,'done',p_done));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'set_field_job_done',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=p_job_id FOR NO KEY UPDATE;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'set_field_job_done',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  v_replay:=public._field_work_receipt(p_idempotency_key,'set_field_job_done',v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,true);
  -- Luna r19 HIGH: the office role is re-checked after the lock wait.
  IF NOT p_done AND NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_DONE_OFFICE: Only the office can clear Ready for review.'; END IF;
  -- Sol r16 HIGH 1: a split-job crew marks the whole job ready only when every planned field was assigned to it.
  IF NOT public._field_work_is_office(v_actor) AND NOT public._is_job_applicator(p_job_id) AND EXISTS (
      SELECT 1 FROM public.job_fields jf WHERE jf.job_id=p_job_id AND NOT public._field_work_my_dispatch(p_job_id,jf.field_id,false)) THEN
    RAISE EXCEPTION 'FIELD_WORK_DONE_SCOPE: Other fields on this job belong to another crew. Ask the office to mark it ready.';
  END IF;
  -- Taha review MED 3: the PO/stock lock before the hold-sync trigger locks stock rows, as complete_job does.
  PERFORM pg_advisory_xact_lock(73492009);
  UPDATE public.jobs SET field_work_done_at=CASE WHEN p_done THEN COALESCE(field_work_done_at,now()) ELSE NULL END,
    field_work_done_by=CASE WHEN p_done THEN COALESCE(field_work_done_by,v_actor) ELSE NULL END,
    status=CASE WHEN p_done AND status='scheduled' THEN 'in_progress' ELSE status END WHERE id=p_job_id; -- Astra r1 #31
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'field_work_done_at',(SELECT field_work_done_at FROM public.jobs WHERE id=p_job_id));
  PERFORM public.save_idempotency(p_idempotency_key,'set_field_job_done',v_result);
  INSERT INTO public.field_work_pass_receipts(actor_id,idempotency_key,operation,fingerprint,result)
    VALUES (v_actor,p_idempotency_key,'set_field_job_done',v_fp,v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'set_field_job_done',v_fp);
  RETURN v_result;
END;
$function$;

CREATE FUNCTION public.review_field_work_pass(
  p_record_id uuid,p_decision text,p_reason text,p_expected_version integer,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job_id uuid; v_fp text; v_replay jsonb; v_result jsonb; v_job public.jobs%ROWTYPE; v_version integer;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before reviewing work.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_REVIEW_ROLE: Only the office can review work passes.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF COALESCE(p_decision,'') NOT IN ('removed','kept','clear') OR (p_decision='removed' AND NULLIF(btrim(p_reason),'') IS NULL) THEN
    RAISE EXCEPTION 'FIELD_WORK_REVIEW_INVALID: Removed passes need a reason.';
  END IF;
  SELECT job_id INTO v_job_id FROM public.job_applied_records WHERE id=p_record_id;
  IF v_job_id IS NULL THEN RAISE EXCEPTION 'FIELD_PASS_NOT_FOUND: This work pass is unavailable.'; END IF;
  v_job:=public._field_work_assert_access(v_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'record_id',p_record_id,
    'decision',p_decision,'reason',p_reason,'expected_version',p_expected_version));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'review_field_work_pass',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=v_job_id FOR NO KEY UPDATE;
  v_job:=public._field_work_assert_access(v_job_id,v_actor,false);
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'review_field_work_pass',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  v_replay:=public._field_work_receipt(p_idempotency_key,'review_field_work_pass',v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  v_job:=public._field_work_assert_access(v_job_id,v_actor,true);
  -- Luna r19 HIGH: the office role is re-checked after the lock wait.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_REVIEW_ROLE: Only the office can review work passes.'; END IF;
  PERFORM 1 FROM public.job_applied_records WHERE id=p_record_id AND job_id=v_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_PASS_NOT_FOUND: This work pass is unavailable.'; END IF;
  SELECT entry_version INTO v_version FROM public.job_applied_records WHERE id=p_record_id;
  IF v_version IS DISTINCT FROM p_expected_version THEN RAISE EXCEPTION 'FIELD_PASS_CHANGED: This pass changed. Reload it before reviewing.'; END IF;
  -- Sol r7 (Mason "fix it"): removing recorded spraying is limited to an admin, the job's creator or whoever entered the pass.
  IF p_decision='removed' AND v_actor IS DISTINCT FROM v_job.created_by
      AND NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active AND p.role='admin')
      AND NOT EXISTS(SELECT 1 FROM public.job_applied_records r WHERE r.id=p_record_id AND r.created_by=v_actor) THEN
    RAISE EXCEPTION 'FIELD_WORK_REMOVE_ROLE: Only an admin, the job''s creator or whoever entered this pass can remove it.';
  END IF;
  IF p_decision IN ('kept','clear') AND EXISTS(SELECT 1 FROM public.job_applied_record_fields f WHERE f.application_record_id=p_record_id
      AND f.field_id IS NOT NULL AND NOT f.extra_field
      AND NOT EXISTS(SELECT 1 FROM public.job_fields jf WHERE jf.job_id=v_job_id AND jf.field_id=f.field_id)) THEN
    RAISE EXCEPTION 'FIELD_PLAN_FIELD_HAS_WORK: Put this field back on the job before restoring the pass.';
  END IF;
  -- Astra r1 #3: lock the pass's tanks, as a downstream close does, so a restore and that close serialize.
  PERFORM l.id FROM public.field_loads l WHERE l.id IN (SELECT s.load_id FROM public.job_applied_record_fields f
      JOIN public.job_applied_record_segments s ON s.record_field_id=f.id WHERE f.application_record_id=p_record_id)
    ORDER BY l.id FOR UPDATE;
  PERFORM set_config('crx.field_work_entry',v_job_id::text,true);
  UPDATE public.job_applied_records SET review_decision=CASE WHEN p_decision='clear' THEN NULL ELSE p_decision END,
    review_by=CASE WHEN p_decision='clear' THEN NULL ELSE v_actor END,
    review_at=CASE WHEN p_decision='clear' THEN NULL ELSE now() END,
    review_reason=CASE WHEN p_decision='clear' THEN NULL ELSE NULLIF(btrim(p_reason),'') END,
    entry_version=entry_version+1 WHERE id=p_record_id;
  INSERT INTO public.job_applied_record_reviews(application_record_id,decision,reason,review_by)
    VALUES(p_record_id,p_decision,NULLIF(btrim(p_reason),''),v_actor);
  IF p_decision<>'removed' AND public._field_work_filed_tank_overdrawn(ARRAY(SELECT s.load_id FROM public.job_applied_record_fields f
      JOIN public.job_applied_record_segments s ON s.record_field_id=f.id WHERE f.application_record_id=p_record_id)) THEN
    RAISE EXCEPTION 'FIELD_LOAD_FILED_TANK_OVERDRAWN: A closed job already used this tank. Restoring this pass would spray more from it than it held, or it has no carrier rate.';
  END IF;
  PERFORM public.recompute_job_applied_acres(v_job_id);
  v_result:=jsonb_build_object('success',true,'job_id',v_job_id,'record_id',p_record_id,
    'entry_version',(SELECT entry_version FROM public.job_applied_records WHERE id=p_record_id),
    'applied_acres',(SELECT applied_acres FROM public.jobs WHERE id=v_job_id));
  PERFORM public.save_idempotency(p_idempotency_key,'review_field_work_pass',v_result);
  INSERT INTO public.field_work_pass_receipts(actor_id,idempotency_key,operation,fingerprint,result)
    VALUES (v_actor,p_idempotency_key,'review_field_work_pass',v_fp,v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'review_field_work_pass',v_fp);
  RETURN v_result;
END;
$function$;

CREATE FUNCTION public.link_field_work_pass_field(
  p_record_id uuid,p_field_id uuid,p_expected_version integer,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job_id uuid; v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb;
  v_version integer; v_date date; v_extra boolean; v_customer uuid;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before linking this pass.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_LINK_ROLE: Only the office can link a note-only pass to a field.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  SELECT r.job_id,COALESCE(r.spray_date,r.application_date) INTO v_job_id,v_date
    FROM public.job_applied_records r WHERE r.id=p_record_id;
  IF v_job_id IS NULL THEN RAISE EXCEPTION 'FIELD_PASS_NOT_FOUND: This work pass is unavailable.'; END IF;
  v_job:=public._field_work_assert_access(v_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'record_id',p_record_id,'field_id',p_field_id,'expected_version',p_expected_version));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'link_field_work_pass_field',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=v_job_id FOR NO KEY UPDATE;
  v_job:=public._field_work_assert_access(v_job_id,v_actor,false);
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'link_field_work_pass_field',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  v_replay:=public._field_work_receipt(p_idempotency_key,'link_field_work_pass_field',v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  v_job:=public._field_work_assert_access(v_job_id,v_actor,true);
  -- Luna r19 HIGH: the office role is re-checked after the lock wait.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_LINK_ROLE: Only the office can link a note-only pass to a field.'; END IF;
  PERFORM 1 FROM public.job_applied_records WHERE id=p_record_id AND job_id=v_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_PASS_NOT_FOUND: This work pass is unavailable.'; END IF;
  SELECT entry_version INTO v_version FROM public.job_applied_records WHERE id=p_record_id;
  IF v_version IS DISTINCT FROM p_expected_version THEN RAISE EXCEPTION 'FIELD_PASS_CHANGED: This pass changed. Reload it before linking.'; END IF;
  IF EXISTS (SELECT 1 FROM public.job_applied_records WHERE id=p_record_id AND review_decision='removed') THEN -- Astra r1 #17
    RAISE EXCEPTION 'FIELD_PASS_REMOVED: Restore this pass before linking it to a field.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.job_applied_record_fields WHERE application_record_id=p_record_id AND field_id IS NOT NULL) THEN
    RAISE EXCEPTION 'FIELD_PASS_ALREADY_LINKED: This pass already names a field.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.fields WHERE id=p_field_id) THEN RAISE EXCEPTION 'FIELD_NOT_FOUND: The selected field is unavailable.'; END IF;
  -- Astra r3 #4: share-lock the target and planned field rows (id order) before reading the split, as the pass save does.
  PERFORM 1 FROM public.fields fl WHERE fl.id=p_field_id OR fl.id IN (SELECT jf.field_id FROM public.job_fields jf WHERE jf.job_id=v_job_id)
    ORDER BY fl.id FOR SHARE;
  v_extra:=NOT EXISTS(SELECT 1 FROM public.job_fields WHERE job_id=v_job_id AND field_id=p_field_id);
  IF v_extra THEN
    -- Office linking is deliberate and may choose any field; eligibility applies only to crew attachment.
    v_customer:=public._field_work_extra_payer(v_job_id,p_field_id,v_date);
  END IF;
  PERFORM set_config('crx.field_work_entry',v_job_id::text,true);
  UPDATE public.job_applied_record_fields SET field_id=p_field_id,extra_field=v_extra,
    extra_added_under_customer_id=CASE WHEN v_extra THEN v_customer ELSE NULL END
    WHERE application_record_id=p_record_id;
  UPDATE public.job_applied_records SET entry_version=entry_version+1,review_decision=NULL,review_by=NULL,review_at=NULL,review_reason=NULL
    WHERE id=p_record_id;
  PERFORM public.recompute_job_applied_acres(v_job_id);
  v_result:=jsonb_build_object('success',true,'job_id',v_job_id,'record_id',p_record_id,
    'entry_version',(SELECT entry_version FROM public.job_applied_records WHERE id=p_record_id),'field_id',p_field_id,'extra_field',v_extra);
  PERFORM public.save_idempotency(p_idempotency_key,'link_field_work_pass_field',v_result);
  INSERT INTO public.field_work_pass_receipts(actor_id,idempotency_key,operation,fingerprint,result)
    VALUES (v_actor,p_idempotency_key,'link_field_work_pass_field',v_fp,v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'link_field_work_pass_field',v_fp);
  RETURN v_result;
END;
$function$;

CREATE FUNCTION public.close_field_remaining_acres(
  p_job_id uuid,p_field_id uuid,p_acres numeric,p_reason text,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb; v_id uuid;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before closing remaining acres.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can close reported acres.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF p_acres IS NULL OR p_acres<0 OR p_acres::text IN ('NaN','Infinity','-Infinity') OR NULLIF(btrim(p_reason),'') IS NULL THEN
    RAISE EXCEPTION 'FIELD_WORK_CLOSURE_INVALID: Enter finite non-negative acres and a reason.';
  END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  -- Astra r3 #13: field scope is checked only under the job lock below, after the receipt, so a retry of a committed
  -- closure returns its receipt even if the field left the scope meanwhile.
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id,'field_id',p_field_id,'acres',p_acres,'reason',p_reason));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'close_field_remaining_acres',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=p_job_id FOR NO KEY UPDATE;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'close_field_remaining_acres',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  v_replay:=public._field_work_receipt(p_idempotency_key,'close_field_remaining_acres',v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,true);
  -- Luna r19 HIGH: the office role is re-checked after the lock wait.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can close reported acres.'; END IF;
  -- Check scope under the job lock: a plan edit may have removed the field while we waited. Astra r3 #12: any field
  -- with an active pass is in scope, as close checks its reported acres even after it left the plan.
  IF NOT EXISTS(SELECT 1 FROM public.job_fields WHERE job_id=p_job_id AND field_id=p_field_id)
    AND NOT EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      WHERE r.job_id=p_job_id AND f.field_id=p_field_id AND r.review_decision IS DISTINCT FROM 'removed') THEN
    RAISE EXCEPTION 'FIELD_WORK_CLOSURE_FIELD: This field is not in the job close scope.';
  END IF;
  -- A closure settles unsprayed planned acres or the latest reported acres left; it may not exceed both (Astra r2:
  -- planned acres less the field's active sprayed acres, not the whole plan).
  IF p_acres>GREATEST(COALESCE(public._field_work_planned_acres(p_job_id,p_field_id),0)
      -COALESCE((SELECT sum(rf.applied_acres) FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
        WHERE r.job_id=p_job_id AND rf.field_id=p_field_id AND r.review_decision IS DISTINCT FROM 'removed'),0),
      COALESCE((SELECT rf.acres_left FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
        WHERE r.job_id=p_job_id AND rf.field_id=p_field_id AND r.review_decision IS DISTINCT FROM 'removed'
        ORDER BY r.start_at DESC NULLS LAST,r.id DESC LIMIT 1),0)) THEN
    RAISE EXCEPTION 'FIELD_WORK_CLOSURE_TOO_LARGE: Closed acres cannot exceed the field''s planned or reported remaining acres.';
  END IF;
  -- Luna r17 MED 10: stamp after the locks, so a pass edit that committed while this waited sorts before the closure.
  INSERT INTO public.field_job_acre_closures(job_id,field_id,acres_closed,reason,closed_by,closed_at)
    VALUES(p_job_id,p_field_id,p_acres,btrim(p_reason),v_actor,clock_timestamp()) RETURNING id INTO v_id;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'field_id',p_field_id,'closure_id',v_id,'acres_closed',p_acres);
  PERFORM public.save_idempotency(p_idempotency_key,'close_field_remaining_acres',v_result);
  INSERT INTO public.field_work_pass_receipts(actor_id,idempotency_key,operation,fingerprint,result)
    VALUES (v_actor,p_idempotency_key,'close_field_remaining_acres',v_fp,v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'close_field_remaining_acres',v_fp);
  RETURN v_result;
END;
$function$;

CREATE FUNCTION public.end_field_job_unsprayed(p_job_id uuid,p_reason text DEFAULT NULL,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before ending this job.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can end an unsprayed batch job.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id,'reason',p_reason));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'end_field_job_unsprayed',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM j.id FROM public.jobs j WHERE j.id=p_job_id OR j.id IN (
    SELECT lj.job_id FROM public.field_load_jobs lj WHERE lj.load_id IN (
      SELECT own.load_id FROM public.field_load_jobs own WHERE own.job_id=p_job_id))
    ORDER BY j.id FOR NO KEY UPDATE;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'end_field_job_unsprayed',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,true);
  -- Luna r19 HIGH: the office role is re-checked after the lock wait.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can end an unsprayed batch job.'; END IF;
  PERFORM l.id FROM public.field_loads l JOIN public.field_load_jobs lj ON lj.load_id=l.id
    WHERE lj.job_id=p_job_id ORDER BY l.id FOR UPDATE OF l;
  IF NOT EXISTS(SELECT 1 FROM public.field_load_jobs WHERE job_id=p_job_id) THEN RAISE EXCEPTION 'FIELD_JOB_UNSPRAYED_LOAD_REQUIRED: Confirm at least one load before ending this job.'; END IF;
  -- Sol r10 HIGH 2: same rule as close (Mason "Block close until filing undone"): a filed blend ticket says the job was sprayed.
  IF EXISTS(SELECT 1 FROM public.application_records ar JOIN public.blend_tickets bt ON bt.id=ar.source_id
        WHERE ar.source_type='blend_ticket' AND bt.job_id=p_job_id) THEN
    RAISE EXCEPTION 'FIELD_JOB_UNSPRAYED_TICKET_FILED: This job''s blend ticket is already filed as a spray record. Undo that filing before ending it unsprayed.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.job_applied_records r WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed'
       AND COALESCE((SELECT sum(f.applied_acres) FROM public.job_applied_record_fields f WHERE f.application_record_id=r.id),0)>0) THEN
    RAISE EXCEPTION 'FIELD_JOB_UNSPRAYED_HAS_ACRES: This job has active sprayed acres. Close it through field review.';
  END IF;
  -- Luna r17 HIGH 2: an unconverted input took no stock at confirm, so ending the job would release its hold uncounted.
  IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id
        JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id
      WHERE lj.job_id=p_job_id AND i.stock_amount IS NULL AND i.input_amount>0 AND NOT COALESCE(i.source_customer_supplied,false)) THEN
    RAISE EXCEPTION 'FIELD_JOB_UNSPRAYED_STOCK_UNIT: A load on this job holds a product with no stock-unit conversion, so no stock was taken. Correct that load first.';
  END IF;
  PERFORM set_config('crx.field_review_close',p_job_id::text,true);
  -- Taha review MED 3: the PO/stock lock before the hold-sync trigger locks stock rows, as complete_job does.
  PERFORM pg_advisory_xact_lock(73492009);
  UPDATE public.jobs SET status='completed',completed_at=now(),field_ended_unsprayed_at=now(),field_ended_unsprayed_by=v_actor,
    field_ended_unsprayed_reason=NULLIF(btrim(p_reason),'') WHERE id=p_job_id;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'status','completed','unsprayed',true);
  PERFORM public.save_idempotency(p_idempotency_key,'end_field_job_unsprayed',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'end_field_job_unsprayed',v_fp);
  RETURN v_result;
END;
$function$;

CREATE FUNCTION public._field_work_effective_revision(p_sprayed_revision_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH RECURSIVE descendants(id,revision_number,depth) AS (
    SELECT r.id,r.revision_number,0 FROM public.field_load_revisions r WHERE r.id=p_sprayed_revision_id
    UNION ALL
    SELECT child.id,child.revision_number,d.depth+1 FROM descendants d
      JOIN public.field_load_revisions child ON child.corrects_revision_id=d.id AND child.kind='correct'
      WHERE d.depth<100
  ) SELECT id FROM descendants ORDER BY revision_number DESC,depth DESC LIMIT 1
$function$;
REVOKE ALL ON FUNCTION public._field_work_effective_revision(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Sol r8 HIGH 2: a carried share is a share of the whole source tank (fresh plus its own carried-in gallons);
-- 2.1 divided by fresh gallons only, so mix carried through successive tanks was overcounted.
CREATE OR REPLACE FUNCTION public._field_load_carried_mix(p_source_load_id uuid, p_carried_gallons numeric)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  WITH RECURSIVE chain(load_id, scale, depth) AS (
    SELECT l.id, p_carried_gallons / NULLIF(l.finished_gallons + l.carried_in_gallons, 0), 0
      FROM public.field_loads l WHERE l.id = p_source_load_id
    UNION ALL
    SELECT source.id, chain.scale * current_load.carried_in_gallons / NULLIF(source.finished_gallons + source.carried_in_gallons, 0), chain.depth + 1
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

-- Codex App P2: _field_load_carried_mix (2.1) skips inputs with no stock-unit conversion, so carried chemical
-- from such an input cannot be filed; close refuses while any load in the carried chain has one.
CREATE FUNCTION public._field_work_carried_unconverted(p_source_load_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH RECURSIVE chain(load_id, depth) AS (
    SELECT p_source_load_id, 0
    UNION ALL
    SELECT l.carried_in_from_load_id, chain.depth+1 FROM chain JOIN public.field_loads l ON l.id=chain.load_id
     WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0 AND chain.depth<100
  )
  SELECT EXISTS(SELECT 1 FROM chain JOIN public.field_loads l ON l.id=chain.load_id
    JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id
   WHERE i.stock_amount IS NULL AND i.input_amount>0)
$function$;
REVOKE ALL ON FUNCTION public._field_work_carried_unconverted(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Sol r11 HIGH 1 (Mason "Block now"): the dose builder cannot yet split a mid-tank addition from the tank sprayed before it,
-- so a load with an 'add' revision, itself or anywhere in its carried-in chain, blocks close until that is supported.
CREATE FUNCTION public._field_work_load_has_add(p_load_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  -- Taha review MED 2: an addition is a problem only when part of the tank was already sprayed (an active pass sprayed an
  -- earlier revision) or already carried on (a downstream tank was confirmed before it). A top-up before any of that is
  -- the whole tank's mix, which the add revision holds in full.
  WITH RECURSIVE chain(load_id, child_confirmed_at, depth) AS (
    SELECT p_load_id, NULL::timestamptz, 0
    UNION ALL
    SELECT l.carried_in_from_load_id, l.confirmed_at, chain.depth+1 FROM chain JOIN public.field_loads l ON l.id=chain.load_id
     WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0 AND chain.depth<100
  )
  SELECT EXISTS(SELECT 1 FROM chain JOIN public.field_load_revisions a ON a.load_id=chain.load_id AND a.kind='add'
    WHERE (chain.child_confirmed_at IS NOT NULL AND a.created_at>=chain.child_confirmed_at)
       OR EXISTS(SELECT 1 FROM public.job_applied_record_segments s JOIN public.field_load_revisions sr ON sr.id=s.sprayed_revision_id
           JOIN public.job_applied_record_fields f ON f.id=s.record_field_id JOIN public.job_applied_records r ON r.id=f.application_record_id
          WHERE s.load_id=chain.load_id AND s.applied_acres>0 AND r.review_decision IS DISTINCT FROM 'removed'
            AND sr.revision_number<a.revision_number))
$function$;
REVOKE ALL ON FUNCTION public._field_work_load_has_add(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Sol r13 (Mason "Require a real dose"): close files a dose only from measured numbers. A positive-acre pass needs a
-- carrier rate and every load it sprayed needs known tank gallons; the recipe-rate fallback is gone.
CREATE FUNCTION public._field_work_dose_unmeasured(p_job_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
    JOIN public.job_applied_record_segments s ON s.record_field_id=f.id JOIN public.field_loads l ON l.id=s.load_id
    WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
      AND (COALESCE(r.carrier_rate_gpa,0)<=0 OR l.finished_gallons+l.carried_in_gallons<=0))
$function$;
REVOKE ALL ON FUNCTION public._field_work_dose_unmeasured(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Astra r3 #1/#2: the carry and correction walks stop at 100 links. A sprayed tank whose carry chain or correction history
-- runs past that would file an incomplete dose, so close refuses instead.
CREATE FUNCTION public._field_work_history_too_long(p_job_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH RECURSIVE seg AS (
    SELECT s.load_id,s.sprayed_revision_id FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
     WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres>0
  ), carry(load_id,depth) AS (
    SELECT load_id,0 FROM seg
    UNION ALL
    SELECT l.carried_in_from_load_id,c.depth+1 FROM carry c JOIN public.field_loads l ON l.id=c.load_id
     WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0 AND c.depth<=100
  ), revs(id,depth) AS (
    SELECT sprayed_revision_id,0 FROM seg
    UNION ALL
    SELECT child.id,d.depth+1 FROM revs d JOIN public.field_load_revisions child ON child.corrects_revision_id=d.id AND child.kind='correct'
     WHERE d.depth<=100
  )
  SELECT EXISTS(SELECT 1 FROM carry WHERE depth>100) OR EXISTS(SELECT 1 FROM revs WHERE depth>100)
$function$;
REVOKE ALL ON FUNCTION public._field_work_history_too_long(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Sol r12 HIGH 4 and r13 (Mason "Block all 4 now", "Require a real dose"): a tank this job sprayed, or any tank upstream
-- of one in its carry chain, whose gallons sprayed by every active pass (acres x carrier rate) plus its recorded leftover
-- is more than it held, ran dry included; or that has an active pass with no carrier rate, so its use is unknown.
-- The full reconciliation is slice 2.5.
CREATE FUNCTION public._field_work_load_overdrawn(p_job_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH RECURSIVE tanks AS (
    SELECT s.load_id AS id FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
     WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
    UNION
    SELECT l.carried_in_from_load_id FROM public.field_loads l JOIN tanks t ON t.id=l.id
     WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0
  ), used AS (
    SELECT s2.load_id,bool_or(COALESCE(r2.carrier_rate_gpa,0)<=0) AS unrated,sum(s2.applied_acres*r2.carrier_rate_gpa) AS sprayed
      FROM public.job_applied_record_segments s2 JOIN public.job_applied_record_fields f2 ON f2.id=s2.record_field_id
      JOIN public.job_applied_records r2 ON r2.id=f2.application_record_id
     WHERE s2.load_id IN (SELECT id FROM tanks) AND r2.review_decision IS DISTINCT FROM 'removed' AND s2.applied_acres>0
     GROUP BY s2.load_id
  )
  SELECT EXISTS(SELECT 1 FROM public.field_loads l LEFT JOIN used u ON u.load_id=l.id
    WHERE l.id IN (SELECT id FROM tanks)
      -- Taha review MED 1 (Mason "Up to 5%"): calibration drift up to 5% over what the tank held is accepted.
      AND (COALESCE(u.unrated,false) OR COALESCE(l.leftover_gallons,0)+COALESCE(u.sprayed,0) > (l.finished_gallons+l.carried_in_gallons)*1.05))
$function$;
REVOKE ALL ON FUNCTION public._field_work_load_overdrawn(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Astra r1 #4: one of these tanks, whose mix a closed job sprayed or carried on (down any chain), now has more
-- gallons sprayed (acres x carrier rate) plus leftover than it held, or a pass with no carrier rate, so its use is
-- unknown (the same test close applies). Callers lock the tanks first.
CREATE FUNCTION public._field_work_filed_tank_overdrawn(p_load_ids uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH RECURSIVE down AS (
    SELECT l.id AS root,l.id FROM public.field_loads l WHERE l.id=ANY(p_load_ids)
    UNION
    SELECT d.root,l.id FROM public.field_loads l JOIN down d ON l.carried_in_from_load_id=d.id AND l.carried_in_gallons>0
  ), filed AS (
    SELECT DISTINCT d.root AS id FROM down d JOIN public.field_load_jobs lj ON lj.load_id=d.id
      -- Astra r2: a job ended unsprayed filed no doses from the tank, so it does not hold it.
      JOIN public.jobs j ON j.id=lj.job_id WHERE j.status IN ('completed','invoiced') AND j.field_ended_unsprayed_at IS NULL
  ), used AS (
    SELECT s.load_id,bool_or(COALESCE(r.carrier_rate_gpa,0)<=0) AS unrated,sum(s.applied_acres*r.carrier_rate_gpa) AS sprayed
      FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id=s.record_field_id
      JOIN public.job_applied_records r ON r.id=f.application_record_id
     WHERE s.load_id IN (SELECT id FROM filed) AND r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres>0
     GROUP BY s.load_id
  )
  SELECT EXISTS(SELECT 1 FROM public.field_loads l JOIN filed fi ON fi.id=l.id LEFT JOIN used u ON u.load_id=l.id
    WHERE COALESCE(u.unrated,false) OR COALESCE(l.leftover_gallons,0)+COALESCE(u.sprayed,0) > (l.finished_gallons+l.carried_in_gallons)*1.05)
$function$;
REVOKE ALL ON FUNCTION public._field_work_filed_tank_overdrawn(uuid[]) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._field_work_pass_products(p_record_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH pass AS (
    -- The pass snapshot only, even when NULL: a later job carrier-rate edit never changes a saved pass (Codex App P2).
    SELECT r.id,r.job_id,r.applied_acres,r.carrier_rate_gpa FROM public.job_applied_records r WHERE r.id=p_record_id
  ), per_input AS (
    SELECT s.id AS segment_id,(i.input_amount/NULLIF((l.finished_gallons+l.carried_in_gallons)/NULLIF(pa.carrier_rate_gpa,0),0)) IS NOT NULL AS measured,
           s.record_field_id,i.product_id,i.product_name,i.input_unit,i.rate_unit,
           i.source_vendor_id,i.source_vendor_name,i.source_customer_supplied,p.is_rup,
           -- The job's kept EPA number (job_product_epa, a kept NULL too) wins; catalog only for products without one.
           CASE WHEN k.job_id IS NULL THEN public._epa_norm(p.epa_registration) ELSE k.epa_registration END AS epa_registration,
           p.product_form::text AS product_form,l.id AS load_id,s.applied_acres,
           -- Actual rate in input_unit per acre. Sol r13 (Mason "Require a real dose"): no recipe-rate fallback; with no
           -- carrier rate or tank gallons the dose stays NULL and close refuses it.
           i.input_amount/NULLIF((l.finished_gallons+l.carried_in_gallons)/NULLIF(pa.carrier_rate_gpa,0),0) AS input_rate,
           i.stock_amount
      FROM pass pa JOIN public.job_applied_record_fields f ON f.application_record_id=pa.id
      JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
      JOIN public.field_loads l ON l.id=s.load_id
      JOIN public.field_load_inputs i ON i.revision_id=public._field_work_effective_revision(s.sprayed_revision_id)
        AND i.input_amount>0 -- an input corrected to zero was not applied (Sol r7)
      JOIN public.products p ON p.id=i.product_id
      LEFT JOIN public.job_product_epa k ON k.job_id=pa.job_id AND k.product_id=i.product_id
    UNION ALL
    -- Sol r7: chemical carried in from the previous tank was sprayed too. Only when the load's acres are known.
    SELECT s.id,true,s.record_field_id,c.product_id,c.product_name,c.unit,c.rate_unit,
           c.source_vendor_id,c.source_vendor_name,c.customer_supplied,p.is_rup,
           CASE WHEN k.job_id IS NULL THEN public._epa_norm(p.epa_registration) ELSE k.epa_registration END,
           p.product_form::text,l.id,s.applied_acres,
           c.amount/((l.finished_gallons+l.carried_in_gallons)/pa.carrier_rate_gpa),NULL::numeric
      FROM pass pa JOIN public.job_applied_record_fields f ON f.application_record_id=pa.id
      JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
      JOIN public.field_loads l ON l.id=s.load_id
      CROSS JOIN LATERAL jsonb_to_recordset(public._field_load_carried_mix(l.carried_in_from_load_id,l.carried_in_gallons))
        AS c(product_id uuid,product_name text,amount numeric,unit text,rate_unit text,source_vendor_id uuid,
             source_vendor_name text,customer_supplied boolean)
      JOIN public.products p ON p.id=c.product_id
      LEFT JOIN public.job_product_epa k ON k.job_id=pa.job_id AND k.product_id=c.product_id
     WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0 AND c.amount>0
       AND pa.carrier_rate_gpa>0 AND l.finished_gallons+l.carried_in_gallons>0
  ), shared AS (
    -- Taha review HIGH 1: 2.1 keeps one input line per originating job, warehouse and source; measured lines are real
    -- shares and add up. Taha review LOW 5: with no recipe-rate fallback (Sol r13) an unmeasured dose is simply NULL.
    SELECT segment_id,product_id,product_name,input_unit,rate_unit,source_vendor_id,source_vendor_name,source_customer_supplied,
           is_rup,epa_registration,product_form,applied_acres,input_rate
      FROM per_input
  ), per_segment AS (
    SELECT product_id,product_name,input_unit,rate_unit,source_vendor_id,source_vendor_name,source_customer_supplied,
           is_rup,epa_registration,product_form,applied_acres,
           CASE WHEN count(*)<>count(input_rate) THEN NULL ELSE sum(input_rate) END AS input_rate
      FROM shared GROUP BY segment_id,applied_acres,product_id,product_name,input_unit,rate_unit,source_vendor_id,source_vendor_name,
        source_customer_supplied,is_rup,epa_registration,product_form
  ), amounts AS (
    -- Astra r1 #9: one product and source is one line on the record. A segment entered in another unit is converted to
    -- the line's unit; one that cannot convert leaves the dose NULL, so close refuses it.
    SELECT a.*,CASE WHEN a.input_unit IS NOT DISTINCT FROM a.line_unit THEN a.raw_quantity
             ELSE public._field_load_convert_to_stock(a.raw_quantity,a.input_unit,a.line_unit,a.product_form) END AS quantity
      FROM (SELECT ps.*,ps.input_rate*ps.applied_acres AS raw_quantity,
                   min(ps.input_unit) OVER w AS line_unit,min(ps.rate_unit) OVER w AS line_rate_unit,
                   min(ps.product_name) OVER w AS line_name,min(ps.source_vendor_name) OVER w AS line_vendor_name
              FROM per_segment ps WINDOW w AS (PARTITION BY ps.product_id,ps.source_vendor_id,ps.source_customer_supplied)) a
  ), grouped AS (
    SELECT product_id,line_name AS product_name,line_unit AS input_unit,line_rate_unit AS rate_unit,source_vendor_id,
           line_vendor_name AS source_vendor_name,source_customer_supplied,
           -- Any segment with no computable dose leaves the product's dose NULL, so close refuses it (Codex App P2).
           is_rup,epa_registration,product_form,CASE WHEN count(*)=count(quantity) THEN sum(quantity) END AS quantity,
           CASE WHEN count(*)=count(quantity) THEN sum(quantity) END/NULLIF((SELECT applied_acres FROM pass),0) AS input_rate
      FROM amounts GROUP BY product_id,line_name,line_unit,line_rate_unit,source_vendor_id,line_vendor_name,
        source_customer_supplied,is_rup,epa_registration,product_form
  ), labeled AS (
    -- Print the rate in the recorded rate unit; if it cannot convert, label it per acre of the input unit instead.
    SELECT g.*,public._field_load_convert_to_stock(g.input_rate,g.input_unit,g.rate_unit,g.product_form) AS converted_rate
      FROM grouped g
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'product_id',product_id,'product_name',product_name,'quantity',quantity,'unit',input_unit,
    'rate_per_acre',COALESCE(converted_rate,input_rate),
    'rate_unit',CASE WHEN converted_rate IS NULL THEN input_unit||'/ac' ELSE rate_unit END,'source_vendor_id',source_vendor_id,
    'source_vendor_name',source_vendor_name,'customer_supplied',source_customer_supplied,
    'epa_registration',epa_registration,'is_rup',is_rup)
    ORDER BY product_name,product_id,source_vendor_id NULLS FIRST), '[]'::jsonb) FROM labeled
$function$;
REVOKE ALL ON FUNCTION public._field_work_pass_products(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Astra r2: one weather shape for open and filed spray records. Flat keys (read by the logbook and dashboard) come from
-- one reading, the start when it has any value, else the end; never a mix of the two. start/end keep both and their sources.
CREATE FUNCTION public._field_work_weather_json(p_record_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_strip_nulls(CASE WHEN COALESCE(r.start_temp_f,r.start_wind_mph,r.start_humidity_pct) IS NOT NULL
        OR r.start_wind_direction IS NOT NULL
      THEN jsonb_build_object('temperature',r.start_temp_f,'wind_speed',r.start_wind_mph,
        'wind_direction',r.start_wind_direction,'humidity',r.start_humidity_pct)
      ELSE jsonb_build_object('temperature',r.end_temp_f,'wind_speed',r.end_wind_mph,
        'wind_direction',r.end_wind_direction,'humidity',r.end_humidity_pct) END)||
    jsonb_build_object('start',jsonb_build_object('time',r.start_weather_time,'temperature_f',r.start_temp_f,
      'wind_direction',r.start_wind_direction,'wind_mph',r.start_wind_mph,'humidity_pct',r.start_humidity_pct,'source',r.start_weather_source),
      'end',jsonb_build_object('time',r.end_weather_time,'temperature_f',r.end_temp_f,
      'wind_direction',r.end_wind_direction,'wind_mph',r.end_wind_mph,'humidity_pct',r.end_humidity_pct,'source',r.end_weather_source))
    FROM public.job_applied_records r WHERE r.id=p_record_id
$function$;
REVOKE ALL ON FUNCTION public._field_work_weather_json(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.close_field_job(p_job_id uuid,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb;
  v_record record; v_record_number text; v_app_record_id uuid; v_acres numeric; v_active_total numeric; v_products jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before closing this job.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can close a batch job.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'close_field_job',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM j.id FROM public.jobs j WHERE j.id=p_job_id OR j.id IN (
    SELECT lj.job_id FROM public.field_load_jobs lj WHERE lj.load_id IN (
      SELECT own.load_id FROM public.field_load_jobs own WHERE own.job_id=p_job_id))
    ORDER BY j.id FOR NO KEY UPDATE;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'close_field_job',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,true);
  -- Luna r19 HIGH: the office role is re-checked after the lock wait.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can close a batch job.'; END IF;
  -- Codex App P2 (after Sol r13): lock the job's loads and every tank upstream in their carry chains, in id order, so an
  -- addition to a source tank (add_to_field_load locks that load) waits for this close instead of landing between the
  -- mid-tank-add check and the carried-mix dose.
  PERFORM l.id FROM public.field_loads l WHERE l.id IN (
      WITH RECURSIVE chain AS (
        SELECT lj.load_id AS id FROM public.field_load_jobs lj WHERE lj.job_id=p_job_id
        UNION
        SELECT up.carried_in_from_load_id FROM public.field_loads up JOIN chain c ON c.id=up.id
         WHERE up.carried_in_from_load_id IS NOT NULL AND up.carried_in_gallons>0)
      SELECT id FROM chain)
    ORDER BY l.id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtext('next_application_record_number'));
  -- Every planned field needs a kept/active pass, unless an office closure accounts for all planned acres.
  IF EXISTS (
    SELECT 1 FROM public.job_fields jf WHERE jf.job_id=p_job_id
      AND NOT EXISTS (SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
                       WHERE r.job_id=p_job_id AND f.field_id=jf.field_id AND r.review_decision IS DISTINCT FROM 'removed')
      AND COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=p_job_id AND c.field_id=jf.field_id
                     ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0)<public._field_work_planned_acres(jf.job_id,jf.field_id)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_MISSING_FIELD: Every planned field needs a pass or a full-acre closure.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
     WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed'
       AND f.field_id IS NOT NULL AND f.extra_field
       AND NOT EXISTS (SELECT 1 FROM public.job_applied_records r2 JOIN public.job_applied_record_fields f2 ON f2.application_record_id=r2.id
                        WHERE r2.job_id=p_job_id AND f2.field_id=f.field_id AND r2.review_decision IS DISTINCT FROM 'removed')
  ) THEN RAISE EXCEPTION 'FIELD_JOB_CLOSE_MISSING_FIELD: Every named extra field needs an active pass.'; END IF;
  IF EXISTS (
    SELECT 1 FROM (
      SELECT DISTINCT ON(f.field_id) f.field_id,f.acres_left,r.updated_at
        FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
       WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.field_id IS NOT NULL
       ORDER BY f.field_id,r.start_at DESC NULLS LAST,r.id DESC
    ) latest WHERE COALESCE(latest.acres_left,0)>COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c
      WHERE c.job_id=p_job_id AND c.field_id=latest.field_id AND c.closed_at>latest.updated_at
      ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0)
  ) THEN RAISE EXCEPTION 'FIELD_JOB_CLOSE_ACRES_LEFT: Reported acres remain open. Close the remaining acres first.'; END IF;
  IF EXISTS (SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
        AND (f.field_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.job_applied_record_segments s WHERE s.record_field_id=f.id))) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_SEGMENTS_REQUIRED: Every positive-acre pass needs a field and at least one load segment.';
  END IF;
  IF public._field_work_history_too_long(p_job_id) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_HISTORY_TOO_LONG: A sprayed tank has more than 100 carried-in tanks or corrections behind it, so its dose cannot be filed yet.';
  END IF;
  -- Sol r16 HIGH 2: an unreviewed possible duplicate (same field and date, both with acres) would file its acres twice.
  IF EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
          JOIN public.job_applied_records o ON o.job_id=r.job_id AND o.id<>r.id AND o.review_decision IS DISTINCT FROM 'removed'
          JOIN public.job_applied_record_fields ofl ON ofl.application_record_id=o.id AND ofl.field_id=f.field_id
        WHERE r.job_id=p_job_id AND r.review_decision IS NULL AND f.applied_acres>0 AND ofl.applied_acres>0
          AND COALESCE(o.spray_date,o.application_date)=COALESCE(r.spray_date,r.application_date)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_DUPLICATE: A pass may duplicate another on the same field and date. Keep or remove it first.';
  END IF;
  -- Codex App P2: with no carrier rate, chemical carried in from the previous tank cannot be dosed; refuse instead of omitting it.
  IF EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id JOIN public.field_loads l ON l.id=s.load_id
        WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0 AND COALESCE(r.carrier_rate_gpa,0)<=0
          AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_CARRIER_RATE_REQUIRED: A pass sprayed a tank with carried-in mix but has no carrier rate. Set the job carrier rate, then re-save that pass.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id JOIN public.field_loads l ON l.id=s.load_id
        WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0
          AND public._field_work_carried_unconverted(l.carried_in_from_load_id)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_CARRIED_UNIT: A pass sprayed carried-in mix holding a product with no stock-unit conversion. Correct that load first.';
  END IF;
  -- Astra r2 #3: a load input with no stock-unit conversion drew no stock (2.1); closing would release the job's hold
  -- with that chemical still counted on hand, so close refuses until the load is corrected to a unit that converts.
  -- Taha review LOW 3: a customer-supplied input draws no stock; upstream chains are checked above.
  -- Luna r19 MED: every load on the job counts, sprayed or not, since close releases the hold on all of them.
  IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id
        JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id
      WHERE lj.job_id=p_job_id AND i.stock_amount IS NULL AND i.input_amount>0 AND NOT COALESCE(i.source_customer_supplied,false)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_STOCK_UNIT: A load on this job holds a product with no stock-unit conversion, so no stock was taken. Correct that load first.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
        WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND public._field_work_load_has_add(s.load_id)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_MID_TANK_ADD: A pass sprayed a load that had product added mid-tank. Closing such a job is not supported yet.';
  END IF;
  IF public._field_work_dose_unmeasured(p_job_id) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_MEASURED_DOSE_REQUIRED: Every pass needs a carrier rate and every load it sprayed needs its tank gallons. Set the job carrier rate and re-save the pass, or correct the load.';
  END IF;
  IF public._field_work_load_overdrawn(p_job_id) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_LEFTOVER_TOO_LARGE: A tank this job sprayed or carried from has more gallons sprayed plus leftover than it held, or a pass with no carrier rate. Correct the pass acres, rate or leftover.';
  END IF;
  -- Sol r8 HIGH 4 (Mason "Block close until filing undone"): a filed blend ticket is already a legal record for this job.
  IF EXISTS(SELECT 1 FROM public.application_records ar JOIN public.blend_tickets bt ON bt.id=ar.source_id
        WHERE ar.source_type='blend_ticket' AND bt.job_id=p_job_id) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_TICKET_FILED: This job''s blend ticket is already filed as a spray record. Undo that filing before closing.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id
      WHERE lj.job_id=p_job_id AND (l.leftover_disposition IS NULL OR l.leftover_recorded_revision_id IS DISTINCT FROM l.current_revision_id)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_LEFTOVER_REQUIRED: Record a leftover disposition for every current load mix.';
  END IF;
  SELECT COALESCE(sum(f.applied_acres),0) INTO v_active_total FROM public.job_applied_records r
    JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
   WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed';
  IF v_active_total<=0 THEN RAISE EXCEPTION 'FIELD_JOB_CLOSE_ZERO_ACRES: A job with zero sprayed acres must use the unsprayed end action.'; END IF;

  PERFORM set_config('crx.field_work_entry',p_job_id::text,true);
  PERFORM public._field_work_capture_prices(p_job_id,(SELECT min(COALESCE(r.spray_date,r.application_date)) FROM public.job_applied_records r
    WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND r.applied_acres>0),'first_spray');
  -- Luna r19 MED: a product a source-tank correction added to the carried mix after the pass was saved gets its price too.
  INSERT INTO public.field_job_price_snapshots(job_id, product_id, tier1_price_cents, tier2_price_cents,
    tier3_price_cents, customer_tier, unit_price_cents, captured_on, source)
  SELECT DISTINCT ON (p.id) p_job_id, p.id,
    CASE WHEN pp.tier1_price=round(pp.tier1_price,2) THEN (pp.tier1_price*100)::bigint END,
    CASE WHEN pp.tier2_price=round(pp.tier2_price,2) THEN (pp.tier2_price*100)::bigint END,
    CASE WHEN pp.tier3_price=round(pp.tier3_price,2) THEN (pp.tier3_price*100)::bigint END,
    t.tier,
    CASE t.tier WHEN 1 THEN CASE WHEN pp.tier1_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier1_price) END
                WHEN 2 THEN CASE WHEN pp.tier2_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier2_price) END
                ELSE CASE WHEN pp.tier3_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier3_price) END END,
    (l.confirmed_at AT TIME ZONE 'America/Chicago')::date, 'load_add'
    FROM public.job_applied_record_fields f
    JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
    JOIN public.field_loads l ON l.id=s.load_id
    CROSS JOIN LATERAL jsonb_to_recordset(public._field_load_carried_mix(l.carried_in_from_load_id,l.carried_in_gallons)) AS c(product_id uuid, amount numeric)
    JOIN public.products p ON p.id=c.product_id
    CROSS JOIN LATERAL public._field_work_price_on(p.id,(l.confirmed_at AT TIME ZONE 'America/Chicago')::date) pp
    CROSS JOIN LATERAL (SELECT COALESCE((SELECT cu.assigned_tier FROM public.jobs j JOIN public.customers cu ON cu.id=j.customer_id
                                          WHERE j.id=p_job_id),1) AS tier) t
    JOIN public.job_applied_records r ON r.id=f.application_record_id
   WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
     AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0 AND c.amount>0
   ORDER BY p.id,l.confirmed_at
  ON CONFLICT (job_id, product_id) DO NOTHING;
  -- Mason 2026-12-06 ("One price: first spray day"): every product is priced from price history at the first spray
  -- day it was used on this job (recipe products at the job's first spray day), whenever its row was written, so a late
  -- paper pass with an earlier date or a same-day catalog change cannot leave a different price.
  UPDATE public.field_job_price_snapshots sn
     SET tier1_price_cents=CASE WHEN pp.tier1_price=round(pp.tier1_price,2) THEN (pp.tier1_price*100)::bigint END,
         tier2_price_cents=CASE WHEN pp.tier2_price=round(pp.tier2_price,2) THEN (pp.tier2_price*100)::bigint END,
         tier3_price_cents=CASE WHEN pp.tier3_price=round(pp.tier3_price,2) THEN (pp.tier3_price*100)::bigint END,
         unit_price_cents=CASE sn.customer_tier
           WHEN 1 THEN CASE WHEN pp.tier1_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier1_price) END
           WHEN 2 THEN CASE WHEN pp.tier2_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier2_price) END
           ELSE CASE WHEN pp.tier3_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier3_price) END END,
         captured_on=fd.d
    FROM (SELECT x.product_id, min(x.d) AS d FROM (
            SELECT jc.product_id, (SELECT min(COALESCE(r0.spray_date,r0.application_date)) FROM public.job_applied_records r0
                WHERE r0.job_id=p_job_id AND r0.review_decision IS DISTINCT FROM 'removed' AND r0.applied_acres>0) AS d
              FROM public.job_chemicals jc WHERE jc.job_id=p_job_id
            UNION ALL
            SELECT i.product_id, COALESCE(r1.spray_date,r1.application_date)
              FROM public.job_applied_records r1 JOIN public.job_applied_record_fields f1 ON f1.application_record_id=r1.id
              JOIN public.job_applied_record_segments s1 ON s1.record_field_id=f1.id
              JOIN public.field_loads l1 ON l1.id=s1.load_id
              JOIN public.field_load_inputs i ON i.revision_id=l1.current_revision_id AND i.input_amount>0
             WHERE r1.job_id=p_job_id AND r1.review_decision IS DISTINCT FROM 'removed' AND f1.applied_acres>0
            UNION ALL
            SELECT c2.product_id, COALESCE(r2.spray_date,r2.application_date)
              FROM public.job_applied_records r2 JOIN public.job_applied_record_fields f2 ON f2.application_record_id=r2.id
              JOIN public.job_applied_record_segments s2 ON s2.record_field_id=f2.id
              JOIN public.field_loads l2 ON l2.id=s2.load_id
              CROSS JOIN LATERAL jsonb_to_recordset(public._field_load_carried_mix(l2.carried_in_from_load_id,l2.carried_in_gallons)) AS c2(product_id uuid, amount numeric)
             WHERE r2.job_id=p_job_id AND r2.review_decision IS DISTINCT FROM 'removed' AND f2.applied_acres>0
               AND l2.carried_in_from_load_id IS NOT NULL AND l2.carried_in_gallons>0 AND c2.amount>0
          ) x WHERE x.d IS NOT NULL GROUP BY x.product_id) fd
    CROSS JOIN LATERAL public._field_work_price_on(fd.product_id, fd.d) pp
   WHERE sn.job_id=p_job_id AND sn.product_id=fd.product_id;
  FOR v_record IN SELECT r.id,r.applicator_id,r.vehicle_id,r.spray_date,r.application_date,r.start_at,r.end_at,
        r.notes,r.applied_acres,r.start_weather_time,r.start_temp_f,r.start_wind_direction,r.start_wind_mph,r.start_humidity_pct,
        r.end_weather_time,r.end_temp_f,r.end_wind_direction,r.end_wind_mph,r.end_humidity_pct,r.carrier_rate_gpa,
        f.field_id,f.rup_values,f.applied_acres AS field_acres,f.extra_field,f.extra_added_under_customer_id,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('member_id',c.member_id,'member_name',c.member_name_snapshot,
          'crew_id',c.crew_id_snapshot,'crew_name',c.crew_name_snapshot) ORDER BY c.member_name_snapshot,c.member_id)
          FROM public.job_applied_record_crew c WHERE c.application_record_id=r.id),'[]'::jsonb) AS crew_members
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
     WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
     ORDER BY r.start_at,r.id
  LOOP
    -- Astra r2 #7: build the product list once, so the checked list is the filed list.
    v_products:=public._field_work_pass_products(v_record.id);
    -- Astra r4 #4: a product-specific restricted-use answer must name a product this pass actually sprayed.
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(v_record.rup_values,'[]'::jsonb)) e
        WHERE NULLIF(e->>'product_id','') IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v_products) pr WHERE pr->>'product_id'=e->>'product_id')) THEN
      RAISE EXCEPTION 'FIELD_JOB_CLOSE_RUP_PRODUCT: A pass has a restricted-use answer for a product it did not spray. Correct that pass first.';
    END IF;
    IF v_products IS NULL THEN RAISE EXCEPTION 'FIELD_JOB_CLOSE_PRODUCTS: Product details could not be built for a pass.'; END IF;
    -- Codex App P2: never file a product with no computable dose (no carrier rate and no recipe rate).
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(v_products) e
        WHERE jsonb_typeof(e->'quantity') IS DISTINCT FROM 'number' OR jsonb_typeof(e->'rate_per_acre') IS DISTINCT FROM 'number') THEN
      RAISE EXCEPTION 'FIELD_JOB_CLOSE_DOSE_REQUIRED: A product on a pass has no rate. Set the job carrier rate and re-save the pass, or correct the load.';
    END IF;
    v_record_number:=public.next_application_record_number();
    INSERT INTO public.application_records(record_number,source_type,source_id,customer_id,applicator_id,field_id,
      application_date,application_time,product_data,total_acres,total_volume,total_volume_unit,vehicle_id,
      weather_conditions,crew_members,notes,season,created_by,stock_deducted,job_applied_record_id,start_at,end_at,rup_values,
      applicator_name,applicator_license_number)
    -- Sol r10 HIGH 3: a sprayed extra field is filed under its stored payer, as the proof shows it, not the job's customer.
    VALUES(v_record_number,'job',p_job_id,
      CASE WHEN v_record.extra_field THEN COALESCE(v_record.extra_added_under_customer_id,v_job.customer_id) ELSE v_job.customer_id END,
      v_record.applicator_id,v_record.field_id,
      COALESCE(v_record.spray_date,v_record.application_date),(v_record.start_at AT TIME ZONE 'America/Chicago')::time,
      -- Astra r2: total spray volume is the pass acres at its carrier rate (close requires a rate).
      v_products,v_record.field_acres,v_record.field_acres*v_record.carrier_rate_gpa,'gal',v_record.vehicle_id,
      public._field_work_weather_json(v_record.id),
      v_record.crew_members,v_record.notes,v_job.season,v_actor,false,v_record.id,v_record.start_at,v_record.end_at,v_record.rup_values,
      -- Same applicator snapshots as the legacy writer (20260707050000): name, newest active license, else the profile's.
      (SELECT pr.full_name FROM public.profiles pr WHERE pr.id=v_record.applicator_id),
      COALESCE((SELECT al.license_number FROM public.applicator_licenses al WHERE al.profile_id=v_record.applicator_id
          AND al.is_active=true ORDER BY al.expiry_date DESC NULLS LAST LIMIT 1),
        (SELECT pr.applicator_license_number FROM public.profiles pr WHERE pr.id=v_record.applicator_id)))
    RETURNING id INTO v_app_record_id;
    INSERT INTO public.application_record_fields(application_record_id,field_id,acres,sort_order)
      VALUES(v_app_record_id,v_record.field_id,v_record.field_acres,0);
  END LOOP;
  PERFORM set_config('crx.field_review_close',p_job_id::text,true);
  -- Taha review MED 3: the PO/stock lock before the hold-sync trigger locks stock rows, as complete_job does.
  PERFORM pg_advisory_xact_lock(73492009);
  UPDATE public.jobs SET status='completed',completed_at=now() WHERE id=p_job_id;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'status','completed',
    'application_record_ids',COALESCE((SELECT jsonb_agg(ar.id ORDER BY ar.application_date,ar.id)
      FROM public.application_records ar WHERE ar.source_type='job' AND ar.source_id=p_job_id AND ar.job_applied_record_id IS NOT NULL),'[]'::jsonb));
  PERFORM public.save_idempotency(p_idempotency_key,'close_field_job',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'close_field_job',v_fp);
  RETURN v_result;
END;
$function$;

-- Re-emit the shared acreage rollup: batch rows exclude removed passes; at_completion remains byte-for-byte in behavior.
CREATE OR REPLACE FUNCTION public.recompute_job_applied_acres(p_job_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_path text;
BEGIN
  IF p_job_id IS NULL THEN RETURN; END IF;
  SELECT stock_path INTO v_path FROM public.jobs WHERE id=p_job_id;
  IF v_path='batch' THEN
    UPDATE public.job_applied_records r SET applied_acres=s.acres
      FROM (SELECT f.application_record_id,sum(f.applied_acres) AS acres FROM public.job_applied_record_fields f GROUP BY f.application_record_id) s
     WHERE r.id=s.application_record_id AND r.job_id=p_job_id AND r.applied_acres IS DISTINCT FROM s.acres;
    UPDATE public.jobs j SET applied_acres=COALESCE((SELECT sum(r.applied_acres) FROM public.job_applied_records r
        WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed'),0)
     WHERE j.id=p_job_id;
  ELSE
    -- Keep the legacy rollup on parent rows, including manual-only records with no field children.
    UPDATE public.jobs j SET applied_acres=COALESCE((SELECT sum(r.applied_acres)
        FROM public.job_applied_records r WHERE r.job_id=p_job_id),0)
     WHERE j.id=p_job_id;
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public.recompute_job_applied_acres(uuid) FROM PUBLIC, anon, authenticated, service_role;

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
              ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0)))
          FROM public.job_fields jf WHERE jf.job_id=j.id),0)),
    COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id',i.product_id,'product_name',i.product_name,'rate_per_acre',i.rate_per_acre,
      'rate_unit',i.rate_unit,'amount',i.input_amount,'unit',i.input_unit,'source_vendor_id',i.source_vendor_id,
      'source_vendor_name',i.source_vendor_name,'source_label',CASE WHEN i.source_customer_supplied THEN '(customer)' ELSE i.source_vendor_name END,
      'customer_supplied',i.source_customer_supplied,'warehouse',i.stock_location) ORDER BY i.product_name,i.id)
      FROM (SELECT fl.current_revision_id FROM public.field_load_jobs lj JOIN public.field_loads fl ON fl.id=lj.load_id
        WHERE lj.job_id=j.id ORDER BY fl.confirmed_at DESC,fl.id DESC LIMIT 1) latest
        JOIN public.field_load_inputs i ON i.revision_id=latest.current_revision_id AND i.originating_job_id=j.id),'[]'::jsonb),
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
REVOKE ALL ON FUNCTION public.get_mixable_jobs() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_mixable_jobs() TO authenticated;

CREATE OR REPLACE FUNCTION public._refuse_cancel_or_delete_loaded_job()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  IF TG_OP='DELETE' THEN
    IF EXISTS(SELECT 1 FROM public.field_load_jobs lj WHERE lj.job_id=OLD.id) THEN
      RAISE EXCEPTION 'JOB_HAS_FIELD_LOAD: This job is linked to a field load; it cannot be deleted.';
    END IF;
    IF OLD.stock_path='batch' AND EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
       WHERE r.job_id=OLD.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0) THEN
      RAISE EXCEPTION 'JOB_HAS_FIELD_WORK: This job has active sprayed acres; it cannot be deleted.';
    END IF;
    IF OLD.stock_path='batch' AND EXISTS(SELECT 1 FROM public.application_records ar JOIN public.blend_tickets bt ON bt.id=ar.source_id
       WHERE ar.source_type='blend_ticket' AND bt.job_id=OLD.id) THEN
      RAISE EXCEPTION 'JOB_HAS_FILED_BLEND_TICKET: this batch job has a filed blend ticket; enter its load, or undo the filing, before cancelling or deleting it';
    END IF;
    RETURN OLD;
  END IF;
  IF ((NEW.status='cancelled' AND OLD.status IS DISTINCT FROM 'cancelled') OR (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)) THEN
    IF EXISTS(SELECT 1 FROM public.field_load_jobs lj WHERE lj.job_id=OLD.id) THEN
      RAISE EXCEPTION 'JOB_HAS_FIELD_LOAD: This job is linked to a field load; it cannot be cancelled or deleted.';
    END IF;
    IF OLD.stock_path='batch' AND EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
       WHERE r.job_id=OLD.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0) THEN
      RAISE EXCEPTION 'JOB_HAS_FIELD_WORK: This job has active sprayed acres; it cannot be cancelled or deleted.';
    END IF;
    -- 2.1 Sol r9 HIGH kept (Codex App P2): a filed blend ticket is recorded work; Undo Filing removes the record first.
    IF OLD.stock_path='batch' AND EXISTS(SELECT 1 FROM public.application_records ar JOIN public.blend_tickets bt ON bt.id=ar.source_id
       WHERE ar.source_type='blend_ticket' AND bt.job_id=OLD.id) THEN
      RAISE EXCEPTION 'JOB_HAS_FILED_BLEND_TICKET: this batch job has a filed blend ticket; enter its load, or undo the filing, before cancelling or deleting it';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._refuse_cancel_or_delete_loaded_job() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._refuse_cancel_or_delete_loaded_job() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public._refuse_batch_invoice_before_billing()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
BEGIN
  IF NEW.stock_path='batch' AND OLD.status='completed' AND NEW.status='invoiced'
     AND current_setting('crx.field_billing',true) IS DISTINCT FROM NEW.id::text THEN
    RAISE EXCEPTION 'BATCH_JOB_BILLING_FORBIDDEN: Batch jobs move to invoiced through the field billing engine.';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._refuse_batch_invoice_before_billing() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER a3_refuse_batch_invoice_before_billing BEFORE UPDATE OF status ON public.jobs
  FOR EACH ROW EXECUTE FUNCTION public._refuse_batch_invoice_before_billing();
CREATE TRIGGER a1b_refuse_delete_loaded_or_sprayed_job BEFORE DELETE ON public.jobs
  FOR EACH ROW EXECUTE FUNCTION public._refuse_cancel_or_delete_loaded_job();

CREATE FUNCTION public.get_field_job_work(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in to view field work.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  SELECT jsonb_build_object(
    'job_id',v_job.id,'job_number',v_job.job_number,'status',v_job.status,
    'ready_for_review',(v_job.status='in_progress' AND v_job.field_work_done_at IS NOT NULL),
    'field_work_done_at',v_job.field_work_done_at,
    'planned_acres',COALESCE((SELECT sum(public._field_work_planned_acres(jf.job_id,jf.field_id)) FROM public.job_fields jf WHERE jf.job_id=v_job.id),0),
    'applied_acres',COALESCE((SELECT sum(f.applied_acres) FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
       WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed'),0),
    'fields',COALESCE((SELECT jsonb_agg(jsonb_build_object('field_id',x.field_id,'field_name',x.field_name,
      'planned_acres',x.planned_acres,'sprayed_acres',x.sprayed_acres,'closed_acres',x.closed_acres,
      'acres_left',greatest(0,x.planned_acres-x.sprayed_acres-x.closed_acres),'reported_acres_left',x.reported_left)
      ORDER BY x.field_name) FROM (
      -- Astra r2: an unplanned extra has no planned acres; the catalog acreage would show acres left that were never planned.
      SELECT scope.field_id,f.field_name,CASE WHEN jf.field_id IS NULL THEN 0
          ELSE COALESCE(jf.acres_to_treat,f.override_acres,f.measured_acres,f.total_acres,0) END AS planned_acres,
        COALESCE((SELECT sum(rf.applied_acres) FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
          WHERE r.job_id=v_job.id AND rf.field_id=scope.field_id AND r.review_decision IS DISTINCT FROM 'removed'),0) AS sprayed_acres,
        COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=v_job.id AND c.field_id=scope.field_id
          ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0) AS closed_acres,
        COALESCE((SELECT rf.acres_left FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
          WHERE r.job_id=v_job.id AND rf.field_id=scope.field_id AND r.review_decision IS DISTINCT FROM 'removed'
          ORDER BY r.start_at DESC NULLS LAST,r.id DESC LIMIT 1),0) AS reported_left
       FROM (SELECT jf.field_id FROM public.job_fields jf WHERE jf.job_id=v_job.id UNION
             SELECT DISTINCT f.field_id FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
              -- Astra r3 #12: any field with an active pass, so a field that left the plan still shows its reported acres.
              WHERE r.job_id=v_job.id AND f.field_id IS NOT NULL AND r.review_decision IS DISTINCT FROM 'removed') scope
       JOIN public.fields f ON f.id=scope.field_id LEFT JOIN public.job_fields jf ON jf.job_id=v_job.id AND jf.field_id=scope.field_id
    ) x),'[]'::jsonb),
    'passes',COALESCE((SELECT jsonb_agg(jsonb_build_object('record_id',r.id,'applicator_id',r.applicator_id,'vehicle_id',r.vehicle_id,
      'application_date',r.application_date,'spray_date',COALESCE(r.spray_date,r.application_date),'start_at',r.start_at,'end_at',r.end_at,
      'entry_source',r.entry_source,'entry_version',r.entry_version,'review_decision',r.review_decision,'review_reason',r.review_reason,
      'notes',r.notes,'created_by',r.created_by,'applied_acres',r.applied_acres,'carrier_rate_gpa',r.carrier_rate_gpa,
      -- Same shape save_field_work_pass takes, so an edit can send these back unchanged (it replaces them).
      'start_weather',jsonb_build_object('time',r.start_weather_time,'temp_f',r.start_temp_f,'wind_direction',r.start_wind_direction,
        'wind_mph',r.start_wind_mph,'humidity_pct',r.start_humidity_pct,'source',r.start_weather_source),
      'end_weather',jsonb_build_object('time',r.end_weather_time,'temp_f',r.end_temp_f,'wind_direction',r.end_wind_direction,
        'wind_mph',r.end_wind_mph,'humidity_pct',r.end_humidity_pct,'source',r.end_weather_source),
      'beginning_tach',r.beginning_tach,'end_tach',r.end_tach,
      'crew_member_ids',COALESCE((SELECT jsonb_agg(c.member_id ORDER BY c.member_id) FROM public.job_applied_record_crew c
        WHERE c.application_record_id=r.id),'[]'::jsonb),
      'duplicate',
      r.review_decision IS NULL AND
      EXISTS(SELECT 1 FROM public.job_applied_records other JOIN public.job_applied_record_fields ofl ON ofl.application_record_id=other.id
        JOIN public.job_applied_record_fields thisf ON thisf.application_record_id=r.id
        -- Sol r16 HIGH 2 / Luna r17 HIGH 1: an undecided pass stays flagged while a live pass shares its field and date;
        -- keeping the other pass does not clear this one. Same rule close applies.
        WHERE other.job_id=v_job.id AND other.id<>r.id AND other.review_decision IS DISTINCT FROM 'removed'
          AND thisf.applied_acres>0 AND ofl.applied_acres>0 AND ofl.field_id=thisf.field_id
          AND COALESCE(other.spray_date,other.application_date)=COALESCE(r.spray_date,r.application_date)),
      'field',jsonb_build_object('field_id',f.field_id,'extra_field',f.extra_field,'extra_field_note',f.extra_field_note,
        'extra_added_under_customer_id',f.extra_added_under_customer_id,'acres_left',f.acres_left,'resume_note',f.resume_note,
        'rup_values',f.rup_values,'field_name',fld.field_name,
        'rup_prompts',COALESCE((SELECT jsonb_agg(jsonb_build_object('prompt_id',p.id,'field_key',p.field_key,'label',p.label)
          ORDER BY p.sort_order,p.field_key) FROM public.restricted_use_state_prompts p WHERE p.state=fld.state AND p.is_active),'[]'::jsonb)),
      'segments',COALESCE((SELECT jsonb_agg(jsonb_build_object('segment_id',s.id,'load_id',s.load_id,
        'sprayed_revision_id',s.sprayed_revision_id,'applied_acres',s.applied_acres,'current_revision_id',l.current_revision_id,
        'changed',s.sprayed_revision_id IS DISTINCT FROM l.current_revision_id)
        ORDER BY s.created_at,s.id) FROM public.job_applied_record_segments s JOIN public.field_loads l ON l.id=s.load_id
          WHERE s.record_field_id=f.id),'[]'::jsonb)) ORDER BY r.start_at,r.id)
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      LEFT JOIN public.fields fld ON fld.id=f.field_id WHERE r.job_id=v_job.id),'[]'::jsonb),
    -- Astra r2 LOW: a closed job shows no open-job close blockers.
    'close_blockers',CASE WHEN v_job.status IN ('completed','invoiced') THEN '[]'::jsonb ELSE COALESCE((SELECT jsonb_agg(msg) FROM (VALUES
      (CASE WHEN COALESCE((SELECT sum(f.applied_acres) FROM public.job_applied_records r
        JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed'),0)<=0
        THEN 'There are no active sprayed acres. Use Ended unsprayed to finish the job.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_fields jf WHERE jf.job_id=v_job.id AND NOT EXISTS(
        SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
         WHERE r.job_id=v_job.id AND f.field_id=jf.field_id AND r.review_decision IS DISTINCT FROM 'removed')
        AND COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=v_job.id AND c.field_id=jf.field_id ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0)<public._field_work_planned_acres(jf.job_id,jf.field_id))
        THEN 'A planned field needs a pass or a full-acre closure.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id WHERE lj.job_id=v_job.id
        AND (l.leftover_disposition IS NULL OR l.leftover_recorded_revision_id IS DISTINCT FROM l.current_revision_id)) THEN 'A load needs a current leftover disposition.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id JOIN public.field_loads l ON l.id=s.load_id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0 AND COALESCE(r.carrier_rate_gpa,0)<=0
          AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0)
        THEN 'A pass with carried-in mix needs a carrier rate: set the job rate, then re-save the pass.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed'
          AND r.applied_acres>0 AND EXISTS(SELECT 1 FROM jsonb_array_elements(public._field_work_pass_products(r.id)) e
        WHERE jsonb_typeof(e->'quantity') IS DISTINCT FROM 'number' OR jsonb_typeof(e->'rate_per_acre') IS DISTINCT FROM 'number'))
        THEN 'A product on a pass has no rate: set the job carrier rate and re-save the pass, or correct the load.' END),
      -- Luna r22 MED 6: mirror close's FIELD_JOB_CLOSE_RUP_PRODUCT check.
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(f.rup_values,'[]'::jsonb)) e WHERE NULLIF(e->>'product_id','') IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(public._field_work_pass_products(r.id)) pr WHERE pr->>'product_id'=e->>'product_id')))
        THEN 'A pass has a restricted-use answer for a product it did not spray: correct that pass first.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id JOIN public.field_loads l ON l.id=s.load_id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0
          AND public._field_work_carried_unconverted(l.carried_in_from_load_id))
        THEN 'Carried-in mix holds a product with no stock-unit conversion: correct that load first.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id
          JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id
        WHERE lj.job_id=v_job.id AND i.stock_amount IS NULL AND i.input_amount>0 AND NOT COALESCE(i.source_customer_supplied,false))
        THEN 'A load holds a product with no stock-unit conversion, so no stock was taken: correct that load first.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND public._field_work_load_has_add(s.load_id))
        THEN 'A pass sprayed a load that had product added mid-tank: closing such a job is not supported yet.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
          JOIN public.job_applied_records o ON o.job_id=r.job_id AND o.id<>r.id AND o.review_decision IS DISTINCT FROM 'removed'
          JOIN public.job_applied_record_fields ofl ON ofl.application_record_id=o.id AND ofl.field_id=f.field_id
        WHERE r.job_id=v_job.id AND r.review_decision IS NULL AND f.applied_acres>0 AND ofl.applied_acres>0
          AND COALESCE(o.spray_date,o.application_date)=COALESCE(r.spray_date,r.application_date))
        THEN 'A pass may duplicate another on the same field and date: keep or remove it first.' END),
      (CASE WHEN public._field_work_history_too_long(v_job.id)
        THEN 'A sprayed tank has more than 100 carried-in tanks or corrections behind it, so its dose cannot be filed yet.' END),
      (CASE WHEN public._field_work_dose_unmeasured(v_job.id)
        THEN 'Every pass needs a carrier rate and every load it sprayed needs its tank gallons: set the job carrier rate and re-save the pass, or correct the load.' END),
      (CASE WHEN public._field_work_load_overdrawn(v_job.id)
        THEN 'A tank this job sprayed or carried from has more gallons sprayed plus leftover than it held, or a pass with no carrier rate: correct the pass acres, rate or leftover.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.application_records ar JOIN public.blend_tickets bt ON bt.id=ar.source_id
          WHERE ar.source_type='blend_ticket' AND bt.job_id=v_job.id)
        THEN 'The blend ticket is already filed as a spray record: undo that filing before closing.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND (f.field_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.job_applied_record_segments s WHERE s.record_field_id=f.id)))
        THEN 'A positive-acre pass needs a field and a load segment.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM (
        SELECT DISTINCT ON (f.field_id) f.field_id,f.acres_left,r.updated_at
          FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
         WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.field_id IS NOT NULL
         ORDER BY f.field_id,r.start_at DESC NULLS LAST,r.id DESC
      ) latest WHERE COALESCE(latest.acres_left,0)>
        COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=v_job.id AND c.field_id=latest.field_id AND c.closed_at>latest.updated_at ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0))
        THEN 'Reported acres remain open.' END)) AS blockers(msg) WHERE msg IS NOT NULL),'[]'::jsonb) END
  ) INTO v_result;
  RETURN v_result;
END;
$function$;

CREATE FUNCTION public.get_field_extra_field_choices(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in to view eligible fields.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('field_id',f.id,'field_name',f.field_name,
    'acres',COALESCE(f.override_acres,f.measured_acres,f.total_acres,0)) ORDER BY f.field_name),'[]'::jsonb)
    INTO v_result FROM public.fields f WHERE f.is_active
      AND NOT EXISTS(SELECT 1 FROM public.job_fields jf WHERE jf.job_id=p_job_id AND jf.field_id=f.id)
      AND public._field_work_extra_eligible(p_job_id,f.id,(now() AT TIME ZONE 'America/Chicago')::date);
  RETURN v_result;
END;
$function$;

CREATE FUNCTION public.get_field_spray_record(p_job_id uuid,p_field_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in to view spray records.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  IF v_job.status IN ('completed','invoiced') THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('application_record_id',ar.id,'record_number',ar.record_number,
      'field_id',ar.field_id,'application_date',ar.application_date,'applicator_id',ar.applicator_id,'vehicle_id',ar.vehicle_id,
      'start_at',ar.start_at,'end_at',ar.end_at,'total_acres',ar.total_acres,'total_volume',ar.total_volume,
      'total_volume_unit',ar.total_volume_unit,'product_data',ar.product_data,
      'weather_conditions',ar.weather_conditions,'crew_members',ar.crew_members,'rup_values',ar.rup_values)
      ORDER BY ar.application_date,ar.id),'[]'::jsonb) INTO v_result FROM public.application_records ar
      WHERE ar.source_type='job' AND ar.source_id=p_job_id AND ar.field_id=p_field_id;
  ELSE
    SELECT COALESCE(jsonb_agg(jsonb_build_object('record_id',r.id,'field_id',f.field_id,
      'application_date',COALESCE(r.spray_date,r.application_date),'start_at',r.start_at,'end_at',r.end_at,
      'applicator_id',r.applicator_id,'vehicle_id',r.vehicle_id,'acres',f.applied_acres,'total_acres',f.applied_acres,
      'total_volume',f.applied_acres*r.carrier_rate_gpa,'total_volume_unit',CASE WHEN r.carrier_rate_gpa IS NOT NULL THEN 'gal' END,
      'product_data',public._field_work_pass_products(r.id),
      'weather_conditions',public._field_work_weather_json(r.id),
      'crew_members',COALESCE((SELECT jsonb_agg(jsonb_build_object('member_id',c.member_id,'member_name',c.member_name_snapshot,
        'crew_id',c.crew_id_snapshot,'crew_name',c.crew_name_snapshot) ORDER BY c.member_name_snapshot,c.member_id)
        FROM public.job_applied_record_crew c WHERE c.application_record_id=r.id),'[]'::jsonb),
      'rup_values',f.rup_values) ORDER BY r.start_at,r.id),'[]'::jsonb)
      INTO v_result FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      WHERE r.job_id=p_job_id AND f.field_id=p_field_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0;
  END IF;
  RETURN v_result;
END;
$function$;

CREATE FUNCTION public.save_restricted_use_state_prompt(
  p_state text,p_field_key text,p_label text,p_sort_order integer,p_is_active boolean,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_fp text; v_replay jsonb; v_result jsonb; v_id uuid;
BEGIN
  IF v_actor IS NULL OR NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active AND p.role='admin') THEN
    RAISE EXCEPTION 'FIELD_WORK_PROMPT_ADMIN: Only an active admin can edit restricted-use prompts.';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF COALESCE(p_state,'') !~ '^[A-Z]{2}$' OR NULLIF(btrim(p_field_key),'') IS NULL OR NULLIF(btrim(p_label),'') IS NULL THEN
    RAISE EXCEPTION 'FIELD_WORK_PROMPT_INVALID: Enter a two-letter state, key, and label.';
  END IF;
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'state',p_state,'field_key',p_field_key,
    'label',p_label,'sort_order',p_sort_order,'is_active',p_is_active));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'save_restricted_use_state_prompt',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  INSERT INTO public.restricted_use_state_prompts(state,field_key,label,sort_order,is_active)
    VALUES(p_state,btrim(p_field_key),btrim(p_label),COALESCE(p_sort_order,0),COALESCE(p_is_active,true))
    ON CONFLICT(state,field_key) DO UPDATE SET label=EXCLUDED.label,sort_order=EXCLUDED.sort_order,is_active=EXCLUDED.is_active
    RETURNING id INTO v_id;
  -- Luna r22 LOW 8: re-check the admin role after any wait on the prompt row, as the office actions do (Luna r19).
  IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active AND p.role='admin') THEN
    RAISE EXCEPTION 'FIELD_WORK_PROMPT_ADMIN: Only an active admin can edit restricted-use prompts.';
  END IF;
  v_result:=jsonb_build_object('success',true,'prompt_id',v_id,'state',p_state,'field_key',btrim(p_field_key));
  PERFORM public.save_idempotency(p_idempotency_key,'save_restricted_use_state_prompt',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'save_restricted_use_state_prompt',v_fp);
  RETURN v_result;
END;
$function$;

-- Browser callers enter through these SECURITY DEFINER RPCs; direct writes stay closed.
REVOKE ALL ON FUNCTION public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text) FROM PUBLIC,anon,service_role;
REVOKE ALL ON FUNCTION public.set_field_job_done(uuid,boolean,text) FROM PUBLIC,anon,service_role;
REVOKE ALL ON FUNCTION public.review_field_work_pass(uuid,text,text,integer,text) FROM PUBLIC,anon,service_role;
REVOKE ALL ON FUNCTION public.link_field_work_pass_field(uuid,uuid,integer,text) FROM PUBLIC,anon,service_role;
REVOKE ALL ON FUNCTION public.close_field_remaining_acres(uuid,uuid,numeric,text,text) FROM PUBLIC,anon,service_role;
REVOKE ALL ON FUNCTION public.end_field_job_unsprayed(uuid,text,text) FROM PUBLIC,anon,service_role;
REVOKE ALL ON FUNCTION public.close_field_job(uuid,text) FROM PUBLIC,anon,service_role;
REVOKE ALL ON FUNCTION public.get_field_job_work(uuid) FROM PUBLIC,anon,service_role;
REVOKE ALL ON FUNCTION public.get_field_extra_field_choices(uuid) FROM PUBLIC,anon,service_role;
REVOKE ALL ON FUNCTION public.get_field_spray_record(uuid,uuid) FROM PUBLIC,anon,service_role;
REVOKE ALL ON FUNCTION public.save_restricted_use_state_prompt(text,text,text,integer,boolean,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_field_job_done(uuid,boolean,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.review_field_work_pass(uuid,text,text,integer,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.link_field_work_pass_field(uuid,uuid,integer,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.close_field_remaining_acres(uuid,uuid,numeric,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.end_field_job_unsprayed(uuid,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.close_field_job(uuid,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_field_job_work(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_field_extra_field_choices(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_field_spray_record(uuid,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_restricted_use_state_prompt(text,text,text,integer,boolean,text) TO authenticated;

-- Mason 2026-12-01 ("A: No, review first"): once a crew has recorded spraying on a planned field, the office
-- cannot remove that field from the job until the pass is removed in review. Deferred so a job save that
-- deletes and re-inserts its field list still passes when the field comes back. Adding fields stays allowed.
CREATE FUNCTION public._field_work_refuse_worked_field_removal()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.jobs j WHERE j.id=OLD.job_id AND j.stock_path='batch')
     AND NOT EXISTS (SELECT 1 FROM public.job_fields jf WHERE jf.job_id=OLD.job_id AND jf.field_id=OLD.field_id)
     AND EXISTS (SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
       WHERE r.job_id=OLD.job_id AND f.field_id=OLD.field_id AND NOT f.extra_field AND f.applied_acres > 0
         AND r.review_decision IS DISTINCT FROM 'removed') THEN
    RAISE EXCEPTION 'FIELD_PLAN_FIELD_HAS_WORK: Spraying is recorded on this field. Remove that pass in review before taking the field off the job.';
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_work_refuse_worked_field_removal() FROM PUBLIC, anon, authenticated, service_role;
CREATE CONSTRAINT TRIGGER job_fields_refuse_worked_field_removal
  AFTER DELETE OR UPDATE OF job_id, field_id ON public.job_fields
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public._field_work_refuse_worked_field_removal();

DO $postflight$
BEGIN
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid='public.job_applied_record_segments'::regclass)
     OR NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid='public.job_applied_record_reviews'::regclass)
     OR NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid='public.field_job_acre_closures'::regclass)
     OR NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid='public.field_job_price_snapshots'::regclass)
     OR NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid='public.field_job_service_rate_snapshots'::regclass)
     OR NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid='public.restricted_use_state_prompts'::regclass) THEN
    RAISE EXCEPTION 'FIELD_WORK_ENTRIES_POSTFLIGHT: every new table must have row-level security enabled';
  END IF;
  IF has_function_privilege('anon','public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)','EXECUTE')
     OR has_function_privilege('service_role','public.close_field_job(uuid,text)','EXECUTE')
     OR has_function_privilege('authenticated','public._field_work_assert_access(uuid,uuid,boolean)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.get_job_proof_data(uuid,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'FIELD_WORK_ENTRIES_POSTFLIGHT: RPC grants or private helper grants are broader than intended';
  END IF;
END
$postflight$;
