-- Container only. Creating counts uses a sequence, even with terminal rollback.
DO $smoke$
DECLARE
  v_before boolean := current_setting('crx.retire_2954_before', true) IS NOT DISTINCT FROM 'on';
  v_admin uuid := auth.uid();
  v_product uuid := gen_random_uuid();
  v_other_product uuid := gen_random_uuid();
  v_stock uuid := gen_random_uuid();
  v_other_stock uuid := gen_random_uuid();
  v_open_stock uuid := gen_random_uuid();
  v_ordinary_stock uuid := gen_random_uuid();
  v_zero_stock uuid := gen_random_uuid();
  v_completed uuid;
  v_open uuid;
  v_line uuid;
  v_other_line uuid;
  v_open_line uuid;
  v_revision bigint;
  v_saved_line jsonb;
  v_saved_open_line jsonb;
  v_saved_open_count jsonb;
  v_ledger_count bigint;
  v_receipt jsonb;
BEGIN
  -- The prover signs in before running this; anywhere else, sign in as an active admin.
  IF v_admin IS NULL THEN
    SELECT id INTO v_admin FROM public.profiles WHERE is_active AND role = 'admin' ORDER BY created_at, id LIMIT 1;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_admin AND is_active AND role = 'admin') THEN
    RAISE EXCEPTION 'FAIL: smoke requires the seeded admin';
  END IF;

  INSERT INTO public.products (id, product_name, is_active, product_form, inventory_unit) VALUES
    (v_product, '[SMOKE 2954] counted product', true, 'liquid', 'Gal'),
    (v_other_product, '[SMOKE 2954] second counted product', true, 'liquid', 'Gal');
  INSERT INTO public.inventory (id, product_id, location, quantity_available, quantity_prebooked, quantity_on_order) VALUES
    (v_stock, v_product, '[SMOKE 2954] Completed', 5, 0, 0),
    (v_other_stock, v_other_product, '[SMOKE 2954] Completed', 10, 0, 0),
    (v_open_stock, v_product, '[SMOKE 2954] Open', 0, 0, 0),
    (v_ordinary_stock, v_product, '[SMOKE 2954] Ordinary', 0, 0, 0),
    (v_zero_stock, v_product, '[SMOKE 2954] Zero variance', 0, 0, 0);

  SET LOCAL ROLE authenticated;
  v_completed := (public.create_cycle_count('[SMOKE 2954] Completed', NULL, v_admin, '2954-create-completed')->>'cycle_count_id')::uuid;
  v_open := (public.create_cycle_count('[SMOKE 2954] Open', NULL, v_admin, '2954-create-open')->>'cycle_count_id')::uuid;
  SELECT id INTO STRICT v_line FROM public.cycle_count_items WHERE cycle_count_id = v_completed AND inventory_id = v_stock;
  SELECT id INTO STRICT v_other_line FROM public.cycle_count_items WHERE cycle_count_id = v_completed AND inventory_id = v_other_stock;
  SELECT id INTO STRICT v_open_line FROM public.cycle_count_items WHERE cycle_count_id = v_open AND inventory_id = v_open_stock;
  PERFORM public.update_cycle_count_item(v_line, 0, 'Empty at count', v_admin, '2954-save-first');
  PERFORM public.update_cycle_count_item(v_other_line, 12, NULL, v_admin, '2954-save-second');
  PERFORM public.update_cycle_count_item(v_open_line, 0, NULL, v_admin, '2954-save-open');
  SELECT item_revision INTO STRICT v_revision FROM public.cycle_counts WHERE id = v_completed;
  PERFORM public.complete_cycle_count(v_completed, v_admin, '2954-complete', v_revision);
  RESET ROLE;

  SELECT to_jsonb(i) INTO STRICT v_saved_line FROM public.cycle_count_items i WHERE i.id = v_line;
  SELECT to_jsonb(i) INTO STRICT v_saved_open_line FROM public.cycle_count_items i WHERE i.id = v_open_line;
  SELECT to_jsonb(c) INTO STRICT v_saved_open_count FROM public.cycle_counts c WHERE c.id = v_open;
  SELECT count(*) INTO v_ledger_count FROM public.inventory_transactions WHERE product_id IN (v_product, v_other_product);
  IF (SELECT quantity_available FROM public.inventory WHERE id = v_stock) IS DISTINCT FROM 0
     OR (SELECT quantity_available FROM public.inventory WHERE id = v_other_stock) IS DISTINCT FROM 12
     OR NOT EXISTS (SELECT 1 FROM public.cycle_count_items WHERE id = v_line AND product_id = v_product
                    AND inventory_id = v_stock AND expected_qty = 5 AND counted_qty = 0 AND variance = -5) THEN
    RAISE EXCEPTION 'FAIL: completion did not create the expected stock and count history';
  END IF;

  -- A privileged edit with the stock row still present must still hit the completed-line lock.
  BEGIN
    UPDATE public.cycle_count_items SET inventory_id = NULL WHERE id = v_line;
    RAISE EXCEPTION 'FAIL: a completed count line accepted a manual unlink';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'CYCLE_COUNT_NOT_IN_PROGRESS' THEN RAISE; END IF;
  END;

  IF v_before THEN
    BEGIN
      SET LOCAL ROLE authenticated;
      PERFORM public.retire_inventory_item(v_stock, v_admin, '2954-retire-completed');
      RAISE EXCEPTION 'FAIL: baseline should refuse retirement via the stock foreign key';
    EXCEPTION WHEN foreign_key_violation THEN
      IF SQLERRM NOT LIKE '%cycle_count_items%' THEN RAISE; END IF;
    END;
    IF (SELECT to_jsonb(i) FROM public.cycle_count_items i WHERE i.id = v_line) IS DISTINCT FROM v_saved_line
       OR NOT EXISTS (SELECT 1 FROM public.inventory WHERE id = v_stock)
       OR (SELECT count(*) FROM public.inventory_transactions WHERE product_id IN (v_product, v_other_product)) <> v_ledger_count THEN
      RAISE EXCEPTION 'FAIL: failed baseline retirement changed stock, count history or the ledger';
    END IF;
  ELSE
    SET LOCAL ROLE authenticated;
    v_receipt := public.retire_inventory_item(v_stock, v_admin, '2954-retire-completed');
    IF v_receipt->>'success' IS DISTINCT FROM 'true'
       OR public.retire_inventory_item(v_stock, v_admin, '2954-retire-completed') IS DISTINCT FROM v_receipt THEN
      RAISE EXCEPTION 'FAIL: retirement or exact replay failed';
    END IF;
    RESET ROLE;
    IF EXISTS (SELECT 1 FROM public.inventory WHERE id = v_stock)
       OR (SELECT to_jsonb(i) FROM public.cycle_count_items i WHERE i.id = v_line)
          IS DISTINCT FROM jsonb_set(v_saved_line, '{inventory_id}', 'null'::jsonb)
       OR (SELECT item_revision FROM public.cycle_counts WHERE id = v_completed) IS DISTINCT FROM v_revision THEN
      RAISE EXCEPTION 'FAIL: retirement must remove stock and preserve every other count field and its revision';
    END IF;
    v_ledger_count := v_ledger_count + 1;
    IF (SELECT count(*) FROM public.inventory_transactions WHERE product_id IN (v_product, v_other_product)) <> v_ledger_count THEN
      RAISE EXCEPTION 'FAIL: completed row retirement must write one ledger entry';
    END IF;

    -- A replacement at the original location must not receive any part of the old count's reversal.
    INSERT INTO public.inventory (product_id, location, quantity_available)
      VALUES (v_product, '[SMOKE 2954] Completed', 7);
    BEGIN
      SET LOCAL ROLE authenticated;
      PERFORM public.reverse_completed_cycle_count(v_completed, v_admin, '2954-reverse-missing');
      RAISE EXCEPTION 'FAIL: reversing a count with a detached variance should refuse';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE 'This count cannot be reversed because a stock row it adjusted is no longer available.%' THEN RAISE; END IF;
    END;
    IF (SELECT status FROM public.cycle_counts WHERE id = v_completed) IS DISTINCT FROM 'completed'
       OR (SELECT quantity_available FROM public.inventory WHERE id = v_other_stock) IS DISTINCT FROM 12
       OR (SELECT quantity_available FROM public.inventory WHERE product_id = v_product AND location = '[SMOKE 2954] Completed') IS DISTINCT FROM 7
       OR (SELECT count(*) FROM public.inventory_transactions WHERE product_id IN (v_product, v_other_product)) <> v_ledger_count
       OR EXISTS (SELECT 1 FROM public.idempotency_keys WHERE idempotency_key = '2954-reverse-missing') THEN
      RAISE EXCEPTION 'FAIL: refused reversal changed stock, status, ledger or retry state';
    END IF;

    BEGIN
      SET LOCAL ROLE authenticated;
      PERFORM public.retire_inventory_item(v_open_stock, v_admin, '2954-retire-open');
      RAISE EXCEPTION 'FAIL: retiring a stock row on an open count should refuse';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'This stock row is on an open cycle count. Finish or cancel the count first.' THEN RAISE; END IF;
    END;
    IF (SELECT to_jsonb(i) FROM public.cycle_count_items i WHERE i.id = v_open_line) IS DISTINCT FROM v_saved_open_line
       OR (SELECT to_jsonb(c) FROM public.cycle_counts c WHERE c.id = v_open) IS DISTINCT FROM v_saved_open_count
       OR (SELECT quantity_available FROM public.inventory WHERE id = v_open_stock) IS DISTINCT FROM 0
       OR (SELECT count(*) FROM public.inventory_transactions WHERE product_id IN (v_product, v_other_product)) <> v_ledger_count
       OR EXISTS (SELECT 1 FROM public.idempotency_keys WHERE idempotency_key = '2954-retire-open') THEN
      RAISE EXCEPTION 'FAIL: refusing open count retirement must roll back every effect';
    END IF;

    -- After cancellation the very same retirement key can run, preserving the cancelled line.
    SET LOCAL ROLE authenticated;
    PERFORM public.cancel_cycle_count(v_open, v_admin, '2954-cancel-open');
    v_receipt := public.retire_inventory_item(v_open_stock, v_admin, '2954-retire-open');
    RESET ROLE;
    IF v_receipt->>'success' IS DISTINCT FROM 'true'
       OR (SELECT to_jsonb(i) FROM public.cycle_count_items i WHERE i.id = v_open_line)
          IS DISTINCT FROM jsonb_set(v_saved_open_line, '{inventory_id}', 'null'::jsonb) THEN
      RAISE EXCEPTION 'FAIL: retiring after cancellation must preserve the count line';
    END IF;

    -- A detached line with zero variance performed no stock adjustment to undo.
    SET LOCAL ROLE authenticated;
    v_open := (public.create_cycle_count('[SMOKE 2954] Zero variance', NULL, v_admin, '2954-create-zero')->>'cycle_count_id')::uuid;
    SELECT id INTO STRICT v_open_line FROM public.cycle_count_items WHERE cycle_count_id = v_open AND inventory_id = v_zero_stock;
    PERFORM public.update_cycle_count_item(v_open_line, 0, NULL, v_admin, '2954-save-zero');
    SELECT item_revision INTO STRICT v_revision FROM public.cycle_counts WHERE id = v_open;
    PERFORM public.complete_cycle_count(v_open, v_admin, '2954-complete-zero', v_revision);
    PERFORM public.retire_inventory_item(v_zero_stock, v_admin, '2954-retire-zero');
    RESET ROLE;
    SELECT count(*) INTO v_ledger_count FROM public.inventory_transactions WHERE product_id = v_product;
    SET LOCAL ROLE authenticated;
    PERFORM public.reverse_completed_cycle_count(v_open, v_admin, '2954-reverse-zero');
    RESET ROLE;
    IF (SELECT status FROM public.cycle_counts WHERE id = v_open) IS DISTINCT FROM 'cancelled'
       OR EXISTS (SELECT 1 FROM public.inventory WHERE product_id = v_product AND location = '[SMOKE 2954] Zero variance')
       OR (SELECT count(*) FROM public.inventory_transactions WHERE product_id = v_product) <> v_ledger_count THEN
      RAISE EXCEPTION 'FAIL: reversing a detached zero-variance line should change only the count';
    END IF;
  END IF;

  SET LOCAL ROLE authenticated;
  v_receipt := public.retire_inventory_item(v_ordinary_stock, v_admin, '2954-retire-ordinary');
  RESET ROLE;
  IF v_receipt->>'success' IS DISTINCT FROM 'true' OR EXISTS (SELECT 1 FROM public.inventory WHERE id = v_ordinary_stock) THEN
    RAISE EXCEPTION 'FAIL: ordinary stock retirement must still work';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
