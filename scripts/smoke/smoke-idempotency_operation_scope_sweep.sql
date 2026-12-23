-- ============================================================================
-- SMOKE TEST (rolled back by design): an idempotency receipt is honored only by
-- the operation that wrote it (representative function: batch_post_invoices,
-- one of the functions of the 2026-06-11 operation-scoping sweep)
-- ----------------------------------------------------------------------------
-- batch_post_invoices takes [{invoice_id, expected_version}] and keeps a bound
-- receipt since 20261022022000_post_binds_reviewed_invoice_version.
--   SCENARIO A (cross-operation collision): a receipt stored under a DIFFERENT
--     operation with the SAME key is never returned as this function's result.
--     The call is refused IDEMPOTENCY_CROSS_OP_KEY_REUSE and the foreign row is
--     left as it was.
--   SCENARIO B (own duplicate IS honored): the same request sent again with the
--     same key returns the stored response without doing the work again (the
--     stored response is swapped for a marker, so only a replay can return it).
--   The batch names one invoice id that does not exist, so no business row is
--   needed: that item is reported in 'failed' and nothing is posted.
--
-- HOW TO RUN: execute this whole file as a SINGLE statement as
-- postgres/service_role. The DO block ALWAYS ends with RAISE EXCEPTION
-- 'SMOKE_PASS_ROLLBACK' - every row created here is rolled back. ANY other
-- terminal error text = a real failure.
--
-- Auth: a REAL active admin profile id selected at runtime, set in
-- request.jwt.claims for the transaction.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_key_xop text := '[SMOKE]-idemscope-xop-' || gen_random_uuid();
  v_key_own text := '[SMOKE]-idemscope-own-' || gen_random_uuid();
  v_items jsonb := jsonb_build_array(jsonb_build_object(
    'invoice_id', gen_random_uuid(), 'expected_version', 'smoke-no-such-version'));
  v_foreign jsonb := jsonb_build_object('smoke_sentinel', 'foreign-operation cached result - must never be honored');
  v_marker jsonb := jsonb_build_object('smoke_sentinel', 'own-operation cached response');
  v_res jsonb;
BEGIN
  SELECT id INTO v_admin
    FROM profiles
    WHERE role = 'admin' AND is_active = true
    ORDER BY created_at
    LIMIT 1;
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: no active admin profile found';
  END IF;
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text,
    true
  );

  -- ----------------------------------------------------- SCENARIO A --------
  INSERT INTO idempotency_keys (idempotency_key, operation, result)
  VALUES (v_key_xop, '[SMOKE] smoke_other_operation', v_foreign);

  BEGIN
    v_res := public.batch_post_invoices(v_items, v_key_xop);
    RAISE EXCEPTION
      'SMOKE_FAIL: a key used by another operation was accepted by batch_post_invoices - returned %', v_res;
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'SMOKE_FAIL%' THEN RAISE; END IF;
    IF SQLERRM NOT LIKE 'IDEMPOTENCY_CROSS_OP_KEY_REUSE:%' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: scenario A unexpected error (wanted IDEMPOTENCY_CROSS_OP_KEY_REUSE): %', SQLERRM;
    END IF;
  END;
  IF NOT EXISTS (SELECT 1 FROM idempotency_keys
                  WHERE idempotency_key = v_key_xop AND operation = '[SMOKE] smoke_other_operation'
                    AND result = v_foreign) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the refused call changed the other operation''s receipt';
  END IF;

  -- ----------------------------------------------------- SCENARIO B --------
  v_res := public.batch_post_invoices(v_items, v_key_own);
  IF (v_res ->> 'success') IS DISTINCT FROM 'false'
     OR (v_res ->> 'count') IS DISTINCT FROM '0'
     OR jsonb_array_length(v_res -> 'failed') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'SMOKE_SETUP: the first batch should report one failed item - got %', v_res;
  END IF;
  UPDATE idempotency_keys
     SET result = jsonb_set(result, '{response}', v_marker)
   WHERE idempotency_key = v_key_own AND operation = 'batch_post_invoices';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SMOKE_FAIL: batch_post_invoices stored no receipt under its own operation';
  END IF;

  v_res := public.batch_post_invoices(v_items, v_key_own);
  IF v_res IS DISTINCT FROM v_marker THEN
    RAISE EXCEPTION 'SMOKE_FAIL: own-duplicate call did not return the stored response - got %', v_res;
  END IF;

  RAISE NOTICE 'IDEMSCOPE SMOKE: scenario A (another operation''s key refused) PASS; scenario B (own duplicate honored) PASS';
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
