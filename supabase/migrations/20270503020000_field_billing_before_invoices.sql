-- Field job billing: what must be in place before PR 2 makes invoices. Writes no invoice.
-- Contract: docs/plans/field-application/CONTRACT-field-billing.md, "Before PR 2". Issue #4654.
--
--   1. save_job is the only writer of a job's payer split (job_field_shares).
--   2. The preview works out once what no split can change, so many differing splits no longer slow it down.
--   3. The ready list gives the preview's whole answer: "nothing to bill" and a line too large to bill included.
--   4. "Use the job's split" is refused on a field where it already matches Field Setup.
--   5. A correction that only confirms a $0 price shows "Usage changed".
--   6. A quantity decision's retry key stays used for good, and has an index.
--   7. Job usage describes every product that bills at $0 the same way, whatever makes it $0.
--
-- No price, rate, split, stock or invoice rule changes: every job's bill is the same as before. The preview's answer, and its
-- state, change only where it offered a split pick the save refuses, hid an impossible quantity behind another question, or asked
-- for a catalog cost on a job whose whole total is $0.
--
-- ACCESS CHANGE: section 1 takes direct write grants and policies away from the API roles on an existing table. Nothing is
-- widened. The app, in production too, writes the table only through save_job.
--
-- ROLLBACK: scripts/smoke/field-billing-before-invoices-reverse.sql (puts the nine bodies back; the direct writes stay
-- closed). Run it before field-billing-preview-reverse.sql. Its header says how to apply this file again.
-- Section 1 as it was, should the direct writes ever have to come back (as a new migration; it widens access):
--   GRANT INSERT, UPDATE, DELETE ON public.job_field_shares TO authenticated;
--   GRANT INSERT, UPDATE, DELETE, TRUNCATE ON public.job_field_shares TO service_role;
--   CREATE POLICY job_field_shares_insert ON public.job_field_shares FOR INSERT TO authenticated WITH CHECK (is_admin() OR is_sales_rep());
--   CREATE POLICY job_field_shares_update ON public.job_field_shares FOR UPDATE TO authenticated USING (is_admin() OR is_sales_rep()) WITH CHECK (is_admin() OR is_sales_rep());
--   CREATE POLICY job_field_shares_delete ON public.job_field_shares FOR DELETE TO authenticated USING (is_admin() OR is_sales_rep());
-- actor-binding-check: exempt (no public RPC takes an actor; callers are read from auth.uid())

SET LOCAL lock_timeout = '5s';
-- Policy text prints is_admin() without its schema only when public is on the path; the preflight compares that text.
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE _field_billing_before_invoices_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE v_names text; v_writers text;
BEGIN
  IF (SELECT transaction_id FROM _field_billing_before_invoices_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'FIELD_BILLING_2_PREFLIGHT: run this file as one transaction';
  END IF;
  IF to_regprocedure('public._field_job_billing_answer(uuid)') IS NULL OR to_regclass('public.field_job_billing_choices') IS NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_2_PREFLIGHT: apply 20270502150000 (the billing preview) first';
  END IF;
  IF to_regprocedure('public._field_job_bill_basis(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_2_PREFLIGHT: this migration was already applied';
  END IF;
  -- The bodies replaced below must be the reviewed ones, each with one overload.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('_field_job_pass_payers', 'public._field_job_pass_payers(uuid,uuid)', '3bf6b2978b27792554ae557b78b42382'),
      ('_field_job_invoice_lines', 'public._field_job_invoice_lines(uuid,uuid)', 'bffaf675f724d1c06dd35cf2ecd4202e'),
      ('_field_job_ready_reasons', 'public._field_job_ready_reasons(uuid)', 'b247c8785ef7947b5f52b0f9617164b7'),
      ('_field_job_billing_answer', 'public._field_job_billing_answer(uuid)', 'ae511d4ea43cdaf6f83fe47d42fba4dd'),
      ('_field_job_usage_lines', 'public._field_job_usage_lines(uuid)', '8d0c3e9e93199d6233e6fe26c7525ca8'),
      ('_field_job_billable', 'public._field_job_billable(uuid)', 'b87cc8348e53523133b3c8057492afed'),
      ('_field_job_billable_changed', 'public._field_job_billable_changed(jsonb,jsonb,jsonb,jsonb)', 'a7578d6c81f4afb0f2cc57dbbad92e98'),
      ('decide_field_job_product', 'public.decide_field_job_product(uuid,uuid,text,text,numeric,text,text)', '3704ae3fd9e25a0c21e7b56a33c429bf'),
      ('choose_field_job_billing', 'public.choose_field_job_billing(uuid,text,text,uuid,text,text,text,text)', 'd4ea1df5e0d1c9409387331a61d7e3ff')
    ) AS pin(fn, sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5 OR NOT p.prosecdef
      OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_2_PREFLIGHT: a replaced function is not the reviewed body: %', v_names;
  END IF;
  -- The write policies dropped below must be the recorded ones, and the only ones. None at all is right only when the direct
  -- writes are closed already: this file was applied and undone, and its undo leaves them closed.
  SELECT string_agg(policyname || ':' || cmd || ':' || roles::text || ':' || coalesce(qual, '-') || ':' || coalesce(with_check, '-'), ' | ' ORDER BY policyname)
    INTO v_names FROM pg_policies WHERE schemaname = 'public' AND tablename = 'job_field_shares' AND cmd <> 'SELECT';
  IF v_names IS NULL AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) a(role), unnest(ARRAY['INSERT','UPDATE','DELETE','TRUNCATE']) w(priv)
       WHERE has_table_privilege(a.role, 'public.job_field_shares', w.priv)) THEN
    NULL;
  ELSIF v_names IS DISTINCT FROM 'job_field_shares_delete:DELETE:{authenticated}:(is_admin() OR is_sales_rep()):-'
      || ' | job_field_shares_insert:INSERT:{authenticated}:-:(is_admin() OR is_sales_rep())'
      || ' | job_field_shares_update:UPDATE:{authenticated}:(is_admin() OR is_sales_rep()):(is_admin() OR is_sales_rep())' THEN
    RAISE EXCEPTION 'FIELD_BILLING_2_PREFLIGHT: the job_field_shares write policies are not the recorded ones: %', COALESCE(v_names, 'none');
  END IF;
  -- A function that runs as its caller and writes the table would break once the grants go (20270303110000 checks the same way).
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_writers
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND NOT p.prosecdef
     AND (p.prosrc || ' ' || coalesce(pg_get_function_sqlbody(p.oid), '')) ~* '(update|insert\s+into|delete\s+from|merge\s+into|truncate(\s+table)?)\s+(only\s+)?("?public"?\.)?"?job_field_shares\M';
  IF v_writers IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_2_PREFLIGHT: these caller-rights functions write job_field_shares: %', v_writers;
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------------------------------------------
-- 1. save_job (owner rights) is the only writer of a job's payer split, as 20270303110000 did for jobs and job_fields; here the
--    service role's writes go too (nothing uses them). The split decides who pays, so it changes only through the save that
--    checks the job, its version and its totals. Reading is unchanged, and so is the trigger that refuses a change once the
--    job is invoiced.
-- ---------------------------------------------------------------------------------------------------------------
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.job_field_shares FROM PUBLIC, anon, authenticated, service_role;
DO $column_revoke$
DECLARE v_cols text;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO v_cols
    FROM pg_attribute WHERE attrelid = 'public.job_field_shares'::regclass AND attnum > 0 AND NOT attisdropped;
  EXECUTE format('REVOKE INSERT (%1$s), UPDATE (%1$s) ON public.job_field_shares FROM PUBLIC, anon, authenticated, service_role', v_cols);
END
$column_revoke$;
DROP POLICY IF EXISTS job_field_shares_insert ON public.job_field_shares;
DROP POLICY IF EXISTS job_field_shares_update ON public.job_field_shares;
DROP POLICY IF EXISTS job_field_shares_delete ON public.job_field_shares;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. The one calculation in two halves: _field_job_bill_basis reads everything no split pick can change, and both answers
--    for who pays each pass; _field_job_split_bill turns that into each payer's lines. The preview reads the basis once and
--    asks the second half again for each field whose job split differs.
-- ---------------------------------------------------------------------------------------------------------------

-- Who pays each kept pass, both ways: Field Setup's answer for every pass, and the job's own split for each field where it
-- can be used. in_use marks the answer the office's picks choose now; can_switch marks a field that has both.
CREATE FUNCTION public._field_job_payer_options(p_job_id uuid)
RETURNS TABLE(record_field_id uuid, field_id uuid, spray_day date, acres numeric, customer_id uuid, product_share numeric,
  application_share numeric, source text, version_id uuid, in_use boolean, can_switch boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH k AS MATERIALIZED (SELECT p.field_id, p.picked FROM public._field_job_split_picks(p_job_id) p WHERE p.usable)
  SELECT s.*, k.picked IS NOT TRUE, k.field_id IS NOT NULL
    FROM public._field_job_setup_payers(p_job_id) s LEFT JOIN k ON k.field_id = s.field_id
  UNION ALL
  SELECT f.id, f.field_id, COALESCE(r.spray_date, r.application_date), f.applied_acres, js.customer_id,
         js.split_pct::numeric(60,40) / js.total, js.split_pct::numeric(60,40) / js.total, 'job_split', NULL, k.picked, true
    FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
    JOIN k ON k.field_id = f.field_id
    JOIN (SELECT x.field_id, x.customer_id, x.split_pct, sum(x.split_pct) OVER (PARTITION BY x.field_id) AS total
            FROM public.job_field_shares x WHERE x.job_id = p_job_id) js ON js.field_id = f.field_id
   WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
$function$;
REVOKE ALL ON FUNCTION public._field_job_payer_options(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Who pays each kept pass after the office's split picks. p_flip_field gives the other answer for that one field.
CREATE OR REPLACE FUNCTION public._field_job_pass_payers(p_job_id uuid, p_flip_field uuid DEFAULT NULL)
RETURNS TABLE(record_field_id uuid, field_id uuid, spray_day date, acres numeric, customer_id uuid, product_share numeric,
  application_share numeric, source text, version_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT o.record_field_id, o.field_id, o.spray_day, o.acres, o.customer_id, o.product_share, o.application_share, o.source, o.version_id
    FROM public._field_job_payer_options(p_job_id) o
   WHERE o.in_use <> (o.can_switch AND o.field_id IS NOT DISTINCT FROM p_flip_field)
$function$;
REVOKE ALL ON FUNCTION public._field_job_pass_payers(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The job's lines, passes and tanks, and who pays both ways, as jsonb (which keeps every numeric exact). Private: it holds costs.
CREATE FUNCTION public._field_job_bill_basis(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH j AS (SELECT * FROM public.jobs WHERE id = p_job_id
  ), svc AS MATERIALIZED (SELECT * FROM public._field_job_service_rate(p_job_id)
  ), passes AS MATERIALIZED (
    SELECT f.id AS record_field_id, f.applied_acres AS acres,
           COALESCE((SELECT sum(s.applied_acres) FROM public.job_applied_record_segments s WHERE s.record_field_id = f.id AND s.applied_acres > 0), 0) AS tank_acres
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
  ), segs AS MATERIALIZED (
    SELECT s.record_field_id, s.load_id, s.applied_acres AS acres FROM public.job_applied_record_segments s
     WHERE s.applied_acres > 0 AND s.record_field_id IN (SELECT p.record_field_id FROM passes p)
  ), tank_acres AS (
    -- Every job's kept acres on each of this job's tanks, as 2.5 counts them.
    SELECT s.load_id, sum(s.applied_acres) AS acres
      FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id = s.record_field_id
      JOIN public.job_applied_records r ON r.id = f.application_record_id
     WHERE r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres > 0 AND s.load_id IN (SELECT g.load_id FROM segs g)
     GROUP BY s.load_id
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
    -- An amount or quantity too large to be real is left blank: the job is then not complete and is never billed.
    SELECT 'product' AS kind, u.*, CASE WHEN u.qty * u.price < 1e15 THEN round(round(u.qty, 8) * u.price)::bigint END AS cents,
           CASE WHEN u.qty < 1e11 THEN GREATEST(CASE WHEN u.cs THEN 1 ELSE 0 END, round(round(u.qty, 8) * 10000))::bigint END AS units
      FROM u WHERE u.qty IS NULL OR u.qty > 0
    UNION ALL
    SELECT 'service', NULL, false, svc.service_name, 'ac', svc.acres, 'sprayed', svc.rate_cents, svc.source,
           (SELECT NULLIF(s.cost_per_acre_cents, 0)::bigint FROM public.application_services s WHERE s.id = svc.service_id), false, false,
           CASE WHEN svc.acres * svc.rate_cents < 1e15 THEN round(svc.acres * svc.rate_cents)::bigint END, round(svc.acres * 10000)::bigint
      FROM svc WHERE svc.billed AND svc.acres > 0
  )
  SELECT jsonb_build_object('customer_id', j.customer_id,
    'lines', COALESCE((SELECT jsonb_agg(to_jsonb(l)) FROM lines l), '[]'::jsonb),
    'passes', COALESCE((SELECT jsonb_agg(to_jsonb(p)) FROM passes p), '[]'::jsonb),
    'segs', COALESCE((SELECT jsonb_agg(to_jsonb(g)) FROM segs g), '[]'::jsonb),
    'tank_acres', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM tank_acres t), '[]'::jsonb),
    'used', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public._field_job_tank_used(ARRAY(SELECT DISTINCT g.load_id FROM segs g)) t), '[]'::jsonb),
    'pay', COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM public._field_job_payer_options(p_job_id) o), '[]'::jsonb))
    FROM j
$function$;
REVOKE ALL ON FUNCTION public._field_job_bill_basis(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Each payer's lines, fields and acres from a basis; p_flip_field gives the other split answer for that one field. Everything
-- section 3c of 20270502150000 says about the calculation holds here: this is its text, reading the basis.
CREATE FUNCTION public._field_job_split_bill(p_basis jsonb, p_flip_field uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH j AS (SELECT (p_basis->>'customer_id')::uuid AS customer_id WHERE p_basis IS NOT NULL
  ), pay AS MATERIALIZED (
    SELECT o.record_field_id, o.field_id, o.acres, o.customer_id, o.product_share, o.application_share
      FROM jsonb_to_recordset(p_basis->'pay') AS o(record_field_id uuid, field_id uuid, acres numeric, customer_id uuid,
        product_share numeric, application_share numeric, in_use boolean, can_switch boolean)
     WHERE o.in_use <> (o.can_switch AND o.field_id IS NOT DISTINCT FROM p_flip_field)
  ), passes AS MATERIALIZED (SELECT * FROM jsonb_to_recordset(p_basis->'passes') AS p(record_field_id uuid, acres numeric, tank_acres numeric)
  ), segs AS MATERIALIZED (SELECT * FROM jsonb_to_recordset(p_basis->'segs') AS g(record_field_id uuid, load_id uuid, acres numeric)
  ), tank_acres AS MATERIALIZED (SELECT * FROM jsonb_to_recordset(p_basis->'tank_acres') AS t(load_id uuid, acres numeric)
  ), used AS MATERIALIZED (SELECT * FROM jsonb_to_recordset(p_basis->'used') AS t(load_id uuid, product_id uuid, customer_supplied boolean, used numeric)
  ), lines AS MATERIALIZED (
    SELECT * FROM jsonb_to_recordset(p_basis->'lines') AS l(kind text, product_id uuid, cs boolean, product_name text, unit text, qty numeric,
      billed_as text, price bigint, price_source text, cost bigint, unsaved boolean, no_cost boolean, cents bigint, units bigint)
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
        'fields', (SELECT jsonb_agg(jsonb_build_object('field_id', f.field_id, 'field_name', fl.field_name,
              'acres', round(CASE WHEN EXISTS (SELECT 1 FROM shared v WHERE v.kind = 'service' AND v.customer_id = c.id) THEN f.application_acres ELSE f.product_acres END, 4),
              'product_acres', round(f.product_acres, 4), 'application_acres', round(f.application_acres, 4))
              ORDER BY fl.field_name, f.field_id)
            FROM (SELECT p.field_id, sum(p.acres * p.product_share) AS product_acres, sum(p.acres * p.application_share) AS application_acres
                    FROM pay p WHERE p.customer_id = c.id GROUP BY p.field_id) f LEFT JOIN public.fields fl ON fl.id = f.field_id),
        'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', s.kind, 'product_id', s.product_id, 'name', s.product_name,
              'customer_supplied', s.cs, 'unit', s.unit, 'quantity', round(s.units / 10000.0, 4), 'billed_as', s.billed_as,
              'unit_price_cents', s.price, 'amount_cents', s.cents) ORDER BY s.kind, s.product_name, s.product_id, s.cs)
            FROM shared s WHERE s.customer_id = c.id), '[]'::jsonb))
        ORDER BY (c.id = j.customer_id) DESC, c.farm_name, c.id)
      FROM acre_weights a JOIN public.customers c ON c.id = a.customer_id
      CROSS JOIN LATERAL (SELECT COALESCE(sum(s.cents), 0) AS cents FROM shared s WHERE s.customer_id = c.id) t), '[]'::jsonb),
    'costs', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', l.kind, 'product_id', l.product_id, 'unit_cost_cents', l.cost,
        'cost_cents', round(round(l.qty, 8) * l.cost), 'below_cost', COALESCE(l.price < l.cost, false), 'no_cost_item', l.no_cost) ORDER BY l.kind, l.product_name, l.product_id)
        FROM lines l WHERE NOT l.cs), '[]'::jsonb))
    FROM j CROSS JOIN done d
$function$;
REVOKE ALL ON FUNCTION public._field_job_split_bill(jsonb,uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The one calculation (R1-R9) for one job, as before; PR 2's writer calls this.
CREATE OR REPLACE FUNCTION public._field_job_invoice_lines(p_job_id uuid, p_flip_field uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT public._field_job_split_bill(public._field_job_bill_basis(p_job_id), p_flip_field)
$function$;
REVOKE ALL ON FUNCTION public._field_job_invoice_lines(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Why a job cannot be billed: the open questions, then what the job's total says. The preview and the ready list both
--    answer with the two together.
-- ---------------------------------------------------------------------------------------------------------------

-- 20270502150000's _field_job_ready_reasons, unchanged: every question that is asked before the total is known.
CREATE FUNCTION public._field_job_open_questions(p_job_id uuid)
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
REVOKE ALL ON FUNCTION public._field_job_open_questions(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The open questions plus what the calculation says: nothing to bill, or a line with an impossible amount. A missing catalog cost
-- is asked for so that invoice lines can record it (R9); a job whose whole total is $0 makes none, so there it is not asked.
CREATE FUNCTION public._field_job_total_reasons(p_questions jsonb, p_calc jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_reasons jsonb := p_questions;
BEGIN
  IF (p_calc->>'complete')::boolean AND (p_calc->>'total_cents')::bigint = 0
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_reasons) r WHERE r->>'code' <> 'COST_MISSING') THEN
    v_reasons := jsonb_build_array(jsonb_build_object('code', 'NOTHING_TO_BILL'));
  ELSIF NOT (p_calc->>'complete')::boolean THEN
    -- Beside the reasons above, each line that is blank although everything it is made of is known: an impossible amount. A
    -- quantity still undecided, or a price or rate still asked for, has its own question above. Never ready.
    v_reasons := v_reasons || COALESCE((SELECT jsonb_agg(jsonb_build_object('code', 'AMOUNT_NOT_SETTLED', 'product_id', l->'product_id', 'product_name', l->'name')
          ORDER BY l->>'name', l->>'product_id', l->>'customer_supplied')
      FROM jsonb_array_elements(p_calc->'lines') l
     WHERE CASE WHEN l->>'quantity' IS NULL THEN l->>'billed_as' IS NOT NULL
                ELSE l->>'amount_cents' IS NULL AND l->>'unit_price_cents' IS NOT NULL AND NOT (l->>'customer_supplied')::boolean END
       -- A customer's own product with an unknown amount is one of the questions above.
       AND NOT ((l->>'customer_supplied')::boolean AND EXISTS (SELECT 1 FROM jsonb_array_elements(p_questions) r
         WHERE r->>'code' = 'AMOUNT_NOT_SETTLED' AND r->>'product_id' = l->>'product_id'))), '[]'::jsonb);
    IF v_reasons = '[]'::jsonb THEN v_reasons := jsonb_build_array(jsonb_build_object('code', 'AMOUNT_NOT_SETTLED')); END IF;
  END IF;
  RETURN v_reasons;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_job_total_reasons(jsonb,jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Why this job cannot be billed yet; empty when ready. The whole list, for field_job_billing_ready, get_field_job_usage and PR 2.
CREATE OR REPLACE FUNCTION public._field_job_ready_reasons(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT public._field_job_total_reasons(public._field_job_open_questions(p_job_id), public._field_job_invoice_lines(p_job_id))
$function$;
REVOKE ALL ON FUNCTION public._field_job_ready_reasons(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The preview's whole answer with its state, as in 20270502150000; it now reads the basis once and takes its reasons from above,
-- and can_use_job_split is true only where choose_field_job_billing takes the pick (section 4): on a closed job not invoiced yet.
CREATE OR REPLACE FUNCTION public._field_job_billing_answer(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_job public.jobs%ROWTYPE; v_basis jsonb; v_calc jsonb; v_answer jsonb; v_reasons jsonb; v_behind jsonb;
BEGIN
  SELECT * INTO v_job FROM public.jobs WHERE id = p_job_id;
  v_basis := public._field_job_bill_basis(p_job_id);
  v_calc := public._field_job_split_bill(v_basis);
  v_reasons := public._field_job_total_reasons(public._field_job_open_questions(p_job_id), v_calc);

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
        'using', CASE WHEN k.picked THEN 'job_split' ELSE 'field_setup' END, 'differs', k.differs,
        'can_use_job_split', k.usable AND k.differs AND v_job.status = 'completed' AND v_job.invoice_id IS NULL,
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
            FROM jsonb_array_elements(public._field_job_split_bill(v_basis, k.field_id)->'payers') e) END)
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

-- ---------------------------------------------------------------------------------------------------------------
-- 4. choose_field_job_billing: 20270502150000's body with one more refusal, "use the job's split" where it changes nothing, and
--    the caller's own saved choice answering its retry before the shared receipts, as in section 6.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.choose_field_job_billing(p_job_id uuid, p_state text, p_kind text, p_target_id uuid, p_value text,
  p_reason text DEFAULT NULL, p_idempotency_key text DEFAULT NULL, p_source text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb;
  v_from text:=lower(NULLIF(btrim(p_source),'')); v_row public.field_job_billing_choices%ROWTYPE; v_value text:=btrim(p_value); v_reason text:=CASE WHEN p_reason ~ '[[:alnum:]]' THEN btrim(p_reason) END;
  v_choice text; v_cents bigint; v_source text; v_quote text; v_price record; v_service record; v_split record;
  v_day date; v_unit text; v_service_id uuid; v_basis text; v_quantity numeric; v_found boolean;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before choosing a price.'; END IF;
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
  -- The caller's own saved choice answers its retry first: once its receipt expired, another action can hold the key.
  SELECT * INTO v_row FROM public.field_job_billing_choices c
   WHERE c.decided_by=v_actor AND c.idempotency_key=p_idempotency_key AND c.request_fingerprint=v_fp AND c.job_id=p_job_id;
  IF FOUND THEN
    RETURN jsonb_build_object('success',true,'job_id',v_row.job_id,'kind',v_row.kind,'target_id',COALESCE(v_row.product_id,v_row.field_id),
      'choice_id',v_row.id,'choice',v_row.choice,'value_cents',v_row.value_cents,'source',v_row.source);
  END IF;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'choose_field_job_billing',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=p_job_id FOR NO KEY UPDATE;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'choose_field_job_billing',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  -- The key kept on the row: any other use of it, by anyone, is refused for good (the retry check above holds a lock on the
  -- key, and a second copy of this same request returned there).
  IF EXISTS (SELECT 1 FROM public.field_job_billing_choices c WHERE c.idempotency_key=p_idempotency_key) THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for a different choice';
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
    -- A pick that changes nothing today would hold the old payers if Field Setup were corrected later (R6).
    IF v_choice='job_split' AND NOT v_split.differs THEN
      RAISE EXCEPTION 'FIELD_BILLING_SPLIT_SAME: The job''s split for that field already matches Field Setup, so there is nothing to choose.';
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

-- ---------------------------------------------------------------------------------------------------------------
-- 5. "Usage changed" also when a correction confirms a $0 price and nothing else, or loses one (the first spray day moved, so
--    the $0 has to be given again). The list a correction keeps at Start and at Finish now says whether each product bills at
--    $0, and says it alike for every product that does.
-- ---------------------------------------------------------------------------------------------------------------
-- has_price: the product has a price above zero, or its price question is not "is this free?". zero_price_confirmed: it bills at
-- $0 for this billed quantity; false when the quantity is undecided or 0, because then nothing bills. Both now come from the price
-- alone, so neither one tells one $0 product from another.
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
         COALESCE(pr.status IN ('pick_needed','unit_changed') OR pr.price_cents > 0, false),
         COALESCE(pr.status = 'ok' AND pr.price_cents = 0 AND l.billable > 0, false),
         md5(concat_ws('|', l.product_id::text, l.cs::text, COALESCE(l.planned::text, '-'), COALESCE(l.actual::text, '-'), COALESCE(l.dec_id::text, '-'),
           COALESCE(pr.price_day::text, '-'), (SELECT j.customer_id::text FROM public.jobs j WHERE j.id = p_job_id), COALESCE(p.inventory_unit, '-'),
           COALESCE((SELECT c.id::text FROM public.field_job_billing_choices c WHERE c.job_id = p_job_id AND c.kind = 'price' AND c.product_id = l.product_id
             AND NOT l.cs ORDER BY c.decided_at DESC, c.id DESC LIMIT 1), '-')))
    FROM public._field_job_billed_quantities(p_job_id) l JOIN public.products p ON p.id = l.product_id
    LEFT JOIN public._field_job_prices(p_job_id) pr ON pr.product_id = l.product_id AND NOT l.cs
   ORDER BY p.product_name, l.product_id, l.cs
$function$;
REVOKE ALL ON FUNCTION public._field_job_usage_lines(uuid) FROM PUBLIC, anon, authenticated, service_role;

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
-- 6. decide_field_job_product: 2.5's body, but the key kept on the row is one person's one action for good, as in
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
-- 7. Grants and checks.
-- ---------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.choose_field_job_billing(uuid,text,text,uuid,text,text,text,text),
  public.decide_field_job_product(uuid,uuid,text,text,numeric,text,text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.choose_field_job_billing(uuid,text,text,uuid,text,text,text,text),
  public.decide_field_job_product(uuid,uuid,text,text,numeric,text,text) TO authenticated;

DO $postflight$
DECLARE r record;
BEGIN
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prosecdef
       AND p.proname IN ('_field_job_payer_options','_field_job_pass_payers','_field_job_bill_basis','_field_job_split_bill','_field_job_invoice_lines',
         '_field_job_open_questions','_field_job_total_reasons','_field_job_ready_reasons','_field_job_billing_answer','_field_job_billable',
         '_field_job_billable_changed','_field_job_usage_lines','choose_field_job_billing','decide_field_job_product')) <> 14 THEN
    RAISE EXCEPTION 'FIELD_BILLING_2_POSTFLIGHT: a function is missing or overloaded';
  END IF;
  -- Every private helper: no API role may run it (they return costs and other people's jobs).
  IF EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN unnest(ARRAY['anon','authenticated','service_role']) a(role)
       WHERE p.pronamespace='public'::regnamespace
         AND p.proname IN ('_field_job_payer_options','_field_job_pass_payers','_field_job_bill_basis','_field_job_split_bill','_field_job_invoice_lines',
           '_field_job_open_questions','_field_job_total_reasons','_field_job_ready_reasons','_field_job_billing_answer','_field_job_billable',
           '_field_job_billable_changed','_field_job_usage_lines')
         AND has_function_privilege(a.role, p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'FIELD_BILLING_2_POSTFLIGHT: a private helper is executable by an API role';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
         AND p.proname IN ('choose_field_job_billing','decide_field_job_product')
         AND (NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE')
           OR has_function_privilege('service_role', p.oid, 'EXECUTE'))) THEN
    RAISE EXCEPTION 'FIELD_BILLING_2_POSTFLIGHT: a public function has the wrong grants';
  END IF;
  FOR r IN SELECT a.role, w.priv FROM unnest(ARRAY['anon','authenticated','service_role']) a(role), unnest(ARRAY['INSERT','UPDATE','DELETE','TRUNCATE']) w(priv) LOOP
    IF has_table_privilege(r.role, 'public.job_field_shares', r.priv)
       OR (r.priv IN ('INSERT','UPDATE') AND has_any_column_privilege(r.role, 'public.job_field_shares', r.priv)) THEN
      RAISE EXCEPTION 'FIELD_BILLING_2_POSTFLIGHT: % can still % job_field_shares directly', r.role, r.priv;
    END IF;
  END LOOP;
  IF NOT has_table_privilege('authenticated', 'public.job_field_shares', 'SELECT')
     OR (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='job_field_shares' AND cmd='SELECT') <> 1
     OR (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='job_field_shares') <> 1 THEN
    RAISE EXCEPTION 'FIELD_BILLING_2_POSTFLIGHT: reading job_field_shares changed, or a write policy is left';
  END IF;
END
$postflight$;
