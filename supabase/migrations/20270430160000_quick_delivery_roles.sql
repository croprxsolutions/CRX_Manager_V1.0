-- ============================================================================
-- 20270430160000_quick_delivery_roles
-- Quick deliveries are created by admins, sales reps and office staff, not drivers (Mason, 2026-12-22).
-- ============================================================================
-- Contract: docs/plans/2026-12-22-quick-delivery-roles-CONTRACT.md.
--
-- WHAT: re-emits two functions from the 20270405130000 bodies (pinned below) with one role list, admin, sales_rep and
--   office, the same list as canQuickDeliver in src/pages/Deliveries.tsx:
--   create_quick_delivery: the role check, and the two saved-receipt checks cover exactly those roles.
--   _create_quick_delivery_intent_impl_20260802 (the private step behind it): the role check and its message.
--   Every other line is the 20270405130000 body.
--
-- NOT CHANGED: signature, defaults, owner, SECURITY DEFINER, search_path, EXECUTE grants, retry-key rules, prices,
--   stock, credit, commission, invoice and audit behavior. A driver can still be assigned to a quick delivery.
--   No table, column or policy changes and no rows change.
--
-- idempotency-body-check: exempt -- create_quick_delivery checks the key and binds the receipt to its owner; the private
--   step behind it looks the key up and records it (check_idempotency, save_idempotency), as in 20270405130000.
--
-- PINS: one md5 per function over its body (CR stripped), security mode, strict, volatility, leakproof, owner, settings,
--   argument list with defaults and EXECUTE grants (sorted), the same expression as 20270405130000.
--
-- APPLY: as ONE transaction (the migration runner, or psql -1 with ON_ERROR_STOP).
-- ROLLBACK: scripts/smoke/quick-delivery-roles-reverse.sql (one transaction) restores both 20270405130000 bodies.
--   No row is touched either way. The reverse file of 20270405130000 needs this change reversed first.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE quick_delivery_roles_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.quick_delivery_roles_tx') IS NULL THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_ROLES_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.quick_delivery_roles_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_ROLES_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace
        AND o.proname IN ('create_quick_delivery', '_create_quick_delivery_intent_impl_20260802')) <> 2 THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_ROLES_PREFLIGHT: expected exactly one version of each function';
  END IF;
  SELECT string_agg(s.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public.create_quick_delivery(uuid,jsonb,uuid,date,text,uuid,text,boolean)', 'ae1b22492b2d49c74012d063dbf300c8'),
      ('public._create_quick_delivery_intent_impl_20260802(uuid,jsonb,uuid,date,text,uuid,text,boolean)', '5c6543322aa9de7fb04e837f60b2f99f')) AS s(sig, md5)
   WHERE (SELECT md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text || '|' || p.proleakproof::text || '|' || p.proowner::regrole::text || '|' || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)), '<none>') || '|' || pg_get_function_arguments(p.oid) || '|' || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g, chr(31) ORDER BY g) FROM (SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g FROM aclexplode(p.proacl) a) x), '<empty>') END) FROM pg_proc p WHERE p.oid = to_regprocedure(s.sig)) IS DISTINCT FROM s.md5;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_ROLES_PREFLIGHT: not the reviewed body (missing, drifted or already replaced): %', v_bad;
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.create_quick_delivery(p_customer_id uuid, p_items jsonb, p_driver_id uuid DEFAULT NULL::uuid, p_scheduled_date date DEFAULT ((now() AT TIME ZONE 'America/Chicago'::text))::date, p_delivery_notes text DEFAULT NULL::text, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_skip_invoice boolean DEFAULT false)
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
    RETURN public._create_quick_delivery_intent_impl_20260802(
      p_customer_id, p_items, p_driver_id, p_scheduled_date,
      p_delivery_notes, p_performed_by, NULL, p_skip_invoice
    );
  END IF;

  v_fingerprint := encode(
    extensions.digest(
      convert_to(jsonb_build_object(
        'actor_id', v_actor,
        'customer_id', p_customer_id,
        'items', p_items,
        'driver_id', p_driver_id,
        'scheduled_date', p_scheduled_date,
        'delivery_notes', p_delivery_notes,
        'skip_invoice', p_skip_invoice
      )::text, 'UTF8'),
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
    RETURN public._create_quick_delivery_intent_impl_20260802(
      p_customer_id, p_items, p_driver_id, p_scheduled_date,
      p_delivery_notes, p_performed_by, p_idempotency_key, p_skip_invoice
    );
  END IF;

  v_result := public._create_quick_delivery_intent_impl_20260802(
    p_customer_id, p_items, p_driver_id, p_scheduled_date,
    p_delivery_notes, p_performed_by, p_idempotency_key, p_skip_invoice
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

CREATE OR REPLACE FUNCTION public._create_quick_delivery_intent_impl_20260802(p_customer_id uuid, p_items jsonb, p_driver_id uuid DEFAULT NULL::uuid, p_scheduled_date date DEFAULT ((now() AT TIME ZONE 'America/Chicago'::text))::date, p_delivery_notes text DEFAULT NULL::text, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_skip_invoice boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid; v_actor_role text;
  v_order_id uuid; v_order_number text;
  v_delivery_id uuid; v_delivery_number text;
  v_invoice_id uuid; v_invoice_number text;
  v_item jsonb; v_order_item_id uuid; v_product record;
  v_inv record; v_total_cents bigint := 0; v_total_cost_cents bigint := 0;
  v_item_price_cents bigint; v_item_qty numeric; v_sort integer := 0;
  v_customer record; v_split jsonb;
  v_order_profit numeric; v_split_total numeric; v_net_available numeric;
  v_ar_balance_cents bigint; v_projected_cents bigint;
  v_credit_warning boolean := false; v_admin record;
  v_result jsonb; v_existing jsonb;
  -- U9 stock-policy WARN-NOT-BLOCK
  v_short_count int := 0;
  v_stock_warnings text[] := '{}';
  v_short_product_ids uuid[] := '{}';
BEGIN
  PERFORM set_config('crx.chicago_date_cutover', '20260905200400', true);
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  SELECT role INTO v_actor_role
  FROM profiles
  WHERE id = v_actor AND is_active = true;
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep', 'office') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only admins, office staff and sales reps can create quick deliveries';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'create_quick_delivery');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_customer FROM customers WHERE id = p_customer_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Customer not found'; END IF;
  IF NOT v_customer.is_active THEN RAISE EXCEPTION 'Customer is inactive'; END IF;
  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one item is required';
  END IF;

  FOR v_item IN
    SELECT jsonb_build_object('product_id', sub.product_id::text, 'quantity', sub.quantity) AS item
      FROM (
        SELECT (elem->>'product_id')::uuid AS product_id,
               SUM((elem->>'quantity')::numeric) AS quantity
          FROM jsonb_array_elements(p_items) elem
         GROUP BY (elem->>'product_id')::uuid
      ) sub
  LOOP
    SELECT * INTO v_product FROM products WHERE id = (v_item->>'product_id')::uuid AND is_active = true;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Product not found or inactive: %', v_item->>'product_id';
    END IF;
    v_item_qty := (v_item->>'quantity')::numeric;

    SELECT * INTO v_inv FROM inventory
    WHERE product_id = v_product.id AND location = 'Main Warehouse' FOR UPDATE;
    v_net_available := COALESCE(v_inv.quantity_available, 0) - COALESCE(v_inv.quantity_prebooked, 0);
    -- U9: WARN-NOT-BLOCK (was: RAISE EXCEPTION 'Insufficient inventory ...').
    -- Same net-available math; delivery proceeds, short products are flagged/notified.
    IF NOT FOUND OR v_net_available < v_item_qty THEN
      v_short_count := v_short_count + 1;
      v_short_product_ids := array_append(v_short_product_ids, v_product.id);
      v_stock_warnings := array_append(v_stock_warnings,
        v_product.product_name || ': need ' || v_item_qty || ', only ' ||
        GREATEST(v_net_available, 0) || ' net available (' ||
        COALESCE(v_inv.quantity_available, 0) || ' on hand, ' ||
        COALESCE(v_inv.quantity_prebooked, 0) || ' prebooked)');
      -- U9 (Codex R2 P2): with NO Main Warehouse row the later prebook UPDATE
      -- would no-op and the shortage would vanish from the position math. Seed a
      -- zero row so the aggregate goes visibly negative (complete_job pattern).
      IF NOT FOUND THEN
        INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, manufactured_at_delivery)
        VALUES (v_product.id, 'Main Warehouse', 0, 0, true)  -- surfaces on /integrity-cleanup (P4-7 phantom-row flag)
        ON CONFLICT DO NOTHING;
      END IF;
    END IF;

    v_item_price_cents := CASE v_customer.assigned_tier
      WHEN 1 THEN ROUND(COALESCE(v_product.tier1_price, 0) * 100)
      WHEN 2 THEN ROUND(COALESCE(v_product.tier2_price, v_product.tier1_price, 0) * 100)
      ELSE ROUND(COALESCE(v_product.tier3_price, v_product.tier1_price, 0) * 100)
    END;
    v_total_cents := v_total_cents + safe_cents_qty(v_item_price_cents, v_item_qty);
  END LOOP;

  IF COALESCE(v_customer.credit_limit_cents, 0) > 0 THEN
    SELECT COALESCE(SUM(balance_cents), 0) INTO v_ar_balance_cents
      FROM invoices WHERE customer_id = p_customer_id
        AND status IN ('draft', 'posted', 'overdue');
    v_projected_cents := v_ar_balance_cents + v_total_cents;
    IF v_projected_cents >= v_customer.credit_limit_cents THEN
      v_credit_warning := true;
      INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
      VALUES ('credit_limit_warning',
        'WARNING: Quick delivery for "' || v_customer.farm_name || '" projected to push AR exposure to $' ||
          (v_projected_cents / 100.0)::numeric(12,2) ||
          ' (limit $' || (v_customer.credit_limit_cents / 100.0)::numeric(12,2) ||
          '). Current AR (draft+posted+overdue) is $' || (v_ar_balance_cents / 100.0)::numeric(12,2) ||
          '. Delivery proceeded; review with finance.',
        v_actor, 'customer', p_customer_id, p_customer_id);
      FOR v_admin IN SELECT id FROM profiles WHERE role = 'admin' AND is_active = true LOOP
        INSERT INTO notifications (user_id, title, message, notification_type, related_entity_type, related_entity_id)
        VALUES (v_admin.id,
          'Credit Limit Exceeded — ' || v_customer.farm_name,
          'A quick delivery was created for ' || v_customer.farm_name ||
            ' that projects AR exposure to $' || (v_projected_cents / 100.0)::numeric(12,2) ||
            ', exceeding the $' || (v_customer.credit_limit_cents / 100.0)::numeric(12,2) ||
            ' credit limit. Current AR (incl. draft+overdue) is $' ||
            (v_ar_balance_cents / 100.0)::numeric(12,2) ||
            '. The delivery proceeded; please review.',
          'credit_warning', 'customer', p_customer_id);
      END LOOP;
    END IF;
  END IF;

  v_split := v_customer.default_commission_split;
  IF v_split IS NOT NULL AND v_split ? 'splits' AND jsonb_array_length(v_split->'splits') > 0 THEN
    SELECT COALESCE(SUM((elem->>'percentage')::numeric), 0)
      INTO v_split_total FROM jsonb_array_elements(v_split->'splits') elem;
    IF ABS(v_split_total - 100) > 0.01 THEN
      RAISE EXCEPTION 'Customer commission splits must sum to 100%% (got %.2f%%). Fix customer settings before creating delivery.', v_split_total;
    END IF;
  END IF;

  v_order_id := gen_random_uuid();
  v_order_number := generate_order_number();
  INSERT INTO orders (id, order_number, customer_id, status, order_date, notes, total_price, total_cost, total_profit, total_margin_pct, commission_split)
  VALUES (v_order_id, v_order_number, p_customer_id, 'confirmed', (now() AT TIME ZONE 'America/Chicago')::date, 'Quick delivery', 0, 0, 0, 0, v_customer.default_commission_split);

  v_delivery_id := gen_random_uuid();
  v_delivery_number := next_delivery_number();
  INSERT INTO deliveries (id, delivery_number, order_id, customer_id, assigned_driver, scheduled_date, status, delivery_notes, is_quick_delivery, created_by)
  VALUES (v_delivery_id, v_delivery_number, v_order_id, p_customer_id, p_driver_id, p_scheduled_date, 'scheduled', p_delivery_notes, true, v_actor);

  IF NOT p_skip_invoice THEN
    v_invoice_id := gen_random_uuid();
    v_invoice_number := next_invoice_number('chemical_sale');
    INSERT INTO invoices (id, invoice_number, invoice_type, order_id, delivery_id, customer_id, status, total_amount_cents, paid_amount_cents, prepay_applied_cents, invoice_date, is_quick_delivery, created_by)
    VALUES (v_invoice_id, v_invoice_number, 'chemical_sale', v_order_id, v_delivery_id, p_customer_id, 'draft', 0, 0, 0, (now() AT TIME ZONE 'America/Chicago')::date, true, v_actor);
  END IF;

  v_total_cents := 0;
  v_total_cost_cents := 0;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_sort := v_sort + 1;
    SELECT * INTO v_product FROM products WHERE id = (v_item->>'product_id')::uuid;
    v_item_qty := (v_item->>'quantity')::numeric;

    v_item_price_cents := CASE v_customer.assigned_tier
      WHEN 1 THEN ROUND(COALESCE(v_product.tier1_price, 0) * 100)
      WHEN 2 THEN ROUND(COALESCE(v_product.tier2_price, v_product.tier1_price, 0) * 100)
      ELSE ROUND(COALESCE(v_product.tier3_price, v_product.tier1_price, 0) * 100)
    END;

    v_total_cents := v_total_cents + safe_cents_qty(v_item_price_cents, v_item_qty);
    v_total_cost_cents := v_total_cost_cents + ROUND(COALESCE(v_product.current_cost, 0) * 100 * v_item_qty)::bigint;

    INSERT INTO order_items (order_id, product_id, product_name, total_units_needed, price_per_unit, cost_per_unit, quantity_delivered, quantity_remaining, total_price, profit, net_margin, sort_order)
    VALUES (
      v_order_id, v_product.id, v_product.product_name, v_item_qty,
      (v_item_price_cents / 100.0)::numeric,
      COALESCE(v_product.current_cost, 0),
      0, v_item_qty,
      (v_item_price_cents / 100.0)::numeric * v_item_qty,
      ((v_item_price_cents / 100.0)::numeric - COALESCE(v_product.current_cost, 0)) * v_item_qty,
      CASE WHEN (v_item_price_cents / 100.0)::numeric > 0
        THEN (((v_item_price_cents / 100.0)::numeric - COALESCE(v_product.current_cost, 0))
              / (v_item_price_cents / 100.0)::numeric) * 100
        ELSE 0
      END,
      v_sort)
    RETURNING id INTO v_order_item_id;

    INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size)
    VALUES (v_delivery_id, v_order_item_id, v_product.id, v_item_qty, 0, COALESCE(v_item->>'unit_size', v_product.unit_size));

    IF NOT p_skip_invoice THEN
      INSERT INTO invoice_items (invoice_id, order_item_id, product_id, description, quantity, unit_price_cents, extended_cents, cost_cents, sort_order)
      VALUES (v_invoice_id, v_order_item_id, v_product.id, v_product.product_name, v_item_qty, v_item_price_cents,
        safe_cents_qty(v_item_price_cents, v_item_qty), ROUND(COALESCE(v_product.current_cost, 0) * 100)::bigint, v_sort);
    END IF;

    UPDATE inventory SET quantity_prebooked = quantity_prebooked + v_item_qty, updated_at = now()
    WHERE product_id = v_product.id AND location = 'Main Warehouse';

    -- U9: flag the prebooked ledger row for review when the product was short.
    INSERT INTO inventory_transactions (product_id, transaction_type, quantity, order_id, delivery_id, performed_by, notes, requires_review)
    VALUES (v_product.id, 'prebooked', v_item_qty, v_order_id, v_delivery_id, v_actor,
      'Quick delivery prebooked: ' || v_delivery_number ||
        CASE WHEN v_product.id = ANY(v_short_product_ids) THEN ' [SHORT STOCK — review required]' ELSE '' END,
      v_product.id = ANY(v_short_product_ids));
  END LOOP;

  UPDATE orders SET total_price = (v_total_cents / 100.0)::numeric, total_cost = (v_total_cost_cents / 100.0)::numeric,
    total_profit = ((v_total_cents - v_total_cost_cents) / 100.0)::numeric,
    total_margin_pct = CASE WHEN v_total_cents > 0 THEN ROUND((v_total_cents - v_total_cost_cents)::numeric / v_total_cents * 100, 2) ELSE 0 END
  WHERE id = v_order_id;

  IF NOT p_skip_invoice THEN
    UPDATE invoices SET total_amount_cents = v_total_cents, total_cost_cents = v_total_cost_cents WHERE id = v_invoice_id;
  END IF;

  v_order_profit := (v_total_cents - v_total_cost_cents) / 100.0;
  PERFORM _insert_commissions_for_order(
    v_order_id, p_customer_id, v_order_profit,
    v_split, (now() AT TIME ZONE 'America/Chicago')::date
  );

  -- U9: short-stock WARN emit (mirrors the credit-limit warn+notify pattern above).
  IF v_short_count > 0 THEN
    INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
    VALUES ('quick_delivery_short_stock',
      'WARNING: Quick delivery ' || v_delivery_number || ' for "' || v_customer.farm_name ||
        '" created with ' || v_short_count || ' product(s) short on stock: ' ||
        array_to_string(v_stock_warnings, ' | ') ||
        '. Delivery proceeded; net inventory may be negative — review with the warehouse.',
      v_actor, 'delivery', v_delivery_id, p_customer_id);
    FOR v_admin IN SELECT id FROM profiles WHERE role = 'admin' AND is_active = true LOOP
      INSERT INTO notifications (user_id, title, message, notification_type, related_entity_type, related_entity_id)
      VALUES (v_admin.id,
        'Short Stock — Quick Delivery ' || v_delivery_number,
        'Quick delivery ' || v_delivery_number || ' for ' || v_customer.farm_name ||
          ' was created but ' || v_short_count || ' product(s) did not have enough stock: ' ||
          array_to_string(v_stock_warnings, ' | ') ||
          '. The delivery proceeded; please review inventory.',
        'stock_warning', 'delivery', v_delivery_id);
    END LOOP;
  END IF;

  INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_role, new_values, total_impact_cents, description)
  VALUES (
    'order_created', 'order', v_order_id, v_actor_role,
    jsonb_build_object(
      'order_number', v_order_number,
      'customer_id', p_customer_id,
      'customer_name', v_customer.farm_name,
      'total_cents', v_total_cents,
      'total_cost_cents', v_total_cost_cents,
      'is_quick_delivery', true,
      'delivery_id', v_delivery_id,
      'invoice_id', v_invoice_id,
      'credit_warning', v_credit_warning
    ),
    v_total_cents,
    'Quick delivery order ' || v_order_number || ' for ' || v_customer.farm_name ||
      ' — $' || (v_total_cents / 100.0)::numeric(12,2)
  );

  INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_role, new_values, total_impact_cents, description)
  VALUES (
    'delivery_created', 'delivery', v_delivery_id, v_actor_role,
    jsonb_build_object(
      'delivery_number', v_delivery_number,
      'order_id', v_order_id,
      'order_number', v_order_number,
      'customer_id', p_customer_id,
      'scheduled_date', p_scheduled_date,
      'assigned_driver', p_driver_id,
      'is_quick_delivery', true
    ),
    v_total_cents,
    'Delivery ' || v_delivery_number || ' scheduled for ' || p_scheduled_date::text ||
      ' (' || v_customer.farm_name || ')'
  );

  -- U9: additive result fields — warnings[] + stock_warning flag.
  v_result := jsonb_build_object('order_id', v_order_id, 'delivery_id', v_delivery_id, 'invoice_id', v_invoice_id,
    'order_number', v_order_number, 'delivery_number', v_delivery_number, 'invoice_number', v_invoice_number,
    'total_cents', v_total_cents, 'credit_warning', v_credit_warning,
    'stock_warning', (v_short_count > 0), 'short_stock_count', v_short_count,
    'warnings', to_jsonb(v_stock_warnings));

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'create_quick_delivery', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

DO $postflight$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(s.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public.create_quick_delivery(uuid,jsonb,uuid,date,text,uuid,text,boolean)', '8b65b4cd8053cc0a6fae6086d05d6ae2'),
      ('public._create_quick_delivery_intent_impl_20260802(uuid,jsonb,uuid,date,text,uuid,text,boolean)', '4cd865a6a3b49cff3518b58666932066')) AS s(sig, md5)
   WHERE (SELECT md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text || '|' || p.proleakproof::text || '|' || p.proowner::regrole::text || '|' || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)), '<none>') || '|' || pg_get_function_arguments(p.oid) || '|' || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g, chr(31) ORDER BY g) FROM (SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g FROM aclexplode(p.proacl) a) x), '<empty>') END) FROM pg_proc p WHERE p.oid = to_regprocedure(s.sig)) IS DISTINCT FROM s.md5;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_ROLES_POSTFLIGHT: body, attributes or grants not as written: %', v_bad;
  END IF;
  IF (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace
        AND o.proname IN ('create_quick_delivery', '_create_quick_delivery_intent_impl_20260802')) <> 2 THEN
    RAISE EXCEPTION 'QUICK_DELIVERY_ROLES_POSTFLIGHT: expected exactly one version of each function';
  END IF;
END;
$postflight$;
