-- 20270507220000_farm_own_spray_rate
-- On a tank job each farm that pays for the spraying is billed its own rate, as on every other job (Mason, 2026-12-31: "yes, each farm pays its own
-- spray rate"). Before, everyone paid the job customer's rate. Invented example: the job customer pays 8.00 an acre, the other farm 9.50; that farm's
-- 40 acres were billed 320.00, now 380.00.
-- Contract: docs/plans/2026-12-30-farm-own-price-level-CONTRACT.md, "Each farm's own spray rate" (S1 to S6). It replaces P10 there.
--
-- The job's customer still pays the rate stored on the first spray day. Another farm pays its own rate for the service and the job's season, else the
-- service's standard rate. A rate the office sets on the Billing tab is still for the whole job. Invoices and billing records already made are not touched.
-- No table, setting or row changes. The one new function is private. No function's arguments or grants change.
--
-- NEEDS FIRST: 20270507210000 (each farm's own price), whose bodies are pinned below. Otherwise this refuses and changes nothing.
-- caller-analysis: _field_job_bill_basis :: called by _field_job_billing_answer, _field_job_invoice_lines, _field_job_as_billed, _field_job_field_acres and invoice_field_job; same argument, one more key
-- caller-analysis: _field_job_split_bill :: called by _field_job_billing_answer, _field_job_invoice_lines and _field_job_as_billed; same arguments, one more key, and one on the service line
-- caller-analysis: _field_job_total_reasons :: called by _field_job_billing_answer and _field_job_ready_reasons; same arguments, one more key in the rate question
-- caller-analysis: _field_job_as_billed :: called only by _field_job_usage_changed; same arguments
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
      ('public._field_job_as_billed(uuid,jsonb)', '479576770520a7631976ec9f30927f7d', '{postgres=X/postgres}')) AS pin(sig, body_md5, acl)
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

-- What a bill is worked out from: 20270507210000's body with each payer's own rate. A rate still asked for leaves the line blank for everyone.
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

-- Each payer's lines: 20270507210000's body with the spraying shared at each payer's own rate, the same way as a product at each payer's own price.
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

-- The questions from the total: 20270507210000's body, naming the farms with no usable rate.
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

-- The job's bill now, at the prices it was billed at: 20270507210000's body, with each payer at the rate on their own billed line.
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
    -- The same for the spraying, when it was billed at each payer's own rate.
    SELECT p->'customer_id' AS customer_id, l->'unit_price_cents' AS rate FROM jsonb_array_elements(p_billed->'payers') p CROSS JOIN LATERAL jsonb_array_elements(p->'lines') l
     WHERE l->>'kind' = 'service' AND p_billed->'lines' @? '$[*].own_rates'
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

DO $postflight$
DECLARE v_wrong text;
BEGIN
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_wrong FROM (VALUES
      ('public._field_job_payer_rates(uuid)', 'bec0d80c30d29a9bd8600fae6fca103f', 's', '{postgres=X/postgres}'),
      ('public._field_job_bill_basis(uuid)', '1797aefb2782118cccf48b761e198f8c', 's', '{postgres=X/postgres}'),
      ('public._field_job_split_bill(jsonb,uuid)', 'c896e95f54cf09825ca4a748261b31fa', 's', '{postgres=X/postgres}'),
      ('public._field_job_total_reasons(jsonb,jsonb)', 'b6d539421587df9d54bf4c3fbf6674f0', 'i', '{postgres=X/postgres}'),
      ('public._field_job_as_billed(uuid,jsonb)', '4a4be0a5440ebc51f396a6bac732f5f8', 's', '{postgres=X/postgres}')) AS pin(sig, body_md5, volatile, acl)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5 OR NOT p.prosecdef OR p.provolatile::text <> pin.volatile
      OR p.proowner <> 'postgres'::regrole OR p.proacl::text IS DISTINCT FROM pin.acl
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp'];
  IF v_wrong IS NOT NULL THEN RAISE EXCEPTION 'FARM_RATE_POSTFLIGHT: a function has another body, mode, owner, setting or grant: %', v_wrong; END IF;
END
$postflight$;
