-- #3559. Both writers reach _check_duplicate_receipt_20261213 under the same customer lock.
DO $smoke$
DECLARE
  v_actor uuid;
  v_ach_key text := gen_random_uuid()::text;
  v_customer uuid := gen_random_uuid();
  v_key text := gen_random_uuid()::text;
  v_split_key text := gen_random_uuid()::text;
  v_detail text;
  v_token text;
  v_split_token text;
  v_result jsonb;
  v_replay jsonb;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
  -- Under SET LOCAL ROLE postgres the signup trigger ignores role metadata.
  SELECT id INTO v_actor FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'SMOKE_FAIL: active admin required'; END IF;
  INSERT INTO public.customers (id, farm_name, is_active)
  VALUES (v_customer, 'Invented Receipt Farm ' || v_customer, true);
  PERFORM set_config('request.jwt.claim.sub', v_actor::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_actor, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  v_result := public.allocate_payment(v_customer, 10001, 'ach', '78251', p_idempotency_key => v_ach_key);
  v_replay := public.allocate_payment(v_customer, 10001, 'ach', '78251', p_idempotency_key => v_ach_key);
  IF v_result->>'success' IS DISTINCT FROM 'true' OR v_result->>'allocation_set_id' IS NULL
     OR v_replay IS DISTINCT FROM v_result
     OR (SELECT count(*) FROM public.allocation_sets WHERE customer_id = v_customer) <> 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: ACH retry must return the original receipt with one allocation set';
  END IF;
  -- A separate deposit may have the same amount and reference.
  PERFORM public.allocate_payment(v_customer, 10001, 'ach', '78251', p_idempotency_key => gen_random_uuid()::text);
  -- Earlier ACH rows must not block a check. An earlier check must not block a wire.
  PERFORM public.allocate_payment(v_customer, 10001, 'check', '78251', p_idempotency_key => gen_random_uuid()::text);
  PERFORM public.allocate_payment(v_customer, 10001, 'wire', '78251', p_idempotency_key => gen_random_uuid()::text);
  BEGIN
    PERFORM public.allocate_payment(v_customer, 10001, 'check', '#78251', p_idempotency_key => v_key);
    RAISE EXCEPTION 'SMOKE_FAIL: duplicate payment saved';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'DUPLICATE_CHECK_RECEIPT:%' THEN RAISE; END IF;
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
    v_token := v_detail::jsonb->>'match_token';
    IF nullif(v_token, '') IS NULL OR v_detail::jsonb->>'match_count' IS DISTINCT FROM '1' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: expected one matching check and a token';
    END IF;
  END;
  BEGIN
    PERFORM public.allocate_payment(v_customer, 10001, 'check', '#78251',
      p_idempotency_key => gen_random_uuid()::text, p_confirm_duplicate_token => v_token);
    RAISE EXCEPTION 'SMOKE_FAIL: confirmation transferred to another key';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'DUPLICATE_CHECK_RECEIPT:%' THEN RAISE; END IF;
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
    IF coalesce(v_detail::jsonb->>'match_token', '') IN ('', v_token) THEN
      RAISE EXCEPTION 'SMOKE_FAIL: key change needs a fresh token';
    END IF;
  END;

  BEGIN
    PERFORM public.create_prepay_check_splits(v_customer, '78251', '[{"amount_cents":10001}]', v_actor, v_split_key, 10001);
    RAISE EXCEPTION 'SMOKE_FAIL: duplicate prepay saved';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'DUPLICATE_CHECK_RECEIPT:%' THEN RAISE; END IF;
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
    v_split_token := v_detail::jsonb->>'match_token';
    IF nullif(v_split_token, '') IS NULL THEN RAISE EXCEPTION 'SMOKE_FAIL: missing prepay token'; END IF;
  END;
  BEGIN
    PERFORM public.create_prepay_check_splits(v_customer, '78251', '[{"amount_cents":6000},{"amount_cents":4001}]',
      v_actor, v_split_key, 10001, v_split_token);
    RAISE EXCEPTION 'SMOKE_FAIL: confirmation transferred to edited splits';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'DUPLICATE_CHECK_RECEIPT:%' THEN RAISE; END IF;
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
    IF coalesce(v_detail::jsonb->>'match_token', '') IN ('', v_split_token) THEN
      RAISE EXCEPTION 'SMOKE_FAIL: changed splits need a fresh token';
    END IF;
  END;

  -- The payment screens make the first attempt day explicit on confirmation.
  v_result := public.allocate_payment(v_customer, 10001, 'check', '#78251',
    p_payment_date => v_today, p_idempotency_key => v_key, p_confirm_duplicate_token => v_token);
  v_replay := public.allocate_payment(v_customer, 10001, 'check', '#78251',
    p_payment_date => v_today, p_idempotency_key => v_key, p_confirm_duplicate_token => v_token);
  RESET ROLE;
  IF v_result->>'success' IS DISTINCT FROM 'true' OR v_replay IS DISTINCT FROM v_result
     OR (SELECT count(*) FROM public.allocation_sets WHERE customer_id = v_customer AND payment_method = 'ach') <> 2
     OR (SELECT count(*) FROM public.allocation_sets WHERE customer_id = v_customer AND payment_method = 'check') <> 2
     OR EXISTS (SELECT FROM public.prepay_credits WHERE customer_id = v_customer AND source_type = 'check') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: receipt or replay count';
  END IF;
  IF (SELECT count(*) FROM public.activity_feed WHERE customer_id = v_customer
        AND event_type = 'duplicate_check_recorded_anyway' AND performed_by = v_actor) <> 1
     OR (SELECT count(*) FROM public.financial_audit_log WHERE entity_id = (v_result->>'allocation_set_id')::uuid
        AND operation_type = 'payment_allocated' AND new_values->>'duplicate_check_override' = 'true') <> 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: expected one override in each log';
  END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
