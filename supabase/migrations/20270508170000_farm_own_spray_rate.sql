-- 20270508170000_farm_own_spray_rate
-- On a tank job each farm that pays for the spraying is billed its own rate, as on every other job (Mason, 2026-12-31: "yes, each farm pays its own
-- spray rate"). Before, everyone paid the job customer's rate. Invented example: the job customer pays 8.00 an acre, the other farm 9.50; that farm's
-- 40 acres were billed 320.00, now 380.00.
-- Contract: docs/plans/2026-12-30-farm-own-price-level-CONTRACT.md, "Each farm's own spray rate" (S1 to S7). It replaces P10 there.
--
-- The job's customer still pays the rate stored on the first spray day. Another farm pays its own rate for the service and the job's season, else the
-- service's standard rate. A rate the office sets on the Billing tab is still for the whole job. Invoices and billing records already made are not touched.
-- No table, setting or row changes. The one new function is private. No function's arguments or grants change.
--
-- NEEDS FIRST: 20270508160000 (each farm's own price), whose bodies are pinned below. Otherwise this refuses and changes nothing.
-- caller-analysis: _field_job_bill_basis :: called by _field_job_billing_answer, _field_job_invoice_lines, _field_job_as_billed, _field_job_field_acres and invoice_field_job; same argument, one more key
-- caller-analysis: _field_job_split_bill :: called by _field_job_billing_answer, _field_job_invoice_lines and _field_job_as_billed; same arguments, one more key, and one on the service line
-- caller-analysis: _field_job_total_reasons :: called by _field_job_billing_answer and _field_job_ready_reasons; same arguments, one more key in the rate question
-- caller-analysis: _field_job_as_billed :: called only by _field_job_usage_changed; same arguments
-- caller-analysis: invoice_field_job :: called by the Billing tab's Make invoices; same arguments and grants
-- ROLLBACK: scripts/smoke/farm-own-spray-rate-reverse.sql (one transaction).

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE _farm_rate_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE v_wrong text;
BEGIN
  IF (SELECT transaction_id FROM _farm_rate_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'FARM_RATE_PREFLIGHT: run this file as one transaction';
  END IF;
  IF to_regprocedure('public._field_job_payer_rates(uuid)') IS NOT NULL THEN RAISE EXCEPTION 'FARM_RATE_PREFLIGHT: already applied'; END IF;
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_wrong FROM (VALUES
      ('public._field_job_bill_basis(uuid)', 'd96cb8bdf61e54481f640b284faf7733', '{postgres=X/postgres}'),
      ('public._field_job_split_bill(jsonb,uuid)', 'ad30685df16686c114e14f5a005bf219', '{postgres=X/postgres}'),
      ('public._field_job_total_reasons(jsonb,jsonb)', '9e3c562ee16acd5a55db2164fffce9db', '{postgres=X/postgres}'),
      ('public._field_job_as_billed(uuid,jsonb)', '479576770520a7631976ec9f30927f7d', '{postgres=X/postgres}'),
      ('public.invoice_field_job(uuid,text,text,text)', '30a4a2854805706369177a6359362f0c', '{postgres=X/postgres,authenticated=X/postgres}')) AS pin(sig, body_md5, acl)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5 OR p.proowner <> 'postgres'::regrole
      OR p.proacl::text IS DISTINCT FROM pin.acl;
  IF v_wrong IS NOT NULL THEN
    RAISE EXCEPTION 'FARM_RATE_PREFLIGHT: not the body, owner or grants this file was written against: %. Apply the files before it first, or find out what changed them.', v_wrong;
  END IF;
END
$preflight$;

-- What everyone who pays for spraying on a tank job, in either split answer, pays an acre by their own rate. The job's customer pays the rate stored
-- on the first spray day. Another farm pays its own rate for this service and the job's season, else the service's standard rate, read as an
-- ordinary job reads them (compute_application_service_fee). Nothing when the office set a rate: that one is everyone's. A missing or $0 rate is NULL (R3).
CREATE FUNCTION public._field_job_payer_rates(p_job_id uuid)
RETURNS TABLE(customer_id uuid, rate bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT y.customer_id, CASE WHEN y.customer_id = j.customer_id THEN s.rate_cents ELSE NULLIF(COALESCE(
           (SELECT r.rate_per_acre_cents FROM public.customer_application_rates r
             WHERE r.customer_id = y.customer_id AND r.application_service_id = s.service_id AND r.season = COALESCE(j.season, public.current_season())),
           (SELECT a.default_rate_per_acre_cents FROM public.application_services a WHERE a.id = s.service_id)), 0) END
    FROM public.jobs j CROSS JOIN public._field_job_service_rate(p_job_id) s
    CROSS JOIN (SELECT DISTINCT p.customer_id FROM public._field_job_payer_options(p_job_id) p WHERE p.application_share > 0) y
   WHERE j.id = p_job_id AND s.billed AND s.pick_id IS NULL
$function$;
REVOKE ALL ON FUNCTION public._field_job_payer_rates(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- What a bill is worked out from: 20270508160000's body with each payer's own rate. A rate still asked for leaves the line blank for everyone.
CREATE OR REPLACE FUNCTION public._field_job_bill_basis(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH j AS (SELECT * FROM public.jobs WHERE id = p_job_id
  ), prices AS MATERIALIZED (SELECT * FROM public._field_job_prices(p_job_id)
  ), svc AS MATERIALIZED (SELECT * FROM public._field_job_service_rate(p_job_id)
  ), u AS (
    SELECT l.product_id, l.customer_supplied AS cs, l.product_name, l.unit,
           CASE WHEN l.customer_supplied THEN sp.quantity ELSE l.billable END AS qty,
           CASE WHEN l.customer_supplied THEN sp.billed_as
                WHEN NOT l.flagged THEN 'planned' WHEN l.billable IS NOT NULL THEN l.decision_choice END AS billed_as,
           CASE WHEN l.customer_supplied THEN 0 ELSE pr.price_cents END AS price,
           CASE WHEN l.customer_supplied THEN 'customer_supplied' ELSE pr.source END AS price_source,
           CASE WHEN NOT l.customer_supplied THEN pr.cost_cents END AS cost,
           COALESCE(pr.source = 'job' AND pr.pick_id IS NULL, false) AS unsaved, COALESCE(pr.no_cost, false) AS no_cost,
           -- Its price is a question however the job is split. A payer without one price of their own is found by the sharing, for each split.
           -- A $0 the office gave that no longer holds stays a question under the other split too.
           COALESCE(pr.status = 'unit_changed' OR 'free_lapsed' = ANY (pr.pick_why) OR (pr.status <> 'ok' AND pr.pick_lapsed
             AND (SELECT c.value_cents FROM public.field_job_billing_choices c WHERE c.job_id = p_job_id AND c.kind = 'price' AND c.product_id = l.product_id ORDER BY c.decided_at DESC, c.id DESC LIMIT 1) = 0), false) AS asked
      FROM public._field_job_usage_lines(p_job_id) l
      LEFT JOIN prices pr ON pr.product_id = l.product_id AND NOT l.customer_supplied
      LEFT JOIN public._field_job_supplied_amounts(p_job_id) sp ON sp.product_id = l.product_id AND l.customer_supplied
  ), lines AS (
    -- A customer-supplied amount too small to print shows 0.0001, never nothing (R7).
    -- An amount or quantity too large to be real is left blank: the job is then not complete and is never billed.
    SELECT 'product' AS kind, u.*, a.cents, a.units
      FROM u CROSS JOIN LATERAL public._field_job_line_amounts(p_job_id, u.product_id, u.cs, u.unit, u.billed_as, u.qty, u.price) a WHERE u.qty IS NULL OR u.qty > 0
    UNION ALL
    SELECT 'service', NULL, false, svc.service_name, 'ac', svc.acres, 'sprayed', svc.rate_cents, svc.source,
           (SELECT NULLIF(s.cost_per_acre_cents, 0)::bigint FROM public.application_services s WHERE s.id = svc.service_id), false, false, svc.rate_cents IS NULL,
           a.cents, a.units
      FROM svc CROSS JOIN LATERAL public._field_job_line_amounts(p_job_id, NULL, false, 'ac', 'sprayed', svc.acres, svc.rate_cents) a WHERE svc.billed AND svc.acres > 0
  )
  SELECT jsonb_build_object('customer_id', j.customer_id,
    'lines', COALESCE((SELECT jsonb_agg(to_jsonb(l)) FROM lines l), '[]'::jsonb),
    -- What each payer pays by their own quote or level, on each field, in either split answer. None for a price the office picked, which is
    -- everyone's, or a product always given at $0.
    'own', COALESCE((SELECT jsonb_agg(to_jsonb(o) ORDER BY o.product_id, o.customer_id, o.field_id) FROM public._field_job_payer_prices(p_job_id) o
      JOIN prices pr ON pr.product_id = o.product_id WHERE pr.pick_id IS NULL AND NOT pr.no_cost), '[]'::jsonb),
    -- What each payer pays an acre for the spraying by their own rate, in either split answer. None for a rate the office set, which is everyone's.
    'own_rates', COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.customer_id) FROM public._field_job_payer_rates(p_job_id) r), '[]'::jsonb))
    || public._field_job_share_basis(p_job_id)
    FROM j
$function$;
REVOKE ALL ON FUNCTION public._field_job_bill_basis(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Each payer's lines: 20270508160000's body with the spraying shared at each payer's own rate, the same way as a product at each payer's own price.
CREATE OR REPLACE FUNCTION public._field_job_split_bill(p_basis jsonb, p_flip_field uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH j AS (SELECT (p_basis->>'customer_id')::uuid AS customer_id WHERE p_basis IS NOT NULL
  ), pay AS MATERIALIZED (
    SELECT o.record_field_id, o.field_id, o.acres, o.customer_id, o.product_share, o.application_share
      FROM jsonb_to_recordset(p_basis->'pay') AS o(record_field_id uuid, field_id uuid, acres numeric, customer_id uuid,
        product_share numeric, application_share numeric, in_use boolean, can_switch boolean)
     WHERE o.in_use <> (o.can_switch AND o.field_id IS NOT DISTINCT FROM p_flip_field)
  ), passes AS MATERIALIZED (SELECT * FROM jsonb_to_recordset(p_basis->'passes') AS p(record_field_id uuid, acres numeric, tank_acres numeric)
  ), lines AS MATERIALIZED (
    SELECT * FROM jsonb_to_recordset(p_basis->'lines') AS l(kind text, product_id uuid, cs boolean, product_name text, unit text, qty numeric,
      billed_as text, price bigint, price_source text, cost bigint, unsaved boolean, no_cost boolean, asked boolean, cents bigint, units bigint)
  ), acre_weights AS (
    SELECT p.customer_id, sum(p.acres * p.product_share) AS product_acres, sum(p.acres * p.application_share) AS application_acres
      FROM pay p GROUP BY p.customer_id
  ), split AS MATERIALIZED (SELECT * FROM public._field_job_line_weights(p_basis, p_flip_field)
  ), by_tank AS (SELECT DISTINCT s.product_id, s.cs FROM split s WHERE s.by_tank
  ), weights AS (SELECT s.kind, s.product_id, s.cs, s.customer_id, sum(s.weight) AS weight FROM split s GROUP BY s.kind, s.product_id, s.cs, s.customer_id
  ), own AS MATERIALIZED (
    -- One price per payer and product, read as a field invoice made by hand reads it: two quote prices, or a quote for some of their
    -- fields only, is never guessed. Only the fields they pay for this product on count. A row with no field is the price they were billed at. No rows: the line's one price is for everyone.
    SELECT o.product_id, o.customer_id, COALESCE(max(x.price), max(o.level_price)) AS price,
           bool_or(o.unclear) OR count(DISTINCT x.price) > 1 OR (bool_or(x.price IS NULL) AND bool_or(x.price IS NOT NULL)) AS unclear, bool_and(o.field_id IS NULL) AS billed
      FROM jsonb_to_recordset(p_basis->'own') AS o(product_id uuid, customer_id uuid, field_id uuid, prices bigint[], unclear boolean, level_price bigint)
      LEFT JOIN LATERAL unnest(o.prices) AS x(price) ON true
     WHERE o.field_id IS NULL OR EXISTS (SELECT 1 FROM split s WHERE s.kind = 'product' AND NOT s.cs AND s.product_id = o.product_id AND s.customer_id = o.customer_id AND s.field_id = o.field_id AND s.weight > 0)
     GROUP BY o.product_id, o.customer_id
    UNION ALL
    -- The spraying has no product: one rate per payer. No rows: the line's one rate is for everyone.
    SELECT NULL, r.customer_id, r.rate, false, false FROM jsonb_to_recordset(p_basis->'own_rates') AS r(customer_id uuid, rate bigint)
  ), owed AS MATERIALIZED (
    -- Each payer's price for each line. NULL for all of them while the line's price is a question, or one of them has no price of their own.
    SELECT e.kind, e.product_id, e.cs, e.customer_id, e.unclear, e.unpriced,
           CASE WHEN NOT (e.asked OR bool_or(e.unpriced) OVER (PARTITION BY e.kind, e.product_id, e.cs)) THEN e.price END AS price
      FROM (SELECT w.kind, w.product_id, w.cs, w.customer_id, l.asked IS TRUE AS asked, COALESCE(o.unclear, false) AS unclear,
                   COALESCE(o.unclear OR (COALESCE(o.price, 0) <= 0 AND NOT o.billed), false) AS unpriced, CASE WHEN o.customer_id IS NOT NULL THEN o.price ELSE l.price END AS price
              FROM lines l JOIN weights w ON w.kind = l.kind AND w.product_id IS NOT DISTINCT FROM l.product_id AND w.cs = l.cs AND w.weight > 0
              LEFT JOIN own o ON o.product_id IS NOT DISTINCT FROM l.product_id AND o.customer_id = w.customer_id AND NOT l.cs) e
  ), part AS MATERIALIZED (
    -- The whole line is shared once at each price somebody pays, and each payer is billed from the sharing at theirs. So a line at one
    -- price is shared as before.
    SELECT l.kind, l.product_id, l.cs, l.product_name, l.unit, l.billed_as, r.price, l.price_source, x.customer_id, x.cents, x.units, l.units AS line_units
      FROM lines l CROSS JOIN j
      CROSS JOIN LATERAL (SELECT DISTINCT e.price FROM owed e WHERE e.kind = l.kind AND e.product_id IS NOT DISTINCT FROM l.product_id AND e.cs = l.cs) r
      CROSS JOIN LATERAL (SELECT CASE WHEN r.price IS NOT DISTINCT FROM l.price THEN l.cents
        ELSE (SELECT a.cents FROM public._field_job_line_amounts(NULL, l.product_id, l.cs, l.unit, l.billed_as, l.qty, r.price) a) END AS cents) t
      CROSS JOIN LATERAL public._field_job_share_line(
        ARRAY(SELECT w.customer_id FROM weights w WHERE w.kind = l.kind AND w.product_id IS NOT DISTINCT FROM l.product_id AND w.cs = l.cs ORDER BY w.customer_id),
        ARRAY(SELECT w.weight FROM weights w WHERE w.kind = l.kind AND w.product_id IS NOT DISTINCT FROM l.product_id AND w.cs = l.cs ORDER BY w.customer_id),
        j.customer_id, t.cents, l.units) x
      JOIN owed e ON e.kind = l.kind AND e.product_id IS NOT DISTINCT FROM l.product_id AND e.cs = l.cs AND e.customer_id = x.customer_id AND e.price IS NOT DISTINCT FROM r.price
     -- A priced line that rounds to no cents is not made.
     WHERE NOT COALESCE(r.price > 0 AND t.cents = 0, false)
  ), shared AS MATERIALIZED (
    -- A share worth no cent at one farm's price is in that farm's quantity, and can have a line of its own at its own price. It counts once: what is
    -- over the line's quantity comes off the biggest share. The money stays.
    SELECT p.kind, p.product_id, p.cs, p.product_name, p.unit, p.billed_as, p.price, p.price_source, p.customer_id, p.cents,
           CASE WHEN p.units > 0 AND min(p.price) OVER o < max(p.price) OVER o AND row_number() OVER (PARTITION BY p.kind, p.product_id, p.cs ORDER BY p.units DESC, p.customer_id) = 1
                THEN GREATEST(1, p.units - GREATEST(0, sum(p.units) OVER o - p.line_units))::bigint ELSE p.units END AS units
      FROM part p WINDOW o AS (PARTITION BY p.kind, p.product_id, p.cs)
  ), summed AS MATERIALIZED (
    -- The job's line: its amount is what its payers are billed. NULL while one of them has no amount yet.
    SELECT l.*, p.one_price, p.only_rate, p.below, CASE WHEN p.one_price THEN l.cents WHEN p.known IS NOT TRUE THEN NULL ELSE p.cents END AS amount
      FROM lines l CROSS JOIN LATERAL (
        SELECT COALESCE(bool_and(e.price IS NOT DISTINCT FROM l.price AND NOT e.unclear), true) AS one_price,
               -- The spraying at one rate for every payer, which need not be the job customer's.
               CASE WHEN l.kind = 'service' AND count(e.price) = count(*) AND min(e.price) = max(e.price) THEN min(e.price) END AS only_rate,
               CASE WHEN count(*) = 0 THEN COALESCE(l.price < l.cost, false) ELSE COALESCE(bool_or(e.price < l.cost), false) END AS below,
               l.qty * max(e.price) < 1e15 AND bool_and(e.price IS NOT NULL) AS known, COALESCE(sum(s.cents), 0)::bigint AS cents
          FROM owed e LEFT JOIN shared s ON s.kind = e.kind AND s.product_id IS NOT DISTINCT FROM e.product_id AND s.cs = e.cs AND s.customer_id = e.customer_id
         WHERE e.kind = l.kind AND e.product_id IS NOT DISTINCT FROM l.product_id AND e.cs = l.cs) p
  ), line_fields AS MATERIALIZED (
    -- The fields each payer's own lines come from: for a line shared by tank, only where a tank that held the product was sprayed.
    SELECT DISTINCT s.customer_id, w.field_id
      FROM shared s JOIN split w ON w.kind = s.kind AND w.product_id IS NOT DISTINCT FROM s.product_id AND w.cs = s.cs AND w.customer_id = s.customer_id AND w.weight > 0
  ), done AS (
    SELECT NOT EXISTS (SELECT 1 FROM summed l WHERE l.units IS NULL OR (NOT l.cs AND l.amount IS NULL))
       AND NOT EXISTS (SELECT 1 FROM passes p WHERE NOT EXISTS (SELECT 1 FROM pay y WHERE y.record_field_id = p.record_field_id AND y.product_share > 0)
                         OR NOT EXISTS (SELECT 1 FROM pay y WHERE y.record_field_id = p.record_field_id AND y.application_share > 0)) AS complete
  )
  SELECT jsonb_build_object(
    'complete', d.complete,
    'total_cents', COALESCE((SELECT sum(s.cents) FROM shared s), 0),
    'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', l.kind, 'product_id', l.product_id, 'name', l.product_name,
        'customer_supplied', l.cs, 'unit', l.unit, 'quantity', round(l.units / 10000.0, 4), 'billed_as', l.billed_as,
        'unit_price_cents', CASE WHEN l.one_price OR l.kind = 'product' THEN l.price ELSE l.only_rate END,
        'price_source', CASE WHEN l.one_price OR l.kind = 'product' THEN l.price_source END, 'amount_cents', l.amount,
        'one_price', l.one_price OR l.only_rate IS NOT NULL,
        'below_cost', CASE WHEN NOT l.unsaved THEN l.below END, 'shared_by',
        CASE WHEN EXISTS (SELECT 1 FROM by_tank b WHERE b.product_id = l.product_id AND b.cs = l.cs) THEN 'tank' ELSE 'acres' END)
        -- Each payer at their own rate. Missing on a bill made before each farm paid its own rate or at a rate the office set: one rate for everyone.
        || CASE WHEN l.kind = 'service' AND jsonb_array_length(p_basis->'own_rates') > 0 THEN '{"own_rates": true}'::jsonb ELSE '{}'::jsonb END
        ORDER BY l.kind, l.product_name, l.product_id, l.cs) FROM summed l), '[]'::jsonb),
    -- Payers with no usable price of their own. unclear: their quotes do not give one.
    'unpriced', COALESCE((SELECT jsonb_agg(jsonb_build_object('unclear', e.unclear, 'product_id', e.product_id, 'product_name', l.product_name, 'customer_id', c.id, 'customer_name', c.farm_name)
        ORDER BY l.product_name, e.product_id, c.farm_name, c.id)
      FROM owed e JOIN lines l ON l.kind = e.kind AND l.product_id = e.product_id AND l.cs = e.cs JOIN public.customers c ON c.id = e.customer_id WHERE e.unpriced), '[]'::jsonb),
    -- Payers with no usable rate for the spraying.
    'unrated', COALESCE((SELECT jsonb_agg(c.farm_name ORDER BY c.farm_name, c.id) FROM owed e JOIN public.customers c ON c.id = e.customer_id
      WHERE e.kind = 'service' AND e.unpriced), '[]'::jsonb),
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
        'cost_cents', round(round(l.qty * l.cost, 6)), 'below_cost', l.below, 'no_cost_item', l.no_cost) ORDER BY l.kind, l.product_name, l.product_id)
        FROM summed l WHERE NOT l.cs), '[]'::jsonb))
    FROM j CROSS JOIN done d
$function$;
REVOKE ALL ON FUNCTION public._field_job_split_bill(jsonb,uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The questions from the total: 20270508160000's body, naming the farms with no usable rate.
CREATE OR REPLACE FUNCTION public._field_job_total_reasons(p_questions jsonb, p_calc jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
-- A payer whose quotes do not give one price, or the one without a price, is named in that product's price question.
DECLARE v_reasons jsonb := (SELECT COALESCE(jsonb_agg(CASE WHEN q.value->'why' ?| ARRAY['payer_quotes','payer_no_price'] THEN q.value || jsonb_build_object('payers', (
    SELECT jsonb_agg(u->'customer_name' ORDER BY u->>'customer_name', u->>'customer_id') FROM jsonb_array_elements(p_calc->'unpriced') u
     WHERE (u->>'unclear')::boolean = (q.value->'why' ? 'payer_quotes') AND u->>'product_id' = q.value->>'product_id')) ELSE q.value END ORDER BY q.n), '[]'::jsonb)
  FROM jsonb_array_elements(p_questions) WITH ORDINALITY q(value, n));
BEGIN
  -- A payer with no usable rate for the spraying is asked about like the job customer's own missing rate, by name.
  IF jsonb_array_length(p_calc->'unrated') > 0 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_reasons) r WHERE r->>'code' = 'SERVICE_RATE_NEEDED') THEN
    v_reasons := v_reasons || (SELECT jsonb_agg(jsonb_build_object('code', 'SERVICE_RATE_NEEDED', 'service_name', l->'name', 'payers', p_calc->'unrated'))
      FROM jsonb_array_elements(p_calc->'lines') l WHERE l->>'kind' = 'service');
  END IF;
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

-- The job's bill now, at the prices it was billed at: 20270508160000's body, with each payer at the rate on their own billed line.
CREATE OR REPLACE FUNCTION public._field_job_as_billed(p_job_id uuid, p_billed jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH b AS MATERIALIZED (SELECT public._field_job_bill_basis(p_job_id) AS basis
  ), today AS MATERIALIZED (
    SELECT l.* FROM b CROSS JOIN LATERAL jsonb_to_recordset(b.basis->'lines') AS l(kind text, product_id uuid, cs boolean, product_name text,
      unit text, qty numeric, billed_as text, price bigint, price_source text, cost bigint, unsaved boolean, no_cost boolean, asked boolean, cents bigint, units bigint)
  ), billed AS MATERIALIZED (
    SELECT w.* FROM jsonb_to_recordset(CASE WHEN jsonb_typeof(p_billed->'products') = 'array' THEN p_billed->'products' ELSE '[]'::jsonb END) AS w(product_id uuid, quantity numeric, billed_as text, price_cents bigint)
  ), was AS MATERIALIZED (
    SELECT (l->>'product_id')::uuid AS product_id, (l->>'customer_supplied')::boolean AS cs, lower(btrim(l->>'unit')) AS unit
      FROM jsonb_array_elements(p_billed->'lines') l WHERE l->>'kind' = 'product'
  ), paid AS MATERIALIZED (
    -- The price each payer was billed at, line by line.
    SELECT l->'product_id' AS product_id, p->'customer_id' AS customer_id, l->'unit_price_cents' AS price
      FROM jsonb_array_elements(p_billed->'payers') p CROSS JOIN LATERAL jsonb_array_elements(p->'lines') l
     WHERE l->>'kind' = 'product' AND NOT (l->>'customer_supplied')::boolean AND l->>'unit_price_cents' IS NOT NULL
  ), paid_rate AS MATERIALIZED (
    -- The same for the spraying, when it was billed at each payer's own rate: kept with the bill, also for a payer whose share came to no cent.
    SELECT r->'customer_id' AS customer_id, r->'rate' AS rate FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_billed->'service_rates') = 'array' THEN p_billed->'service_rates' ELSE '[]'::jsonb END) r
  ), crx AS MATERIALIZED (
    SELECT COALESCE(pr.status = 'unit_changed', false) OR lower(btrim(u.unit)) IS DISTINCT FROM COALESCE(b.unit, lower(btrim(u.unit))) AS unit_moved, u.product_id, u.product_name, u.unit, u.flagged AND u.billable IS NULL AS needs_pick,
           CASE w.billed_as WHEN 'planned' THEN u.planned WHEN 'actual' THEN u.actual WHEN 'typed' THEN w.quantity ELSE u.billable END AS qty, u.planned,
           COALESCE(w.billed_as, CASE WHEN u.flagged THEN u.decision_choice ELSE 'planned' END) AS billed_as,
           COALESCE(w.price_cents, pr.price_cents) AS price,
           -- No one price, but each payer has theirs: as billed, or for a product new on the bill as of now.
           COALESCE(pr.status = 'ok', false) OR EXISTS (SELECT 1 FROM paid y WHERE y.product_id = to_jsonb(u.product_id)) AS by_payer
      FROM public._field_job_usage_lines(p_job_id) u
      LEFT JOIN billed w ON w.product_id = u.product_id
      LEFT JOIN was b ON b.product_id = u.product_id AND NOT b.cs
      LEFT JOIN public._field_job_prices(p_job_id) pr ON pr.product_id = u.product_id
     WHERE NOT u.customer_supplied
  ), priced AS MATERIALIZED (
    SELECT 'product' AS kind, c.product_id, false AS cs, c.product_name, c.unit, c.qty, c.billed_as, c.price, false AS unsaved, a.cents, a.units
      FROM crx c CROSS JOIN LATERAL public._field_job_line_amounts(p_job_id, c.product_id, false, c.unit, c.billed_as, c.qty, c.price) a WHERE c.qty > 0 AND (c.price IS NOT NULL OR c.by_payer) AND NOT c.unit_moved
    UNION ALL
    SELECT t.kind, t.product_id, t.cs, t.product_name, t.unit, t.qty, t.billed_as, r.price, false, a.cents, a.units
      FROM today t CROSS JOIN LATERAL (SELECT CASE WHEN t.kind = 'service' THEN COALESCE((p_billed->>'service_rate_cents')::bigint, t.price, (SELECT max(y.rate::bigint) FROM paid_rate y)) ELSE t.price END AS price) r
      CROSS JOIN LATERAL public._field_job_line_amounts(p_job_id, t.product_id, t.cs, t.unit, t.billed_as, t.qty, r.price) a
     WHERE t.kind = 'service' OR (t.cs AND t.qty IS NOT NULL AND NOT EXISTS (SELECT 1 FROM was b WHERE b.cs AND b.product_id = t.product_id AND b.unit <> lower(btrim(t.unit))))
  ), one_price AS MATERIALIZED (
    -- Billed at one price for everybody: every product on a bill made before each farm paid its own price (its lines have no one_price), and one the office picked.
    SELECT to_jsonb(w.product_id) AS product_id FROM billed w WHERE w.price_cents IS NOT NULL AND (NOT p_billed->'lines' @? '$[*].one_price'
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_billed->'prices') r WHERE r->>'product_id' = w.product_id::text AND jsonb_typeof(r->'pick') = 'object'))
  ), own AS (
    SELECT jsonb_build_object('product_id', w.product_id, 'customer_id', w.customer_id, 'field_id', NULL, 'prices', '[]'::jsonb, 'unclear', false, 'level_price', w.price) AS o FROM paid w
    UNION ALL
    -- Whoever pays for a product only now pays their own price of today, unless it was billed at one price for everybody: then that one.
    SELECT o.value FROM b CROSS JOIN LATERAL jsonb_array_elements(b.basis->'own') o
     WHERE NOT EXISTS (SELECT 1 FROM one_price n WHERE n.product_id = o.value->'product_id') AND NOT EXISTS (SELECT 1 FROM paid w WHERE w.product_id = o.value->'product_id' AND w.customer_id = o.value->'customer_id')
  ), own_rate AS (
    SELECT jsonb_build_object('customer_id', y.customer_id, 'rate', y.rate) AS o FROM paid_rate y
    UNION ALL
    -- Whoever pays for the spraying only now pays their own rate of today, unless it was billed at one rate for everybody: then that one.
    SELECT o.value FROM b CROSS JOIN LATERAL jsonb_array_elements(b.basis->'own_rates') o
     WHERE (p_billed->'lines' @? '$[*].own_rates' OR NOT p_billed->'lines' @? '$[*] ? (@.kind == "service")') AND NOT EXISTS (SELECT 1 FROM paid_rate y WHERE y.customer_id = o.value->'customer_id')
  ), asked AS MATERIALIZED (
    SELECT b.basis || jsonb_build_object('own', COALESCE((SELECT jsonb_agg(w.o) FROM own w), '[]'::jsonb), 'own_rates', COALESCE((SELECT jsonb_agg(w.o) FROM own_rate w), '[]'::jsonb),
             'lines', COALESCE((SELECT jsonb_agg(to_jsonb(l)) FROM priced l WHERE l.units IS NOT NULL AND (l.cs OR l.cents IS NOT NULL OR (l.kind = 'product' AND l.price IS NULL))), '[]'::jsonb)) AS basis FROM b
  ), shared AS MATERIALIZED (SELECT public._field_job_split_bill(k.basis) AS bill FROM asked k
  ), unpriced AS MATERIALIZED (
    SELECT DISTINCT (u->>'product_id')::uuid AS product_id, u->>'product_name' AS product_name FROM shared s CROSS JOIN LATERAL jsonb_array_elements(s.bill->'unpriced') u
    UNION ALL SELECT NULL, l->>'name' FROM shared s CROSS JOIN LATERAL jsonb_array_elements(s.bill->'lines') l WHERE l->>'kind' = 'service' AND s.bill->'unrated' <> '[]'::jsonb
  ), split AS MATERIALIZED (
    SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM unpriced) THEN s.bill
      ELSE public._field_job_split_bill(k.basis || jsonb_build_object('lines', COALESCE((SELECT jsonb_agg(l.value) FROM jsonb_array_elements(k.basis->'lines') l
        WHERE (l.value->>'cs')::boolean OR NOT EXISTS (SELECT 1 FROM unpriced u WHERE u.product_id::text IS NOT DISTINCT FROM l.value->>'product_id')), '[]'::jsonb))) END AS bill
      FROM shared s CROSS JOIN asked k
  ), unknown AS MATERIALIZED (
    SELECT c.product_id, c.product_name, false AS cs, CASE WHEN c.unit_moved THEN 'unit' WHEN c.qty IS NULL THEN 'amount' ELSE 'price' END AS why
      FROM crx c WHERE c.qty IS NULL OR (c.qty > 0 AND ((c.price IS NULL AND NOT c.by_payer) OR c.unit_moved))
    UNION ALL SELECT t.product_id, t.product_name, true, CASE WHEN b.unit <> lower(btrim(t.unit)) THEN 'unit' ELSE 'amount' END
      FROM today t LEFT JOIN was b ON b.cs AND b.product_id = t.product_id WHERE t.cs AND (t.qty IS NULL OR b.unit <> lower(btrim(t.unit)))
    UNION ALL SELECT l.product_id, l.product_name, l.cs, 'too_large' FROM priced l WHERE l.units IS NULL OR (NOT l.cs AND l.cents IS NULL AND (l.kind = 'service' OR l.price IS NOT NULL))
    UNION ALL SELECT u.product_id, u.product_name, false, 'price' FROM unpriced u
    UNION ALL SELECT w.product_id, was->>'name', false, 'shared_differently'
      FROM billed w JOIN jsonb_array_elements(p_billed->'lines') was ON was->>'product_id' = w.product_id::text AND NOT (was->>'customer_supplied')::boolean
     WHERE w.billed_as = 'typed' AND NOT EXISTS (SELECT 1 FROM crx c WHERE c.product_id = w.product_id AND c.unit_moved AND c.qty > 0) AND NOT EXISTS (SELECT 1 FROM shared s, jsonb_array_elements(s.bill->'lines') l
             WHERE l->>'product_id' = was->>'product_id' AND NOT (l->>'customer_supplied')::boolean AND l->>'shared_by' = was->>'shared_by')
  ), named AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', x.product_id, 'name', x.product_name, 'customer_supplied', x.cs, 'why', x.why)
      ORDER BY x.product_name, x.product_id, x.cs), '[]'::jsonb) AS unknown FROM unknown x
  ), may_owe AS MATERIALIZED (
    -- While any product cannot be compared, whoever buys product on the job stays. When in doubt a payer stays, even one who will owe nothing.
    SELECT y.customer_id FROM b CROSS JOIN LATERAL jsonb_to_recordset(b.basis->'pay') AS y(customer_id uuid, product_share numeric, in_use boolean)
     WHERE y.in_use AND y.product_share > 0 AND EXISTS (SELECT 1 FROM unknown)
  )
  -- Only what is on an invoice counts: a payer who would get none, with no product in doubt, is left out.
  SELECT public._field_job_billed_fields(s.bill || jsonb_build_object('payers', COALESCE((SELECT jsonb_agg(p.value ORDER BY p.n) FROM jsonb_array_elements(s.bill->'payers') WITH ORDINALITY p(value, n)
           WHERE (p.value->>'total_cents')::bigint > 0 OR (p.value->>'customer_id')::uuid IN (SELECT m.customer_id FROM may_owe m)), '[]'::jsonb)), b.basis, d.unknown) || jsonb_build_object('unknown', d.unknown,
      'needs_pick', COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id', c.product_id, 'name', c.product_name) ORDER BY c.product_name, c.product_id)
        FROM crx c WHERE c.needs_pick AND NOT c.unit_moved), '[]'::jsonb))
    FROM b CROSS JOIN split s CROSS JOIN named d
$function$;
REVOKE ALL ON FUNCTION public._field_job_as_billed(uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Make invoices: 20270507023000's body with three changes. When the payers' rates differ the service's cost goes by their acres, so each farm's profit
-- is right; each payer's rate is kept with the bill; and what the bill is worked out from is read in the same moment as the answer.
CREATE OR REPLACE FUNCTION public.invoice_field_job(p_job_id uuid, p_state text, p_below_cost_reason text DEFAULT NULL, p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid := auth.uid(); v_role text; v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb; v_row public.field_job_billings%ROWTYPE;
  v_reason text := CASE WHEN p_below_cost_reason ~ '[[:alnum:]]' THEN btrim(p_below_cost_reason) END;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date; v_gate text; v_reasons jsonb; v_splits jsonb; v_terms jsonb; v_job_split jsonb; v_answer jsonb; v_names text;
  v_below boolean; v_operation text; v_wall_reason text; v_payer jsonb; v_customer uuid; v_group uuid := gen_random_uuid(); v_many boolean;
  v_invoice uuid; v_number text; v_acres numeric; v_total bigint; v_cost bigint; v_profit bigint; v_sum bigint := 0; v_ids uuid[] := '{}'; v_anchor uuid;
  v_season integer; v_crop text; v_fields text[]; v_applicator text; v_vehicle text; v_order integer := 0;
  v_basis jsonb; v_svc_cost bigint; v_svc_acres jsonb; v_svc_all numeric; v_svc_seen numeric := 0; v_svc_mine numeric; v_svc_share bigint; v_svc_rates jsonb; v_svc_costs jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before making invoices.'; END IF;
  -- Every check after a lock must see what was saved while waiting for it; only READ COMMITTED does. Every app call runs so.
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'FIELD_BILLING_READ_COMMITTED: Nothing was saved. This must run at READ COMMITTED isolation.' USING ERRCODE='feature_not_supported';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF p_job_id IS NULL OR NULLIF(btrim(p_state), '') IS NULL THEN RAISE EXCEPTION 'FIELD_BILLING_INVALID: Job and the shown state are required.'; END IF;
  -- The marker belongs to the order and invoice screens' own prompt, which this action does not use.
  IF char_length(v_reason) > 500 OR v_reason ~* '\[shown:' THEN RAISE EXCEPTION 'FIELD_BILLING_INVALID: Type a plain reason of 500 characters or fewer.'; END IF;
  -- Read gate only before the retry checks, as the other billing actions do: a lost reply still gets its saved result.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can do this.'; END IF;
  v_job := public._field_work_assert_access(p_job_id, v_actor, false);
  v_fp := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'job_id', p_job_id, 'state', btrim(p_state), 'reason', v_reason));
  SELECT * INTO v_row FROM public.field_job_billings b
   WHERE b.billed_by = v_actor AND b.idempotency_key = p_idempotency_key AND b.request_fingerprint = v_fp AND b.job_id = p_job_id;
  IF FOUND THEN RETURN public._field_job_billing_result(v_row.id); END IF;
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'invoice_field_job', v_actor, v_fp);
  -- The key is held from here, so a second copy of this same press waited above and finds the first one's row.
  SELECT * INTO v_row FROM public.field_job_billings b
   WHERE b.billed_by = v_actor AND b.idempotency_key = p_idempotency_key AND b.request_fingerprint = v_fp AND b.job_id = p_job_id;
  IF FOUND THEN RETURN public._field_job_billing_result(v_row.id); END IF;
  IF v_replay IS NOT NULL OR public._field_job_billing_key_used(p_idempotency_key) THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for something else';
  END IF;

  -- The close order: this job and every job sharing its tanks, the tanks and what was carried into them, then the fields (a split
  -- save holds its field), the products and the service. Whatever the bill reads is still until it is saved.
  PERFORM j.id FROM public.jobs j WHERE j.id = p_job_id OR j.id IN (
    SELECT lj.job_id FROM public.field_load_jobs lj WHERE lj.load_id IN (SELECT own.load_id FROM public.field_load_jobs own WHERE own.job_id = p_job_id))
    ORDER BY j.id FOR NO KEY UPDATE;
  IF public._field_job_is_invoiced(p_job_id) OR EXISTS (SELECT 1 FROM public._field_job_live_invoices(p_job_id)) THEN
    RAISE EXCEPTION 'FIELD_BILLING_INVOICED: This job is already invoiced.';
  END IF;
  PERFORM public._field_job_lock_tanks(p_job_id);
  -- Access can change while waiting: checked again now, and the caller's staff record held until the invoices are saved.
  v_job := public._field_job_office_write(p_job_id, v_actor);
  SELECT p.role INTO v_role FROM public.profiles p WHERE p.id = v_actor AND p.is_active;
  PERFORM f.id FROM public.fields f WHERE f.id IN (
      SELECT jf.field_id FROM public.job_fields jf WHERE jf.job_id = p_job_id
      UNION SELECT rf.field_id FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id = r.id WHERE r.job_id = p_job_id)
    ORDER BY f.id FOR SHARE;
  PERFORM p.id FROM public.products p WHERE p.id IN (SELECT u.product_id FROM public._field_job_billed_quantities(p_job_id) u) ORDER BY p.id FOR SHARE;
  PERFORM 1 FROM public.application_services s WHERE s.id = v_job.application_service_id FOR SHARE;
  PERFORM 1 FROM public.app_settings s WHERE s.setting_key = 'field_billing_start_date' FOR SHARE;

  v_gate := public._field_job_billing_gate(p_job_id);
  IF v_gate = 'NO_START_DATE' THEN RAISE EXCEPTION 'FIELD_BILLING_NOT_STARTED: Field billing has no start date yet, so nothing can be invoiced.';
  ELSIF v_gate = 'BEFORE_START_DATE' THEN RAISE EXCEPTION 'FIELD_BILLING_BEFORE_START: This job was first sprayed before the field billing start date. It is not billed in CRX.';
  ELSIF v_gate = 'BLEND_TICKET_BILLED' THEN RAISE EXCEPTION 'BLEND_TICKET_ALREADY_BILLED: A blend ticket for this job is already billed, so invoicing the job too would bill the work twice.';
  END IF;
  -- The answer and who earns each payer's commission (the job's split, else its quote's or its customer's, and each payer's own)
  -- come from one statement, so from one moment: the splits paid are the very ones in the state checked below. So do the payers' terms
  -- (none is Net 30, as on every field invoice) and the two names no lock here holds. Everything else the invoices copy is on rows
  -- locked above.
  SELECT public._field_job_billing_answer(p_job_id),
         COALESCE(v_job.commission_split, CASE WHEN v_job.quote_id IS NOT NULL THEN (SELECT q.commission_split FROM public.quotes q WHERE q.id = v_job.quote_id)
           ELSE (SELECT c.default_commission_split FROM public.customers c WHERE c.id = v_job.customer_id) END),
         (SELECT jsonb_object_agg(c.id, c.default_commission_split) FROM public.customers c WHERE c.id IN (SELECT y.customer_id FROM public._field_job_pass_payers(p_job_id) y)),
         (SELECT jsonb_object_agg(c.id, COALESCE(NULLIF(btrim(c.payment_terms), ''), 'Net 30')) FROM public.customers c WHERE c.id IN (SELECT y.customer_id FROM public._field_job_pass_payers(p_job_id) y)),
         (SELECT pr.full_name FROM public.profiles pr WHERE pr.id = v_job.applicator_id), (SELECT v.vehicle_name FROM public.vehicles v WHERE v.id = v_job.vehicle_id),
         public._field_job_bill_basis(p_job_id)
    INTO v_answer, v_job_split, v_splits, v_terms, v_applicator, v_vehicle, v_basis;
  v_reasons := v_answer->'reasons';
  IF v_reasons = '[{"code": "NOTHING_TO_BILL"}]'::jsonb THEN RAISE EXCEPTION 'NOTHING_TO_BILL: Everything on this job is $0, so there is nothing to invoice.'; END IF;
  IF (v_answer->>'ready')::boolean IS NOT TRUE THEN
    SELECT string_agg((r->>'code') || COALESCE(' (' || COALESCE(r->>'product_name', r->>'field_name', r->>'service_name') || ')', ''), ', ') INTO v_names FROM jsonb_array_elements(v_reasons) r;
    RAISE EXCEPTION 'FIELD_BILLING_NOT_READY: Finish these first: %', COALESCE(v_names, 'the job is not ready');
  END IF;
  IF v_answer->>'state' IS DISTINCT FROM btrim(p_state) THEN RAISE EXCEPTION 'FIELD_BILLING_CHANGED: Something on this job changed. Review it again.'; END IF;

  -- R9. A price nobody has saved is never answered about to a sales rep: they save it as this job's price first.
  IF v_role <> 'admin' THEN
    SELECT string_agg(l->>'name', ', ' ORDER BY l->>'name') INTO v_names FROM jsonb_array_elements(v_answer->'lines') l WHERE jsonb_typeof(l->'below_cost') IS DISTINCT FROM 'boolean';
    IF v_names IS NOT NULL THEN RAISE EXCEPTION 'FIELD_BILLING_PRICE_NOT_SAVED: Save the price for % as this job''s price first.', v_names; END IF;
  END IF;
  SELECT string_agg(l->>'name', ', ' ORDER BY l->>'name') INTO v_names
    FROM jsonb_array_elements(v_answer->'costs') c JOIN jsonb_array_elements(v_answer->'lines') l
      ON l->>'kind' = c->>'kind' AND l->>'product_id' IS NOT DISTINCT FROM c->>'product_id' AND NOT (l->>'customer_supplied')::boolean
   WHERE (c->>'below_cost')::boolean;
  v_below := v_names IS NOT NULL;
  IF v_below AND v_reason IS NULL THEN RAISE EXCEPTION 'FIELD_BILLING_BELOW_COST: The price is below cost for %. Enter a reason to bill it.', v_names; END IF;

  -- The same shape Create Invoice writes: a draft, its lines, its share row, then unposted. One payer has no group.
  v_season := COALESCE(v_job.season, extract(year FROM v_today)::integer + CASE WHEN extract(month FROM v_today) >= 10 THEN 1 ELSE 0 END);
  v_many := (SELECT count(*) > 1 FROM jsonb_array_elements(v_answer->'payers') p WHERE (p->>'gets_invoice')::boolean);
  -- The service's cost for the job. At one rate for everyone it is shared over every payer with running totals, so the shares add up to it exactly. At a rate below cost
  -- each payer's share is that of their own acres, also of one whose service came to nothing or who gets no invoice: it is on no invoice,
  -- and never on another payer's. At any other rate it follows their service cents, so no line looks below cost: whoever takes the cents the
  -- others' rounding leaves (R5) takes their cost too, less than a cent for each of them.
  -- The rate each payer of the spraying has, also one whose share comes to no cent and has no line. Empty at a rate the office set.
  v_svc_rates := COALESCE((SELECT jsonb_agg(r.value) FROM jsonb_array_elements(v_basis->'own_rates') r WHERE jsonb_typeof(r.value->'rate') = 'number'
    AND r.value->>'customer_id' IN (SELECT y.customer_id::text FROM public._field_job_pass_payers(p_job_id) y WHERE y.application_share > 0)), '[]'::jsonb);
  v_svc_cost := COALESCE((SELECT (c->>'cost_cents')::bigint FROM jsonb_array_elements(v_answer->'costs') c WHERE c->>'kind' = 'service'), 0);
  SELECT jsonb_object_agg(w.customer_id, w.acres), sum(w.acres) INTO v_svc_acres, v_svc_all
    FROM (SELECT y.customer_id, sum(y.acres * y.application_share) AS acres FROM public._field_job_pass_payers(p_job_id) y GROUP BY y.customer_id) w
   WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(v_answer->'costs') c WHERE c->>'kind' = 'service' AND (c->>'below_cost')::boolean);
  IF v_svc_acres IS NULL THEN
    SELECT NULLIF(sum((l->>'amount_cents')::numeric), 0) INTO v_svc_all
      FROM jsonb_array_elements(v_answer->'payers') p CROSS JOIN LATERAL jsonb_array_elements(p->'lines') l WHERE l->>'kind' = 'service';
  END IF;
  -- When the payers' own rates differ, cents no longer follow acres, so the cost always goes by acres, and a payer whose rate covers the cost is never
  -- given more of it than their own service cents: what the rounding would put over goes to the first such payer with room, and a cent that fits
  -- nowhere is on no invoice. A payer whose rate is below cost keeps their acres' share.
  IF (SELECT count(DISTINCT r.value->'rate') > 1 FROM jsonb_array_elements(v_svc_rates) r) THEN
    WITH payer AS (
      SELECT p.n, p.value->>'customer_id' AS customer_id,
             COALESCE((SELECT sum((l->>'amount_cents')::numeric) FROM jsonb_array_elements(p.value->'lines') l WHERE l->>'kind' = 'service'), 0) AS cents,
             COALESCE((SELECT sum(y.acres * y.application_share) FROM public._field_job_pass_payers(p_job_id) y WHERE y.customer_id = (p.value->>'customer_id')::uuid), 0) AS acres,
             COALESCE((SELECT (r.value->>'rate')::bigint < (c->>'unit_cost_cents')::bigint FROM jsonb_array_elements(v_svc_rates) r CROSS JOIN jsonb_array_elements(v_answer->'costs') c
                        WHERE r.value->>'customer_id' = p.value->>'customer_id' AND c->>'kind' = 'service'), false) AS below
        FROM jsonb_array_elements(v_answer->'payers') WITH ORDINALITY p(value, n)
    ), by_acres AS (
      SELECT y.n, y.customer_id, y.cents, y.below, div(v_svc_cost * sum(y.acres) OVER w, sum(y.acres) OVER ()) - div(v_svc_cost * (sum(y.acres) OVER w - y.acres), sum(y.acres) OVER ()) AS share
        FROM payer y WINDOW w AS (ORDER BY y.n)
    ), fits AS (
      SELECT b.n, b.customer_id, b.share, CASE WHEN b.below THEN b.share ELSE LEAST(b.share, b.cents) END AS mine, CASE WHEN b.below THEN 0 ELSE GREATEST(0, b.cents - b.share) END AS room
        FROM by_acres b
    )
    SELECT jsonb_object_agg(x.customer_id, x.mine + GREATEST(0, LEAST(x.room, x.unplaced - x.room_before))) INTO v_svc_costs
      FROM (SELECT f.customer_id, f.mine, f.room, sum(f.share - f.mine) OVER () AS unplaced, sum(f.room) OVER (ORDER BY f.n) - f.room AS room_before FROM fits f) x;
  END IF;
  v_operation := current_setting('app.crx_below_cost_operation', true); v_wall_reason := current_setting('app.crx_below_cost_reason', true);
  PERFORM set_config('app.crx_below_cost_operation', 'invoice_field_job', true);
  PERFORM set_config('app.crx_below_cost_reason', CASE WHEN v_below THEN v_reason ELSE '' END, true);
  FOR v_payer IN SELECT p.value FROM jsonb_array_elements(v_answer->'payers') WITH ORDINALITY p(value, n) ORDER BY p.n LOOP
    v_customer := (v_payer->>'customer_id')::uuid;
    v_svc_mine := CASE WHEN v_svc_acres IS NOT NULL THEN COALESCE((v_svc_acres->>(v_customer::text))::numeric, 0)
      ELSE COALESCE((SELECT sum((l->>'amount_cents')::numeric) FROM jsonb_array_elements(v_payer->'lines') l WHERE l->>'kind' = 'service'), 0) END;
    v_svc_share := COALESCE((v_svc_costs->>(v_customer::text))::bigint, div(v_svc_cost * (v_svc_seen + v_svc_mine), v_svc_all) - div(v_svc_cost * v_svc_seen, v_svc_all), 0);
    v_svc_seen := v_svc_seen + v_svc_mine;
    CONTINUE WHEN (v_payer->>'gets_invoice')::boolean IS NOT TRUE;
    v_order := v_order + 1;
    SELECT sum((f->>'acres')::numeric), array_agg(f->>'field_name' ORDER BY f->>'field_name'), mode() WITHIN GROUP (ORDER BY fl.crop_type)
      INTO v_acres, v_fields, v_crop FROM jsonb_array_elements(v_payer->'fields') f LEFT JOIN public.fields fl ON fl.id = (f->>'field_id')::uuid;
    v_number := public.next_invoice_number('field_application');
    INSERT INTO public.invoices(invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, total_cost_cents, paid_amount_cents,
        prepay_applied_cents, field_names, crop_type, total_acres, applicator_name, vehicle_name, application_date, header_notes, season, created_by, job_id,
        application_service_id, invoice_group_id, payment_terms)
      -- The job's notes print only on the job customer's own invoice; the due date follows the payer's terms, as today.
      VALUES (v_number, v_customer, 'field_application', 'draft', v_today, NULL, 0, 0, 0, 0, v_fields, v_crop, v_acres, v_applicator, v_vehicle,
        (v_answer->>'first_spray_day')::date, CASE WHEN v_customer = v_job.customer_id THEN v_job.notes END, v_season, v_actor, p_job_id,
        v_job.application_service_id, CASE WHEN v_many THEN v_group END, v_terms->>(v_customer::text))
      RETURNING id INTO v_invoice;
    INSERT INTO public.invoice_items(invoice_id, product_id, description, quantity, unit_size, unit_price_cents, extended_cents, cost_cents, sort_order, acres,
        rate_per_acre, rate_unit, total_applied, total_applied_unit, total_applied_gl_lb, gl_lb_unit, epa_registration, product_form, is_application_fee, price_source)
    SELECT v_invoice, CASE WHEN l.kind = 'product' AND NOT l.customer_supplied THEN l.product_id END, l.name || CASE WHEN l.customer_supplied THEN ' (customer supplied)' ELSE '' END,
           l.quantity, CASE WHEN l.kind = 'service' THEN 'acre' ELSE l.unit END, l.unit_price_cents, l.amount_cents,
           -- A product's cost is per stock unit; the service's is for the line.
           CASE WHEN l.customer_supplied THEN 0 WHEN l.kind = 'product' THEN c.unit_cost_cents ELSE v_svc_share END,
           row_number() OVER (ORDER BY l.kind, l.name, l.product_id, l.customer_supplied),
           -- The service line: the acres it charges, and no rate, which would print as an amount applied to each acre.
           CASE WHEN l.kind = 'service' THEN l.quantity ELSE v_acres END,
           r.rate_per_acre, r.rate_unit,
           CASE WHEN l.kind = 'product' THEN l.quantity END, CASE WHEN l.kind = 'product' THEN l.unit END, g.converted_value, g.converted_unit,
           CASE WHEN l.kind = 'product' THEN CASE WHEN public._job_kept_no_epa(p_job_id, l.product_id) THEN '—' ELSE COALESCE(public._job_kept_epa(p_job_id, l.product_id), p.epa_registration) END END,
           p.product_form, l.kind = 'service', CASE WHEN l.kind = 'service' THEN 'tier' ELSE 'manual' END
      FROM jsonb_to_recordset(v_payer->'lines') AS l(kind text, product_id uuid, name text, customer_supplied boolean, unit text, quantity numeric, billed_as text,
             unit_price_cents bigint, amount_cents bigint)
      LEFT JOIN public.products p ON p.id = l.product_id
      LEFT JOIN jsonb_to_recordset(v_answer->'costs') AS c(kind text, product_id uuid, unit_cost_cents bigint, below_cost boolean)
        ON c.kind = l.kind AND c.product_id IS NOT DISTINCT FROM l.product_id AND NOT l.customer_supplied
      LEFT JOIN LATERAL public._field_job_printed_rate(p_job_id, l.product_id, l.customer_supplied, l.billed_as) r ON true
      LEFT JOIN LATERAL public._field_app_invoice_gl_lb(l.quantity, l.unit, p.product_form::text) g ON l.kind = 'product';
    SELECT COALESCE(sum(ii.extended_cents), 0),
           COALESCE(sum(CASE WHEN ii.is_application_fee THEN COALESCE(ii.cost_cents, 0) ELSE public.safe_cents_qty(COALESCE(ii.cost_cents, 0), ii.quantity) END), 0),
           COALESCE(sum(ii.extended_cents - public.safe_cents_qty(COALESCE(ii.cost_cents, 0), ii.quantity)) FILTER (WHERE ii.product_id IS NOT NULL AND NOT ii.is_application_fee), 0)
      INTO v_total, v_cost, v_profit FROM public.invoice_items ii WHERE ii.invoice_id = v_invoice;
    IF v_total IS DISTINCT FROM (v_payer->>'total_cents')::bigint OR v_total <= 0 THEN
      RAISE EXCEPTION 'FIELD_BILLING_TOTAL_MISMATCH: An invoice did not add up to what was reviewed. Nothing was invoiced.';
    END IF;
    UPDATE public.invoices SET total_amount_cents = v_total, total_cost_cents = v_cost WHERE id = v_invoice;
    INSERT INTO public.invoice_shares(invoice_id, customer_id, customer_name, split_percentage, acres, amount_cents, is_primary, sort_order)
      VALUES (v_invoice, v_customer, v_payer->>'name', 100, v_acres, v_total, v_customer = v_job.customer_id, v_order);
    UPDATE public.invoices SET status = 'unposted' WHERE id = v_invoice;
    -- Each payer's own profit, products only, paid by their own split; the job's customer keeps the job's.
    BEGIN
      PERFORM public._insert_commissions_for_job(p_job_id, v_invoice, v_customer, v_profit::numeric / 100,
        CASE WHEN v_customer = v_job.customer_id THEN v_job_split ELSE NULLIF(v_splits->(v_customer::text), 'null'::jsonb) END, v_today);
    EXCEPTION WHEN check_violation THEN
      -- A few cents between several people: each share rounded up leaves the last of them below zero, which the commission table refuses.
      -- Their rows are then made at nothing and shared by running totals, the largest share first: never below zero, and exact.
      PERFORM public._insert_commissions_for_job(p_job_id, v_invoice, v_customer, 0,
        CASE WHEN v_customer = v_job.customer_id THEN v_job_split ELSE NULLIF(v_splits->(v_customer::text), 'null'::jsonb) END, v_today);
      UPDATE public.commissions c SET order_profit = v_profit::numeric / 100, commission_amount = x.amount
        FROM (SELECT s.id, (round(v_profit * s.upto / s.whole) - round(v_profit * (s.upto - s.split_percentage) / s.whole)) / 100 AS amount
                FROM (SELECT m.id, m.split_percentage, sum(m.split_percentage) OVER (ORDER BY m.split_percentage DESC, m.recipient, m.recipient_user_id, m.id) AS upto,
                             sum(m.split_percentage) OVER () AS whole FROM public.commissions m WHERE m.invoice_id = v_invoice) s) x
       WHERE c.id = x.id;
    END;
    INSERT INTO public.financial_audit_log(operation_type, entity_type, entity_id, actor_user_id, actor_role, new_values, total_impact_cents, description)
      VALUES ('invoice_created', 'invoice', v_invoice, v_actor, v_role, jsonb_build_object('invoice_number', v_number, 'job_id', p_job_id, 'customer_id', v_customer,
        'invoice_group_id', v_group, 'total_cents', v_total), v_total, 'Invoice ' || v_number || ' created from field job ' || v_job.job_number);
    v_ids := v_ids || v_invoice; v_sum := v_sum + v_total;
    IF v_customer = v_job.customer_id THEN v_anchor := v_invoice; END IF;
  END LOOP;
  PERFORM set_config('app.crx_below_cost_operation', COALESCE(v_operation, ''), true);
  PERFORM set_config('app.crx_below_cost_reason', COALESCE(v_wall_reason, ''), true);
  IF v_order = 0 OR v_sum IS DISTINCT FROM (v_answer->>'total_cents')::bigint THEN
    RAISE EXCEPTION 'FIELD_BILLING_TOTAL_MISMATCH: The invoices did not add up to what was reviewed. Nothing was invoiced.';
  END IF;

  v_anchor := COALESCE(v_anchor, v_ids[1]);
  PERFORM set_config('crx.field_billing', p_job_id::text, true);
  -- Read back as stored: writing a split puts today's names and ids in it.
  UPDATE public.jobs SET status = 'invoiced', invoice_id = v_anchor, commission_split = COALESCE(v_job_split, '{"splits":[]}'::jsonb) WHERE id = p_job_id
    RETURNING commission_split INTO v_job_split;
  PERFORM set_config('crx.field_billing', '', true);
  UPDATE public.application_records SET invoice_id = v_anchor WHERE source_type = 'job' AND source_id = p_job_id;

  INSERT INTO public.field_job_billings(job_id, invoice_group_id, invoice_ids, first_spray_day, total_cents, below_cost_reason, billed_by, idempotency_key, request_fingerprint, basis)
    VALUES (p_job_id, v_group, v_ids, (v_answer->>'first_spray_day')::date, v_sum, CASE WHEN v_below THEN v_reason END, v_actor, p_idempotency_key, v_fp, jsonb_build_object(
      -- The job's own commission split before this bill, and the one stored on it with this bill: a job that had none has none again
      -- after a send-back.
      'commission_split_before', v_job.commission_split, 'commission_split_billed', v_job_split,
      'job_customer_id', v_job.customer_id, 'state', v_answer->>'state', 'lines', v_answer->'lines', 'payers', v_answer->'payers', 'prices', v_answer->'prices',
      -- Which passes and tanks each line was shared by, for "Usage changed": the fields a line was billed on.
      'shared_from', jsonb_build_object('pay', v_basis->'pay', 'segs', v_basis->'segs', 'used', v_basis->'used'),
      'products', (SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', q.product_id, 'quantity', q.billable, 'billed_as', CASE WHEN q.flagged THEN q.choice ELSE 'planned' END,
          'price_cents', (SELECT pr->'price_cents' FROM jsonb_array_elements(v_answer->'prices') pr WHERE pr->>'product_id' = q.product_id::text)) ORDER BY q.product_id), '[]'::jsonb)
        FROM public._field_job_billed_quantities(p_job_id) q WHERE NOT q.cs),
      'service_id', v_job.application_service_id, 'service_rate_cents', (SELECT l->'unit_price_cents' FROM jsonb_array_elements(v_answer->'lines') l WHERE l->>'kind' = 'service'),
      'service_rates', NULLIF(v_svc_rates, '[]'::jsonb),
      'passes', (SELECT jsonb_agg(to_jsonb(y) ORDER BY y.spray_day, y.record_field_id, y.customer_id) FROM public._field_job_pass_payers(p_job_id) y),
      -- The first answer, kept: a retry returns these payers, numbers and cents whatever is edited later.
      'made', (SELECT jsonb_agg(jsonb_build_object('invoice_id', i.id, 'invoice_number', i.invoice_number, 'customer_id', i.customer_id,
          'name', (SELECT p->>'name' FROM jsonb_array_elements(v_answer->'payers') p WHERE p->>'customer_id' = i.customer_id::text), 'total_cents', i.total_amount_cents) ORDER BY x.n)
        FROM unnest(v_ids) WITH ORDINALITY x(id, n) JOIN public.invoices i ON i.id = x.id),
      'invoices', (SELECT jsonb_object_agg(x.id, public._field_job_invoice_as_written(x.id)) FROM unnest(v_ids) x(id))))
    RETURNING * INTO v_row;
  INSERT INTO public.activity_feed(event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
    VALUES ('job_invoiced', 'Job ' || v_job.job_number || ' billed on ' || v_order || ' invoice' || CASE WHEN v_order > 1 THEN 's' ELSE '' END, v_actor, 'job', p_job_id, v_job.customer_id);
  v_result := public._field_job_billing_result(v_row.id);
  PERFORM public.save_idempotency(p_idempotency_key, 'invoice_field_job', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'invoice_field_job', v_fp);
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.invoice_field_job(uuid,text,text,text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.invoice_field_job(uuid,text,text,text) TO authenticated;

DO $postflight$
DECLARE v_wrong text;
BEGIN
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_wrong FROM (VALUES
      ('public._field_job_payer_rates(uuid)', 'bec0d80c30d29a9bd8600fae6fca103f', 's', '{postgres=X/postgres}'),
      ('public._field_job_bill_basis(uuid)', '1797aefb2782118cccf48b761e198f8c', 's', '{postgres=X/postgres}'),
      ('public._field_job_split_bill(jsonb,uuid)', 'c896e95f54cf09825ca4a748261b31fa', 's', '{postgres=X/postgres}'),
      ('public._field_job_total_reasons(jsonb,jsonb)', 'b6d539421587df9d54bf4c3fbf6674f0', 'i', '{postgres=X/postgres}'),
      ('public._field_job_as_billed(uuid,jsonb)', 'f5a228a1af8ad5911622a49f8a423ea5', 's', '{postgres=X/postgres}'),
      ('public.invoice_field_job(uuid,text,text,text)', '543c6e8e711281bca03fd44582687ff6', 'v', '{postgres=X/postgres,authenticated=X/postgres}')) AS pin(sig, body_md5, volatile, acl)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5 OR NOT p.prosecdef OR p.provolatile::text <> pin.volatile
      OR p.proowner <> 'postgres'::regrole OR p.proacl::text IS DISTINCT FROM pin.acl
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp'];
  IF v_wrong IS NOT NULL THEN RAISE EXCEPTION 'FARM_RATE_POSTFLIGHT: a function has another body, mode, owner, setting or grant: %', v_wrong; END IF;
END
$postflight$;
