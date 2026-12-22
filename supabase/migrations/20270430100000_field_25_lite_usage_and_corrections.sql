-- 20270430100000: Field Application 2.5 (lite). Planned-vs-actual usage per closed batch job, office decisions on
-- products more than 5% off plan, a ready-to-bill check, correction mode for closed batch jobs, the label-maximum
-- note, and one spray-record line per product.
-- Contract: docs/plans/2026-12-21-field-25-lite-CONTRACT.md (Part 0 of the design Mason agreed on 2026-12-21:
-- bill = job rate x acres actually sprayed; tank math is a reference that never writes a bill by itself).
-- ROLLBACK: scripts/smoke/field-25-lite-reverse.sql re-emits the seven write-side bodies and the seven spray-record readers
-- replaced here and drops the new functions; the four new tables, their rows and being_corrected are kept. Production has no batch jobs and the batch switch is off.
-- actor-binding-check: exempt (no public RPC takes an actor; private helpers that take one are revoked from every API role and their callers pass auth.uid())

SET LOCAL lock_timeout = '5s';
CREATE TEMP TABLE field_25_lite_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.field_25_lite_tx') IS NULL
     OR (SELECT transaction_id FROM pg_temp.field_25_lite_tx) IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'FIELD_25_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF to_regclass('public.field_tank_mismatch_acceptances') IS NULL
     OR to_regprocedure('public._field_work_tank_state(uuid)') IS NULL THEN
    RAISE EXCEPTION 'FIELD_25_PREFLIGHT: apply 20270419170000 (tank flag) first';
  END IF;
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid=to_regclass('public.job_product_epa') AND NOT attisdropped
       AND attname IN ('max_label_rate','max_label_rate_unit','label_source')) <> 3
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid=to_regclass('public.job_product_epa')
                     AND t.tgname='trg_job_product_epa_keep_label' AND t.tgenabled='O') THEN
    RAISE EXCEPTION 'FIELD_25_PREFLIGHT: apply 20270430090000 (label values kept on a sprayed job) first';
  END IF;
  IF to_regclass('public.field_job_billing_decisions') IS NOT NULL
     OR to_regprocedure('public.get_field_job_usage(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_25_PREFLIGHT: this migration was already applied';
  END IF;
  -- The seven live bodies replaced below must be the reviewed ones.
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_work_assert_access(uuid,uuid,boolean)'::regprocedure) IS DISTINCT FROM '137f826b207e8ab3991a8a1a8ddeb3ad'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.correct_field_load(uuid,uuid,text,jsonb,text)'::regprocedure) IS DISTINCT FROM '26c13fd8d302e8cf470a107cef1024d1'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.close_field_job(uuid,text)'::regprocedure) IS DISTINCT FROM '39c86744b542627ba0a86c94ce824ffd'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.end_field_job_unsprayed(uuid,text,text)'::regprocedure) IS DISTINCT FROM '8dfa7c049e6788d0d76814cd0db7cf3a'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_work_pass_products(uuid)'::regprocedure) IS DISTINCT FROM 'c86a58e7c19cceac5f995f1d46591e09'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.review_field_work_pass(uuid,text,text,integer,text)'::regprocedure) IS DISTINCT FROM '4b4e2483bac30dcdc70348d72aa4c3c3'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text)'::regprocedure) IS DISTINCT FROM 'a240d451300f4a971cf06cf485bf0929' THEN
    RAISE EXCEPTION 'FIELD_25_PREFLIGHT: a replaced 2.2 function is not the reviewed body';
  END IF;
  -- The seven readers of filed spray records re-emitted below, which now return the being-corrected mark.
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.get_logbook_by_applicator(uuid,date,date)'::regprocedure) IS DISTINCT FROM '437813dedcab1c72526dd7c5341fe131'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.get_logbook_by_customer(uuid,date,date)'::regprocedure) IS DISTINCT FROM '388ae0991aaff234820ab0aaf1b0c39b'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.get_logbook_by_field(uuid,date,date)'::regprocedure) IS DISTINCT FROM '61aa511789de5de1d2f4a9f96dda854e'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.get_logbook_faa(date,date)'::regprocedure) IS DISTINCT FROM '9302f0a0cc8b2e90d08763d65b2d6ad2'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.get_lot_application_trace(text)'::regprocedure) IS DISTINCT FROM 'f8a1dbd7b3384a737640bd9bc98932b1'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.get_field_dashboard(uuid,integer)'::regprocedure) IS DISTINCT FROM 'd23f7db79cea23d77983d3459e802264'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.get_field_spray_record(uuid,uuid)'::regprocedure) IS DISTINCT FROM '0e6bb06c4946c4d0742a2a200d2f7387' THEN
    RAISE EXCEPTION 'FIELD_25_PREFLIGHT: a spray record reader is not the reviewed body';
  END IF;
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
       AND p.proname IN ('_field_work_assert_access','correct_field_load','close_field_job','end_field_job_unsprayed','_field_work_pass_products','review_field_work_pass','set_application_record_lots',
         'get_logbook_by_applicator','get_logbook_by_customer','get_logbook_by_field','get_logbook_faa','get_lot_application_trace','get_field_dashboard','get_field_spray_record')) <> 14 THEN
    RAISE EXCEPTION 'FIELD_25_PREFLIGHT: overload drift on a replaced function';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------------------------------------------
-- Tables. Office read only (the spray record history: no direct reading at all); every write goes through the RPCs below.
-- ---------------------------------------------------------------------------------------------------------------

-- Office choices per job and CRX product (append-only; the latest row of a kind wins). kind 'quantity': the billed
-- amount for a product flagged more than 5% off plan, with the planned and actual it was decided against, so a later
-- change to either makes the choice stale. kind 'zero_price': the office confirms the product bills at no price, for the
-- billable quantity stored in the row (a different billable quantity needs a new confirmation). The retry key is kept
-- for good, so a retry after the shared 24-hour receipt expires returns this row instead of adding a newer one.
CREATE TABLE public.field_job_billing_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('quantity','zero_price')),
  choice text CHECK (choice IS NULL OR choice IN ('planned','actual','typed')),
  quantity numeric NOT NULL CHECK (quantity >= 0 AND quantity < 'Infinity'),
  unit text,
  planned_basis numeric,
  actual_basis numeric,
  reason text,
  decided_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) > 0),
  request_fingerprint text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT field_job_billing_decisions_shape_check CHECK (
    (kind = 'quantity' AND choice IS NOT NULL)
    OR (kind = 'zero_price' AND choice IS NULL AND length(btrim(COALESCE(reason,''))) > 0)),
  CONSTRAINT field_job_billing_decisions_typed_reason_check CHECK (choice IS DISTINCT FROM 'typed' OR length(btrim(COALESCE(reason,''))) > 0),
  CONSTRAINT field_job_billing_decisions_key_unique UNIQUE (decided_by, kind, idempotency_key)
);
CREATE INDEX field_job_billing_decisions_latest_idx ON public.field_job_billing_decisions(job_id, product_id, kind, decided_at DESC, id DESC);
CREATE INDEX field_job_billing_decisions_product_idx ON public.field_job_billing_decisions(product_id);

-- An optional office note for a product a pass sprayed above its label maximum (a warning, Mason 2026-12-21). Append-only. covers is
-- what the note documents, taken when it is saved: each pass then over the maximum, with its highest rate and the
-- maximum it was compared with. A note covers a pass only up to that rate against that maximum, so a later or higher
-- exceedance needs a new note (Sol r2 HIGH 2).
CREATE TABLE public.field_job_label_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  note text NOT NULL CHECK (length(btrim(note)) > 0),
  covers jsonb NOT NULL CHECK (jsonb_typeof(covers) = 'array' AND jsonb_array_length(covers) > 0),
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) > 0),
  request_fingerprint text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT field_job_label_notes_key_unique UNIQUE (created_by, idempotency_key)
);
CREATE INDEX field_job_label_notes_job_idx ON public.field_job_label_notes(job_id, product_id, created_at DESC, id DESC);
CREATE INDEX field_job_label_notes_product_idx ON public.field_job_label_notes(product_id);

-- A correction of a closed batch job. The job's status never changes, so holds are never rebuilt. billable_before and
-- billable_after are the per-product billable quantities when it opened and closed: on an invoiced job a difference is
-- the "usage changed" the admin settles by hand (the invoice is never changed here).
CREATE TABLE public.field_job_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  had_invoice boolean NOT NULL,
  opened_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  billable_before jsonb NOT NULL CHECK (jsonb_typeof(billable_before) = 'array'),
  closed_by uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  closed_at timestamptz,
  billable_after jsonb CHECK (billable_after IS NULL OR jsonb_typeof(billable_after) = 'array'),
  -- The sprayed acres on each field and its payer, when it opened and closed. Kept apart from the product rows, so a job
  -- with only grower-supplied products (no billable rows) still shows acres moved between fields.
  field_acres_before jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(field_acres_before) = 'array'),
  field_acres_after jsonb CHECK (field_acres_after IS NULL OR jsonb_typeof(field_acres_after) = 'array'),
  ended_unsprayed boolean NOT NULL DEFAULT false,
  -- Retry keys kept for good: an old Start or Finish retried after the shared receipt expires returns its own result
  -- and can never open or close a different correction.
  start_key text NOT NULL CHECK (length(btrim(start_key)) > 0),
  start_fingerprint text NOT NULL,
  finish_key text,
  -- Each pass's tanks when the correction opened: a filed lot stays on a record only while its pass's tanks stay the
  -- same (Sol r1 HIGH 1, 2).
  pass_tanks_before jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(pass_tanks_before) = 'object'),
  -- The products already priced on the job when it opened, read under the job lock: a price saved after that belongs to
  -- this correction, whatever its clock time says.
  priced_products_before uuid[] NOT NULL DEFAULT '{}'::uuid[],
  -- Set at Finish: the job's spray records then (a late retry returns these, Sol r1), and the records whose lots the
  -- office must enter again because their pass's tanks changed.
  filed_record_ids jsonb CHECK (filed_record_ids IS NULL OR jsonb_typeof(filed_record_ids) = 'array'),
  lots_to_review jsonb CHECK (lots_to_review IS NULL OR jsonb_typeof(lots_to_review) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT field_job_corrections_results_check CHECK (
    (closed_at IS NULL) = (filed_record_ids IS NULL) AND (closed_at IS NULL) = (lots_to_review IS NULL)),
  CONSTRAINT field_job_corrections_closed_check CHECK (
    (closed_at IS NULL AND closed_by IS NULL AND billable_after IS NULL AND field_acres_after IS NULL AND finish_key IS NULL)
    OR (closed_at IS NOT NULL AND closed_by IS NOT NULL AND billable_after IS NOT NULL AND field_acres_after IS NOT NULL AND finish_key IS NOT NULL)),
  CONSTRAINT field_job_corrections_start_key_unique UNIQUE (opened_by, start_key)
);
CREATE UNIQUE INDEX field_job_corrections_one_open_idx ON public.field_job_corrections(job_id) WHERE closed_at IS NULL;
-- A Finish key closes one correction only, for good (Luna r1 #4).
CREATE UNIQUE INDEX field_job_corrections_finish_key_idx ON public.field_job_corrections(closed_by, finish_key) WHERE finish_key IS NOT NULL;
CREATE INDEX field_job_corrections_job_idx ON public.field_job_corrections(job_id, opened_at DESC);
CREATE INDEX field_job_corrections_closed_by_idx ON public.field_job_corrections(closed_by);

-- The original of a spray record a correction re-filed or removed (record, its field row and its lots, as JSON).
CREATE TABLE public.application_record_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_record_id uuid NOT NULL,
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
  correction_id uuid NOT NULL REFERENCES public.field_job_corrections(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('updated','deleted')),
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object'),
  fields jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'array'),
  lots jsonb NOT NULL CHECK (jsonb_typeof(lots) = 'array'),
  -- What the record was built from when the correction opened: its tanks (with revisions) and the pass's fingerprint.
  pass_tanks jsonb CHECK (pass_tanks IS NULL OR jsonb_typeof(pass_tanks) = 'object'),
  archived_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  archived_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX application_record_history_record_idx ON public.application_record_history(application_record_id, archived_at DESC);
CREATE INDEX application_record_history_job_idx ON public.application_record_history(job_id);
CREATE INDEX application_record_history_correction_idx ON public.application_record_history(correction_id);
CREATE INDEX application_record_history_archived_by_idx ON public.application_record_history(archived_by);

ALTER TABLE public.field_job_billing_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.field_job_label_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.field_job_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.application_record_history ENABLE ROW LEVEL SECURITY;

CREATE POLICY field_job_billing_decisions_office_select ON public.field_job_billing_decisions
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))));
CREATE POLICY field_job_label_notes_office_select ON public.field_job_label_notes
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))));
CREATE POLICY field_job_corrections_office_select ON public.field_job_corrections
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))));
-- The history holds lot numbers beside fields and customers, so no API role may select from it: people reach it through Lot
-- Trace, which obeys its page switch. The admin policy is what would apply if a later change ever granted SELECT.
CREATE POLICY application_record_history_admin_select ON public.application_record_history
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active AND p.role = 'admin'));

REVOKE ALL ON TABLE public.field_job_billing_decisions, public.field_job_label_notes, public.field_job_corrections,
  public.application_record_history FROM PUBLIC, anon, authenticated, service_role;
-- Default privileges also give new tables to other roles (a reporting login on production): take those back too.
DO $strip_grants$
DECLARE v_grant record;
BEGIN
  FOR v_grant IN SELECT DISTINCT c.oid::regclass AS tbl, a.grantee::regrole AS role
      FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.oid IN ('public.field_job_billing_decisions'::regclass,'public.field_job_label_notes'::regclass,
             'public.field_job_corrections'::regclass,'public.application_record_history'::regclass)
       AND a.grantee<>c.relowner AND a.grantee<>0
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM %s', v_grant.tbl, v_grant.role);
  END LOOP;
END
$strip_grants$;
GRANT SELECT ON TABLE public.field_job_billing_decisions, public.field_job_label_notes, public.field_job_corrections TO authenticated;

CREATE TRIGGER set_field_job_billing_decisions_updated_at BEFORE UPDATE ON public.field_job_billing_decisions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
CREATE TRIGGER set_field_job_label_notes_updated_at BEFORE UPDATE ON public.field_job_label_notes
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
CREATE TRIGGER set_field_job_corrections_updated_at BEFORE UPDATE ON public.field_job_corrections
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
CREATE TRIGGER set_application_record_history_updated_at BEFORE UPDATE ON public.application_record_history
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

-- The mark on a filed spray record (Mason, 2026-12-21: mark it). True from Start to Finish of a correction, while the
-- record may still hold the numbers being corrected. It lives on the row, so whoever reads a record reads its mark in
-- the same query. Lists, logbooks and exports show it; the spray report refuses to print. Only Start and Finish write it.
ALTER TABLE public.application_records ADD COLUMN being_corrected boolean NOT NULL DEFAULT false;

CREATE FUNCTION public._field_25_append_only()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  RAISE EXCEPTION 'FIELD_25_APPEND_ONLY: % rows cannot be changed or deleted.', TG_TABLE_NAME;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_25_append_only() FROM PUBLIC, anon, authenticated, service_role;
-- A correction row is part of the audit trail: Finish fills it in once, then it is final, and it is never deleted.
CREATE FUNCTION public._field_25_correction_final()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_25_CORRECTION_FINAL: a finished correction cannot be changed, and no correction can be deleted.';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_25_correction_final() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER field_job_corrections_final BEFORE UPDATE OR DELETE ON public.field_job_corrections
  FOR EACH ROW EXECUTE FUNCTION public._field_25_correction_final();
CREATE TRIGGER field_job_billing_decisions_append_only BEFORE UPDATE OR DELETE ON public.field_job_billing_decisions
  FOR EACH ROW EXECUTE FUNCTION public._field_25_append_only();
CREATE TRIGGER field_job_label_notes_append_only BEFORE UPDATE OR DELETE ON public.field_job_label_notes
  FOR EACH ROW EXECUTE FUNCTION public._field_25_append_only();
CREATE TRIGGER application_record_history_append_only BEFORE UPDATE OR DELETE ON public.application_record_history
  FOR EACH ROW EXECUTE FUNCTION public._field_25_append_only();

-- ---------------------------------------------------------------------------------------------------------------
-- Usage: planned (recipe rate x sprayed acres) and actual (tank contents split by acres). Reference numbers only.
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION public._field_job_is_invoiced(p_job_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = p_job_id AND (j.invoice_id IS NOT NULL OR j.status = 'invoiced'))
$function$;
REVOKE ALL ON FUNCTION public._field_job_is_invoiced(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._field_job_open_correction(p_job_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT c.id FROM public.field_job_corrections c WHERE c.job_id = p_job_id AND c.closed_at IS NULL
$function$;
REVOKE ALL ON FUNCTION public._field_job_open_correction(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- What each tank used of each product: (put in + carried in) x (1 - share of the tank that left as a carried or tote
-- leftover). NULL when an input on the tank has no stock-unit conversion (its amount is unknown).
CREATE FUNCTION public._field_job_tank_used(p_load_ids uuid[])
RETURNS TABLE(load_id uuid, product_id uuid, customer_supplied boolean, used numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH t AS (
    SELECT l.id, l.current_revision_id, l.carried_in_from_load_id, l.carried_in_gallons, l.leftover_gallons,
           l.leftover_disposition, l.finished_gallons + l.carried_in_gallons AS held
      FROM public.field_loads l WHERE l.id = ANY (p_load_ids)
  ), contents AS (
    SELECT t.id AS load_id, i.product_id, COALESCE(i.source_customer_supplied, false) AS cs, i.stock_amount AS amount,
           (i.stock_amount IS NULL AND i.input_amount > 0) AS unknown
      FROM t JOIN public.field_load_inputs i ON i.revision_id = t.current_revision_id
    UNION ALL
    -- Sol r2: a carry recorded larger than its source tank held is not a measurement; its products are unknown, so the
    -- office types the bill amount instead of being offered an inflated actual.
    -- (Sol r3) anywhere up the carry chain, since each carried mix is built from the one before it.
    SELECT t.id, c.product_id, COALESCE(c.customer_supplied, false),
           CASE WHEN ov.oversized THEN NULL ELSE c.amount END, ov.oversized
      FROM t CROSS JOIN LATERAL (WITH RECURSIVE chain(load_id, depth) AS (
               SELECT t.id, 0
               UNION ALL
               SELECT l.carried_in_from_load_id, chain.depth + 1 FROM chain JOIN public.field_loads l ON l.id = chain.load_id
                WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons > 0 AND chain.depth < 100)
             SELECT EXISTS (SELECT 1 FROM chain JOIN public.field_loads l ON l.id = chain.load_id
                              JOIN public.field_loads src ON src.id = l.carried_in_from_load_id
                             WHERE l.carried_in_gallons > 0 AND l.carried_in_gallons > src.finished_gallons + src.carried_in_gallons)
                    AS oversized) ov
      CROSS JOIN LATERAL jsonb_to_recordset(public._field_load_carried_mix(t.carried_in_from_load_id, t.carried_in_gallons))
        AS c(product_id uuid, amount numeric, customer_supplied boolean)
     WHERE t.carried_in_from_load_id IS NOT NULL AND t.carried_in_gallons > 0
    UNION ALL
    -- The carried mix skips an upstream input with no stock conversion; its product is unknown here, never missing.
    SELECT t.id, i.product_id, COALESCE(i.source_customer_supplied, false), NULL, true
      FROM t JOIN LATERAL (WITH RECURSIVE chain(load_id, depth) AS (
               SELECT t.carried_in_from_load_id, 0
               UNION ALL
               SELECT l.carried_in_from_load_id, chain.depth + 1 FROM chain JOIN public.field_loads l ON l.id = chain.load_id
                WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons > 0 AND chain.depth < 100)
             SELECT chain.load_id FROM chain) up ON true
      JOIN public.field_loads ul ON ul.id = up.load_id
      JOIN public.field_load_inputs i ON i.revision_id = ul.current_revision_id AND i.stock_amount IS NULL AND i.input_amount > 0
     WHERE t.carried_in_from_load_id IS NOT NULL AND t.carried_in_gallons > 0
  )
  SELECT c.load_id, c.product_id, c.cs,
         CASE WHEN bool_or(c.unknown) THEN NULL
              ELSE sum(COALESCE(c.amount, 0)) * (1 - CASE WHEN t.leftover_disposition IN ('carried','to_tote') AND t.held > 0
                     THEN LEAST(COALESCE(t.leftover_gallons, 0), t.held) / t.held ELSE 0 END) END
    FROM contents c JOIN t ON t.id = c.load_id
   GROUP BY c.load_id, c.product_id, c.cs, t.leftover_disposition, t.held, t.leftover_gallons
$function$;
REVOKE ALL ON FUNCTION public._field_job_tank_used(uuid[]) FROM PUBLIC, anon, authenticated, service_role;

-- A rate unit as the converter must read it: dots become spaces ('fl. oz/acre' folds like 'fl oz/acre'), and an 'oz' on a
-- dry product is the catalog's 'Dry oz', never a fluid one. Recipe rates and label maximums both go through it.
CREATE FUNCTION public._field_job_label_unit(p_unit text, p_form text)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT CASE WHEN p_form = 'dry' AND lower(public.normalize_rate_unit(u.unit)) = 'oz' AND lower(u.unit) !~ '(^|[^a-z])(fl|fluid)'
              THEN 'Dry oz' ELSE u.unit END
    FROM (SELECT NULLIF(btrim(regexp_replace(regexp_replace(COALESCE(p_unit, ''), '\.', ' ', 'g'), '\s+', ' ', 'g')), '') AS unit) u
$function$;
REVOKE ALL ON FUNCTION public._field_job_label_unit(text,text) FROM PUBLIC, anon, authenticated, service_role;

-- Per sprayed field and product: planned (recipe rate x the field's active sprayed acres, in the product's inventory
-- unit) and actual (each tank's use x this field's acres on it / every job's active acres on it). The job totals are
-- the sums of these rows, so fields always add up exactly to the job.
CREATE FUNCTION public._field_job_usage_detail(p_job_id uuid)
RETURNS TABLE(field_id uuid, product_id uuid, customer_supplied boolean, planned numeric, planned_known boolean,
  actual numeric, actual_known boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH sprayed AS (
    SELECT f.field_id, sum(f.applied_acres) AS acres
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
     GROUP BY f.field_id
  ), recipe AS (
    SELECT jc.product_id, COALESCE(jc.customer_supplied, false) AS cs, jc.rate_per_acre,
           public._field_job_label_unit(jc.rate_unit, p.product_form::text) AS rate_unit,
           p.inventory_unit, p.product_form::text AS form
      FROM public.job_chemicals jc JOIN public.products p ON p.id = jc.product_id WHERE jc.job_id = p_job_id
  ), planned AS (
    SELECT x.field_id, x.product_id, x.cs, sum(x.qty) AS qty, bool_and(x.qty IS NOT NULL) AS known
      FROM (SELECT s.field_id, rc.product_id, rc.cs,
                   public._field_load_convert_to_stock(rc.rate_per_acre * s.acres, rc.rate_unit, rc.inventory_unit, rc.form) AS qty
              FROM sprayed s CROSS JOIN recipe rc) x
     GROUP BY x.field_id, x.product_id, x.cs
  ), segs AS (
    SELECT s.load_id, r.job_id, f.field_id, s.applied_acres
      FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id = s.record_field_id
      JOIN public.job_applied_records r ON r.id = f.application_record_id
     WHERE r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres > 0
       AND s.load_id IN (SELECT s2.load_id FROM public.job_applied_record_segments s2
             JOIN public.job_applied_record_fields f2 ON f2.id = s2.record_field_id
             JOIN public.job_applied_records r2 ON r2.id = f2.application_record_id
            WHERE r2.job_id = p_job_id AND r2.review_decision IS DISTINCT FROM 'removed' AND s2.applied_acres > 0)
  ), tank_total AS (
    SELECT s.load_id, sum(s.applied_acres) AS acres FROM segs s GROUP BY s.load_id
  ), field_tank AS (
    SELECT s.load_id, s.field_id, sum(s.applied_acres) AS acres FROM segs s WHERE s.job_id = p_job_id GROUP BY s.load_id, s.field_id
  ), actual AS (
    SELECT ft.field_id, u.product_id, u.customer_supplied AS cs,
           sum(u.used * ft.acres / tt.acres) AS qty, bool_and(u.used IS NOT NULL) AS known
      FROM field_tank ft JOIN tank_total tt ON tt.load_id = ft.load_id
      JOIN public._field_job_tank_used(ARRAY(SELECT load_id FROM tank_total)) u ON u.load_id = ft.load_id
     GROUP BY ft.field_id, u.product_id, u.customer_supplied
  )
  SELECT COALESCE(p.field_id, a.field_id), COALESCE(p.product_id, a.product_id), COALESCE(p.cs, a.cs),
         CASE WHEN COALESCE(p.known, true) THEN COALESCE(p.qty, 0) END, COALESCE(p.known, true),
         CASE WHEN COALESCE(a.known, true) THEN COALESCE(a.qty, 0) END, COALESCE(a.known, true)
    FROM planned p FULL JOIN actual a ON a.field_id IS NOT DISTINCT FROM p.field_id AND a.product_id = p.product_id AND a.cs = p.cs
$function$;
REVOKE ALL ON FUNCTION public._field_job_usage_detail(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- One row per product and source: planned, actual, the 5% flag, the latest decision, and the billable quantity.
-- Shared tanks (agreed with Mason, 2026-12-21, Part 0: "the B9 late-pass rule stands"): a tank's use is split by the acres of
-- every job that sprayed it, so another job's later work moves this job's actual, also when this job is closed or
-- invoiced. That work is always saved, needs no correction here and is audited on its own job. A decision made against the
-- old numbers stops being current; an issued invoice never changes. No batch job can be invoiced yet (the
-- a3_refuse_batch_invoice_before_billing trigger); the billing release compares the invoice's own quantities with these
-- and shows "usage changed" for an admin to credit or rebill.
-- billable: Customer-supplied 0; not flagged = planned; flagged = the latest decision's quantity only while that
-- decision is current (made against today's planned and actual), else NULL (the office must decide).
-- state: what the office saw (planned, actual, latest decision); a decision is refused when it no longer matches.
-- has_price: every price this product has on the job (its CRX recipe lines and its first-spray snapshot) is above
-- zero and there is at least one, so whichever of them billing uses, the product is not billed at $0 unnoticed.
CREATE FUNCTION public._field_job_usage_lines(p_job_id uuid)
RETURNS TABLE(product_id uuid, customer_supplied boolean, product_name text, unit text, planned numeric, actual numeric,
  flagged boolean, flag_reason text, decision_id uuid, decision_choice text, decision_quantity numeric,
  decision_reason text, decided_by uuid, decided_at timestamptz, decision_current boolean, billable numeric,
  has_price boolean, zero_price_confirmed boolean, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH agg AS (
    SELECT d.product_id, d.customer_supplied AS cs,
           CASE WHEN bool_and(d.planned_known) THEN sum(d.planned) END AS planned,
           CASE WHEN bool_and(d.actual_known) THEN sum(d.actual) END AS actual
      FROM public._field_job_usage_detail(p_job_id) d GROUP BY d.product_id, d.customer_supplied
  ), f AS (
    SELECT a.*, (NOT a.cs AND (a.planned IS NULL OR a.actual IS NULL OR (a.planned = 0 AND a.actual > 0)
             -- Compared at 10 places: per-tank shares are divisions, and their rounding must not tip a product exactly
             -- 5% off into a flag (Sol r2).
             OR (a.planned > 0 AND round(abs(a.actual - a.planned), 10) > round(a.planned * 0.05, 10)))) AS flagged
      FROM agg a
  ), dec AS (
    SELECT DISTINCT ON (b.product_id) b.* FROM public.field_job_billing_decisions b
     WHERE b.job_id = p_job_id AND b.kind = 'quantity' ORDER BY b.product_id, b.decided_at DESC, b.id DESC
  ), lines AS (
    SELECT f.*, dec.id AS dec_id, dec.choice, dec.quantity AS dec_qty, dec.reason AS dec_reason, dec.decided_by AS dec_by,
           dec.decided_at AS dec_at,
           (dec.id IS NOT NULL AND dec.planned_basis IS NOT DISTINCT FROM f.planned AND dec.actual_basis IS NOT DISTINCT FROM f.actual) AS current
      FROM f LEFT JOIN dec ON dec.product_id = f.product_id AND NOT f.cs
  ), billed AS (
    SELECT l.*, CASE WHEN l.cs THEN 0 WHEN NOT l.flagged THEN l.planned WHEN l.current THEN l.dec_qty END AS billable
      FROM lines l
  )
  SELECT l.product_id, l.cs, p.product_name, p.inventory_unit, l.planned, l.actual, l.flagged,
         CASE WHEN NOT l.flagged THEN NULL WHEN l.planned IS NULL THEN 'planned_unknown' WHEN l.actual IS NULL THEN 'actual_unknown'
              WHEN l.planned = 0 THEN 'not_planned' ELSE 'off_plan' END,
         l.dec_id, l.choice, l.dec_qty, l.dec_reason, l.dec_by, l.dec_at, l.current, l.billable,
         ((EXISTS (SELECT 1 FROM public.job_chemicals jc WHERE jc.job_id = p_job_id AND jc.product_id = l.product_id AND NOT COALESCE(jc.customer_supplied, false))
           OR EXISTS (SELECT 1 FROM public.field_job_price_snapshots sn WHERE sn.job_id = p_job_id AND sn.product_id = l.product_id))
          AND NOT EXISTS (SELECT 1 FROM public.job_chemicals jc WHERE jc.job_id = p_job_id AND jc.product_id = l.product_id
                           AND NOT COALESCE(jc.customer_supplied, false) AND COALESCE(jc.price_per_unit_cents, 0) <= 0)
          AND NOT EXISTS (SELECT 1 FROM public.field_job_price_snapshots sn WHERE sn.job_id = p_job_id AND sn.product_id = l.product_id
                           AND COALESCE(sn.unit_price_cents, 0) <= 0)),
         -- Only the latest zero-price confirmation counts (Sol r1): an older one for the same quantity does not return.
         COALESCE((SELECT b.quantity FROM public.field_job_billing_decisions b WHERE b.job_id = p_job_id AND b.product_id = l.product_id
                    AND b.kind = 'zero_price' ORDER BY b.decided_at DESC, b.id DESC LIMIT 1) = l.billable, false),
         md5(concat_ws('|', l.product_id::text, l.cs::text, COALESCE(l.planned::text, '-'), COALESCE(l.actual::text, '-'), COALESCE(l.dec_id::text, '-')))
    FROM billed l JOIN public.products p ON p.id = l.product_id
   ORDER BY p.product_name, l.product_id, l.cs
$function$;
REVOKE ALL ON FUNCTION public._field_job_usage_lines(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._field_job_billable(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', u.product_id, 'product_name', u.product_name,
    'unit', u.unit, 'billable', u.billable) ORDER BY u.product_name, u.product_id), '[]'::jsonb)
    FROM public._field_job_usage_lines(p_job_id) u WHERE NOT u.customer_supplied
$function$;
REVOKE ALL ON FUNCTION public._field_job_billable(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The sprayed acres on each field and its payer: the same total can move between fields that different customers pay for.
-- Read for every job, whatever its products are: a job with only grower-supplied products has no billable rows at all.
CREATE FUNCTION public._field_job_field_acres(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.field_id, a.extra_payer_id), '[]'::jsonb)
    FROM (SELECT f.field_id, CASE WHEN f.extra_field THEN f.extra_added_under_customer_id END AS extra_payer_id, sum(f.applied_acres) AS acres
            FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
           WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
           GROUP BY 1, 2) a
$function$;
REVOKE ALL ON FUNCTION public._field_job_field_acres(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Did a correction change what bills? Compares product and quantity, and the acres on each field, so a product renamed
-- meanwhile is no change (Luna r2) and acres moved between fields are one, also on a job with no billable product.
CREATE FUNCTION public._field_job_billable_changed(p_before jsonb, p_after jsonb, p_acres_before jsonb, p_acres_after jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT p_after IS NOT NULL AND p_acres_after IS NOT NULL AND (
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id',e->'product_id','billable',e->'billable') ORDER BY e->>'product_id'),'[]'::jsonb)
       FROM jsonb_array_elements(COALESCE(p_before,'[]'::jsonb)) e)
    IS DISTINCT FROM
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id',e->'product_id','billable',e->'billable') ORDER BY e->>'product_id'),'[]'::jsonb)
       FROM jsonb_array_elements(p_after) e)
    OR COALESCE(p_acres_before,'[]'::jsonb) IS DISTINCT FROM p_acres_after)
$function$;
REVOKE ALL ON FUNCTION public._field_job_billable_changed(jsonb,jsonb,jsonb,jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Each product on each active sprayed pass compared with its label maximum, per tank segment (a pass that sprayed two
-- tanks is checked on each, so an average across them cannot hide a high dose). The dose is the 2.2 measured rate:
-- the tank's amount of the product (fresh plus carried in, all sources together) / (tank gallons / carrier rate).
-- comparable = false when a unit cannot be converted to the label unit; over = above the maximum. Both are warnings
-- only (Mason, 2026-12-21). It reads the size's own maximum only; EPA-registry maxima and per-100-gallon limits are
-- the hard-gate follow-up. rate is the highest segment rate, in the label maximum's unit.
-- The maximum is the one the job kept when it was sprayed (job_product_epa, 20270430090000), rate and unit as one pair, a
-- kept "no maximum" included, so a later edit of the product's maximum never changes a sprayed job's warning or its note. The
-- product's own maximum is read only when the job kept none: a tank product that is not on the job's recipe, or label_source
-- NULL. The product's form (liquid or dry), which decides how "oz" converts, is always the product's own.
CREATE FUNCTION public._field_job_label_check(p_job_id uuid)
RETURNS TABLE(record_id uuid, product_id uuid, product_name text, rate numeric, max_rate numeric,
  max_rate_unit text, comparable boolean, over boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH seg AS (
    SELECT r.id AS record_id, s.id AS segment_id, l.id AS load_id, r.carrier_rate_gpa,
           l.finished_gallons + l.carried_in_gallons AS held, s.sprayed_revision_id, l.carried_in_from_load_id, l.carried_in_gallons
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
      JOIN public.job_applied_record_segments s ON s.record_field_id = f.id JOIN public.field_loads l ON l.id = s.load_id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0 AND s.applied_acres > 0
       AND r.carrier_rate_gpa > 0 AND l.finished_gallons + l.carried_in_gallons > 0
  ), doses AS (
    SELECT seg.record_id, seg.segment_id, i.product_id, i.input_amount / (seg.held / seg.carrier_rate_gpa) AS dose, i.input_unit AS unit
      FROM seg JOIN public.field_load_inputs i ON i.revision_id = public._field_work_effective_revision(seg.sprayed_revision_id)
       AND i.input_amount > 0
    UNION ALL
    SELECT seg.record_id, seg.segment_id, c.product_id, c.amount / (seg.held / seg.carrier_rate_gpa), c.unit
      FROM seg CROSS JOIN LATERAL jsonb_to_recordset(public._field_load_carried_mix(seg.carried_in_from_load_id, seg.carried_in_gallons))
        AS c(product_id uuid, amount numeric, unit text)
     WHERE seg.carried_in_from_load_id IS NOT NULL AND seg.carried_in_gallons > 0 AND c.amount > 0
  ), limits AS (
    SELECT p.id AS product_id, p.product_name, p.product_form::text AS product_form,
           CASE WHEN k.label_source IS NOT NULL THEN k.max_label_rate ELSE p.max_label_rate END AS max_label_rate,
           CASE WHEN k.label_source IS NOT NULL THEN k.max_label_rate_unit ELSE p.max_label_rate_unit END AS max_label_rate_unit
      FROM public.products p LEFT JOIN public.job_product_epa k ON k.job_id = p_job_id AND k.product_id = p.id
     WHERE p.id IN (SELECT doses.product_id FROM doses)
  ), per_segment AS (
    SELECT d.record_id, d.segment_id, d.product_id,
           -- Sol r1: a dotted unit ('fl. oz/acre') would not meet the catalog's 'fl oz' row, so dots are read as spaces.
           sum(public._field_load_convert_to_stock(d.dose, public._field_job_label_unit(d.unit, p.product_form),
             public._field_job_label_unit(p.max_label_rate_unit, p.product_form), p.product_form)) AS rate,
           bool_and(public._field_load_convert_to_stock(d.dose, public._field_job_label_unit(d.unit, p.product_form),
             public._field_job_label_unit(p.max_label_rate_unit, p.product_form), p.product_form) IS NOT NULL) AS comparable
      FROM doses d JOIN limits p ON p.product_id = d.product_id
     -- A stored maximum of zero is a maximum too (the label editor accepts it): any positive dose is over (Luna r1 #2).
     WHERE p.max_label_rate IS NOT NULL AND p.max_label_rate >= 0
     GROUP BY d.record_id, d.segment_id, d.product_id
  )
  SELECT ps.record_id, ps.product_id, p.product_name, max(ps.rate) FILTER (WHERE ps.comparable), p.max_label_rate, p.max_label_rate_unit,
         bool_and(ps.comparable), COALESCE(bool_or(ps.comparable AND round(ps.rate, 10) > p.max_label_rate), false)
    FROM per_segment ps JOIN limits p ON p.product_id = ps.product_id
   GROUP BY ps.record_id, ps.product_id, p.product_name, p.max_label_rate, p.max_label_rate_unit
$function$;
REVOKE ALL ON FUNCTION public._field_job_label_check(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Informational warnings. None of them blocks close or billing.
CREATE FUNCTION public._field_job_flags(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH linked AS (
    SELECT l.* FROM public.field_loads l JOIN public.field_load_jobs lj ON lj.load_id = l.id WHERE lj.job_id = p_job_id
  ), acres AS (
    SELECT s.load_id, sum(s.applied_acres) AS acres, sum(s.applied_acres * r.carrier_rate_gpa) AS sprayed_gal,
           bool_or(COALESCE(r.carrier_rate_gpa, 0) <= 0) AS unrated,
           bool_or(r.job_id = p_job_id) AS this_job
      FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id = s.record_field_id
      JOIN public.job_applied_records r ON r.id = f.application_record_id
     WHERE s.load_id IN (SELECT id FROM linked) AND r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres > 0
     GROUP BY s.load_id
  ), used AS (
    SELECT u.load_id, sum(COALESCE(u.used, 0)) AS used FROM public._field_job_tank_used(ARRAY(SELECT id FROM linked)) u GROUP BY u.load_id
  ), f AS (
    SELECT 'TANK_UNACCOUNTED' AS code, l.id AS load_id, NULL::uuid AS product_id,
           round((l.finished_gallons + l.carried_in_gallons - COALESCE(l.leftover_gallons, 0) - a.sprayed_gal)
                 / (l.finished_gallons + l.carried_in_gallons) * 100, 1) AS percent
      FROM linked l JOIN acres a ON a.load_id = l.id
     WHERE NOT a.unrated AND l.finished_gallons + l.carried_in_gallons > 0 AND l.leftover_disposition IS NOT NULL
       AND (l.finished_gallons + l.carried_in_gallons - COALESCE(l.leftover_gallons, 0) - a.sprayed_gal)
           > (l.finished_gallons + l.carried_in_gallons) * 0.05
    UNION ALL
    SELECT 'TANK_NO_ACRES', l.id, NULL, NULL FROM linked l JOIN used u ON u.load_id = l.id
     WHERE u.used > 0 AND NOT EXISTS (SELECT 1 FROM acres a WHERE a.load_id = l.id)
    UNION ALL
    SELECT 'CARRY_NOT_TAKEN', l.id, NULL, NULL FROM linked l
     WHERE l.leftover_disposition = 'carried' AND l.carried_in_taken_by_load_id IS NULL
    UNION ALL
    SELECT 'SHARED_TANK_OPEN', l.id, NULL, NULL FROM linked l JOIN acres a ON a.load_id = l.id AND a.this_job
     WHERE EXISTS (SELECT 1 FROM public.field_load_jobs o JOIN public.jobs j ON j.id = o.job_id
                    WHERE o.load_id = l.id AND o.job_id <> p_job_id AND j.status IN ('scheduled','in_progress') AND j.deleted_at IS NULL)
    UNION ALL
    -- Sol r2: an exceedance shows as over even when another segment of the pass cannot be compared.
    SELECT DISTINCT 'LABEL_RATE_OVER', NULL::uuid, c.product_id, NULL::numeric FROM public._field_job_label_check(p_job_id) c WHERE c.over
    UNION
    SELECT DISTINCT 'LABEL_RATE_NOT_COMPARABLE', NULL::uuid, c.product_id, NULL::numeric FROM public._field_job_label_check(p_job_id) c
     WHERE NOT c.comparable
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('code', f.code, 'load_id', f.load_id, 'product_id', f.product_id, 'percent', f.percent)
    ORDER BY f.code, f.load_id, f.product_id), '[]'::jsonb) FROM f
$function$;
REVOKE ALL ON FUNCTION public._field_job_flags(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Why this job cannot be billed yet; empty when ready. Slice 3 calls this under its own job lock.
CREATE FUNCTION public._field_job_ready_reasons(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH j AS (SELECT * FROM public.jobs WHERE id = p_job_id), u AS (SELECT * FROM public._field_job_usage_lines(p_job_id))
  SELECT COALESCE(jsonb_agg(x.reason ORDER BY x.ord, x.name), '[]'::jsonb) FROM (
    SELECT 1 AS ord, ''::text AS name, jsonb_build_object('code', 'ALREADY_INVOICED') AS reason
      FROM j WHERE j.invoice_id IS NOT NULL OR j.status = 'invoiced'
    UNION ALL
    SELECT 1, '', jsonb_build_object('code', 'NOT_CLOSED') FROM j WHERE j.status NOT IN ('completed','invoiced')
    UNION ALL
    -- A job ended unsprayed (or emptied by a correction) has nothing to bill on this path.
    SELECT 1, '', jsonb_build_object('code', 'ENDED_UNSPRAYED') FROM j WHERE j.field_ended_unsprayed_at IS NOT NULL
    UNION ALL
    SELECT 2, '', jsonb_build_object('code', 'CORRECTION_OPEN') WHERE public._field_job_open_correction(p_job_id) IS NOT NULL
    UNION ALL
    SELECT 3, u.product_name, jsonb_build_object('code', 'DECISION_NEEDED', 'product_id', u.product_id, 'product_name', u.product_name)
      FROM u WHERE u.flagged AND u.billable IS NULL
    UNION ALL
    SELECT 4, u.product_name, jsonb_build_object('code', 'ZERO_PRICE', 'product_id', u.product_id, 'product_name', u.product_name)
      FROM u WHERE NOT u.customer_supplied AND u.billable > 0 AND NOT u.has_price AND NOT u.zero_price_confirmed
  ) x
$function$;
REVOKE ALL ON FUNCTION public._field_job_ready_reasons(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- Legal record: one line per product (Dec 15-20). All sources of a product on a pass are added together, so
-- 5 lb CRX + 5 lb grower on 10 acres files as 1 lb/ac. Otherwise the 2.2 body (20270417120000:2028).
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._field_work_pass_products(p_record_id uuid)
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
  ), per_segment AS (
    SELECT segment_id,product_id,product_name,input_unit,rate_unit,source_vendor_id,source_vendor_name,source_customer_supplied,
           is_rup,epa_registration,product_form,applied_acres,
           CASE WHEN count(*)<>count(input_rate) THEN NULL ELSE sum(input_rate) END AS input_rate
      FROM per_input GROUP BY segment_id,applied_acres,product_id,product_name,input_unit,rate_unit,source_vendor_id,source_vendor_name,
        source_customer_supplied,is_rup,epa_registration,product_form
  ), amounts AS (
    -- One product is one line on the record, whatever its sources. A segment entered in another unit is converted to
    -- the line's unit; one that cannot convert leaves the dose NULL, so close refuses it.
    SELECT a.*,CASE WHEN a.input_unit IS NOT DISTINCT FROM a.line_unit THEN a.raw_quantity
             ELSE public._field_load_convert_to_stock(a.raw_quantity,a.input_unit,a.line_unit,a.product_form) END AS quantity
      FROM (SELECT ps.*,ps.input_rate*ps.applied_acres AS raw_quantity,
                   min(ps.input_unit) OVER w AS line_unit,min(ps.rate_unit) OVER w AS line_rate_unit,
                   min(ps.product_name) OVER w AS line_name
              FROM per_segment ps WINDOW w AS (PARTITION BY ps.product_id)) a
  ), grouped AS (
    SELECT product_id,line_name AS product_name,line_unit AS input_unit,line_rate_unit AS rate_unit,
           CASE WHEN count(DISTINCT source_vendor_id)=1 AND count(*)=count(source_vendor_id)
                THEN (array_agg(source_vendor_id))[1] END AS source_vendor_id,
           string_agg(DISTINCT source_vendor_name, ', ') AS source_vendor_name,
           bool_and(COALESCE(source_customer_supplied,false)) AS source_customer_supplied,
           -- Ours and the grower's on one line: customer_supplied is false, so say the line is mixed (drift review M3).
           bool_or(COALESCE(source_customer_supplied,false)) AND NOT bool_and(COALESCE(source_customer_supplied,false)) AS mixed_sources,
           -- Sol r4 HIGH 1: a mixed line carries each part, so the spray report never reads the grower's share as CRX stock.
           CASE WHEN count(*)=count(quantity) THEN COALESCE(sum(quantity) FILTER (WHERE NOT COALESCE(source_customer_supplied,false)),0) END AS crx_quantity,
           CASE WHEN count(*)=count(quantity) THEN COALESCE(sum(quantity) FILTER (WHERE COALESCE(source_customer_supplied,false)),0) END AS customer_quantity,
           -- Any segment with no computable dose leaves the product's dose NULL, so close refuses it (Codex App P2).
           is_rup,epa_registration,product_form,CASE WHEN count(*)=count(quantity) THEN sum(quantity) END AS quantity,
           CASE WHEN count(*)=count(quantity) THEN sum(quantity) END/NULLIF((SELECT applied_acres FROM pass),0) AS input_rate
      FROM amounts GROUP BY product_id,line_name,line_unit,line_rate_unit,is_rup,epa_registration,product_form
  ), labeled AS (
    -- Print the rate in the recorded rate unit; if it cannot convert, label it per acre of the input unit instead.
    SELECT g.*,public._field_load_convert_to_stock(g.input_rate,g.input_unit,g.rate_unit,g.product_form) AS converted_rate
      FROM grouped g
  )
  -- 'mixed_sources' appears only on a mixed line, so a single-source line keeps the 2.2 shape and an unchanged record
  -- filed before 2.5 is not rewritten by a Finish (Sol r1).
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'product_id',product_id,'product_name',product_name,'quantity',quantity,'unit',input_unit,
    'rate_per_acre',COALESCE(converted_rate,input_rate),
    'rate_unit',CASE WHEN converted_rate IS NULL THEN input_unit||'/ac' ELSE rate_unit END,'source_vendor_id',source_vendor_id,
    'source_vendor_name',source_vendor_name,'customer_supplied',source_customer_supplied,
    'epa_registration',epa_registration,'is_rup',is_rup)
    || CASE WHEN mixed_sources THEN jsonb_build_object('mixed_sources',true,'crx_quantity',crx_quantity,
                                                       'customer_quantity',customer_quantity) ELSE '{}'::jsonb END
    ORDER BY product_name,product_id), '[]'::jsonb) FROM labeled
$function$;
REVOKE ALL ON FUNCTION public._field_work_pass_products(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- Close, split into shared helpers so close and Finish correction run the same checks and filing.
-- ---------------------------------------------------------------------------------------------------------------

-- Lock the job's tanks and every tank upstream in their carry chains, in id order (the 2.2 close order), plus the
-- record-number lock. Callers hold the job row locks first.
CREATE FUNCTION public._field_job_lock_tanks(p_job_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  PERFORM l.id FROM public.field_loads l WHERE l.id IN (
      WITH RECURSIVE chain AS (
        SELECT lj.load_id AS id FROM public.field_load_jobs lj WHERE lj.job_id=p_job_id
        UNION
        SELECT up.carried_in_from_load_id FROM public.field_loads up JOIN chain c ON c.id=up.id
         WHERE up.carried_in_from_load_id IS NOT NULL AND up.carried_in_gallons>0)
      SELECT id FROM chain)
    ORDER BY l.id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtext('next_application_record_number'));
END;
$function$;
REVOKE ALL ON FUNCTION public._field_job_lock_tanks(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Every close check of 2.2 (20270417120000:2168-2257, same order and messages), with two differences: the label maximum is a
-- warning elsewhere, never a check here; and a pass with no acres no longer accounts for a planned field, at an ordinary close
-- too (that field needs sprayed acres or its acres closed as not sprayed).
CREATE FUNCTION public._field_job_close_checks(p_job_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_active_total numeric;
BEGIN
  -- Every planned field needs a kept/active pass, unless an office closure accounts for all planned acres.
  IF EXISTS (
    SELECT 1 FROM public.job_fields jf WHERE jf.job_id=p_job_id
      -- Sol r3: a pass corrected to zero acres does not account for its field; it needs sprayed acres or a closure.
      AND NOT EXISTS (SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
                       WHERE r.job_id=p_job_id AND f.field_id=jf.field_id AND r.review_decision IS DISTINCT FROM 'removed'
                         AND f.applied_acres>0)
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
  -- Astra r2 #3 / Taha review LOW 3 / Luna r19 MED: every load on the job, sprayed or not; customer-supplied draws no stock.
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
  -- Label maximum (Mason, 2026-12-21, option B): a warning, never a block. Passes over a size's label maximum show in
  -- get_field_job_usage (label_over, LABEL_RATE_OVER) with an optional office note; a hard gate is a named follow-up.
END;
$function$;
REVOKE ALL ON FUNCTION public._field_job_close_checks(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- First-spray price capture, as 2.2 close (20270417120000:2259-2320). p_reprice = false (a correction on an invoiced
-- job) only fills missing prices; true also moves every captured price to the job's first spray day, as close does.
CREATE FUNCTION public._field_job_capture_close_prices(p_job_id uuid, p_reprice boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_priced uuid[]; v_tier integer;
BEGIN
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
    -- Sol r1: priced on the first day the product was sprayed on this job, as close prices it, not the day the tank
    -- was mixed (an invoiced job is never repriced, so the first capture is the price it keeps).
    COALESCE(r.spray_date,r.application_date), 'load_add'
    FROM public.job_applied_records r
    JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
    JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
    JOIN public.field_loads l ON l.id=s.load_id
    CROSS JOIN LATERAL jsonb_to_recordset(public._field_load_carried_mix(l.carried_in_from_load_id,l.carried_in_gallons)) AS c(product_id uuid, amount numeric)
    JOIN public.products p ON p.id=c.product_id
    CROSS JOIN LATERAL public._field_work_price_on(p.id,COALESCE(r.spray_date,r.application_date)) pp
    CROSS JOIN LATERAL (SELECT COALESCE((SELECT cu.assigned_tier FROM public.jobs j JOIN public.customers cu ON cu.id=j.customer_id
                                          WHERE j.id=p_job_id),1) AS tier) t
   WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
     AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0 AND c.amount>0
   ORDER BY p.id,COALESCE(r.spray_date,r.application_date),l.confirmed_at
  ON CONFLICT (job_id, product_id) DO NOTHING;
  -- Sol r3: a product added to the recipe or a tank after the first capture still gets its first-spray price.
  INSERT INTO public.field_job_price_snapshots(job_id, product_id, tier1_price_cents, tier2_price_cents,
    tier3_price_cents, customer_tier, unit_price_cents, captured_on, source)
  SELECT p_job_id, p.id,
    CASE WHEN pp.tier1_price=round(pp.tier1_price,2) THEN (pp.tier1_price*100)::bigint END,
    CASE WHEN pp.tier2_price=round(pp.tier2_price,2) THEN (pp.tier2_price*100)::bigint END,
    CASE WHEN pp.tier3_price=round(pp.tier3_price,2) THEN (pp.tier3_price*100)::bigint END,
    t.tier,
    CASE t.tier WHEN 1 THEN CASE WHEN pp.tier1_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier1_price) END
                WHEN 2 THEN CASE WHEN pp.tier2_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier2_price) END
                ELSE CASE WHEN pp.tier3_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier3_price) END END,
    fs.d, 'first_spray'
    FROM (SELECT jc.product_id FROM public.job_chemicals jc WHERE jc.job_id=p_job_id
          UNION
          SELECT i.product_id FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id
            JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id
           WHERE lj.job_id=p_job_id AND i.input_amount>0) src
    JOIN public.products p ON p.id=src.product_id
    CROSS JOIN LATERAL (SELECT min(COALESCE(r.spray_date,r.application_date)) AS d FROM public.job_applied_records r
                         WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND r.applied_acres>0) fs
    CROSS JOIN LATERAL public._field_work_price_on(p.id,fs.d) pp
    CROSS JOIN LATERAL (SELECT COALESCE((SELECT cu.assigned_tier FROM public.jobs j JOIN public.customers cu ON cu.id=j.customer_id
                                          WHERE j.id=p_job_id),1) AS tier) t
   WHERE fs.d IS NOT NULL
  ON CONFLICT (job_id, product_id) DO NOTHING;
  -- Invoiced: prices captured before the correction stay; a price first captured during it (for example by a pass save,
  -- at the tank's mix day) moves to the first spray day like any close price (Sol r2).
  -- v_priced: the products priced when the open correction started; NULL when no correction is open.
  SELECT c.priced_products_before INTO v_priced FROM public.field_job_corrections c WHERE c.job_id=p_job_id AND c.closed_at IS NULL;
  IF NOT p_reprice AND v_priced IS NULL THEN RETURN; END IF;
  -- A product first priced during a correction takes the customer tier the job was already priced at, not today's tier.
  IF v_priced IS NOT NULL THEN
    SELECT sn.customer_tier INTO v_tier FROM public.field_job_price_snapshots sn
     WHERE sn.job_id=p_job_id AND sn.product_id=ANY(v_priced) ORDER BY sn.created_at,sn.product_id LIMIT 1;
  END IF;
  -- Mason 2026-12-06 ("One price: first spray day"): every product is priced from price history at the first spray
  -- day it was used on this job (recipe products at the job's first spray day), whenever its row was written.
  UPDATE public.field_job_price_snapshots sn
     SET tier1_price_cents=CASE WHEN pp.tier1_price=round(pp.tier1_price,2) THEN (pp.tier1_price*100)::bigint END,
         tier2_price_cents=CASE WHEN pp.tier2_price=round(pp.tier2_price,2) THEN (pp.tier2_price*100)::bigint END,
         tier3_price_cents=CASE WHEN pp.tier3_price=round(pp.tier3_price,2) THEN (pp.tier3_price*100)::bigint END,
         customer_tier=CASE WHEN v_tier IS NOT NULL AND sn.product_id<>ALL(v_priced) THEN v_tier ELSE sn.customer_tier END,
         unit_price_cents=CASE CASE WHEN v_tier IS NOT NULL AND sn.product_id<>ALL(v_priced) THEN v_tier ELSE sn.customer_tier END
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
   WHERE sn.job_id=p_job_id AND sn.product_id=fd.product_id AND (p_reprice OR sn.product_id<>ALL(v_priced));
END;
$function$;
REVOKE ALL ON FUNCTION public._field_job_capture_close_prices(uuid,boolean) FROM PUBLIC, anon, authenticated, service_role;

-- What a pass's spray record is built from, taken when a correction starts and again at Finish (lots rule, Mason
-- 2026-12-21: any correction that changes a record clears its typed lots). tanks: every tank the pass sprayed and every
-- tank carried into it up the chain, each with its current revision, so any tank fix (amount, source, warehouse) shows.
-- pass: a fingerprint of the pass, its fields, segments and crew. And every pass of a job, by pass id.
CREATE FUNCTION public._field_job_pass_tanks(p_pass_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH RECURSIVE chain(load_id, depth) AS (
    SELECT DISTINCT s.load_id, 0 FROM public.job_applied_record_fields f
      JOIN public.job_applied_record_segments s ON s.record_field_id = f.id
     WHERE f.application_record_id = p_pass_id AND s.applied_acres > 0
    UNION
    SELECT l.carried_in_from_load_id, chain.depth + 1 FROM chain JOIN public.field_loads l ON l.id = chain.load_id
     WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons > 0 AND chain.depth < 100
  )
  SELECT jsonb_build_object(
    'tanks', COALESCE((SELECT jsonb_agg(jsonb_build_object('load_id', t.load_id, 'revision_id', l.current_revision_id)
                                        ORDER BY t.load_id)
                        FROM (SELECT DISTINCT load_id FROM chain) t JOIN public.field_loads l ON l.id = t.load_id), '[]'::jsonb),
    'pass', md5(concat_ws('|',
      (SELECT (to_jsonb(r) - 'updated_at')::text FROM public.job_applied_records r WHERE r.id = p_pass_id),
      (SELECT jsonb_agg(to_jsonb(f) - 'updated_at' ORDER BY f.id)::text FROM public.job_applied_record_fields f
        WHERE f.application_record_id = p_pass_id),
      (SELECT jsonb_agg(to_jsonb(s) - 'updated_at' ORDER BY s.id)::text FROM public.job_applied_record_fields f
         JOIN public.job_applied_record_segments s ON s.record_field_id = f.id WHERE f.application_record_id = p_pass_id),
      (SELECT jsonb_agg(to_jsonb(c) - 'updated_at' ORDER BY c.member_id)::text FROM public.job_applied_record_crew c
        WHERE c.application_record_id = p_pass_id))))
$function$;
REVOKE ALL ON FUNCTION public._field_job_pass_tanks(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._field_job_tanks_by_pass(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(jsonb_object_agg(r.id, public._field_job_pass_tanks(r.id)), '{}'::jsonb)
    FROM public.job_applied_records r WHERE r.job_id = p_job_id
$function$;
REVOKE ALL ON FUNCTION public._field_job_tanks_by_pass(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- File one legal record per active sprayed pass (2.2 close, 20270417120000:2321-2368). At close no record exists
-- yet. In a correction (p_correction_id set): a record whose pass is now removed (Finish refuses one edited to no acres) is copied to
-- application_record_history and deleted (its number retires, as Undo Filing does); a pass that already has a record
-- keeps that record's id and number and, only when something on it changed, is updated in place after its original
-- (with field row and lots) is copied to history. What was filed from the catalog and the staff list stays as filed: the
-- applicator name and license unless the applicator changed, and each product's EPA number and restricted-use flag; a product
-- new to the record is filed as today. A removed pass that is restored takes them from its last archived record. A lot whose product is no longer on the record is removed (it stays in history).
-- Lots (Mason, 2026-12-21: clear and re-enter): lots are typed per record with a quantity and a source, so a record
-- the correction changes (its pass, or any tank it drew from, changed, and the filed record differs) loses its lots to
-- history and is listed for the office to enter them again; a restored pass is listed too. A record whose pass and
-- tanks did not change is left as it is, lots included. Records are locked before they are
-- copied, in the lot editor's order (record, then its lots), so a lot saved meanwhile is neither lost nor missed.
-- Returns the records listed for lot review: [{application_record_id, pass_id, reason}].
CREATE FUNCTION public._field_job_file_records(p_job_id uuid, p_actor uuid, p_correction_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_job public.jobs%ROWTYPE; v_record record; v_record_number text; v_app_record_id uuid; v_products jsonb;
  v_existing public.application_records%ROWTYPE; v_gone uuid; v_customer uuid; v_name text; v_license text;
  v_kept jsonb; v_before jsonb:='{}'::jsonb; v_tanks jsonb; v_tanks_changed boolean; v_pass_changed boolean; v_review jsonb:='[]'::jsonb;
BEGIN
  SELECT * INTO v_job FROM public.jobs WHERE id=p_job_id;
  IF p_correction_id IS NOT NULL THEN
    SELECT c.pass_tanks_before INTO v_before FROM public.field_job_corrections c WHERE c.id=p_correction_id;
    -- Every filed record of the job, locked in id order before any is read or copied.
    PERFORM 1 FROM public.application_records ar WHERE ar.source_type='job' AND ar.source_id=p_job_id
      AND ar.job_applied_record_id IS NOT NULL ORDER BY ar.id FOR UPDATE;
    FOR v_gone IN SELECT ar.id FROM public.application_records ar
        WHERE ar.source_type='job' AND ar.source_id=p_job_id AND ar.job_applied_record_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
                           WHERE r.id=ar.job_applied_record_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0)
        ORDER BY ar.id
    LOOP
      INSERT INTO public.application_record_history(application_record_id,job_id,correction_id,action,record,fields,lots,pass_tanks,archived_by)
      SELECT ar.id,p_job_id,p_correction_id,'deleted',to_jsonb(ar)-'being_corrected',
        COALESCE((SELECT jsonb_agg(to_jsonb(arf)||jsonb_build_object('field_name',(SELECT fld.field_name FROM public.fields fld WHERE fld.id=arf.field_id)) ORDER BY arf.sort_order,arf.id) FROM public.application_record_fields arf WHERE arf.application_record_id=ar.id),'[]'::jsonb),
        COALESCE((SELECT jsonb_agg(to_jsonb(lot) ORDER BY lot.created_at,lot.id) FROM public.application_record_lots lot WHERE lot.application_record_id=ar.id),'[]'::jsonb),
        COALESCE(v_before->(ar.job_applied_record_id::text),public._field_job_pass_tanks(ar.job_applied_record_id)),
        p_actor
        FROM public.application_records ar WHERE ar.id=v_gone;
      DELETE FROM public.application_records WHERE id=v_gone;
    END LOOP;
  END IF;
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
    v_tanks:=public._field_job_pass_tanks(v_record.id);
    v_tanks_changed:=v_before ? v_record.id::text AND (v_before->(v_record.id::text)->'tanks') IS DISTINCT FROM (v_tanks->'tanks');
    v_pass_changed:=v_tanks_changed OR NOT (v_before ? v_record.id::text)
      OR (v_before->(v_record.id::text)->'pass') IS DISTINCT FROM (v_tanks->'pass');
    -- A filed pass that neither it nor any tank it drew from changed: leave its record, lots and history alone, before the
    -- checks below, so a 2.2 record filed in an older shape can never keep a correction from finishing (Sol r7).
    IF p_correction_id IS NOT NULL AND NOT v_pass_changed
       AND EXISTS (SELECT 1 FROM public.application_records ar WHERE ar.job_applied_record_id=v_record.id) THEN CONTINUE; END IF;
    -- Astra r2 #7: build the product list once, so the checked list is the filed list.
    v_products:=public._field_work_pass_products(v_record.id);
    -- Astra r4 #4: a product-specific restricted-use answer must name a product this pass actually sprayed.
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(v_record.rup_values,'[]'::jsonb)) e
        WHERE NULLIF(e->>'product_id','') IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v_products) pr WHERE pr->>'product_id'=e->>'product_id')) THEN
      RAISE EXCEPTION 'FIELD_JOB_CLOSE_RUP_PRODUCT: A pass has a restricted-use answer for a product it did not spray. Correct that pass first.';
    END IF;
    IF v_products IS NULL THEN RAISE EXCEPTION 'FIELD_JOB_CLOSE_PRODUCTS: Product details could not be built for a pass.'; END IF;
    -- 2.5: a sprayed pass whose tank holds no product (every input corrected to zero) is not a chemical record.
    IF jsonb_array_length(v_products)=0 THEN
      RAISE EXCEPTION 'FIELD_JOB_CLOSE_PRODUCTS_EMPTY: A sprayed pass''s tank holds no product. Correct the tank or the pass first.';
    END IF;
    -- Sol r4 HIGH 2: each tank a pass sprayed acres from must hold product (fresh or carried in), or another tank's
    -- product would be filed over acres that only got water.
    IF EXISTS (SELECT 1 FROM public.job_applied_record_fields f JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
                 JOIN public.field_loads l ON l.id=s.load_id
                WHERE f.application_record_id=v_record.id AND s.applied_acres>0
                  AND NOT EXISTS (SELECT 1 FROM public.field_load_inputs i
                                   WHERE i.revision_id=public._field_work_effective_revision(s.sprayed_revision_id) AND i.input_amount>0)
                  AND NOT (l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0
                           AND EXISTS (SELECT 1 FROM jsonb_to_recordset(public._field_load_carried_mix(l.carried_in_from_load_id,l.carried_in_gallons))
                                         AS c(amount numeric) WHERE c.amount>0))) THEN
      RAISE EXCEPTION 'FIELD_JOB_CLOSE_PRODUCTS_EMPTY: A pass sprayed acres from a tank that holds no product. Correct the tank or the pass first.';
    END IF;
    -- Codex App P2: never file a product with no computable dose (no carrier rate and no recipe rate).
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(v_products) e
        WHERE jsonb_typeof(e->'quantity') IS DISTINCT FROM 'number' OR jsonb_typeof(e->'rate_per_acre') IS DISTINCT FROM 'number') THEN
      RAISE EXCEPTION 'FIELD_JOB_CLOSE_DOSE_REQUIRED: A product on a pass has no rate. Set the job carrier rate and re-save the pass, or correct the load.';
    END IF;
    -- Sol r10 HIGH 3: a sprayed extra field is filed under its stored payer, as the proof shows it, not the job's customer.
    v_customer:=CASE WHEN v_record.extra_field THEN COALESCE(v_record.extra_added_under_customer_id,v_job.customer_id) ELSE v_job.customer_id END;
    SELECT * INTO v_existing FROM public.application_records ar WHERE ar.job_applied_record_id=v_record.id FOR UPDATE;
    -- What this pass was filed with: its record now, or for a restored pass its last archived record. NULL when never filed.
    v_kept:=CASE WHEN v_existing.id IS NOT NULL THEN to_jsonb(v_existing) ELSE (SELECT h.record FROM public.application_record_history h
      WHERE h.job_id=p_job_id AND h.record->>'job_applied_record_id'=v_record.id::text ORDER BY h.archived_at DESC,h.id DESC LIMIT 1) END;
    IF v_kept IS NOT NULL AND v_kept->>'applicator_id' IS NOT DISTINCT FROM v_record.applicator_id::text THEN
      v_name:=v_kept->>'applicator_name'; v_license:=v_kept->>'applicator_license_number';
    ELSE
      -- Same applicator snapshots as the legacy writer (20260707050000): name, newest active license, else the profile's.
      v_name:=(SELECT pr.full_name FROM public.profiles pr WHERE pr.id=v_record.applicator_id);
      v_license:=COALESCE((SELECT al.license_number FROM public.applicator_licenses al WHERE al.profile_id=v_record.applicator_id
          AND al.is_active=true ORDER BY al.expiry_date DESC NULLS LAST LIMIT 1),
        (SELECT pr.applicator_license_number FROM public.profiles pr WHERE pr.id=v_record.applicator_id));
    END IF;
    IF jsonb_typeof(v_kept->'product_data')='array' THEN
      v_products:=(SELECT jsonb_agg(CASE WHEN o.e IS NULL THEN n.e
            ELSE n.e||jsonb_build_object('epa_registration',o.e->'epa_registration','is_rup',o.e->'is_rup') END ORDER BY n.ord)
          FROM jsonb_array_elements(v_products) WITH ORDINALITY n(e,ord)
          LEFT JOIN LATERAL (SELECT x.e FROM jsonb_array_elements(v_kept->'product_data') x(e)
             WHERE x.e->>'product_id'=n.e->>'product_id' AND x.e ? 'epa_registration' AND x.e ? 'is_rup' LIMIT 1) o ON true);
    END IF;
    IF v_existing.id IS NOT NULL THEN
      IF p_correction_id IS NULL THEN RAISE EXCEPTION 'FIELD_JOB_CLOSE_ALREADY_FILED: A pass on this job already has a spray record.'; END IF;
      -- The pass was saved again or its tank changed (untouched passes were left alone above): file it again. No check of
      -- whether the change matters: the record can read the same while its tanks' acres, and so its lot amounts, differ (Sol r9).
      INSERT INTO public.application_record_history(application_record_id,job_id,correction_id,action,record,fields,lots,pass_tanks,archived_by)
      SELECT ar.id,p_job_id,p_correction_id,'updated',to_jsonb(ar)-'being_corrected',
        COALESCE((SELECT jsonb_agg(to_jsonb(arf)||jsonb_build_object('field_name',(SELECT fld.field_name FROM public.fields fld WHERE fld.id=arf.field_id)) ORDER BY arf.sort_order,arf.id) FROM public.application_record_fields arf WHERE arf.application_record_id=ar.id),'[]'::jsonb),
        COALESCE((SELECT jsonb_agg(to_jsonb(lot) ORDER BY lot.created_at,lot.id) FROM public.application_record_lots lot WHERE lot.application_record_id=ar.id),'[]'::jsonb),
        COALESCE(v_before->(v_record.id::text),v_tanks),
        p_actor
        FROM public.application_records ar WHERE ar.id=v_existing.id;
      UPDATE public.application_records SET customer_id=v_customer,applicator_id=v_record.applicator_id,field_id=v_record.field_id,
        application_date=COALESCE(v_record.spray_date,v_record.application_date),
        application_time=(v_record.start_at AT TIME ZONE 'America/Chicago')::time,
        product_data=v_products,total_acres=v_record.field_acres,total_volume=v_record.field_acres*v_record.carrier_rate_gpa,
        total_volume_unit='gal',vehicle_id=v_record.vehicle_id,weather_conditions=public._field_work_weather_json(v_record.id),
        crew_members=v_record.crew_members,notes=v_record.notes,season=v_job.season,start_at=v_record.start_at,end_at=v_record.end_at,
        rup_values=v_record.rup_values,applicator_name=v_name,applicator_license_number=v_license
       WHERE id=v_existing.id;
      UPDATE public.application_record_fields SET field_id=v_record.field_id,acres=v_record.field_acres
       WHERE application_record_id=v_existing.id;
      -- Lots (Mason, 2026-12-21 and 2026-12-22: clear and re-enter): a correction that touches the pass clears its typed lots
      -- (history keeps them, copied above) and lists the record for the office to enter them again.
      IF EXISTS (SELECT 1 FROM public.application_record_lots lot WHERE lot.application_record_id=v_existing.id) THEN
        v_review:=v_review||jsonb_build_array(jsonb_build_object('application_record_id',v_existing.id,'pass_id',v_record.id,
          'reason',CASE WHEN v_tanks_changed THEN 'tanks_changed'
                        WHEN v_existing.product_data IS DISTINCT FROM v_products
                          OR v_existing.total_acres IS DISTINCT FROM v_record.field_acres THEN 'quantity_changed'
                        ELSE 'record_changed' END));
      END IF;
      DELETE FROM public.application_record_lots lot WHERE lot.application_record_id=v_existing.id;
      CONTINUE;
    END IF;
    v_record_number:=public.next_application_record_number();
    INSERT INTO public.application_records(record_number,source_type,source_id,customer_id,applicator_id,field_id,
      application_date,application_time,product_data,total_acres,total_volume,total_volume_unit,vehicle_id,
      weather_conditions,crew_members,notes,season,created_by,stock_deducted,job_applied_record_id,start_at,end_at,rup_values,
      applicator_name,applicator_license_number)
    VALUES(v_record_number,'job',p_job_id,v_customer,
      v_record.applicator_id,v_record.field_id,
      COALESCE(v_record.spray_date,v_record.application_date),(v_record.start_at AT TIME ZONE 'America/Chicago')::time,
      -- Astra r2: total spray volume is the pass acres at its carrier rate (close requires a rate).
      v_products,v_record.field_acres,v_record.field_acres*v_record.carrier_rate_gpa,'gal',v_record.vehicle_id,
      public._field_work_weather_json(v_record.id),
      v_record.crew_members,v_record.notes,v_job.season,p_actor,false,v_record.id,v_record.start_at,v_record.end_at,v_record.rup_values,
      v_name,v_license)
    RETURNING id INTO v_app_record_id;
    INSERT INTO public.application_record_fields(application_record_id,field_id,acres,sort_order)
      VALUES(v_app_record_id,v_record.field_id,v_record.field_acres,0);
    -- A pass a correction removed and a later one restored is a changed record: its old lots stay in history and the
    -- record is listed for the office to enter them again (Mason, 2026-12-21).
    IF p_correction_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.application_record_history h
         WHERE h.job_id=p_job_id AND h.record->>'job_applied_record_id'=v_record.id::text
           AND jsonb_array_length(h.lots)>0) THEN
      v_review:=v_review||jsonb_build_array(jsonb_build_object('application_record_id',v_app_record_id,'pass_id',v_record.id,
        'reason','restored'));
    END IF;
  END LOOP;
  RETURN v_review;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_job_file_records(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.close_field_job(p_job_id uuid,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb;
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
  -- 2.5: a closed job in correction passes the write gate; close itself is only for open jobs (Finish closes a correction).
  IF v_job.status NOT IN ('scheduled','in_progress') THEN RAISE EXCEPTION 'FIELD_WORK_JOB_CLOSED: This job is closed to new work changes.'; END IF;
  -- Luna r19 HIGH: the office role is re-checked after the lock wait.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can close a batch job.'; END IF;
  -- Codex App P2 (after Sol r13): tanks and their upstream chains locked in id order, so an addition to a source tank
  -- waits for this close instead of landing between the checks and the carried-mix dose.
  PERFORM public._field_job_lock_tanks(p_job_id);
  -- 2.5: access is checked again after the tank-lock wait, as Finish does.
  v_job:=public._field_work_assert_access(p_job_id,v_actor,true);
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can close a batch job.'; END IF;
  PERFORM public._field_job_close_checks(p_job_id);
  PERFORM public._field_job_capture_close_prices(p_job_id,true);
  PERFORM public._field_job_file_records(p_job_id,v_actor,NULL);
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

-- 2.2 body (20270417120000:1793) plus one refusal: a closed job in correction passes the write gate, but ending a
-- job unsprayed is only for open jobs.
CREATE OR REPLACE FUNCTION public.end_field_job_unsprayed(p_job_id uuid,p_reason text DEFAULT NULL,p_idempotency_key text DEFAULT NULL)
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
  IF v_job.status NOT IN ('scheduled','in_progress') THEN RAISE EXCEPTION 'FIELD_WORK_JOB_CLOSED: This job is closed to new work changes.'; END IF;
  -- Luna r19 HIGH: the office role is re-checked after the lock wait.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can end an unsprayed batch job.'; END IF;
  PERFORM l.id FROM public.field_loads l JOIN public.field_load_jobs lj ON lj.load_id=l.id
    WHERE lj.job_id=p_job_id ORDER BY l.id FOR UPDATE OF l;
  -- 2.5: access is checked again after the tank-lock wait.
  v_job:=public._field_work_assert_access(p_job_id,v_actor,true);
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can end an unsprayed batch job.'; END IF;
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

-- 2.2 body (20270417120000:324) plus correction mode: the office may write on a closed (completed or invoiced) batch
-- job while it has an open correction; once the job is invoiced only an admin may. Crew writes on closed jobs stay
-- refused.
CREATE OR REPLACE FUNCTION public._field_work_assert_access(p_job_id uuid, p_actor uuid, p_write boolean)
RETURNS public.jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_job public.jobs%ROWTYPE; v_role text;
BEGIN
  -- 2.5: a write holds the caller's own staff record from here until it is saved. A role, page or active change already
  -- under way is waited for and seen by every check after this line; a later one waits for this write. So no wait further
  -- on (tanks, stock, fields, spray records) can let a write through on access that was taken away meanwhile.
  IF p_write THEN PERFORM 1 FROM public.profiles WHERE id = p_actor FOR SHARE; END IF;
  SELECT p.role INTO v_role FROM public.profiles p WHERE p.id = p_actor AND p.is_active;
  IF v_role IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_ACCESS: An active signed-in user is required.'; END IF;
  SELECT j.* INTO v_job FROM public.jobs j WHERE j.id = p_job_id AND j.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_WORK_JOB_NOT_FOUND: This job is unavailable.'; END IF;
  IF v_job.stock_path <> 'batch' THEN RAISE EXCEPTION 'FIELD_WORK_BATCH_ONLY: Work entries are only available for batch jobs.'; END IF;
  IF public._field_work_is_office(p_actor) THEN
    IF p_write AND (v_job.status NOT IN ('scheduled','in_progress') OR v_job.invoice_id IS NOT NULL) THEN
      IF v_job.status NOT IN ('completed','invoiced') OR public._field_job_open_correction(p_job_id) IS NULL THEN
        RAISE EXCEPTION 'FIELD_WORK_JOB_CLOSED: This job is closed to new work changes.';
      END IF;
      IF (v_job.invoice_id IS NOT NULL OR v_job.status = 'invoiced') AND v_role <> 'admin' THEN
        RAISE EXCEPTION 'FIELD_JOB_INVOICED_ADMIN_ONLY: This job is invoiced. Only an admin can change it.';
      END IF;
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

-- The record's own version, for the lot editor (Sol r10 HIGH): what the editor was shown of the spray record, as one
-- fingerprint. It covers the mark, the products, the field, the acres, the volume and the day, and how many times a
-- correction has re-filed or removed this record, so a correction that finishes while an editor is open always changes it.
-- The lot rows have their own version (the expected-lots map); this one is the record they hang on.
CREATE FUNCTION public._application_record_lots_version(p_record_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT md5(jsonb_build_object('being_corrected', ar.being_corrected, 'product_data', ar.product_data, 'field_id', ar.field_id,
      'customer_id', ar.customer_id, 'total_acres', ar.total_acres, 'total_volume', ar.total_volume,
      'application_date', ar.application_date, 'application_time', ar.application_time, 'sprayed_revision', ar.sprayed_revision,
      'refiled', (SELECT count(*) FROM public.application_record_history h WHERE h.application_record_id = ar.id))::text)
    FROM public.application_records ar WHERE ar.id = p_record_id
$function$;
REVOKE ALL ON FUNCTION public._application_record_lots_version(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- What the lot editor opens on, read in one snapshot: the record as filed now (its mark, its products), its lots, and the
-- version the save must send back. Same people as the save: admin or sales.
CREATE FUNCTION public.get_application_record_lot_state(p_application_record_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role required to set application record lots';
  END IF;
  SELECT jsonb_build_object('record_id', ar.id, 'record_number', ar.record_number, 'being_corrected', ar.being_corrected,
      'product_data', ar.product_data, 'version', public._application_record_lots_version(ar.id),
      'lots', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', l.id, 'product_id', l.product_id, 'lot_number', l.lot_number,
          'source_receiving_record_id', l.source_receiving_record_id, 'quantity_from_lot', l.quantity_from_lot, 'unit', l.unit)
          ORDER BY l.created_at, l.id) FROM public.application_record_lots l WHERE l.application_record_id = ar.id), '[]'::jsonb))
    INTO v_result FROM public.application_records ar WHERE ar.id = p_application_record_id;
  IF v_result IS NULL THEN RAISE EXCEPTION 'APPLICATION_RECORD_NOT_FOUND: %', p_application_record_id; END IF;
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_application_record_lot_state(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_application_record_lot_state(uuid) TO authenticated;

-- Live body (20270417025000:37) plus two refusals: while the record is being corrected, and when it changed since the editor
-- read it (the editor builds its boxes from the record it read, and Save replaces every lot, so a lot for a product the
-- editor never showed would otherwise be deleted). The version is required: a caller that sends none is refused.
DROP FUNCTION public.set_application_record_lots(uuid, jsonb, uuid, jsonb, text);
CREATE FUNCTION public.set_application_record_lots(
  p_application_record_id uuid,
  p_lots jsonb,
  p_performed_by uuid,
  p_expected_lots jsonb,
  p_idempotency_key text DEFAULT NULL,
  p_expected_record_version text DEFAULT NULL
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
  v_current_lots jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: set_application_record_lots requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role required to set application record lots';
  END IF;

  PERFORM 1 FROM public.application_records
   WHERE id = p_application_record_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_NOT_FOUND: %', p_application_record_id;
  END IF;
  -- 2.5: the role is checked again after waiting for the record (Start and Finish hold it too), and held until the save.
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role required to set application record lots';
  END IF;

  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'p_application_record_id', p_application_record_id,
    'p_lots', p_lots, 'p_expected_lots', p_expected_lots, 'p_expected_record_version', p_expected_record_version));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'set_application_record_lots', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay->'result';
  END IF;

  -- 2.5: lots wait while the record is being corrected (checked under the record lock Start and Finish take). Finish copies the
  -- lots to history as the ones this record was filed with, so a lot typed mid-correction would go there under the wrong field.
  IF EXISTS (SELECT 1 FROM public.application_records WHERE id = p_application_record_id AND being_corrected) THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_BEING_CORRECTED: This spray record is being corrected. Finish the correction, then enter its lots.';
  END IF;

  -- 2.5: the record changed since the editor read it (a correction re-filed it, moved its field or acres, added or dropped a
  -- product), or the caller sent no version. Read under the record lock, so a Finish that was running has committed.
  IF p_expected_record_version IS DISTINCT FROM public._application_record_lots_version(p_application_record_id) THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_LOTS_STALE';
  END IF;

  -- Receipt reversal can clear the link without taking the application record lock.
  SELECT COALESCE(jsonb_object_agg(lot.id, lot.source_receiving_record_id), '{}'::jsonb)
    INTO v_current_lots
    FROM (
      SELECT id, source_receiving_record_id
        FROM public.application_record_lots
       WHERE application_record_id = p_application_record_id
       FOR UPDATE
    ) AS lot;
  IF p_expected_lots IS DISTINCT FROM v_current_lots THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_LOTS_STALE';
  END IF;

  v_result := public._set_application_record_lots_replay_impl_20261015(
    p_application_record_id, p_lots, p_performed_by, p_idempotency_key);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'set_application_record_lots', v_fingerprint);
  RETURN v_result;
END;
$function$;
-- caller-analysis: set_application_record_lots :: the one caller, the lot editor (lotRpc.saveRecordLots), is changed in this branch to send the new version; authenticated and service_role keep EXECUTE below, anon never had it; the old five-argument form is dropped above so no caller can skip the check
REVOKE ALL ON FUNCTION public.set_application_record_lots(uuid, jsonb, uuid, jsonb, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_application_record_lots(uuid, jsonb, uuid, jsonb, text, text) TO authenticated, service_role;

-- Live body (20270418020000:459) plus the restore rule for a closed job (Sol r7 HIGH 3).
CREATE OR REPLACE FUNCTION public.review_field_work_pass(
  p_record_id uuid,p_decision text,p_reason text,p_expected_version integer,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job_id uuid; v_fp text; v_replay jsonb; v_result jsonb; v_job public.jobs%ROWTYPE; v_version integer; v_restore boolean;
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
  IF p_decision IN ('kept','clear') THEN
    -- 20270418020000: this transaction's updated_at will be its start time, so a closure that committed on this field after
    -- that start (while this waited on the job lock) would sort after the change and look like it settled this report.
    -- Refuse once; the retry starts after the closure and sorts after it.
    IF EXISTS(SELECT 1 FROM public.field_job_acre_closures c WHERE c.job_id=v_job_id
        AND c.field_id IN (SELECT f.field_id FROM public.job_applied_record_fields f WHERE f.application_record_id=p_record_id) AND c.closed_at>=now()) THEN
      RAISE EXCEPTION 'FIELD_PASS_CHANGED: Acres on this field were just closed. Reload the job and review again.';
    END IF;
  END IF;
  -- Sol r7 (Mason "fix it"): removing recorded spraying is limited to an admin, the job's creator or whoever entered the pass.
  -- 2.5: on a closed job (a correction is open, or the write gate above refused) putting a removed pass back, by clear or by
  -- keep, files its acres again, so it follows the same rule.
  v_restore:=p_decision<>'removed' AND v_job.status IN ('completed','invoiced')
    AND EXISTS(SELECT 1 FROM public.job_applied_records r WHERE r.id=p_record_id AND r.review_decision='removed');
  IF (p_decision='removed' OR v_restore) AND v_actor IS DISTINCT FROM v_job.created_by
      AND NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active AND p.role='admin')
      AND NOT EXISTS(SELECT 1 FROM public.job_applied_records r WHERE r.id=p_record_id AND r.created_by=v_actor) THEN
    IF v_restore THEN
      RAISE EXCEPTION 'FIELD_WORK_RESTORE_ROLE: Only an admin, the job''s creator or whoever entered this pass can restore it on a completed job.';
    END IF;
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
  -- 2.5: access is checked again after the tank-lock wait.
  v_job:=public._field_work_assert_access(v_job_id,v_actor,true);
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_REVIEW_ROLE: Only the office can review work passes.'; END IF;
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

-- 2.2 body (20270417120000:882) with correction mode: a linked job that is closed passes when it has an open correction
-- (or ended unsprayed and is not invoiced: it filed nothing from this tank), and every closed job that filed a dose from
-- this tank's carryover must have an open correction too. When a linked job is closed, the recorded leftover moves to
-- the new revision unchanged: the fix is to the tank's contents, not to the gauge reading.
CREATE OR REPLACE FUNCTION public.correct_field_load(
  p_load_id uuid,p_expected_revision_id uuid,p_reason text,p_inputs jsonb,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_fp text; v_replay jsonb; v_result jsonb; v_linked boolean; v_blocker text;
  v_previous uuid; v_closed_link boolean; v_closed_chain boolean;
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
  -- downstream close and this correction serialize and the checks below read their status under the lock.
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
  -- 2.5: the caller's staff record is held from here until the fix is saved (the stock writer waits on more locks below).
  PERFORM 1 FROM public.profiles WHERE id=v_actor FOR SHARE;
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
       WHERE lj.load_id=p_load_id AND (j.stock_path<>'batch' OR j.deleted_at IS NOT NULL OR j.status NOT IN ('scheduled','in_progress','completed','invoiced'))) THEN
    RAISE EXCEPTION 'FIELD_LOAD_JOB_NOT_OPEN_BATCH';
  END IF;
  -- 2.5: a tank on a closed job is the office's to fix (crew never write on a closed job, as 2.2 refused them), and
  -- only an admin's once a linked job is invoiced, whether or not work is linked to the tank yet.
  IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id=lj.job_id
       WHERE lj.load_id=p_load_id AND (j.status NOT IN ('scheduled','in_progress') OR j.invoice_id IS NOT NULL))
     AND NOT public._field_work_is_office(v_actor) THEN
    RAISE EXCEPTION 'FIELD_WORK_JOB_CLOSED: This job is closed to new work changes.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id=lj.job_id
       WHERE lj.load_id=p_load_id AND (j.status='invoiced' OR j.invoice_id IS NOT NULL))
     AND NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.role='admin' AND p.is_active) THEN
    RAISE EXCEPTION 'FIELD_JOB_INVOICED_ADMIN_ONLY: This job is invoiced. Only an admin can change it.';
  END IF;
  -- 2.5: a closed linked job must be in correction, unless it ended unsprayed (no dose filed) and is not invoiced.
  SELECT j.job_number INTO v_blocker FROM public.field_load_jobs lj JOIN public.jobs j ON j.id=lj.job_id
   WHERE lj.load_id=p_load_id AND (j.status NOT IN ('scheduled','in_progress') OR j.invoice_id IS NOT NULL)
     AND public._field_job_open_correction(j.id) IS NULL
     AND NOT (j.field_ended_unsprayed_at IS NOT NULL AND j.invoice_id IS NULL AND j.status='completed')
   ORDER BY j.job_number LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_NEEDED: Job % is closed. Start a correction on it before correcting this tank.', v_blocker;
  END IF;
  IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.blend_tickets bt ON bt.job_id=lj.job_id
      JOIN public.invoices i ON i.blend_ticket_id=bt.id WHERE lj.load_id=p_load_id AND i.deleted_at IS NULL
       AND COALESCE(i.status,'') NOT IN ('voided','cancelled')) THEN RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED'; END IF;
  -- Sol r12 HIGH 2 (Mason "Block all 4 now"), 2.5: a closed job that filed a dose from this tank's carryover (directly or
  -- down a chain) must be in correction, so Finish re-files it.
  SELECT j.job_number INTO v_blocker FROM (WITH RECURSIVE down AS (
        SELECT l.id FROM public.field_loads l WHERE l.carried_in_from_load_id=p_load_id AND l.carried_in_gallons>0
        UNION SELECT l.id FROM public.field_loads l JOIN down d ON l.carried_in_from_load_id=d.id AND l.carried_in_gallons>0)
      -- Astra r3 #5: only a closed job that filed a dose from a tank in the chain (an active positive-acre pass sprayed it,
      -- not ended unsprayed) counts; a mere link or an unsprayed end does not.
      SELECT DISTINCT r.job_id FROM down JOIN public.job_applied_record_segments s ON s.load_id=down.id AND s.applied_acres>0
        JOIN public.job_applied_record_fields f ON f.id=s.record_field_id JOIN public.job_applied_records r ON r.id=f.application_record_id
       WHERE r.review_decision IS DISTINCT FROM 'removed') filed
    JOIN public.jobs j ON j.id=filed.job_id
   WHERE j.status IN ('completed','invoiced') AND j.field_ended_unsprayed_at IS NULL AND public._field_job_open_correction(j.id) IS NULL
   ORDER BY j.job_number LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_NEEDED: Job % sprayed this tank''s carryover and is closed. Start a correction on it before correcting this tank.', v_blocker;
  END IF;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'correct_field_load',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  SELECT l.current_revision_id INTO v_previous FROM public.field_loads l WHERE l.id=p_load_id;
  v_closed_link:=EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id=lj.job_id
    WHERE lj.load_id=p_load_id AND j.status IN ('completed','invoiced'));
  -- Luna r1 #1: a closed job that sprayed this tank's carryover (in correction by now) needs convertible units too.
  v_closed_chain:=EXISTS(SELECT 1 FROM (WITH RECURSIVE down AS (
        SELECT l.id FROM public.field_loads l WHERE l.carried_in_from_load_id=p_load_id AND l.carried_in_gallons>0
        UNION SELECT l.id FROM public.field_loads l JOIN down d ON l.carried_in_from_load_id=d.id AND l.carried_in_gallons>0)
      SELECT r.job_id FROM down JOIN public.job_applied_record_segments s ON s.load_id=down.id AND s.applied_acres>0
        JOIN public.job_applied_record_fields f ON f.id=s.record_field_id JOIN public.job_applied_records r ON r.id=f.application_record_id
       WHERE r.review_decision IS DISTINCT FROM 'removed') filed
    JOIN public.jobs j ON j.id=filed.job_id WHERE j.status IN ('completed','invoiced'));
  v_result:=public._field_load_create_revision(p_load_id,p_expected_revision_id,'correct',p_reason,p_inputs,v_actor);
  -- A closed job's tank may not take an input with no stock conversion: the live stock writer would hand back stock
  -- that was sprayed, and Finish could not file it. Raising here rolls the whole correction back, stock included.
  -- Its own tank as close checks it (the grower's product draws no stock); a tank whose carryover a closed job sprayed,
  -- every source, as close checks carried mix (Sol r1).
  IF v_closed_link AND EXISTS (SELECT 1 FROM public.field_loads l JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id
        WHERE l.id=p_load_id AND i.stock_amount IS NULL AND i.input_amount>0 AND NOT COALESCE(i.source_customer_supplied,false))
     -- Sol r5: the grower's product draws no stock, but its actual is read in the stock unit, so it must convert too.
     OR v_closed_link AND EXISTS (SELECT 1 FROM public.field_loads l JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id
        JOIN public.products p ON p.id=i.product_id
        WHERE l.id=p_load_id AND i.input_amount>0 AND COALESCE(i.source_customer_supplied,false)
          AND public._field_load_convert_to_stock(1,i.input_unit,p.inventory_unit,p.product_form::text) IS NULL)
     OR v_closed_chain AND public._field_work_carried_unconverted(p_load_id) THEN
    RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_UNIT: Enter each product in a unit that converts to its stock unit.';
  END IF;
  -- Sol r2, r3: one product is one spray-record line, so every source of it on every tank a closed job's pass sprayed
  -- (the grower's too) must convert into that line, or Finish could not file it after the tank fix committed. Checked
  -- by building the lines Finish would file for each such pass.
  IF (v_closed_link OR v_closed_chain) AND EXISTS (
      SELECT 1 FROM (WITH RECURSIVE down AS (
            SELECT p_load_id AS id
            UNION SELECT l.id FROM public.field_loads l JOIN down d ON l.carried_in_from_load_id=d.id AND l.carried_in_gallons>0)
          SELECT DISTINCT r.id FROM down JOIN public.job_applied_record_segments s ON s.load_id=down.id AND s.applied_acres>0
            JOIN public.job_applied_record_fields f ON f.id=s.record_field_id JOIN public.job_applied_records r ON r.id=f.application_record_id
            JOIN public.jobs j ON j.id=r.job_id
           WHERE r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0 AND j.status IN ('completed','invoiced')
             AND r.carrier_rate_gpa>0) ps
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(public._field_work_pass_products(ps.id),'[]'::jsonb)) e
     WHERE jsonb_typeof(e->'quantity') IS DISTINCT FROM 'number') THEN
    RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_UNIT: Enter each product''s sources in units that convert to one another.';
  END IF;
  -- The recorded leftover follows the fix when a closed job used the tank, or when its leftover was already carried into
  -- another tank (no gauge writer can re-record a carry with a tank behind it; Sol r1).
  IF v_closed_link OR EXISTS (SELECT 1 FROM public.field_loads d WHERE d.carried_in_from_load_id=p_load_id AND d.carried_in_gallons>0) THEN
    UPDATE public.field_loads SET leftover_recorded_revision_id=current_revision_id
     WHERE id=p_load_id AND leftover_disposition IS NOT NULL AND leftover_recorded_revision_id IS NOT DISTINCT FROM v_previous;
    v_result:=public._field_load_public_json(p_load_id);
  END IF;
  PERFORM public.save_idempotency(p_idempotency_key,'correct_field_load',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'correct_field_load',v_fp);
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.correct_field_load(uuid,uuid,text,jsonb,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.correct_field_load(uuid,uuid,text,jsonb,text) TO authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Office RPCs.
-- ---------------------------------------------------------------------------------------------------------------

-- Office write authority on a batch job for 2.5 actions: active office; admin only once the job is invoiced.
CREATE FUNCTION public._field_job_office_write(p_job_id uuid, p_actor uuid)
RETURNS public.jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_job public.jobs%ROWTYPE;
BEGIN
  -- Held until the action is saved, as in _field_work_assert_access.
  PERFORM 1 FROM public.profiles WHERE id=p_actor FOR SHARE;
  IF NOT public._field_work_is_office(p_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can do this.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,p_actor,false);
  IF (v_job.invoice_id IS NOT NULL OR v_job.status='invoiced')
     AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=p_actor AND p.is_active AND p.role='admin') THEN
    RAISE EXCEPTION 'FIELD_JOB_INVOICED_ADMIN_ONLY: This job is invoiced. Only an admin can change it.';
  END IF;
  RETURN v_job;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_job_office_write(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.get_field_job_usage(p_job_id uuid)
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

CREATE FUNCTION public.field_job_billing_ready(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_reasons jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in to check billing.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can check billing.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_reasons:=public._field_job_ready_reasons(p_job_id);
  RETURN jsonb_build_object('job_id',p_job_id,'ready',jsonb_array_length(v_reasons)=0,'reasons',v_reasons,
    'billable',public._field_job_billable(p_job_id));
END;
$function$;

-- A flagged CRX product's billed amount. The screen sends the choice, the state it showed (planned, actual and latest
-- decision) and, for a typed amount, the quantity and a reason; the server refuses when the state moved meanwhile and
-- stores today's exact planned or actual. The retry key is kept on the row for good.
CREATE FUNCTION public.decide_field_job_product(p_job_id uuid, p_product_id uuid, p_choice text, p_state text,
  p_quantity numeric DEFAULT NULL, p_reason text DEFAULT NULL, p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb; v_line record;
  v_quantity numeric; v_row public.field_job_billing_decisions%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before deciding a product.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF p_job_id IS NULL OR p_product_id IS NULL OR NULLIF(btrim(p_state),'') IS NULL THEN
    RAISE EXCEPTION 'FIELD_USAGE_INVALID: Job, product and the shown state are required.';
  END IF;
  IF p_choice IS NULL OR p_choice NOT IN ('planned','actual','typed') THEN RAISE EXCEPTION 'FIELD_USAGE_CHOICE_INVALID: Choose planned, actual or a typed amount.'; END IF;
  IF p_choice='typed' THEN
    IF p_quantity IS NULL OR p_quantity<0 OR p_quantity::text IN ('NaN','Infinity','-Infinity') OR p_quantity<>round(p_quantity,4) THEN
      RAISE EXCEPTION 'FIELD_USAGE_QUANTITY_INVALID: Enter an amount of zero or more with at most 4 decimals.';
    END IF;
    IF NULLIF(btrim(p_reason),'') IS NULL THEN RAISE EXCEPTION 'FIELD_USAGE_REASON_REQUIRED: Enter a reason for a typed amount.'; END IF;
  ELSIF p_quantity IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_USAGE_QUANTITY_INVALID: Only a typed amount takes a quantity.';
  END IF;
  -- Read gate only before the retry checks: a retry whose job was invoiced meanwhile still gets its saved result (Luna r2).
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can do this.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id,'product_id',p_product_id,
    'choice',p_choice,'state',btrim(p_state),'quantity',p_quantity,'reason',NULLIF(btrim(p_reason),'')));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'decide_field_job_product',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=p_job_id FOR NO KEY UPDATE;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'decide_field_job_product',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  -- The key kept on the row: a retry after the shared receipt expired returns the first result.
  SELECT * INTO v_row FROM public.field_job_billing_decisions b
   WHERE b.decided_by=v_actor AND b.kind='quantity' AND b.idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_row.request_fingerprint IS DISTINCT FROM v_fp OR v_row.job_id<>p_job_id THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for a different decision';
    END IF;
    RETURN jsonb_build_object('success',true,'job_id',v_row.job_id,'product_id',v_row.product_id,'decision_id',v_row.id,
      'choice',v_row.choice,'quantity',v_row.quantity);
  END IF;
  -- Access can change while waiting on the lock: check again now that it is held.
  v_job:=public._field_job_office_write(p_job_id,v_actor);
  IF v_job.status NOT IN ('completed','invoiced') THEN RAISE EXCEPTION 'FIELD_USAGE_JOB_NOT_CLOSED: Close the job before deciding what to bill.'; END IF;
  IF public._field_job_is_invoiced(p_job_id) AND public._field_job_open_correction(p_job_id) IS NULL THEN
    -- Sol r2: on an invoiced job a bill change goes through a correction, so it shows as "usage changed".
    RAISE EXCEPTION 'FIELD_CORRECTION_REQUIRED: This job is invoiced. Start a correction to change what it bills.';
  END IF;
  SELECT * INTO v_line FROM public._field_job_usage_lines(p_job_id) u WHERE u.product_id=p_product_id AND NOT u.customer_supplied;
  IF NOT FOUND OR NOT v_line.flagged THEN RAISE EXCEPTION 'FIELD_USAGE_NOT_FLAGGED: This product is within 5%% of plan and bills its planned amount.'; END IF;
  IF v_line.state IS DISTINCT FROM btrim(p_state) THEN RAISE EXCEPTION 'FIELD_USAGE_CHANGED: This product''s amounts changed. Reload the job.'; END IF;
  IF p_choice='planned' THEN
    IF v_line.planned IS NULL THEN RAISE EXCEPTION 'FIELD_USAGE_UNKNOWN: The planned amount is unknown. Type the amount instead.'; END IF;
    v_quantity:=v_line.planned;
  ELSIF p_choice='actual' THEN
    IF v_line.actual IS NULL THEN RAISE EXCEPTION 'FIELD_USAGE_UNKNOWN: The actual amount is unknown. Type the amount instead.'; END IF;
    v_quantity:=v_line.actual;
  ELSE
    v_quantity:=p_quantity;
  END IF;
  INSERT INTO public.field_job_billing_decisions(job_id,product_id,kind,choice,quantity,unit,planned_basis,actual_basis,reason,
      decided_by,idempotency_key,request_fingerprint)
    VALUES(p_job_id,p_product_id,'quantity',p_choice,v_quantity,v_line.unit,v_line.planned,v_line.actual,NULLIF(btrim(p_reason),''),
      v_actor,p_idempotency_key,v_fp)
    RETURNING * INTO v_row;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'product_id',p_product_id,'decision_id',v_row.id,
    'choice',p_choice,'quantity',v_quantity);
  PERFORM public.save_idempotency(p_idempotency_key,'decide_field_job_product',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'decide_field_job_product',v_fp);
  RETURN v_result;
END;
$function$;

-- The office confirms a billable CRX product with no positive price bills at no charge, for today's billable quantity
-- (a different billable quantity needs a new confirmation). p_state is the line's state the office saw, so a quantity
-- changed meanwhile is refused instead of confirmed unseen (Sol r1).
CREATE FUNCTION public.confirm_field_job_zero_price(p_job_id uuid, p_product_id uuid, p_state text, p_reason text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb; v_line record;
  v_row public.field_job_billing_decisions%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before confirming a price.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF p_job_id IS NULL OR p_product_id IS NULL OR NULLIF(btrim(p_state),'') IS NULL THEN
    RAISE EXCEPTION 'FIELD_USAGE_INVALID: Job, product and state are required.';
  END IF;
  IF NULLIF(btrim(p_reason),'') IS NULL THEN RAISE EXCEPTION 'FIELD_USAGE_REASON_REQUIRED: Enter why this product bills at no charge.'; END IF;
  -- Read gate only before the retry checks: a retry whose job was invoiced meanwhile still gets its saved result (Luna r2).
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can do this.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id,'product_id',p_product_id,
    'state',btrim(p_state),'reason',btrim(p_reason)));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'confirm_field_job_zero_price',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=p_job_id FOR NO KEY UPDATE;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'confirm_field_job_zero_price',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  SELECT * INTO v_row FROM public.field_job_billing_decisions b
   WHERE b.decided_by=v_actor AND b.kind='zero_price' AND b.idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_row.request_fingerprint IS DISTINCT FROM v_fp OR v_row.job_id<>p_job_id THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for a different confirmation';
    END IF;
    RETURN jsonb_build_object('success',true,'job_id',v_row.job_id,'product_id',v_row.product_id,'decision_id',v_row.id,
      'quantity',v_row.quantity);
  END IF;
  v_job:=public._field_job_office_write(p_job_id,v_actor);
  IF v_job.status NOT IN ('completed','invoiced') THEN RAISE EXCEPTION 'FIELD_USAGE_JOB_NOT_CLOSED: Close the job before confirming prices.'; END IF;
  IF public._field_job_is_invoiced(p_job_id) AND public._field_job_open_correction(p_job_id) IS NULL THEN
    -- Sol r2: on an invoiced job a bill change goes through a correction, so it shows as "usage changed".
    RAISE EXCEPTION 'FIELD_CORRECTION_REQUIRED: This job is invoiced. Start a correction to change what it bills.';
  END IF;
  SELECT * INTO v_line FROM public._field_job_usage_lines(p_job_id) u WHERE u.product_id=p_product_id AND NOT u.customer_supplied;
  IF NOT FOUND OR COALESCE(v_line.billable,0)<=0 OR v_line.has_price THEN
    RAISE EXCEPTION 'FIELD_USAGE_PRICE_NOT_ZERO: This product has a price or nothing to bill.';
  END IF;
  IF v_line.state IS DISTINCT FROM btrim(p_state) THEN RAISE EXCEPTION 'FIELD_USAGE_CHANGED: This product''s amounts changed. Reload the job.'; END IF;
  INSERT INTO public.field_job_billing_decisions(job_id,product_id,kind,quantity,unit,reason,decided_by,idempotency_key,request_fingerprint)
    VALUES(p_job_id,p_product_id,'zero_price',v_line.billable,v_line.unit,btrim(p_reason),v_actor,p_idempotency_key,v_fp)
    RETURNING * INTO v_row;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'product_id',p_product_id,'decision_id',v_row.id,
    'quantity',v_row.quantity);
  PERFORM public.save_idempotency(p_idempotency_key,'confirm_field_job_zero_price',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'confirm_field_job_zero_price',v_fp);
  RETURN v_result;
END;
$function$;

-- What a label note for one product covers now: each pass over its maximum, its rate and that maximum. NULL when none.
CREATE FUNCTION public._field_job_label_covers(p_job_id uuid, p_product_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_agg(jsonb_build_object('record_id',c.record_id,'rate',round(c.rate,10),'max_rate',c.max_rate,
      'max_rate_unit',c.max_rate_unit) ORDER BY c.record_id)
    FROM public._field_job_label_check(p_job_id) c WHERE c.product_id=p_product_id AND c.over
$function$;
REVOKE ALL ON FUNCTION public._field_job_label_covers(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

-- An optional note on a product a pass sprayed above its label maximum (a warning; close and Finish never wait for one).
-- Open jobs any time; closed jobs only inside a correction. The screen sends back the state it showed (label_over), so a
-- note never records a dose its author did not see.
CREATE FUNCTION public.save_field_job_label_note(p_job_id uuid, p_product_id uuid, p_state text, p_note text, p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb;
  v_row public.field_job_label_notes%ROWTYPE; v_covers jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before adding a label note.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF p_job_id IS NULL OR p_product_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id=p_product_id) THEN
    RAISE EXCEPTION 'FIELD_LABEL_NOTE_PRODUCT: Choose the product the note is for.';
  END IF;
  IF NULLIF(btrim(p_note),'') IS NULL THEN RAISE EXCEPTION 'FIELD_LABEL_NOTE_REQUIRED: Enter the label note.'; END IF;
  -- Read gate only before the retry checks: a retry whose job was invoiced meanwhile still gets its saved result (Luna r2).
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can do this.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id,'product_id',p_product_id,
    'state',btrim(p_state),'note',btrim(p_note)));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'save_field_job_label_note',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=p_job_id FOR NO KEY UPDATE;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'save_field_job_label_note',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  SELECT * INTO v_row FROM public.field_job_label_notes n WHERE n.created_by=v_actor AND n.idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_row.request_fingerprint IS DISTINCT FROM v_fp OR v_row.job_id<>p_job_id THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for a different note';
    END IF;
    RETURN jsonb_build_object('success',true,'job_id',v_row.job_id,'product_id',v_row.product_id,'label_note_id',v_row.id,'covers',v_row.covers);
  END IF;
  v_job:=public._field_job_office_write(p_job_id,v_actor);
  IF v_job.status NOT IN ('scheduled','in_progress') AND public._field_job_open_correction(p_job_id) IS NULL THEN
    RAISE EXCEPTION 'FIELD_WORK_JOB_CLOSED: Start a correction to add a label note to a closed job.';
  END IF;
  v_covers:=public._field_job_label_covers(p_job_id,p_product_id);
  IF v_covers IS NULL THEN
    RAISE EXCEPTION 'FIELD_LABEL_NOTE_NOT_OVER: No pass on this job is over this product''s label maximum.';
  END IF;
  IF md5(v_covers::text) IS DISTINCT FROM btrim(p_state) THEN
    RAISE EXCEPTION 'FIELD_USAGE_CHANGED: The rate over the label maximum changed since you opened this job. Review it and save the note again.';
  END IF;
  INSERT INTO public.field_job_label_notes(job_id,product_id,note,covers,created_by,idempotency_key,request_fingerprint)
    VALUES(p_job_id,p_product_id,btrim(p_note),v_covers,v_actor,p_idempotency_key,v_fp) RETURNING * INTO v_row;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'product_id',p_product_id,'label_note_id',v_row.id,'covers',v_row.covers);
  PERFORM public.save_idempotency(p_idempotency_key,'save_field_job_label_note',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'save_field_job_label_note',v_fp);
  RETURN v_result;
END;
$function$;

CREATE FUNCTION public.start_field_job_correction(p_job_id uuid, p_reason text, p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb;
  v_row public.field_job_corrections%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before correcting a job.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF NULLIF(btrim(p_reason),'') IS NULL THEN RAISE EXCEPTION 'FIELD_CORRECTION_REASON_REQUIRED: Enter why this job needs a correction.'; END IF;
  -- Read gate only before the retry checks: a retry whose job was invoiced meanwhile still gets its saved result (Luna r2).
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can do this.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id,'reason',btrim(p_reason)));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'start_field_job_correction',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=p_job_id FOR NO KEY UPDATE;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'start_field_job_correction',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  -- The key kept on the correction: an old Start retried after the shared receipt expired returns its own correction
  -- and can never open a second one.
  SELECT * INTO v_row FROM public.field_job_corrections c WHERE c.opened_by=v_actor AND c.start_key=p_idempotency_key;
  IF FOUND THEN
    IF v_row.start_fingerprint IS DISTINCT FROM v_fp OR v_row.job_id<>p_job_id THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for a different correction';
    END IF;
    RETURN jsonb_build_object('success',true,'job_id',v_row.job_id,'correction_id',v_row.id);
  END IF;
  v_job:=public._field_job_office_write(p_job_id,v_actor);
  IF v_job.status NOT IN ('completed','invoiced') THEN RAISE EXCEPTION 'FIELD_CORRECTION_JOB_OPEN: This job is still open; edit it directly.'; END IF;
  -- A job ended unsprayed from the field has no spray record to correct. One a correction emptied (end unsprayed cannot
  -- run on a closed job, so its mark came from a correction) may be corrected again, so a mistaken Finish can be undone.
  IF v_job.field_ended_unsprayed_at IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.field_job_corrections c WHERE c.job_id=p_job_id AND c.ended_unsprayed) THEN
    RAISE EXCEPTION 'FIELD_CORRECTION_UNSPRAYED: This job ended unsprayed and has no spray record to correct.';
  END IF;
  IF public._field_job_open_correction(p_job_id) IS NOT NULL THEN RAISE EXCEPTION 'FIELD_CORRECTION_ALREADY_OPEN: A correction is already open on this job.'; END IF;
  INSERT INTO public.field_job_corrections(job_id,reason,had_invoice,opened_by,billable_before,field_acres_before,start_key,start_fingerprint,
      pass_tanks_before,priced_products_before)
    VALUES(p_job_id,btrim(p_reason),public._field_job_is_invoiced(p_job_id),v_actor,public._field_job_billable(p_job_id),
      public._field_job_field_acres(p_job_id),p_idempotency_key,v_fp,public._field_job_tanks_by_pass(p_job_id),
      ARRAY(SELECT sn.product_id FROM public.field_job_price_snapshots sn WHERE sn.job_id=p_job_id ORDER BY sn.product_id))
    RETURNING * INTO v_row;
  UPDATE public.application_records SET being_corrected=true
   WHERE source_type='job' AND source_id=p_job_id AND job_applied_record_id IS NOT NULL;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'correction_id',v_row.id);
  PERFORM public.save_idempotency(p_idempotency_key,'start_field_job_correction',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'start_field_job_correction',v_fp);
  RETURN v_result;
END;
$function$;

CREATE FUNCTION public._field_job_correction_result(p_correction_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_build_object('success',true,'job_id',c.job_id,'correction_id',c.id,
    'usage_changed',public._field_job_billable_changed(c.billable_before,c.billable_after,c.field_acres_before,c.field_acres_after),'ended_unsprayed',c.ended_unsprayed,
    'billable_before',c.billable_before,'billable_after',c.billable_after,
    -- Stored at Finish, so a retry after a later correction still returns what this Finish filed (Sol r1).
    'application_record_ids',c.filed_record_ids,'lots_to_review',c.lots_to_review)
    FROM public.field_job_corrections c WHERE c.id=p_correction_id
$function$;
REVOKE ALL ON FUNCTION public._field_job_correction_result(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Finish a correction: the close checks and filing again, under the close locks. When the correction left the job
-- with no sprayed acres, every filed record goes to history and the job is marked ended unsprayed instead (nothing to
-- bill); its status stays completed or invoiced. Finish names the correction it closes, so an old retry can never
-- close a later one.
CREATE FUNCTION public.finish_field_job_correction(p_job_id uuid, p_correction_id uuid, p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb;
  v_correction public.field_job_corrections%ROWTYPE; v_after jsonb; v_active_total numeric; v_unsprayed boolean;
  v_lots jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before finishing a correction.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF p_job_id IS NULL OR p_correction_id IS NULL THEN RAISE EXCEPTION 'FIELD_CORRECTION_NOT_OPEN: Name the correction to finish.'; END IF;
  -- Read gate only before the retry checks: a retry whose job was invoiced meanwhile still gets its saved result (Luna r2).
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can do this.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id,'correction_id',p_correction_id));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'finish_field_job_correction',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  -- The close lock order: this job and every job sharing its tanks, then the tanks and their upstream chains.
  PERFORM j.id FROM public.jobs j WHERE j.id=p_job_id OR j.id IN (
    SELECT lj.job_id FROM public.field_load_jobs lj WHERE lj.load_id IN (
      SELECT own.load_id FROM public.field_load_jobs own WHERE own.job_id=p_job_id))
    ORDER BY j.id FOR NO KEY UPDATE;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'finish_field_job_correction',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  -- Luna r1 #4: a Finish key already used on another correction never closes this one.
  IF EXISTS (SELECT 1 FROM public.field_job_corrections c WHERE c.closed_by=v_actor AND c.finish_key=p_idempotency_key AND c.id<>p_correction_id) THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key already finished a different correction';
  END IF;
  SELECT * INTO v_correction FROM public.field_job_corrections c WHERE c.id=p_correction_id AND c.job_id=p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_CORRECTION_NOT_OPEN: This job has no such correction.'; END IF;
  IF v_correction.closed_at IS NOT NULL THEN
    -- The key kept on the correction: the same Finish retried later returns its result.
    IF v_correction.closed_by=v_actor AND v_correction.finish_key=p_idempotency_key THEN
      RETURN public._field_job_correction_result(v_correction.id);
    END IF;
    RAISE EXCEPTION 'FIELD_CORRECTION_NOT_OPEN: This correction is already finished.';
  END IF;
  v_job:=public._field_job_office_write(p_job_id,v_actor);
  IF v_job.status NOT IN ('completed','invoiced') THEN RAISE EXCEPTION 'FIELD_CORRECTION_JOB_OPEN: This job is not closed.'; END IF;
  PERFORM public._field_job_lock_tanks(p_job_id);
  -- Sol r5: access is checked again after the lock waits, so a caller whose Jobs access was revoked meanwhile is refused.
  v_job:=public._field_job_office_write(p_job_id,v_actor);
  -- Mason, 2026-12-22: a filed pass leaves the spray records only by Remove, which asks for a reason and checks who may do it.
  -- An edit to no acres would retire the record without either.
  IF EXISTS (SELECT 1 FROM public.application_records ar JOIN public.job_applied_records r ON r.id=ar.job_applied_record_id
       WHERE ar.source_type='job' AND ar.source_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed'
         AND NOT EXISTS (SELECT 1 FROM public.job_applied_record_fields f WHERE f.application_record_id=r.id AND f.applied_acres>0)) THEN
    RAISE EXCEPTION 'FIELD_CORRECTION_ZERO_ACRES: A pass that was already filed now has no acres. Remove the pass and give a reason, or put its acres back.';
  END IF;
  SELECT COALESCE(sum(f.applied_acres),0) INTO v_active_total FROM public.job_applied_records r
    JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
   WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed';
  v_unsprayed:=v_active_total<=0;
  IF v_unsprayed THEN
    -- The end-unsprayed rules (20270417120000:1793): a filed blend ticket says the job was sprayed, and an unconverted
    -- input took no stock.
    IF EXISTS(SELECT 1 FROM public.application_records ar JOIN public.blend_tickets bt ON bt.id=ar.source_id
          WHERE ar.source_type='blend_ticket' AND bt.job_id=p_job_id) THEN
      RAISE EXCEPTION 'FIELD_JOB_UNSPRAYED_TICKET_FILED: This job''s blend ticket is already filed as a spray record. Undo that filing before ending it unsprayed.';
    END IF;
    IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id
          JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id
        WHERE lj.job_id=p_job_id AND i.stock_amount IS NULL AND i.input_amount>0 AND NOT COALESCE(i.source_customer_supplied,false)) THEN
      RAISE EXCEPTION 'FIELD_JOB_UNSPRAYED_STOCK_UNIT: A load on this job holds a product with no stock-unit conversion, so no stock was taken. Correct that load first.';
    END IF;
    v_lots:=public._field_job_file_records(p_job_id,v_actor,v_correction.id);
    -- Marked once: a job already ended unsprayed keeps its own date, person and reason when a later correction changes nothing.
    UPDATE public.jobs SET field_ended_unsprayed_at=now(),field_ended_unsprayed_by=v_actor,
      field_ended_unsprayed_reason=v_correction.reason WHERE id=p_job_id AND field_ended_unsprayed_at IS NULL;
  ELSE
    PERFORM public._field_job_close_checks(p_job_id);
    -- Sprayed again after a correction had emptied it: no longer ended unsprayed.
    UPDATE public.jobs SET field_ended_unsprayed_at=NULL,field_ended_unsprayed_by=NULL,field_ended_unsprayed_reason=NULL
     WHERE id=p_job_id AND field_ended_unsprayed_at IS NOT NULL;
    -- Prices follow the first spray day until the job is invoiced; after that only missing prices are filled.
    PERFORM public._field_job_capture_close_prices(p_job_id,NOT public._field_job_is_invoiced(p_job_id));
    v_lots:=public._field_job_file_records(p_job_id,v_actor,v_correction.id);
  END IF;
  UPDATE public.application_records SET being_corrected=false
   WHERE source_type='job' AND source_id=p_job_id AND being_corrected;
  v_after:=public._field_job_billable(p_job_id);
  UPDATE public.field_job_corrections SET closed_by=v_actor,closed_at=clock_timestamp(),billable_after=v_after,
    field_acres_after=public._field_job_field_acres(p_job_id),ended_unsprayed=v_unsprayed,finish_key=p_idempotency_key,lots_to_review=v_lots,
    filed_record_ids=COALESCE((SELECT jsonb_agg(ar.id ORDER BY ar.application_date,ar.id) FROM public.application_records ar
      WHERE ar.source_type='job' AND ar.source_id=p_job_id AND ar.job_applied_record_id IS NOT NULL),'[]'::jsonb)
   WHERE id=v_correction.id;
  v_result:=public._field_job_correction_result(v_correction.id);
  PERFORM public.save_idempotency(p_idempotency_key,'finish_field_job_correction',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'finish_field_job_correction',v_fp);
  RETURN v_result;
END;
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- Every signed-in reader of filed spray records returns the being-corrected mark. Bodies are the live ones with that
-- one addition; Lot Trace also obeys its page switch and finds lots a correction cleared, from the archived record. The five that return a table
-- must be dropped to add a column; callers that ignore it are unaffected.
-- ---------------------------------------------------------------------------------------------------------------
DROP FUNCTION public.get_logbook_by_applicator(uuid,date,date);
CREATE OR REPLACE FUNCTION public.get_logbook_by_applicator(p_applicator_id uuid, p_start_date date, p_end_date date)
 RETURNS TABLE(record_id uuid, record_number text, application_date date, application_time time without time zone, customer_name text, applicator_name text, field_name text, field_legal_description text, total_acres numeric, total_volume numeric, total_volume_unit text, vehicle_name text, vehicle_type text, vehicle_registration text, weather_conditions jsonb, product_data jsonb, invoice_number text, season integer, source_type text, created_at timestamp with time zone, being_corrected boolean)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
BEGIN
  -- KI-119 (Mason, 2026-11-19): admins, and sales reps without Reports hidden, only.
  PERFORM public._require_page_access('reports');
  RETURN QUERY
  SELECT
    ar.id, ar.record_number, ar.application_date, ar.application_time,
    c.farm_name, COALESCE(ar.applicator_name, p.full_name), f.field_name, f.legal_description, -- D1: prefer the completion-time snapshot (N2-7 #106b); profiles is the legacy fallback.
    ar.total_acres, ar.total_volume, ar.total_volume_unit,
    v.vehicle_name, v.vehicle_type, registration.registration,
    ar.weather_conditions, ar.product_data, inv.invoice_number,
    ar.season, ar.source_type, ar.created_at, ar.being_corrected
  FROM public.application_records ar
  LEFT JOIN public.customers c ON c.id = ar.customer_id
  LEFT JOIN public.profiles p ON p.id = ar.applicator_id
  LEFT JOIN public.fields f ON f.id = ar.field_id
  LEFT JOIN public.vehicles v ON v.id = ar.vehicle_id
  LEFT JOIN public._logbook_vehicle_registrations() registration ON registration.vehicle_id = v.id
  LEFT JOIN public.invoices inv ON inv.id = ar.invoice_id
  WHERE ar.applicator_id = p_applicator_id
    AND ar.application_date >= p_start_date
    AND ar.application_date <= p_end_date
  ORDER BY ar.application_date DESC, ar.application_time DESC NULLS LAST;
END;
$function$;

DROP FUNCTION public.get_logbook_by_customer(uuid,date,date);
CREATE OR REPLACE FUNCTION public.get_logbook_by_customer(p_customer_id uuid, p_start_date date, p_end_date date)
 RETURNS TABLE(record_id uuid, record_number text, application_date date, application_time time without time zone, customer_name text, applicator_name text, field_name text, field_legal_description text, total_acres numeric, total_volume numeric, total_volume_unit text, vehicle_name text, vehicle_type text, vehicle_registration text, weather_conditions jsonb, product_data jsonb, invoice_number text, season integer, source_type text, created_at timestamp with time zone, being_corrected boolean)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
BEGIN
  -- KI-119 (Mason, 2026-11-19): admins, and sales reps without Reports hidden, only.
  PERFORM public._require_page_access('reports');
  RETURN QUERY
  SELECT
    ar.id, ar.record_number, ar.application_date, ar.application_time,
    c.farm_name, COALESCE(ar.applicator_name, p.full_name), f.field_name, f.legal_description, -- D1: prefer the completion-time snapshot (N2-7 #106b); profiles is the legacy fallback.
    ar.total_acres, ar.total_volume, ar.total_volume_unit,
    v.vehicle_name, v.vehicle_type, registration.registration,
    ar.weather_conditions, ar.product_data, inv.invoice_number,
    ar.season, ar.source_type, ar.created_at, ar.being_corrected
  FROM public.application_records ar
  LEFT JOIN public.customers c ON c.id = ar.customer_id
  LEFT JOIN public.profiles p ON p.id = ar.applicator_id
  LEFT JOIN public.fields f ON f.id = ar.field_id
  LEFT JOIN public.vehicles v ON v.id = ar.vehicle_id
  LEFT JOIN public._logbook_vehicle_registrations() registration ON registration.vehicle_id = v.id
  LEFT JOIN public.invoices inv ON inv.id = ar.invoice_id
  WHERE ar.customer_id = p_customer_id
    AND ar.application_date >= p_start_date
    AND ar.application_date <= p_end_date
  ORDER BY ar.application_date DESC, ar.application_time DESC NULLS LAST;
END;
$function$;

DROP FUNCTION public.get_logbook_by_field(uuid,date,date);
CREATE OR REPLACE FUNCTION public.get_logbook_by_field(p_field_id uuid, p_start_date date, p_end_date date)
 RETURNS TABLE(record_id uuid, record_number text, application_date date, application_time time without time zone, customer_name text, applicator_name text, field_name text, field_legal_description text, total_acres numeric, total_volume numeric, total_volume_unit text, vehicle_name text, vehicle_type text, vehicle_registration text, weather_conditions jsonb, product_data jsonb, invoice_number text, season integer, source_type text, created_at timestamp with time zone, being_corrected boolean)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
BEGIN
  -- KI-119 (Mason, 2026-11-19): admins, and sales reps without Reports hidden, only.
  PERFORM public._require_page_access('reports');
  RETURN QUERY
  SELECT
    ar.id, ar.record_number, ar.application_date, ar.application_time,
    c.farm_name, COALESCE(ar.applicator_name, p.full_name), f.field_name, f.legal_description, -- D1: prefer the completion-time snapshot (N2-7 #106b); profiles is the legacy fallback.
    ar.total_acres, ar.total_volume, ar.total_volume_unit,
    v.vehicle_name, v.vehicle_type, registration.registration,
    ar.weather_conditions, ar.product_data, inv.invoice_number,
    ar.season, ar.source_type, ar.created_at, ar.being_corrected
  FROM public.application_records ar
  LEFT JOIN public.customers c ON c.id = ar.customer_id
  LEFT JOIN public.profiles p ON p.id = ar.applicator_id
  LEFT JOIN public.fields f ON f.id = ar.field_id
  LEFT JOIN public.vehicles v ON v.id = ar.vehicle_id
  LEFT JOIN public._logbook_vehicle_registrations() registration ON registration.vehicle_id = v.id
  LEFT JOIN public.invoices inv ON inv.id = ar.invoice_id
  WHERE ar.field_id = p_field_id
    AND ar.application_date >= p_start_date
    AND ar.application_date <= p_end_date
  ORDER BY ar.application_date DESC, ar.application_time DESC NULLS LAST;
END;
$function$;

DROP FUNCTION public.get_logbook_faa(date,date);
CREATE OR REPLACE FUNCTION public.get_logbook_faa(p_start_date date, p_end_date date)
 RETURNS TABLE(record_id uuid, record_number text, application_date date, application_time time without time zone, customer_name text, applicator_name text, applicator_license text, faa_certificate text, field_name text, field_legal_description text, field_county text, field_state text, total_acres numeric, total_volume numeric, total_volume_unit text, vehicle_name text, vehicle_registration text, vehicle_category text, weather_conditions jsonb, product_data jsonb, invoice_number text, season integer, created_at timestamp with time zone, being_corrected boolean)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
BEGIN
  -- KI-119 (Mason, 2026-11-19): admins, and sales reps without Reports hidden, only.
  PERFORM public._require_page_access('reports');
  RETURN QUERY
  SELECT
    ar.id, ar.record_number, ar.application_date, ar.application_time,
    c.farm_name, COALESCE(ar.applicator_name, p.full_name), COALESCE(ar.applicator_license_number, p.applicator_license_number), p.faa_certificate_number, -- D1: prefer the completion-time snapshot (N2-7 #106b); profiles is the legacy fallback.
    f.field_name, f.legal_description, f.county, f.state,
    ar.total_acres, ar.total_volume, ar.total_volume_unit,
    v.vehicle_name, registration.registration, v.category,
    ar.weather_conditions, ar.product_data, inv.invoice_number,
    ar.season, ar.created_at, ar.being_corrected
  FROM public.application_records ar
  INNER JOIN public.vehicles v ON v.id = ar.vehicle_id AND v.vehicle_type = 'air'
  LEFT JOIN public._logbook_vehicle_registrations() registration ON registration.vehicle_id = v.id
  LEFT JOIN public.customers c ON c.id = ar.customer_id
  LEFT JOIN public.profiles p ON p.id = ar.applicator_id
  LEFT JOIN public.fields f ON f.id = ar.field_id
  LEFT JOIN public.invoices inv ON inv.id = ar.invoice_id
  WHERE ar.application_date >= p_start_date
    AND ar.application_date <= p_end_date
  ORDER BY ar.application_date DESC, ar.application_time DESC NULLS LAST;
END;
$function$;

DROP FUNCTION public.get_lot_application_trace(text);
CREATE OR REPLACE FUNCTION public.get_lot_application_trace(p_lot_number text)
 RETURNS TABLE(application_record_id uuid, record_number text, product_id uuid, product_name text, lot_number text, quantity_from_lot numeric, unit text, application_date date, customer_id uuid, customer_name text, applicator_id uuid, applicator_name text, field_names text, invoice_id uuid, source_receiving_record_id uuid, being_corrected boolean, lot_cleared boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role required';
  END IF;
  -- 2.5 (Mason, 2026-12-21): the search obeys the Lot Trace page switch, for live and archived records alike.
  IF NOT is_admin() AND EXISTS (SELECT 1 FROM profiles me WHERE me.id = auth.uid() AND 'lot-trace' = ANY (COALESCE(me.denied_pages, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: lot-trace' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    ar.id,
    ar.record_number,
    arl.product_id,
    p.product_name,
    arl.lot_number,
    arl.quantity_from_lot,
    arl.unit,
    ar.application_date,
    ar.customer_id,
    c.farm_name AS customer_name,
    ar.applicator_id,
    COALESCE(ar.applicator_name, pr.full_name) AS applicator_name, -- D1: prefer the completion-time snapshot (N2-7 #106b); profiles is the legacy fallback.
    -- prefer the per-field acres rows; fall back to the legacy single application_records.field_id
    -- so single-field / legacy records (and blend records with no blend_ticket_fields) still answer
    -- "which field received this lot" (Codex P2).
    -- A cleared lot shows the field its record was filed with then, from the archived copy.
    COALESCE(
      CASE WHEN arl.lot_cleared THEN (SELECT string_agg(COALESCE(f3.field_name, o.field_name), ', ' ORDER BY o.sort_order)
         FROM jsonb_to_recordset(arl.old_fields) AS o(field_id uuid, field_name text, sort_order integer) LEFT JOIN fields f3 ON f3.id = o.field_id) END,
      (SELECT string_agg(f.field_name, ', ' ORDER BY arf.sort_order)
         FROM application_record_fields arf
         JOIN fields f ON f.id = arf.field_id
        WHERE NOT arl.lot_cleared AND arf.application_record_id = ar.id),
      (SELECT f2.field_name FROM fields f2 WHERE f2.id = ar.field_id)
    ) AS field_names,
    -- Invoiced status — report "invoiced" ONLY when an ACTIVE invoice still exists.
    --   * Job-sourced records stamp application_records.invoice_id (transfer_job_to_invoice),
    --     but void_invoice flips invoices.status WITHOUT clearing ar.invoice_id — so returning
    --     ar.invoice_id raw would show Invoiced=Yes for a voided/cancelled/soft-deleted invoice
    --     on a recall trace. Filter it through invoices with the active predicate (Codex P2).
    --   * Blend-sourced records never stamp ar.invoice_id (create_invoice_from_blend_ticket
    --     links via invoices.blend_ticket_id), so fall back to the most recent ACTIVE blend
    --     invoice so a billed blend ticket isn't misreported as not-invoiced (Codex P2).
    COALESCE(
      (SELECT i.id FROM invoices i
         WHERE i.id = CASE WHEN cur.id IS NULL THEN ar.invoice_id ELSE cur.invoice_id END
           AND i.status NOT IN ('voided', 'cancelled')
           AND i.deleted_at IS NULL),
      CASE WHEN ar.source_type = 'blend_ticket' THEN (
        SELECT i.id FROM invoices i
        WHERE i.blend_ticket_id = ar.source_id
          AND i.status NOT IN ('voided', 'cancelled')
          AND i.deleted_at IS NULL
        ORDER BY i.created_at DESC
        LIMIT 1
      ) END
    ) AS invoice_id,
    arl.source_receiving_record_id,
    COALESCE(CASE WHEN arl.lot_cleared THEN cur.being_corrected ELSE ar.being_corrected END, false),
    arl.lot_cleared
  FROM (
    SELECT l.application_record_id, l.product_id, l.lot_number, l.quantity_from_lot, l.unit, l.source_receiving_record_id,
           false AS lot_cleared, NULL::jsonb AS old_record, NULL::jsonb AS old_fields
      FROM application_record_lots l
    UNION ALL
    -- Field 2.5: a lot a correction cleared from a pass's record, or that went with a removed pass. A recall search finds
    -- every field and customer the lot was ever filed with (the latest copy of each), marked, unless that pass's record
    -- carries the same lot of the product again for the same field and customer.
    (SELECT DISTINCT ON (h.record->>'job_applied_record_id', x.product_id, h.record->>'field_id', h.record->>'customer_id')
           h.application_record_id, x.product_id, x.lot_number, x.quantity_from_lot, x.unit,
           (SELECT rr.id FROM receiving_records rr WHERE rr.id = x.source_receiving_record_id), true, h.record, h.fields
      FROM application_record_history h
      CROSS JOIN LATERAL jsonb_to_recordset(h.lots) AS x(product_id uuid, lot_number text, quantity_from_lot numeric,
                                                         unit text, source_receiving_record_id uuid)
     WHERE lower(btrim(x.lot_number)) = lower(btrim(p_lot_number))
       AND NOT EXISTS (SELECT 1 FROM application_record_lots l2 JOIN application_records r2 ON r2.id = l2.application_record_id
                        WHERE r2.job_applied_record_id = (h.record->>'job_applied_record_id')::uuid
                          AND r2.field_id IS NOT DISTINCT FROM (h.record->>'field_id')::uuid
                          AND r2.customer_id IS NOT DISTINCT FROM (h.record->>'customer_id')::uuid
                          AND l2.product_id = x.product_id AND lower(btrim(l2.lot_number)) = lower(btrim(x.lot_number)))
     ORDER BY h.record->>'job_applied_record_id', x.product_id, h.record->>'field_id', h.record->>'customer_id',
              h.archived_at DESC, h.id DESC)
  ) arl
  -- A live lot shows its record; a cleared lot shows the record as it was filed with that lot, never the corrected one
  -- (Sol r7 HIGH 1).
  CROSS JOIN LATERAL (
    SELECT r.* FROM application_records r WHERE NOT arl.lot_cleared AND r.id = arl.application_record_id
    UNION ALL
    SELECT (jsonb_populate_record(NULL::application_records, arl.old_record)).* WHERE arl.lot_cleared
  ) ar
  -- For a cleared lot, the pass's record now: only its correction mark and its invoice are read from it.
  LEFT JOIN LATERAL (
    SELECT r.id, r.being_corrected, r.invoice_id FROM application_records r
     WHERE arl.lot_cleared AND r.job_applied_record_id = (arl.old_record->>'job_applied_record_id')::uuid LIMIT 1
  ) cur ON true
  LEFT JOIN products p ON p.id = arl.product_id
  LEFT JOIN customers c ON c.id = ar.customer_id
  LEFT JOIN profiles pr ON pr.id = ar.applicator_id
  WHERE lower(btrim(arl.lot_number)) = lower(btrim(p_lot_number))
  ORDER BY ar.application_date DESC, ar.record_number, p.product_name;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_field_dashboard(p_field_id uuid, p_season integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_season integer;
  v_field jsonb;
  v_summary jsonb;
  v_records jsonb;
  v_activity jsonb;
BEGIN
  -- Office staff only (active admin or sales rep); every other account is refused (row 11.4).
  PERFORM public.require_admin_or_sales_rep();
  v_season := COALESCE(p_season, current_season());

  SELECT jsonb_build_object(
    'id', f.id,
    'customer_id', f.customer_id,
    'field_name', f.field_name,
    'legal_description', f.legal_description,
    'county', f.county,
    'state', f.state,
    'total_acres', f.total_acres,
    'crop_type', f.crop_type,
    'soil_type', f.soil_type,
    'irrigation', f.irrigation,
    'fsa_farm_number', f.fsa_farm_number,
    'fsa_tract_number', f.fsa_tract_number,
    'fsa_field_number', f.fsa_field_number,
    'notes', f.notes,
    'is_active', f.is_active,
    'centroid_geojson', ST_AsGeoJSON(f.centroid)::text,
    'boundary_geojson', ST_AsGeoJSON(f.boundary)::text,
    'created_at', f.created_at,
    'updated_at', f.updated_at,
    'customer_name', c.farm_name,
    'billing_defaults', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', bd.id,
        'customer_id', bd.customer_id,
        'split_pct', bd.split_pct,
        'is_primary', bd.is_primary,
        'notes', bd.notes,
        'price_override_cents', bd.price_override_cents,
        'pricing_note', bd.pricing_note,
        'customer_name', bc.farm_name
      ) ORDER BY bd.is_primary DESC, bc.farm_name)
      FROM field_billing_defaults bd
      JOIN customers bc ON bc.id = bd.customer_id
      WHERE bd.field_id = f.id
    ), '[]'::jsonb)
  ) INTO v_field
  FROM fields f
  LEFT JOIN customers c ON c.id = f.customer_id
  WHERE f.id = p_field_id;

  IF v_field IS NULL THEN
    RAISE EXCEPTION 'Field not found: %', p_field_id;
  END IF;

  SELECT jsonb_build_object(
    'total_applications', count(*)::integer,
    'total_acres_treated', COALESCE(sum(ar.total_acres), 0),
    'distinct_products', COALESCE((
      SELECT count(DISTINCT elem->>'product_name')::integer
      FROM application_records ar2,
           jsonb_array_elements(ar2.product_data) elem
      WHERE ar2.field_id = p_field_id AND ar2.season = v_season
    ), 0),
    'season', v_season
  ) INTO v_summary
  FROM application_records ar
  WHERE ar.field_id = p_field_id AND ar.season = v_season;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', ar.id,
    'record_number', ar.record_number,
    'application_date', ar.application_date,
    'application_time', ar.application_time,
    'total_acres', ar.total_acres,
    'total_volume', ar.total_volume,
    'total_volume_unit', ar.total_volume_unit,
    'product_data', ar.product_data,
    'weather_conditions', ar.weather_conditions,
    'notes', ar.notes,
    'source_type', ar.source_type,
    'source_id', ar.source_id,
    'applicator_name', COALESCE(ar.applicator_name, p.full_name, 'Unknown'), -- D1: prefer the completion-time snapshot (N2-7 #106b); profiles is the legacy fallback.
    'vehicle_name', v.vehicle_name,
    'being_corrected', ar.being_corrected
  ) ORDER BY ar.application_date DESC, ar.application_time DESC), '[]'::jsonb)
  INTO v_records
  FROM application_records ar
  LEFT JOIN profiles p ON p.id = ar.applicator_id
  LEFT JOIN vehicles v ON v.id = ar.vehicle_id
  WHERE ar.field_id = p_field_id AND ar.season = v_season;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', af.id,
    'event_type', af.event_type,
    'description', af.description,
    'performed_by_name', COALESCE(p.full_name, 'System'),
    'created_at', af.created_at
  ) ORDER BY af.created_at DESC), '[]'::jsonb)
  INTO v_activity
  FROM (
    SELECT * FROM activity_feed
    WHERE related_entity_type = 'field' AND related_entity_id = p_field_id
      AND NOT public._activity_row_hidden_from_caller(event_type, related_entity_type)
    ORDER BY created_at DESC
    LIMIT 10
  ) af
  LEFT JOIN profiles p ON p.id = af.performed_by;

  RETURN jsonb_build_object(
    'field', v_field,
    'season_summary', v_summary,
    'application_records', v_records,
    'recent_activity', v_activity
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_field_spray_record(p_job_id uuid, p_field_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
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
      'weather_conditions',ar.weather_conditions,'crew_members',ar.crew_members,'rup_values',ar.rup_values,
      'being_corrected',ar.being_corrected)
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

-- caller-analysis: get_logbook_by_applicator :: re-emitted reader; LogbookReport calls it signed in, and authenticated plus service_role are granted again below; only anon loses it (it never had a use for it)
-- caller-analysis: get_logbook_by_customer :: same as above
-- caller-analysis: get_logbook_by_field :: same as above
-- caller-analysis: get_logbook_faa :: same as above
-- caller-analysis: get_lot_application_trace :: re-emitted reader; lotRpc.traceLot calls it signed in, and authenticated plus service_role are granted again below
REVOKE ALL ON FUNCTION public.get_logbook_by_applicator(uuid,date,date), public.get_logbook_by_customer(uuid,date,date), public.get_logbook_by_field(uuid,date,date), public.get_logbook_faa(date,date), public.get_lot_application_trace(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_logbook_by_applicator(uuid,date,date), public.get_logbook_by_customer(uuid,date,date), public.get_logbook_by_field(uuid,date,date), public.get_logbook_faa(date,date), public.get_lot_application_trace(text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_field_job_usage(uuid), public.field_job_billing_ready(uuid),
  public.decide_field_job_product(uuid,uuid,text,text,numeric,text,text), public.confirm_field_job_zero_price(uuid,uuid,text,text,text),
  public.save_field_job_label_note(uuid,uuid,text,text,text), public.start_field_job_correction(uuid,text,text),
  public.finish_field_job_correction(uuid,uuid,text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_field_job_usage(uuid), public.field_job_billing_ready(uuid),
  public.decide_field_job_product(uuid,uuid,text,text,numeric,text,text), public.confirm_field_job_zero_price(uuid,uuid,text,text,text),
  public.save_field_job_label_note(uuid,uuid,text,text,text), public.start_field_job_correction(uuid,text,text),
  public.finish_field_job_correction(uuid,uuid,text) TO authenticated;
REVOKE ALL ON FUNCTION public.close_field_job(uuid,text), public.end_field_job_unsprayed(uuid,text,text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.close_field_job(uuid,text), public.end_field_job_unsprayed(uuid,text,text) TO authenticated;

DO $postflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
       AND p.proname IN ('_field_work_assert_access','correct_field_load','close_field_job','end_field_job_unsprayed','_field_work_pass_products',
         'get_field_job_usage','field_job_billing_ready','decide_field_job_product','confirm_field_job_zero_price',
         'save_field_job_label_note','start_field_job_correction','finish_field_job_correction','review_field_work_pass','set_application_record_lots')) <> 14 THEN
    RAISE EXCEPTION 'FIELD_25_POSTFLIGHT: a function is missing or overloaded';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c WHERE c.oid IN ('public.field_job_billing_decisions'::regclass,'public.field_job_label_notes'::regclass,
       'public.field_job_corrections'::regclass,'public.application_record_history'::regclass) AND NOT c.relrowsecurity) THEN
    RAISE EXCEPTION 'FIELD_25_POSTFLIGHT: row level security is off on a new table';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.field_job_corrections'::regclass
       AND t.tgname='field_job_corrections_final' AND t.tgenabled='O') THEN
    RAISE EXCEPTION 'FIELD_25_POSTFLIGHT: the finished-correction guard is missing or switched off';
  END IF;
  -- Every private helper this file creates or re-emits: no API role may run it.
  IF EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN unnest(ARRAY['anon','authenticated','service_role']) r(role)
       WHERE p.pronamespace='public'::regnamespace
         AND p.proname IN ('_field_25_append_only','_field_25_correction_final','_field_job_is_invoiced','_field_job_open_correction','_field_job_tank_used',
           '_field_job_usage_detail','_field_job_usage_lines','_field_job_billable','_field_job_label_check','_field_job_flags',
           '_field_job_ready_reasons','_field_work_pass_products','_field_job_lock_tanks','_field_job_close_checks',
           '_field_job_capture_close_prices','_field_job_file_records','_field_work_assert_access','_field_job_office_write',
           '_field_job_correction_result','_field_job_billable_changed','_field_job_field_acres','_application_record_lots_version',
           '_field_job_label_unit','_field_job_label_covers','_field_job_pass_tanks','_field_job_tanks_by_pass')
         AND has_function_privilege(r.role, p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'FIELD_25_POSTFLIGHT: a private helper is executable by an API role';
  END IF;
  -- The public RPCs: signed-in users only.
  IF EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN unnest(ARRAY['anon','service_role']) r(role)
       WHERE p.pronamespace='public'::regnamespace
         AND p.proname IN ('get_field_job_usage','field_job_billing_ready','decide_field_job_product','confirm_field_job_zero_price',
           'save_field_job_label_note','start_field_job_correction','finish_field_job_correction','close_field_job',
           'end_field_job_unsprayed','correct_field_load','review_field_work_pass')
         AND has_function_privilege(r.role, p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'FIELD_25_POSTFLIGHT: a field RPC is executable by anon or service_role';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
         AND p.proname IN ('get_field_job_usage','field_job_billing_ready','decide_field_job_product','confirm_field_job_zero_price',
           'save_field_job_label_note','start_field_job_correction','finish_field_job_correction','close_field_job',
           'end_field_job_unsprayed','correct_field_load')
         AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'FIELD_25_POSTFLIGHT: a signed-in user cannot run a field RPC';
  END IF;
  IF NOT has_function_privilege('authenticated','public.review_field_work_pass(uuid,text,text,integer,text)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)','EXECUTE')
     OR has_function_privilege('anon','public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)','EXECUTE')
     OR to_regprocedure('public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text)') IS NOT NULL
     OR NOT has_function_privilege('authenticated','public.get_application_record_lot_state(uuid)','EXECUTE')
     OR has_function_privilege('anon','public.get_application_record_lot_state(uuid)','EXECUTE')
     OR has_function_privilege('service_role','public.get_application_record_lot_state(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'FIELD_25_POSTFLIGHT: the pass review or lot writer lost or gained a grant';
  END IF;
  -- The readers: signed-in users and the server role as before, never anon; and nobody signed in can write the mark directly.
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['public.get_logbook_by_applicator(uuid,date,date)','public.get_logbook_by_customer(uuid,date,date)','public.get_logbook_by_field(uuid,date,date)','public.get_logbook_faa(date,date)','public.get_lot_application_trace(text)','public.get_field_dashboard(uuid,integer)','public.get_field_spray_record(uuid,uuid)']) f(sig)
       WHERE has_function_privilege('anon', f.sig::regprocedure, 'EXECUTE') OR NOT has_function_privilege('authenticated', f.sig::regprocedure, 'EXECUTE'))
     OR has_table_privilege('authenticated','public.application_records','UPDATE') OR has_table_privilege('anon','public.application_records','SELECT')
     OR has_any_column_privilege('authenticated','public.application_records','UPDATE')
     OR has_any_column_privilege('authenticated','public.application_records','INSERT') THEN
    RAISE EXCEPTION 'FIELD_25_POSTFLIGHT: a spray record reader or the mark has the wrong grants';
  END IF;
  -- The four tables: read only, and only by signed-in users (row security narrows that to the office); the history by nobody.
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['public.field_job_billing_decisions','public.field_job_label_notes',
         'public.field_job_corrections','public.application_record_history']) t(tbl)
       CROSS JOIN unnest(ARRAY['anon','authenticated','service_role']) r(role)
       CROSS JOIN unnest(ARRAY['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) k(priv)
       WHERE has_table_privilege(r.role, t.tbl, k.priv))
     OR has_table_privilege('anon','public.field_job_corrections','SELECT')
     OR EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) r(role)
          WHERE has_any_column_privilege(r.role,'public.application_record_history','SELECT'))
     OR EXISTS (SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
          WHERE c.oid IN ('public.field_job_billing_decisions'::regclass,'public.field_job_label_notes'::regclass,
                  'public.field_job_corrections'::regclass,'public.application_record_history'::regclass)
            AND a.grantee<>c.relowner
            AND NOT (a.grantee='authenticated'::regrole AND a.privilege_type='SELECT' AND c.oid<>'public.application_record_history'::regclass)) THEN
    RAISE EXCEPTION 'FIELD_25_POSTFLIGHT: grants on a new table are wider than designed';
  END IF;
END
$postflight$;
