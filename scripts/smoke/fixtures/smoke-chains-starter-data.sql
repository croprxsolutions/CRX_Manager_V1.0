-- Invented starter data for prove-smoke-chains-real-schema.mjs: people, farms, vendors, products and one sent quote, so a
-- chain that borrows "any active product" or "any rep" finds one and fails only for its own reasons.
-- Loaded once into the throwaway database, as supabase_admin, after undo-paths/harness.mjs seedUsers(). Never run it elsewhere.

INSERT INTO auth.users (id, email, raw_user_meta_data)
SELECT ('7e000000-0000-4000-8000-0000000000' || n)::uuid, 'prover-' || n || '@example.invalid',
       jsonb_build_object('full_name', '[PROVER] ' || role || ' ' || n, 'role', role)
  FROM (VALUES ('a5', 'admin'), ('a6', 'sales_rep'), ('a7', 'sales_rep'), ('a8', 'driver'), ('a9', 'applicator'),
               ('b1', 'office'), ('b2', 'entity_recipient')) AS u(n, role)
 ORDER BY n;

SET session_replication_role = replica;
UPDATE public.profiles p SET role = u.raw_user_meta_data->>'role', is_active = true
  FROM auth.users u WHERE u.id = p.id AND u.email LIKE 'prover-%@example.invalid';
INSERT INTO public.customers (id, farm_name, is_active, created_at, assigned_sales_rep) VALUES
  ('7e000000-0000-4000-8000-0000000000c1', '[PROVER] Unit Farm', true, now() - interval '3 minutes', '7e000000-0000-4000-8000-0000000000a6'),
  ('7e000000-0000-4000-8000-0000000000c2', '[PROVER] Unit Landlord', true, now() - interval '2 minutes', '7e000000-0000-4000-8000-0000000000a7'),
  ('7e000000-0000-4000-8000-0000000000c3', '[PROVER] Third Farm', true, now() - interval '1 minute', '7e000000-0000-4000-8000-0000000000a6');
INSERT INTO public.vendors (id, name) VALUES
  ('7e000000-0000-4000-8000-0000000000d1', '[PROVER] Vendor One'),
  ('7e000000-0000-4000-8000-0000000000d2', '[PROVER] Vendor Two'),
  ('7e000000-0000-4000-8000-0000000000d3', 'Van Diest Supply');
UPDATE public.warehouses SET is_active = true WHERE name = 'Main Warehouse';
INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true
  WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
SET session_replication_role = origin;

-- Products are priced through the app's own preview and apply calls, signed in as the first admin. The fifth has no stock row.
-- Fixed ids that sort first: many chains take the first active product by id, and must get the same one on every run.
SET ROLE postgres;
DO $$
DECLARE v_admin uuid; v_p uuid; v_res jsonb; r record; v_quoted record;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  FOR r IN SELECT * FROM (VALUES (1, 'Governed Product 1', '6.00'), (2, 'Governed Product 2', '8.00'), (3, 'Governed Product 3', '9.00'),
      (4, 'Governed Product 4', '24.00'), (5, 'Product Without Stock Row', '7.00')) AS t(n, label, cost) LOOP
    PERFORM set_config('crx.pricing_mode', '', true);
    INSERT INTO products (id, product_name, unit_size, product_form, inventory_unit, created_at)
      VALUES (('00000000-0000-4000-8000-0000000000f' || r.n)::uuid, '[PROVER] ' || r.label, 'Gal', 'liquid', 'Gal', now() - make_interval(hours => 10 - r.n)) RETURNING id INTO v_p;
    v_res := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', v_p, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p), 'pricing_mode', 'margin_driven',
      'new_cost', r.cost, 'tier1_margin_percent', '20', 'tier2_margin_percent', '25', 'tier3_margin_percent', '30',
      'change_reason', 'prover seed')), v_admin, 'prv-seed-preview-' || r.n);
    PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'prv-seed-apply-' || r.n);
    IF r.n < 5 THEN
      INSERT INTO inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
        SELECT v_p, 'Main Warehouse', 'Gal', 100000, 0, 0 WHERE NOT EXISTS (SELECT 1 FROM inventory WHERE product_id = v_p);
    END IF;
  END LOOP;
  -- One sent quote, for the chains that borrow an existing one.
  SELECT * INTO v_quoted FROM products WHERE product_name = '[PROVER] Governed Product 1';
  v_res := save_quote(NULL, jsonb_build_object('quote_number', 'PROVER-Q1', 'customer_id', '7e000000-0000-4000-8000-0000000000c1',
      'status', 'draft', 'tier', 1, 'commission_split', '{"splits": []}'::jsonb),
    jsonb_build_array(jsonb_build_object('section_name', 'S', 'sort_order', 0, 'items', jsonb_build_array(jsonb_build_object(
      'product_id', v_quoted.id, 'sort_order', 0, 'calc_mode', 'units_direct', 'total_units_needed', 10,
      'price_per_unit', v_quoted.tier1_price, 'current_cost', v_quoted.current_cost, 'unit_size', 'Gal', 'acres', 0)))), v_admin, 'prv-seed-quote-1');
  PERFORM create_quote_version((v_res->>'quote_id')::uuid, v_admin, 'presented', 'prv-seed-quote-send-1', (v_res->>'row_version')::bigint);
END $$;
RESET ROLE;
