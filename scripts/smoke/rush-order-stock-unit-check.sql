-- T1.6: what New Order shows as a rush line's unit is what the database does with it (src/lib/changeProductText.ts:
-- ownUnit and rushRefusedText; the same products are in changeProductText.test.ts). A rush line is saved in the stock
-- unit, and a product whose unit size is another unit than its stock unit is refused.
-- Run on a local database with the current schema, never on live (it uses order numbers, which a rollback does not
-- return): psql -v ON_ERROR_STOP=1 -f this file. Rolls back.
BEGIN;
DO $smoke$
DECLARE
  v_admin uuid := gen_random_uuid();
  v_customer uuid := gen_random_uuid();
  v_product uuid;
  v_case record;
  v_order jsonb;
  v_saved text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_admin, 'zz-rush-unit@example.test');
  INSERT INTO public.profiles (id, email, full_name, role, is_active) VALUES (v_admin, 'zz-rush-unit@example.test', 'ZZ Rush Unit', 'admin', true);
  INSERT INTO public.customers (id, farm_name, assigned_tier, default_commission_split) VALUES (v_customer, 'ZZ Test Farms (fake)', 1, '{"splits":[]}');
  -- oz and fl oz are both a liquid ounce in the real unit list; a local test list can hold oz as another type.
  INSERT INTO public.unit_conversions (unit, factor_oz, unit_type) VALUES ('oz', 1, 'liquid'), ('fl oz', 1, 'liquid')
    ON CONFLICT (unit) DO UPDATE SET factor_oz = EXCLUDED.factor_oz, unit_type = EXCLUDED.unit_type;
  SET LOCAL session_replication_role = origin;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  FOR v_case IN SELECT * FROM (VALUES
    ('gal', 'Gal', 'Gal'), ('', 'Gal', 'Gal'), (NULL, 'Lb', 'Lb'), ('Unit', 'Ea', 'Ea'), ('fl oz', 'oz', 'oz'),
    ('2.5 gal', 'Gal', NULL), ('oz', 'Dry oz', NULL), ('Lb', 'Gal', NULL)) AS c(unit_size, stock, saved)
  LOOP
    v_product := gen_random_uuid();
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.products (id, product_name, product_form, unit_size, inventory_unit, is_active)
      VALUES (v_product, 'ZZ Rush Unit (fake) ' || v_product, CASE WHEN v_case.stock IN ('Lb', 'Dry oz') THEN 'dry' ELSE 'liquid' END, v_case.unit_size, v_case.stock, true);
    SET LOCAL session_replication_role = origin;
    BEGIN
      v_order := public.create_rush_order(p_customer_id => v_customer, p_performed_by => v_admin, p_idempotency_key => gen_random_uuid()::text,
        p_items => jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 10)));
      SELECT unit_size INTO STRICT v_saved FROM public.order_items WHERE order_id = (v_order->>'order_id')::uuid;
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM NOT LIKE 'LINE_UNIT_NOT_STOCK_UNIT:%' THEN RAISE; END IF;
      v_saved := NULL;
    END;
    IF v_saved IS DISTINCT FROM v_case.saved THEN
      RAISE EXCEPTION 'RUSH_UNIT_SMOKE: unit size "%", stock unit "%": expected %, got %', v_case.unit_size, v_case.stock,
        COALESCE(v_case.saved, 'a refusal'), COALESCE(v_saved, 'a refusal');
    END IF;
  END LOOP;
  RAISE NOTICE 'RUSH_UNIT_SMOKE_PASS: 8 products';
END;
$smoke$;
ROLLBACK;
