-- Field job billing, PR 1: the math and the preview. Writes no invoice.
-- Contract: docs/plans/field-application/CONTRACT-field-billing.md (rules R1-R9); expected cents: SCENARIOS.md.
--
--   1. The spray-day price and service rate remember whose they are, and the price which stock unit it is per.
--   2. field_job_billing_choices: the office's prices, service rate and split picks (append-only; no login reads it).
--   3. One calculation (_field_job_invoice_lines) from 2.5's quantities, one price per product, and each payer's share.
--   4. preview_field_job_invoices (read) and choose_field_job_billing (saves one pick).
--   5. The price half of 2.5's ready check now asks the same price question the bill does; its $0 button saves an
--      office price of $0. A $0 confirmed before this file is asked again.
--   6. A retry key is one action for good across prices, rates, splits and quantities, whichever was saved first.
--   7. A correction that only confirms a $0 price, or loses one, shows "Usage changed".
--
-- ROLLBACK: scripts/smoke/field-billing-preview-reverse.sql (puts the six 2.5 bodies back; keeps the picks, which are audit data).
-- actor-binding-check: exempt (no public RPC takes an actor; callers are read from auth.uid())

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE _field_billing_preview_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
BEGIN
  IF (SELECT transaction_id FROM _field_billing_preview_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'FIELD_BILLING_PREFLIGHT: run this file as one transaction';
  END IF;
  IF to_regclass('public.field_job_billing_decisions') IS NULL
     OR to_regprocedure('public._field_job_usage_detail(uuid)') IS NULL
     OR to_regprocedure('public._field_job_tank_used(uuid[])') IS NULL
     OR to_regprocedure('public._field_job_office_write(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_PREFLIGHT: apply 20270502010000 (Field 2.5) first';
  END IF;
  IF to_regprocedure('public._field_split_in_force_20270303(uuid,date)') IS NULL
     OR to_regprocedure('public._is_no_cost_item(uuid)') IS NULL
     OR to_regprocedure('public.field_app_priced_quantity(numeric,text,text,text)') IS NULL
     OR to_regclass('public.field_job_service_rate_snapshots') IS NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_PREFLIGHT: a table or function this file reads is missing';
  END IF;
  IF to_regclass('public.field_job_billing_choices') IS NOT NULL
     OR to_regprocedure('public.preview_field_job_invoices(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_PREFLIGHT: this migration was already applied';
  END IF;
  -- The six 2.5 bodies replaced below must be the reviewed ones.
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_job_usage_lines(uuid)'::regprocedure) IS DISTINCT FROM 'dbff794a454b83d5624769585acf2428'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_job_ready_reasons(uuid)'::regprocedure) IS DISTINCT FROM '33d8d3b5036077bc4185d10e2757f532'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.confirm_field_job_zero_price(uuid,uuid,text,text,text)'::regprocedure) IS DISTINCT FROM '24cbfa01535ac3de6e70826ad92a0009'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.decide_field_job_product(uuid,uuid,text,text,numeric,text,text)'::regprocedure) IS DISTINCT FROM '3704ae3fd9e25a0c21e7b56a33c429bf'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_job_billable(uuid)'::regprocedure) IS DISTINCT FROM 'b87cc8348e53523133b3c8057492afed'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_job_billable_changed(jsonb,jsonb,jsonb,jsonb)'::regprocedure) IS DISTINCT FROM 'a7578d6c81f4afb0f2cc57dbbad92e98' THEN
    RAISE EXCEPTION 'FIELD_BILLING_PREFLIGHT: a replaced 2.5 function is not the reviewed body';
  END IF;
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
       AND p.proname IN ('_field_job_usage_lines','_field_job_ready_reasons','confirm_field_job_zero_price','decide_field_job_product',
         '_field_job_billable','_field_job_billable_changed')) <> 6 THEN
    RAISE EXCEPTION 'FIELD_BILLING_PREFLIGHT: overload drift on a replaced function';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------------------------------------------
-- 1. The stock unit a spray-day price was stored in, and the job's customer it was read for.
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE public.field_job_price_snapshots ADD COLUMN price_unit text;
COMMENT ON COLUMN public.field_job_price_snapshots.price_unit IS
  'The product''s stock unit when this price was first stored. Billing stops while the product''s stock unit differs (R2).';
-- An earlier price takes the unit the job's own first tank of it was recorded in, else today's.
UPDATE public.field_job_price_snapshots s SET price_unit = COALESCE((SELECT i.stock_unit FROM public.field_load_jobs lj JOIN public.field_load_inputs i ON i.load_id = lj.load_id
    WHERE lj.job_id = s.job_id AND i.product_id = s.product_id AND i.stock_unit IS NOT NULL ORDER BY i.created_at, i.id LIMIT 1), p.inventory_unit)
  FROM public.products p WHERE p.id = s.product_id;
ALTER TABLE public.field_job_price_snapshots ADD COLUMN customer_id uuid REFERENCES public.customers(id) ON DELETE RESTRICT;
ALTER TABLE public.field_job_service_rate_snapshots ADD COLUMN customer_id uuid REFERENCES public.customers(id) ON DELETE RESTRICT;
COMMENT ON COLUMN public.field_job_price_snapshots.customer_id IS
  'The job''s customer whose price tier this is; NULL when not known. Billing asks for a price when it is not the job''s customer.';
COMMENT ON COLUMN public.field_job_service_rate_snapshots.customer_id IS
  'The job''s customer whose rate this is; NULL when not known. Billing asks for a rate when it is not the job''s customer.';
-- A price stored before this column existed keeps no customer: whose tier it was is not known, so billing asks.

-- One place fills it, whichever writer stores the price. The first unit stays when a correction re-reads the price for
-- another day: the job's tank amounts are in that unit, so a later unit must stay visible as a change. The first customer
-- stays too, because a correction re-reads the price at that customer's tier.
-- INSERT: the job's customer now. Every writer that stores a price for the first time reads that customer's tier in the same
-- statement or transaction, also during a correction: _field_work_capture_prices, _field_work_capture_load_add,
-- save_field_work_pass and _field_job_capture_close_prices (both of its INSERTs). None inserts at an earlier customer's tier.
-- UPDATE: only _field_job_capture_close_prices re-reads a price. For a sprayed product first stored during the open
-- correction it uses the tier the job was already priced at (2.5), so the price then names that earlier price's customer,
-- also when that is not known (a price stored before this file) and when both customers are on one tier. Proof case 8f.
CREATE FUNCTION public._field_job_price_snapshot_unit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_earlier record;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.product_id = OLD.product_id AND OLD.price_unit IS NOT NULL THEN
    NEW.price_unit := OLD.price_unit;
    NEW.customer_id := OLD.customer_id;
    SELECT s.customer_id, s.customer_tier INTO v_earlier FROM public.field_job_corrections c
      JOIN public.field_job_price_snapshots s ON s.job_id = c.job_id AND s.product_id = ANY (c.priced_products_before)
     WHERE c.job_id = NEW.job_id AND c.closed_at IS NULL AND NEW.product_id <> ALL (c.priced_products_before)
     ORDER BY s.created_at, s.product_id LIMIT 1;
    IF FOUND AND v_earlier.customer_tier IS NOT DISTINCT FROM NEW.customer_tier THEN NEW.customer_id := v_earlier.customer_id; END IF;
  ELSE
    SELECT p.inventory_unit INTO NEW.price_unit FROM public.products p WHERE p.id = NEW.product_id;
    SELECT j.customer_id INTO NEW.customer_id FROM public.jobs j WHERE j.id = NEW.job_id;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_job_price_snapshot_unit() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER field_job_price_snapshots_unit BEFORE INSERT OR UPDATE ON public.field_job_price_snapshots
  FOR EACH ROW EXECUTE FUNCTION public._field_job_price_snapshot_unit();

CREATE FUNCTION public._field_job_rate_snapshot_customer()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  SELECT j.customer_id INTO NEW.customer_id FROM public.jobs j WHERE j.id = NEW.job_id;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_job_rate_snapshot_customer() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER field_job_service_rate_snapshots_customer BEFORE INSERT ON public.field_job_service_rate_snapshots
  FOR EACH ROW EXECUTE FUNCTION public._field_job_rate_snapshot_customer();

-- ---------------------------------------------------------------------------------------------------------------
-- 2. The office's picks. Append-only; the latest row per job, kind and target counts. No login reads or writes it:
--    everything goes through the functions below, which check job access.
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE public.field_job_billing_choices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('price','service_rate','split')),
  product_id uuid REFERENCES public.products(id) ON DELETE RESTRICT,
  field_id uuid REFERENCES public.fields(id) ON DELETE RESTRICT,
  choice text NOT NULL CHECK (choice IN ('amount','job_split','auto')),
  value_cents bigint CHECK (value_cents >= 0),
  source text CHECK (source IN ('job','quote','spray_day','typed')),
  source_quote_number text,
  -- What the pick was made against; when one of these no longer matches, the pick lapses and the preview says so.
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  price_day date,
  stock_unit text,
  service_id uuid REFERENCES public.application_services(id) ON DELETE RESTRICT,
  split_basis text,
  -- The billed quantity a $0 price was confirmed for; at any other quantity the job asks again, as in 2.5.
  quantity numeric,
  reason text,
  decided_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  idempotency_key text NOT NULL CHECK (btrim(idempotency_key) <> ''),
  request_fingerprint text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- One key is one action by one person, for good, as the shared receipts are.
  UNIQUE (idempotency_key),
  CONSTRAINT field_job_billing_choices_target CHECK (
    (kind = 'price' AND product_id IS NOT NULL AND field_id IS NULL)
    OR (kind = 'service_rate' AND product_id IS NULL AND field_id IS NULL)
    OR (kind = 'split' AND product_id IS NULL AND field_id IS NOT NULL)),
  CONSTRAINT field_job_billing_choices_value CHECK (
    (choice = 'auto' AND value_cents IS NULL AND source IS NULL)
    OR (choice = 'amount' AND kind <> 'split' AND value_cents IS NOT NULL AND source IS NOT NULL)
    OR (choice = 'job_split' AND kind = 'split' AND value_cents IS NULL AND source IS NULL AND split_basis IS NOT NULL)),
  -- A typed amount, and any amount of $0, says why. A CHECK lets NULL through, so a missing reason is tested by name.
  CONSTRAINT field_job_billing_choices_reason CHECK (
    choice <> 'amount' OR (source <> 'typed' AND value_cents > 0) OR (reason IS NOT NULL AND reason ~ '[[:alnum:]]')),
  CONSTRAINT field_job_billing_choices_reason_length CHECK (char_length(reason) <= 500)
);
CREATE INDEX field_job_billing_choices_latest_idx ON public.field_job_billing_choices(job_id, kind, decided_at DESC, id DESC);
CREATE INDEX field_job_billing_choices_product_idx ON public.field_job_billing_choices(product_id) WHERE product_id IS NOT NULL;
CREATE INDEX field_job_billing_choices_field_idx ON public.field_job_billing_choices(field_id) WHERE field_id IS NOT NULL;
CREATE INDEX field_job_billing_choices_customer_idx ON public.field_job_billing_choices(customer_id);
CREATE INDEX field_job_billing_choices_service_idx ON public.field_job_billing_choices(service_id) WHERE service_id IS NOT NULL;
COMMENT ON TABLE public.field_job_billing_choices IS
  'Office billing picks for a field job: a price or service rate in cents per stock unit or acre, the job''s own split for a field, or back to automatic. Latest row counts. Read and written only through preview_field_job_invoices and choose_field_job_billing.';

ALTER TABLE public.field_job_billing_choices ENABLE ROW LEVEL SECURITY;
-- No API role has any grant on this table; this policy is what would apply if a later change ever granted SELECT.
CREATE POLICY field_job_billing_choices_admin_select ON public.field_job_billing_choices
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active AND p.role = 'admin'));
REVOKE ALL ON TABLE public.field_job_billing_choices FROM PUBLIC, anon, authenticated, service_role;
-- Default privileges also give new tables to other roles (a reporting login on production): take those back too.
DO $strip_grants$
DECLARE v_role regrole;
BEGIN
  FOR v_role IN SELECT DISTINCT a.grantee::regrole FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'public.field_job_billing_choices'::regclass AND a.grantee <> c.relowner AND a.grantee <> 0
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.field_job_billing_choices FROM %s', v_role);
  END LOOP;
END
$strip_grants$;
CREATE TRIGGER set_field_job_billing_choices_updated_at BEFORE UPDATE ON public.field_job_billing_choices
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
CREATE TRIGGER field_job_billing_choices_append_only BEFORE UPDATE OR DELETE ON public.field_job_billing_choices
  FOR EACH ROW EXECUTE FUNCTION public._field_25_append_only();

-- ---------------------------------------------------------------------------------------------------------------
-- 3a. Prices (R2, R8, R9).
-- ---------------------------------------------------------------------------------------------------------------

-- The first day the job was sprayed (kept passes only).
CREATE FUNCTION public._field_job_first_spray_day(p_job_id uuid)
RETURNS date LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT min(COALESCE(r.spray_date, r.application_date))
    FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
   WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
$function$;
REVOKE ALL ON FUNCTION public._field_job_first_spray_day(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Products in the tanks this job sprayed (and in what was carried into them) whose recorded amount is in a stock unit that is
-- not the product's stock unit now: that amount cannot be read in today's unit.
CREATE FUNCTION public._field_job_tank_unit_changed(p_job_id uuid)
RETURNS TABLE(product_id uuid, customer_supplied boolean) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH RECURSIVE chain(load_id, depth) AS (
    SELECT DISTINCT s.load_id, 0
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
      JOIN public.job_applied_record_segments s ON s.record_field_id = f.id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0 AND s.applied_acres > 0
    UNION
    SELECT l.carried_in_from_load_id, chain.depth + 1 FROM chain JOIN public.field_loads l ON l.id = chain.load_id
     WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons > 0 AND chain.depth < 100
  )
  SELECT DISTINCT i.product_id, COALESCE(i.source_customer_supplied, false)
    FROM chain JOIN public.field_loads l ON l.id = chain.load_id
    JOIN public.field_load_inputs i ON i.revision_id = l.current_revision_id AND i.stock_amount > 0
    JOIN public.products p ON p.id = i.product_id
   WHERE lower(btrim(i.stock_unit)) IS DISTINCT FROM lower(btrim(p.inventory_unit))
$function$;
REVOKE ALL ON FUNCTION public._field_job_tank_unit_changed(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- A price per any unit as whole cents per stock unit; NULL when it is not above zero, its unit cannot be converted, or it
-- comes to a fraction of a cent per stock unit (rounding that would change the bill, so the office sets the price), or it
-- is above the most the office can type.
-- Units are read exactly as today's job transfer reads them (_job_transfer_line_price_20270207), without its cost rule:
-- a price in a unit nobody can convert must reach the office as a question, not stop the preview.
CREATE FUNCTION public._field_job_stock_price(p_product_id uuid, p_price_cents numeric, p_unit text)
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT round(p_price_cents / q.per_one)::bigint
    FROM (SELECT CASE WHEN lower(u.unit) = lower(u.sold) THEN 1
                      ELSE public.field_app_priced_quantity(1, u.unit, u.sold, u.form) END AS per_one
            FROM (SELECT NULLIF(btrim(p.inventory_unit), '') AS sold, p.product_form::text AS form,
                         CASE WHEN public.normalize_rate_unit(p_unit) = 'oz' AND lower(btrim(p_unit)) ~ '^(fl|fluid)' THEN 'fl oz'
                              ELSE COALESCE(public.normalize_rate_unit(p_unit), btrim(p_unit)) END AS unit
                    FROM public.products p
                   WHERE p.id = p_product_id AND NULLIF(btrim(p_unit), '') IS NOT NULL
                     AND position('/' IN public.unit_fold_invisible(p_unit)) = 0
                     AND lower(public.unit_fold_invisible(p_unit)) !~ '\mper\M') u) q
   WHERE p_price_cents > 0 AND q.per_one > 0 AND round(p_price_cents / q.per_one) BETWEEN 1 AND 9999999999
     AND abs(p_price_cents / q.per_one - round(p_price_cents / q.per_one)) < 0.000001
$function$;
REVOKE ALL ON FUNCTION public._field_job_stock_price(uuid,numeric,text) FROM PUBLIC, anon, authenticated, service_role;

-- Every price the office can see for each CRX product the job used: its job lines, the job customer's quotes, and the
-- stored spray-day list price, unless the job's customer was changed since it was stored. price_cents is per stock unit;
-- NULL when blank, $0, not convertible to whole cents, or on a quote line whose two saved units disagree. listed_cents is the amount as written, but NULL for a job line at $0:
-- the job screen saves a blank price as $0, so nobody is known to have set it, and it is never saved as the job's price.
-- A quote counts, sent or not, unless it is deleted, declined or cancelled, was written after the product's price day,
-- or had expired by it. quote_was_sent: it was sent at some time, perhaps at an earlier price. The product's price day is the day its stored price is for: the job's
-- first spray day for a product on the job (Mason 2026-12-06, one price: first spray day), else the first day it was used.
CREATE FUNCTION public._field_job_price_options(p_job_id uuid)
RETURNS TABLE(product_id uuid, source text, quote_id uuid, quote_number text, quote_was_sent boolean, listed_cents numeric,
  listed_unit text, price_cents bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH prod AS (
    SELECT d.product_id, COALESCE(sn.captured_on, public._field_job_first_spray_day(p_job_id)) AS price_day,
           CASE WHEN sn.customer_id = (SELECT j.customer_id FROM public.jobs j WHERE j.id = p_job_id) THEN sn.unit_price_cents END AS unit_price_cents,
           sn.price_unit, p.inventory_unit, p.product_form::text AS form, p.unit_size
      FROM (SELECT DISTINCT x.product_id FROM public._field_job_usage_detail(p_job_id) x WHERE NOT x.customer_supplied) d
      JOIN public.products p ON p.id = d.product_id
      LEFT JOIN public.field_job_price_snapshots sn ON sn.job_id = p_job_id AND sn.product_id = d.product_id
  )
  SELECT DISTINCT pr.product_id, 'job', NULL::uuid, NULL::text, NULL::boolean, NULLIF(jc.price_per_unit_cents, 0)::numeric, jc.unit,
         public._field_job_stock_price(pr.product_id, jc.price_per_unit_cents, jc.unit)
    FROM prod pr JOIN public.job_chemicals jc ON jc.job_id = p_job_id AND jc.product_id = pr.product_id
     AND NOT COALESCE(jc.customer_supplied, false)
  UNION ALL
  SELECT DISTINCT pr.product_id, 'quote', q.id, q.quote_number, q.sent_at IS NOT NULL, qi.price_per_unit * 100,
         CASE WHEN qu.agrees THEN qu.unit ELSE qu.unit||' or '||btrim(qi.price_unit) END, CASE WHEN qu.agrees THEN qu.cents END
    FROM prod pr JOIN public.quote_items qi ON qi.product_id = pr.product_id
    JOIN public.quotes q ON q.id = qi.quote_id
    JOIN public.jobs j ON j.id = p_job_id AND j.customer_id = q.customer_id
    -- The unit a saved quote line's price is per, read as the quote screen reads it (savedPriceUnit, src/lib/quoteCalc.ts).
    -- The line's own price unit must come to the same stock price. When it does not, either one can be the old label: a unit saved
    -- wrong before #3582, or a line re-priced after the product's stock unit changed. Then no price is offered and the office is asked.
    CROSS JOIN LATERAL (SELECT u.unit, u.cents, (NULLIF(btrim(qi.price_unit), '') IS NULL
        OR public._field_job_stock_price(pr.product_id, qi.price_per_unit * 100, qi.price_unit) IS NOT DISTINCT FROM u.cents) AS agrees
      FROM (SELECT n.unit, public._field_job_stock_price(pr.product_id, qi.price_per_unit * 100, n.unit) AS cents
              FROM (SELECT COALESCE(NULLIF(btrim(qi.unit_size), ''), NULLIF(btrim(pr.inventory_unit), ''),
                CASE WHEN pr.form NOT IN ('seed','each') THEN NULLIF(btrim(pr.unit_size), '') END, qi.price_unit) AS unit) n) u) qu
   WHERE q.deleted_at IS NULL AND q.status NOT IN ('declined','cancelled')
     AND (q.created_at AT TIME ZONE 'America/Chicago')::date <= pr.price_day
     AND COALESCE(GREATEST(q.expires_at, q.chosen_expiry_date), pr.price_day) >= pr.price_day
  UNION ALL
  SELECT pr.product_id, 'spray_day', NULL, NULL, NULL, pr.unit_price_cents, pr.price_unit, pr.unit_price_cents
    FROM prod pr WHERE pr.unit_price_cents > 0
$function$;
REVOKE ALL ON FUNCTION public._field_job_price_options(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 2.5's quantity half, unchanged but for the decision's unit: planned, actual, the 5% flag, the latest decision and the billed
-- quantity. On its own, so the price question (below) can ask what quantity a $0 price was given for.
-- A quantity decided in another stock unit is no longer current.
CREATE FUNCTION public._field_job_billed_quantities(p_job_id uuid)
RETURNS TABLE(product_id uuid, cs boolean, planned numeric, actual numeric, flagged boolean, dec_id uuid, choice text, dec_qty numeric,
  dec_reason text, dec_by uuid, dec_at timestamptz, is_current boolean, billable numeric)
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
           (dec.id IS NOT NULL AND dec.planned_basis IS NOT DISTINCT FROM f.planned AND dec.actual_basis IS NOT DISTINCT FROM f.actual
             AND lower(btrim(dec.unit)) IS NOT DISTINCT FROM lower(btrim(p.inventory_unit))) AS current
      FROM f JOIN public.products p ON p.id = f.product_id LEFT JOIN dec ON dec.product_id = f.product_id AND NOT f.cs
  ), billed AS (
    SELECT l.*, CASE WHEN l.cs THEN 0 WHEN NOT l.flagged THEN l.planned WHEN l.current THEN l.dec_qty END AS billable
      FROM lines l
  )
  SELECT l.product_id, l.cs, l.planned, l.actual, l.flagged, l.dec_id, l.choice, l.dec_qty, l.dec_reason, l.dec_by, l.dec_at, l.current, l.billable
    FROM billed l
$function$;
REVOKE ALL ON FUNCTION public._field_job_billed_quantities(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- One price per CRX product on the job (R2). status: 'ok' (price_cents is the price); 'pick_needed' (pick_why says why);
-- 'no_price' (nothing above $0 anywhere); 'unit_changed' (the stock unit is not the one it was sprayed or priced in).
-- Job lines at two prices include a blank or $0 line beside a priced one. An office price counts until the job's customer,
-- the product's price day or its stock unit changes; a $0 price also until the billed quantity does. A lapsed $0 on a product
-- that has a price asks again (free_lapsed): what was given free never stays free, or turns into a charge, unseen.
-- cost_cents is today's catalog cost, NULL when missing or not whole cents (R9); it never leaves these private functions except to an admin, and neither does no_cost: a rep may see a $0 price, never
-- the product's no-cost mark (Mason, 2026-12-21), so such a line has only the source of a saved pick, and a $0 or automatic pick
-- on it saves like any other (choose_field_job_billing).
CREATE FUNCTION public._field_job_prices(p_job_id uuid)
RETURNS TABLE(product_id uuid, status text, price_cents bigint, source text, source_quote_number text, pick_why text[],
  no_cost boolean, price_day date, stock_unit text, pick_id uuid, pick_reason text, picked_by uuid, picked_at timestamptz,
  pick_lapsed boolean, cost_cents bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH o AS MATERIALIZED (SELECT * FROM public._field_job_price_options(p_job_id)
  ), prod AS (
    SELECT d.product_id, p.inventory_unit, p.current_cost, public._is_no_cost_item(p.id) AS no_cost,
           COALESCE(sn.captured_on, public._field_job_first_spray_day(p_job_id)) AS price_day,
           (sn.id IS NOT NULL AND lower(btrim(sn.price_unit)) IS DISTINCT FROM lower(btrim(p.inventory_unit)))
             OR EXISTS (SELECT 1 FROM public._field_job_tank_unit_changed(p_job_id) t WHERE t.product_id = p.id AND NOT t.customer_supplied) AS unit_changed,
           (sn.id IS NOT NULL AND sn.customer_id IS DISTINCT FROM (SELECT j.customer_id FROM public.jobs j WHERE j.id = p_job_id)) AS customer_changed,
           COALESCE(sn.unit_price_cents > 0, false) AS stored_priced
      FROM (SELECT DISTINCT x.product_id FROM public._field_job_usage_detail(p_job_id) x WHERE NOT x.customer_supplied) d
      JOIN public.products p ON p.id = d.product_id
      LEFT JOIN public.field_job_price_snapshots sn ON sn.job_id = p_job_id AND sn.product_id = d.product_id
  ), job AS (
    SELECT o.product_id, max(o.price_cents) AS price_cents, bool_or(o.listed_cents > 0) AS priced,
           bool_or(o.listed_cents > 0 AND o.price_cents IS NULL) AS unconvertible, count(DISTINCT COALESCE(o.price_cents, 0)) > 1 AS two_prices
      FROM o WHERE o.source = 'job' GROUP BY o.product_id
  ), auto AS (
    SELECT p.*, COALESCE(jb.priced AND jb.unconvertible, false) AS unconvertible, COALESCE(jb.priced AND jb.two_prices, false) AS two_prices,
           CASE WHEN jb.priced THEN jb.price_cents ELSE sp.price_cents END AS auto_cents,
           CASE WHEN jb.priced THEN 'job' WHEN sp.price_cents IS NOT NULL THEN 'spray_day' END AS auto_source
      FROM prod p LEFT JOIN job jb ON jb.product_id = p.product_id
      LEFT JOIN o sp ON sp.product_id = p.product_id AND sp.source = 'spray_day'
  ), pick AS (
    SELECT DISTINCT ON (c.product_id) c.* FROM public.field_job_billing_choices c
     WHERE c.job_id = p_job_id AND c.kind = 'price' ORDER BY c.product_id, c.decided_at DESC, c.id DESC
  ), x AS (
    SELECT a.*, k.id AS k_id, k.value_cents, k.source AS k_source, k.source_quote_number AS k_quote, k.reason AS k_reason,
           k.decided_by AS k_by, k.decided_at AS k_at, k.choice = 'amount' AS k_amount,
           (k.choice = 'amount' AND k.customer_id = j.customer_id AND k.price_day IS NOT DISTINCT FROM a.price_day
             AND lower(btrim(k.stock_unit)) IS NOT DISTINCT FROM lower(btrim(a.inventory_unit))
             -- While the quantity itself waits for a decision, the $0 waits with it.
             AND (k.value_cents > 0 OR b.billable IS NULL OR k.quantity IS NOT DISTINCT FROM b.billable)) AS k_current,
           array_remove(ARRAY[
             CASE WHEN a.unconvertible THEN 'job_unit' END,
             CASE WHEN a.two_prices THEN 'two_job_prices' END,
             -- The job screen's price was set for the first customer too, so it asks as well (R2).
             CASE WHEN a.customer_changed AND (a.stored_priced OR a.auto_source IS NOT NULL) THEN 'customer_changed' END,
             -- A quote price that does not come to whole cents is a different price too, also when the job has none.
             CASE WHEN EXISTS (SELECT 1 FROM o WHERE o.product_id = a.product_id AND o.source = 'quote'
                                AND (o.price_cents IS DISTINCT FROM a.auto_cents OR (o.price_cents IS NULL AND o.listed_cents > 0))) THEN 'quote' END], NULL) AS why
      FROM auto a JOIN public.jobs j ON j.id = p_job_id LEFT JOIN pick k ON k.product_id = a.product_id
      LEFT JOIN public._field_job_billed_quantities(p_job_id) b ON b.product_id = a.product_id AND NOT b.cs
  ), y AS (
    SELECT z.*, CASE WHEN z.unit_changed THEN 'unit_changed' WHEN z.no_cost OR z.k_current THEN 'ok'
                     WHEN cardinality(z.whys) > 0 THEN 'pick_needed' WHEN z.auto_cents > 0 THEN 'ok' ELSE 'no_price' END AS st
      FROM (SELECT x.*, x.why || CASE WHEN x.auto_cents > 0 AND x.k_amount AND x.value_cents = 0 AND NOT x.k_current THEN ARRAY['free_lapsed'] ELSE '{}'::text[] END AS whys FROM x) z
  )
  SELECT y.product_id, y.st,
         CASE WHEN y.st <> 'ok' THEN NULL WHEN y.no_cost THEN 0 WHEN y.k_current THEN y.value_cents ELSE y.auto_cents END,
         CASE WHEN y.st <> 'ok' THEN NULL WHEN y.k_current THEN y.k_source WHEN NOT y.no_cost THEN y.auto_source END,
         CASE WHEN y.st = 'ok' AND y.k_current THEN y.k_quote END,
         CASE WHEN y.no_cost THEN '{}'::text[] ELSE y.whys END, y.no_cost, y.price_day, y.inventory_unit,
         CASE WHEN y.k_current THEN y.k_id END, CASE WHEN y.k_current THEN y.k_reason END,
         CASE WHEN y.k_current THEN y.k_by END, CASE WHEN y.k_current THEN y.k_at END,
         COALESCE(y.k_amount AND NOT y.k_current, false),
         CASE WHEN y.current_cost::text NOT IN ('NaN','Infinity','-Infinity') AND y.current_cost = round(y.current_cost, 2)
               AND (y.current_cost > 0 OR (y.current_cost = 0 AND y.no_cost)) THEN (y.current_cost * 100)::bigint END
    FROM y
$function$;
REVOKE ALL ON FUNCTION public._field_job_prices(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The service (R3): sprayed acres x the rate stored on the first spray day, or the office's rate. No line when the job
-- has no service or its copied flag says the service does not bill the customer. An office rate counts until the job's
-- customer or service changes; rates are per season, so a corrected first spray day keeps it (R3).
CREATE FUNCTION public._field_job_service_rate(p_job_id uuid)
RETURNS TABLE(service_id uuid, service_name text, billed boolean, acres numeric, first_spray_day date, stored_cents bigint,
  rate_cents bigint, source text, pick_id uuid, pick_reason text, picked_by uuid, picked_at timestamptz, pick_lapsed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH k AS (
    SELECT c.* FROM public.field_job_billing_choices c WHERE c.job_id = p_job_id AND c.kind = 'service_rate'
     ORDER BY c.decided_at DESC, c.id DESC LIMIT 1
  ), x AS (
    SELECT j.application_service_id AS service_id, s.name, j.application_service_id IS NOT NULL
             AND COALESCE(j.application_service_bills_customer, true) AS billed,
           COALESCE((SELECT sum(f.applied_acres) FROM public.job_applied_records r
              JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
             WHERE r.job_id = j.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0), 0) AS acres,
           d.day, CASE WHEN sn.customer_id = j.customer_id THEN NULLIF(sn.rate_per_acre_cents, 0) END AS stored,
           COALESCE(k.choice = 'amount', false) AS k_amount,
           COALESCE(k.choice = 'amount' AND k.customer_id = j.customer_id AND k.service_id IS NOT DISTINCT FROM j.application_service_id, false) AS k_current,
           k.id AS k_id, k.value_cents, k.source AS k_source, k.reason AS k_reason, k.decided_by AS k_by, k.decided_at AS k_at
      FROM public.jobs j CROSS JOIN LATERAL (SELECT public._field_job_first_spray_day(j.id) AS day) d
      LEFT JOIN public.application_services s ON s.id = j.application_service_id
      LEFT JOIN public.field_job_service_rate_snapshots sn ON sn.job_id = j.id AND sn.service_id = j.application_service_id
      LEFT JOIN k ON true
     WHERE j.id = p_job_id
  )
  SELECT x.service_id, x.name, x.billed, x.acres, x.day, x.stored,
         CASE WHEN NOT x.billed THEN NULL WHEN x.k_current THEN x.value_cents ELSE x.stored END,
         CASE WHEN NOT x.billed THEN NULL WHEN x.k_current THEN x.k_source WHEN x.stored IS NOT NULL THEN 'spray_day' END,
         CASE WHEN x.k_current THEN x.k_id END, CASE WHEN x.k_current THEN x.k_reason END, CASE WHEN x.k_current THEN x.k_by END,
         CASE WHEN x.k_current THEN x.k_at END, x.billed AND x.k_amount AND NOT x.k_current
    FROM x
$function$;
REVOKE ALL ON FUNCTION public._field_job_service_rate(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 3b. Who pays (R5, R6). Shares are fractions of 1 carried at 40 decimals, scaled so each field's shares total 1.
-- ---------------------------------------------------------------------------------------------------------------

-- Field Setup's answer for every kept pass on every field: the split in force that day, else the grower an extra field was
-- added under, else the field's owner.
CREATE FUNCTION public._field_job_setup_payers(p_job_id uuid)
RETURNS TABLE(record_field_id uuid, field_id uuid, spray_day date, acres numeric, customer_id uuid, product_share numeric,
  application_share numeric, source text, version_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH rf AS (
    SELECT f.id, f.field_id, f.applied_acres AS acres, COALESCE(r.spray_date, r.application_date) AS day,
           CASE WHEN f.extra_field THEN f.extra_added_under_customer_id END AS added_under,
           CASE WHEN f.field_id IS NOT NULL
                THEN public._field_split_in_force_20270303(f.field_id, COALESCE(r.spray_date, r.application_date)) END AS version_id
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
  ), t AS (
    SELECT rf.*, (SELECT sum(p.product_share_micro_pct) FROM public.field_billing_split_payers p WHERE p.version_id = rf.version_id) AS product_total,
           (SELECT sum(p.application_share_micro_pct) FROM public.field_billing_split_payers p WHERE p.version_id = rf.version_id) AS application_total
      FROM rf
  )
  SELECT t.id, t.field_id, t.day, t.acres, p.customer_id,
         CASE WHEN t.product_total > 0 THEN p.product_share_micro_pct::numeric(60,40) / t.product_total ELSE 0 END,
         CASE WHEN t.application_total > 0 THEN p.application_share_micro_pct::numeric(60,40) / t.application_total ELSE 0 END,
         'field_setup', t.version_id
    FROM t JOIN public.field_billing_split_payers p ON p.version_id = t.version_id
   WHERE p.product_share_micro_pct > 0 OR p.application_share_micro_pct > 0
  UNION ALL
  SELECT t.id, t.field_id, t.day, t.acres, COALESCE(t.added_under, fl.customer_id), 1, 1,
         CASE WHEN t.added_under IS NOT NULL THEN 'added_under' ELSE 'field_owner' END, NULL
    FROM t LEFT JOIN public.fields fl ON fl.id = t.field_id
   WHERE t.product_total IS NULL AND COALESCE(t.added_under, fl.customer_id) IS NOT NULL
$function$;
REVOKE ALL ON FUNCTION public._field_job_setup_payers(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Per sprayed field that has a split saved on the job: whether it can be used (totals 100%, as save_job checks it),
-- whether it differs from Field Setup on any spray day (other payers, or more than 0.01 percentage points), and the
-- office's pick. A pick counts until the job's customer or the chosen split changes.
CREATE FUNCTION public._field_job_split_picks(p_job_id uuid)
RETURNS TABLE(field_id uuid, basis text, usable boolean, differs boolean, picked boolean, pick_id uuid, pick_reason text,
  picked_by uuid, picked_at timestamptz, pick_lapsed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH setup AS MATERIALIZED (SELECT * FROM public._field_job_setup_payers(p_job_id)
  ), passes AS (
    SELECT DISTINCT f.id AS record_field_id, f.field_id
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0 AND f.field_id IS NOT NULL
  ), js AS (
    SELECT s.field_id, s.customer_id, s.split_pct, sum(s.split_pct) OVER (PARTITION BY s.field_id) AS total
      FROM public.job_field_shares s WHERE s.job_id = p_job_id AND s.field_id IN (SELECT p.field_id FROM passes p)
  ), f AS (
    SELECT js.field_id, string_agg(js.customer_id::text || ':' || trim_scale(js.split_pct)::text, ',' ORDER BY js.customer_id) AS basis,
           round(max(js.total), 2) = 100 AS usable
      FROM js GROUP BY js.field_id
  ), diff AS (
    SELECT DISTINCT p.field_id
      FROM passes p CROSS JOIN LATERAL (
        SELECT 1 FROM (SELECT s.customer_id, s.product_share, s.application_share FROM setup s WHERE s.record_field_id = p.record_field_id) s
          FULL JOIN (SELECT js.customer_id, js.split_pct::numeric(60,40) / js.total AS share FROM js WHERE js.field_id = p.field_id) k
            ON k.customer_id = s.customer_id
         WHERE s.customer_id IS NULL OR k.customer_id IS NULL
            OR abs(s.product_share - k.share) > 0.0001 OR abs(s.application_share - k.share) > 0.0001) d
     WHERE p.field_id IN (SELECT f.field_id FROM f)
  ), pick AS (
    SELECT DISTINCT ON (c.field_id) c.* FROM public.field_job_billing_choices c
     WHERE c.job_id = p_job_id AND c.kind = 'split' ORDER BY c.field_id, c.decided_at DESC, c.id DESC
  ), x AS (
    SELECT COALESCE(f.field_id, k.field_id) AS field_id, f.basis, COALESCE(f.usable, false) AS usable, d.field_id IS NOT NULL AS differs,
           k.choice = 'job_split' AS k_job, k.id, k.reason, k.decided_by, k.decided_at,
           COALESCE(k.choice = 'job_split' AND f.usable AND k.split_basis = f.basis AND k.customer_id = j.customer_id, false) AS picked
      FROM f FULL JOIN (SELECT * FROM pick WHERE pick.field_id IN (SELECT p.field_id FROM passes p)) k ON k.field_id = f.field_id
      LEFT JOIN diff d ON d.field_id = f.field_id JOIN public.jobs j ON j.id = p_job_id
  )
  SELECT x.field_id, x.basis, x.usable, x.differs, x.picked, CASE WHEN x.picked THEN x.id END, CASE WHEN x.picked THEN x.reason END,
         CASE WHEN x.picked THEN x.decided_by END, CASE WHEN x.picked THEN x.decided_at END, COALESCE(x.k_job AND NOT x.picked, false)
    FROM x
$function$;
REVOKE ALL ON FUNCTION public._field_job_split_picks(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Who pays each kept pass after the office's split picks. p_flip_field shows the other answer for one field, so the
-- preview can put both sets of dollars side by side.
CREATE FUNCTION public._field_job_pass_payers(p_job_id uuid, p_flip_field uuid DEFAULT NULL)
RETURNS TABLE(record_field_id uuid, field_id uuid, spray_day date, acres numeric, customer_id uuid, product_share numeric,
  application_share numeric, source text, version_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH setup AS MATERIALIZED (SELECT * FROM public._field_job_setup_payers(p_job_id)
  ), use_job AS (
    SELECT k.field_id FROM public._field_job_split_picks(p_job_id) k
     WHERE k.usable AND k.picked IS DISTINCT FROM (k.field_id IS NOT DISTINCT FROM p_flip_field)
  )
  SELECT s.* FROM setup s WHERE s.field_id IS NULL OR s.field_id NOT IN (SELECT u.field_id FROM use_job u)
  UNION ALL
  SELECT f.id, f.field_id, COALESCE(r.spray_date, r.application_date), f.applied_acres, js.customer_id,
         js.split_pct::numeric(60,40) / js.total, js.split_pct::numeric(60,40) / js.total, 'job_split', NULL
    FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
    JOIN (SELECT x.field_id, x.customer_id, x.split_pct, sum(x.split_pct) OVER (PARTITION BY x.field_id) AS total
            FROM public.job_field_shares x WHERE x.job_id = p_job_id) js ON js.field_id = f.field_id
   WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
     AND f.field_id IN (SELECT u.field_id FROM use_job u)
$function$;
REVOKE ALL ON FUNCTION public._field_job_pass_payers(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Splits one line (R5): the other payers' cents and 1/10000 units round down, the taker (the job's customer, else the
-- largest share, ties to the lowest customer id) takes the rest. On a priced line a payer with no cents is left off and
-- the units shown for them move to the taker; a payer who owes a cent shows at least 0.0001. p_cents or p_units NULL =
-- not settled yet, and NULL for every payer. Quotients are read at 10 decimals first, so a share that is exactly whole
-- never drops a cent to the last digit of a division (2.5's 5% check rounds the same way).
CREATE FUNCTION public._field_job_share_line(p_customers uuid[], p_weights numeric[], p_job_customer uuid, p_cents bigint, p_units bigint)
RETURNS TABLE(customer_id uuid, cents bigint, units bigint)
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH w AS (
    SELECT u.c, u.weight, sum(u.weight) OVER () AS total,
           row_number() OVER (ORDER BY (u.c = p_job_customer) DESC, round(u.weight, 20) DESC, u.c) = 1 AS taker
      FROM unnest(p_customers, p_weights) AS u(c, weight) WHERE u.weight > 0
  ), part AS (
    SELECT w.*, floor(round(p_cents * w.weight / w.total, 10)) AS dc, floor(round(p_units * w.weight / w.total, 10)) AS du FROM w
  ), rest AS (
    SELECT p.c, p.weight,
           CASE WHEN p.taker THEN p_cents - COALESCE(sum(p.dc) FILTER (WHERE NOT p.taker) OVER (), 0) ELSE p.dc END AS cents,
           CASE WHEN p.taker THEN p_units - COALESCE(sum(p.du) FILTER (WHERE NOT p.taker) OVER (), 0) ELSE p.du END AS units
      FROM part p
  ), kept AS (
    SELECT r.*, row_number() OVER (ORDER BY (r.c = p_job_customer) DESC, round(r.weight, 20) DESC, r.c) = 1 AS top
      FROM rest r WHERE r.cents > 0
  )
  SELECT k.c, k.cents::bigint,
         GREATEST(1, k.units + CASE WHEN k.top THEN COALESCE((SELECT sum(r.units) FROM rest r WHERE r.cents = 0), 0) ELSE 0 END)::bigint
    FROM kept k WHERE p_cents > 0
  UNION ALL
  SELECT r.c, p_cents, r.units::bigint FROM rest r WHERE COALESCE(p_cents, 0) = 0 AND (r.units > 0 OR p_units IS NULL)
$function$;
REVOKE ALL ON FUNCTION public._field_job_share_line(uuid[],numeric[],uuid,bigint,bigint) FROM PUBLIC, anon, authenticated, service_role;

-- What each customer-supplied product's line prints: the job's rate x acres, or what the tanks held when the recipe has no
-- amount. NULL = not known, or recorded in another stock unit: the job waits (R7).
CREATE FUNCTION public._field_job_supplied_amounts(p_job_id uuid)
RETURNS TABLE(product_id uuid, quantity numeric, billed_as text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH d AS (
    SELECT x.product_id, CASE WHEN bool_and(x.planned_known) THEN sum(x.planned) END AS planned, CASE WHEN bool_and(x.actual_known) THEN sum(x.actual) END AS actual
      FROM public._field_job_usage_detail(p_job_id) x WHERE x.customer_supplied GROUP BY x.product_id
  )
  SELECT d.product_id,
         CASE WHEN d.planned > 0 THEN d.planned
              WHEN EXISTS (SELECT 1 FROM public._field_job_tank_unit_changed(p_job_id) t WHERE t.product_id = d.product_id AND t.customer_supplied) THEN NULL
              WHEN d.planned IS NULL THEN NULLIF(d.actual, 0) ELSE d.actual END,
         CASE WHEN d.planned > 0 THEN 'planned' ELSE 'actual' END
    FROM d
$function$;
REVOKE ALL ON FUNCTION public._field_job_supplied_amounts(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 3c. The one calculation (R1-R9): job lines, each payer's lines, fields and acres. Used by the preview and, in PR 2, by
--     the invoice writer. A CRX line whose quantity or price is not settled has NULL there and complete is false.
--     A product billed as actual or typed is shared by what each pass's tank put on the field; every other line by acres.
--     A customer-supplied product shows the job's rate x acres, or what the tanks held when the recipe has no amount. It
--     bills $0, but its line must print a quantity (R7), so an amount that is unknown, or was recorded in another stock
--     unit, holds the bill until it is fixed.
--     Quantity x price is read at a millionth of a cent before the one rounding (R4): a tank shared over acres is a division, whose
--     last digits (the 12th decimal on a large quantity) times the price must not tip an exact half cent down. Rounding the quantity
--     itself would: a third of 2.5 gal at $30.03 is exactly $25.025.
--     below_cost is NULL on a line whose price is the job screen's and no office price is saved: that price can be edited
--     without a record, so it is checked against cost only once it is saved under a name (R9). costs always has the answer.
--     A sales rep is told that a stored or saved price is below cost, never the cost, because a rep may bill below cost with a
--     logged reason. That a rep could learn something about a cost by saving prices is accepted: each one keeps their name
--     (contract R9, Mason, 2026-12-22 and 2026-12-23). That reason belongs to the invoice: whoever makes it types it then (PR 2).
--     Saving a listed price here is one click with no reason, also below cost (R9), so below_cost is told and never holds up ready.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public._field_job_invoice_lines(p_job_id uuid, p_flip_field uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH j AS (SELECT * FROM public.jobs WHERE id = p_job_id
  ), pay AS MATERIALIZED (SELECT * FROM public._field_job_pass_payers(p_job_id, p_flip_field)
  ), svc AS MATERIALIZED (SELECT * FROM public._field_job_service_rate(p_job_id)
  ), passes AS (
    SELECT f.id AS record_field_id, f.applied_acres AS acres,
           COALESCE((SELECT sum(s.applied_acres) FROM public.job_applied_record_segments s WHERE s.record_field_id = f.id AND s.applied_acres > 0), 0) AS tank_acres
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
  ), segs AS (
    SELECT s.record_field_id, s.load_id, s.applied_acres AS acres FROM public.job_applied_record_segments s
     WHERE s.applied_acres > 0 AND s.record_field_id IN (SELECT p.record_field_id FROM passes p)
  ), tank_acres AS (
    -- Every job's kept acres on each of this job's tanks, as 2.5 counts them.
    SELECT s.load_id, sum(s.applied_acres) AS acres
      FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id = s.record_field_id
      JOIN public.job_applied_records r ON r.id = f.application_record_id
     WHERE r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres > 0 AND s.load_id IN (SELECT g.load_id FROM segs g)
     GROUP BY s.load_id
  ), used AS MATERIALIZED (SELECT * FROM public._field_job_tank_used(ARRAY(SELECT DISTINCT g.load_id FROM segs g))
  ), u AS (
    SELECT l.product_id, l.customer_supplied AS cs, l.product_name, l.unit,
           CASE WHEN l.customer_supplied THEN sp.quantity ELSE l.billable END AS qty,
           CASE WHEN l.customer_supplied THEN sp.billed_as
                WHEN NOT l.flagged THEN 'planned' WHEN l.billable IS NOT NULL THEN l.decision_choice END AS billed_as,
           CASE WHEN l.customer_supplied THEN 0 ELSE pr.price_cents END AS price,
           CASE WHEN l.customer_supplied THEN 'customer_supplied' ELSE pr.source END AS price_source,
           CASE WHEN NOT l.customer_supplied THEN pr.cost_cents END AS cost,
           COALESCE(pr.source = 'job' AND pr.pick_id IS NULL, false) AS unsaved, COALESCE(pr.no_cost, false) AS no_cost
      FROM public._field_job_usage_lines(p_job_id) l
      LEFT JOIN public._field_job_prices(p_job_id) pr ON pr.product_id = l.product_id AND NOT l.customer_supplied
      LEFT JOIN public._field_job_supplied_amounts(p_job_id) sp ON sp.product_id = l.product_id AND l.customer_supplied
  ), lines AS (
    -- A customer-supplied amount too small to print shows 0.0001, never nothing (R7).
    -- An amount too large to be real, or a quantity an invoice line cannot hold (8 digits), is left blank: the job is then not complete and is never billed.
    SELECT 'product' AS kind, u.*, CASE WHEN u.qty * u.price < 1e15 AND round(u.qty, 4) < 1e8 THEN round(round(u.qty * u.price, 6))::bigint END AS cents,
           CASE WHEN round(u.qty, 4) < 1e8 THEN GREATEST(CASE WHEN u.cs THEN 1 ELSE 0 END, round(round(u.qty, 8) * 10000))::bigint END AS units
      FROM u WHERE u.qty IS NULL OR u.qty > 0
    UNION ALL
    SELECT 'service', NULL, false, svc.service_name, 'ac', svc.acres, 'sprayed', svc.rate_cents, svc.source,
           (SELECT NULLIF(s.cost_per_acre_cents, 0)::bigint FROM public.application_services s WHERE s.id = svc.service_id), false, false,
           CASE WHEN svc.acres * svc.rate_cents < 1e15 THEN round(svc.acres * svc.rate_cents)::bigint END, round(svc.acres * 10000)::bigint
      FROM svc WHERE svc.billed AND svc.acres > 0
  ), acre_weights AS (
    SELECT p.customer_id, sum(p.acres * p.product_share) AS product_acres, sum(p.acres * p.application_share) AS application_acres
      FROM pay p GROUP BY p.customer_id
  ), tank_weights AS (
    SELECT t.product_id, t.customer_supplied AS cs, p.customer_id,
           sum(g.acres::numeric(60,40) * t.used / ta.acres * p.product_share) AS weight
      FROM segs g JOIN tank_acres ta ON ta.load_id = g.load_id JOIN used t ON t.load_id = g.load_id
      JOIN pay p ON p.record_field_id = g.record_field_id
     GROUP BY t.product_id, t.customer_supplied, p.customer_id
  ), by_tank AS (
    -- Acres again when any amount is unknown, a pass has no tank for some of its acres, or no tank held the product.
    SELECT l.product_id, l.cs FROM lines l
     WHERE l.kind = 'product' AND l.billed_as IN ('actual','typed')
       AND NOT EXISTS (SELECT 1 FROM passes p WHERE p.tank_acres <> p.acres)
       AND NOT EXISTS (SELECT 1 FROM used t WHERE t.product_id = l.product_id AND t.customer_supplied = l.cs AND t.used IS NULL)
       AND EXISTS (SELECT 1 FROM tank_weights w WHERE w.product_id = l.product_id AND w.cs = l.cs AND w.weight > 0)
  ), weights AS (
    SELECT l.kind, l.product_id, l.cs, w.customer_id, w.weight
      FROM lines l JOIN by_tank b ON b.product_id = l.product_id AND b.cs = l.cs AND l.kind = 'product'
      JOIN tank_weights w ON w.product_id = l.product_id AND w.cs = l.cs
    UNION ALL
    SELECT l.kind, l.product_id, l.cs, a.customer_id, CASE WHEN l.kind = 'service' THEN a.application_acres ELSE a.product_acres END
      FROM lines l CROSS JOIN acre_weights a
     WHERE l.kind = 'service' OR NOT EXISTS (SELECT 1 FROM by_tank b WHERE b.product_id = l.product_id AND b.cs = l.cs)
  ), shared AS MATERIALIZED (
    SELECT l.kind, l.product_id, l.cs, l.product_name, l.unit, l.billed_as, l.price, l.price_source, x.customer_id, x.cents, x.units
      FROM lines l CROSS JOIN j
      CROSS JOIN LATERAL public._field_job_share_line(
        ARRAY(SELECT w.customer_id FROM weights w WHERE w.kind = l.kind AND w.product_id IS NOT DISTINCT FROM l.product_id AND w.cs = l.cs ORDER BY w.customer_id),
        ARRAY(SELECT w.weight FROM weights w WHERE w.kind = l.kind AND w.product_id IS NOT DISTINCT FROM l.product_id AND w.cs = l.cs ORDER BY w.customer_id),
        j.customer_id, l.cents, l.units) x
     -- A priced line that rounds to no cents is not made.
     WHERE NOT COALESCE(l.price > 0 AND l.cents = 0, false)
  ), line_fields AS MATERIALIZED (
    -- The fields each payer's own lines come from: for a line shared by tank, only where a tank that held the product was sprayed.
    SELECT s.customer_id, p.field_id
      FROM shared s JOIN by_tank b ON b.product_id = s.product_id AND b.cs = s.cs
      JOIN used t ON t.product_id = s.product_id AND t.customer_supplied = s.cs AND t.used > 0
      JOIN segs g ON g.load_id = t.load_id
      JOIN pay p ON p.record_field_id = g.record_field_id AND p.customer_id = s.customer_id AND p.product_share > 0
     WHERE s.kind = 'product'
    UNION
    SELECT s.customer_id, p.field_id FROM shared s JOIN pay p ON p.customer_id = s.customer_id AND p.acres > 0
     WHERE CASE WHEN s.kind = 'service' THEN p.application_share > 0
                ELSE p.product_share > 0 AND NOT EXISTS (SELECT 1 FROM by_tank b WHERE b.product_id = s.product_id AND b.cs = s.cs) END
  ), done AS (
    SELECT NOT EXISTS (SELECT 1 FROM lines l WHERE l.units IS NULL OR (NOT l.cs AND l.cents IS NULL))
       AND NOT EXISTS (SELECT 1 FROM passes p WHERE NOT EXISTS (SELECT 1 FROM pay y WHERE y.record_field_id = p.record_field_id AND y.product_share > 0)
                         OR NOT EXISTS (SELECT 1 FROM pay y WHERE y.record_field_id = p.record_field_id AND y.application_share > 0)) AS complete
  )
  SELECT jsonb_build_object(
    'complete', d.complete,
    'total_cents', COALESCE((SELECT sum(s.cents) FROM shared s), 0),
    'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', l.kind, 'product_id', l.product_id, 'name', l.product_name,
        'customer_supplied', l.cs, 'unit', l.unit, 'quantity', round(l.units / 10000.0, 4), 'billed_as', l.billed_as,
        'unit_price_cents', l.price, 'price_source', l.price_source, 'amount_cents', l.cents,
        'below_cost', CASE WHEN NOT l.unsaved THEN COALESCE(l.price < l.cost, false) END, 'shared_by',
        CASE WHEN EXISTS (SELECT 1 FROM by_tank b WHERE b.product_id = l.product_id AND b.cs = l.cs) THEN 'tank' ELSE 'acres' END)
        ORDER BY l.kind, l.product_name, l.product_id, l.cs) FROM lines l), '[]'::jsonb),
    'payers', COALESCE((SELECT jsonb_agg(jsonb_build_object('customer_id', c.id, 'name', c.farm_name,
        'is_job_customer', c.id = j.customer_id, 'sales_rep_id', c.assigned_sales_rep,
        'sales_rep_name', (SELECT pr.full_name FROM public.profiles pr WHERE pr.id = c.assigned_sales_rep),
        'total_cents', t.cents, 'gets_invoice', CASE WHEN d.complete THEN t.cents > 0 END,
        -- Only the fields the lines on this payer's bill come from (R7).
        'fields', COALESCE((SELECT jsonb_agg(jsonb_build_object('field_id', f.field_id, 'field_name', fl.field_name,
              'acres', round(CASE WHEN t.has_service THEN f.application_acres ELSE f.product_acres END, 4),
              'product_acres', round(f.product_acres, 4), 'application_acres', round(f.application_acres, 4))
              ORDER BY fl.field_name, f.field_id)
            FROM (SELECT p.field_id, sum(p.acres * p.product_share) AS product_acres, sum(p.acres * p.application_share) AS application_acres
                    FROM pay p WHERE p.customer_id = c.id GROUP BY p.field_id) f LEFT JOIN public.fields fl ON fl.id = f.field_id
           WHERE EXISTS (SELECT 1 FROM line_fields i WHERE i.customer_id = c.id AND i.field_id = f.field_id)), '[]'::jsonb),
        'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', s.kind, 'product_id', s.product_id, 'name', s.product_name,
              'customer_supplied', s.cs, 'unit', s.unit, 'quantity', round(s.units / 10000.0, 4), 'billed_as', s.billed_as,
              'unit_price_cents', s.price, 'amount_cents', s.cents) ORDER BY s.kind, s.product_name, s.product_id, s.cs)
            FROM shared s WHERE s.customer_id = c.id), '[]'::jsonb))
        ORDER BY (c.id = j.customer_id) DESC, c.farm_name, c.id)
      FROM acre_weights a JOIN public.customers c ON c.id = a.customer_id
      CROSS JOIN LATERAL (SELECT COALESCE(sum(s.cents), 0) AS cents, COALESCE(bool_or(s.kind = 'service'), false) AS has_service
          FROM shared s WHERE s.customer_id = c.id) t), '[]'::jsonb),
    'costs', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', l.kind, 'product_id', l.product_id, 'unit_cost_cents', l.cost,
        'cost_cents', round(round(l.qty * l.cost, 6)), 'below_cost', COALESCE(l.price < l.cost, false), 'no_cost_item', l.no_cost) ORDER BY l.kind, l.product_name, l.product_id)
        FROM lines l WHERE NOT l.cs), '[]'::jsonb))
    FROM j CROSS JOIN svc CROSS JOIN done d
$function$;
REVOKE ALL ON FUNCTION public._field_job_invoice_lines(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 4a. 2.5's price half, now the same answer the bill uses. Everything else in these bodies is 2.5's text.
-- has_price: the product has a price above zero, or its price question is not "is this free?" (a pick is needed, or its
-- stock unit changed; both have their own reason below). It is also true for a no-cost item, so nobody is asked whether that is free.
-- A rep can tell from this that the product is always given at $0, as the refusal PRICE_FIXED_AT_ZERO already says; the mark, its
-- reason and who set it are never sent (decision log, 2026-12-21). zero_price_confirmed: the office's current price is $0,
-- given for this billed quantity. state also covers the price day, the job's customer, the stock unit and the latest
-- price pick, so a $0 or an amount confirmed on a screen from before one of them changed is refused.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._field_job_usage_lines(p_job_id uuid)
RETURNS TABLE(product_id uuid, customer_supplied boolean, product_name text, unit text, planned numeric, actual numeric,
  flagged boolean, flag_reason text, decision_id uuid, decision_choice text, decision_quantity numeric,
  decision_reason text, decided_by uuid, decided_at timestamptz, decision_current boolean, billable numeric,
  has_price boolean, zero_price_confirmed boolean, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT l.product_id, l.cs, p.product_name, p.inventory_unit, l.planned, l.actual, l.flagged,
         CASE WHEN NOT l.flagged THEN NULL WHEN l.planned IS NULL THEN 'planned_unknown' WHEN l.actual IS NULL THEN 'actual_unknown'
              WHEN l.planned = 0 THEN 'not_planned' ELSE 'off_plan' END,
         l.dec_id, l.choice, l.dec_qty, l.dec_reason, l.dec_by, l.dec_at, l.is_current, l.billable,
         COALESCE(pr.no_cost OR pr.status IN ('pick_needed','unit_changed') OR pr.price_cents > 0, false),
         COALESCE(pr.status = 'ok' AND NOT pr.no_cost AND pr.price_cents = 0 AND l.billable IS NOT NULL, false),
         md5(concat_ws('|', l.product_id::text, l.cs::text, COALESCE(l.planned::text, '-'), COALESCE(l.actual::text, '-'), COALESCE(l.dec_id::text, '-'),
           COALESCE(pr.price_day::text, '-'), (SELECT j.customer_id::text FROM public.jobs j WHERE j.id = p_job_id), COALESCE(p.inventory_unit, '-'),
           COALESCE((SELECT c.id::text FROM public.field_job_billing_choices c WHERE c.job_id = p_job_id AND c.kind = 'price' AND c.product_id = l.product_id
             AND NOT l.cs ORDER BY c.decided_at DESC, c.id DESC LIMIT 1), '-')))
    FROM public._field_job_billed_quantities(p_job_id) l JOIN public.products p ON p.id = l.product_id
    LEFT JOIN public._field_job_prices(p_job_id) pr ON pr.product_id = l.product_id AND NOT l.cs
   ORDER BY p.product_name, l.product_id, l.cs
$function$;
REVOKE ALL ON FUNCTION public._field_job_usage_lines(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Why this job cannot be billed yet; empty when ready. Slice 3 calls this under its own job lock.
-- New here: PRICE_PICK_NEEDED, UNIT_CHANGED, COST_MISSING, SERVICE_RATE_NEEDED, FIELD_PAYER_MISSING, and AMOUNT_NOT_SETTLED
-- for a customer-supplied product whose amount is not known.
CREATE OR REPLACE FUNCTION public._field_job_ready_reasons(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH j AS (SELECT * FROM public.jobs WHERE id = p_job_id), u AS MATERIALIZED (SELECT * FROM public._field_job_usage_lines(p_job_id)),
  p AS (
    -- Only a CRX product that bills something, or whose quantity is not decided yet, has a price or cost question. A changed stock
    -- unit always shows, and in place of the amount question: planned and actual are then in two different units.
    SELECT u.product_id, u.product_name, u.billable, pr.pick_why, pr.cost_cents, pr.status
      FROM u JOIN public._field_job_prices(p_job_id) pr ON pr.product_id = u.product_id
     WHERE NOT u.customer_supplied AND (u.billable > 0 OR u.billable IS NULL)
  )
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
       AND NOT EXISTS (SELECT 1 FROM p WHERE p.product_id = u.product_id AND p.status = 'unit_changed' AND NOT u.customer_supplied)
    UNION ALL
    SELECT 4, p.product_name, jsonb_build_object('code', CASE p.status WHEN 'no_price' THEN 'ZERO_PRICE'
        WHEN 'unit_changed' THEN 'UNIT_CHANGED' ELSE 'PRICE_PICK_NEEDED' END, 'product_id', p.product_id, 'product_name', p.product_name)
        || CASE WHEN p.status = 'pick_needed' THEN jsonb_build_object('why', to_jsonb(p.pick_why)) ELSE '{}'::jsonb END
      -- "Is it free?" is asked for a quantity, so it waits for one.
      FROM p WHERE p.status <> 'ok' AND (p.billable IS NOT NULL OR p.status <> 'no_price')
    UNION ALL
    SELECT 5, p.product_name, jsonb_build_object('code', 'COST_MISSING', 'product_id', p.product_id, 'product_name', p.product_name)
      FROM p WHERE p.cost_cents IS NULL
    UNION ALL
    SELECT 6, '', jsonb_build_object('code', 'SERVICE_RATE_NEEDED', 'service_id', s.service_id, 'service_name', s.service_name)
      FROM public._field_job_service_rate(p_job_id) s WHERE s.billed AND s.acres > 0 AND s.rate_cents IS NULL
    UNION ALL
    -- A sprayed field nobody would pay for: never billed to a guess.
    SELECT DISTINCT 7, COALESCE(fl.field_name, ''), jsonb_build_object('code', 'FIELD_PAYER_MISSING', 'field_id', f.field_id, 'field_name', fl.field_name)
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
      LEFT JOIN public.fields fl ON fl.id = f.field_id
      LEFT JOIN (SELECT y.record_field_id, sum(y.product_share) AS ps, sum(y.application_share) AS aps
                   FROM public._field_job_pass_payers(p_job_id) y GROUP BY y.record_field_id) y ON y.record_field_id = f.id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
       AND (COALESCE(y.ps, 0) = 0 OR COALESCE(y.aps, 0) = 0)
    UNION ALL
    SELECT 8, u.product_name, jsonb_build_object('code', 'AMOUNT_NOT_SETTLED', 'product_id', u.product_id, 'product_name', u.product_name)
      FROM u JOIN public._field_job_supplied_amounts(p_job_id) s ON s.product_id = u.product_id WHERE u.customer_supplied AND s.quantity IS NULL
  ) x
$function$;
REVOKE ALL ON FUNCTION public._field_job_ready_reasons(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 4b. The preview's whole answer with its state. Private: it holds costs. state is a fingerprint of the answer and of
--     everything behind it, so a pick or a bill made on a screen that no longer matches is refused.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public._field_job_billing_answer(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_job public.jobs%ROWTYPE; v_calc jsonb; v_answer jsonb; v_reasons jsonb; v_behind jsonb;
BEGIN
  SELECT * INTO v_job FROM public.jobs WHERE id = p_job_id;
  v_calc := public._field_job_invoice_lines(p_job_id);
  v_reasons := public._field_job_ready_reasons(p_job_id);
  IF v_reasons = '[]'::jsonb AND (v_calc->>'complete')::boolean AND (v_calc->>'total_cents')::bigint = 0 THEN
    v_reasons := jsonb_build_array(jsonb_build_object('code', 'NOTHING_TO_BILL'));
  ELSIF NOT (v_calc->>'complete')::boolean THEN
    -- Beside the reasons above, each line whose own question is not already listed: an impossible amount. Never ready.
    v_reasons := v_reasons || COALESCE((SELECT jsonb_agg(jsonb_build_object('code', 'AMOUNT_NOT_SETTLED', 'product_id', l->'product_id', 'product_name', l->'name')
          ORDER BY l->>'name', l->>'product_id', l->>'customer_supplied')
      FROM jsonb_array_elements(v_calc->'lines') l
     WHERE (l->>'quantity' IS NULL OR (l->>'amount_cents' IS NULL AND NOT (l->>'customer_supplied')::boolean))
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_reasons) r
         WHERE (l->>'kind' = 'service' AND r->>'code' = 'SERVICE_RATE_NEEDED')
            OR (r->>'product_id' = l->>'product_id' AND CASE WHEN (l->>'customer_supplied')::boolean THEN r->>'code' = 'AMOUNT_NOT_SETTLED'
              ELSE r->>'code' IN ('DECISION_NEEDED','ZERO_PRICE','PRICE_PICK_NEEDED','UNIT_CHANGED') END))), '[]'::jsonb);
    IF v_reasons = '[]'::jsonb THEN v_reasons := jsonb_build_array(jsonb_build_object('code', 'AMOUNT_NOT_SETTLED')); END IF;
  END IF;

  SELECT v_calc || jsonb_build_object(
    'job_id', v_job.id, 'job_number', v_job.job_number, 'status', v_job.status, 'job_customer_id', v_job.customer_id,
    'first_spray_day', public._field_job_first_spray_day(p_job_id),
    'ready', v_reasons = '[]'::jsonb, 'reasons', v_reasons,
    'prices', COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id', pr.product_id, 'product_name', p.product_name,
        'status', pr.status, 'price_cents', pr.price_cents, 'source', pr.source, 'source_quote_number', pr.source_quote_number,
        'pick_why', to_jsonb(pr.pick_why), 'price_day', pr.price_day, 'unit', pr.stock_unit,
        'pick', CASE WHEN pr.pick_id IS NOT NULL THEN jsonb_build_object('id', pr.pick_id, 'reason', pr.pick_reason, 'by', pr.picked_by,
            'by_name', (SELECT f.full_name FROM public.profiles f WHERE f.id = pr.picked_by), 'at', pr.picked_at) END,
        'pick_lapsed', pr.pick_lapsed,
        'options', COALESCE((SELECT jsonb_agg(jsonb_build_object('source', o.source, 'quote_id', o.quote_id, 'quote_number', o.quote_number,
              'quote_was_sent', o.quote_was_sent, 'listed_cents', o.listed_cents, 'listed_unit', o.listed_unit, 'price_cents', o.price_cents)
              ORDER BY o.source, o.quote_number, o.listed_cents, o.listed_unit)
            FROM public._field_job_price_options(p_job_id) o WHERE o.product_id = pr.product_id), '[]'::jsonb))
        ORDER BY p.product_name, pr.product_id)
      FROM public._field_job_prices(p_job_id) pr JOIN public.products p ON p.id = pr.product_id), '[]'::jsonb),
    'service', (SELECT jsonb_build_object('service_id', s.service_id, 'name', s.service_name, 'billed', s.billed, 'acres', s.acres,
        'stored_rate_cents', s.stored_cents, 'rate_cents', s.rate_cents, 'source', s.source,
        'pick', CASE WHEN s.pick_id IS NOT NULL THEN jsonb_build_object('id', s.pick_id, 'reason', s.pick_reason, 'by', s.picked_by,
            'by_name', (SELECT f.full_name FROM public.profiles f WHERE f.id = s.picked_by), 'at', s.picked_at) END,
        'pick_lapsed', s.pick_lapsed) FROM public._field_job_service_rate(p_job_id) s WHERE s.service_id IS NOT NULL),
    -- Fields whose saved job split differs from Field Setup, with each payer's dollars both ways, and any split pick, in use or lapsed.
    'splits', COALESCE((SELECT jsonb_agg(jsonb_build_object('field_id', k.field_id, 'field_name', fl.field_name,
        'using', CASE WHEN k.picked THEN 'job_split' ELSE 'field_setup' END, 'differs', k.differs, 'can_use_job_split', k.usable,
        'pick', CASE WHEN k.pick_id IS NOT NULL THEN jsonb_build_object('id', k.pick_id, 'reason', k.pick_reason, 'by', k.picked_by,
            'by_name', (SELECT f.full_name FROM public.profiles f WHERE f.id = k.picked_by), 'at', k.picked_at) END,
        'pick_lapsed', k.pick_lapsed,
        'job_split', COALESCE((SELECT jsonb_agg(jsonb_build_object('customer_id', s.customer_id, 'name', c.farm_name, 'percent', s.split_pct)
              ORDER BY c.farm_name, s.customer_id) FROM public.job_field_shares s JOIN public.customers c ON c.id = s.customer_id
             WHERE s.job_id = p_job_id AND s.field_id = k.field_id), '[]'::jsonb),
        'field_setup', COALESCE((SELECT jsonb_agg(jsonb_build_object('spray_day', s.spray_day, 'customer_id', s.customer_id, 'name', c.farm_name,
              'product_percent', round(s.product_share * 100, 6), 'application_percent', round(s.application_share * 100, 6), 'source', s.source)
              ORDER BY s.spray_day, c.farm_name, s.customer_id, s.source, s.product_share, s.application_share)
            FROM (SELECT DISTINCT y.spray_day, y.customer_id, y.product_share, y.application_share, y.source
                    FROM public._field_job_setup_payers(p_job_id) y WHERE y.field_id = k.field_id) s
            JOIN public.customers c ON c.id = s.customer_id), '[]'::jsonb),
        'payer_totals', (SELECT jsonb_agg(jsonb_build_object('customer_id', e->'customer_id', 'name', e->'name', 'total_cents', e->'total_cents'))
            FROM jsonb_array_elements(v_calc->'payers') e),
        'payer_totals_other', CASE WHEN k.usable THEN (SELECT jsonb_agg(jsonb_build_object('customer_id', e->'customer_id', 'name', e->'name',
              'total_cents', e->'total_cents'))
            FROM jsonb_array_elements(public._field_job_invoice_lines(p_job_id, k.field_id)->'payers') e) END)
        ORDER BY fl.field_name, k.field_id)
      FROM public._field_job_split_picks(p_job_id) k JOIN public.fields fl ON fl.id = k.field_id
     WHERE k.differs OR k.picked OR k.pick_lapsed), '[]'::jsonb)
  ) INTO v_answer;

  -- No cost goes into the fingerprint, only a mark that moves when one changes: a rep who holds the rest of the answer
  -- could otherwise work the cost out from it.
  SELECT jsonb_build_object(
    'job', jsonb_build_object('customer', v_job.customer_id, 'commission', v_job.commission_split, 'service', v_job.application_service_id,
      'bills', v_job.application_service_bills_customer,
      'service_version', (SELECT s.updated_at FROM public.application_services s WHERE s.id = v_job.application_service_id)),
    'passes', (SELECT jsonb_agg(jsonb_build_array(r.id, r.entry_version, COALESCE(r.spray_date, r.application_date), f.id, f.field_id, f.applied_acres,
          (SELECT jsonb_agg(jsonb_build_array(s.load_id, s.applied_acres) ORDER BY s.load_id, s.applied_acres)
             FROM public.job_applied_record_segments s WHERE s.record_field_id = f.id)) ORDER BY r.id, f.id)
        FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
       WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0),
    'tanks', (SELECT jsonb_agg(jsonb_build_array(l.id, l.current_revision_id, l.finished_gallons, l.carried_in_gallons, l.leftover_gallons,
          l.leftover_disposition, (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.product_id, t.customer_supplied) FROM public._field_job_tank_used(ARRAY[l.id]) t),
          (SELECT sum(s.applied_acres) FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id = s.record_field_id
             JOIN public.job_applied_records r ON r.id = f.application_record_id
            WHERE s.load_id = l.id AND r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres > 0)) ORDER BY l.id)
        FROM public.field_loads l WHERE l.id IN (SELECT lj.load_id FROM public.field_load_jobs lj WHERE lj.job_id = p_job_id)),
    -- Tanks carried into those, up the chain: any fix to one refuses an old screen too.
    'carried', (WITH RECURSIVE chain(load_id, depth) AS (
        SELECT lj.load_id, 0 FROM public.field_load_jobs lj WHERE lj.job_id = p_job_id
        UNION
        SELECT l.carried_in_from_load_id, chain.depth + 1 FROM chain JOIN public.field_loads l ON l.id = chain.load_id
         WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons > 0 AND chain.depth < 100)
      SELECT jsonb_agg(DISTINCT jsonb_build_array(l.id, l.current_revision_id)) FROM chain JOIN public.field_loads l ON l.id = chain.load_id WHERE chain.depth > 0),
    'products', (SELECT jsonb_agg(jsonb_build_array(u.product_id, u.customer_supplied, u.state, u.billable, p.pricing_version, p.inventory_unit)
          ORDER BY u.product_id, u.customer_supplied)
        FROM public._field_job_usage_lines(p_job_id) u JOIN public.products p ON p.id = u.product_id),
    'payers', (SELECT jsonb_agg(jsonb_build_array(y.record_field_id, y.customer_id, y.version_id, y.product_share, y.application_share,
          c.default_commission_split) ORDER BY y.record_field_id, y.customer_id)
        FROM public._field_job_pass_payers(p_job_id) y JOIN public.customers c ON c.id = y.customer_id),
    'field_setup', (SELECT jsonb_agg(jsonb_build_array(y.record_field_id, y.customer_id, y.version_id, y.product_share, y.application_share)
          ORDER BY y.record_field_id, y.customer_id) FROM public._field_job_setup_payers(p_job_id) y),
    -- Every pick ever saved: one put back to automatic still moves the state.
    'picks', (SELECT jsonb_agg(c.id ORDER BY c.id) FROM public.field_job_billing_choices c WHERE c.job_id = p_job_id),
    'job_splits', (SELECT jsonb_agg(jsonb_build_array(k.field_id, k.basis, k.picked) ORDER BY k.field_id) FROM public._field_job_split_picks(p_job_id) k)
  ) INTO v_behind;
  RETURN v_answer || jsonb_build_object('state', md5((v_answer - 'costs')::text || v_behind::text));
END;
$function$;
REVOKE ALL ON FUNCTION public._field_job_billing_answer(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- What this job would bill, to whom, at what price, and what the office still has to settle. Changes nothing.
-- Costs are returned to an admin only; a sales rep sees "below cost" for a stored or saved price, never the cost.
CREATE FUNCTION public.preview_field_job_invoices(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_answer jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in to preview a bill.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can preview a bill.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_answer:=public._field_job_billing_answer(p_job_id);
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active AND p.role='admin') THEN
    v_answer:=v_answer-'costs';
  END IF;
  RETURN v_answer;
END;
$function$;

-- Saves one office pick, or takes it back to automatic.
--   p_kind 'price'        p_target_id = product, p_value = whole cents per stock unit, or 'auto'
--   p_kind 'service_rate' p_target_id = NULL,    p_value = whole cents per acre, or 'auto'
--   p_kind 'split'        p_target_id = field,   p_value = 'job_split' or 'auto'
-- p_source: which listed price or rate was clicked: 'job', 'spray_day' or the quote's id. It must be listed at that amount, and
-- is what the pick records. An amount without it was typed, also when it equals a listed one. A typed amount, and any $0, needs
-- a reason of at most 500 characters. The screen's p_state must match what the server sees now. Refused once the job is invoiced.
CREATE FUNCTION public.choose_field_job_billing(p_job_id uuid, p_state text, p_kind text, p_target_id uuid, p_value text,
  p_reason text DEFAULT NULL, p_idempotency_key text DEFAULT NULL, p_source text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb;
  v_from text:=lower(NULLIF(btrim(p_source),'')); v_row public.field_job_billing_choices%ROWTYPE; v_value text:=btrim(p_value); v_reason text:=CASE WHEN p_reason ~ '[[:alnum:]]' THEN btrim(p_reason) END;
  v_choice text; v_cents bigint; v_source text; v_quote text; v_price record; v_service record; v_split record;
  v_day date; v_unit text; v_service_id uuid; v_basis text; v_quantity numeric; v_found boolean;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before choosing a price.'; END IF;
  -- Every check after the job lock must see what was saved while waiting for it; only READ COMMITTED does. Every app call runs so.
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'FIELD_BILLING_READ_COMMITTED: Nothing was saved. This must run at READ COMMITTED isolation.' USING ERRCODE='feature_not_supported';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF p_job_id IS NULL OR NULLIF(btrim(p_state),'') IS NULL OR p_kind IS NULL OR p_kind NOT IN ('price','service_rate','split')
     OR (p_kind='service_rate') IS DISTINCT FROM (p_target_id IS NULL) THEN
    RAISE EXCEPTION 'FIELD_BILLING_INVALID: Job, the shown state, and what is being chosen are required.';
  END IF;
  IF char_length(v_reason)>500 THEN RAISE EXCEPTION 'FIELD_BILLING_INVALID: Keep the reason to 500 characters.'; END IF;
  v_choice:=CASE WHEN v_value='auto' THEN 'auto' WHEN p_kind='split' AND v_value='job_split' THEN 'job_split'
                 WHEN p_kind<>'split' AND v_value ~ '^[0-9]{1,10}$' THEN 'amount' END;
  IF v_choice IS NULL THEN RAISE EXCEPTION 'FIELD_BILLING_VALUE_INVALID: Enter a price of zero or more in whole cents, or choose one that is listed.'; END IF;
  IF v_choice='amount' THEN v_cents:=v_value::bigint; END IF;
  IF v_from IS NOT NULL AND v_choice<>'amount' THEN
    RAISE EXCEPTION 'FIELD_BILLING_INVALID: Only a listed price or rate has a source.';
  END IF;
  -- Read gate only before the retry checks, as 2.5's office actions do.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can do this.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id,'state',btrim(p_state),
    'kind',p_kind,'target_id',p_target_id,'value',CASE WHEN v_choice='amount' THEN v_cents::text ELSE v_value END,'reason',v_reason,'source',v_from));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'choose_field_job_billing',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=p_job_id FOR NO KEY UPDATE;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'choose_field_job_billing',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  -- The key kept on the row: a retry after the shared receipt expired returns the first result. The fingerprint holds the person.
  SELECT * INTO v_row FROM public.field_job_billing_choices c WHERE c.idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_row.request_fingerprint IS DISTINCT FROM v_fp OR v_row.job_id<>p_job_id THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for a different choice';
    END IF;
    RETURN jsonb_build_object('success',true,'job_id',v_row.job_id,'kind',v_row.kind,'target_id',COALESCE(v_row.product_id,v_row.field_id),
      'choice_id',v_row.id,'choice',v_row.choice,'value_cents',v_row.value_cents,'source',v_row.source);
  END IF;
  -- Nor may a key 2.5 kept for a quantity, or for a $0 confirmed before this file, save a different action.
  IF EXISTS (SELECT 1 FROM public.field_job_billing_decisions b WHERE b.idempotency_key=p_idempotency_key) THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for a different choice';
  END IF;
  -- Access can change while waiting on the lock: check again now that it is held.
  v_job:=public._field_job_office_write(p_job_id,v_actor);
  IF public._field_job_is_invoiced(p_job_id) THEN
    RAISE EXCEPTION 'FIELD_BILLING_INVOICED: This job is already invoiced. Send its invoices back before changing what it bills.';
  END IF;
  IF v_job.status<>'completed' THEN RAISE EXCEPTION 'FIELD_USAGE_JOB_NOT_CLOSED: Close the job before choosing what to bill.'; END IF;
  -- What the pick is stored against is read before the check: a change after this read fails the check (another job's pass on a
  -- shared tank can change this job's quantity without its lock), and a change after the check makes the pick lapse.
  IF p_kind='price' THEN
    SELECT * INTO v_price FROM public._field_job_prices(p_job_id) pr WHERE pr.product_id=p_target_id;
    v_found:=FOUND;
    IF v_cents=0 THEN
      SELECT b.billable INTO v_quantity FROM public._field_job_billed_quantities(p_job_id) b WHERE b.product_id=p_target_id AND NOT b.cs;
    END IF;
  ELSIF p_kind='service_rate' THEN
    SELECT * INTO v_service FROM public._field_job_service_rate(p_job_id);
  ELSE
    SELECT * INTO v_split FROM public._field_job_split_picks(p_job_id) k WHERE k.field_id=p_target_id;
    v_found:=FOUND;
  END IF;
  -- A quote or list price edited after this check is the same as one edited just after the pick: a pick keeps its price.
  IF public._field_job_billing_answer(p_job_id)->>'state' IS DISTINCT FROM btrim(p_state) THEN
    RAISE EXCEPTION 'FIELD_BILLING_CHANGED: Something on this job changed. Review it again.';
  END IF;

  IF p_kind='price' THEN
    IF NOT v_found THEN RAISE EXCEPTION 'FIELD_BILLING_TARGET_INVALID: This product is not one CRX bills on this job.'; END IF;
    -- Only a price above $0 is refused, in the words Mason accepted for reps (2026-12-21); $0 and 'auto' answer as for any product.
    IF v_price.no_cost AND v_cents>0 THEN RAISE EXCEPTION 'FIELD_BILLING_TARGET_INVALID: This product is always given at $0.'; END IF;
    IF v_price.status='unit_changed' THEN
      RAISE EXCEPTION 'FIELD_BILLING_UNIT_CHANGED: This product''s stock unit is not the one its price and tank amounts were recorded in. Put the unit back first; if only a tank differs, correct the tank.';
    END IF;
    -- A $0 price is for a quantity (R8), so the quantity comes first.
    IF v_cents=0 AND v_quantity IS NULL THEN
      RAISE EXCEPTION 'FIELD_BILLING_QUANTITY_FIRST: Choose the amount to bill for this product first, then its $0 price.';
    END IF;
    v_day:=v_price.price_day; v_unit:=v_price.stock_unit;
    IF v_from IS NOT NULL THEN
      SELECT o.source,o.quote_number INTO v_source,v_quote FROM public._field_job_price_options(p_job_id) o
       WHERE o.product_id=p_target_id AND v_from=COALESCE(o.quote_id::text,o.source)
         AND (o.price_cents=v_cents OR (v_cents=0 AND o.listed_cents=0)) LIMIT 1;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'FIELD_BILLING_TARGET_INVALID: That price is not one this job lists for the product.';
      END IF;
    END IF;
  ELSIF p_kind='service_rate' THEN
    IF NOT COALESCE(v_service.billed,false) THEN RAISE EXCEPTION 'FIELD_BILLING_TARGET_INVALID: This job has no service to bill.'; END IF;
    v_day:=v_service.first_spray_day; v_service_id:=v_service.service_id;
    IF v_from IS NOT NULL THEN
      IF v_from<>'spray_day' OR v_cents IS DISTINCT FROM v_service.stored_cents THEN
        RAISE EXCEPTION 'FIELD_BILLING_TARGET_INVALID: That rate is not the one stored for this job.';
      END IF;
      v_source:=v_from;
    END IF;
  ELSE
    IF NOT v_found THEN RAISE EXCEPTION 'FIELD_BILLING_TARGET_INVALID: This job has no split of its own for that field.'; END IF;
    IF v_choice='job_split' AND NOT v_split.usable THEN
      RAISE EXCEPTION 'FIELD_BILLING_SPLIT_NOT_100: The job''s split for that field does not total 100%%.';
    END IF;
    v_basis:=v_split.basis;
  END IF;
  IF v_choice='amount' THEN
    v_source:=COALESCE(v_source,'typed');
    IF (v_source='typed' OR v_cents=0) AND v_reason IS NULL THEN
      RAISE EXCEPTION 'FIELD_BILLING_REASON_REQUIRED: Enter a reason for a typed price or a price of $0.';
    END IF;
  END IF;
  INSERT INTO public.field_job_billing_choices(job_id,kind,product_id,field_id,choice,value_cents,source,source_quote_number,
      customer_id,price_day,stock_unit,quantity,service_id,split_basis,reason,decided_by,idempotency_key,request_fingerprint)
    VALUES(p_job_id,p_kind,CASE WHEN p_kind='price' THEN p_target_id END,CASE WHEN p_kind='split' THEN p_target_id END,v_choice,v_cents,
      v_source,CASE WHEN v_source='quote' THEN v_quote END,v_job.customer_id,v_day,v_unit,v_quantity,v_service_id,v_basis,v_reason,v_actor,p_idempotency_key,v_fp)
    RETURNING * INTO v_row;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'kind',p_kind,'target_id',p_target_id,
    'choice_id',v_row.id,'choice',v_choice,'value_cents',v_cents,'source',v_source);
  PERFORM public.save_idempotency(p_idempotency_key,'choose_field_job_billing',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'choose_field_job_billing',v_fp);
  RETURN v_result;
END;
$function$;

-- 2.5's "bills at no charge" button. It now saves an office price of $0, so there is one answer to what a product costs;
-- a new billed quantity asks again, as in 2.5. p_state is still the usage line the office saw.
CREATE OR REPLACE FUNCTION public.confirm_field_job_zero_price(p_job_id uuid, p_product_id uuid, p_state text, p_reason text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb; v_line record;
  v_price record; v_row public.field_job_billing_choices%ROWTYPE; v_old public.field_job_billing_decisions%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before confirming a price.'; END IF;
  -- As choose_field_job_billing: the checks after the lock need READ COMMITTED.
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'FIELD_BILLING_READ_COMMITTED: Nothing was saved. This must run at READ COMMITTED isolation.' USING ERRCODE='feature_not_supported';
  END IF;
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
  SELECT * INTO v_row FROM public.field_job_billing_choices c WHERE c.idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_row.request_fingerprint IS DISTINCT FROM v_fp OR v_row.job_id<>p_job_id THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for a different confirmation';
    END IF;
    RETURN jsonb_build_object('success',true,'job_id',v_row.job_id,'product_id',v_row.product_id,'decision_id',v_row.id,
      'quantity',v_row.quantity);
  END IF;
  -- A key used before this file is kept in 2.5's table: its late retry gets that first result, never a new $0. That $0 no
  -- longer counts, so the product still asks.
  SELECT * INTO v_old FROM public.field_job_billing_decisions b WHERE b.idempotency_key=p_idempotency_key
   ORDER BY (b.kind='zero_price' AND b.decided_by=v_actor) DESC LIMIT 1;
  IF FOUND THEN
    IF v_old.request_fingerprint IS DISTINCT FROM v_fp OR v_old.job_id<>p_job_id THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for a different confirmation';
    END IF;
    RETURN jsonb_build_object('success',true,'job_id',v_old.job_id,'product_id',v_old.product_id,'decision_id',v_old.id,
      'quantity',v_old.quantity);
  END IF;
  -- Only after the retry checks: 2.5 took a longer reason, or one of dots, and its retry still gets its result.
  IF p_reason !~ '[[:alnum:]]' THEN RAISE EXCEPTION 'FIELD_USAGE_REASON_REQUIRED: Enter why this product bills at no charge.'; END IF;
  IF char_length(btrim(p_reason))>500 THEN RAISE EXCEPTION 'FIELD_USAGE_INVALID: Keep the reason to 500 characters.'; END IF;
  v_job:=public._field_job_office_write(p_job_id,v_actor);
  IF v_job.status NOT IN ('completed','invoiced') THEN RAISE EXCEPTION 'FIELD_USAGE_JOB_NOT_CLOSED: Close the job before confirming prices.'; END IF;
  IF public._field_job_is_invoiced(p_job_id) AND public._field_job_open_correction(p_job_id) IS NULL THEN
    -- Sol r2: on an invoiced job a bill change goes through a correction, so it shows as "usage changed".
    RAISE EXCEPTION 'FIELD_CORRECTION_REQUIRED: This job is invoiced. Start a correction to change what it bills.';
  END IF;
  -- Read before the line, whose state covers the same day and unit: a change in between fails the check below.
  SELECT * INTO v_price FROM public._field_job_prices(p_job_id) pr WHERE pr.product_id=p_product_id;
  SELECT * INTO v_line FROM public._field_job_usage_lines(p_job_id) u WHERE u.product_id=p_product_id AND NOT u.customer_supplied;
  IF NOT FOUND OR COALESCE(v_line.billable,0)<=0 OR v_line.has_price THEN
    RAISE EXCEPTION 'FIELD_USAGE_PRICE_NOT_ZERO: This product has a price, a quote to choose from, or nothing to bill.';
  END IF;
  IF v_line.state IS DISTINCT FROM btrim(p_state) THEN RAISE EXCEPTION 'FIELD_USAGE_CHANGED: This product''s amounts changed. Reload the job.'; END IF;
  INSERT INTO public.field_job_billing_choices(job_id,kind,product_id,choice,value_cents,source,customer_id,price_day,stock_unit,quantity,
      reason,decided_by,idempotency_key,request_fingerprint)
    VALUES(p_job_id,'price',p_product_id,'amount',0,'typed',v_job.customer_id,v_price.price_day,v_price.stock_unit,v_line.billable,
      btrim(p_reason),v_actor,p_idempotency_key,v_fp)
    RETURNING * INTO v_row;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'product_id',p_product_id,'decision_id',v_row.id,
    'quantity',v_row.quantity);
  PERFORM public.save_idempotency(p_idempotency_key,'confirm_field_job_zero_price',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'confirm_field_job_zero_price',v_fp);
  RETURN v_result;
END;
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- 5. decide_field_job_product: 2.5's body, but the key kept on the row is one person's one action for good, as in
--    choose_field_job_billing and confirm_field_job_zero_price. Those two look the key up as well, so it gets an index: the
--    table's unique key starts with the person.
-- ---------------------------------------------------------------------------------------------------------------
CREATE INDEX field_job_billing_decisions_key_idx ON public.field_job_billing_decisions(idempotency_key);

CREATE OR REPLACE FUNCTION public.decide_field_job_product(p_job_id uuid, p_product_id uuid, p_choice text, p_state text,
  p_quantity numeric DEFAULT NULL, p_reason text DEFAULT NULL, p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb; v_line record;
  v_quantity numeric; v_row public.field_job_billing_decisions%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before deciding a product.'; END IF;
  -- As choose_field_job_billing: the checks after the lock need READ COMMITTED.
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'FIELD_BILLING_READ_COMMITTED: Nothing was saved. This must run at READ COMMITTED isolation.' USING ERRCODE='feature_not_supported';
  END IF;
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
  -- The caller's own saved decision answers its retry first: before this file two people could each keep the same key, and the
  -- second one's receipt would refuse the first one's retry.
  SELECT * INTO v_row FROM public.field_job_billing_decisions b
   WHERE b.decided_by=v_actor AND b.kind='quantity' AND b.idempotency_key=p_idempotency_key
     AND b.request_fingerprint=v_fp AND b.job_id=p_job_id;
  IF FOUND THEN
    RETURN jsonb_build_object('success',true,'job_id',v_row.job_id,'product_id',v_row.product_id,'decision_id',v_row.id,
      'choice',v_row.choice,'quantity',v_row.quantity);
  END IF;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'decide_field_job_product',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=p_job_id FOR NO KEY UPDATE;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'decide_field_job_product',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  -- The key kept on the row: any other use of it, by anyone, is refused for good (the retry check above holds a lock on the
  -- key, and a second copy of this same request returned there).
  IF EXISTS (SELECT 1 FROM public.field_job_billing_decisions b WHERE b.idempotency_key=p_idempotency_key) THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for a different decision';
  END IF;
  IF EXISTS (SELECT 1 FROM public.field_job_billing_choices c WHERE c.idempotency_key=p_idempotency_key) THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for a different decision';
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

-- ---------------------------------------------------------------------------------------------------------------
-- 6. What a correction changed: 2.5's two bodies, with a confirmed $0 price beside each product's quantity.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._field_job_billable(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', u.product_id, 'product_name', u.product_name,
    'unit', u.unit, 'billable', u.billable, 'zero_price_confirmed', u.zero_price_confirmed) ORDER BY u.product_name, u.product_id), '[]'::jsonb)
    FROM public._field_job_usage_lines(p_job_id) u WHERE NOT u.customer_supplied
$function$;
REVOKE ALL ON FUNCTION public._field_job_billable(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Did a correction change what bills? Compares product, quantity and a confirmed $0 price, and the acres on each field, so a
-- product renamed meanwhile is no change (Luna r2) and acres moved between fields are one, also on a job with no billable product.
-- A list kept without this file (a correction opened before it, or finished after its undo) did not record the $0, so then only
-- the rest is compared.
CREATE OR REPLACE FUNCTION public._field_job_billable_changed(p_before jsonb, p_after jsonb, p_acres_before jsonb, p_acres_after jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT p_after IS NOT NULL AND p_acres_after IS NOT NULL AND (
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id',e->'product_id','billable',e->'billable',
         'free',CASE WHEN k.recorded THEN e->'zero_price_confirmed' END) ORDER BY e->>'product_id'),'[]'::jsonb)
       FROM jsonb_array_elements(COALESCE(p_before,'[]'::jsonb)) e)
    IS DISTINCT FROM
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id',e->'product_id','billable',e->'billable',
         'free',CASE WHEN k.recorded THEN e->'zero_price_confirmed' END) ORDER BY e->>'product_id'),'[]'::jsonb)
       FROM jsonb_array_elements(p_after) e)
    OR COALESCE(p_acres_before,'[]'::jsonb) IS DISTINCT FROM p_acres_after)
    FROM (SELECT NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_before,'[]'::jsonb) || COALESCE(p_after,'[]'::jsonb)) b
                              WHERE NOT b ? 'zero_price_confirmed') AS recorded) k
$function$;
REVOKE ALL ON FUNCTION public._field_job_billable_changed(jsonb,jsonb,jsonb,jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 7. Grants and checks.
-- ---------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.preview_field_job_invoices(uuid), public.choose_field_job_billing(uuid,text,text,uuid,text,text,text,text),
  public.confirm_field_job_zero_price(uuid,uuid,text,text,text),
  public.decide_field_job_product(uuid,uuid,text,text,numeric,text,text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.preview_field_job_invoices(uuid), public.choose_field_job_billing(uuid,text,text,uuid,text,text,text,text),
  public.confirm_field_job_zero_price(uuid,uuid,text,text,text),
  public.decide_field_job_product(uuid,uuid,text,text,numeric,text,text) TO authenticated;

DO $postflight$
DECLARE
  -- Private helpers return costs and other people's jobs: only the owner may run them. The office's four actions: signed-in users too.
  v_private CONSTANT text[] := ARRAY['_field_job_price_snapshot_unit','_field_job_first_spray_day','_field_job_stock_price','_field_job_price_options',
    '_field_job_prices','_field_job_service_rate','_field_job_setup_payers','_field_job_split_picks','_field_job_pass_payers',
    '_field_job_share_line','_field_job_invoice_lines','_field_job_billing_answer','_field_job_usage_lines','_field_job_ready_reasons',
    '_field_job_rate_snapshot_customer','_field_job_tank_unit_changed','_field_job_supplied_amounts','_field_job_billed_quantities',
    '_field_job_billable','_field_job_billable_changed'];
  v_office CONSTANT text[] := ARRAY['preview_field_job_invoices','choose_field_job_billing','confirm_field_job_zero_price','decide_field_job_product'];
  v_grant record;
BEGIN
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname = ANY (v_private||v_office)) <> 24 THEN
    RAISE EXCEPTION 'FIELD_BILLING_POSTFLIGHT: a function is missing or overloaded';
  END IF;
  -- Default privileges can give a new function to a login the lines above do not name (a reporting login): it loses it here.
  FOR v_grant IN SELECT DISTINCT p.oid::regprocedure AS fn, a.grantee::regrole AS login
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.pronamespace='public'::regnamespace AND p.proname = ANY (v_private||v_office) AND a.grantee NOT IN (0, p.proowner)
       AND NOT (p.proname = ANY (v_office) AND a.grantee = 'authenticated'::regrole) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s', v_grant.fn, v_grant.login);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
       WHERE p.pronamespace='public'::regnamespace AND p.proname = ANY (v_private||v_office) AND a.grantee <> p.proowner
         AND NOT (p.proname = ANY (v_office) AND a.grantee <> 0 AND a.grantee = 'authenticated'::regrole))
     OR EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN unnest(ARRAY['anon','authenticated','service_role']) r(role)
       WHERE p.pronamespace='public'::regnamespace AND p.proname = ANY (v_private||v_office)
         AND has_function_privilege(r.role, p.oid, 'EXECUTE') IS DISTINCT FROM (p.proname = ANY (v_office) AND r.role = 'authenticated')) THEN
    RAISE EXCEPTION 'FIELD_BILLING_POSTFLIGHT: a function has the wrong grants';
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid='public.field_job_billing_choices'::regclass)
     OR EXISTS (SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
          WHERE c.oid='public.field_job_billing_choices'::regclass AND a.grantee<>c.relowner)
     OR EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) r(role)
          WHERE has_any_column_privilege(r.role,'public.field_job_billing_choices','SELECT, INSERT, UPDATE, REFERENCES')) THEN
    RAISE EXCEPTION 'FIELD_BILLING_POSTFLIGHT: the choices table is open to a login';
  END IF;
  IF (SELECT count(*) FROM pg_trigger t WHERE t.tgenabled='O'
       AND ((t.tgrelid='public.field_job_billing_choices'::regclass AND t.tgname='field_job_billing_choices_append_only')
         OR (t.tgrelid='public.field_job_price_snapshots'::regclass AND t.tgname='field_job_price_snapshots_unit')
         OR (t.tgrelid='public.field_job_service_rate_snapshots'::regclass AND t.tgname='field_job_service_rate_snapshots_customer'))) <> 3 THEN
    RAISE EXCEPTION 'FIELD_BILLING_POSTFLIGHT: a trigger is missing or switched off';
  END IF;
END
$postflight$;
