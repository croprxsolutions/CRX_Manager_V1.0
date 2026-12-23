-- Who may save, send and restore a quote, and from which copy of it. Everything rolls back.
--   1. A rep works only on their own quotes; an admin on any; field workers on none.
--   2. A screen that loaded an older copy cannot save, send or restore over a newer one.
--   3. A new quote starts as a draft; a rep cannot put another rep's name on a quote.
--   4. A first send needs a quantity on every line, and today's price or a price typed on the line.
--   5. What was sent stays readable: its cost cannot be rewritten and its price history cannot be changed.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_rep2 uuid; v_worker uuid; v_customer uuid; v_p uuid; v_p2 uuid; v_quote uuid; v_other_quote uuid; v_version uuid;
  v_rv bigint; v_item uuid; v_other_section uuid;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_err text; v_case record; v_payload jsonb; v_sections jsonb; v_blank jsonb;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep FROM profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep2 FROM profiles WHERE role = 'sales_rep' AND is_active AND id <> v_rep ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_worker FROM profiles WHERE role IN ('applicator', 'driver') AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  INSERT INTO customers (farm_name) VALUES ('[SMOKE] Edit Send ' || v_tag) RETURNING id INTO v_customer;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Edit Send A ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Edit Send B ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p2;
  v_res := preview_product_pricing_changes('product_page', NULL, (
    SELECT jsonb_agg(jsonb_build_object('product_id', p.id, 'row_version', p.pricing_version, 'pricing_mode', 'margin_driven',
      'new_cost', '6.00', 'tier1_margin_percent', '40', 'tier2_margin_percent', '40', 'tier3_margin_percent', '40',
      'change_reason', 'Rollback smoke edit send setup')) FROM products p WHERE p.id IN (v_p, v_p2)), v_admin, 'smk-qes-p1-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-qes-a1-' || v_tag);

  v_payload := jsonb_build_object('quote_number', '[SMOKE] QES-' || v_tag, 'customer_id', v_customer, 'status', 'draft', 'tier', 1,
    'commission_split', '{"splits": []}'::jsonb);
  v_sections := jsonb_build_array(jsonb_build_object('section_name', 'Booked', 'sort_order', 0, 'items', jsonb_build_array(jsonb_build_object(
    'product_id', v_p, 'sort_order', 0, 'calc_mode', 'units_direct', 'total_units_needed', 30, 'unit_size', 'gal', 'acres', 0))));
  v_blank := jsonb_set(v_sections, '{0,items,0,total_units_needed}', '0');

  -- The admin's own quote (the one others must not touch) and the rep's quote with an unfilled quantity.
  v_res := save_quote(NULL, jsonb_set(v_payload, '{quote_number}', to_jsonb('[SMOKE] QES2-' || v_tag)), v_sections, v_admin, 'smk-qes-s0-' || v_tag);
  v_other_quote := (v_res->>'quote_id')::uuid;
  SELECT id INTO STRICT v_other_section FROM quote_sections WHERE quote_id = v_other_quote;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  v_res := save_quote(NULL, v_payload, v_blank, v_rep, 'smk-qes-s1-' || v_tag);
  v_quote := (v_res->>'quote_id')::uuid;
  v_rv := (v_res->>'row_version')::bigint;

  -- 4: no quantity, no send.
  v_err := NULL;
  BEGIN PERFORM create_quote_version(v_quote, v_rep, 'presented', 'smk-qes-v0-' || v_tag, v_rv);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  IF v_err IS NULL OR v_err NOT LIKE 'QUOTE_FIRST_SEND_NOT_READY%has no units needed set%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a quote with no quantity was sent: %', COALESCE(v_err, 'it was allowed');
  END IF;
  v_res := save_quote(v_quote, v_payload || jsonb_build_object('row_version_expected', v_rv), v_sections, v_rep, 'smk-qes-s2-' || v_tag);
  v_rv := (v_res->>'row_version')::bigint;

  -- 4: the catalog price moved after the last save, so the customer would be sent an old price.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_res := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', v_p, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p), 'pricing_mode', 'margin_driven',
      'new_cost', '9.00', 'tier1_margin_percent', '40', 'tier2_margin_percent', '40', 'tier3_margin_percent', '40',
      'change_reason', 'Rollback smoke edit send price move')), v_admin, 'smk-qes-p2-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-qes-a2-' || v_tag);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  v_err := NULL;
  BEGIN PERFORM create_quote_version(v_quote, v_rep, 'presented', 'smk-qes-v1-' || v_tag, v_rv);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  IF v_err IS NULL OR v_err NOT LIKE 'QUOTE_FIRST_SEND_NOT_READY%is at $10.00, not today''s tier 1 price of $15.00%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a quote was first sent at an outdated price: %', COALESCE(v_err, 'it was allowed');
  END IF;
  v_res := save_quote(v_quote, v_payload || jsonb_build_object('row_version_expected', v_rv), v_sections, v_rep, 'smk-qes-s3-' || v_tag);
  v_rv := (v_res->>'row_version')::bigint;
  IF (SELECT total_price FROM quotes WHERE id = v_quote) IS DISTINCT FROM 450::numeric THEN
    RAISE EXCEPTION 'SMOKE_FAIL: saving again must take today''s $15 price (30 units, $450)';
  END IF;

  -- 1, 2 and 3: refusals before the send.
  FOR v_case IN
    SELECT * FROM (VALUES
      ('another rep sends it',      v_rep2, 'NOT_QUOTE_OWNER%'),
      ('a field worker sends it',   v_worker, 'INSUFFICIENT_ROLE%'),
      ('sending an old copy',       v_rep, 'QUOTE_STALE_WRITE%'),
      ('another rep saves it',      v_rep2, 'NOT_QUOTE_OWNER%'),
      ('a field worker saves one',  v_worker, 'INSUFFICIENT_ROLE%'),
      ('saving an old copy',        v_rep, 'QUOTE_STALE_WRITE%'),
      ('a new quote already sent',  v_rep, 'New quotes must start with status draft%'),
      ('another rep''s name on it', v_rep, 'QUOTE_REP_NOT_ALLOWED%'),
      ('a draft saved as accepted', v_rep, 'Invalid status transition: draft -> accepted%'),
      ('an unknown booking level',  v_rep, 'CONFIDENCE_INVALID%')
    ) AS c(label, actor, expected)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
    v_err := NULL;
    BEGIN
      CASE v_case.label
        WHEN 'another rep sends it' THEN
          PERFORM create_quote_version(v_quote, v_rep2, 'presented', 'smk-qes-x1-' || v_tag, v_rv);
        WHEN 'a field worker sends it' THEN
          PERFORM create_quote_version(v_quote, v_worker, 'presented', 'smk-qes-x2-' || v_tag, v_rv);
        WHEN 'sending an old copy' THEN
          PERFORM create_quote_version(v_quote, v_rep, 'presented', 'smk-qes-x3-' || v_tag, v_rv - 1);
        WHEN 'another rep saves it' THEN
          PERFORM save_quote(v_quote, v_payload || jsonb_build_object('row_version_expected', v_rv), v_sections, v_rep2, 'smk-qes-x4-' || v_tag);
        WHEN 'a field worker saves one' THEN
          PERFORM save_quote(NULL, v_payload || '{"quote_number": "[SMOKE] QES9"}', v_sections, v_worker, 'smk-qes-x5-' || v_tag);
        WHEN 'saving an old copy' THEN
          PERFORM save_quote(v_quote, v_payload || jsonb_build_object('row_version_expected', v_rv - 1), v_sections, v_rep, 'smk-qes-x6-' || v_tag);
        WHEN 'a new quote already sent' THEN
          PERFORM save_quote(NULL, v_payload || jsonb_build_object('quote_number', '[SMOKE] QES8', 'status', 'sent'), v_sections, v_rep, 'smk-qes-x7-' || v_tag);
        WHEN 'another rep''s name on it' THEN
          PERFORM save_quote(v_quote, v_payload || jsonb_build_object('row_version_expected', v_rv, 'salesman_id', v_rep2), v_sections, v_rep, 'smk-qes-x8-' || v_tag);
        WHEN 'a draft saved as accepted' THEN
          PERFORM save_quote(v_quote, v_payload || jsonb_build_object('row_version_expected', v_rv, 'status', 'accepted'), v_sections, v_rep, 'smk-qes-x9-' || v_tag);
        WHEN 'an unknown booking level' THEN
          PERFORM save_quote(v_quote, v_payload || jsonb_build_object('row_version_expected', v_rv), jsonb_set(v_sections, '{0,confidence}', '"certain"'), v_rep, 'smk-qes-x10-' || v_tag);
      END CASE;
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: (%) expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;

  -- 1 and 4: an admin may save the rep's quote, and a price typed on the line may be sent.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_res := save_quote(v_quote, v_payload || jsonb_build_object('row_version_expected', v_rv),
    jsonb_set(v_sections, '{0,items,0,price_override}', '14'), v_admin, 'smk-qes-s4-' || v_tag);
  v_rv := (v_res->>'row_version')::bigint;

  -- The send works for its own rep; a retry gives back the same version and a reused key is refused.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  v_res := create_quote_version(v_quote, v_rep, 'presented', 'smk-qes-send-' || v_tag, v_rv);
  v_version := (v_res->>'version_id')::uuid;
  IF (create_quote_version(v_quote, v_rep, 'presented', 'smk-qes-send-' || v_tag, v_rv)->>'version_id')::uuid IS DISTINCT FROM v_version
     OR (SELECT count(*) FROM quote_versions WHERE quote_id = v_quote) <> 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: retrying the same send made a second version';
  END IF;
  SELECT row_version INTO v_rv FROM quotes WHERE id = v_quote;
  SELECT id INTO STRICT v_item FROM quote_items WHERE quote_id = v_quote;

  -- 1, 2 and 5: refusals after the send.
  FOR v_case IN
    SELECT * FROM (VALUES
      ('the send key reused',         v_rep, 'IDEMPOTENCY_PAYLOAD_CONFLICT%'),
      ('another rep restores it',     v_rep2, 'NOT_QUOTE_OWNER%'),
      ('a field worker restores it',  v_worker, 'INSUFFICIENT_ROLE%'),
      ('restoring over a newer copy', v_rep, 'QUOTE_STALE_WRITE%'),
      ('another quote''s version',    v_admin, 'Version not found%'),
      ('rewriting the quoted cost',   v_admin, 'QUOTE_ITEM_COST_SNAPSHOT_IMMUTABLE%'),
      ('swapping the product',        v_admin, 'QUOTE_ITEM_PRODUCT_IMMUTABLE%'),
      ('moving a line to a quote',    v_admin, 'QUOTE_ITEM_QUOTE_IMMUTABLE%'),
      ('a line in a foreign section', v_admin, 'QUOTE_ITEM_SECTION_FOREIGN%')
    ) AS c(label, actor, expected)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
    v_err := NULL;
    BEGIN
      CASE v_case.label
        WHEN 'the send key reused' THEN
          PERFORM create_quote_version(v_quote, v_rep, 'email', 'smk-qes-send-' || v_tag, v_rv);
        WHEN 'another rep restores it' THEN
          PERFORM restore_quote_version(v_quote, v_version, v_rep2, 'smk-qes-y1-' || v_tag, v_rv);
        WHEN 'a field worker restores it' THEN
          PERFORM restore_quote_version(v_quote, v_version, v_worker, 'smk-qes-y2-' || v_tag, v_rv);
        WHEN 'restoring over a newer copy' THEN
          PERFORM restore_quote_version(v_quote, v_version, v_rep, 'smk-qes-y3-' || v_tag, v_rv - 1);
        WHEN 'another quote''s version' THEN
          PERFORM restore_quote_version(v_other_quote, v_version, v_admin, 'smk-qes-y4-' || v_tag, (SELECT row_version FROM quotes WHERE id = v_other_quote));
        WHEN 'rewriting the quoted cost' THEN
          UPDATE quote_items SET cost_at_quote_cents = 1 WHERE id = v_item;
        WHEN 'swapping the product' THEN
          UPDATE quote_items SET product_id = v_p2 WHERE id = v_item;
        WHEN 'moving a line to a quote' THEN
          UPDATE quote_items SET quote_id = v_other_quote WHERE id = v_item;
        WHEN 'a line in a foreign section' THEN
          UPDATE quote_items SET section_id = v_other_section WHERE id = v_item;
      END CASE;
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: (%) expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;

  -- The rep then quotes 20 units instead, and restoring the sent version brings back 30 at $14.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  v_res := save_quote(v_quote, v_payload || jsonb_build_object('row_version_expected', v_rv, 'status', 'sent'),
    jsonb_set(jsonb_set(v_sections, '{0,items,0,price_override}', '14'), '{0,items,0,total_units_needed}', '20'), v_rep, 'smk-qes-s5-' || v_tag);
  IF (SELECT total_price FROM quotes WHERE id = v_quote) IS DISTINCT FROM 280::numeric THEN
    RAISE EXCEPTION 'SMOKE_FAIL: 20 units at the typed $14 must be $280';
  END IF;
  PERFORM restore_quote_version(v_quote, v_version, v_rep, 'smk-qes-restore-' || v_tag, (v_res->>'row_version')::bigint);
  IF (SELECT total_price FROM quotes WHERE id = v_quote) IS DISTINCT FROM 420::numeric THEN
    RAISE EXCEPTION 'SMOKE_FAIL: restoring the sent version must bring back 30 units at $14 ($420)';
  END IF;
  SELECT id INTO STRICT v_item FROM quote_items WHERE quote_id = v_quote;

  -- 5: price history is append only.
  INSERT INTO quote_price_changes (quote_id, quote_item_id, product_id, old_price_cents, new_price_cents, changed_by)
  VALUES (v_quote, v_item, v_p, 1500, 1400, v_admin);
  v_err := NULL;
  BEGIN UPDATE quote_price_changes SET new_price_cents = 1300 WHERE quote_id = v_quote; EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  IF v_err IS NULL OR v_err NOT LIKE 'QUOTE_PRICE_HISTORY_APPEND_ONLY%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a recorded price change was rewritten: %', COALESCE(v_err, 'it was allowed');
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
