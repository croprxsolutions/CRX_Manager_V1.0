-- ============================================================================
-- 20270510170000_quick_delivery_confirmed_price
-- Quick Delivery saves the prices the user confirmed, or nothing.
-- ============================================================================
-- STATUS: NOT APPLIED. Apply status is tracked only in
-- docs/reference/migrations.d/20270510170000_quick_delivery_confirmed_price.md. Re-read the live ledger first.
-- Contract: docs/plans/2027-01-02-quick-delivery-confirmed-price-CONTRACT.md (issue #3559 item 5).
--
-- WHAT:
--   preview_quick_delivery (new, read-only): the lines, order total and, with an invoice, standing discount and invoice
--     total that a quick delivery would save now. Runs with the caller's rights; its body names no cost column.
--   create_quick_delivery gains one optional input, p_confirmed: the object the preview returned, as the user saw it.
--     A new save that sends it is refused with QUICK_DELIVERY_PRICE_CHANGED unless the figures still match before the
--     save and the saved rows match them after it. Without it (today's app), each line price the caller sent is compared
--     with the saved line. Null, in either form, means not sent.
--   _create_quick_delivery_confirmed (new, private): those checks around the unchanged private step.
--   _quick_delivery_saved_figures (new, private): the same object built from the rows just saved.
--
--   A matching retry now returns the receipt create_quick_delivery already read, with the same answer and role check. The
--     private step looked it up a second time, and could save a second delivery if the receipt was cleaned up in between.
--
-- NOT CHANGED: who may create, how a price, tier, discount, tax, stock, credit, commission or invoice is worked out, which
--   receipt answers which request, and the fingerprint of a request that sends no confirmation (old receipts still match).
--   _create_quick_delivery_intent_impl_20260802 stays byte for byte. No table, column, policy, trigger or row changes.
--
-- The new input changes the signature, so the old version is dropped and the new one created in this transaction: two
--   versions would make the app's call ambiguous. Nothing in the database depends on it.
--
-- idempotency-body-check: exempt -- create_quick_delivery checks the key and binds the receipt to its owner; the private
--   step behind it looks the key up and records it (check_idempotency, save_idempotency), as in 20270430160000.
-- caller-analysis: create_quick_delivery :: QuickDeliveryModal.tsx, by name with the eight old inputs; same grants as before
-- caller-analysis: preview_quick_delivery :: new; the confirmation screen that follows calls it signed in
-- caller-analysis: _create_quick_delivery_confirmed :: new; only create_quick_delivery calls it, as the owner
-- caller-analysis: _quick_delivery_saved_figures :: new; only _create_quick_delivery_confirmed calls it, as the owner
--
-- PINS: functions created or replaced here: the 20270430160000 expression (body without CR, security mode, strict,
--   volatility, leakproof, owner, settings, arguments with defaults, EXECUTE grants). Functions it only relies on: the body.
--   NOT PINNED, on purpose: the shared rules that act while any sale is written, _enforce_line_stock_unit (unit),
--   _order_line_price_tier_20261026 and _stamp_price_tier_at_sale_20261026 (price level), _billing_m4_guard_20270117
--   (discount switch) and _round_money_to_whole_cents (line totals). Other changes replace them for other reasons, so a pin
--   would stop this apply when nothing here is wrong, and could not see a change made after it. If one of them comes to
--   differ from the preview, the saved rows differ from the confirmation and the save is refused: no wrong amount is kept.
--   The signed-in create with p_confirmed, required after the apply and before the screen, shows that at once.
-- APPLY: as ONE transaction (the migration runner, or psql -1 with ON_ERROR_STOP).
-- RECOVERY: scripts/smoke/quick-delivery-confirmed-price-recovery.sql (one transaction) takes out every check except the
--   line prices, keeps both screens working and touches no row. This file can be applied again on top of it.
--   It does not touch preview_quick_delivery, which the new screen needs before every save: a preview that fails or
--   shows wrong figures needs a new migration of its own.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE quick_delivery_confirmed_price_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $tx$
BEGIN
  -- Statement by statement (autocommit) the marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.quick_delivery_confirmed_price_tx') IS NULL THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_CONFIRMED_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.quick_delivery_confirmed_price_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_CONFIRMED_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
END;
$tx$;

DO $preflight$
DECLARE
  v_state text;
  v_versions int;
  v_bad text;
BEGIN
  SELECT string_agg(s.fn, ', ') INTO v_bad
    FROM (VALUES
      ('public._recompute_standing_discount_20261231(uuid)', 'deb1516d1fd6aaa23f65feaaba7eb174'),
      ('public._standing_discount_expected_20261231(uuid)', '673e1c736744c4cfef52c683935f1d09'),
      ('public.safe_cents_qty(bigint,numeric)', '7de575d35a2179f246b884ecea8258fd')) AS s(fn, md5)
   WHERE (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = to_regprocedure(s.fn)) IS DISTINCT FROM s.md5;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_CONFIRMED_PREFLIGHT: not the reviewed body: %', v_bad;
  END IF;

  -- Either the 20270430160000 version, or this change with its recovery file on top. Nothing in between.
  v_state := CASE WHEN to_regprocedure('public.create_quick_delivery(uuid,jsonb,uuid,date,text,uuid,text,boolean)') IS NOT NULL
                  THEN 'first' ELSE 'after recovery' END;
  v_versions := CASE v_state WHEN 'first' THEN 2 ELSE 5 END;
  IF (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace
        AND o.proname IN ('create_quick_delivery', '_create_quick_delivery_intent_impl_20260802', 'preview_quick_delivery',
                          '_create_quick_delivery_confirmed', '_quick_delivery_saved_figures')) <> v_versions THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_CONFIRMED_PREFLIGHT: expected exactly one version of each function';
  END IF;
  SELECT string_agg(s.sig, ', ') INTO v_bad
    FROM (VALUES
      ('both', 'public._create_quick_delivery_intent_impl_20260802(uuid,jsonb,uuid,date,text,uuid,text,boolean)', '4cd865a6a3b49cff3518b58666932066'),
      ('first', 'public.create_quick_delivery(uuid,jsonb,uuid,date,text,uuid,text,boolean)', '8b65b4cd8053cc0a6fae6086d05d6ae2'),
      ('after recovery', 'public.create_quick_delivery(uuid,jsonb,uuid,date,text,uuid,text,boolean,jsonb)', '21bcb2e95303eb59cf213c9d1eca4158'),
      ('after recovery', 'public.preview_quick_delivery(uuid,jsonb,boolean)', '2bc60aa5122ac71fc4fb6b6682f3a0a7'),
      ('after recovery', 'public._create_quick_delivery_confirmed(uuid,jsonb,uuid,date,text,uuid,text,boolean,jsonb)', 'e0f12f24c4d3fbdc7a78dd92b9634864'),
      ('after recovery', 'public._quick_delivery_saved_figures(uuid,uuid,uuid)', 'b5d3fdc3c81a1b7397312c2be9d3abf8')) AS s(state, sig, md5)
   WHERE s.state IN ('both', v_state)
     AND (SELECT md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text || '|' || p.proleakproof::text || '|' || p.proowner::regrole::text || '|' || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)), '<none>') || '|' || pg_get_function_arguments(p.oid) || '|' || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g, chr(31) ORDER BY g) FROM (SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g FROM aclexplode(p.proacl) a) x), '<empty>') END) FROM pg_proc p WHERE p.oid = to_regprocedure(s.sig)) IS DISTINCT FROM s.md5;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_CONFIRMED_PREFLIGHT: not the reviewed body (missing, drifted or already replaced): %', v_bad;
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.preview_quick_delivery(p_customer_id uuid, p_items jsonb, p_skip_invoice boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- STABLE: every read below sees the same moment, the start of the calling statement.
DECLARE
  v_active boolean;
  v_name text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles
                  WHERE id = auth.uid() AND is_active = true AND role IN ('admin', 'sales_rep', 'office')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only admins, office staff and sales reps can create quick deliveries';
  END IF;

  SELECT is_active INTO v_active FROM public.customers WHERE id = p_customer_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Customer not found'; END IF;
  IF v_active IS NOT TRUE THEN RAISE EXCEPTION 'Customer is inactive'; END IF;
  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one item is required';
  END IF;
  SELECT COALESCE(p.product_name, e.item->>'product_id', 'no product') INTO v_name
    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS e(item, ord)
    LEFT JOIN public.products p ON p.id = (e.item->>'product_id')::uuid
   WHERE p.is_active IS NOT TRUE
   ORDER BY e.ord LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION 'Product not found or inactive: %', v_name; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) AS e(item)
              WHERE ((e.item->>'quantity')::numeric > 0 AND (e.item->>'quantity')::numeric < 'Infinity') IS NOT TRUE) THEN
    RAISE EXCEPTION 'Every line needs a quantity above 0';
  END IF;

  -- The same rules as the save: the tier price (a blank tier 2 or 3 price falls back to tier 1), safe_cents_qty, the stock
  -- unit (_enforce_line_stock_unit) and the standing discount (_standing_discount_expected_20261231, 0 while
  -- billing_m4_switch is off). A quick delivery never has sales tax ticked.
  RETURN (
    WITH cust AS (
      SELECT c.assigned_tier AS tier,
             CASE WHEN COALESCE((SELECT s.enabled FROM public.billing_m4_switch s), false)
                  THEN COALESCE(c.standing_discount_pct, 0) ELSE 0 END AS pct
        FROM public.customers c WHERE c.id = p_customer_id
    ), priced AS (
      SELECT e.ord, p.id AS product_id, (e.item->>'quantity')::numeric AS qty, cust.tier,
             COALESCE(NULLIF(btrim(p.inventory_unit), ''), NULLIF(btrim(p.unit_size), '')) AS unit,
             (CASE cust.tier
                WHEN 1 THEN ROUND(COALESCE(p.tier1_price, 0) * 100)
                WHEN 2 THEN ROUND(COALESCE(p.tier2_price, p.tier1_price, 0) * 100)
                ELSE ROUND(COALESCE(p.tier3_price, p.tier1_price, 0) * 100)
              END)::bigint AS cents
        FROM cust CROSS JOIN jsonb_array_elements(p_items) WITH ORDINALITY AS e(item, ord)
        JOIN public.products p ON p.id = (e.item->>'product_id')::uuid
    ), totals AS (
      SELECT sum(public.safe_cents_qty(l.cents, l.qty)) AS cents,
             jsonb_agg(jsonb_build_object('product_id', l.product_id, 'quantity', l.qty, 'unit', l.unit, 'price_tier', l.tier,
               'unit_price_cents', l.cents, 'amount_cents', public.safe_cents_qty(l.cents, l.qty)) ORDER BY l.ord) AS lines
        FROM priced l
    ), disc AS (
      SELECT CASE WHEN cust.pct > 0 AND totals.cents > 0 THEN round(totals.cents * cust.pct / 100) ELSE 0 END AS cents
        FROM cust CROSS JOIN totals
    )
    SELECT jsonb_build_object('lines', totals.lines, 'order_total_cents', totals.cents,
             'invoice', CASE WHEN NOT p_skip_invoice THEN jsonb_build_object('discount_pct', cust.pct,
               'discount_cents', disc.cents, 'sales_tax_cents', 0, 'total_cents', totals.cents - disc.cents) END)
      FROM cust CROSS JOIN totals CROSS JOIN disc
  );
END;
$function$;

COMMENT ON FUNCTION public.preview_quick_delivery(uuid, jsonb, boolean) IS
  'Read-only, active admin, sales rep or office: the lines, order total, standing discount and invoice total a quick delivery would save now. Its answer goes back unchanged as create_quick_delivery p_confirmed.';

CREATE OR REPLACE FUNCTION public._quick_delivery_saved_figures(p_order_id uuid, p_delivery_id uuid, p_invoice_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- The preview's object, read from the saved rows. A line whose delivery line or invoice line is missing, doubled or
  -- different from the order line comes out as null, which never equals a confirmation. So do all the lines when the
  -- delivery or the invoice has a line that belongs to no line of this order (the two worked-out lines aside), even at $0.
  SELECT jsonb_build_object(
    'lines', (
      SELECT CASE WHEN NOT EXISTS (
               SELECT 1 FROM public.delivery_items di WHERE di.delivery_id = p_delivery_id
                  AND NOT EXISTS (SELECT 1 FROM public.order_items o WHERE o.id = di.order_item_id AND o.order_id = p_order_id)
             ) AND NOT EXISTS (
               SELECT 1 FROM public.invoice_items ii WHERE ii.invoice_id = p_invoice_id
                  AND (ii.charge_type IN ('standing_discount', 'sales_tax')) IS NOT TRUE
                  AND NOT EXISTS (SELECT 1 FROM public.order_items o WHERE o.id = ii.order_item_id AND o.order_id = p_order_id)
             ) THEN jsonb_agg(CASE WHEN dl.same AND (p_invoice_id IS NULL OR il.same) THEN
               jsonb_build_object('product_id', oi.product_id, 'quantity', oi.total_units_needed, 'unit', oi.unit_size,
                 'price_tier', oi.price_tier_at_sale, 'unit_price_cents', oi.price_per_unit * 100, 'amount_cents', oi.total_price * 100)
               END ORDER BY oi.sort_order, oi.id) END
        FROM public.order_items oi
        CROSS JOIN LATERAL (
          SELECT count(*) = 1 AND bool_and(di.product_id IS NOT DISTINCT FROM oi.product_id AND di.quantity IS NOT DISTINCT FROM oi.total_units_needed) AS same
            FROM public.delivery_items di WHERE di.order_item_id = oi.id AND di.delivery_id = p_delivery_id) dl
        CROSS JOIN LATERAL (
          SELECT count(*) = 1 AND bool_and(ii.product_id IS NOT DISTINCT FROM oi.product_id
                   AND ii.sort_order IS NOT DISTINCT FROM oi.sort_order
                   AND ii.unit_size IS NOT DISTINCT FROM oi.unit_size
                   AND ii.quantity IS NOT DISTINCT FROM round(oi.total_units_needed, 4)  -- an invoice line keeps 4 decimals
                   AND ii.unit_price_cents IS NOT DISTINCT FROM oi.price_per_unit * 100
                   AND ii.extended_cents IS NOT DISTINCT FROM oi.total_price * 100) AS same
            FROM public.invoice_items ii WHERE ii.order_item_id = oi.id AND ii.invoice_id = p_invoice_id) il
       WHERE oi.order_id = p_order_id),
    'order_total_cents', (SELECT o.total_price * 100 FROM public.orders o WHERE o.id = p_order_id),
    'invoice', (
      SELECT jsonb_build_object(
               'discount_pct', (SELECT r.rate_pct FROM public.invoice_standing_discount_rates r WHERE r.invoice_id = i.id),
               'discount_cents', (SELECT COALESCE(-sum(ii.extended_cents), 0) FROM public.invoice_items ii
                                   WHERE ii.invoice_id = i.id AND ii.charge_type = 'standing_discount'),
               'sales_tax_cents', (SELECT COALESCE(sum(ii.extended_cents), 0) FROM public.invoice_items ii
                                    WHERE ii.invoice_id = i.id AND ii.charge_type = 'sales_tax'),
               'total_cents', i.total_amount_cents)
        FROM public.invoices i WHERE i.id = p_invoice_id))
$function$;

COMMENT ON FUNCTION public._quick_delivery_saved_figures(uuid, uuid, uuid) IS
  'Private: the preview_quick_delivery object built from the rows of one saved quick delivery, for the check before it commits.';

CREATE OR REPLACE FUNCTION public._create_quick_delivery_confirmed(p_customer_id uuid, p_items jsonb, p_driver_id uuid, p_scheduled_date date, p_delivery_notes text, p_performed_by uuid, p_idempotency_key text, p_skip_invoice boolean, p_confirmed jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb;
BEGIN
  IF p_confirmed IS NOT NULL
     AND public.preview_quick_delivery(p_customer_id, p_items, p_skip_invoice) IS DISTINCT FROM p_confirmed THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_PRICE_CHANGED: the figures are not the ones that were confirmed. Check them and confirm again.';
  END IF;

  v_result := public._create_quick_delivery_intent_impl_20260802(
    p_customer_id, p_items, p_driver_id, p_scheduled_date,
    p_delivery_notes, p_performed_by, p_idempotency_key, p_skip_invoice
  );

  IF p_confirmed IS NULL THEN
    -- An app version that confirms nothing: each line price it sent must be the one saved at that place.
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_items) WITH ORDINALITY AS sent(item, ord)
        LEFT JOIN public.order_items oi ON oi.order_id = (v_result->>'order_id')::uuid AND oi.sort_order = sent.ord
       WHERE sent.item ? 'price_cents'
         AND (sent.item->'price_cents') IS DISTINCT FROM to_jsonb(oi.price_per_unit * 100)
    ) THEN
      RAISE EXCEPTION 'QUICK_DELIVERY_PRICE_CHANGED: the figures are not the ones that were confirmed. Check them and confirm again.';
    END IF;
    RETURN v_result;
  END IF;

  -- The standing discount line is otherwise added at commit, too late to compare. Run now, the commit step finds it done.
  IF v_result->>'invoice_id' IS NOT NULL THEN
    PERFORM public._recompute_standing_discount_20261231((v_result->>'invoice_id')::uuid);
  END IF;
  IF public._quick_delivery_saved_figures((v_result->>'order_id')::uuid, (v_result->>'delivery_id')::uuid, (v_result->>'invoice_id')::uuid)
     IS DISTINCT FROM p_confirmed THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_PRICE_CHANGED: the figures are not the ones that were confirmed. Check them and confirm again.';
  END IF;
  RETURN v_result;
END;
$function$;

COMMENT ON FUNCTION public._create_quick_delivery_confirmed(uuid, jsonb, uuid, date, text, uuid, text, boolean, jsonb) IS
  'Private: saves a new quick delivery through its private step and refuses it unless the saved figures are the confirmed ones. Called by create_quick_delivery after its receipt rules.';

DROP FUNCTION IF EXISTS public.create_quick_delivery(uuid, jsonb, uuid, date, text, uuid, text, boolean);

CREATE OR REPLACE FUNCTION public.create_quick_delivery(p_customer_id uuid, p_items jsonb, p_driver_id uuid DEFAULT NULL::uuid, p_scheduled_date date DEFAULT ((now() AT TIME ZONE 'America/Chicago'::text))::date, p_delivery_notes text DEFAULT NULL::text, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_skip_invoice boolean DEFAULT false, p_confirmed jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_actor_role text;
  v_fingerprint text;
  v_existing public.idempotency_keys%ROWTYPE;
  v_result jsonb;
  v_cached_delivery_id uuid;
  v_cached_customer_id uuid;
  v_confirmed jsonb := NULLIF(p_confirmed, 'null'::jsonb);  -- null, in either form, means not sent
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  SELECT role INTO v_actor_role
    FROM public.profiles
     WHERE id = v_actor
       AND is_active = true
       AND role IN ('admin', 'sales_rep', 'office');
  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  IF p_idempotency_key IS NULL THEN
    RETURN public._create_quick_delivery_confirmed(
      p_customer_id, p_items, p_driver_id, p_scheduled_date,
      p_delivery_notes, p_performed_by, NULL, p_skip_invoice, v_confirmed
    );
  END IF;

  v_fingerprint := encode(
    extensions.digest(
      convert_to((jsonb_build_object(
        'actor_id', v_actor,
        'customer_id', p_customer_id,
        'items', p_items,
        'driver_id', p_driver_id,
        'scheduled_date', p_scheduled_date,
        'delivery_notes', p_delivery_notes,
        'skip_invoice', p_skip_invoice
      ) || CASE WHEN v_confirmed IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('confirmed', v_confirmed) END)::text, 'UTF8'),
      'sha256'
    ),
    'hex'
  );

  PERFORM pg_advisory_xact_lock(
    hashtextextended('crx:idempotency:' || p_idempotency_key, 0)
  );

  DELETE FROM public.idempotency_keys
   WHERE idempotency_key = p_idempotency_key
     AND expires_at < now();

  SELECT * INTO v_existing
    FROM public.idempotency_keys
   WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.operation IS DISTINCT FROM 'create_quick_delivery' THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CROSS_OP_KEY_REUSE';
    END IF;
    -- Same fail-closed deployment bridge as save_invoice. Validate that the
    -- caller may see the committed delivery before returning its receipt.
    IF v_existing.request_actor_id IS NULL
       AND v_existing.request_fingerprint IS NULL THEN
      v_cached_delivery_id := NULLIF(v_existing.result->>'delivery_id', '')::uuid;
      IF v_cached_delivery_id IS NULL THEN
        RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
      END IF;
      SELECT customer_id
        INTO v_cached_customer_id
        FROM public.deliveries
       WHERE id = v_cached_delivery_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'DELIVERY_NOT_FOUND';
      END IF;
      IF v_actor_role = 'sales_rep' AND NOT EXISTS (
            SELECT 1 FROM public.customers
             WHERE id = v_cached_customer_id
               AND assigned_sales_rep = v_actor
          ) THEN
        RAISE EXCEPTION 'DELIVERY_SCOPE_DENIED';
      END IF;
      RAISE EXCEPTION 'IDEMPOTENCY_INTENT_MISMATCH'
        USING ERRCODE = '22023',
              DETAIL = jsonb_build_object(
                'operation', v_existing.operation,
                'result', v_existing.result
              )::text;
    END IF;
    IF v_existing.request_actor_id IS DISTINCT FROM v_actor THEN
      RAISE EXCEPTION 'IDEMPOTENCY_ACTOR_MISMATCH';
    END IF;
    IF v_existing.request_fingerprint IS DISTINCT FROM v_fingerprint THEN
      v_cached_delivery_id := NULLIF(v_existing.result->>'delivery_id', '')::uuid;
      IF v_cached_delivery_id IS NULL THEN
        RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
      END IF;
      SELECT customer_id
        INTO v_cached_customer_id
        FROM public.deliveries
       WHERE id = v_cached_delivery_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'DELIVERY_NOT_FOUND';
      END IF;
      IF v_actor_role = 'sales_rep' AND NOT EXISTS (
            SELECT 1 FROM public.customers
             WHERE id = v_cached_customer_id
               AND assigned_sales_rep = v_actor
          ) THEN
        RAISE EXCEPTION 'DELIVERY_SCOPE_DENIED';
      END IF;
      RAISE EXCEPTION 'IDEMPOTENCY_INTENT_MISMATCH'
        USING ERRCODE = '22023',
              DETAIL = jsonb_build_object(
                'operation', v_existing.operation,
                'result', v_existing.result
              )::text;
    END IF;
    -- The role again, after the wait on the key. Then the receipt just read is the answer: looking it up a second time
    -- could miss one that expired and was cleaned up meanwhile, and save a second delivery.
    IF NOT EXISTS (SELECT 1 FROM public.profiles
                    WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep', 'office')) THEN
      RAISE EXCEPTION 'INSUFFICIENT_ROLE: only admins, office staff and sales reps can create quick deliveries';
    END IF;
    RETURN v_existing.result;
  END IF;

  v_result := public._create_quick_delivery_confirmed(
    p_customer_id, p_items, p_driver_id, p_scheduled_date,
    p_delivery_notes, p_performed_by, p_idempotency_key, p_skip_invoice, v_confirmed
  );

  UPDATE public.idempotency_keys
     SET request_fingerprint = v_fingerprint,
         request_actor_id = v_actor
   WHERE idempotency_key = p_idempotency_key
     AND operation = 'create_quick_delivery';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RECEIPT_MISSING';
  END IF;

  RETURN v_result;
END;
$function$;

COMMENT ON FUNCTION public.create_quick_delivery(uuid, jsonb, uuid, date, text, uuid, text, boolean, jsonb) IS
  'Creates a quick delivery (order, delivery, optional draft invoice). p_confirmed is the preview_quick_delivery answer the user confirmed: the saved figures equal it or nothing is saved. total_cents in the reply is the order total, before any standing discount.';

ALTER FUNCTION public.preview_quick_delivery(uuid, jsonb, boolean) OWNER TO postgres;
ALTER FUNCTION public._quick_delivery_saved_figures(uuid, uuid, uuid) OWNER TO postgres;
ALTER FUNCTION public._create_quick_delivery_confirmed(uuid, jsonb, uuid, date, text, uuid, text, boolean, jsonb) OWNER TO postgres;
ALTER FUNCTION public.create_quick_delivery(uuid, jsonb, uuid, date, text, uuid, text, boolean, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.preview_quick_delivery(uuid, jsonb, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._quick_delivery_saved_figures(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._create_quick_delivery_confirmed(uuid, jsonb, uuid, date, text, uuid, text, boolean, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_quick_delivery(uuid, jsonb, uuid, date, text, uuid, text, boolean, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.preview_quick_delivery(uuid, jsonb, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_quick_delivery(uuid, jsonb, uuid, date, text, uuid, text, boolean, jsonb) TO authenticated, service_role;

DO $postflight$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(s.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public.create_quick_delivery(uuid,jsonb,uuid,date,text,uuid,text,boolean,jsonb)', '21bcb2e95303eb59cf213c9d1eca4158'),
      ('public.preview_quick_delivery(uuid,jsonb,boolean)', '2bc60aa5122ac71fc4fb6b6682f3a0a7'),
      ('public._create_quick_delivery_confirmed(uuid,jsonb,uuid,date,text,uuid,text,boolean,jsonb)', 'a65617920ecdebf5d9b3ade1c46e852b'),
      ('public._quick_delivery_saved_figures(uuid,uuid,uuid)', 'b5d3fdc3c81a1b7397312c2be9d3abf8'),
      ('public._create_quick_delivery_intent_impl_20260802(uuid,jsonb,uuid,date,text,uuid,text,boolean)', '4cd865a6a3b49cff3518b58666932066')) AS s(sig, md5)
   WHERE (SELECT md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text || '|' || p.proleakproof::text || '|' || p.proowner::regrole::text || '|' || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)), '<none>') || '|' || pg_get_function_arguments(p.oid) || '|' || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g, chr(31) ORDER BY g) FROM (SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g FROM aclexplode(p.proacl) a) x), '<empty>') END) FROM pg_proc p WHERE p.oid = to_regprocedure(s.sig)) IS DISTINCT FROM s.md5;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_CONFIRMED_POSTFLIGHT: body, attributes or grants not as written: %', v_bad;
  END IF;
  IF (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace
        AND o.proname IN ('create_quick_delivery', '_create_quick_delivery_intent_impl_20260802', 'preview_quick_delivery',
                          '_create_quick_delivery_confirmed', '_quick_delivery_saved_figures')) <> 5 THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_CONFIRMED_POSTFLIGHT: expected exactly one version of each function';
  END IF;
END;
$postflight$;

NOTIFY pgrst, 'reload schema';
