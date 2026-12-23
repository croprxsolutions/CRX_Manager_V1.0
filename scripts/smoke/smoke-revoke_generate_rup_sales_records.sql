-- ============================================================================
-- SMOKE TEST (rolled back by design): revoke_generate_rup_sales_records
-- ----------------------------------------------------------------------------
-- Who may run generate_rup_sales_records(uuid,text) directly. The file keeps its old name: it first
-- checked a REVOKE from authenticated (20260611001248), which 20260707040000 replaced with a role
-- check inside the function (admin or sales rep; the office role joined later).
--
-- SCENARIOS (all inside one always-rolled-back transaction):
--   S0  grant-matrix probes: authenticated, service_role and owner postgres -> EXECUTE true;
--       anon -> false; PUBLIC -> no acl entry.
--   S1  REAL direct call under SET LOCAL ROLE authenticated by an active driver, applicator and
--       commission recipient, and by an id with no active profile -> 'Not authorized to generate
--       RUP sales records'.
--   S2  REAL direct call under SET LOCAL ROLE anon -> 42501.
--       + no-write assert: the denied probes inserted ZERO rup rows.
--   S3  post_invoice — invoked AS ROLE authenticated (the real UI path) on a [SMOKE] fixture
--       invoice: still posts AND its internal generate_rup_sales_records call inserts exactly 1
--       correct RUP row.
--   S4  REAL calls on the same invoice by an active admin, sales rep and office user, and under
--       SET LOCAL ROLE service_role -> each returns 0 (per-line dedup).
--
-- HOW TO RUN: execute this whole file as a SINGLE statement (Supabase MCP
-- execute_sql, or psql -1 / run-smoke.mjs) as postgres. The DO block ALWAYS
-- ends with RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK' — error text containing
-- SMOKE_PASS_ROLLBACK = PASS (and proves nothing persisted); ANY other error
-- = FAIL (report verbatim).
--
-- Auth: request.jwt.claims injected via set_config(..., is_local => true)
-- with a REAL active admin profile id (looked up at runtime — raises
-- SMOKE_SETUP if none). SET LOCAL ROLE works because the session user
-- (postgres) is a member of authenticated/anon/service_role (verified live
-- 2026-06-10). Role changes made inside probe sub-blocks revert automatically
-- when the sub-transaction rolls back on the expected 42501.
--
-- Live-state preconditions (checked up front, SMOKE_SETUP if unmet):
--   * at least one active admin profile (post_invoice requires
--     admin/sales_rep + the rolled-back activity/audit rows FK a real id);
--   * CURRENT_DATE not inside a CLOSED accounting period (post_invoice calls
--     check_period_open(invoice_date)).
--
-- Known benign txn-local side effect: post_invoice does
-- SET LOCAL app.admin_override = 'true' (scopes to this txn; rolled back).
--
-- 42703 DISCIPLINE — every reference below dry-validated against the LIVE
-- catalog (information_schema.columns + pg_constraint + pg_trigger + pg_proc
-- + pg_auth_members) on 2026-06-10:
--   functions: generate_rup_sales_records(uuid,text) [single overload, SECDEF,
--     owner postgres], post_invoice(uuid,text) [single overload, SECDEF,
--     authenticated-EXECUTE, body PERFORMs generate_rup_sales_records]
--   profiles: id, role ['admin' in profiles_role_check], is_active, created_at
--   accounting_periods: status, period_start, period_end
--   customers: id, farm_name [only required col]
--   products: id, product_name [only required col], is_rup [NOT NULL, default],
--     epa_registration [nullable], signal_word [nullable; CHECK allows 'Warning']
--   applicator_licenses: id, customer_id, license_number [req], license_type
--     ['private' in CHECK], holder_name [req], expiry_date [req], is_active
--     [holder CHECK satisfied via customer_id]
--   orders: id, order_number [req], customer_id [req], salesman_id [nullable],
--     status [defaults 'confirmed', in orders_status_check]
--   invoices: id, invoice_number [UNIQUE], order_id, customer_id [req],
--     invoice_type ['chemical_sale' in CHECK], status ['draft'/'posted' in
--     CHECK; trg_invoice_draft_insert requires draft on INSERT],
--     total_amount_cents, invoice_date, created_by, created_at
--     [balance_cents is GENERATED — never written]
--   invoice_items: invoice_id, product_id, description, quantity, unit_size,
--     unit_price_cents, extended_cents
--   rup_sales_records: invoice_id, product_id, season, created_by,
--     compliance_status ['compliant' in CHECK], buyer_certification_number
-- ============================================================================

DO $smoke$
DECLARE
  v_admin    uuid;
  v_suffix   text := substr(md5(random()::text), 1, 8);
  v_customer uuid;
  v_product  uuid;
  v_invoice  uuid;
  v_version  text;
  v_lic_num  text;
  v_n        int;
  v_status   text;
  v_created  timestamptz;
  v_season   int;
  v_row      record;
  v_uid      uuid;
  v_pricing  jsonb;
  v_order    uuid;
  v_line     uuid;
  v_delivery uuid;
  v_ditem    uuid;
  v_role     text;
BEGIN
  -- --------------------------------------------------------------------
  -- 0a. Preconditions + auth as a real active admin
  -- --------------------------------------------------------------------
  IF EXISTS (
    SELECT 1 FROM accounting_periods
    WHERE status = 'closed' AND CURRENT_DATE BETWEEN period_start AND period_end
  ) THEN
    RAISE EXCEPTION 'SMOKE_SETUP: CURRENT_DATE falls in a CLOSED accounting period - post_invoice cannot run today';
  END IF;

  SELECT id INTO v_admin FROM profiles
  WHERE role = 'admin' AND is_active = true
  ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: no active admin profile found';
  END IF;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- --------------------------------------------------------------------
  -- S0. Grant-matrix probes (also guards against running pre-apply)
  -- --------------------------------------------------------------------
  IF NOT has_function_privilege('authenticated', 'public.generate_rup_sales_records(uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: S0 authenticated lost EXECUTE - the role check inside the function is the gate since 20260707040000';
  END IF;
  IF has_function_privilege('anon', 'public.generate_rup_sales_records(uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: S0 anon has EXECUTE on generate_rup_sales_records';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.generate_rup_sales_records(uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: S0 service_role lost EXECUTE on generate_rup_sales_records';
  END IF;
  IF NOT has_function_privilege('postgres', 'public.generate_rup_sales_records(uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: S0 owner postgres lost EXECUTE on generate_rup_sales_records';
  END IF;
  SELECT count(*) INTO v_n
  FROM pg_proc p, aclexplode(p.proacl) a
  WHERE p.proname = 'generate_rup_sales_records'
    AND p.pronamespace = 'public'::regnamespace
    AND a.grantee = 0 AND a.privilege_type = 'EXECUTE';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: S0 PUBLIC still has an EXECUTE acl entry';
  END IF;

  -- --------------------------------------------------------------------
  -- 0b. Synthetic [SMOKE] fixtures, as owner, BEFORE any role switch
  --     (a draft chemical_sale invoice with one RUP line + a valid license,
  --      so S3 exercises the 'compliant' branch end-to-end)
  -- --------------------------------------------------------------------
  INSERT INTO customers (farm_name)
  VALUES ('[SMOKE] RUP Revoke Farm ' || v_suffix)
  RETURNING id INTO v_customer;

  INSERT INTO products (product_name, is_rup, epa_registration, signal_word, product_form, inventory_unit)
  VALUES ('[SMOKE] RUP Product ' || v_suffix, true, '999999-99999', 'Warning', 'liquid', 'Gal')
  RETURNING id INTO v_product;

  -- A product needs a cost before it can be sold: price it the governed way.
  v_pricing := public.preview_product_pricing_changes('product_page', NULL,
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'row_version', 1, 'pricing_mode', 'price_driven',
      'new_cost', '3.00', 'tier1_price', '5.00', 'tier2_price', '5.00', 'tier3_price', '5.00')),
    v_admin, 'smoke-rup-revoke-price-preview-' || v_suffix);
  PERFORM public.apply_product_pricing_change_set((v_pricing->>'change_set_id')::uuid, v_pricing->>'request_fingerprint',
    v_admin, 'smoke-rup-revoke-price-apply-' || v_suffix);

  v_lic_num := 'SMK-LIC-' || v_suffix;
  INSERT INTO applicator_licenses (customer_id, license_number, license_type, holder_name, issued_date, expiry_date, is_active)
  VALUES (v_customer, v_lic_num, 'private', '[SMOKE] Holder ' || v_suffix, CURRENT_DATE - 30, CURRENT_DATE + 365, true);

  -- A draft the real way: an order and delivery, then complete_delivery leaves the draft invoice
  -- (a product line may only be billed for delivered goods).
  INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
  VALUES (v_product, 'Main Warehouse', 100, 0, 'Gal');
  INSERT INTO orders (order_number, customer_id, status, booking_draw, salesman_id)
  VALUES ('SMK-RUP-' || v_suffix, v_customer, 'confirmed', false, v_admin)
  RETURNING id INTO v_order;
  INSERT INTO order_items (order_id, product_id, product_name, price_per_unit, cost_per_unit,
    total_units_needed, total_price, profit, net_margin, quantity_delivered, quantity_remaining)
  VALUES (v_order, v_product, '[SMOKE] RUP Product ' || v_suffix, 5, 3, 10, 50, 20, 40, 0, 10)
  RETURNING id INTO v_line;
  INSERT INTO deliveries (delivery_number, order_id, customer_id, scheduled_date, status, created_by)
  VALUES ('SMK-RUP-DEL-' || v_suffix, v_order, v_customer, CURRENT_DATE, 'scheduled', v_admin)
  RETURNING id INTO v_delivery;
  INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size)
  VALUES (v_delivery, v_line, v_product, 10, 0, 'Gal')
  RETURNING id INTO v_ditem;
  UPDATE deliveries SET status = 'in_progress' WHERE id = v_delivery;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM public.complete_delivery(v_delivery, 'No proof — recorded by office', v_admin,
      jsonb_build_object(v_ditem, 10), NULL, NULL, 'smoke-rup-revoke-complete-' || v_suffix, NULL, 'no_proof', '[SMOKE] no signature');
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'SMOKE_SETUP: complete_delivery failed: % (%)', SQLERRM, SQLSTATE;
  END;
  RESET ROLE;
  SELECT id INTO v_invoice FROM invoices WHERE delivery_id = v_delivery AND deleted_at IS NULL AND status = 'draft';
  IF v_invoice IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: complete_delivery left no draft invoice';
  END IF;

  -- --------------------------------------------------------------------
  -- S1. authenticated direct call by a role that may not -> refused by name
  -- --------------------------------------------------------------------
  FOREACH v_role IN ARRAY ARRAY['driver', 'applicator', 'entity_recipient', 'no active profile'] LOOP
    IF v_role = 'no active profile' THEN
      v_uid := gen_random_uuid();
    ELSE
      SELECT id INTO v_uid FROM profiles WHERE role = v_role AND is_active ORDER BY created_at LIMIT 1;
      IF v_uid IS NULL THEN
        RAISE EXCEPTION 'SMOKE_SETUP: no active % profile found', v_role;
      END IF;
    END IF;
    BEGIN
      PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
      SET LOCAL ROLE authenticated;
      PERFORM public.generate_rup_sales_records(v_invoice, NULL);
      RAISE EXCEPTION 'SMOKE_FAIL: S1 direct call by % was ALLOWED', v_role;
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM LIKE 'SMOKE_FAIL%' THEN RAISE; END IF;
      IF SQLERRM <> 'Not authorized to generate RUP sales records' THEN
        RAISE EXCEPTION 'SMOKE_FAIL: S1 expected the role refusal for %, got % (%)', v_role, SQLERRM, SQLSTATE;
      END IF;
    END;
  END LOOP;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- --------------------------------------------------------------------
  -- S2. anon (real role, anon claims) direct call -> 42501
  -- --------------------------------------------------------------------
  BEGIN
    PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
    SET LOCAL ROLE anon;
    PERFORM public.generate_rup_sales_records(v_invoice, NULL);
    RAISE EXCEPTION 'SMOKE_FAIL: S2 anon direct call was ALLOWED (expected 42501)';
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL; -- expected; rollback also restores the admin claims set in 0a
    WHEN OTHERS THEN
      IF SQLERRM LIKE 'SMOKE_FAIL%' THEN RAISE; END IF;
      RAISE EXCEPTION 'SMOKE_FAIL: S2 expected 42501 insufficient_privilege, got % (%)', SQLERRM, SQLSTATE;
  END;

  -- No-write assert: the two denied probes inserted NOTHING
  SELECT count(*) INTO v_n FROM rup_sales_records WHERE invoice_id = v_invoice;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: % rup_sales_records row(s) exist after denied probes - the grant gate is leaking writes', v_n;
  END IF;

  -- --------------------------------------------------------------------
  -- S3. The legit caller: post_invoice AS ROLE authenticated (real UI path).
  --     Its SECDEF body runs as owner postgres, so the internal
  --     generate_rup_sales_records call must still work post-revoke.
  -- --------------------------------------------------------------------
  -- Read as owner: the version helper is not executable by authenticated (20261022022000).
  v_version := public._invoice_post_version(v_invoice);
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM public.post_invoice(v_invoice, v_version, 'smoke-rup-revoke-post-' || v_suffix);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'SMOKE_FAIL: S3 post_invoice as authenticated/admin failed post-revoke: % (%)', SQLERRM, SQLSTATE;
  END;
  RESET ROLE; -- the successful sub-block's SET LOCAL ROLE persists; restore owner

  SELECT status, created_at INTO v_status, v_created FROM invoices WHERE id = v_invoice;
  IF v_status IS DISTINCT FROM 'posted' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: S3 invoice status = %, expected posted', v_status;
  END IF;

  SELECT count(*) INTO v_n FROM rup_sales_records WHERE invoice_id = v_invoice;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: S3 expected exactly 1 RUP row, found %', v_n;
  END IF;

  SELECT season, created_by, compliance_status, buyer_certification_number
  INTO v_row
  FROM rup_sales_records
  WHERE invoice_id = v_invoice AND product_id = v_product;
  v_season := CASE
    WHEN EXTRACT(MONTH FROM v_created) >= 10 THEN EXTRACT(YEAR FROM v_created)::int + 1
    ELSE EXTRACT(YEAR FROM v_created)::int
  END;
  IF v_row.created_by IS DISTINCT FROM v_admin
     OR v_row.compliance_status IS DISTINCT FROM 'compliant'
     OR v_row.buyer_certification_number IS DISTINCT FROM v_lic_num
     OR v_row.season IS DISTINCT FROM v_season THEN
    RAISE EXCEPTION 'SMOKE_FAIL: S3 RUP row wrong (created_by=%, compliance=%, cert=%, season=% vs expected %, %, %, %)',
      v_row.created_by, v_row.compliance_status, v_row.buyer_certification_number, v_row.season,
      v_admin, 'compliant', v_lic_num, v_season;
  END IF;

  -- --------------------------------------------------------------------
  -- S4. The allowed callers really can run it: each re-run returns 0 (dedup).
  -- --------------------------------------------------------------------
  FOREACH v_role IN ARRAY ARRAY['admin', 'sales_rep', 'office'] LOOP
    SELECT id INTO v_uid FROM profiles WHERE role = v_role AND is_active ORDER BY created_at LIMIT 1;
    IF v_uid IS NULL THEN
      RAISE EXCEPTION 'SMOKE_SETUP: no active % profile found', v_role;
    END IF;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
    BEGIN
      SET LOCAL ROLE authenticated;
      v_n := public.generate_rup_sales_records(v_invoice, NULL);
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'SMOKE_FAIL: S4 % call failed: % (%)', v_role, SQLERRM, SQLSTATE;
    END;
    RESET ROLE;
    IF v_n <> 0 THEN
      RAISE EXCEPTION 'SMOKE_FAIL: S4 % re-run inserted % row(s), expected 0 (dedup)', v_role, v_n;
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  BEGIN
    SET LOCAL ROLE service_role;
    v_n := public.generate_rup_sales_records(v_invoice, NULL);
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'SMOKE_FAIL: S4 service_role call failed: % (%)', SQLERRM, SQLSTATE;
  END;
  RESET ROLE;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: S4 service_role re-run inserted % row(s), expected 0 (dedup)', v_n;
  END IF;

  -- --------------------------------------------------------------------
  -- All scenarios correct - force rollback of everything above.
  -- --------------------------------------------------------------------
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
