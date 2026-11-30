-- M8: the Office role for billing staff (Deann Keys; a second user next year without a code change).
--
-- WHAT IT DOES
-- Adds a sixth role, office, that Mason gives a user in Settings -> Users. Mason's rules (billing plan 5 Nov,
-- "yes to all 8"; 16 Nov): Office CAN enter chemical sales and post them, take payments, apply prepays, print or
-- email statements. Office CANNOT edit posted invoices, void, write off, run finance charges, close or reopen a
-- month, or unpost. Office sees only what customers are billed: never cost or margin. Taha's plan answers (30 Nov):
-- "enter a sale" is New Order, Quick Delivery, invoice drafts and Bill the rest (no quotes, bookings, dispatch or
-- purchasing); a below-cost line needs an admin, as for a rep.
--
-- HOW
-- 1. profiles_role_check allows 'office'. admin_update_profile (Settings) accepts it; _guard_profile_role_lock is
--    unchanged, so only an admin assigns it.
-- 2. Four helpers shaped like is_admin() / require_admin(): is_office(), is_billing_staff() (admin or office),
--    require_billing_staff(), require_admin_sales_rep_or_office(). is_admin() itself is NOT touched: it gates cost.
-- 3. An allow-list. Each gate below is re-created from its staging body (md5 pinned) with only its role line
--    changed; nothing else in any body moves. Office takes the admin's customer scope (every customer; a rep's
--    "own invoices only" checks test role = 'sales_rep', which Office is not) and the rep's cost path (anything not
--    an admin gets no cost: save_invoice derives cost on the server, get_inventory_position and the below-cost
--    refusal strip it, and the cost columns stay revoked from the API role).
--      New Order:      _begin_below_cost_money_write, _create_direct_order_below_cost_impl_20260810
--      Quick Delivery: create_quick_delivery, _create_quick_delivery_intent_impl_20260802,
--                      next_delivery_number, next_invoice_number (also used by Bill the rest)
--      Drafts:         _save_invoice_below_cost_impl_20260810, _save_invoice_split_provenance_impl_20260719,
--                      _save_invoice_lineage_unaware_impl_20260827 (a posted invoice still refuses a save)
--      Bill the rest:  _create_invoice_for_unbilled_delivery_idem_impl_20260721, _..._impl_20260718 (admin -> admin
--                      or office; the result carries billed cents only)
--      Post:           post_invoice, _post_invoice_idem_impl_20260721, _post_invoice_public_impl_20260718,
--                      _post_invoice_customer_scope_impl, _post_invoice_impl_20260714, generate_rup_sales_records,
--                      batch_post_invoices, post_invoice_group, _post_invoice_group_customer_scope_impl
--      Payments:       allocate_payment (its open-invoice comparison mirrors invoices_select, widened the same way)
--      Prepays:        _apply_prepay_to_invoice_replay_impl_20261015, batch_apply_prepayments (+ its replay impl),
--                      _create_prepay_check_splits_replay_impl_20261015 (enter a prepay check). Edit and delete of a
--                      prepay stay admin-only.
--      Statements/AR:  get_ar_aging, get_customer_statement (+ scoped impl), get_detailed_statement_data,
--                      get_customer_transaction_review
--      Screen reads:   get_customer_summary, customer_credit_exposure, check_customer_credit_limit,
--                      _check_credit_limit, _get_inventory_position_cost_impl_20261019 (the wrapper strips cost for
--                      anyone not admin), get_bill_split_payers (invoice PDF)
--      Housekeeping:   _admin_update_profile_replay_impl_20261015 (accepts the role), retire_uncertain_request
-- 4. 25 SELECT row rules let an active office user read: where a rule has one admin branch, office joins that branch,
--    so every other condition beside it (a live parent, deleted_at) still applies; a rule with no is_admin() call
--    gains an office branch beside it. Tables: invoices and their lines, shares and allocations, payments, prepays,
--    credit memos, write-offs, returned-check reversals, accounting periods, customers and contacts, orders and
--    their lines and shares, deliveries and their lines, remainders and outside-billed marks, stock; and the email
--    log for statement emails only (Aging's "last emailed"; other emails' bodies stay closed). No write rule changes.
-- 5. Office bills chemical sales and charges: a field application invoice is saved and posted by an admin or rep
--    (OFFICE_FIELD_INVOICE_REFUSED in the draft writer and the poster every post path reaches).
--
-- STILL REFUSED FOR OFFICE (unchanged, proved by scripts/smoke/prove-m8-office-role-real-schema.mjs)
-- void_invoice, void_invoice_group, batch_void_invoices, delete_invoices, void_payment, apply_write_off,
-- reverse_write_off, generate_finance_charges, preview_finance_charges, close_accounting_period,
-- reopen_accounting_period, get_monthly_summary, generate_batch_statements, edit_prepay_credit, delete_prepay_credit,
-- unpost_invoice, unpost_invoice_group, issue_return_credit, record_outside_refund, record_returned_check,
-- create_commission_payment, create_vendor_bill, get_admin_cost_fields, get_season_comparison (Profit row),
-- create_rush_order, admin_update_profile; a save to a posted invoice (a no-op); a below-cost line (no cost in the
-- message); a quick delivery's draft posted before the delivery is completed; a delivery billed outside CRX.
--
-- ROLLBACK (its own reviewed migration): scripts/smoke/m8-office-role-reverse.sql restores every body and row rule
-- byte-identical (md5 pinned both ways), drops the helpers and the role. It refuses while any profile still has the
-- office role. Proven by scripts/smoke/prove-m8-office-role-real-schema.mjs.
--
-- ORDERING: after 20270319120000 (the newest on staging when written; #2686's 20270318110000 body of
-- _save_invoice_lineage_unaware_impl_20260827 is the one pinned here). Open PR #2762 re-creates get_ar_aging, pinned
-- here too: whichever lands second re-generates its copy; the preflight refuses a drifted body, so nothing applies
-- over a newer one.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE m8_office_role_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.m8_office_role_tx') IS NULL THEN
    RAISE EXCEPTION 'M8_OFFICE_PREFLIGHT: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.m8_office_role_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'M8_OFFICE_PREFLIGHT: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  -- Every body this file replaces is the reviewed staging body (md5 of prosrc, CR stripped).
  SELECT string_agg(s.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public._begin_below_cost_money_write(text,uuid,jsonb)', 'c458a79c1697a837f7d491bcb460f1e2'),
      ('public._create_direct_order_below_cost_impl_20260810(uuid,date,text,text,jsonb,uuid,text,text)', '903226384fc44b94e1d909f33cafe73d'),
      ('public.create_quick_delivery(uuid,jsonb,uuid,date,text,uuid,text,boolean)', '47eb2fd8e997ca73719c121d3081b1f2'),
      ('public._create_quick_delivery_intent_impl_20260802(uuid,jsonb,uuid,date,text,uuid,text,boolean)', '32f1203a11402ab781c1aec596a93d11'),
      ('public.next_delivery_number()', '8e7c5fd21654f7a943c343080989f08b'),
      ('public.next_invoice_number(text)', '4bd5940fe40d35b2648a50c1429b4a57'),
      ('public._save_invoice_below_cost_impl_20260810(jsonb,jsonb,text)', 'd44ede827262427c98b63047c70aac76'),
      ('public._save_invoice_split_provenance_impl_20260719(jsonb,jsonb,text)', 'c401e03f711b093adfc7c29ef78856aa'),
      ('public._save_invoice_lineage_unaware_impl_20260827(jsonb,jsonb,text)', 'f0dd30f611c51f6a7ae9f38624496bed'),
      ('public._create_invoice_for_unbilled_delivery_idem_impl_20260721(uuid,uuid,text,text,bigint,numeric)', 'a10431ebf25eec0ce4602c22bbdbd4f3'),
      ('public._create_invoice_for_unbilled_delivery_impl_20260718(uuid,uuid,text,text,bigint,numeric)', 'da66a8f6f4c7975f1cb523251ba57bf2'),
      ('public.post_invoice(uuid,text,text)', '70efd3b96566fa3f25a27d43130c128f'),
      ('public._post_invoice_idem_impl_20260721(uuid,text)', '24d9126a3ae46dcd8fe0ad948e3ec67b'),
      ('public._post_invoice_public_impl_20260718(uuid,text)', '03f3a867242a602381c2c8c4d5de872b'),
      ('public._post_invoice_customer_scope_impl(uuid,text)', 'ae0529c67eac64ec849f7908a3bf8ce4'),
      ('public._post_invoice_impl_20260714(uuid,text)', 'c0b00ff9cb14bedf6f202f9595e834d3'),
      ('public.generate_rup_sales_records(uuid,text)', 'd9061b895454188d3aba4cbd03ad585f'),
      ('public.batch_post_invoices(jsonb,text)', '9cd684619df9db85ff59c97b70b82154'),
      ('public.post_invoice_group(uuid,uuid,jsonb,text)', '4cc856d0ba6b8c631f0974538a8c0a70'),
      ('public._post_invoice_group_customer_scope_impl(uuid,uuid,text)', '17e79e3854d83371e12fd8cabd08e468'),
      ('public.allocate_payment(uuid,bigint,text,text,text,date,text,jsonb,uuid,text,jsonb)', '8c06ba0ae1515b53522313971595c40a'),
      ('public._apply_prepay_to_invoice_replay_impl_20261015(uuid,uuid,bigint,uuid,text)', '0798c3f8e48d95dadb99aab568ce0ed8'),
      ('public.batch_apply_prepayments(jsonb,uuid,text)', '38d475b75881ce1a112b1a878200dd21'),
      ('public._batch_apply_prepayments_replay_impl_20261015(jsonb,uuid,text)', '3ea84b521697fba3f39fa3680ebdadff'),
      ('public._create_prepay_check_splits_replay_impl_20261015(uuid,text,jsonb,uuid,text,bigint)', '9f715b7c469be00feb68a917f6158c5a'),
      ('public.get_ar_aging(date)', '9e5cb5782325ab1b75e3fd1f15399ec0'),
      ('public.get_customer_transaction_review(uuid,date,date)', 'a03f97b9283e50b95aa9831c819b3306'),
      ('public.get_detailed_statement_data(uuid,date,text)', '39bff03a5887f66b43ad35679c538263'),
      ('public.get_customer_statement(uuid,date,date)', '3b5f003421359beb0a068005c99fb020'),
      ('public._get_customer_statement_scoped_impl(uuid,date,date)', '9a6e367dee96382a0b6d78ebb02f615d'),
      ('public.get_customer_summary(uuid)', '0e4c09c5f8befef272f8b31a005a952f'),
      ('public.customer_credit_exposure(uuid)', 'a6a3119e6562a1d416b1808dc20b09c7'),
      ('public.check_customer_credit_limit(uuid)', 'f98d7c35de0d0d7a81c973d2425ff181'),
      ('public._check_credit_limit(uuid,bigint)', 'dd2a739cca4ba39bdffc3c7df4d17c83'),
      ('public._get_inventory_position_cost_impl_20261019()', '1cdc9c17e31ec76d997165f763926af5'),
      ('public.get_bill_split_payers(uuid)', '1b6b69c21db57b4093246e775c22a732'),
      ('public._admin_update_profile_replay_impl_20261015(uuid,text,text,text,boolean,text[],text)', 'c5e5ea2a7a810930d1b23ce9622028d6'),
      ('public.retire_uncertain_request(text,text,text)', '78a5951b90ae6c642b9ae6dd5c7a516d')) AS s(sig, md5)
   WHERE (SELECT md5(replace(p.prosrc, chr(13), '') || '|' || COALESCE(p.proacl::text, '')) FROM pg_proc p WHERE p.oid = to_regprocedure(s.sig)) IS DISTINCT FROM s.md5;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'M8_OFFICE_PREFLIGHT: not the reviewed body (missing, drifted or already replaced): %', v_bad;
  END IF;
  -- Every row rule this file widens reads as reviewed (md5 of pg_policies.qual).
  SELECT string_agg(s.tbl || '.' || s.pol, ', ') INTO v_bad
    FROM (VALUES
      ('invoices', 'invoices_select', '3d3a34949dfbd7acea0a84bfb4bc2f7b'),
      ('invoice_items', 'invoice_items_select', 'c90daa0887dcea025faec3293e37bb55'),
      ('invoice_shares', 'invoice_shares_select', '365eb7ed5eda0bed212ce5875d2e4b65'),
      ('invoice_line_allocations', 'invoice_line_alloc_select', '208881c4ac64dd4efb472f15ff189db7'),
      ('payments', 'payments_select', '5a1b4bfb85eb19114a1751e32ce3e54f'),
      ('allocation_sets', 'allocation_sets_select', '208881c4ac64dd4efb472f15ff189db7'),
      ('prepay_credits', 'prepay_credits_select', '208881c4ac64dd4efb472f15ff189db7'),
      ('prepay_applications', 'prepay_applications_select', '208881c4ac64dd4efb472f15ff189db7'),
      ('credit_memo_applications', 'credit_memo_apps_select', '571b4f70f65fd2ca355e470da4b47149'),
      ('write_offs', 'write_offs_select_admin', '66fd10aacad168456e99f62fd17b4500'),
      ('money_reversals', 'money_reversals_admin_read', '33279551d963ae8d98dd3648b7eb94ab'),
      ('money_reversal_lines', 'money_reversal_lines_admin_read', '33279551d963ae8d98dd3648b7eb94ab'),
      ('accounting_periods', 'accounting_periods_select_admin', '66fd10aacad168456e99f62fd17b4500'),
      ('email_log', 'email_log_admin_select', 'a461f61f0f822dfa72c118e7dc02079d'),
      ('customers', 'customers_select', '66f81cc6ce0a0f1a8d1a19f236316ca1'),
      ('customer_contacts', 'customer_contacts_select', '5a1b4bfb85eb19114a1751e32ce3e54f'),
      ('orders', 'orders_select', '5a1b4bfb85eb19114a1751e32ce3e54f'),
      ('order_items', 'oitems_select', '5a1b4bfb85eb19114a1751e32ce3e54f'),
      ('order_shares', 'order_shares_select', 'e219658b821dc8e7dafe62b347931244'),
      ('order_item_shares', 'order_item_shares_select', '292c937036a271ff39b9ac0d77a8959b'),
      ('deliveries', 'del_select', '9d2efbefb033e71e25985668ababe732'),
      ('delivery_items', 'del_items_select', 'ce62faa68a8cc49c782a29ca550f40e5'),
      ('delivery_external_billings', 'delivery_external_billings_office_select', '234566e217ac8b2a4f557d3ed52efe8a'),
      ('delivery_remainders', 'del_rem_select', '1cd7cce00b70c1a6f4b191249ea8bae1'),
      ('inventory', 'inventory_select', '69eed422c1d434f4a595b5d2eed3a91a')) AS s(tbl, pol, md5)
   WHERE (SELECT md5(qual || '|' || array_to_string(roles, ',') || '|' || permissive) FROM pg_policies
           WHERE schemaname = 'public' AND tablename = s.tbl AND policyname = s.pol AND cmd = 'SELECT')
         IS DISTINCT FROM s.md5;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'M8_OFFICE_PREFLIGHT: row rule not as reviewed: %', v_bad;
  END IF;
  IF (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'public.profiles'::regclass AND conname = 'profiles_role_check')
     IS DISTINCT FROM $c$CHECK ((role = ANY (ARRAY['admin'::text, 'sales_rep'::text, 'driver'::text, 'applicator'::text, 'entity_recipient'::text])))$c$ THEN
    RAISE EXCEPTION 'M8_OFFICE_PREFLIGHT: profiles_role_check is not the reviewed role list';
  END IF;
  IF to_regprocedure('public.is_office()') IS NOT NULL OR to_regprocedure('public.is_billing_staff()') IS NOT NULL
     OR to_regprocedure('public.require_billing_staff()') IS NOT NULL
     OR to_regprocedure('public.require_admin_sales_rep_or_office()') IS NOT NULL THEN
    RAISE EXCEPTION 'M8_OFFICE_PREFLIGHT: an office helper already exists';
  END IF;
END;
$preflight$;

-- 1. The role. Mason assigns it in Settings -> Users (admin_update_profile, admin only; _guard_profile_role_lock
--    is unchanged, so nobody else can).
ALTER TABLE public.profiles DROP CONSTRAINT profiles_role_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_role_check CHECK (role = ANY (ARRAY['admin'::text, 'sales_rep'::text, 'driver'::text, 'applicator'::text, 'entity_recipient'::text, 'office'::text]));

-- 2. The helpers, the same shape as is_admin() / require_admin() (active profile only).
CREATE FUNCTION public.is_office()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN EXISTS (
    SELECT 1
      FROM public.profiles
     WHERE id = (SELECT auth.uid())
       AND role = 'office'
       AND is_active = true
  );
END;
$function$;

-- Admin or office: who may bill, take payments and read A/R. Never a cost gate (cost stays is_admin()).
CREATE FUNCTION public.is_billing_staff()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN EXISTS (
    SELECT 1
      FROM public.profiles
     WHERE id = (SELECT auth.uid())
       AND role IN ('admin', 'office')
       AND is_active = true
  );
END;
$function$;

CREATE FUNCTION public.require_billing_staff()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_role text;
BEGIN
  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid() AND is_active = true;
  IF v_role IS NULL OR v_role NOT IN ('admin', 'office') THEN
    RAISE EXCEPTION 'Permission denied: requires admin or office role';
  END IF;
END;
$function$;

CREATE FUNCTION public.require_admin_sales_rep_or_office()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_role text;
BEGIN
  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid() AND is_active = true;
  IF v_role IS NULL OR v_role NOT IN ('admin', 'sales_rep', 'office') THEN
    RAISE EXCEPTION 'Permission denied: requires admin, sales_rep or office role';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.is_office() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_office() TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.is_billing_staff() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_billing_staff() TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.require_billing_staff() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.require_billing_staff() TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.require_admin_sales_rep_or_office() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.require_admin_sales_rep_or_office() TO authenticated, service_role;

-- 3. The gates Office passes (each body is the staging body with only the role lines changed), then the row rules
--    Office reads through (each keeps its old rule and adds "or an active office user").
-- public._begin_below_cost_money_write(text,uuid,jsonb)
CREATE OR REPLACE FUNCTION public._begin_below_cost_money_write(p_operation text, p_performed_by uuid, p_payload jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
BEGIN
  IF p_operation NOT IN (
    'create_direct_order', 'create_rush_order', 'bulk_import_order',
    'update_order_items', 'price_order', 'save_invoice', 'save_quote',
    'convert_quote_to_order', 'draw_down_quote',
    'restore_quote_version', 'duplicate_quote'
  ) THEN
    RAISE EXCEPTION 'BELOW_COST_OPERATION_INVALID';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = v_actor
      AND p.is_active = true
      AND p.role IN ('admin', 'sales_rep', 'office')
  ) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  PERFORM set_config('app.crx_below_cost_operation', p_operation, true);
  PERFORM set_config(
    'app.crx_below_cost_reason',
    COALESCE(public._below_cost_reason_from_json(p_payload), ''),
    true
  );
END;
$function$;

-- public._create_direct_order_below_cost_impl_20260810(uuid,date,text,text,jsonb,uuid,text,text)
CREATE OR REPLACE FUNCTION public._create_direct_order_below_cost_impl_20260810(p_customer_id uuid, p_order_date date, p_order_name text DEFAULT NULL::text, p_notes text DEFAULT NULL::text, p_items jsonb DEFAULT '[]'::jsonb, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_customer_po_number text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_role text;
  v_order_id uuid;
  v_order_number text;
  v_item jsonb;
  v_total_price numeric := 0;
  v_total_cost numeric := 0;
  v_total_profit numeric;
  v_total_margin_pct numeric;
  v_customer record;
  v_cached_result jsonb;
  v_result jsonb;
  v_inv record;
  v_warnings text[] := '{}';
  v_qty numeric;
  v_net_position numeric;
  v_canonical_profit numeric;  -- DELTA-A
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by <> v_actor THEN
    RAISE EXCEPTION 'Actor mismatch';
  END IF;

  SELECT role INTO v_actor_role
  FROM profiles WHERE id = v_actor AND is_active = true;
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep', 'office') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_cached_result := check_idempotency(p_idempotency_key, 'create_direct_order');
    IF v_cached_result IS NOT NULL THEN RETURN v_cached_result; END IF;
  END IF;

  SELECT * INTO v_customer FROM customers WHERE id = p_customer_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Customer not found: %', p_customer_id; END IF;

  v_order_number := generate_order_number();

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    IF (v_item->>'product_id') IS NULL THEN CONTINUE; END IF;
    v_qty := COALESCE((v_item->>'quantity')::numeric, 0);
    IF v_qty <= 0 THEN CONTINUE; END IF;
    SELECT * INTO v_inv FROM inventory
    WHERE product_id = (v_item->>'product_id')::uuid AND location = 'Main Warehouse';
    IF NOT FOUND THEN
      v_warnings := array_append(v_warnings,
        COALESCE(v_item->>'product_name', 'Unknown product') ||
        ': need ' || v_qty || ', net position is 0 (no inventory record)');
    ELSE
      v_net_position := v_inv.quantity_available - v_inv.quantity_prebooked + COALESCE(v_inv.quantity_on_order, 0);
      IF v_net_position < v_qty THEN
        v_warnings := array_append(v_warnings,
          COALESCE(v_item->>'product_name', 'Unknown product') ||
          ': need ' || v_qty ||
          ', net position is ' || GREATEST(v_net_position, 0) ||
          ' (on floor: ' || (v_inv.quantity_available - v_inv.quantity_prebooked) ||
          ', on order: ' || COALESCE(v_inv.quantity_on_order, 0) || ')');
      END IF;
    END IF;
  END LOOP;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    -- DELTA-C (2026-08-10): round each line to whole cents before accumulating, so
    -- this header matches the canonical rollup formula in trg_recalc_order_totals
    -- (SUM of per-line ROUND(...,2)) instead of summing sub-cent raw products.
    v_total_price := v_total_price
      + ROUND(COALESCE((v_item->>'quantity')::numeric, 0)
              * COALESCE((v_item->>'price_per_unit')::numeric, 0), 2);
    v_total_cost := v_total_cost
      + ROUND(COALESCE((v_item->>'quantity')::numeric, 0)
              * COALESCE((v_item->>'unit_cost')::numeric, 0), 2);
  END LOOP;

  v_total_profit := v_total_price - v_total_cost;
  v_total_margin_pct := CASE
    WHEN v_total_price > 0 THEN (v_total_profit / v_total_price) * 100
    ELSE 0
  END;

  INSERT INTO orders (
    order_number, order_name, customer_id, status,
    total_price, total_cost, total_profit, total_margin_pct,
    order_date, notes,
    customer_po_number  -- DELTA-2 (create_direct_order_customer_po_param)
  ) VALUES (
    v_order_number, NULLIF(TRIM(COALESCE(p_order_name, '')), ''),
    p_customer_id, 'confirmed',
    v_total_price, v_total_cost, v_total_profit, v_total_margin_pct,
    p_order_date,
    NULLIF(TRIM(COALESCE(p_notes, '')), ''),
    NULLIF(TRIM(COALESCE(p_customer_po_number, '')), '')  -- DELTA-2
  ) RETURNING id INTO v_order_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    IF (v_item->>'product_id') IS NULL OR COALESCE((v_item->>'quantity')::numeric, 0) <= 0 THEN
      CONTINUE;
    END IF;
    INSERT INTO order_items (
      order_id, product_id, product_name,
      price_per_unit, cost_per_unit,
      total_units_needed, unit_size,
      total_price, profit, net_margin,
      quantity_delivered, quantity_remaining
    ) VALUES (
      v_order_id, (v_item->>'product_id')::uuid, v_item->>'product_name',
      COALESCE((v_item->>'price_per_unit')::numeric, 0),
      COALESCE((v_item->>'unit_cost')::numeric, 0),
      (v_item->>'quantity')::numeric, v_item->>'unit_size',
      -- DELTA-C (2026-08-10): store whole-cent line money. The BEFORE trigger
      -- _round_money_to_whole_cents normalizes these anyway; rounding here keeps the
      -- value this function believes it wrote identical to the value that lands.
      ROUND(COALESCE((v_item->>'quantity')::numeric, 0) * COALESCE((v_item->>'price_per_unit')::numeric, 0), 2),
      ROUND(COALESCE((v_item->>'quantity')::numeric, 0) * COALESCE((v_item->>'price_per_unit')::numeric, 0), 2)
        - ROUND(COALESCE((v_item->>'unit_cost')::numeric, 0) * COALESCE((v_item->>'quantity')::numeric, 0), 2),
      CASE WHEN COALESCE((v_item->>'price_per_unit')::numeric, 0) > 0
        THEN ((COALESCE((v_item->>'price_per_unit')::numeric, 0) - COALESCE((v_item->>'unit_cost')::numeric, 0))
              / (v_item->>'price_per_unit')::numeric) * 100
        ELSE 0
      END,
      0, (v_item->>'quantity')::numeric
    );
    UPDATE inventory SET
      quantity_prebooked = quantity_prebooked + (v_item->>'quantity')::numeric,
      updated_at = now()
    WHERE product_id = (v_item->>'product_id')::uuid AND location = 'Main Warehouse';
    IF NOT FOUND THEN
      INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order, unit_size)
      VALUES ((v_item->>'product_id')::uuid, 'Main Warehouse', 0, (v_item->>'quantity')::numeric, 0, v_item->>'unit_size');
    END IF;
    INSERT INTO inventory_transactions (
      product_id, transaction_type, quantity, to_location,
      order_id, performed_by, notes
    ) VALUES (
      (v_item->>'product_id')::uuid, 'booked', (v_item->>'quantity')::numeric,
      'Main Warehouse', v_order_id, v_actor,
      'Pre-booked for order ' || v_order_number
    );
  END LOOP;

  -- DELTA-A (2026-08-10): see the matching note in
  -- _convert_quote_to_order_owner_impl. v_total_profit is this function's local
  -- accumulator, computed BEFORE the order_items rows (and therefore the
  -- 20260809230500 triggers) rewrote orders.total_profit. Re-read the header so the
  -- commission basis is the same number the order itself reports.
  SELECT ROUND(COALESCE(o.total_profit, 0), 2)
    INTO v_canonical_profit
    FROM orders o
   WHERE o.id = v_order_id;

  PERFORM _insert_commissions_for_order(
    v_order_id, p_customer_id, v_canonical_profit,
    v_customer.default_commission_split, p_order_date
  );

  INSERT INTO activity_feed (
    event_type, description, performed_by,
    related_entity_type, related_entity_id, customer_id
  ) VALUES (
    'order_created',
    'Direct order ' || v_order_number || COALESCE(' (' || NULLIF(TRIM(COALESCE(p_order_name, '')), '') || ')', '') || ' created for ' || COALESCE(v_customer.farm_name, 'customer') ||
    CASE WHEN array_length(v_warnings, 1) > 0
      THEN ' (inventory warnings: ' || array_to_string(v_warnings, '; ') || ')'
      ELSE '' END,
    v_actor, 'order', v_order_id, p_customer_id
  );

  v_result := jsonb_build_object(
    'status', 'created', 'order_id', v_order_id,
    'order_number', v_order_number, 'warnings', to_jsonb(v_warnings)
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'create_direct_order', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

-- public.create_quick_delivery(uuid,jsonb,uuid,date,text,uuid,text,boolean)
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
  v_cached_driver_id uuid;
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
       AND role IN ('admin', 'sales_rep', 'driver', 'office');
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
      SELECT customer_id, assigned_driver
        INTO v_cached_customer_id, v_cached_driver_id
        FROM public.deliveries
       WHERE id = v_cached_delivery_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'DELIVERY_NOT_FOUND';
      END IF;
      IF (v_actor_role = 'sales_rep' AND NOT EXISTS (
            SELECT 1 FROM public.customers
             WHERE id = v_cached_customer_id
               AND assigned_sales_rep = v_actor
          ))
         OR (v_actor_role = 'driver' AND v_cached_driver_id IS DISTINCT FROM v_actor) THEN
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
      SELECT customer_id, assigned_driver
        INTO v_cached_customer_id, v_cached_driver_id
        FROM public.deliveries
       WHERE id = v_cached_delivery_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'DELIVERY_NOT_FOUND';
      END IF;
      IF (v_actor_role = 'sales_rep' AND NOT EXISTS (
            SELECT 1 FROM public.customers
             WHERE id = v_cached_customer_id
               AND assigned_sales_rep = v_actor
          ))
         OR (v_actor_role = 'driver' AND v_cached_driver_id IS DISTINCT FROM v_actor) THEN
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

-- public._create_quick_delivery_intent_impl_20260802(uuid,jsonb,uuid,date,text,uuid,text,boolean)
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
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep', 'driver', 'office') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only admins, office staff, sales reps, and drivers can create quick deliveries';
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

-- public.next_delivery_number()
CREATE OR REPLACE FUNCTION public.next_delivery_number()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_max_num int;
  v_next text;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = v_actor
       AND is_active = true
       AND role IN ('admin', 'sales_rep', 'driver', 'office')
  ) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('next_delivery_number'));
  SELECT COALESCE(
    MAX(
      CASE
        WHEN delivery_number ~ '^DEL-\d+$'
        THEN CAST(split_part(delivery_number, '-', 2) AS int)
        ELSE 0
      END
    ),
    0
  )
  INTO v_max_num
  FROM deliveries;
  v_next := 'DEL-' || lpad((v_max_num + 1)::text, 5, '0');
  RETURN v_next;
END;
$function$;

-- public.next_invoice_number(text)
CREATE OR REPLACE FUNCTION public.next_invoice_number(p_invoice_type text DEFAULT 'field_application'::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_year text := extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::text;
  v_seq int;
  v_max int;
  v_prefix text;
  v_sequence regclass;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = v_actor
       AND is_active = true
       AND role IN ('admin', 'sales_rep', 'driver', 'office')
  ) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;

  CASE p_invoice_type
    WHEN 'chemical_sale' THEN
      v_prefix := 'CS';
      v_sequence := 'public.cs_invoice_number_seq'::regclass;
    WHEN 'misc_charge' THEN
      v_prefix := 'MC';
      v_sequence := 'public.mc_invoice_number_seq'::regclass;
    WHEN 'credit_memo' THEN
      v_prefix := 'CM';
      v_sequence := 'public.cm_invoice_number_seq'::regclass;
    ELSE
      v_prefix := 'INV';
      v_sequence := 'public.invoice_number_seq'::regclass;
  END CASE;

  PERFORM pg_advisory_xact_lock(hashtext('invoice_number:' || v_prefix || ':' || v_year));

  SELECT COALESCE(MAX(regexp_replace(invoice_number, '^' || v_prefix || '-[0-9]{4}-', '')::integer), 0)
    INTO v_max
    FROM public.invoices
   WHERE invoice_number ~ ('^' || v_prefix || '-' || v_year || '-[0-9]+$');

  v_seq := nextval(v_sequence);
  IF v_seq <= v_max THEN
    PERFORM setval(v_sequence, v_max, true);
    v_seq := nextval(v_sequence);
  END IF;

  RETURN v_prefix || '-' || v_year || '-' || lpad(v_seq::text, 4, '0');
END;
$function$;

-- public._save_invoice_below_cost_impl_20260810(jsonb,jsonb,text)
CREATE OR REPLACE FUNCTION public._save_invoice_below_cost_impl_20260810(p_invoice jsonb, p_items jsonb DEFAULT '[]'::jsonb, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_actor_role text;
  v_fingerprint text;
  v_existing public.idempotency_keys%ROWTYPE;
  v_invoice_id uuid;
  v_cached_invoice_id uuid;
  v_cached_customer_id uuid;
  v_cached_created_by uuid;
  v_cached_salesman_id uuid;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;
  SELECT role INTO v_actor_role
    FROM public.profiles
   WHERE id = v_actor
     AND is_active = true;
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep', 'office') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  IF p_idempotency_key IS NULL THEN
    RETURN public._save_invoice_intent_impl_20260802(p_invoice, p_items, NULL);
  END IF;

  v_fingerprint := encode(
    extensions.digest(
      convert_to(jsonb_build_object(
        'actor_id', v_actor,
        'invoice', p_invoice,
        'items', COALESCE(p_items, '[]'::jsonb)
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
    IF v_existing.operation IS DISTINCT FROM 'save_invoice' THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CROSS_OP_KEY_REUSE';
    END IF;
    -- Deployment bridge: receipts written by the pre-migration implementation
    -- have neither binding column. Their original intent cannot be reconstructed,
    -- so validate entity scope and fail closed with the committed receipt. This
    -- avoids both duplicate creation and silently treating edited input as saved.
    IF v_existing.request_actor_id IS NULL
       AND v_existing.request_fingerprint IS NULL THEN
      v_cached_invoice_id := NULLIF(v_existing.result->>'invoice_id', '')::uuid;
      IF v_cached_invoice_id IS NULL THEN
        RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
      END IF;
      SELECT customer_id, created_by, salesman_id
        INTO v_cached_customer_id, v_cached_created_by, v_cached_salesman_id
        FROM public.invoices
       WHERE id = v_cached_invoice_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'INVOICE_NOT_FOUND';
      END IF;
      -- Any customer (Mason, 2026-10-13; 20261013220000 removed the assigned-rep
      -- check), but a rep sees the receipt only for an invoice under their own name
      -- (they are its salesperson, or it has none and they created it).
      IF v_actor_role = 'sales_rep'
         AND NOT (v_cached_salesman_id IS NOT DISTINCT FROM v_actor
             OR (v_cached_salesman_id IS NULL AND v_cached_created_by IS NOT DISTINCT FROM v_actor)) THEN
        RAISE EXCEPTION 'INVOICE_SCOPE_DENIED';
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
      v_cached_invoice_id := NULLIF(v_existing.result->>'invoice_id', '')::uuid;
      IF v_cached_invoice_id IS NULL THEN
        RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
      END IF;
      SELECT customer_id, created_by, salesman_id
        INTO v_cached_customer_id, v_cached_created_by, v_cached_salesman_id
        FROM public.invoices
       WHERE id = v_cached_invoice_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'INVOICE_NOT_FOUND';
      END IF;
      -- Any customer (Mason, 2026-10-13; 20261013220000 removed the assigned-rep
      -- check), but a rep sees the receipt only for an invoice under their own name
      -- (they are its salesperson, or it has none and they created it).
      IF v_actor_role = 'sales_rep'
         AND NOT (v_cached_salesman_id IS NOT DISTINCT FROM v_actor
             OR (v_cached_salesman_id IS NULL AND v_cached_created_by IS NOT DISTINCT FROM v_actor)) THEN
        RAISE EXCEPTION 'INVOICE_SCOPE_DENIED';
      END IF;
      RAISE EXCEPTION 'IDEMPOTENCY_INTENT_MISMATCH'
        USING ERRCODE = '22023',
              DETAIL = jsonb_build_object(
                'operation', v_existing.operation,
                'result', v_existing.result
              )::text;
    END IF;
    RETURN public._save_invoice_intent_impl_20260802(
      p_invoice, p_items, p_idempotency_key
    );
  END IF;

  v_invoice_id := public._save_invoice_intent_impl_20260802(
    p_invoice, p_items, p_idempotency_key
  );

  UPDATE public.idempotency_keys
     SET request_fingerprint = v_fingerprint,
         request_actor_id = v_actor
   WHERE idempotency_key = p_idempotency_key
     AND operation = 'save_invoice';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RECEIPT_MISSING';
  END IF;

  RETURN v_invoice_id;
END;
$function$;

-- public._save_invoice_split_provenance_impl_20260719(jsonb,jsonb,text)
CREATE OR REPLACE FUNCTION public._save_invoice_split_provenance_impl_20260719(p_invoice jsonb, p_items jsonb DEFAULT '[]'::jsonb, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_actor_role text;
  v_invoice_id uuid := NULLIF(p_invoice->>'id', '')::uuid;
  v_existing_customer_id uuid;
  v_requested_customer_id uuid := NULLIF(p_invoice->>'customer_id', '')::uuid;
  v_target_customer_id uuid;
  v_requested_salesman_id uuid := NULLIF(p_invoice->>'salesman_id', '')::uuid;
  v_cached jsonb;
  v_cached_invoice_id uuid;
  v_cached_customer_id uuid;
  v_owner_created_by uuid;
  v_owner_salesman_id uuid;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;

  SELECT role
    INTO v_actor_role
    FROM public.profiles
   WHERE id = v_actor
     AND is_active = true;
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep', 'office') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('save_invoice:' || p_idempotency_key, 0)
    );
    v_cached := public.check_idempotency(p_idempotency_key, 'save_invoice');
    IF v_cached IS NOT NULL THEN
      v_cached_invoice_id := NULLIF(v_cached->>'invoice_id', '')::uuid;
      IF v_cached_invoice_id IS NULL THEN
        RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
      END IF;
      IF v_invoice_id IS NOT NULL
         AND v_invoice_id IS DISTINCT FROM v_cached_invoice_id THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_CONFLICT';
      END IF;

      SELECT customer_id, created_by, salesman_id
        INTO v_cached_customer_id, v_owner_created_by, v_owner_salesman_id
        FROM public.invoices
       WHERE id = v_cached_invoice_id
       FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'INVOICE_NOT_FOUND';
      END IF;
      IF v_requested_customer_id IS NOT NULL
         AND v_requested_customer_id IS DISTINCT FROM v_cached_customer_id THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_CONFLICT';
      END IF;
      -- Any customer (Mason, 2026-10-13): no assigned-rep check (20261013220000). A rep
      -- replays only an invoice under their own name (they are its salesperson, or it has
      -- none and they created it).
      IF v_actor_role = 'sales_rep'
         AND NOT (v_owner_salesman_id IS NOT DISTINCT FROM v_actor
             OR (v_owner_salesman_id IS NULL AND v_owner_created_by IS NOT DISTINCT FROM v_actor)) THEN
        RAISE EXCEPTION 'INVOICE_SCOPE_DENIED';
      END IF;
      RETURN v_cached_invoice_id;
    END IF;
  END IF;

  IF v_invoice_id IS NOT NULL THEN
    SELECT customer_id, created_by, salesman_id
      INTO v_existing_customer_id, v_owner_created_by, v_owner_salesman_id
      FROM public.invoices
     WHERE id = v_invoice_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'INVOICE_NOT_FOUND';
    END IF;
  END IF;

  v_target_customer_id := COALESCE(
    v_requested_customer_id,
    v_existing_customer_id
  );
  IF v_target_customer_id IS NULL THEN
    RAISE EXCEPTION 'CUSTOMER_REQUIRED';
  END IF;

  -- Reps save invoices for ANY customer (Mason, 2026-10-13; 20261013220000
  -- removed the two assigned-rep checks here), but only under their own name: an
  -- existing invoice only when they are its salesperson, or it has none and they
  -- created it.
  IF v_actor_role = 'sales_rep' THEN
    IF v_invoice_id IS NOT NULL
       AND NOT (v_owner_salesman_id IS NOT DISTINCT FROM v_actor
             OR (v_owner_salesman_id IS NULL AND v_owner_created_by IS NOT DISTINCT FROM v_actor)) THEN
      RAISE EXCEPTION 'INVOICE_SCOPE_DENIED';
    END IF;
    IF v_requested_salesman_id IS NOT NULL
       AND v_requested_salesman_id IS DISTINCT FROM v_actor THEN
      RAISE EXCEPTION 'SALESMAN_SCOPE_DENIED';
    END IF;
  END IF;

  -- A rep's invoice is always saved under the rep's own name: the writer stores the requested
  -- salesman_id as sent, so "No Salesman" or an omitted key would leave it unattributed or blank
  -- an existing one (Codex P1 on PR #907, Luna round 4). Same as the split writer, which forces a
  -- non-admin's salesman to self. Admins' payloads pass through unchanged.
  RETURN public._save_invoice_scoped_impl(
    CASE WHEN v_actor_role = 'sales_rep'
         THEN p_invoice || jsonb_build_object('salesman_id', v_actor)
         ELSE p_invoice
    END,
    p_items,
    p_idempotency_key
  );
END;
$function$;

-- public._save_invoice_lineage_unaware_impl_20260827(jsonb,jsonb,text)
CREATE OR REPLACE FUNCTION public._save_invoice_lineage_unaware_impl_20260827(p_invoice jsonb, p_items jsonb DEFAULT '[]'::jsonb, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid(); v_invoice_id uuid; v_is_new boolean := false; v_item jsonb;
  v_total_cents bigint := 0; v_qty numeric; v_unit_price bigint; v_extended bigint;
  v_cost_cents bigint; v_product record; v_order_id uuid; v_blend_id uuid; v_existing jsonb;
  v_total_cost bigint := 0;
  v_is_field boolean := false;
  v_is_fee boolean;
  v_from_scratch boolean := false;  -- Goal 3 (20261021050000)
  v_charge_type text;               -- Goal 3 (20261021050000)
  -- #13: each order-linked line of this draft, keyed by line id, before the rebuild.
  v_kept jsonb := '{}'::jsonb;
  v_kept_line jsonb;
  v_order_item_id uuid;
  -- Job invoice cents (Mason, 2026-11-26; Taha, 2026-11-27): each product line of a job's owner invoice, by line id.
  v_job_cents jsonb := '{}'::jsonb;
  v_job_line jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT (is_admin() OR is_sales_rep() OR public.is_office()) THEN
    RAISE EXCEPTION 'Not authorized: admin or sales role required to save invoices';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'save_invoice');
    IF v_existing IS NOT NULL THEN RETURN (v_existing->>'invoice_id')::uuid; END IF;
  END IF;

  v_invoice_id := (p_invoice->>'id')::uuid;
  v_order_id := (p_invoice->>'order_id')::uuid;
  v_blend_id := (p_invoice->>'blend_ticket_id')::uuid;

  IF v_invoice_id IS NULL THEN
    -- PARKED-002 (codex-driven cycle 1 #1 MED): credit memos must come exclusively
    -- from issue_return_credit (the ONLY caller that derives the credit from a
    -- 'received' return and gates on check_period_open). save_invoice's NEW-invoice
    -- branch otherwise allows an admin/sales-rep to forge a posted credit memo by
    -- riding on the enforce_invoice_draft_on_insert credit_memo exemption. Reject
    -- BEFORE the order/blend check so the error surfaced is the intent-mismatch one.
    IF (p_invoice->>'invoice_type') = 'credit_memo' THEN
      RAISE EXCEPTION 'CREDIT_MEMO_VIA_SAVE_INVOICE: credit memos can only be created via issue_return_credit (from a received Return)';
    END IF;
    -- Manual miscellaneous charges are the one controlled orderless invoice
    -- type. Chemical sales still require a source order/blend ticket.
    IF v_order_id IS NULL
       AND v_blend_id IS NULL
       AND COALESCE(NULLIF(p_invoice->>'invoice_type', ''), 'chemical_sale') <> 'misc_charge' THEN
      RAISE EXCEPTION 'Invoices must link to an order or blend ticket. Provide order_id or blend_ticket_id in p_invoice payload.';
    END IF;
    IF COALESCE(NULLIF(p_invoice->>'invoice_type', ''), 'chemical_sale') = 'misc_charge'
       AND COALESCE(NULLIF(p_invoice->>'status', ''), 'draft') <> 'draft' THEN
      RAISE EXCEPTION 'MISC_CHARGE_MUST_START_DRAFT: orderless miscellaneous charges must be reviewed before posting';
    END IF;
    v_is_new := true;
    INSERT INTO invoices (order_id, blend_ticket_id, customer_id, invoice_type, status, season, salesman_id,
      invoice_date, due_date, payment_terms, purchase_order_ref, header_notes, footer_notes, total_amount_cents, created_by)
    VALUES (v_order_id, v_blend_id, (p_invoice->>'customer_id')::uuid,
      COALESCE(p_invoice->>'invoice_type', 'chemical_sale'),
      COALESCE(p_invoice->>'status', 'draft'),
      -- Season follows the SAME date this row is stamped with (2026-09-04). It previously read
      -- the current-season helper, which is compute_season of the UTC current-date built-in --
      -- an INDEPENDENT clock read of the UTC calendar day. From 7 pm America/Chicago on 2026-09-30
      -- the helper returns 2027 while the line below stamps invoice_date 2026-09-30 (season 2026),
      -- and season drives customer_application_rates lookups and year-end statements.
      -- A caller-supplied season still wins; only the fallback changes. This is the INSERT path:
      -- the UPDATE path below still keeps whatever season the row already carries.
      COALESCE((p_invoice->>'season')::int,
               compute_season(COALESCE((p_invoice->>'invoice_date')::date, (now() AT TIME ZONE 'America/Chicago')::date))),
      (p_invoice->>'salesman_id')::uuid,
      COALESCE((p_invoice->>'invoice_date')::date, (now() AT TIME ZONE 'America/Chicago')::date),  -- fallback is the America/Chicago business date, never UTC (2026-09-03)
      (p_invoice->>'due_date')::date,
      NULLIF(btrim(COALESCE(p_invoice->>'payment_terms', '')), ''),
      p_invoice->>'purchase_order_ref',
      p_invoice->>'header_notes',
      p_invoice->>'footer_notes',
      0, v_actor) RETURNING id INTO v_invoice_id;
  ELSE
    -- An orderless miscellaneous charge must remain a miscellaneous charge.
    -- The edit payload does not carry source IDs, so enforce this against the
    -- stored invoice rather than trusting the client to keep the type locked.
    IF EXISTS (
      SELECT 1
       FROM invoices
       WHERE id = v_invoice_id
         AND invoice_type = 'misc_charge'
         AND order_id IS NULL
         AND blend_ticket_id IS NULL
         AND COALESCE(NULLIF(p_invoice->>'invoice_type', ''), invoice_type) <> 'misc_charge'
    ) THEN
      RAISE EXCEPTION 'ORDERLESS_INVOICE_TYPE_LOCKED: an orderless miscellaneous charge cannot be reclassified';
    END IF;

    -- PARKED-002 (Codex r3): EXPLICIT pre-UPDATE guard on the credit_memo boundary.
    -- A silent CASE-keep would swallow an attempted chemical_sale -> credit_memo flip
    -- (other payload fields still save) so the caller never sees the rejection. Fail
    -- LOUDLY with CREDIT_MEMO_VIA_SAVE_INVOICE whenever OLD or NEW crosses 'credit_memo'.
    -- Mirrors how enforce_field_application_type_lock errors on its boundary cross,
    -- except this is RPC-side because credit_memo is born 'posted' and the trigger only
    -- fires on UPDATE OF invoice_type (a posted credit_memo never gets here at all).
    -- PARKED-002 (Codex r4): drop the status filter — surface the boundary cross even
    -- when the target invoice is posted/voided/etc. The existing post-UPDATE
    -- "NOT EXISTS ... status IN ('draft','unposted')" path would otherwise silently
    -- no-op a posted-invoice credit_memo attempt; the caller deserves a clear error.
    IF EXISTS (
      SELECT 1 FROM invoices
       WHERE id = v_invoice_id
         AND (
              invoice_type = 'credit_memo'
           OR COALESCE(p_invoice->>'invoice_type', invoice_type) = 'credit_memo'
         )
         AND invoice_type IS DISTINCT FROM COALESCE(p_invoice->>'invoice_type', invoice_type)
    ) THEN
      RAISE EXCEPTION 'CREDIT_MEMO_VIA_SAVE_INVOICE: credit memos can only be created via issue_return_credit (from a received Return)';
    END IF;

    UPDATE invoices SET
      customer_id = CASE WHEN invoice_type = 'field_application'
                         THEN customer_id
                         ELSE COALESCE((p_invoice->>'customer_id')::uuid, customer_id) END,
      -- PARKED-002 (Codex r2): symmetric lock — credit_memo is a SEGREGATION boundary like
      -- field_application. The pre-UPDATE guard above ALREADY rejected any cross-boundary
      -- attempt with CREDIT_MEMO_VIA_SAVE_INVOICE; this CASE is the second-line invariant
      -- so a bug in the guard can't silently let the column flip. Stacks on top of DELTA-F.
      invoice_type = CASE
        WHEN invoice_type = 'field_application'
          OR COALESCE(p_invoice->>'invoice_type', invoice_type) = 'field_application'
        THEN invoice_type
        WHEN invoice_type = 'credit_memo'
          OR COALESCE(p_invoice->>'invoice_type', invoice_type) = 'credit_memo'
        THEN invoice_type
        ELSE COALESCE(p_invoice->>'invoice_type', invoice_type) END,
      season = COALESCE((p_invoice->>'season')::int, season),
      salesman_id = (p_invoice->>'salesman_id')::uuid,
      invoice_date = COALESCE((p_invoice->>'invoice_date')::date, invoice_date),
      due_date = CASE WHEN p_invoice ? 'due_date' THEN (p_invoice->>'due_date')::date ELSE due_date END,
      payment_terms = CASE WHEN p_invoice ? 'payment_terms' THEN NULLIF(btrim(p_invoice->>'payment_terms'), '') ELSE payment_terms END,
      purchase_order_ref = p_invoice->>'purchase_order_ref',
      header_notes = p_invoice->>'header_notes',
      footer_notes = p_invoice->>'footer_notes',
      updated_at = now()
    WHERE id = v_invoice_id AND status IN ('draft', 'unposted');
  END IF;

  IF NOT v_is_new THEN
    IF NOT EXISTS (SELECT 1 FROM invoices WHERE id = v_invoice_id AND status IN ('draft', 'unposted')) THEN
      IF p_idempotency_key IS NOT NULL THEN
        PERFORM save_idempotency(p_idempotency_key, 'save_invoice', jsonb_build_object('invoice_id', v_invoice_id, 'no_op', true));
      END IF;
      RETURN v_invoice_id;
    END IF;
  END IF;

  v_is_field := (SELECT invoice_type FROM invoices WHERE id = v_invoice_id) = 'field_application';
  -- M8: Office bills chemical sales and charges; a field application invoice is saved by an admin or sales rep.
  IF v_is_field AND public.is_office() THEN
    RAISE EXCEPTION 'OFFICE_FIELD_INVOICE_REFUSED: a field application invoice is saved by an admin or sales rep';
  END IF;

  IF (SELECT invoice_type FROM invoices WHERE id = v_invoice_id) = 'field_application' THEN
    DECLARE v_share_n int; v_has_ovr boolean;
    BEGIN
      SELECT count(*), COALESCE(bool_or(price_per_acre_cents IS NOT NULL), false)
        INTO v_share_n, v_has_ovr
        FROM invoice_shares WHERE invoice_id = v_invoice_id;
      IF v_share_n > 1 OR v_has_ovr THEN
        RAISE EXCEPTION 'FIELD_INVOICE_SPLIT_LOCKED: this field invoice is split across growers (or has a fixed-price grower) — void and reissue to change it';
      END IF;
    END;
  END IF;

  -- Goal 3 (Mason, 2026-10-14 6e; 2026-10-15): an invoice made from scratch -- a misc_charge or
  -- chemical_sale invoice with no order and no delivery behind it -- carries no product lines.
  -- Each of its lines is a typed charge line (freight, application fee, service, other) with a
  -- description and an amount. Judged on the stored row after the header write above, so a new
  -- and an edited invoice are treated alike. The invoice_items trigger
  -- trg_refuse_from_scratch_invoice_product_lines enforces the product half on every other path.
  SELECT i.invoice_type IN ('misc_charge', 'chemical_sale')
         AND i.order_id IS NULL
         AND i.delivery_id IS NULL
    INTO v_from_scratch
    FROM invoices i
   WHERE i.id = v_invoice_id;
  IF v_from_scratch THEN
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_items) AS line(item)
       WHERE NULLIF(btrim(line.item->>'product_id'), '') IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'FROM_SCRATCH_INVOICE_PRODUCT_LINE_REFUSED: an invoice with no order or delivery cannot carry product lines; sell product through an order or a quick delivery'
        USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_items) AS line(item)
       WHERE NULLIF(btrim(line.item->>'charge_type'), '') IS NULL
    ) THEN
      RAISE EXCEPTION 'FROM_SCRATCH_INVOICE_CHARGE_TYPE_REQUIRED: every line on an invoice with no order or delivery must be a charge line with a type (freight, application fee, service, other)'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- #13 (bug list): a draft is rebuilt line by line, and a product line used to take today's
  -- product cost. An order-linked line saved back as the same product and unit keeps the cost it
  -- was invoiced at and its order line, so a later cost change neither re-costs the draft nor
  -- makes the below-cost check refuse a note edit. Only a line at its saved price and no larger
  -- than it was saved keeps them, and each saved line is kept once, so a re-save cannot lower a
  -- price or raise the below-cost exposure without the check.
  SELECT COALESCE(jsonb_object_agg(ii.id::text, jsonb_build_object(
           'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
           'unit_size', ii.unit_size, 'cost_cents', ii.cost_cents,
           'quantity', ii.quantity, 'unit_price_cents', ii.unit_price_cents)), '{}'::jsonb)
    INTO v_kept
    FROM invoice_items ii
   WHERE ii.invoice_id = v_invoice_id
     AND ii.order_item_id IS NOT NULL
     AND ii.quantity > 0;

  -- Job invoice cents (Mason, 2026-11-26; Taha, 2026-11-27): Create Invoice shares a job line's cents between its
  -- owners' invoices, so an owner's line can differ from round(quantity x price). A line of such an invoice saved back as
  -- the same product in the same unit at its saved quantity and unit price keeps its stored cents (once per saved line),
  -- the way S16b keeps an order line's; a changed unit, quantity or price is re-rounded as before.
  IF v_is_field AND EXISTS (SELECT 1 FROM invoices i
                             WHERE i.id = v_invoice_id AND i.job_id IS NOT NULL AND i.invoice_group_id IS NOT NULL) THEN
    SELECT COALESCE(jsonb_object_agg(ii.id::text, jsonb_build_object(
             'product_id', ii.product_id, 'unit_size', ii.unit_size, 'quantity', ii.quantity,
             'unit_price_cents', ii.unit_price_cents, 'extended_cents', ii.extended_cents)), '{}'::jsonb)
      INTO v_job_cents
      FROM invoice_items ii
     WHERE ii.invoice_id = v_invoice_id
       AND ii.product_id IS NOT NULL
       AND NOT COALESCE(ii.is_application_fee, false);
  END IF;

  DELETE FROM invoice_items WHERE invoice_id = v_invoice_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_qty := COALESCE((v_item->>'quantity')::numeric, 0);
    IF v_qty <= 0 THEN RAISE EXCEPTION 'Invoice line item quantity must be greater than zero'; END IF;
    v_unit_price := COALESCE((v_item->>'unit_price_cents')::bigint, 0);
    v_is_fee := COALESCE((v_item->>'is_application_fee')::boolean, false) AND (v_item->>'product_id') IS NULL;
    v_extended := ROUND(v_qty * v_unit_price)::bigint;
    IF v_is_fee
       AND (v_item->>'extended_cents') IS NOT NULL
       AND ABS((v_item->>'extended_cents')::bigint - v_extended) <= CEIL(v_qty)::bigint + 1 THEN
      v_extended := (v_item->>'extended_cents')::bigint;
    END IF;
    -- Keyed by the id as a uuid, so any spelling Postgres accepts finds its line. Only on a job owner invoice being
    -- edited, whose line ids _save_invoice_scoped_impl has already cast and checked, so the cast cannot fail here.
    v_job_line := CASE WHEN v_job_cents <> '{}'::jsonb AND NULLIF(v_item->>'id', '') IS NOT NULL
                       THEN v_job_cents -> ((v_item->>'id')::uuid)::text END;
    IF v_job_line IS NOT NULL THEN
      v_job_cents := v_job_cents - ((v_item->>'id')::uuid)::text;  -- used up by the first entry with its id, kept or not
      IF (v_job_line->>'product_id')::uuid IS NOT DISTINCT FROM (v_item->>'product_id')::uuid
         AND (v_job_line->>'unit_size') IS NOT DISTINCT FROM (v_item->>'unit_size')
         AND (v_job_line->>'quantity')::numeric = v_qty
         AND (v_job_line->>'unit_price_cents')::bigint = v_unit_price THEN
        v_extended := (v_job_line->>'extended_cents')::bigint;
      END IF;
    END IF;
    v_cost_cents := COALESCE((v_item->>'cost_cents')::bigint, 0);
    IF (v_item->>'product_id') IS NOT NULL AND NOT v_is_field THEN
      SELECT * INTO v_product FROM products WHERE id = (v_item->>'product_id')::uuid;
      IF FOUND AND v_product.current_cost IS NOT NULL THEN
        v_cost_cents := (v_product.current_cost * 100)::bigint;
      END IF;
    END IF;
    v_kept_line := v_kept -> lower(NULLIF(v_item->>'id', ''));
    IF v_kept_line IS NOT NULL THEN
      v_kept := v_kept - lower(v_item->>'id');  -- the first entry with a saved line's id uses it up, kept or not
    END IF;
    v_order_item_id := NULL;
    IF v_kept_line IS NOT NULL AND NOT v_is_field
       AND (v_kept_line->>'product_id')::uuid IS NOT DISTINCT FROM (v_item->>'product_id')::uuid
       AND (v_kept_line->>'unit_size') IS NOT DISTINCT FROM (v_item->>'unit_size')
       AND v_qty <= (v_kept_line->>'quantity')::numeric
       AND v_unit_price = (v_kept_line->>'unit_price_cents')::bigint THEN
      v_cost_cents := (v_kept_line->>'cost_cents')::bigint;
      v_order_item_id := (v_kept_line->>'order_item_id')::uuid;
    END IF;
    -- A charge line carries no cost (Mason, 2026-10-15); the shape CHECK refuses anything else.
    v_charge_type := NULLIF(btrim(v_item->>'charge_type'), '');
    IF v_charge_type IS NOT NULL THEN
      v_cost_cents := 0;
    END IF;
    INSERT INTO invoice_items (invoice_id, product_id, description, quantity, unit_price_cents, extended_cents,
      cost_cents, sort_order, rate_per_acre, acres, unit_size, notes,
      rate_unit, is_application_fee, total_applied, total_applied_unit,
      total_applied_gl_lb, gl_lb_unit, epa_registration, product_form,
      price_source, quoted_price_cents, charge_type, order_item_id)
    VALUES (v_invoice_id, (v_item->>'product_id')::uuid,
      COALESCE(v_item->>'description', ''),
      v_qty, v_unit_price, v_extended, v_cost_cents,
      COALESCE((v_item->>'sort_order')::int, 0),
      (v_item->>'rate_per_acre')::numeric, (v_item->>'acres')::numeric,
      v_item->>'unit_size', v_item->>'notes',
      v_item->>'rate_unit',
      v_is_fee,
      (v_item->>'total_applied')::numeric,
      v_item->>'total_applied_unit',
      (v_item->>'total_applied_gl_lb')::numeric,
      v_item->>'gl_lb_unit',
      v_item->>'epa_registration',
      v_item->>'product_form',
      CASE WHEN v_item->>'price_source' IN ('quoted','tier','manual') THEN v_item->>'price_source' ELSE NULL END,
      (v_item->>'quoted_price_cents')::bigint,
      v_charge_type,
      v_order_item_id);
    v_total_cents := v_total_cents + v_extended;
    v_total_cost := v_total_cost + CASE
      WHEN v_is_fee THEN v_cost_cents
      ELSE ROUND(v_cost_cents * v_qty)::bigint END;
  END LOOP;

  UPDATE invoices SET total_amount_cents = v_total_cents,
    total_cost_cents = CASE WHEN invoice_type = 'field_application' THEN v_total_cost ELSE total_cost_cents END,
    updated_at = now()
  WHERE id = v_invoice_id AND status IN ('draft', 'unposted');

  IF (SELECT invoice_type FROM invoices WHERE id = v_invoice_id) = 'field_application' THEN
    WITH s AS (
      SELECT id, COALESCE(amount_cents, 0) AS amount_cents,
             row_number() OVER (ORDER BY is_primary DESC, sort_order, id) AS rn,
             SUM(COALESCE(amount_cents, 0)) OVER () AS tot
      FROM invoice_shares WHERE invoice_id = v_invoice_id
    ),
    alloc AS (
      SELECT id, rn,
             CASE WHEN tot > 0 THEN ROUND(v_total_cents * amount_cents / tot)::bigint
                  WHEN rn = 1 THEN v_total_cents ELSE 0 END AS part
      FROM s
    ),
    recon AS (
      SELECT id, rn, part, v_total_cents - COALESCE(SUM(part) OVER (), 0) AS rem
      FROM alloc
    )
    UPDATE invoice_shares isr
       SET amount_cents = r.part + CASE WHEN r.rn = 1 THEN r.rem ELSE 0 END
      FROM recon r WHERE isr.id = r.id;
  END IF;

  -- U8<<< (Codex R2 P1): a job-born field_application invoice stays editable while
  -- draft/unposted, and the items rewrite above changes chemical-line profit without
  -- touching the pending job commissions minted at transfer time. Recompute them from
  -- the just-written lines — the exact mirror of update_order_items' commission-
  -- recompute-on-edit (20260617040000), including its batch-freeze guard. Scoped by
  -- commissions.invoice_id (generation-precise): order-channel rows and other
  -- generations are untouched, and a non-job invoice simply matches zero rows.
  IF (SELECT invoice_type FROM invoices WHERE id = v_invoice_id) = 'field_application' THEN
    DECLARE
      v_u8_profit numeric;
    BEGIN
      -- Codex R6 P2: an edit while any of this generation's pending commissions sit
      -- in an active payout batch would leave that batch stale (post_commission_payment
      -- pays the OLD amount) — block, mirroring the reversal paths' guard.
      IF EXISTS (
        SELECT 1 FROM commissions c
        JOIN commission_payment_items cpi ON cpi.commission_id = c.id
        JOIN commission_payments cp ON cp.id = cpi.commission_payment_id
        WHERE c.invoice_id = v_invoice_id AND c.job_id IS NOT NULL
          AND c.status = 'pending' AND cp.status <> 'voided'
      ) THEN
        RAISE EXCEPTION 'JOB_HAS_BATCHED_COMMISSIONS: this invoice''s pending commissions are in an active payout batch — void that commission payment before editing';
      END IF;
      -- Codex R7 P1: commissions already PAID against this still-unposted invoice
      -- must also block the edit — the recompute below only touches pending rows,
      -- so an edit would silently strand the paid ledger on the old profit. Fully
      -- recoverable: void the commission payment (rows reset to pending because
      -- this invoice is live), edit, then re-batch.
      IF EXISTS (
        SELECT 1 FROM commissions c
        WHERE c.invoice_id = v_invoice_id AND c.job_id IS NOT NULL AND c.status = 'paid'
      ) THEN
        RAISE EXCEPTION 'JOB_COMMISSIONS_PAID: this invoice''s commissions were already paid out — void that commission payment before editing the invoice';
      END IF;

      -- Codex R6 P2: COGS per line is cost_cents × quantity (save_invoice stores
      -- per-unit cost — the SAME math its own v_total_cost uses); transfer-minted
      -- lines carry quantity=1 with line-total cost, so ×1 is identical there.
      SELECT COALESCE(SUM(COALESCE(ii.extended_cents, 0) - ROUND(COALESCE(ii.cost_cents, 0) * COALESCE(ii.quantity, 1))::bigint), 0)::numeric / 100.0
        INTO v_u8_profit
      FROM invoice_items ii
      WHERE ii.invoice_id = v_invoice_id
        AND COALESCE(ii.is_application_fee, false) = false
        AND ii.product_id IS NOT NULL;

      UPDATE commissions c
         SET order_profit      = ROUND(COALESCE(v_u8_profit, 0), 2),
             commission_amount = calc.new_amount
        FROM (
          SELECT x.id,
                 -- Codex R5 P2: mirror the mint's last-row penny reconciliation so the
                 -- recomputed rows sum EXACTLY to the rounded profit (a 33.33/33.33/33.34
                 -- split of $0.02 must not round up to $0.03). Only safe when the eligible
                 -- pending rows ARE the whole generation (x.cnt = x.cnt_all, and cnt_all
                 -- counts EVERY non-deleted row of the generation regardless of status —
                 -- drift-review R6 H1: a sibling already PAID via a posted batch must
                 -- force the per-row fallback, or the last pending row would absorb the
                 -- paid recipient's entire share, not a penny). The mixed case keeps the
                 -- per-row math (update_order_items parity).
                 CASE WHEN x.rn = x.cnt AND x.cnt = x.cnt_all THEN
                     GREATEST(ROUND(COALESCE(v_u8_profit, 0), 2), 0)
                     - COALESCE(SUM(compute_commission_amount(v_u8_profit, x.split_percentage))
                         OVER (ORDER BY x.rn ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)
                   ELSE compute_commission_amount(v_u8_profit, x.split_percentage)
                 END AS new_amount
          FROM (
            SELECT c2.id, c2.split_percentage,
                   row_number() OVER (ORDER BY c2.id) AS rn,
                   count(*) OVER () AS cnt,
                   (SELECT count(*) FROM commissions c3
                     WHERE c3.invoice_id = v_invoice_id AND c3.job_id IS NOT NULL
                       AND c3.deleted_at IS NULL) AS cnt_all
            FROM commissions c2
            WHERE c2.invoice_id = v_invoice_id
              AND c2.job_id IS NOT NULL
              AND c2.status = 'pending'
              AND c2.deleted_at IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM commission_payment_items cpi
                JOIN commission_payments cp ON cp.id = cpi.commission_payment_id
                WHERE cpi.commission_id = c2.id AND cp.status <> 'voided'
              )
          ) x
        ) calc
       WHERE c.id = calc.id;
    END;
  END IF;
  -- >>>U8

  IF v_is_new THEN
    INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
    VALUES ('invoice_created',
      'Invoice ' || (SELECT invoice_number FROM invoices WHERE id = v_invoice_id) || ' created',
      v_actor, 'invoice', v_invoice_id, (p_invoice->>'customer_id')::uuid);
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'save_invoice', jsonb_build_object('invoice_id', v_invoice_id, 'is_new', v_is_new));
  END IF;

  RETURN v_invoice_id;
END;
$function$;

-- public._create_invoice_for_unbilled_delivery_idem_impl_20260721(uuid,uuid,text,text,bigint,numeric)
CREATE OR REPLACE FUNCTION public._create_invoice_for_unbilled_delivery_idem_impl_20260721(p_delivery_id uuid, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_expected_scope text DEFAULT NULL::text, p_expected_cents bigint DEFAULT NULL::bigint, p_expected_units numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_existing jsonb;
  v_request jsonb;
  v_result jsonb;
  v_is_deleted_fulfilled_recovery boolean := false;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = v_actor AND is_active = true AND role IN ('admin', 'office')
  ) THEN
    RAISE EXCEPTION 'Admin access required to create an invoice for a delivery';
  END IF;

  IF p_expected_scope IS NOT NULL AND p_expected_scope NOT IN ('new', 'rest_delivery', 'rest_order') THEN
    RAISE EXCEPTION 'UNBILLED_SCOPE_INVALID: expected scope must be new, rest_delivery or rest_order'
      USING ERRCODE = '22023';
  END IF;
  -- A key binds the scope the screen confirmed too (A4); a call without one binds exactly what it did before.
  v_request := jsonb_build_object(
    'version', 1,
    'delivery_id', p_delivery_id,
    'actor_id', v_actor
  ) || CASE WHEN p_expected_scope IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('expected_scope', p_expected_scope) END
    || CASE WHEN p_expected_cents IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('expected_cents', p_expected_cents) END
    || CASE WHEN p_expected_units IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('expected_units', round(p_expected_units, 4)) END;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := public.check_idempotency(
      p_idempotency_key, 'create_invoice_for_unbilled_delivery'
    );
    IF v_existing IS NOT NULL THEN
      IF NOT (v_existing ? 'request' AND v_existing ? 'response') THEN
        RAISE EXCEPTION 'IDEMPOTENCY_RESULT_FORMAT_INVALID: create_invoice_for_unbilled_delivery';
      END IF;
      IF v_existing->'request' IS DISTINCT FROM v_request THEN
        RAISE EXCEPTION 'IDEMPOTENCY_ARGUMENT_MISMATCH: create_invoice_for_unbilled_delivery key was already used for a different delivery, actor or confirmed billing';
      END IF;
      RETURN v_existing->'response';
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.deliveries d
      JOIN public.orders o ON o.id = d.order_id
     WHERE d.id = p_delivery_id
       AND d.status = 'completed'
       AND d.deleted_at IS NULL
       AND d.customer_id = o.customer_id
       AND o.deleted_at IS NOT NULL
       AND o.status IN ('fulfilled', 'partially_fulfilled')
  ) INTO v_is_deleted_fulfilled_recovery;

  IF v_is_deleted_fulfilled_recovery THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.delivery_items di
       WHERE di.delivery_id = p_delivery_id
    ) OR EXISTS (
      SELECT 1
        FROM public.delivery_items di
        LEFT JOIN public.order_items oi ON oi.id = di.order_item_id
        JOIN public.deliveries d ON d.id = di.delivery_id
       WHERE di.delivery_id = p_delivery_id
         AND (
           oi.id IS NULL
           OR oi.order_id IS DISTINCT FROM d.order_id
           OR oi.product_id IS DISTINCT FROM di.product_id
           OR COALESCE(di.quantity_delivered, 0) <= 0
           OR di.quantity_delivered > COALESCE(di.quantity, 0)
         )
    ) THEN
      RAISE EXCEPTION 'DELETED_DELIVERY_RECOVERY_ITEMS_INVALID: every historical recovery line must have matching order/product lineage and delivered quantity within its planned quantity';
    END IF;

    DELETE FROM public.invoice_delivery_recovery_capabilities
     WHERE transaction_id = txid_current() AND purpose = 'writer';
    INSERT INTO public.invoice_delivery_recovery_capabilities (
      transaction_id, purpose, delivery_id, actor_id
    ) VALUES (txid_current(), 'writer', p_delivery_id, v_actor);
  END IF;

  BEGIN
    v_result := public._create_invoice_for_unbilled_delivery_impl_20260718(
      p_delivery_id, v_actor, NULL, p_expected_scope, p_expected_cents, p_expected_units
    );
  EXCEPTION WHEN OTHERS THEN
    DELETE FROM public.invoice_delivery_recovery_capabilities
     WHERE transaction_id = txid_current() AND purpose = 'writer';
    RAISE;
  END;

  DELETE FROM public.invoice_delivery_recovery_capabilities
   WHERE transaction_id = txid_current() AND purpose = 'writer';

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM public.save_idempotency(
      p_idempotency_key,
      'create_invoice_for_unbilled_delivery',
      jsonb_build_object('request', v_request, 'response', v_result)
    );
  END IF;
  RETURN v_result;
END;
$function$;

-- public._create_invoice_for_unbilled_delivery_impl_20260718(uuid,uuid,text,text,bigint,numeric)
CREATE OR REPLACE FUNCTION public._create_invoice_for_unbilled_delivery_impl_20260718(p_delivery_id uuid, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_expected_scope text DEFAULT NULL::text, p_expected_cents bigint DEFAULT NULL::bigint, p_expected_units numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid; v_existing jsonb; v_delivery record; v_existing_count integer;
  v_invoice_id uuid; v_invoice_number text; v_total_cents bigint := 0;
  v_cost_cents bigint := 0; v_item record; v_result jsonb;
  -- CRX-MONEY-LIFECYCLE-001: see public._allocated_delivery_cents.
  v_line_alloc_cents bigint := 0;
  v_invoice_ids uuid[];
  -- A4: v_rest when this bills the units an active invoice left unbilled; v_order_level when a whole-order invoice
  -- covers the order, so the rest is every unbilled unit on the order. v_scope is what this call does.
  v_rest boolean := false;
  v_order_level boolean := false;
  v_scope text := 'new';
  v_ambiguous_product text;
  v_rest_cents bigint;
  v_rest_units numeric;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match authenticated user';
  END IF;
  IF NOT public.is_billing_staff() THEN RAISE EXCEPTION 'Admin access required to create an invoice for a delivery'; END IF;
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'create_invoice_for_unbilled_delivery');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;
  SELECT * INTO v_delivery FROM deliveries WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Delivery not found: %', p_delivery_id; END IF;
  IF v_delivery.status != 'completed' THEN
    RAISE EXCEPTION 'Delivery is not completed (current status: %). Only completed deliveries can be invoiced retroactively.', v_delivery.status;
  END IF;
  IF v_delivery.order_id IS NULL THEN RAISE EXCEPTION 'Delivery has no order_id — cannot auto-invoice an orphan delivery'; END IF;
  PERFORM 1 FROM orders WHERE id = v_delivery.order_id FOR UPDATE;

  -- CODE-RABBIT FIX: child allocation inserts take a KEY SHARE lock on their
  -- parent item. Lock every item in stable id order before checking OIFA rows.
  PERFORM 1
    FROM order_items
   WHERE order_id = v_delivery.order_id
   ORDER BY id
   FOR UPDATE;

  -- The flag alone doesn't refuse a Bill Split sale: a field allocation removed after a part delivery
  -- leaves it set with no field split to bill through.
  IF ((SELECT COALESCE(needs_split_billing, false) FROM orders WHERE id = v_delivery.order_id)
      AND NOT public._order_has_bill_split(v_delivery.order_id))
     OR EXISTS (
       SELECT 1 FROM order_item_field_allocations oifa
       JOIN order_items oi ON oi.id = oifa.order_item_id
       WHERE oi.order_id = v_delivery.order_id
     ) THEN
    RAISE EXCEPTION 'ORDER_NEEDS_SPLIT_BILLING: delivery %''s order uses split billing — a single backfilled invoice would mono-bill it and mis-attribute AR. Create the split invoices through the split-billing flow instead.', v_delivery.delivery_number;
  END IF;

  SELECT COUNT(*) INTO v_existing_count FROM invoices
  WHERE order_id = v_delivery.order_id AND status NOT IN ('voided', 'cancelled')
    AND invoice_type <> 'credit_memo'
    AND (delivery_id = p_delivery_id OR delivery_id IS NULL) AND deleted_at IS NULL;
  IF v_existing_count > 0 THEN
    -- A4 (Mason, 2026-11-25): an invoice that bills fewer units than the delivery delivered leaves the rest on
    -- Unbilled; this bills exactly that rest on a new draft (delivery_billing_remainders).
    IF NOT EXISTS (SELECT 1 FROM public.delivery_billing_remainders r
                    WHERE r.delivery_id = p_delivery_id AND r.unbilled_qty > 0) THEN
      RAISE EXCEPTION 'This delivery already has an active invoice (or an order-level invoice covers the whole order) — nothing to backfill. Find and review the existing invoice instead.';
    END IF;
    IF public._order_has_bill_split(v_delivery.order_id) THEN
      RAISE EXCEPTION 'BILL_SPLIT_REST_NOT_SUPPORTED: delivery % is billed per payer and part of it is not billed yet; void its Bill Split invoices, then Create Invoice bills it again in full', v_delivery.delivery_number
        USING ERRCODE = 'check_violation';
    END IF;
    v_rest := true;
    -- Beside a whole-order invoice a delivery invoice is refused (ORDER_INVOICE_OVERLAPS_DELIVERY_INVOICE), and the
    -- whole-order lines cover the order rather than one delivery.
    v_order_level := EXISTS (
      SELECT 1 FROM invoices i
       WHERE i.order_id = v_delivery.order_id AND i.delivery_id IS NULL
         AND i.status NOT IN ('voided', 'cancelled') AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL);
    v_scope := CASE WHEN v_order_level THEN 'rest_order' ELSE 'rest_delivery' END;
  END IF;
  -- The screen's confirmation names what it will bill; a change since it was read is refused, not billed. A caller
  -- that names no scope (a screen from before A4) could only ever offer a first invoice, so it gets 'new' only.
  IF COALESCE(p_expected_scope, 'new') IS DISTINCT FROM v_scope THEN
    RAISE EXCEPTION 'UNBILLED_SCOPE_CHANGED: delivery %''s billing changed since the screen read it (it would now be %, not %); reload the delivery and check again', v_delivery.delivery_number, v_scope, COALESCE(p_expected_scope, 'new')
      USING ERRCODE = 'check_violation';
  END IF;
  -- An invoice line with no order line is matched to the order's lines by product. When the order has that product
  -- on more than one order line at different prices, which line it billed is unknown: refuse rather than guess.
  IF v_rest THEN
    SELECT p.product_name INTO v_ambiguous_product
      FROM invoice_items ii
      JOIN invoices i ON i.id = ii.invoice_id
      JOIN products p ON p.id = ii.product_id
     WHERE i.order_id = v_delivery.order_id AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL
       AND i.status NOT IN ('voided', 'cancelled') AND ii.order_item_id IS NULL AND ii.charge_type IS NULL
       AND (SELECT count(*) FROM order_items oi
             WHERE oi.order_id = v_delivery.order_id AND oi.product_id = ii.product_id) > 1
     ORDER BY p.product_name
     LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'UNBILLED_REST_LINE_AMBIGUOUS: an invoice line for % on this order has no order line, and the order has % on more than one order line; link the line to its order line first', v_ambiguous_product, v_ambiguous_product
        USING ERRCODE = 'check_violation';
    END IF;
    -- The screen confirmed these units and cents; a change since (an invoice edited meanwhile) is refused before
    -- anything, an invoice number included, is written.
    SELECT COALESCE(sum(GREATEST(public._allocated_cumulative_cents(x.order_item_id, x.line_billed + x.quantity)
                                 - public._allocated_cumulative_cents(x.order_item_id, x.line_billed), 0)), 0),
           COALESCE(sum(x.quantity), 0)
      INTO v_rest_cents, v_rest_units
      FROM (SELECT r.order_item_id, sum(r.unbilled_qty) AS quantity, max(r.line_billed_qty) AS line_billed
              FROM public.delivery_billing_remainders r
             WHERE r.unbilled_qty > 0
               AND (r.delivery_id = p_delivery_id OR (v_order_level AND r.order_id = v_delivery.order_id))
             GROUP BY r.order_item_id, r.product_id) x;
    IF (p_expected_cents IS NOT NULL AND p_expected_cents IS DISTINCT FROM v_rest_cents)
       OR (p_expected_units IS NOT NULL AND round(p_expected_units, 4) IS DISTINCT FROM round(v_rest_units, 4)) THEN
      RAISE EXCEPTION 'UNBILLED_SCOPE_CHANGED: delivery %''s billing changed since the screen read it (the rest is now % units for % cents, not % for %); reload the delivery and check again', v_delivery.delivery_number, v_rest_units, v_rest_cents, p_expected_units, p_expected_cents
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- Billing plan M2: a Bill Split sale is drafted per payer, as completing the delivery does.
  IF public._order_has_bill_split(v_delivery.order_id) THEN
    v_invoice_ids := public._create_bill_split_delivery_invoices(
      p_delivery_id,
      -- Dated the day it runs, as a plain Create Invoice is (Mason, 2026-11-09): a rush sale billed after pricing
      -- lands in the month it was billed.
      (now() AT TIME ZONE 'America/Chicago')::date,
      v_actor);
    IF cardinality(v_invoice_ids) = 0 THEN
      RAISE EXCEPTION 'BILL_SPLIT_NOTHING_TO_BILL: delivery % delivered no quantity, so there is nothing to bill', v_delivery.delivery_number
        USING ERRCODE = 'check_violation';
    END IF;
    -- The flag stays while another completed delivery on the order is still unbilled.
    UPDATE orders SET needs_split_billing = false, updated_at = now()
     WHERE id = v_delivery.order_id AND needs_split_billing
       AND NOT EXISTS (
         SELECT 1 FROM deliveries d
          WHERE d.order_id = v_delivery.order_id AND d.id <> p_delivery_id
            AND d.status = 'completed' AND d.deleted_at IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM invoices i
               WHERE i.delivery_id = d.id AND i.status NOT IN ('voided', 'cancelled')
                 AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL));
    SELECT id, invoice_number INTO v_invoice_id, v_invoice_number FROM invoices WHERE id = v_invoice_ids[1];
    v_result := jsonb_build_object('success', true, 'delivery_id', p_delivery_id, 'billed_rest', false, 'scope', v_scope,
      'invoice_id', v_invoice_id, 'invoice_number', v_invoice_number, 'invoice_ids', to_jsonb(v_invoice_ids),
      'invoice_numbers', (SELECT jsonb_agg(invoice_number ORDER BY invoice_number) FROM invoices WHERE id = ANY (v_invoice_ids)),
      'total_cents', (SELECT sum(total_amount_cents) FROM invoices WHERE id = ANY (v_invoice_ids)));
    IF p_idempotency_key IS NOT NULL THEN
      PERFORM save_idempotency(p_idempotency_key, 'create_invoice_for_unbilled_delivery', v_result);
    END IF;
    RETURN v_result;
  END IF;
  v_invoice_number := next_invoice_number('chemical_sale');
  INSERT INTO invoices (invoice_number, invoice_type, order_id, customer_id, delivery_id,
    status, invoice_date, total_amount_cents, total_cost_cents, created_by)
  VALUES (v_invoice_number, 'chemical_sale', v_delivery.order_id, v_delivery.customer_id,
    CASE WHEN v_order_level THEN NULL ELSE p_delivery_id END, 'draft', (now() AT TIME ZONE 'America/Chicago')::date, 0, 0, v_actor) RETURNING id INTO v_invoice_id;
  -- A4: the rest is drafted from delivery_billing_remainders, one line per order line and product, priced at the order
  -- line's allocation for these units after every unit already billed on that line (editor-added lines included). On
  -- a whole-order invoice it bills every unbilled unit on the order.
  IF v_rest THEN
    FOR v_item IN
      SELECT r.order_item_id, r.product_id, sum(r.unbilled_qty) AS quantity, max(r.line_billed_qty) AS line_billed,
             oi.price_per_unit, oi.cost_per_unit, oi.product_name AS oi_product_name, p.product_name AS p_name,
             (SELECT di.unit_size FROM delivery_items di
               WHERE di.order_item_id = r.order_item_id AND di.product_id = r.product_id
                 AND (v_order_level OR di.delivery_id = p_delivery_id)
               ORDER BY di.id LIMIT 1) AS unit_size
        FROM public.delivery_billing_remainders r
        JOIN order_items oi ON oi.id = r.order_item_id
        JOIN products p ON p.id = r.product_id
       WHERE r.unbilled_qty > 0
         AND (r.delivery_id = p_delivery_id OR (v_order_level AND r.order_id = v_delivery.order_id))
       GROUP BY r.order_item_id, r.product_id, oi.price_per_unit, oi.cost_per_unit, oi.product_name, p.product_name
       ORDER BY r.order_item_id, r.product_id
    LOOP
      v_line_alloc_cents := GREATEST(
        public._allocated_cumulative_cents(v_item.order_item_id, v_item.line_billed + v_item.quantity)
        - public._allocated_cumulative_cents(v_item.order_item_id, v_item.line_billed), 0);
      v_total_cents := v_total_cents + v_line_alloc_cents;
      v_cost_cents := v_cost_cents + ROUND(v_item.quantity * COALESCE(v_item.cost_per_unit, 0) * 100)::bigint;
      INSERT INTO invoice_items (invoice_id, order_item_id, product_id, description,
        quantity, unit_price_cents, extended_cents, cost_cents, unit_size)
      VALUES (v_invoice_id, v_item.order_item_id, v_item.product_id,
        COALESCE(v_item.oi_product_name, v_item.p_name), v_item.quantity,
        ROUND(v_item.price_per_unit * 100)::bigint,
        v_line_alloc_cents,
        ROUND(COALESCE(v_item.cost_per_unit, 0) * 100)::bigint, v_item.unit_size);
    END LOOP;
  END IF;
  FOR v_item IN
    SELECT di.product_id, di.quantity_delivered, di.unit_size, di.order_item_id,
      oi.price_per_unit, oi.cost_per_unit, oi.product_name AS oi_product_name, p.product_name AS p_name
    FROM delivery_items di JOIN order_items oi ON oi.id = di.order_item_id
    JOIN products p ON p.id = di.product_id
    WHERE di.delivery_id = p_delivery_id AND COALESCE(di.quantity_delivered, 0) > 0
      AND NOT v_rest
  LOOP
    v_line_alloc_cents := public._allocated_delivery_cents(
                            v_item.order_item_id, v_item.quantity_delivered, NULL);
    v_total_cents := v_total_cents + v_line_alloc_cents;
    v_cost_cents := v_cost_cents + ROUND(v_item.quantity_delivered * COALESCE(v_item.cost_per_unit, 0) * 100)::bigint;
    INSERT INTO invoice_items (invoice_id, order_item_id, product_id, description,
      quantity, unit_price_cents, extended_cents, cost_cents, unit_size)
    VALUES (v_invoice_id, v_item.order_item_id, v_item.product_id,
      COALESCE(v_item.oi_product_name, v_item.p_name), v_item.quantity_delivered,
      ROUND(v_item.price_per_unit * 100)::bigint,
      v_line_alloc_cents,
      ROUND(COALESCE(v_item.cost_per_unit, 0) * 100)::bigint, v_item.unit_size);
  END LOOP;
  UPDATE invoices SET total_amount_cents = v_total_cents, total_cost_cents = v_cost_cents WHERE id = v_invoice_id;
  INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_role,
    new_values, total_impact_cents, description)
  VALUES ('invoice_created', 'invoice', v_invoice_id,
    (SELECT role FROM profiles WHERE id = v_actor),
    jsonb_build_object('invoice_number', v_invoice_number, 'delivery_id', p_delivery_id,
      'order_id', v_delivery.order_id, 'customer_id', v_delivery.customer_id, 'total_cents', v_total_cents, 'billed_rest', v_rest, 'scope', v_scope),
    v_total_cents, 'Invoice ' || v_invoice_number
      || CASE v_scope WHEN 'rest_order' THEN ' bills the unbilled rest of the order of completed delivery '
                      WHEN 'rest_delivery' THEN ' bills the unbilled rest of completed delivery '
                      ELSE ' backfilled for completed delivery ' END
      || v_delivery.delivery_number);
  INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES ('invoice_backfilled_for_delivery', CASE v_scope WHEN 'rest_order' THEN 'Drafted invoice ' || v_invoice_number || ' for the unbilled rest of the order of'
      WHEN 'rest_delivery' THEN 'Drafted invoice ' || v_invoice_number || ' for the unbilled rest of'
      ELSE 'Backfilled draft invoice ' || v_invoice_number || ' for' END ||
    ' completed delivery ' || v_delivery.delivery_number, v_actor, 'invoice', v_invoice_id, v_delivery.customer_id);
  v_result := jsonb_build_object('success', true, 'delivery_id', p_delivery_id,
    'invoice_id', v_invoice_id, 'invoice_number', v_invoice_number, 'total_cents', v_total_cents,
    'billed_rest', v_rest, 'scope', v_scope);
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'create_invoice_for_unbilled_delivery', v_result);
  END IF;
  RETURN v_result;
END;
$function$;

-- public.post_invoice(uuid,text,text)
CREATE OR REPLACE FUNCTION public.post_invoice(p_invoice_id uuid, p_expected_version text, p_idempotency_key text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_actor_role text;
  v_request jsonb;
  v_existing jsonb;
  v_number text;
  v_salesman_id uuid;
  v_created_by uuid;
  v_current text;
  v_content text;
BEGIN
  IF p_idempotency_key IS NULL OR p_idempotency_key !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: post_invoice' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  SELECT role INTO v_actor_role FROM public.profiles WHERE id = v_actor AND is_active = true;
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep', 'office') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  v_request := jsonb_build_object(
    'version', 2,
    'invoice_id', p_invoice_id,
    'actor_id', v_actor,
    'expected_version', p_expected_version
  );

  PERFORM pg_advisory_xact_lock(hashtextextended('post_invoice:' || p_idempotency_key, 0));
  v_existing := public.check_idempotency(p_idempotency_key, 'post_invoice');
  IF v_existing IS NOT NULL THEN
    IF NOT (v_existing ? 'request' AND v_existing ? 'response') THEN
      RAISE EXCEPTION 'IDEMPOTENCY_RESULT_FORMAT_INVALID: post_invoice';
    END IF;
    IF v_existing->'request' IS DISTINCT FROM v_request THEN
      RAISE EXCEPTION 'IDEMPOTENCY_ARGUMENT_MISMATCH: post_invoice key was already used for a different invoice, actor or invoice version';
    END IF;
    RETURN;
  END IF;

  IF p_expected_version IS NULL OR p_expected_version !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'INVOICE_VERSION_REQUIRED: post_invoice needs the version of the invoice the screen loaded'
      USING ERRCODE = '22023';
  END IF;

  SELECT invoice_number, salesman_id, created_by INTO v_number, v_salesman_id, v_created_by
    FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVOICE_NOT_FOUND'; END IF;
  -- The rep own-name rule (enforced again by the posting chain below) is checked before the
  -- version, so a rep is told the invoice is not theirs rather than to reload it.
  IF v_actor_role = 'sales_rep'
     AND NOT (v_salesman_id IS NOT DISTINCT FROM v_actor
             OR (v_salesman_id IS NULL AND v_created_by IS NOT DISTINCT FROM v_actor)) THEN
    RAISE EXCEPTION 'INVOICE_SCOPE_DENIED';
  END IF;
  -- Lock the lines and shares too, so a write to one that does not lock the invoice row (a direct
  -- line update) finishes first and is seen below, or waits for this post.
  PERFORM 1 FROM public.invoice_items WHERE invoice_id = p_invoice_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.invoice_shares WHERE invoice_id = p_invoice_id ORDER BY id FOR UPDATE;
  PERFORM public._lock_invoice_post_inputs(ARRAY[p_invoice_id]);

  -- The rows are locked: a save now waits for this post. A save that committed since the screen
  -- loaded changed the version.
  v_current := public._invoice_post_version(p_invoice_id);
  IF v_current IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'INVOICE_CHANGED_SINCE_LOADED: invoice % was changed after this screen loaded it. Reload it, check it, then post again.', v_number;
  END IF;
  v_content := public._invoice_post_content_version(p_invoice_id);

  PERFORM public._post_invoice_idem_impl_20260721(p_invoice_id, NULL);

  -- A line write that does not lock the invoice row could have committed while this posted.
  IF public._invoice_post_content_version(p_invoice_id) IS DISTINCT FROM v_content THEN
    RAISE EXCEPTION 'INVOICE_CHANGED_SINCE_LOADED: invoice % was changed while it was being posted. Reload it, check it, then post again.', v_number;
  END IF;

  PERFORM public.save_idempotency(
    p_idempotency_key,
    'post_invoice',
    jsonb_build_object(
      'request', v_request,
      'response', jsonb_build_object('success', true, 'invoice_id', p_invoice_id)
    )
  );
END;
$function$;

-- public._post_invoice_idem_impl_20260721(uuid,text)
CREATE OR REPLACE FUNCTION public._post_invoice_idem_impl_20260721(p_invoice_id uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_actor_role text;
  v_existing jsonb;
  v_request jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  SELECT role INTO v_actor_role
    FROM public.profiles
   WHERE id = v_actor AND is_active = true;
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep', 'office') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  v_request := jsonb_build_object(
    'version', 1,
    'invoice_id', p_invoice_id,
    'actor_id', v_actor
  );

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := public.check_idempotency(p_idempotency_key, 'post_invoice');
    IF v_existing IS NOT NULL THEN
      IF NOT (v_existing ? 'request' AND v_existing ? 'response') THEN
        RAISE EXCEPTION 'IDEMPOTENCY_RESULT_FORMAT_INVALID: post_invoice';
      END IF;
      IF v_existing->'request' IS DISTINCT FROM v_request THEN
        RAISE EXCEPTION 'IDEMPOTENCY_ARGUMENT_MISMATCH: post_invoice key was already used for a different invoice or actor';
      END IF;
      PERFORM set_config('app.admin_override', 'false', true);
      RETURN;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.invoices
     WHERE id = p_invoice_id AND deleted_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'INVOICE_DELETED: a soft-deleted invoice cannot be posted';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.invoices i
      JOIN public.orders o ON o.id = i.order_id
      JOIN public.deliveries d ON d.id = i.delivery_id
     WHERE i.id = p_invoice_id
       AND i.deleted_at IS NULL
       AND o.deleted_at IS NOT NULL
       AND o.status IN ('fulfilled', 'partially_fulfilled')
       AND d.status = 'completed'
       AND d.deleted_at IS NULL
       AND d.order_id = i.order_id
       AND d.customer_id = i.customer_id
       AND o.customer_id = i.customer_id
  ) THEN
    PERFORM public._post_deleted_delivery_recovery_invoice_20260719(p_invoice_id);
  ELSE
    PERFORM public._post_invoice_public_impl_20260718(p_invoice_id, NULL);
  END IF;
  -- The mature posting implementation sets a transaction-local override for
  -- the invoice status transition. Never leak it to later caller statements.
  PERFORM set_config('app.admin_override', 'false', true);

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM public.save_idempotency(
      p_idempotency_key,
      'post_invoice',
      jsonb_build_object(
        'request', v_request,
        'response', jsonb_build_object('success', true, 'invoice_id', p_invoice_id)
      )
    );
  END IF;
END;
$function$;

-- public._post_invoice_public_impl_20260718(uuid,text)
CREATE OR REPLACE FUNCTION public._post_invoice_public_impl_20260718(p_invoice_id uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_actor_role text;
  v_customer_id uuid;
  v_created_by uuid;
  v_salesman_id uuid;
  v_cached jsonb;
  v_cached_invoice_id uuid;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  SELECT role INTO v_actor_role
    FROM public.profiles
   WHERE id = v_actor AND is_active = true;
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep', 'office') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('post_invoice:' || p_idempotency_key, 0)
    );
    v_cached := public.check_idempotency(p_idempotency_key, 'post_invoice');
    IF v_cached IS NOT NULL THEN
      v_cached_invoice_id := NULLIF(v_cached->>'invoice_id', '')::uuid;
      IF v_cached_invoice_id IS NULL
         OR v_cached_invoice_id IS DISTINCT FROM p_invoice_id THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_CONFLICT';
      END IF;
    END IF;
  END IF;

  SELECT customer_id, created_by, salesman_id
    INTO v_customer_id, v_created_by, v_salesman_id
    FROM public.invoices
   WHERE id = p_invoice_id
     AND deleted_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVOICE_NOT_FOUND'; END IF;

  -- Reps post invoices for ANY customer (Mason, 2026-10-13; 20261013220000 removed
  -- the assigned-rep check), but only an invoice under their own name: they are
  -- its salesperson, or it has none and they created it.
  IF v_actor_role = 'sales_rep'
     AND NOT (v_salesman_id IS NOT DISTINCT FROM v_actor
             OR (v_salesman_id IS NULL AND v_created_by IS NOT DISTINCT FROM v_actor)) THEN
    RAISE EXCEPTION 'INVOICE_SCOPE_DENIED';
  END IF;

  PERFORM public._post_invoice_customer_scope_impl(
    p_invoice_id,
    p_idempotency_key
  );
END;
$function$;

-- public._post_invoice_customer_scope_impl(uuid,text)
CREATE OR REPLACE FUNCTION public._post_invoice_customer_scope_impl(p_invoice_id uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_existing jsonb;
  v_group_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'authentication required'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND is_active = true AND role IN ('admin', 'sales_rep', 'office')
  ) THEN
    RAISE EXCEPTION 'Not authorized to post invoices';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := public.check_idempotency(p_idempotency_key, 'post_invoice');
    IF v_existing IS NOT NULL THEN RETURN; END IF;
  END IF;

  SELECT invoice_group_id INTO v_group_id
  FROM public.invoices
  WHERE id = p_invoice_id AND deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found: %', p_invoice_id; END IF;
  IF v_group_id IS NOT NULL THEN
    RAISE EXCEPTION 'GROUP_POST_REQUIRED';
  END IF;

  PERFORM public._post_invoice_impl_20260714(p_invoice_id, p_idempotency_key);
END;
$function$;

-- public._post_invoice_impl_20260714(uuid,text)
CREATE OR REPLACE FUNCTION public._post_invoice_impl_20260714(p_invoice_id uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_inv record; v_order_status text; v_order_pricing text; v_existing jsonb; v_terms_days integer;  -- A8: v_terms_days added
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'authentication required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND is_active = true AND role IN ('admin', 'sales_rep', 'office')) THEN
    RAISE EXCEPTION 'Not authorized to post invoices';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'post_invoice');
    IF v_existing IS NOT NULL THEN RETURN; END IF;
  END IF;

  SELECT * INTO v_inv FROM invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found: %', p_invoice_id; END IF;
  PERFORM check_period_open(v_inv.invoice_date);
  IF v_inv.status NOT IN ('draft', 'unposted') THEN RAISE EXCEPTION 'Cannot post invoice with status: %', v_inv.status; END IF;
  -- M8: Office bills chemical sales and charges; a field application invoice is posted by an admin or sales rep.
  IF v_inv.invoice_type = 'field_application' AND public.is_office() THEN
    RAISE EXCEPTION 'OFFICE_FIELD_INVOICE_REFUSED: a field application invoice is posted by an admin or sales rep';
  END IF;
  -- PRICING_INCOMPLETE gate (sell-side #2): never post an invoice for a still-
  -- unpriced rush order. Cleared by price_order (v2). Dormant until v1b.
  IF v_inv.pricing_pending THEN RAISE EXCEPTION 'PRICING_INCOMPLETE'; END IF;
  IF v_inv.order_id IS NOT NULL THEN
    SELECT status, pricing_status INTO v_order_status, v_order_pricing FROM orders WHERE id = v_inv.order_id;
    IF v_order_status = 'cancelled' THEN RAISE EXCEPTION 'Cannot post invoice — linked order % is cancelled', v_inv.order_id; END IF;
    IF v_order_pricing = 'needs_pricing' THEN RAISE EXCEPTION 'PRICING_INCOMPLETE'; END IF;
  END IF;

  -- A8: derive due_date from the payment terms; default Net 30 when blank/unparseable.
  -- The invoice-level override (invoices.payment_terms — the documented per-invoice terms that
  -- the PDF prints) WINS over the customer default; fall back to customers.payment_terms when
  -- the invoice override is blank. Applied only-when-NULL in the UPDATE below so a due_date set
  -- at creation (field-app +30) is preserved, and forward-only (runs at post time).
  SELECT parse_payment_terms_days(COALESCE(NULLIF(btrim(v_inv.payment_terms), ''), c.payment_terms))
    INTO v_terms_days
  FROM customers c WHERE c.id = v_inv.customer_id;

  SET LOCAL app.admin_override = 'true';
  UPDATE invoices SET status = 'posted', posted_by = auth.uid(), posted_at = now(), updated_at = now(),
    due_date = COALESCE(due_date, (v_inv.invoice_date + (v_terms_days || ' days')::interval)::date)  -- A8
    WHERE id = p_invoice_id;
  INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_role, old_values, new_values, total_impact_cents, description)
  VALUES ('invoice_posted', 'invoice', p_invoice_id, (SELECT role FROM profiles WHERE id = auth.uid()), jsonb_build_object('status', v_inv.status), jsonb_build_object('status', 'posted', 'posted_at', now()::text), v_inv.total_amount_cents, 'Posted ' || v_inv.invoice_number || ' for $' || (v_inv.total_amount_cents / 100.0)::numeric(12,2));
  INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES ('invoice_posted', 'Posted invoice ' || v_inv.invoice_number || ' — $' || (v_inv.total_amount_cents / 100.0)::numeric(12,2), auth.uid(), 'invoice', p_invoice_id, v_inv.customer_id);
  PERFORM generate_rup_sales_records(p_invoice_id);

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'post_invoice', jsonb_build_object('success', true, 'invoice_id', p_invoice_id));
  END IF;
END;
$function$;

-- public.generate_rup_sales_records(uuid,text)
CREATE OR REPLACE FUNCTION public.generate_rup_sales_records(p_invoice_id uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_count integer := 0;
  v_invoice record;
  v_item record;
  v_license record;
  v_compliance_status text;
  v_compliance_notes text;
  v_season integer;
  v_existing jsonb;
  v_result jsonb;
  -- REG-1
  v_seeded boolean;
  v_items refcursor;
BEGIN
  -- N2-4 role gate (matches the sole caller post_invoice): block applicators/drivers.
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'authentication required'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM profiles
    WHERE id = auth.uid() AND is_active = true AND role IN ('admin', 'sales_rep', 'office')
  ) THEN
    RAISE EXCEPTION 'Not authorized to generate RUP sales records';
  END IF;

  -- REG-1: the invoice first, then the shared registration lock: the order a save takes (its line write holds the
  -- invoice, then the capture trigger takes the shared lock), so a queued registration edit cannot deadlock them
  -- (Luna 2026-11-10). FOR NO KEY UPDATE: two postings of one invoice run one after the other (sheet 4.C
  -- de-duplication) without blocking rows that only point at the invoice (RLS review r2 L1).
  -- REG-1: the buyer is the order's customer (unchanged; a bill-split payer invoice names the sale's customer). A
  -- field application has no order and records under the invoice's own customer (Mason, 2026-11-10).
  SELECT i.id, i.order_id, c.id AS customer_id, c.farm_name, i.invoice_date,
         i.invoice_number, i.status, i.deleted_at, i.invoice_type, i.posted_at
  INTO v_invoice
  FROM invoices i
  LEFT JOIN orders o ON o.id = i.order_id AND i.invoice_type <> 'field_application'
  JOIN customers c ON c.id = COALESCE(o.customer_id, i.customer_id)
  WHERE i.id = p_invoice_id
  FOR NO KEY UPDATE OF i;
  -- REG-1: no registration changes while this posting reads them (sheet 3.2, shared mode).
  PERFORM public._epa_registration_lock(false);
  v_seeded := public._epa_registrations_seeded();

  IF v_invoice IS NULL THEN RETURN 0; END IF;

  -- KI-05: register rows record a sale, so only a posted invoice may write them.
  IF v_invoice.status IS NULL OR v_invoice.status NOT IN ('posted', 'paid', 'overdue')
     OR v_invoice.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'RUP_INVOICE_NOT_POSTED: invoice % is % and not posted; RUP sales records are written only for a posted invoice',
      v_invoice.invoice_number,
      CASE WHEN v_invoice.deleted_at IS NOT NULL THEN 'deleted' ELSE coalesce(v_invoice.status, 'without a status') END;
  END IF;

  -- Replay only after the posted check, so a key reused for an unposted invoice cannot return a cached success.
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'generate_rup_sales_records');
    IF v_existing IS NOT NULL THEN
      -- REG-1 (Luna 2026-11-10): a key replays only for the invoice it was first used on.
      IF v_existing->>'invoice_id' IS DISTINCT FROM p_invoice_id::text THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for a different invoice';
      END IF;
      RETURN (v_existing->>'count')::integer;
    END IF;
  END IF;

  -- REG-1 (Mason, 2026-11-10): a return credit never creates or needs a restricted-use record. After the key check,
  -- so another invoice's key is refused here too (Luna 2026-11-10 r1), and its own key is spent (r2).
  IF v_invoice.invoice_type = 'credit_memo' THEN
    IF p_idempotency_key IS NOT NULL THEN
      PERFORM save_idempotency(p_idempotency_key, 'generate_rup_sales_records',
        jsonb_build_object('count', 0, 'invoice_id', p_invoice_id));
    END IF;
    RETURN 0;
  END IF;

  v_season := CASE
    WHEN EXTRACT(MONTH FROM LEAST(v_invoice.invoice_date, (now() AT TIME ZONE 'America/Chicago')::date)) >= 10
    THEN EXTRACT(YEAR FROM LEAST(v_invoice.invoice_date, (now() AT TIME ZONE 'America/Chicago')::date))::integer + 1
    ELSE EXTRACT(YEAR FROM LEAST(v_invoice.invoice_date, (now() AT TIME ZONE 'America/Chicago')::date))::integer
  END;

  IF v_seeded THEN
    -- REG-1 (sheet 4.C, Mason 2026-11-10 "Capture it at save"): every line was captured when saved, or by the seed;
    -- one still without a capture is captured now and keeps it.
    INSERT INTO invoice_line_rup_captures (invoice_item_id, epa_registration, rup_status, signal_word, source)
    SELECT ii.id, f.epa_registration, f.rup_status, f.signal_word, 'posting'
      FROM invoice_items ii, LATERAL public._invoice_line_rup_facts(ii.product_id, ii.epa_registration) f
     WHERE ii.invoice_id = p_invoice_id AND ii.product_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM invoice_line_rup_captures c WHERE c.invoice_item_id = ii.id);
    -- B-1b: the same for each brand of a branded line.
    INSERT INTO invoice_line_brand_rup_captures
      (invoice_item_id, brand_key, brand_name, product_id, epa_registration, rup_status, signal_word, source, basis)
    SELECT ii.id, k.brand_key, k.brand_name, ii.product_id, f.epa_registration,
           CASE WHEN k.ticked THEN 'yes' ELSE f.rup_status END, f.signal_word, 'posting',
           md5(jsonb_build_array(k.brand_name, k.epa_registration, k.signal_word, ii.product_id, k.ticked,
                 (SELECT public._normalize_epa_registration(p.epa_registration) FROM products p WHERE p.id = ii.product_id))::text)
      FROM invoice_items ii
     CROSS JOIN LATERAL public._invoice_line_brand_keys(ii.brand_lines) k
     CROSS JOIN LATERAL public._invoice_brand_rup_facts(ii.product_id, k.epa_registration, k.signal_word) f
     WHERE ii.invoice_id = p_invoice_id AND ii.product_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM invoice_line_brand_rup_captures c
                        WHERE c.invoice_item_id = ii.id AND c.brand_key = k.brand_key);
    -- A Yes at posting wins too (Mason, 2026-11-10, "Yes, Yes at post wins", after Sol r1): only when the invoice is
    -- posted in this transaction, a line captured No or Not reviewed that any Yes covers now is upgraded (never down);
    -- its saved number and signal word stay. A later run on a posted invoice leaves it to Sales to check.
    IF v_invoice.posted_at = now() THEN
      UPDATE invoice_line_rup_captures c
         SET rup_status = 'yes', source = 'posting', captured_at = now()
        FROM invoice_items ii
       WHERE ii.invoice_id = p_invoice_id AND c.invoice_item_id = ii.id AND c.rup_status <> 'yes'
         AND ((SELECT f.rup_status FROM public._invoice_line_rup_facts(ii.product_id, ii.epa_registration) f) = 'yes'
              OR EXISTS (SELECT 1 FROM epa_registrations r
                          WHERE r.epa_registration = c.epa_registration AND r.rup_status = 'yes'));
      -- B-1b: the same per brand.
      UPDATE invoice_line_brand_rup_captures c
         SET rup_status = 'yes', source = 'posting', captured_at = now()
        FROM invoice_items ii
       WHERE ii.invoice_id = p_invoice_id AND c.invoice_item_id = ii.id AND c.rup_status <> 'yes'
         AND (EXISTS (SELECT 1 FROM public._invoice_line_brand_keys(ii.brand_lines) k
                       CROSS JOIN LATERAL public._invoice_brand_rup_facts(ii.product_id, k.epa_registration, k.signal_word) f
                       WHERE k.brand_key = c.brand_key AND (f.rup_status = 'yes' OR k.ticked))
              OR EXISTS (SELECT 1 FROM epa_registrations r
                          WHERE r.epa_registration = c.epa_registration AND r.rup_status = 'yes'));
    END IF;
    -- One record per line captured 'yes' that has none: the record names its line, so nothing is matched or grouped.
    -- B-1b: only lines with NULL or [] brands; a branded line gets one record per brand captured 'yes' with a positive
    -- allocated share and no active record, and none when its brands have a problem.
    OPEN v_items FOR
      SELECT ii.id AS invoice_item_id, ii.product_id, p.product_name, ii.quantity,
             COALESCE(NULLIF(btrim(ii.unit_size), ''), 'Unit not set') AS unit_size, -- never fail posting on a line with no unit (Sol r4)
             ii.unit_price_cents, ii.extended_cents, c.epa_registration, c.signal_word,
             NULL::text AS brand_name, NULL::text AS brand_key
        FROM invoice_items ii
        JOIN products p ON p.id = ii.product_id
        JOIN invoice_line_rup_captures c ON c.invoice_item_id = ii.id
       WHERE ii.invoice_id = p_invoice_id AND c.rup_status = 'yes' AND ii.quantity > 0
         AND COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(ii.brand_lines) = 'array' THEN ii.brand_lines END), 0) = 0
         -- Never a per-line record under the product's number when the picks now name brands (a NULL or [] split
         -- draft corrected after it was made): the line is listed as brand_lines_stale instead (Sol r1).
         AND COALESCE(jsonb_array_length(public._invoice_line_brand_lines(ii.invoice_id, ii.order_item_id, ii.product_id)), 0) = 0
         AND NOT EXISTS (SELECT 1 FROM rup_sales_records r WHERE r.invoice_item_id = ii.id AND r.voided_at IS NULL)
      UNION ALL
      SELECT ii.id, ii.product_id, p.product_name, (b.value ->> 'quantity')::numeric,
             COALESCE(NULLIF(btrim(ii.unit_size), ''), 'Unit not set'),
             ii.unit_price_cents, (b.value ->> 'cents')::bigint, c.epa_registration, c.signal_word,
             c.brand_name, c.brand_key
        FROM invoice_items ii
        JOIN products p ON p.id = ii.product_id
       CROSS JOIN LATERAL public._invoice_line_brand_allocation(ii.id) a
       CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN a ->> 'problem' IS NULL THEN a -> 'brands' ELSE '[]'::jsonb END) b
        JOIN invoice_line_brand_rup_captures c ON c.invoice_item_id = ii.id AND c.brand_key = b.value ->> 'brand_key'
       WHERE ii.invoice_id = p_invoice_id AND c.rup_status = 'yes' AND ii.quantity > 0
         AND jsonb_typeof(ii.brand_lines) = 'array' AND jsonb_array_length(ii.brand_lines) > 0
         AND (b.value ->> 'quantity')::numeric > 0
         -- Never a record under brands the picks no longer say (a corrected split draft, a skipped re-copy):
         -- the line is listed as brand_lines_stale instead.
         AND ii.brand_lines IS NOT DISTINCT FROM public._invoice_line_brand_lines(ii.invoice_id, ii.order_item_id, ii.product_id)
         AND NOT EXISTS (SELECT 1 FROM rup_sales_records r
                          WHERE r.invoice_item_id = ii.id AND r.voided_at IS NULL AND r.brand_key = c.brand_key)
       ORDER BY 1, 11 NULLS FIRST;
  ELSE
    OPEN v_items FOR
    SELECT ii.id AS invoice_item_id, ii.product_id, p.product_name, ii.quantity,
           COALESCE(NULLIF(btrim(ii.unit_size), ''), 'Unit not set') AS unit_size,  -- as the seeded branch: a missing unit never blocks a post
           ii.unit_price_cents, ii.extended_cents,
           p.epa_registration, p.signal_word,
           NULL::text AS brand_name, NULL::text AS brand_key
    FROM invoice_items ii
    JOIN products p ON p.id = ii.product_id
    WHERE ii.invoice_id = p_invoice_id
      AND p.is_rup = true;
  END IF;

  LOOP
    FETCH v_items INTO v_item;
    EXIT WHEN NOT FOUND;
    SELECT al.license_number, al.license_type, al.expiry_date, al.issued_date
    INTO v_license
    FROM applicator_licenses al
    WHERE al.customer_id = v_invoice.customer_id
      AND al.is_active = true
    ORDER BY ((al.issued_date IS NOT NULL AND al.issued_date <= LEAST(v_invoice.invoice_date, (now() AT TIME ZONE 'America/Chicago')::date)) AND al.expiry_date >= GREATEST(v_invoice.invoice_date, (now() AT TIME ZONE 'America/Chicago')::date)) DESC, al.expiry_date DESC NULLS LAST
    LIMIT 1;

    IF v_license IS NULL OR v_license.license_number IS NULL THEN
      v_compliance_status := 'non_compliant';
      v_compliance_notes := 'No applicator license on file for this customer';
    ELSIF v_license.expiry_date IS NOT NULL AND v_license.expiry_date < GREATEST(v_invoice.invoice_date, (now() AT TIME ZONE 'America/Chicago')::date) THEN
      v_compliance_status := 'warning';
      v_compliance_notes := 'Applicator license expired on ' || v_license.expiry_date::text;
    ELSIF v_license.issued_date IS NULL THEN
      v_compliance_status := 'warning';
      v_compliance_notes := 'Applicator license issue date unknown';
    ELSIF v_license.issued_date > LEAST(v_invoice.invoice_date, (now() AT TIME ZONE 'America/Chicago')::date) THEN
      v_compliance_status := 'warning';
      v_compliance_notes := 'Applicator license issued on ' || v_license.issued_date::text || ', after the sale date';
    ELSE
      v_compliance_status := 'compliant';
      v_compliance_notes := NULL;
    END IF;

    -- Before the seed, today's rule (PARKED-006): one active record per invoice and product.
    IF NOT v_seeded AND EXISTS (
      SELECT 1 FROM rup_sales_records
      WHERE invoice_id = p_invoice_id
        AND product_id = v_item.product_id
        AND voided_at IS NULL
    ) THEN
      CONTINUE;
    END IF;

      INSERT INTO rup_sales_records (
        invoice_id, invoice_item_id, order_id, customer_id, product_id,
        sale_date, product_name, epa_registration, quantity, unit,
        unit_price_cents, total_cents,
        buyer_name, buyer_certification_number,
        buyer_certification_type, buyer_certification_expiry,
        signal_word, compliance_status, compliance_notes,
        season, created_by, brand_name, brand_key
      ) VALUES (
        p_invoice_id, v_item.invoice_item_id, v_invoice.order_id, v_invoice.customer_id, v_item.product_id,
        LEAST(v_invoice.invoice_date, (now() AT TIME ZONE 'America/Chicago')::date), v_item.product_name, v_item.epa_registration, v_item.quantity, v_item.unit_size,
        v_item.unit_price_cents, v_item.extended_cents,
        v_invoice.farm_name,
        v_license.license_number,
        v_license.license_type,
        v_license.expiry_date,
        v_item.signal_word, v_compliance_status, v_compliance_notes,
        v_season, auth.uid(), v_item.brand_name, v_item.brand_key
      );
      v_count := v_count + 1;
  END LOOP;
  CLOSE v_items;

  v_result := jsonb_build_object('count', v_count, 'invoice_id', p_invoice_id);

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'generate_rup_sales_records', v_result);
  END IF;

  RETURN v_count;
END;
$function$;

-- public.batch_post_invoices(jsonb,text)
CREATE OR REPLACE FUNCTION public.batch_post_invoices(p_invoices jsonb, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_item jsonb; v_id uuid; v_count int := 0; v_total bigint := 0; v_actor uuid;
  v_actor_role text; v_existing jsonb; v_failures jsonb := '[]'::jsonb;
  v_first_posted uuid; v_posted_ids uuid[] := '{}'; v_err text;
  v_result jsonb; v_index int := 0;
  v_contract CONSTANT text := 'batch_post_invoices_v3';
  v_request jsonb; v_fingerprint text;
BEGIN
  IF p_idempotency_key IS NULL OR p_idempotency_key !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: batch_post_invoices'
      USING ERRCODE = '22023';
  END IF;
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'authentication required'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep', 'office')
  ) THEN RAISE EXCEPTION 'Not authorized to batch post invoices'; END IF;
  SELECT role INTO v_actor_role FROM public.profiles WHERE id = v_actor;
  IF p_invoices IS NULL OR jsonb_typeof(p_invoices) <> 'array' OR jsonb_array_length(p_invoices) = 0 THEN
    RAISE EXCEPTION 'No invoice IDs provided';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_invoices) e
     WHERE jsonb_typeof(e) <> 'object'
        OR (e ->> 'invoice_id') IS NULL
        OR (e ->> 'invoice_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        OR jsonb_typeof(e -> 'expected_version') IS DISTINCT FROM 'string'
        OR (e ->> 'expected_version') !~ '[^[:space:]]'
  ) THEN
    RAISE EXCEPTION 'INVOICE_VERSION_REQUIRED: batch_post_invoices takes [{invoice_id, expected_version}]'
      USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(DISTINCT (e ->> 'invoice_id')::uuid) <> count(*) FROM jsonb_array_elements(p_invoices) e) THEN
    RAISE EXCEPTION 'INVOICE_VERSION_REQUIRED: batch_post_invoices was sent the same invoice twice'
      USING ERRCODE = '22023';
  END IF;
  v_request := jsonb_build_object(
    'contract_version', v_contract,
    'actor_id', v_actor,
    'invoices', p_invoices
  );
  v_fingerprint := md5(v_request::text);
  v_existing := public._claim_bound_lifecycle_idempotency(
    p_idempotency_key, 'batch_post_invoices', v_contract,
    v_fingerprint, v_request
  );
  IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;

  FOR v_item IN SELECT e FROM jsonb_array_elements(p_invoices) e LOOP
    v_index := v_index + 1;
    v_id := (v_item ->> 'invoice_id')::uuid;
    BEGIN
      PERFORM public.post_invoice(
        -- The child key is namespaced to the batch, so a direct post_invoice call can never have
        -- used it and the batch never counts someone else's replay as its own post.
        v_id, v_item ->> 'expected_version', 'batch_post_invoices:' || p_idempotency_key || ':post:' || v_index::text
      );
      v_count := v_count + 1;
      IF v_first_posted IS NULL THEN v_first_posted := v_id; END IF;
      v_posted_ids := array_append(v_posted_ids, v_id);
      v_total := v_total + COALESCE((
        SELECT total_amount_cents FROM public.invoices WHERE id = v_id
      ), 0);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
      v_failures := v_failures || jsonb_build_object('invoice_id', v_id, 'error', v_err);
    END;
  END LOOP;

  IF v_count > 0 THEN
    INSERT INTO public.financial_audit_log (
      operation_type, entity_type, entity_id, actor_role,
      new_values, total_impact_cents, description
    ) VALUES (
      'invoice_posted', 'invoice', v_first_posted, v_actor_role,
      jsonb_build_object('batch_count', v_count,
        'failed_count', jsonb_array_length(v_failures),
        'invoice_ids', to_jsonb(v_posted_ids)),
      v_total,
      'Batch posted ' || v_count || ' invoice(s) totaling $' ||
        (v_total / 100.0)::numeric(12,2) ||
        CASE WHEN jsonb_array_length(v_failures) > 0
          THEN ' (' || jsonb_array_length(v_failures) || ' failed)' ELSE '' END
    );
  END IF;
  v_result := jsonb_build_object('success', jsonb_array_length(v_failures) = 0,
    'count', v_count, 'total_cents', v_total, 'failed', v_failures);
  PERFORM public._bind_completed_lifecycle_idempotency(
    p_idempotency_key, 'batch_post_invoices', v_contract,
    v_fingerprint, v_request, v_result
  );
  RETURN v_result;
END;
$function$;

-- public.post_invoice_group(uuid,uuid,jsonb,text)
CREATE OR REPLACE FUNCTION public.post_invoice_group(p_invoice_group_id uuid, p_performed_by uuid, p_expected_versions jsonb, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_actor_role text;
  v_request jsonb;
  v_existing jsonb;
  v_expected_ids uuid[];
  v_current_ids uuid[];
  v_posted_ids uuid[];
  v_member record;
  v_content jsonb := '{}'::jsonb;
  v_expected jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL OR p_idempotency_key !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: post_invoice_group' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
  SELECT role INTO v_actor_role FROM public.profiles WHERE id = v_actor AND is_active = true;
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep', 'office') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  IF p_invoice_group_id IS NULL THEN RAISE EXCEPTION 'invoice_group_id is required'; END IF;

  -- {invoice_id: version} for every member the screen loaded. Validated and normalized to
  -- canonical (lower-case) uuid keys first, so the replay binding below compares the same request
  -- however the caller spelled the ids, and two spellings of one id are refused.
  IF p_expected_versions IS NULL OR jsonb_typeof(p_expected_versions) <> 'object'
     OR p_expected_versions = '{}'::jsonb
     OR EXISTS (
       SELECT 1 FROM jsonb_each(p_expected_versions) e
        WHERE e.key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           OR jsonb_typeof(e.value) <> 'string'
           OR (e.value #>> '{}') !~ '[^[:space:]]'
     ) THEN
    RAISE EXCEPTION 'INVOICE_VERSION_REQUIRED: post_invoice_group needs the version of every invoice in the group the screen loaded'
      USING ERRCODE = '22023';
  END IF;
  -- Only now are the keys known to be uuids, so they can be cast.
  IF (SELECT count(DISTINCT e.key::uuid) <> count(*) FROM jsonb_each(p_expected_versions) e) THEN
    RAISE EXCEPTION 'INVOICE_VERSION_REQUIRED: post_invoice_group was sent the same invoice twice'
      USING ERRCODE = '22023';
  END IF;
  SELECT jsonb_object_agg(e.key::uuid::text, e.value) INTO v_expected
    FROM jsonb_each(p_expected_versions) e;
  SELECT array_agg(e.key::uuid ORDER BY e.key::uuid) INTO v_expected_ids
    FROM jsonb_each(v_expected) e;

  v_request := jsonb_build_object(
    'version', 2,
    'invoice_group_id', p_invoice_group_id,
    'actor_id', v_actor,
    'expected_versions', v_expected
  );

  PERFORM pg_advisory_xact_lock(hashtextextended('post_invoice_group:' || p_idempotency_key, 0));
  v_existing := public.check_idempotency(p_idempotency_key, 'post_invoice_group');
  IF v_existing IS NOT NULL THEN
    IF NOT (v_existing ? 'request' AND v_existing ? 'response') THEN
      RAISE EXCEPTION 'IDEMPOTENCY_RESULT_FORMAT_INVALID: post_invoice_group';
    END IF;
    IF v_existing->'request' IS DISTINCT FROM v_request THEN
      RAISE EXCEPTION 'IDEMPOTENCY_ARGUMENT_MISMATCH: post_invoice_group key was already used for a different group, actor or invoice versions';
    END IF;
    RETURN v_existing->'response';
  END IF;

  -- The group advisory lock: every RPC that writes a group's members or group-keyed field
  -- locations takes it, and so does trg_serialize_invoice_group_writes for a direct write, so the
  -- membership and those rows cannot change while this posts.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_invoice_group_id::text, 0));
  PERFORM 1
    FROM public.invoices
   WHERE invoice_group_id = p_invoice_group_id
     AND deleted_at IS NULL
   ORDER BY id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No invoices found in group %', p_invoice_group_id;
  END IF;

  -- Reps post invoice groups for ANY customer (Mason, 2026-10-13; 20261013220000 removed
  -- the assigned-rep check), but only when every invoice in the group is under their own name
  -- (they are its salesperson, or it has none and they created it). Checked before the line locks.
  IF v_actor_role = 'sales_rep'
     AND EXISTS (
       SELECT 1
         FROM public.invoices invoice_row
        WHERE invoice_row.invoice_group_id = p_invoice_group_id
          AND invoice_row.deleted_at IS NULL
          AND NOT (invoice_row.salesman_id IS NOT DISTINCT FROM v_actor
             OR (invoice_row.salesman_id IS NULL AND invoice_row.created_by IS NOT DISTINCT FROM v_actor))
     ) THEN
    RAISE EXCEPTION 'INVOICE_SCOPE_DENIED';
  END IF;

  PERFORM 1 FROM public.invoice_items
   WHERE invoice_id IN (SELECT id FROM public.invoices
                         WHERE invoice_group_id = p_invoice_group_id AND deleted_at IS NULL)
   ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.invoice_shares
   WHERE invoice_id IN (SELECT id FROM public.invoices
                         WHERE invoice_group_id = p_invoice_group_id AND deleted_at IS NULL)
   ORDER BY id FOR UPDATE;
  PERFORM public._lock_invoice_post_inputs(ARRAY(
    SELECT id FROM public.invoices WHERE invoice_group_id = p_invoice_group_id AND deleted_at IS NULL));

  SELECT array_agg(id ORDER BY id) INTO v_current_ids
    FROM public.invoices
   WHERE invoice_group_id = p_invoice_group_id AND deleted_at IS NULL;
  IF v_current_ids IS DISTINCT FROM v_expected_ids THEN
    RAISE EXCEPTION 'INVOICE_CHANGED_SINCE_LOADED: invoices were added to or removed from this split group after this screen loaded it. Reload it, check it, then post again.';
  END IF;

  FOR v_member IN
    SELECT id, invoice_number
      FROM public.invoices
     WHERE invoice_group_id = p_invoice_group_id AND deleted_at IS NULL
     ORDER BY invoice_number
  LOOP
    IF public._invoice_post_version(v_member.id) IS DISTINCT FROM (v_expected ->> v_member.id::text) THEN
      RAISE EXCEPTION 'INVOICE_CHANGED_SINCE_LOADED: invoice % in this split group was changed after this screen loaded it. Reload it, check it, then post again.', v_member.invoice_number;
    END IF;
    v_content := v_content || jsonb_build_object(v_member.id::text, public._invoice_post_content_version(v_member.id));
  END LOOP;

  v_result := public._post_invoice_group_customer_scope_impl(p_invoice_group_id, p_performed_by, NULL);

  SELECT array_agg(x::uuid ORDER BY x::uuid) INTO v_posted_ids
    FROM jsonb_array_elements_text(v_result->'posted_invoice_ids') x;
  IF v_posted_ids IS DISTINCT FROM v_expected_ids THEN
    RAISE EXCEPTION 'INVOICE_CHANGED_SINCE_LOADED: this split group changed while it was being posted. Reload it, check it, then post again.';
  END IF;
  FOR v_member IN
    SELECT id, invoice_number FROM public.invoices WHERE id = ANY (v_expected_ids)
  LOOP
    IF public._invoice_post_content_version(v_member.id) IS DISTINCT FROM (v_content ->> v_member.id::text) THEN
      RAISE EXCEPTION 'INVOICE_CHANGED_SINCE_LOADED: invoice % in this split group was changed while it was being posted. Reload it, check it, then post again.', v_member.invoice_number;
    END IF;
  END LOOP;

  PERFORM public.save_idempotency(
    p_idempotency_key,
    'post_invoice_group',
    jsonb_build_object('request', v_request, 'response', v_result)
  );
  RETURN v_result;
END;
$function$;

-- public._post_invoice_group_customer_scope_impl(uuid,uuid,text)
CREATE OR REPLACE FUNCTION public._post_invoice_group_customer_scope_impl(p_invoice_group_id uuid, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_existing jsonb;
  v_inv record;
  v_posted_ids uuid[] := '{}';
  v_total_cents bigint := 0;
  v_member_count int := 0;
  v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match authenticated user';
  END IF;
  IF NOT (public.is_admin() OR public.is_sales_rep() OR public.is_office()) THEN
    RAISE EXCEPTION 'Not authorized: admin or sales role required to post invoice groups';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := public.check_idempotency(p_idempotency_key, 'post_invoice_group');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  IF p_invoice_group_id IS NULL THEN
    RAISE EXCEPTION 'invoice_group_id is required';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_invoice_group_id::text, 0));

  PERFORM 1
  FROM public.invoices
  WHERE invoice_group_id = p_invoice_group_id
    AND deleted_at IS NULL
  ORDER BY id
  LIMIT 1
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No invoices found in group %', p_invoice_group_id;
  END IF;

  PERFORM 1
  FROM public.invoices
  WHERE invoice_group_id = p_invoice_group_id
    AND deleted_at IS NULL
  ORDER BY id
  FOR UPDATE;

  SELECT count(*) INTO v_member_count
  FROM public.invoices
  WHERE invoice_group_id = p_invoice_group_id
    AND deleted_at IS NULL;

  FOR v_inv IN
    SELECT *
    FROM public.invoices
    WHERE invoice_group_id = p_invoice_group_id
      AND deleted_at IS NULL
    ORDER BY invoice_number
  LOOP
    IF v_inv.status NOT IN ('draft', 'unposted') THEN
      RAISE EXCEPTION 'Cannot post group -- invoice % has status %',
        v_inv.invoice_number, v_inv.status;
    END IF;
    IF v_inv.pricing_pending THEN
      RAISE EXCEPTION 'PRICING_INCOMPLETE';
    END IF;
    PERFORM public.check_period_open(v_inv.invoice_date);
  END LOOP;

  FOR v_inv IN
    SELECT *
    FROM public.invoices
    WHERE invoice_group_id = p_invoice_group_id
      AND deleted_at IS NULL
    ORDER BY invoice_number
  LOOP
    PERFORM public._post_invoice_impl_20260714(v_inv.id, NULL);
    v_posted_ids := array_append(v_posted_ids, v_inv.id);
    v_total_cents := v_total_cents + v_inv.total_amount_cents;
  END LOOP;

  INSERT INTO public.activity_feed (
    event_type, description, performed_by, related_entity_type, related_entity_id
  ) VALUES (
    'invoice_group_posted',
    'Posted ' || v_member_count || ' invoice(s) in group -- total $' ||
      (v_total_cents / 100.0)::numeric(12,2),
    p_performed_by, 'invoice', v_posted_ids[1]
  );

  v_result := jsonb_build_object(
    'posted_invoice_ids', to_jsonb(v_posted_ids),
    'invoice_group_id', p_invoice_group_id,
    'total_posted_cents', v_total_cents,
    'member_count', v_member_count
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM public.save_idempotency(p_idempotency_key, 'post_invoice_group', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

-- public.allocate_payment(uuid,bigint,text,text,text,date,text,jsonb,uuid,text,jsonb)
CREATE OR REPLACE FUNCTION public.allocate_payment(p_customer_id uuid, p_total_cents bigint, p_payment_method text, p_reference_number text DEFAULT NULL::text, p_check_number text DEFAULT NULL::text, p_payment_date date DEFAULT NULL::date, p_notes text DEFAULT NULL::text, p_allocations jsonb DEFAULT '[]'::jsonb, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_expected_open_invoices jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_cached_result jsonb;
  v_alloc jsonb;
  v_inv record;
  v_alloc_cents bigint;
  v_sum_allocated bigint := 0;
  v_set_id uuid;
  v_current_season integer;
  v_business_date date;
  v_prepay_cents bigint;
  v_result jsonb;
  v_allocation_count integer := 0;
  v_next_version integer;
  v_customer_name text;
  v_idem_request jsonb;
  v_idem_row record;
  v_idem_claim_count integer := 0;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH: p_performed_by does not match authenticated user';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_idem_request := jsonb_build_object(
      'customer_id', p_customer_id,
      'total_cents', p_total_cents,
      'payment_method', p_payment_method,
      'reference_number', p_reference_number,
      'check_number', p_check_number,
      'payment_date', p_payment_date,
      'notes', p_notes,
      'allocations', p_allocations,
      'performed_by', p_performed_by,
      'authenticated_actor', v_actor
    );

    -- Preserve check_idempotency()'s expiry behavior before claiming the key.
    DELETE FROM idempotency_keys WHERE expires_at < now();

    -- Atomic claim. A concurrent INSERT for this key blocks on the UNIQUE
    -- constraint. If its transaction commits, this INSERT takes the conflict
    -- path; if it rolls back, this INSERT succeeds and owns the claim.
    INSERT INTO idempotency_keys (idempotency_key, operation, result)
    VALUES (
      p_idempotency_key,
      'allocate_payment',
      jsonb_build_object(
        '_contract', 'allocate_payment_v1',
        '_date_intent_version', 1,
        'request', v_idem_request,
        'response', NULL
      )
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    GET DIAGNOSTICS v_idem_claim_count = ROW_COUNT;

    IF v_idem_claim_count = 0 THEN
      SELECT operation, result INTO v_idem_row
      FROM idempotency_keys
      WHERE idempotency_key = p_idempotency_key
        AND operation = 'allocate_payment';

      IF NOT FOUND THEN
        RAISE EXCEPTION 'IDEMPOTENCY_CLAIM_LOST: key % disappeared after conflict', p_idempotency_key;
      END IF;

      IF v_idem_row.operation IS DISTINCT FROM 'allocate_payment' THEN
        RAISE EXCEPTION 'IDEMPOTENCY_CROSS_OP_KEY_REUSE: idempotency_key % is already in use for operation %; cannot reuse it for operation %',
          p_idempotency_key, v_idem_row.operation, 'allocate_payment';
      END IF;

      IF v_idem_row.result->>'_contract' = 'allocate_payment_v1' THEN
        -- Old v1 entries eagerly evaluated the date default and cannot tell
        -- omission from an explicit date. Normalize only those older entries.
        -- New entries mark raw date intent, so explicit-to-omitted changes
        -- reject while unchanged omitted-date retries work across midnight.
        IF p_payment_date IS NULL
           AND NOT (v_idem_row.result ? '_date_intent_version') THEN
          v_idem_request := jsonb_set(v_idem_request, '{payment_date}',
            v_idem_row.result->'request'->'payment_date');
        END IF;
        IF v_idem_row.result->'request' IS DISTINCT FROM v_idem_request THEN
          RAISE EXCEPTION 'IDEMPOTENCY_ARGUMENT_MISMATCH: key % was already used for different allocate_payment arguments',
            p_idempotency_key;
        END IF;

        v_cached_result := v_idem_row.result->'response';
        IF v_cached_result IS NULL OR v_cached_result = 'null'::jsonb THEN
          RAISE EXCEPTION 'IDEMPOTENCY_RESULT_NOT_READY: key % has no committed allocate_payment result',
            p_idempotency_key;
        END IF;

        RETURN v_cached_result;
      END IF;

      -- Rows written before this migration contain the bare cached response
      -- and no request metadata. Keep their sequential replay behavior.
      IF v_idem_row.result IS NOT NULL THEN
        RETURN v_idem_row.result;
      END IF;

      RAISE EXCEPTION 'IDEMPOTENCY_RESULT_NOT_READY: legacy key % has no cached allocate_payment result',
        p_idempotency_key;
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep', 'office')
  ) THEN
    RAISE EXCEPTION 'Not authorized to allocate payments';
  END IF;

  IF p_total_cents <= 0 THEN RAISE EXCEPTION 'Payment amount must be positive'; END IF;

  -- Keep an omitted date as NULL in the request fingerprint. Resolve it only
  -- after replay so retries retain the original result across Chicago midnight.
  v_business_date := (now() AT TIME ZONE 'America/Chicago')::date;
  p_payment_date := COALESCE(p_payment_date, v_business_date);
  -- KI-95: a future-dated payment makes past-date AR aging unrebuildable; compare in Central business days.
  IF p_payment_date > v_business_date THEN
    RAISE EXCEPTION 'PAYMENT_DATE_IN_FUTURE: payment date % is after today (%) in Central time',
      p_payment_date, v_business_date USING ERRCODE = '22023';
  END IF;
  PERFORM check_period_open(p_payment_date);

  -- Stale invoice list (Mason, 2026-11-29): when the screen sends the open invoices it allocated against, they
  -- must still be exactly this customer's open invoices the caller may read, at those balances, or nothing is saved.
  IF p_expected_open_invoices IS NOT NULL THEN
  DECLARE
    v_stale_locked uuid[];
  BEGIN
    IF jsonb_typeof(p_expected_open_invoices) <> 'array' THEN
      RAISE EXCEPTION 'STALE_INVOICE_LIST_INVALID: the invoice list sent is not a list' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_expected_open_invoices) e
      WHERE jsonb_typeof(e) <> 'object'
         OR jsonb_typeof(e->'invoice_id') IS DISTINCT FROM 'string'
         OR jsonb_typeof(e->'balance_cents') IS DISTINCT FROM 'number'
    ) THEN
      RAISE EXCEPTION 'STALE_INVOICE_LIST_INVALID: each invoice sent needs an invoice_id and a balance_cents' USING ERRCODE = '22023';
    END IF;
    -- A separate statement, so no cast below meets a value that is not an id or a whole number of cents.
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_expected_open_invoices) e
      WHERE (e->>'invoice_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         OR (e->>'balance_cents') !~ '^[0-9]{1,18}$'
    ) THEN
      RAISE EXCEPTION 'STALE_INVOICE_LIST_INVALID: an invoice sent has an invalid id or balance' USING ERRCODE = '22023';
    END IF;
    IF (SELECT count(*) <> count(DISTINCT (e->>'invoice_id')::uuid) FROM jsonb_array_elements(p_expected_open_invoices) e) THEN
      RAISE EXCEPTION 'STALE_INVOICE_LIST_INVALID: an invoice is listed twice' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_allocations) a
       WHERE (a->>'amount_cents')::bigint > 0
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_expected_open_invoices) e
                          WHERE (e->>'invoice_id')::uuid = (a->>'invoice_id')::uuid)
    ) THEN
      RAISE EXCEPTION 'STALE_INVOICE_LIST_INVALID: an allocated invoice is not in the invoice list sent' USING ERRCODE = '22023';
    END IF;

    -- Lock the customer's open invoices, then compare in a later statement: in READ COMMITTED that statement reads
    -- everything committed before it, and a change to a locked invoice waits until this payment ends. An open invoice
    -- the lock did not take (it opened in between) counts as a change. One that becomes open after the comparison is
    -- ordered after this payment, which leaves it untouched. NO KEY UPDATE: balances and status wait, child rows do not.
    SELECT coalesce(array_agg(l.id), '{}') INTO v_stale_locked
      FROM (SELECT id FROM invoices
             WHERE customer_id = p_customer_id AND status IN ('posted', 'overdue') AND balance_cents > 0
               AND deleted_at IS NULL
             ORDER BY id
               FOR NO KEY UPDATE) l;

    -- The screen lists only what invoices_select lets the caller read (an admin all; a sales rep the invoices they
    -- created or sell), so the comparison mirrors that rule; the preflight pins it.
    IF EXISTS (
      SELECT 1
        FROM (SELECT id, balance_cents FROM invoices
               WHERE customer_id = p_customer_id AND status IN ('posted', 'overdue') AND balance_cents > 0
                 AND deleted_at IS NULL
                 AND (is_admin() OR public.is_office() OR created_by = v_actor OR salesman_id = v_actor)) cur
        FULL JOIN (SELECT (e->>'invoice_id')::uuid AS id, (e->>'balance_cents')::bigint AS balance_cents
                     FROM jsonb_array_elements(p_expected_open_invoices) e) sent
          ON sent.id = cur.id
       WHERE cur.id IS NULL OR sent.id IS NULL OR sent.balance_cents IS DISTINCT FROM cur.balance_cents
          OR cur.id <> ALL (v_stale_locked)
    ) THEN
      RAISE EXCEPTION 'STALE_INVOICE_LIST: this customer''s open invoices changed after the payment was allocated; nothing was saved';
    END IF;
  END;
  END IF;

  SELECT farm_name INTO v_customer_name FROM customers WHERE id = p_customer_id;

  -- Prepay still belongs to the current season, even for an explicit backdate.
  -- Advance that season at Chicago midnight on October 1, never at UTC midnight.
  v_current_season := CASE WHEN extract(month FROM v_business_date) >= 10
    THEN extract(year FROM v_business_date)::integer + 1
    ELSE extract(year FROM v_business_date)::integer END;

  SELECT COALESCE(MAX(version), 0) + 1 INTO v_next_version
  FROM allocation_sets WHERE entity_type = 'payment' AND entity_id = p_customer_id;

  INSERT INTO allocation_sets (
    entity_type, entity_id, version,
    customer_id, total_payment_cents, payment_method,
    reference_number, check_number, payment_date,
    notes, season, created_by
  ) VALUES (
    'payment', p_customer_id, v_next_version,
    p_customer_id, p_total_cents, p_payment_method,
    p_reference_number, p_check_number, p_payment_date,
    p_notes, v_current_season, v_actor
  ) RETURNING id INTO v_set_id;

  FOR v_alloc IN SELECT * FROM jsonb_array_elements(p_allocations)
  LOOP
    v_alloc_cents := (v_alloc->>'amount_cents')::bigint;
    IF v_alloc_cents <= 0 THEN CONTINUE; END IF;

    SELECT * INTO v_inv FROM invoices
    WHERE id = (v_alloc->>'invoice_id')::uuid
      AND customer_id = p_customer_id
      AND status IN ('posted', 'overdue')
      AND deleted_at IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invoice % not found or not eligible for payment', (v_alloc->>'invoice_id');
    END IF;

    IF v_alloc_cents > v_inv.balance_cents THEN
      -- round(), not numeric(12,2): an absurd amount must reach this message, not a numeric overflow.
      RAISE EXCEPTION 'Allocation ($%) exceeds balance ($%) on invoice %',
        round(v_alloc_cents / 100.0, 2), round(v_inv.balance_cents / 100.0, 2), v_inv.invoice_number;
    END IF;

    INSERT INTO invoice_line_allocations (
      allocation_set_id, invoice_id, amount_cents,
      bill_to_customer_id, split_percentage
    ) VALUES (
      v_set_id, v_inv.id, v_alloc_cents, p_customer_id, 100
    );

    UPDATE invoices SET
      paid_amount_cents = paid_amount_cents + v_alloc_cents,
      status = CASE
        -- CREDIT-APPLY: include credit_applied_cents in the →paid recompute
        WHEN (total_amount_cents - (paid_amount_cents + v_alloc_cents) - prepay_applied_cents - write_off_cents - credit_applied_cents) <= 0
        THEN 'paid'
        ELSE status
      END,
      updated_at = now()
    WHERE id = v_inv.id;

    v_sum_allocated := v_sum_allocated + v_alloc_cents;
    v_allocation_count := v_allocation_count + 1;
  END LOOP;

  IF v_sum_allocated > p_total_cents THEN
    RAISE EXCEPTION 'OVER_ALLOCATED: allocations total $% but payment is only $%',
      (v_sum_allocated / 100.0)::numeric(12,2), (p_total_cents / 100.0)::numeric(12,2);
  END IF;

  UPDATE allocation_sets SET
    total_allocated_cents = v_sum_allocated,
    updated_at = now()
  WHERE id = v_set_id;

  v_prepay_cents := p_total_cents - v_sum_allocated;
  IF v_prepay_cents > 0 THEN
    INSERT INTO prepay_credits (
      customer_id, season, original_amount_cents, balance_cents,
      source_type, source_reference, allocation_set_id, created_by
    ) VALUES (
      p_customer_id, v_current_season, v_prepay_cents, v_prepay_cents,
      'overpayment', 'From payment ' || COALESCE(p_reference_number, p_check_number, v_set_id::text),
      v_set_id,
      v_actor
    );
    UPDATE customers SET
      prepay_balance_cents = COALESCE(prepay_balance_cents, 0) + v_prepay_cents,
      updated_at = now()
    WHERE id = p_customer_id;
  END IF;

  INSERT INTO activity_feed (
    event_type, description, performed_by,
    related_entity_type, related_entity_id, customer_id
  ) VALUES (
    'payment_allocated',
    'Payment of $' || (p_total_cents / 100.0)::text || ' allocated (' || v_allocation_count || ' invoices)',
    v_actor, 'allocation_set', v_set_id, p_customer_id
  );

  INSERT INTO financial_audit_log (
    operation_type, entity_type, entity_id, actor_role,
    new_values, total_impact_cents, description
  ) VALUES (
    'payment_allocated', 'allocation_set', v_set_id,
    (SELECT role FROM profiles WHERE id = v_actor),
    jsonb_build_object(
      'customer_id', p_customer_id,
      'customer_name', v_customer_name,
      'payment_method', p_payment_method,
      'reference_number', p_reference_number,
      'total_cents', p_total_cents,
      'allocated_cents', v_sum_allocated,
      'prepay_cents', v_prepay_cents,
      'invoices_paid', v_allocation_count
    ),
    p_total_cents,
    'Payment $' || (p_total_cents / 100.0)::numeric(12,2) || ' from ' ||
    COALESCE(v_customer_name, 'customer') || ' via ' || p_payment_method ||
    CASE WHEN v_prepay_cents > 0 THEN ' ($' || (v_prepay_cents / 100.0)::numeric(12,2) || ' to prepay)' ELSE '' END
  );

  v_result := jsonb_build_object(
    'success', true,
    'allocation_set_id', v_set_id,
    'total_allocated_cents', v_sum_allocated,
    'prepay_created_cents', v_prepay_cents,
    'invoices_paid', v_allocation_count
  );

  IF p_idempotency_key IS NOT NULL THEN
    UPDATE idempotency_keys
    SET result = jsonb_build_object(
      '_contract', 'allocate_payment_v1',
      '_date_intent_version', 1,
      'request', v_idem_request,
      'response', v_result
    )
    WHERE idempotency_key = p_idempotency_key
      AND operation = 'allocate_payment';
  END IF;

  RETURN v_result;
END;
$function$;

-- public._apply_prepay_to_invoice_replay_impl_20261015(uuid,uuid,bigint,uuid,text)
CREATE OR REPLACE FUNCTION public._apply_prepay_to_invoice_replay_impl_20261015(p_prepay_credit_id uuid, p_invoice_id uuid, p_amount_cents bigint, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_credit    record;
  v_inv       record;
  v_app_id    uuid;
  v_actor     uuid;
  v_actor_role text;
  v_existing  jsonb;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;

  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  SELECT role INTO v_actor_role FROM profiles WHERE id = v_actor AND is_active = true;
  -- H1 fix: an inactive/absent profile yields NULL, and `NULL NOT IN (...)` is
  -- NOT TRUE, so the bare NOT IN would let a deactivated-but-authenticated user
  -- through. Guard the NULL explicitly.
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep', 'office') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only active admins and sales reps can apply prepayments';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'apply_prepay_to_invoice');
    IF v_existing IS NOT NULL THEN
      RETURN (v_existing->>'application_id')::uuid;
    END IF;
  END IF;

  SELECT * INTO v_credit FROM prepay_credits WHERE id = p_prepay_credit_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Prepay credit not found'; END IF;

  SELECT * INTO v_inv FROM invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found'; END IF;

  IF v_credit.customer_id IS DISTINCT FROM v_inv.customer_id THEN
    RAISE EXCEPTION 'CUSTOMER_MISMATCH: prepay credit % (customer %) cannot be applied to invoice % (customer %)',
      p_prepay_credit_id, v_credit.customer_id, p_invoice_id, v_inv.customer_id;
  END IF;

  IF v_inv.status NOT IN ('posted', 'overdue') THEN
    RAISE EXCEPTION 'Can only apply prepay to posted/overdue invoices (current status: %)', v_inv.status;
  END IF;

  PERFORM check_period_open((now() AT TIME ZONE 'America/Chicago')::date);

  IF p_amount_cents <= 0 THEN RAISE EXCEPTION 'Application amount must be positive'; END IF;

  IF p_amount_cents > v_credit.balance_cents THEN
    RAISE EXCEPTION 'Amount exceeds prepay balance ($%)', (v_credit.balance_cents / 100.0)::numeric(12,2);
  END IF;

  IF p_amount_cents > v_inv.balance_cents THEN
    RAISE EXCEPTION 'Amount exceeds invoice balance ($%)', (v_inv.balance_cents / 100.0)::numeric(12,2);
  END IF;

  INSERT INTO prepay_applications (prepay_credit_id, invoice_id, applied_amount_cents)
  VALUES (p_prepay_credit_id, p_invoice_id, p_amount_cents)
  RETURNING id INTO v_app_id;

  UPDATE customers SET
    prepay_balance_cents = GREATEST(COALESCE(prepay_balance_cents, 0) - p_amount_cents, 0),
    updated_at = now()
  WHERE id = v_inv.customer_id;

  UPDATE invoices SET
    prepay_applied_cents = prepay_applied_cents + p_amount_cents,
    status = CASE
      -- CREDIT-APPLY: include credit_applied_cents in the →paid recompute
      WHEN (total_amount_cents - (paid_amount_cents + prepay_applied_cents + p_amount_cents) - write_off_cents - credit_applied_cents) <= 0
      THEN 'paid' ELSE status END,
    updated_at = now()
  WHERE id = p_invoice_id;

  INSERT INTO financial_audit_log (
    operation_type, entity_type, entity_id, actor_role,
    new_values, total_impact_cents, description
  ) VALUES (
    'prepay_applied', 'prepay', v_app_id, v_actor_role,
    jsonb_build_object(
      'prepay_credit_id', p_prepay_credit_id,
      'invoice_id', p_invoice_id,
      'invoice_number', v_inv.invoice_number,
      'amount_cents', p_amount_cents,
      'remaining_credit', v_credit.balance_cents - p_amount_cents
    ),
    p_amount_cents,
    'Applied $' || (p_amount_cents / 100.0)::numeric(12,2) || ' prepay to ' || v_inv.invoice_number
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(
      p_idempotency_key,
      'apply_prepay_to_invoice',
      jsonb_build_object('application_id', v_app_id)
    );
  END IF;

  RETURN v_app_id;
END;
$function$;

-- public.batch_apply_prepayments(jsonb,uuid,text)
CREATE OR REPLACE FUNCTION public.batch_apply_prepayments(p_allocations jsonb, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: batch_apply_prepayments requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- Same codes and strictness as the renamed body: the caller must name itself (NULL refused).
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH' USING ERRCODE = '42501';
  END IF;
  -- Same check, code and message as the renamed body, made before the receipt is read.
  IF NOT public.is_billing_staff() THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  -- p_allocations is fingerprinted as sent: a reordered allocation list is a different request.
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor,
    'allocations', p_allocations
  ));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'batch_apply_prepayments', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  IF v_replay IS NOT NULL THEN
    -- Exact actor + intent match: the stored receipt is exactly what the body returned.
    RETURN v_replay -> 'result';
  END IF;
  -- Its body applies each allocation through apply_prepay_to_invoice with no key; mark this
  -- transaction so that wrapper accepts those (and only those) keyless calls.
  PERFORM set_config('crx.batch_apply_prepayments_internal', '1', true);
  v_result := public._batch_apply_prepayments_replay_impl_20261015(p_allocations, p_performed_by, p_idempotency_key);
  PERFORM set_config('crx.batch_apply_prepayments_internal', '', true);
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'batch_apply_prepayments', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

-- public._batch_apply_prepayments_replay_impl_20261015(jsonb,uuid,text)
CREATE OR REPLACE FUNCTION public._batch_apply_prepayments_replay_impl_20261015(p_allocations jsonb, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED'
      USING ERRCODE = '42501';
  END IF;

  -- The caller must name itself, and may not name anyone else. NULL is
  -- rejected too: the guard this restores was
  -- `p_performed_by IS DISTINCT FROM auth.uid()`, which fails closed on NULL,
  -- and accepting NULL would let a call through with no actor identity at all.
  IF p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH'
      USING ERRCODE = '42501';
  END IF;

  -- Retained here deliberately: _batch_apply_prepayments_impl has no
  -- authorization of its own.
  IF NOT public.is_billing_staff() THEN
    RAISE EXCEPTION 'Admin access required'
      USING ERRCODE = '42501';
  END IF;

  -- Forward the canonical authenticated actor, not the caller-supplied value.
  -- They are provably equal by the check above; passing v_actor means the impl
  -- can never receive an unvalidated identity even if this guard is later
  -- loosened.
  RETURN public._batch_apply_prepayments_impl(
    p_allocations, v_actor, p_idempotency_key
  );
END;
$function$;

-- public._create_prepay_check_splits_replay_impl_20261015(uuid,text,jsonb,uuid,text,bigint)
CREATE OR REPLACE FUNCTION public._create_prepay_check_splits_replay_impl_20261015(p_customer_id uuid, p_reference_number text, p_splits jsonb, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text, p_expected_total_cents bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor         uuid;
  v_actor_role    text;
  v_split         jsonb;
  v_total_cents   bigint := 0;
  v_credit_id     uuid;
  v_credit_ids    uuid[] := '{}';
  v_label         text;
  v_amount_cents  bigint;
  v_season        integer;
  v_result        jsonb;
  v_existing      jsonb;
  v_declared_split_total bigint;
  v_expected_total_cents bigint;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  -- Codex P1 fix (2026-05-16): include is_active = true so deactivated admins
  -- with still-valid JWTs cannot create prepay credits.
  SELECT role INTO v_actor_role FROM profiles WHERE id = v_actor AND is_active = true;
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'office') THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: only active admins can create prepay credits';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'create_prepay_check_splits');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  IF p_splits IS NULL OR jsonb_typeof(p_splits) <> 'array' OR jsonb_array_length(p_splits) = 0 THEN
    RAISE EXCEPTION 'INVALID_SPLITS: at least one split is required';
  END IF;
  SELECT COALESCE(SUM(NULLIF(split->>'amount_cents', '')::bigint), 0)
    INTO v_declared_split_total
    FROM jsonb_array_elements(p_splits) split;

  -- A missing value identifies a pre-deploy/stale client. Its historical contract
  -- declared the check total only through the splits themselves, so preserve that
  -- behavior during rollout. New clients send the independent expected total.
  v_expected_total_cents := COALESCE(p_expected_total_cents, v_declared_split_total);
  IF v_expected_total_cents <= 0 THEN
    RAISE EXCEPTION 'INVALID_CHECK_TOTAL: expected check total must be positive';
  END IF;

  IF v_declared_split_total IS DISTINCT FROM v_expected_total_cents THEN
    RAISE EXCEPTION 'PREPAY_SPLIT_TOTAL_MISMATCH: split total % must equal check total %',
      v_declared_split_total, v_expected_total_cents
      USING ERRCODE = 'P0001';
  END IF;

  v_season := current_season();

  FOR v_split IN SELECT * FROM jsonb_array_elements(p_splits)
  LOOP
    v_label        := NULLIF(v_split->>'label', '');
    v_amount_cents := (v_split->>'amount_cents')::bigint;

    IF v_amount_cents IS NULL OR v_amount_cents <= 0 THEN
      RAISE EXCEPTION 'INVALID_AMOUNT: each split amount must be positive (got %)', v_amount_cents;
    END IF;

    INSERT INTO prepay_credits (
      customer_id, season, original_amount_cents, balance_cents,
      payment_method, reference_number, notes, created_by,
      source_type, source_reference, bucket_label
    ) VALUES (
      p_customer_id, v_season, v_amount_cents, v_amount_cents,
      'check', p_reference_number,
      'Check #' || p_reference_number || COALESCE(' — ' || v_label, ''),
      v_actor, 'check', p_reference_number, v_label
    )
    RETURNING id INTO v_credit_id;

    v_credit_ids  := v_credit_ids || v_credit_id;
    v_total_cents := v_total_cents + v_amount_cents;
  END LOOP;

  UPDATE customers
     SET prepay_balance_cents = COALESCE(prepay_balance_cents, 0) + v_total_cents,
         updated_at = now()
   WHERE id = p_customer_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CUSTOMER_NOT_FOUND: %', p_customer_id;
  END IF;

  INSERT INTO financial_audit_log (
    operation_type, entity_type, entity_id, actor_role,
    new_values, total_impact_cents, description
  ) VALUES (
    'prepay_credit_created', 'prepay_credit', p_customer_id,
    v_actor_role,
    jsonb_build_object(
      'reference_number', p_reference_number,
      'split_count', jsonb_array_length(p_splits),
      'credit_ids', to_jsonb(v_credit_ids),
      'total_cents', v_total_cents
    ),
    v_total_cents,
    'Check #' || p_reference_number || ' split into ' ||
      jsonb_array_length(p_splits) || ' bucket(s) — $' ||
      (v_total_cents / 100.0)::numeric(12,2)
  );

  v_result := jsonb_build_object(
    'success', true,
    'credit_ids', to_jsonb(v_credit_ids),
    'total_cents', v_total_cents,
    'split_count', jsonb_array_length(p_splits)
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'create_prepay_check_splits', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

-- public.get_ar_aging(date)
CREATE OR REPLACE FUNCTION public.get_ar_aging(p_as_of_date date DEFAULT ((now() AT TIME ZONE 'America/Chicago'::text))::date)
 RETURNS TABLE(customer_id uuid, farm_name text, current_amount numeric, days_30 numeric, days_60 numeric, days_90 numeric, over_90 numeric, total_outstanding numeric, prepay_balance_cents bigint, open_credit_cents bigint, unavailable_reason text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_customer_id uuid;
  v_code text;
  v_posted bigint;
  v_unavailable_ids uuid[] := ARRAY[]::uuid[];
  v_unavailable_codes text[] := ARRAY[]::text[];
BEGIN
  PERFORM public.require_billing_staff();
  IF p_as_of_date IS NULL THEN
    RAISE EXCEPTION 'INVALID_HISTORICAL_REPORT_INPUT';
  END IF;

  FOR v_customer_id IN
    SELECT DISTINCT i.customer_id
      FROM public.invoices i
     WHERE i.invoice_date <= p_as_of_date
  LOOP
    BEGIN
      -- Reads the posting state of every invoice the report reads for this customer, here, so an
      -- unreadable posting history flags only this customer instead of failing the report.
      SELECT count(*) FILTER (WHERE public.statement_invoice_was_posted_as_of(i.id, i.posted_at, p_as_of_date))
        INTO v_posted
        FROM public.invoices i
       WHERE i.customer_id = v_customer_id
         AND i.invoice_date <= p_as_of_date;
      IF v_posted > 0 THEN
        PERFORM public.assert_customer_balance_reconstructable_as_of(v_customer_id, p_as_of_date);
      END IF;
    EXCEPTION WHEN raise_exception THEN
      v_code := split_part(SQLERRM, ':', 1);
      -- Only the four reconstruction refusals become a flag; any other error still fails the report.
      IF v_code NOT IN ('HISTORICAL_VOID_RECONSTRUCTION_UNAVAILABLE',
                        'HISTORICAL_UNPOST_RECONSTRUCTION_UNAVAILABLE',
                        'HISTORICAL_BALANCE_RECONSTRUCTION_UNAVAILABLE',
                        'HISTORICAL_POSTING_RECONSTRUCTION_UNAVAILABLE') THEN
        RAISE;
      END IF;
      v_unavailable_ids := v_unavailable_ids || v_customer_id;
      v_unavailable_codes := v_unavailable_codes || v_code;
    END;
  END LOOP;

  RETURN QUERY
  WITH eligible_invoices AS (
    SELECT
      i.id,
      i.customer_id,
      COALESCE(i.due_date, i.invoice_date)::date AS aging_date,
      (
        i.balance_cents
        + i.credit_applied_cents
        - credit_at_cutoff.applied_cents
      )::bigint AS statement_balance_cents
    FROM public.invoices i
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(cma.amount_cents), 0)::bigint AS applied_cents
        FROM public.credit_memo_applications cma
       WHERE cma.target_invoice_id = i.id
         AND (cma.applied_at AT TIME ZONE 'America/Chicago')::date <= p_as_of_date
         AND (
           cma.reversed_at IS NULL
           OR (cma.reversed_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date
         )
    ) credit_at_cutoff
    WHERE i.invoice_type <> 'credit_memo'
      AND i.invoice_date <= p_as_of_date
      -- CASE fixes the order (a plain AND has none): the helper reads only invoices the loop
      -- already read, never one dated after the cutoff or a flagged customer's.
      AND CASE WHEN i.invoice_date > p_as_of_date OR i.customer_id = ANY (v_unavailable_ids) THEN false
               ELSE public.statement_invoice_was_posted_as_of(i.id, i.posted_at, p_as_of_date) END
      AND (i.voided_at IS NULL OR (i.voided_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      AND (i.deleted_at IS NULL OR (i.deleted_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      AND i.customer_id <> ALL (v_unavailable_ids)
  ),
  open_credits AS (
    SELECT
      ci.customer_id,
      COALESCE(sum(
        greatest(
          -ci.total_amount_cents - COALESCE((
            SELECT sum(cma.amount_cents)
              FROM public.credit_memo_applications cma
             WHERE cma.credit_memo_id = ci.id
               AND (cma.applied_at AT TIME ZONE 'America/Chicago')::date <= p_as_of_date
               AND (
                 cma.reversed_at IS NULL
                 OR (cma.reversed_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date
               )
          ), 0),
          0::bigint
        )
      ), 0)::bigint AS credit_cents
    FROM public.invoices ci
    WHERE ci.invoice_type = 'credit_memo'
      AND ci.invoice_date <= p_as_of_date
      AND CASE WHEN ci.invoice_date > p_as_of_date OR ci.customer_id = ANY (v_unavailable_ids) THEN false
               ELSE public.statement_invoice_was_posted_as_of(ci.id, ci.posted_at, p_as_of_date) END
      AND (ci.voided_at IS NULL OR (ci.voided_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      AND (ci.deleted_at IS NULL OR (ci.deleted_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
    GROUP BY ci.customer_id
  )
  SELECT
    c.id,
    c.farm_name,
    (COALESCE(sum(CASE WHEN p_as_of_date - ei.aging_date <= 29 THEN ei.statement_balance_cents ELSE 0 END), 0)::numeric / 100.0),
    (COALESCE(sum(CASE WHEN p_as_of_date - ei.aging_date BETWEEN 30 AND 59 THEN ei.statement_balance_cents ELSE 0 END), 0)::numeric / 100.0),
    (COALESCE(sum(CASE WHEN p_as_of_date - ei.aging_date BETWEEN 60 AND 89 THEN ei.statement_balance_cents ELSE 0 END), 0)::numeric / 100.0),
    (COALESCE(sum(CASE WHEN p_as_of_date - ei.aging_date BETWEEN 90 AND 119 THEN ei.statement_balance_cents ELSE 0 END), 0)::numeric / 100.0),
    (COALESCE(sum(CASE WHEN p_as_of_date - ei.aging_date >= 120 THEN ei.statement_balance_cents ELSE 0 END), 0)::numeric / 100.0),
    (COALESCE(sum(ei.statement_balance_cents), 0)::numeric / 100.0),
    c.prepay_balance_cents,
    COALESCE(oc.credit_cents, 0)::bigint,
    NULL::text
  FROM public.customers c
  JOIN eligible_invoices ei
    ON ei.customer_id = c.id
   AND ei.statement_balance_cents > 0
  LEFT JOIN open_credits oc ON oc.customer_id = c.id
  GROUP BY c.id, c.farm_name, c.prepay_balance_cents, oc.credit_cents
  HAVING sum(ei.statement_balance_cents) > 0
  ORDER BY sum(ei.statement_balance_cents) DESC;

  -- Customers whose balance cannot be rebuilt as of this date: listed, with no amounts.
  RETURN QUERY
  SELECT
    c.id, c.farm_name,
    NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric,
    NULL::bigint, NULL::bigint,
    u.code
  FROM unnest(v_unavailable_ids, v_unavailable_codes) AS u(id, code)
  JOIN public.customers c ON c.id = u.id
  ORDER BY c.farm_name, c.id;
END;
$function$;

-- public.get_customer_transaction_review(uuid,date,date)
CREATE OR REPLACE FUNCTION public.get_customer_transaction_review(p_customer_id uuid, p_start_date date, p_end_date date)
 RETURNS TABLE(transaction_date date, transaction_type text, reference_number text, description text, debit_cents bigint, credit_cents bigint, running_balance_cents bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM public.require_billing_staff();
  RETURN QUERY
  WITH all_transactions AS (
    SELECT i.invoice_date AS tx_date,
           'Invoice' AS tx_type,
           i.invoice_number AS ref_num,
           CASE i.invoice_type
             WHEN 'chemical_sale' THEN 'Chemical Sale'
             WHEN 'field_application' THEN 'Field Application'
             WHEN 'misc_charge' THEN 'Misc Charge'
             ELSE COALESCE(i.invoice_type, 'Invoice')
           END AS descr,
           i.total_amount_cents AS debit,
           0::bigint AS credit,
           i.id AS source_row_id
      FROM public.invoices i
     WHERE i.customer_id = p_customer_id
       AND i.status IN ('posted', 'paid', 'overdue')
       AND i.deleted_at IS NULL
       AND i.invoice_date BETWEEN p_start_date AND p_end_date

    UNION ALL

    SELECT als.payment_date,
           'Payment',
           COALESCE(als.reference_number, als.check_number, 'PMT-' || LEFT(als.id::text, 8)),
           COALESCE(als.payment_method, 'Payment') ||
             CASE WHEN als.check_number IS NOT NULL THEN ' #' || als.check_number ELSE '' END ||
             COALESCE(' — ' || als.notes, ''),
           0::bigint,
           ila.amount_cents,
           ila.id
      FROM public.allocation_sets als
      JOIN public.invoice_line_allocations ila ON ila.allocation_set_id = als.id
     WHERE als.customer_id = p_customer_id
       AND als.entity_type = 'payment'
       AND als.is_active = true
       AND als.payment_date BETWEEN p_start_date AND p_end_date

    UNION ALL

    SELECT pa.applied_at::date,
           'Prepay Applied',
           'PP-' || LEFT(pa.id::text, 8),
           'Prepay credit applied',
           0::bigint,
           pa.applied_amount_cents,
           pa.id
      FROM public.prepay_applications pa
      JOIN public.invoices i ON i.id = pa.invoice_id
     WHERE i.customer_id = p_customer_id
       AND i.deleted_at IS NULL
       AND pa.applied_at::date BETWEEN p_start_date AND p_end_date

    UNION ALL

    SELECT w.created_at::date,
           'Write-Off',
           'WO-' || LEFT(w.id::text, 8),
           COALESCE(w.reason, 'Write-off'),
           0::bigint,
           w.amount_cents,
           w.id
      FROM public.write_offs w
     WHERE w.customer_id = p_customer_id
       AND w.reversed_at IS NULL
       AND w.created_at::date BETWEEN p_start_date AND p_end_date
  )
  SELECT t.tx_date,
         t.tx_type,
         t.ref_num,
         t.descr,
         t.debit,
         t.credit,
         (SUM(t.debit - t.credit) OVER (
           ORDER BY t.tx_date, t.tx_type, t.ref_num, t.source_row_id
           ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
         ))::bigint
    FROM all_transactions t
   ORDER BY t.tx_date, t.tx_type, t.ref_num, t.source_row_id;
END;
$function$;

-- public.get_detailed_statement_data(uuid,date,text)
CREATE OR REPLACE FUNCTION public.get_detailed_statement_data(p_customer_id uuid, p_as_of_date date, p_mode text DEFAULT 'summary'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_customer RECORD;
  v_aging jsonb;
  v_balance bigint := 0;
  v_open_credit_cents bigint := 0;
  v_inv RECORD;
  v_items jsonb;
  v_shares jsonb;
  v_finance_cents bigint;
  v_txn_list jsonb := '[]'::jsonb;
  v_days_aged integer;
  v_description text;
  v_grower_names text[];
BEGIN
  PERFORM public.require_billing_staff();
  SELECT * INTO v_customer FROM customers WHERE id = p_customer_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer not found: %', p_customer_id;
  END IF;

  -- Generic void_invoice deliberately zeroes the mutable money columns. Its
  -- audit snapshot is not a complete event ledger for every possible change
  -- between the cutoff and the void, so emitting a guessed historical balance
  -- would be unsafe. Credit-memo unapply is different: it preserves the memo's
  -- face amount and reverses applications in the immutable application ledger.
  IF EXISTS (
    SELECT 1
    FROM invoices i
    WHERE i.customer_id = p_customer_id
      AND public.statement_invoice_was_posted_as_of(i.id, i.posted_at, p_as_of_date)
      AND i.invoice_date <= p_as_of_date
      AND (i.voided_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date
      AND EXISTS (
        SELECT 1
        FROM financial_audit_log fal
        WHERE fal.entity_type = 'invoice'
          AND fal.entity_id = i.id
          AND fal.operation_type = 'invoice_voided'
      )
  ) THEN
    RAISE EXCEPTION 'HISTORICAL_VOID_RECONSTRUCTION_UNAVAILABLE: a later generic invoice void prevents a trustworthy statement at this cutoff';
  END IF;

  -- An invoice unposted after the cutoff becomes editable again.  The audit
  -- ledger records its posting interval but not every subsequent header or
  -- line-item edit, so today's mutable row cannot prove its former contents.
  IF EXISTS (
    SELECT 1
    FROM invoices i
    WHERE i.customer_id = p_customer_id
      AND public.statement_invoice_was_posted_as_of(i.id, i.posted_at, p_as_of_date)
      AND i.invoice_date <= p_as_of_date
      AND EXISTS (
        SELECT 1
        FROM financial_audit_log fal
        WHERE fal.entity_type = 'invoice'
          AND fal.entity_id = i.id
          AND fal.operation_type = 'invoice_unposted'
          AND (fal.created_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date
      )
  ) THEN
    RAISE EXCEPTION 'HISTORICAL_UNPOST_RECONSTRUCTION_UNAVAILABLE: a later invoice unpost prevents a trustworthy statement at this cutoff';
  END IF;

  IF public.statement_customer_has_later_balance_activity(p_customer_id, p_as_of_date) THEN
    RAISE EXCEPTION 'HISTORICAL_BALANCE_RECONSTRUCTION_UNAVAILABLE: later payment, prepay, or write-off activity prevents a trustworthy statement at this cutoff';
  END IF;

  -- The generated balance contains today's credit_applied_cents. Replace that
  -- one lever with applications active at the cutoff so a later application or
  -- reversal changes neither side of a regenerated historical statement.
  FOR v_inv IN
    SELECT i.*,
      (
        i.balance_cents
        + i.credit_applied_cents
        - credit_at_cutoff.applied_cents
      )::bigint AS statement_balance_cents
    FROM invoices i
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(cma.amount_cents), 0)::bigint AS applied_cents
      FROM credit_memo_applications cma
      WHERE cma.target_invoice_id = i.id
        AND (cma.applied_at AT TIME ZONE 'America/Chicago')::date <= p_as_of_date
        AND (cma.reversed_at IS NULL OR (cma.reversed_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
    ) credit_at_cutoff
    WHERE i.customer_id = p_customer_id
      AND i.invoice_type <> 'credit_memo'
      AND public.statement_invoice_was_posted_as_of(i.id, i.posted_at, p_as_of_date)
      AND (i.voided_at IS NULL OR (i.voided_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      AND (i.deleted_at IS NULL OR (i.deleted_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      AND i.invoice_date <= p_as_of_date
      AND (
        i.balance_cents
        + i.credit_applied_cents
        - credit_at_cutoff.applied_cents
      ) > 0
    ORDER BY i.invoice_date, i.invoice_number
  LOOP
    v_balance := v_balance + v_inv.statement_balance_cents;
    v_days_aged := p_as_of_date - v_inv.invoice_date;

    IF v_inv.invoice_type = 'field_application' AND v_inv.crop_type IS NOT NULL THEN
      v_description := COALESCE(v_inv.crop_type, '')
        || ' - ' || COALESCE(v_inv.total_acres::text, '')
        || ' - ' || COALESCE(array_to_string(v_inv.field_names, ', '), '');
    ELSIF v_inv.invoice_type = 'chemical_sale' THEN
      v_description := 'Chemical Sale: ' || COALESCE(v_inv.header_notes, '');
    ELSE
      v_description := COALESCE(v_inv.header_notes, v_inv.invoice_type);
    END IF;

    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'customer_name', s.customer_name,
          'split_percentage', s.split_percentage,
          'acres', s.acres,
          'amount_cents', s.amount_cents,
          'is_primary', s.is_primary,
          'price_per_acre_cents', CASE
            WHEN s.customer_id = p_customer_id THEN s.price_per_acre_cents
            ELSE NULL
          END,
          'pricing_note', CASE
            WHEN s.customer_id = p_customer_id THEN s.pricing_note
            ELSE NULL
          END
        ) ORDER BY s.sort_order
      ),
      '[]'::jsonb
    )
    INTO v_shares
    FROM invoice_shares s
    WHERE s.invoice_id = v_inv.id;

    SELECT array_agg(s.customer_name ORDER BY s.sort_order)
    INTO v_grower_names
    FROM invoice_shares s
    WHERE s.invoice_id = v_inv.id;

    v_items := '[]'::jsonb;
    IF p_mode = 'detailed' THEN
      SELECT COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'product_name', ii.description,
            'epa_registration', ii.epa_registration,
            'rate_per_acre', ii.rate_per_acre,
            'rate_unit', ii.rate_unit,
            'total_applied', ii.total_applied,
            'total_applied_unit', ii.total_applied_unit,
            'total_applied_gl_lb', ii.total_applied_gl_lb,
            'gl_lb_unit', ii.gl_lb_unit,
            'unit_price_cents', ii.unit_price_cents,
            'total_cost_cents', ii.extended_cents,
            'is_application_fee', COALESCE(ii.is_application_fee, false),
            'quantity', ii.quantity,
            'unit_size', ii.unit_size,
            'product_form', ii.product_form
          ) ORDER BY ii.sort_order
        ),
        '[]'::jsonb
      )
      INTO v_items
      FROM invoice_items ii
      WHERE ii.invoice_id = v_inv.id;
    END IF;

    SELECT COALESCE(sum(fc.amount_cents), 0)
    INTO v_finance_cents
    FROM finance_charges fc
    WHERE fc.invoice_id = v_inv.id;

    v_txn_list := v_txn_list || jsonb_build_object(
      'invoice_number', v_inv.invoice_number,
      'invoice_date', v_inv.invoice_date,
      'due_date', v_inv.due_date,
      'invoice_type', v_inv.invoice_type,
      'status', v_inv.status,
      'days_aged', v_days_aged,
      'description', v_description,
      'crop_type', v_inv.crop_type,
      'field_names', v_inv.field_names,
      'total_acres', v_inv.total_acres,
      'grower_names', v_grower_names,
      'total_amount_cents', v_inv.total_amount_cents,
      'paid_amount_cents', v_inv.paid_amount_cents,
      'prepay_applied_cents', v_inv.prepay_applied_cents,
      'balance_cents', v_inv.statement_balance_cents,
      'items', v_items,
      'shares', v_shares,
      'finance_charge_cents', v_finance_cents,
      'net_due_cents', v_inv.statement_balance_cents,
      'price_per_acre', CASE
        WHEN v_inv.total_acres > 0 THEN
          round(v_inv.total_amount_cents / 100.0 / v_inv.total_acres, 2)
        ELSE NULL
      END
    );
  END LOOP;

  WITH statement_invoices AS (
    SELECT i.*,
      (
        i.balance_cents
        + i.credit_applied_cents
        - credit_at_cutoff.applied_cents
      )::bigint AS statement_balance_cents
    FROM invoices i
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(cma.amount_cents), 0)::bigint AS applied_cents
      FROM credit_memo_applications cma
      WHERE cma.target_invoice_id = i.id
        AND (cma.applied_at AT TIME ZONE 'America/Chicago')::date <= p_as_of_date
        AND (cma.reversed_at IS NULL OR (cma.reversed_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
    ) credit_at_cutoff
    WHERE i.customer_id = p_customer_id
      AND i.invoice_type <> 'credit_memo'
      AND public.statement_invoice_was_posted_as_of(i.id, i.posted_at, p_as_of_date)
      AND (i.voided_at IS NULL OR (i.voided_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      AND (i.deleted_at IS NULL OR (i.deleted_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      AND i.invoice_date <= p_as_of_date
  )
  SELECT jsonb_build_object(
    'current_cents', COALESCE(sum(CASE WHEN p_as_of_date - COALESCE(i.due_date, i.invoice_date) <= 29 THEN i.statement_balance_cents ELSE 0 END), 0),
    'days_30_cents', COALESCE(sum(CASE WHEN p_as_of_date - COALESCE(i.due_date, i.invoice_date) BETWEEN 30 AND 59 THEN i.statement_balance_cents ELSE 0 END), 0),
    'days_60_cents', COALESCE(sum(CASE WHEN p_as_of_date - COALESCE(i.due_date, i.invoice_date) BETWEEN 60 AND 89 THEN i.statement_balance_cents ELSE 0 END), 0),
    'days_90_cents', COALESCE(sum(CASE WHEN p_as_of_date - COALESCE(i.due_date, i.invoice_date) BETWEEN 90 AND 119 THEN i.statement_balance_cents ELSE 0 END), 0),
    'over_120_cents', COALESCE(sum(CASE WHEN p_as_of_date - COALESCE(i.due_date, i.invoice_date) >= 120 THEN i.statement_balance_cents ELSE 0 END), 0)
  )
  INTO v_aging
  FROM statement_invoices i
  WHERE i.statement_balance_cents > 0;

  -- `balance_cents` is the memo's *current* generated balance.  A statement
  -- regenerated for an earlier date must instead replay the immutable credit
  -- application ledger as it stood on that date: applications made later do
  -- not reduce the historical credit, while an application reversed later was
  -- still consuming credit at the cutoff.
  SELECT COALESCE(SUM(
    GREATEST(-ci.total_amount_cents - COALESCE((
      SELECT SUM(cma.amount_cents)
      FROM credit_memo_applications cma
      WHERE cma.credit_memo_id = ci.id
        AND (cma.applied_at AT TIME ZONE 'America/Chicago')::date <= p_as_of_date
        AND (cma.reversed_at IS NULL OR (cma.reversed_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
    ), 0), 0::bigint)
  ), 0)::bigint
  INTO v_open_credit_cents
  FROM invoices ci
  WHERE ci.customer_id = p_customer_id
    AND ci.invoice_type = 'credit_memo'
    AND public.statement_invoice_was_posted_as_of(ci.id, ci.posted_at, p_as_of_date)
    AND (ci.voided_at IS NULL OR (ci.voided_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
    AND (ci.deleted_at IS NULL OR (ci.deleted_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
    AND ci.invoice_date <= p_as_of_date;

  RETURN jsonb_build_object(
    'customer', jsonb_build_object(
      'id', v_customer.id,
      'farm_name', v_customer.farm_name,
      'contact_name', v_customer.contact_name,
      'account_number', v_customer.account_number,
      'email', v_customer.email,
      'phone', v_customer.phone,
      'billing_address', v_customer.billing_address,
      'city', v_customer.city,
      'state', v_customer.state,
      'zip', v_customer.zip,
      'payment_terms', v_customer.payment_terms
    ),
    'transactions', v_txn_list,
    'aging', v_aging,
    'outstanding_balance_cents', v_balance,
    'open_credit_cents', v_open_credit_cents,
    'net_account_position_cents', v_balance - v_open_credit_cents,
    'as_of_date', p_as_of_date,
    'mode', p_mode
  );
END;
$function$;

-- public.get_customer_statement(uuid,date,date)
CREATE OR REPLACE FUNCTION public.get_customer_statement(p_customer_id uuid, p_start_date date DEFAULT ((((now() AT TIME ZONE 'America/Chicago'::text))::date - '90 days'::interval))::date, p_end_date date DEFAULT ((now() AT TIME ZONE 'America/Chicago'::text))::date)
 RETURNS TABLE(transaction_date date, transaction_type text, reference_number text, description text, amount_cents bigint, running_balance bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_actor_role text;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;

  SELECT role
    INTO v_actor_role
    FROM public.profiles
   WHERE id = v_actor
     AND is_active = true;

  -- Reps read ANY customer's statement (Mason, 2026-10-13); the assigned-rep
  -- check is removed by 20261013220000.
  IF v_actor_role IS DISTINCT FROM 'sales_rep'
     AND v_actor_role IS DISTINCT FROM 'admin'
     AND v_actor_role IS DISTINCT FROM 'office' THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  RETURN QUERY
  SELECT *
    FROM public._get_customer_statement_scoped_impl(
      p_customer_id,
      p_start_date,
      p_end_date
    );
END;
$function$;

-- public._get_customer_statement_scoped_impl(uuid,date,date)
CREATE OR REPLACE FUNCTION public._get_customer_statement_scoped_impl(p_customer_id uuid, p_start_date date DEFAULT ((((now() AT TIME ZONE 'America/Chicago'::text))::date - '90 days'::interval))::date, p_end_date date DEFAULT ((now() AT TIME ZONE 'America/Chicago'::text))::date)
 RETURNS TABLE(transaction_date date, transaction_type text, reference_number text, description text, amount_cents bigint, running_balance bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM public.profiles
     WHERE id = auth.uid()
       AND is_active = true
       AND role IN ('admin', 'sales_rep', 'office')
  ) THEN
    RAISE EXCEPTION 'Access denied: admin or sales_rep role required';
  END IF;

  IF p_start_date > p_end_date THEN
    RAISE EXCEPTION 'INVALID_STATEMENT_DATE_RANGE';
  END IF;

  RETURN QUERY
  WITH all_txns AS (
    SELECT
      i.invoice_date::date AS txn_date,
      CASE WHEN i.invoice_type = 'credit_memo' THEN 'credit' ELSE 'invoice' END AS txn_type,
      i.invoice_number AS ref_num,
      CASE WHEN i.invoice_type = 'credit_memo'
           THEN 'Credit Memo ' || i.invoice_number
           ELSE 'Invoice ' || i.invoice_number END AS descr,
      i.total_amount_cents AS amt,
      10 AS source_rank,
      i.id AS sort_id
    FROM public.invoices i
    WHERE i.customer_id = p_customer_id
      AND i.status IN ('posted', 'paid', 'overdue')
      AND i.deleted_at IS NULL

    UNION ALL

    SELECT
      p.payment_date::date,
      'payment',
      COALESCE(p.reference_number, ''),
      'Payment - ' || p.payment_method,
      -(p.amount * 100)::bigint,
      20,
      p.id
    FROM public.payments p
    LEFT JOIN public.orders o ON o.id = p.order_id
    WHERE COALESCE(o.customer_id, p.customer_id) = p_customer_id
      AND p.deleted_at IS NULL

    UNION ALL

    SELECT
      COALESCE(a.payment_date, (a.created_at AT TIME ZONE 'America/Chicago')::date),
      'payment',
      COALESCE(a.reference_number, a.check_number, ''),
      'Payment - ' || COALESCE(a.payment_method, 'other'),
      -COALESCE(a.total_allocated_cents, 0),
      21,
      a.id
    FROM public.allocation_sets a
    WHERE a.entity_type = 'payment'
      AND a.is_active = true
      AND a.customer_id = p_customer_id
      AND COALESCE(a.total_allocated_cents, 0) > 0

    UNION ALL

    SELECT
      (pa.applied_at AT TIME ZONE 'America/Chicago')::date,
      'prepay',
      '',
      'Prepay Applied',
      -pa.applied_amount_cents,
      30,
      pa.id
    FROM public.prepay_applications pa
    INNER JOIN public.prepay_credits pc ON pc.id = pa.prepay_credit_id
    WHERE pc.customer_id = p_customer_id

    UNION ALL

    SELECT
      (wo.created_at AT TIME ZONE 'America/Chicago')::date,
      'write_off',
      i.invoice_number,
      'Write-off - ' || wo.reason,
      -wo.amount_cents,
      40,
      wo.id
    FROM public.write_offs wo
    INNER JOIN public.invoices i ON i.id = wo.invoice_id
    WHERE wo.customer_id = p_customer_id
      AND wo.reversed_at IS NULL

    UNION ALL

    -- M9: a returned (bounced) check puts back what it paid (cash and prepay) on the day it was recorded; the
    -- original payment and prepay rows stay.
    SELECT
      mr.entry_date,
      'returned_check',
      COALESCE(mr.reference, ''),
      'Returned check ' || COALESCE(mr.reference, ''),
      COALESCE((SELECT sum(l.amount_cents) FROM public.money_reversal_lines l
                 WHERE l.reversal_id = mr.id AND l.line_kind IN ('invoice_payment', 'prepay_application')), 0)::bigint,
      45,
      mr.id
    FROM public.money_reversals mr
    WHERE mr.customer_id = p_customer_id
      AND mr.kind = 'returned_check'

    UNION ALL

    -- M9: a refund paid outside CRX comes out of prepay, not out of what is owed: shown, $0.00 effect.
    SELECT
      mr.entry_date,
      'refund',
      COALESCE(mr.reference, ''),
      'Refund paid (outside CRX) ' || COALESCE(mr.reference, ''),
      0::bigint,
      46,
      mr.id
    FROM public.money_reversals mr
    WHERE mr.customer_id = p_customer_id
      AND mr.kind = 'outside_refund'
  ),
  opening AS (
    SELECT COALESCE(SUM(a.amt), 0)::bigint AS amt
      FROM all_txns a
     WHERE a.txn_date < p_start_date
  ),
  statement_txns AS (
    SELECT
      p_start_date AS txn_date,
      'opening_balance'::text AS txn_type,
      ''::text AS ref_num,
      'Opening Balance'::text AS descr,
      o.amt,
      0 AS source_rank,
      '00000000-0000-0000-0000-000000000000'::uuid AS sort_id
    FROM opening o
    WHERE o.amt <> 0

    UNION ALL

    SELECT a.txn_date, a.txn_type, a.ref_num, a.descr, a.amt,
           a.source_rank, a.sort_id
      FROM all_txns a
     WHERE a.txn_date BETWEEN p_start_date AND p_end_date
  )
  SELECT
    t.txn_date,
    t.txn_type,
    t.ref_num,
    t.descr,
    t.amt,
    SUM(t.amt) OVER (
      ORDER BY t.txn_date, t.source_rank, t.sort_id
      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    )::bigint
  FROM statement_txns t
  ORDER BY t.txn_date, t.source_rank, t.sort_id;
END;
$function$;

-- public.get_customer_summary(uuid)
CREATE OR REPLACE FUNCTION public.get_customer_summary(p_customer_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb;
  v_ar_balance bigint;
  v_order_count int;
  v_delivery_count int;
  v_credit_tier int;
  v_last_activity timestamptz;
  v_season_start date;
  v_season_end date;
BEGIN
  -- Office staff only (active admin or sales rep); every other account is refused (row 11.4).
  PERFORM public.require_admin_sales_rep_or_office();
  IF extract(month FROM (now() AT TIME ZONE 'America/Chicago')::date) >= 10 THEN
    v_season_start := make_date(extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::int, 10, 1);
    v_season_end := make_date(extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::int + 1, 9, 30);
  ELSE
    v_season_start := make_date(extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::int - 1, 10, 1);
    v_season_end := make_date(extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::int, 9, 30);
  END IF;

  SELECT COALESCE(sum(balance_cents), 0)
  INTO v_ar_balance
  FROM invoices
  WHERE customer_id = p_customer_id
    AND status IN ('posted', 'overdue');

  SELECT count(*)
  INTO v_order_count
  FROM orders
  WHERE customer_id = p_customer_id
    AND order_date >= v_season_start
    AND order_date <= v_season_end
    AND status NOT IN ('cancelled', 'voided');

  SELECT count(*)
  INTO v_delivery_count
  FROM deliveries
  WHERE customer_id = p_customer_id
    AND status = 'completed'
    AND (completed_at AT TIME ZONE 'America/Chicago')::date >= v_season_start
    AND (completed_at AT TIME ZONE 'America/Chicago')::date <= v_season_end;

  SELECT assigned_tier
  INTO v_credit_tier
  FROM customers
  WHERE id = p_customer_id;

  SELECT max(created_at)
  INTO v_last_activity
  FROM activity_feed
  WHERE customer_id = p_customer_id;

  v_result := jsonb_build_object(
    'ar_balance_cents', v_ar_balance,
    'order_count', v_order_count,
    'delivery_count', v_delivery_count,
    'credit_tier', v_credit_tier,
    'last_activity', v_last_activity
  );

  RETURN v_result;
END;
$function$;

-- public.customer_credit_exposure(uuid)
CREATE OR REPLACE FUNCTION public.customer_credit_exposure(p_customer_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_credit_limit_cents bigint;
  v_exposure_cents bigint;
BEGIN
  -- Office staff only (active admin or sales rep), before anything is read.
  PERFORM public.require_admin_sales_rep_or_office();

  SELECT c.credit_limit_cents
    INTO v_credit_limit_cents
    FROM public.customers c
   WHERE c.id = p_customer_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CUSTOMER_NOT_FOUND: no customer with id %', p_customer_id
      USING ERRCODE = 'P0002';
  END IF;

  -- Every rep's invoices, not only the caller's: this is why the function is SECURITY DEFINER.
  SELECT COALESCE(SUM(GREATEST(i.balance_cents, 0)), 0)::bigint
    INTO v_exposure_cents
    FROM public.invoices i
   WHERE i.customer_id = p_customer_id
     AND i.status IN ('draft', 'unposted', 'posted', 'overdue')
     AND i.deleted_at IS NULL;

  RETURN jsonb_build_object(
    'customer_id', p_customer_id,
    -- 0 or less means "no limit" everywhere else in the database; say so with null.
    'credit_limit_cents', CASE WHEN v_credit_limit_cents > 0 THEN v_credit_limit_cents END,
    'exposure_cents', v_exposure_cents
  );
END;
$function$;

-- public.check_customer_credit_limit(uuid)
CREATE OR REPLACE FUNCTION public.check_customer_credit_limit(p_customer_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_credit_limit_cents bigint;
  v_farm_name text;
  v_outstanding_ar_cents bigint;
BEGIN
  -- Office staff only (active admin or sales rep); every other account is refused (row 11.4).
  PERFORM public.require_admin_sales_rep_or_office();
  -- Get customer info
  SELECT credit_limit_cents, farm_name
  INTO v_credit_limit_cents, v_farm_name
  FROM customers
  WHERE id = p_customer_id;

  IF v_credit_limit_cents IS NULL OR v_credit_limit_cents <= 0 THEN
    RETURN jsonb_build_object(
      'exceeded', false,
      'credit_limit', 0,
      'outstanding_ar', 0,
      'farm_name', COALESCE(v_farm_name, '')
    );
  END IF;

  SELECT COALESCE(SUM(GREATEST(balance_cents, 0)), 0)
  INTO v_outstanding_ar_cents
  FROM invoices
  WHERE customer_id = p_customer_id
    AND status IN ('posted', 'overdue', 'unposted')
    AND deleted_at IS NULL;

  RETURN jsonb_build_object(
    'exceeded', v_outstanding_ar_cents > v_credit_limit_cents,
    'credit_limit', v_credit_limit_cents / 100.0,
    'outstanding_ar', v_outstanding_ar_cents / 100.0,
    'available_credit', GREATEST(v_credit_limit_cents - v_outstanding_ar_cents, 0) / 100.0,
    'farm_name', COALESCE(v_farm_name, '')
  );
END;
$function$;

-- public._check_credit_limit(uuid,bigint)
CREATE OR REPLACE FUNCTION public._check_credit_limit(p_customer_id uuid, p_additional_cents bigint DEFAULT 0)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_customer    record;
  v_ar_balance  bigint;
BEGIN
  -- Office staff only (active admin or sales rep); every other account is refused (row 11.4).
  PERFORM public.require_admin_sales_rep_or_office();
  SELECT credit_limit_cents, farm_name INTO v_customer FROM customers WHERE id = p_customer_id;
  IF COALESCE(v_customer.credit_limit_cents, 0) = 0 THEN RETURN; END IF;

  SELECT COALESCE(SUM(balance_cents), 0) INTO v_ar_balance
  FROM invoices WHERE customer_id = p_customer_id AND status IN ('draft', 'posted', 'overdue');

  v_ar_balance := v_ar_balance + p_additional_cents;

  IF v_ar_balance >= v_customer.credit_limit_cents THEN
    RAISE EXCEPTION 'Credit limit exceeded for customer "%": limit $%, current AR balance $%',
      v_customer.farm_name, (v_customer.credit_limit_cents / 100.0)::numeric(12,2), (v_ar_balance / 100.0)::numeric(12,2);
  END IF;
END;
$function$;

-- public._get_inventory_position_cost_impl_20261019()
CREATE OR REPLACE FUNCTION public._get_inventory_position_cost_impl_20261019()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_season_start date;
BEGIN
  PERFORM public.require_admin_sales_rep_or_office();

  IF EXTRACT(MONTH FROM (now() AT TIME ZONE 'America/Chicago')::date) >= 10 THEN
    v_season_start := DATE_TRUNC('year', (now() AT TIME ZONE 'America/Chicago')::date)::date + INTERVAL '9 months';
  ELSE
    v_season_start := (DATE_TRUNC('year', (now() AT TIME ZONE 'America/Chicago')::date) - INTERVAL '1 year')::date + INTERVAL '9 months';
  END IF;

  RETURN (
    WITH on_order AS (
      SELECT poi.product_id, SUM(GREATEST(poi.quantity_ordered - COALESCE(poi.quantity_received, 0), 0)) AS qty
      FROM purchase_order_items poi
      JOIN purchase_orders po ON po.id = poi.purchase_order_id
      WHERE po.status IN ('submitted', 'partially_received')
      GROUP BY poi.product_id
    ),
    holds AS (
      SELECT ih.product_id,
             SUM(ih.quantity) AS qty,
             -- LAYER2<<< job-type subset broken out as its own column (§4B.2 #1)
             SUM(ih.quantity) FILTER (WHERE ih.hold_type = 'job') AS job_qty
             -- >>>LAYER2
      FROM inventory_holds ih
      WHERE ih.is_active = true
        AND (ih.expires_at IS NULL OR ih.expires_at >= (now() AT TIME ZONE 'America/Chicago')::date)
      GROUP BY ih.product_id
    ),
    planned_quotes AS (
      -- LAYER2<<< quantity-aware dedup (§4B.2 #2): unreserved remainder per booking line.
      -- Codex A+B round-2 P2: AGGREGATE the booking per (quote, product) FIRST, THEN
      -- subtract the product-level hold/draws ONCE. Subtracting them inside a per-line
      -- SUM over-deducts when a product appears on multiple quote lines (two 50-unit
      -- lines with a 60-unit job draw and no hold would report 0 instead of 40 unreserved).
      SELECT pq.product_id, SUM(pq.remainder) AS qty
      FROM (
        SELECT b.quote_id, b.product_id,
               GREATEST(
                 b.booked
                   - COALESCE(lh.linked_hold, 0)
                   - COALESCE(od.order_drawn, 0)
                   - COALESCE(jd.job_drawn, 0),
                 0) AS remainder
        FROM (
          SELECT qi.quote_id, qi.product_id, SUM(COALESCE(qi.total_units_needed, 0)) AS booked
          FROM quote_items qi
          JOIN quotes q ON q.id = qi.quote_id
          WHERE q.is_planned = true AND q.status IN ('draft', 'sent', 'revised')
          GROUP BY qi.quote_id, qi.product_id
        ) b
        LEFT JOIN LATERAL (
          SELECT COALESCE(SUM(ih.quantity), 0) AS linked_hold
          FROM inventory_holds ih
          WHERE ih.source_id = b.quote_id
            AND ih.product_id = b.product_id
            AND ih.is_active = true
            AND (ih.expires_at IS NULL OR ih.expires_at >= (now() AT TIME ZONE 'America/Chicago')::date)
        ) lh ON true
        LEFT JOIN LATERAL (
          SELECT COALESCE(SUM(qpd.quantity_drawn), 0) AS order_drawn
          FROM quote_product_draws qpd
          WHERE qpd.quote_id = b.quote_id
            AND qpd.product_id = b.product_id
        ) od ON true
        LEFT JOIN LATERAL (
          SELECT COALESCE(SUM(jpd.quantity_drawn), 0) AS job_drawn
          FROM job_product_draws jpd
          WHERE jpd.quote_id = b.quote_id
            AND jpd.product_id = b.product_id
        ) jd ON true
      ) pq
      GROUP BY pq.product_id
      -- >>>LAYER2
    ),
    order_voided_products AS (
      -- void_order records one product-level reversal for the entire order and
      -- intentionally has no delivery_id. Pair that row back to all delivery
      -- events for the same order/product so its later ledger timestamp cannot
      -- move old delivered volume across season boundaries.
      SELECT DISTINCT it.order_id, it.product_id
      FROM inventory_transactions it
      WHERE it.transaction_type = 'void_delivery_reversal'
        AND it.delivery_id IS NULL
        AND it.order_id IS NOT NULL
    ),
    delivered_ytd AS (
      SELECT it.product_id,
             GREATEST(SUM(
               CASE
                 WHEN it.transaction_type = 'delivered' THEN ABS(it.quantity)
                 WHEN it.transaction_type IN ('cancelled_delivery_reversal', 'void_delivery_reversal')
                   THEN -ABS(it.quantity)
                 ELSE 0
               END
              ), 0) AS qty
      FROM inventory_transactions it
      JOIN deliveries d ON d.id = it.delivery_id
      LEFT JOIN order_voided_products ovp
        ON ovp.order_id = it.order_id
       AND ovp.product_id = it.product_id
      WHERE it.transaction_type IN ('delivered', 'cancelled_delivery_reversal', 'void_delivery_reversal')
        -- Delivery-specific reversals retain delivery_id, so they use the
        -- original delivery business date. Order-level voids are excluded by
        -- the paired order/product key above instead of their reversal date.
        AND (COALESCE(d.completed_at, it.created_at) AT TIME ZONE 'America/Chicago')::date >= v_season_start
        AND ovp.order_id IS NULL
      GROUP BY it.product_id
    ),
    base AS (
      SELECT
        p.id AS product_id, p.product_name, p.inventory_unit,
        p.container_size, p.container_type, p.vendor, p.current_cost, p.is_active,
        i.id AS inventory_id, i.location, i.unit_size,
        COALESCE(i.quantity_available, 0) AS quantity_available,
        COALESCE(i.quantity_prebooked, 0) AS quantity_prebooked,
        COALESCE(i.reorder_point, 0) AS reorder_point,
        COALESCE(i.min_stock_level, 0) AS min_stock_level
      FROM products p
      LEFT JOIN inventory i ON i.product_id = p.id
      -- To-Do 0.13: a retired product stays listed while it still has stock on an open PO, so
      -- "what to order" does not undercount. It drops out once nothing is on order.
      WHERE p.is_active = true
         OR COALESCE(i.quantity_available, 0) <> 0
         OR EXISTS (SELECT 1 FROM on_order oo0 WHERE oo0.product_id = p.id AND oo0.qty > 0)
    )
    SELECT COALESCE(jsonb_agg(row_to_json(r) ORDER BY r.product_name), '[]'::jsonb)
    FROM (
      SELECT
        b.inventory_id, b.product_id, b.product_name, b.inventory_unit,
        b.container_size, b.container_type, b.vendor, b.current_cost,
        b.location, b.unit_size,
        b.quantity_available, b.quantity_prebooked,
        COALESCE(oo.qty, 0) AS quantity_on_order,
        COALESCE(h.qty, 0)  AS holds_qty,
        COALESCE(h.job_qty, 0) AS job_holds_qty,   -- LAYER2: new column
        COALESCE(pq.qty, 0) AS planned_qty,
        COALESCE(dy.qty, 0) AS delivered_ytd,
        (b.quantity_available - b.quantity_prebooked + COALESCE(oo.qty, 0)) AS net_position,
        b.reorder_point, b.min_stock_level,
        -- U18 #90: negative on-hand is always a stock problem, reorder_point set or not.
        -- To-Do 0.13: a retired product is listed only for its on-order stock; it is never
        -- "low", so it cannot land in the reorder banner.
        (b.is_active AND ((b.reorder_point > 0 AND b.quantity_available <= b.reorder_point) OR b.quantity_available < 0)) AS is_low_stock
      FROM base b
      LEFT JOIN on_order       oo ON oo.product_id = b.product_id
      LEFT JOIN holds          h  ON h.product_id  = b.product_id
      LEFT JOIN planned_quotes pq ON pq.product_id = b.product_id
      LEFT JOIN delivered_ytd  dy ON dy.product_id = b.product_id
      WHERE b.inventory_id IS NOT NULL OR COALESCE(oo.qty, 0) > 0
    ) r
  );
END;
$function$;

-- public.get_bill_split_payers(uuid)
CREATE OR REPLACE FUNCTION public.get_bill_split_payers(p_invoice_id uuid)
 RETURNS TABLE(id uuid, invoice_number text, total_amount_cents bigint, farm_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_inv invoices%ROWTYPE;
  v_uid uuid := auth.uid();
BEGIN
  -- The key is a live invoice: a voided, cancelled or deleted one opens nothing (Sol, 2026-11-09).
  SELECT * INTO v_inv FROM invoices
   WHERE invoices.id = p_invoice_id AND invoices.deleted_at IS NULL AND invoices.status NOT IN ('voided', 'cancelled');
  -- invoices_select, mirrored, for an active admin or sales rep only (a deactivated rep's token opens
  -- nothing; Sol, 2026-11-09); the service role (the email sender, no user) reads every invoice.
  -- IS NOT TRUE, not NOT: an invoice with no sales rep, or a call with no claims, makes the test NULL,
  -- and NULL must refuse (independent review, 2026-11-09).
  IF NOT FOUND
     OR (auth.role() = 'service_role'
         OR (v_uid IS NOT NULL
             AND EXISTS (SELECT 1 FROM profiles p WHERE p.id = v_uid AND p.is_active AND p.role IN ('admin', 'sales_rep', 'office'))
             AND (public.is_admin() OR public.is_office() OR v_inv.created_by = v_uid OR v_inv.salesman_id = v_uid))) IS NOT TRUE THEN
    RAISE EXCEPTION 'INVOICE_NOT_VISIBLE: this invoice can''t be read by this user' USING ERRCODE = '42501';
  END IF;
  -- Bill Split payers only (a chemical sale or a payer's misc charge draft, from a delivery): a field
  -- split's group is never read through here (Luna, 2026-11-09).
  IF v_inv.invoice_group_id IS NULL OR v_inv.delivery_id IS NULL
     OR v_inv.invoice_type NOT IN ('chemical_sale', 'misc_charge') THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT i.id, i.invoice_number, i.total_amount_cents, c.farm_name
      FROM invoices i
      LEFT JOIN customers c ON c.id = i.customer_id
     WHERE i.invoice_group_id = v_inv.invoice_group_id
       AND i.delivery_id = v_inv.delivery_id
       AND i.invoice_type IN ('chemical_sale', 'misc_charge')
       AND i.deleted_at IS NULL
       AND i.status NOT IN ('voided', 'cancelled')
     ORDER BY i.invoice_number, i.id;
END
$function$;

-- public._admin_update_profile_replay_impl_20261015(uuid,text,text,text,boolean,text[],text)
CREATE OR REPLACE FUNCTION public._admin_update_profile_replay_impl_20261015(target_user_id uuid, new_role text DEFAULT NULL::text, new_full_name text DEFAULT NULL::text, new_phone text DEFAULT NULL::text, new_is_active boolean DEFAULT NULL::boolean, new_denied_pages text[] DEFAULT NULL::text[], p_idempotency_key text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  caller_role text;
  caller_active boolean;
  updated_count int;
  v_final_role text;
  v_existing jsonb;
BEGIN
  PERFORM require_admin();
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'admin_update_profile');
    IF v_existing IS NOT NULL THEN RETURN v_existing::json; END IF;
  END IF;
  SELECT role, is_active INTO caller_role, caller_active
  FROM profiles WHERE id = (SELECT auth.uid());
  IF caller_role IS NULL OR caller_role != 'admin' OR caller_active != true THEN
    RETURN json_build_object('error', 'Active admin access required');
  END IF;
  IF new_role IS NOT NULL AND new_role NOT IN ('admin', 'sales_rep', 'driver', 'applicator', 'office') THEN
    RETURN json_build_object('error', 'Invalid role. Must be admin, sales_rep, driver, applicator, or office');
  END IF;
  IF new_role IS NOT NULL THEN
    v_final_role := new_role;
  ELSE
    SELECT role INTO v_final_role FROM profiles WHERE id = target_user_id;
  END IF;
  IF v_final_role = 'admin' AND new_denied_pages IS NOT NULL THEN
    new_denied_pages := '{}';
  END IF;
  UPDATE profiles SET
    role = COALESCE(new_role, role),
    full_name = COALESCE(new_full_name, full_name),
    phone = COALESCE(new_phone, phone),
    is_active = COALESCE(new_is_active, is_active),
    denied_pages = COALESCE(new_denied_pages, denied_pages),
    updated_at = now()
  WHERE id = target_user_id;
  GET DIAGNOSTICS updated_count = ROW_COUNT;
  IF updated_count = 0 THEN
    RETURN json_build_object('error', 'User not found');
  END IF;
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'admin_update_profile', '{"success": true}'::jsonb);
  END IF;
  RETURN json_build_object('success', true);
END;
$function$;

-- public.retire_uncertain_request(text,text,text)
CREATE OR REPLACE FUNCTION public.retire_uncertain_request(p_request_key text, p_first_check_token text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_now timestamptz;
  v_now_us bigint;
  v_wait_us bigint := 15 * 60 * 1000000;
  -- The operation a batch sends its rows to; a row receipt counts only under it.
  v_row_operation text := CASE split_part(p_request_key, ':', 1)
    WHEN 'adjust_inventory_batch' THEN 'adjust_inventory' END;
  v_reason text;
  v_signing bytea;
  v_first_us bigint;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  -- Any active staff account (not a service profile), for its own requests only (below).
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor AND is_active = true
                   AND role IN ('admin', 'sales_rep', 'driver', 'applicator', 'office')) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: only an active staff account can clear a stuck request' USING ERRCODE = '42501';
  END IF;
  IF p_request_key IS NULL OR p_request_key !~ ('^[a-z0-9_]+:' || v_actor::text
    || ':[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
    RAISE EXCEPTION 'REQUEST_KEY_NOT_OWNED: only your own request can be retired' USING ERRCODE = '22023';
  END IF;
  -- The request key is this call's idempotency key.
  IF p_idempotency_key IS NOT NULL AND p_idempotency_key IS DISTINCT FROM p_request_key THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_MISMATCH: the idempotency key must be the request key' USING ERRCODE = '22023';
  END IF;

  -- The request's lock: held by a save of this key, and shared by a batch row's
  -- receipt insert. Held here until this transaction ends, so no receipt of this
  -- request or its rows can be added meanwhile.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('crx:idempotency:' || p_request_key, 0)) THEN
    RETURN jsonb_build_object('safe', false, 'reason', 'in_progress', 'checked_at', clock_timestamp());
  END IF;
  -- Wall-clock time, not now(): now() is frozen at the start of the transaction.
  v_now := clock_timestamp();
  v_now_us := (extract(epoch FROM v_now) * 1000000)::bigint;

  IF EXISTS (SELECT 1 FROM public.retired_uncertain_requests WHERE request_key = p_request_key) THEN
    RETURN jsonb_build_object('safe', true, 'reason', 'retired', 'checked_at', v_now);
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.idempotency_keys i
     WHERE (i.request_actor_id IS NULL OR i.request_actor_id = v_actor)
       AND ((i.idempotency_key = p_request_key AND i.operation = split_part(p_request_key, ':', 1))
         OR (v_row_operation IS NOT NULL AND i.operation = v_row_operation
             AND i.idempotency_key ~ ('^' || p_request_key || ':[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')))
  ) THEN
    v_reason := 'recorded';
  ELSE
    SELECT signing_key INTO v_signing FROM public.uncertain_request_clear_check_key WHERE singleton;
    IF v_signing IS NULL THEN RAISE EXCEPTION 'CLEAR_CHECK_KEY_MISSING'; END IF;
    -- Token: "<server microseconds>.<hmac of request key and time>"; only a token
    -- this function signed for this request counts.
    IF p_first_check_token ~ '^[0-9]{1,18}\.[0-9a-f]{64}$'
       AND split_part(p_first_check_token, '.', 2) = encode(extensions.hmac(convert_to(
         p_request_key || '|' || split_part(p_first_check_token, '.', 1), 'UTF8'), v_signing, 'sha256'), 'hex')
    THEN
      v_first_us := split_part(p_first_check_token, '.', 1)::bigint;
    END IF;
    IF v_first_us IS NULL OR v_first_us > v_now_us THEN
      RETURN jsonb_build_object('safe', false, 'reason', 'first_check', 'checked_at', v_now,
        'wait_until', v_now + interval '15 minutes',
        'first_check_token', v_now_us::text || '.' || encode(extensions.hmac(convert_to(
          p_request_key || '|' || v_now_us::text, 'UTF8'), v_signing, 'sha256'), 'hex'));
    END IF;
    IF v_now_us < v_first_us + v_wait_us THEN
      RETURN jsonb_build_object('safe', false, 'reason', 'waiting', 'checked_at', v_now,
        'wait_until', to_timestamp((v_first_us + v_wait_us) / 1000000.0));
    END IF;
    v_reason := 'not_recorded_after_wait';
  END IF;

  -- Safe: retire the request, so the receipt guard refuses any later save of it or
  -- of any row under it. This row is also this call's idempotency receipt.
  INSERT INTO public.retired_uncertain_requests (request_key, retired_by, retired_at, reason)
  VALUES (p_request_key, v_actor, v_now, v_reason);
  RETURN jsonb_build_object('safe', true, 'reason', v_reason, 'checked_at', v_now);
END;
$function$;

ALTER POLICY invoices_select ON public.invoices USING (((is_admin() OR public.is_office()) OR (created_by = ( SELECT auth.uid() AS uid)) OR (salesman_id = ( SELECT auth.uid() AS uid))));

ALTER POLICY invoice_items_select ON public.invoice_items USING ((EXISTS ( SELECT 1
   FROM invoices
  WHERE ((invoices.id = invoice_items.invoice_id) AND ((is_admin() OR public.is_office()) OR (invoices.created_by = ( SELECT auth.uid() AS uid)) OR (invoices.salesman_id = ( SELECT auth.uid() AS uid)))))));

ALTER POLICY invoice_shares_select ON public.invoice_shares USING ((EXISTS ( SELECT 1
   FROM invoices i
  WHERE ((i.id = invoice_shares.invoice_id) AND (i.deleted_at IS NULL) AND ((is_admin() OR public.is_office()) OR (i.created_by = ( SELECT auth.uid() AS uid)) OR (i.salesman_id = ( SELECT auth.uid() AS uid)))))));

ALTER POLICY invoice_line_alloc_select ON public.invoice_line_allocations USING (((is_admin() OR public.is_office()) OR is_sales_rep()));

ALTER POLICY payments_select ON public.payments USING (((is_admin() OR public.is_office()) OR is_sales_rep()));

ALTER POLICY allocation_sets_select ON public.allocation_sets USING (((is_admin() OR public.is_office()) OR is_sales_rep()));

ALTER POLICY prepay_credits_select ON public.prepay_credits USING (((is_admin() OR public.is_office()) OR is_sales_rep()));

ALTER POLICY prepay_applications_select ON public.prepay_applications USING (((is_admin() OR public.is_office()) OR is_sales_rep()));

ALTER POLICY credit_memo_apps_select ON public.credit_memo_applications USING ((((EXISTS ( SELECT 1
   FROM profiles
  WHERE ((profiles.id = auth.uid()) AND (profiles.is_active = true) AND (profiles.role = ANY (ARRAY['admin'::text, 'sales_rep'::text])))))) OR public.is_office()));

ALTER POLICY write_offs_select_admin ON public.write_offs USING ((((( SELECT profiles.role
   FROM profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_active = true))) = 'admin'::text)) OR public.is_office()));

ALTER POLICY money_reversals_admin_read ON public.money_reversals USING ((is_admin() OR public.is_office()));

ALTER POLICY money_reversal_lines_admin_read ON public.money_reversal_lines USING ((is_admin() OR public.is_office()));

ALTER POLICY accounting_periods_select_admin ON public.accounting_periods USING ((((( SELECT profiles.role
   FROM profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_active = true))) = 'admin'::text)) OR public.is_office()));

ALTER POLICY email_log_admin_select ON public.email_log USING ((((EXISTS ( SELECT 1
   FROM profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.role = 'admin'::text) AND (profiles.is_active = true))))) OR (public.is_office() AND email_type = 'statement')));

ALTER POLICY customers_select ON public.customers USING (((is_admin() OR public.is_office()) OR is_sales_rep() OR (is_applicator() AND (EXISTS ( SELECT 1
   FROM jobs_crew j
  WHERE ((j.customer_id = customers.id) AND (j.applicator_id = ( SELECT auth.uid() AS uid)) AND (j.job_date >= (CURRENT_DATE - '7 days'::interval))))))));

ALTER POLICY customer_contacts_select ON public.customer_contacts USING (((is_admin() OR public.is_office()) OR is_sales_rep()));

ALTER POLICY orders_select ON public.orders USING (((is_admin() OR public.is_office()) OR is_sales_rep()));

ALTER POLICY oitems_select ON public.order_items USING (((is_admin() OR public.is_office()) OR is_sales_rep()));

ALTER POLICY order_shares_select ON public.order_shares USING ((EXISTS ( SELECT 1
   FROM orders o
  WHERE ((o.id = order_shares.order_id) AND (o.deleted_at IS NULL) AND ((is_admin() OR public.is_office()) OR is_sales_rep())))));

ALTER POLICY order_item_shares_select ON public.order_item_shares USING ((EXISTS ( SELECT 1
   FROM (order_items oi
     JOIN orders o ON ((o.id = oi.order_id)))
  WHERE ((oi.id = order_item_shares.order_item_id) AND (o.deleted_at IS NULL) AND ((is_admin() OR public.is_office()) OR is_sales_rep())))));

ALTER POLICY del_select ON public.deliveries USING ((( SELECT (is_admin() OR public.is_office()) AS is_admin) OR ( SELECT is_sales_rep() AS is_sales_rep) OR (assigned_driver = ( SELECT auth.uid() AS uid))));

ALTER POLICY del_items_select ON public.delivery_items USING ((( SELECT (is_admin() OR public.is_office()) AS is_admin) OR ( SELECT is_sales_rep() AS is_sales_rep) OR (EXISTS ( SELECT 1
   FROM deliveries d
  WHERE ((d.id = delivery_items.delivery_id) AND (d.assigned_driver = ( SELECT auth.uid() AS uid)))))));

ALTER POLICY delivery_external_billings_office_select ON public.delivery_external_billings USING ((( SELECT (is_admin() OR public.is_office()) AS is_admin) OR ( SELECT is_sales_rep() AS is_sales_rep)));

ALTER POLICY del_rem_select ON public.delivery_remainders USING (((is_admin() OR public.is_office()) OR is_sales_rep() OR (EXISTS ( SELECT 1
   FROM deliveries d
  WHERE ((d.id = delivery_remainders.original_delivery_id) AND (d.assigned_driver = ( SELECT auth.uid() AS uid)))))));

ALTER POLICY inventory_select ON public.inventory USING (((is_admin() OR public.is_office()) OR is_sales_rep() OR is_driver()));

DO $postflight$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(s.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public._begin_below_cost_money_write(text,uuid,jsonb)', 'f4522aada6ee68153e394461eeff698f'),
      ('public._create_direct_order_below_cost_impl_20260810(uuid,date,text,text,jsonb,uuid,text,text)', '72c1da5a513d804d9fb53b32dd43903a'),
      ('public.create_quick_delivery(uuid,jsonb,uuid,date,text,uuid,text,boolean)', 'ca7659ba51aa97c44fc98e418254a594'),
      ('public._create_quick_delivery_intent_impl_20260802(uuid,jsonb,uuid,date,text,uuid,text,boolean)', 'fb03a88b659fa5f218d9023ed5fcb0e0'),
      ('public.next_delivery_number()', '7c8b13db7e010c963e4c079382ae3753'),
      ('public.next_invoice_number(text)', 'd4cfa376e1dd97d89990c5159a84ec3a'),
      ('public._save_invoice_below_cost_impl_20260810(jsonb,jsonb,text)', '227a158d9d3777116a4131e5baa31b71'),
      ('public._save_invoice_split_provenance_impl_20260719(jsonb,jsonb,text)', 'b86b84c6e6ba471fa226ae4102045c45'),
      ('public._save_invoice_lineage_unaware_impl_20260827(jsonb,jsonb,text)', '5a17806476aab1b55c5dae74f95ac1cc'),
      ('public._create_invoice_for_unbilled_delivery_idem_impl_20260721(uuid,uuid,text,text,bigint,numeric)', '0af0e4a15638f76955c691166c1793e6'),
      ('public._create_invoice_for_unbilled_delivery_impl_20260718(uuid,uuid,text,text,bigint,numeric)', '3b1181b44b5798feb4b16e55fb8a53f7'),
      ('public.post_invoice(uuid,text,text)', 'f459ab38415992bed0d3c387ff2600f7'),
      ('public._post_invoice_idem_impl_20260721(uuid,text)', '42b97efd3d262b970aebe663cbc16ebe'),
      ('public._post_invoice_public_impl_20260718(uuid,text)', '8ecb8f3991879821ddd9e25f1ee7ca57'),
      ('public._post_invoice_customer_scope_impl(uuid,text)', 'fd1e10cc6f3510ec541fb56b2a882a45'),
      ('public._post_invoice_impl_20260714(uuid,text)', '24e854c5a1b7fb8a8b0fbf1576394aaf'),
      ('public.generate_rup_sales_records(uuid,text)', 'd71cd781ee7563a6201c9f8f50f81a28'),
      ('public.batch_post_invoices(jsonb,text)', '4adea1684173988738cbf8aae515ae08'),
      ('public.post_invoice_group(uuid,uuid,jsonb,text)', '1bee4866b3baf23ca3f73787bd8b05eb'),
      ('public._post_invoice_group_customer_scope_impl(uuid,uuid,text)', '3d9573888523e9b7a09b1c35bcbe829a'),
      ('public.allocate_payment(uuid,bigint,text,text,text,date,text,jsonb,uuid,text,jsonb)', 'caa1080bb5411861afecc07ec7150741'),
      ('public._apply_prepay_to_invoice_replay_impl_20261015(uuid,uuid,bigint,uuid,text)', 'c12defe0841ed744e07b157a83d7c523'),
      ('public.batch_apply_prepayments(jsonb,uuid,text)', 'c19db9da6c75e89f321787b6e28f32ff'),
      ('public._batch_apply_prepayments_replay_impl_20261015(jsonb,uuid,text)', '8f9ae93b8b65feb24060d5bf9d7d1084'),
      ('public._create_prepay_check_splits_replay_impl_20261015(uuid,text,jsonb,uuid,text,bigint)', 'cc2fc7434b799337556af5b7df49ab69'),
      ('public.get_ar_aging(date)', '985e529fd08371577992148f58dfd14a'),
      ('public.get_customer_transaction_review(uuid,date,date)', 'f87ae95628cddecb0355e0466bdb1b72'),
      ('public.get_detailed_statement_data(uuid,date,text)', '9c2ede8613bfdae8c5d5cceff0235863'),
      ('public.get_customer_statement(uuid,date,date)', 'da23110f08e7728ef199a41c2a848273'),
      ('public._get_customer_statement_scoped_impl(uuid,date,date)', '34acd3ac6d90a7709a46095379916f7c'),
      ('public.get_customer_summary(uuid)', '2c7d0b4d21d721a1a8bed11525ef6c90'),
      ('public.customer_credit_exposure(uuid)', '38012d24c97df4e4f6e9b0873f5ef467'),
      ('public.check_customer_credit_limit(uuid)', '8018d5f90579c485de375650b5971fa8'),
      ('public._check_credit_limit(uuid,bigint)', '095c711740eb222e5507fbf9cc9fedb6'),
      ('public._get_inventory_position_cost_impl_20261019()', 'bb1e6e2abdba8dd1f35d73cd9700bb49'),
      ('public.get_bill_split_payers(uuid)', '9e8bcbb833f1a85cd07265a64f084844'),
      ('public._admin_update_profile_replay_impl_20261015(uuid,text,text,text,boolean,text[],text)', '467b487773a74cf48c02b687fe42f943'),
      ('public.retire_uncertain_request(text,text,text)', '856b283162dee8c9f4a2fff104b02079')) AS s(sig, md5)
   WHERE (SELECT md5(replace(p.prosrc, chr(13), '') || '|' || COALESCE(p.proacl::text, '')) FROM pg_proc p WHERE p.oid = to_regprocedure(s.sig)) IS DISTINCT FROM s.md5;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'M8_OFFICE_POSTFLIGHT: body not as written: %', v_bad;
  END IF;
  SELECT string_agg(h, ', ') INTO v_bad
    FROM unnest(ARRAY['public.is_office()', 'public.is_billing_staff()', 'public.require_billing_staff()', 'public.require_admin_sales_rep_or_office()']) h
   WHERE has_function_privilege('anon', h, 'EXECUTE') OR NOT has_function_privilege('authenticated', h, 'EXECUTE');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'M8_OFFICE_POSTFLIGHT: helper grants wrong: %', v_bad;
  END IF;
  IF has_function_privilege('authenticated', 'public._get_inventory_position_cost_impl_20261019()', 'EXECUTE')
     OR has_function_privilege('anon', 'public._get_inventory_position_cost_impl_20261019()', 'EXECUTE') THEN
    RAISE EXCEPTION 'M8_OFFICE_POSTFLIGHT: the raw inventory cost body is callable by an API role';
  END IF;
  -- Cost stays admin-only at the column level: the API role still reads no cost, margin or profit column.
  SELECT string_agg(c.table_name || '.' || c.column_name, ', ') INTO v_bad
    FROM information_schema.columns c
   WHERE c.table_schema = 'public' AND c.column_name ~* '(cost|margin|profit)'
     AND c.table_name IN ('invoices', 'invoice_items', 'orders', 'order_items', 'products')
     AND has_column_privilege('authenticated', format('public.%I', c.table_name), c.column_name, 'SELECT');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'M8_OFFICE_POSTFLIGHT: authenticated can read cost columns: %', v_bad;
  END IF;
END;
$postflight$;
