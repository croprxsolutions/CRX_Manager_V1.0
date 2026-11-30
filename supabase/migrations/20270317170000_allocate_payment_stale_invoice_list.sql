-- Written 2026-11-29. Apply status is tracked in docs/reference/migrations.d/.
--
-- WHAT: Record Payments must never post a check against an invoice list that changed after the clerk allocated it
--   (a page left open, a re-pick of the same farm, another user paying, writing off, voiding, deleting or posting an
--   invoice for that customer). allocate_payment gains one optional input, p_expected_open_invoices jsonb DEFAULT NULL:
--   the open invoices the screen showed, each {invoice_id, balance_cents}. When it is sent, the function locks the
--   customer's open invoices (posted or overdue, balance above zero, not deleted: the screen's own list query) and,
--   in a later statement, compares those the caller may read (invoices_select, mirrored: an admin all, a sales rep
--   the ones they created or sell) with it. Any difference refuses the whole call (STALE_INVOICE_LIST). A malformed
--   list, or an allocation to an invoice not on it, is refused too (STALE_INVOICE_LIST_INVALID, 22023). Nothing is
--   written either way. When it is not sent the function behaves exactly as before, so Invoice Detail and screens
--   already deployed are unchanged.
--   The check runs after the idempotency replay, so a retry of a payment that already saved still returns its saved
--   result; the list is deliberately not part of the request fingerprint (a refreshed list must not block that replay).
--   Contract: docs/plans/2026-11-29-apply-payment-stale-invoice-list-CONTRACT.md.
-- HOW: adding an input changes the signature, so the 10-argument function is dropped and the 11-argument one created
--   in this transaction with the same body plus one block (the postflight proves the new body minus that block is
--   byte-identical to the pinned old body), the same owner, SECURITY DEFINER, search_path and grants. No SQL function
--   calls allocate_payment (checked 2026-11-29); PostgREST callers pass named arguments and keep working.
-- Timing: the comparison reads everything committed before it; a change to a locked invoice waits for this payment.
--   An invoice that becomes open after the comparison (posted, restored or moved in by a transaction that commits
--   later) is ordered after this payment: the payment matched the list that was true when it compared, and leaves
--   that invoice untouched. Pre-existing, unchanged: payment versions use MAX(version) + 1 under the existing
--   allocation_sets constraints.
-- ROLLBACK: a new forward migration dropping the 11-argument function and re-creating the 10-argument one from the
--   pinned 20261103220000 body (md5 4d71e3abd778d2728fecf05f35269026), with this migration's grants. No data changes.
-- ============================================================================

SET LOCAL lock_timeout = '10s';

DO $preflight$
DECLARE
  v_fn record;
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'allocate_payment') <> 1
     OR to_regprocedure('public.allocate_payment(uuid,bigint,text,text,text,date,text,jsonb,uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'STALE_LIST_PREFLIGHT: allocate_payment overload drift';
  END IF;
  SELECT * INTO v_fn FROM pg_proc WHERE oid = 'public.allocate_payment(uuid,bigint,text,text,text,date,text,jsonb,uuid,text)'::regprocedure;
  IF md5(replace(v_fn.prosrc, chr(13), '')) <> '4d71e3abd778d2728fecf05f35269026'
     OR pg_get_userbyid(v_fn.proowner) <> 'postgres' OR NOT v_fn.prosecdef
     OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
     OR v_fn.proacl::text IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}' THEN
    RAISE EXCEPTION 'STALE_LIST_PREFLIGHT: allocate_payment body or contract drift; re-review before applying';
  END IF;
  -- The comparison mirrors this exact read rule (the one invoices policy for reads).
  IF (SELECT string_agg(policyname || ':' || permissive || ':' || cmd || ':' || COALESCE(qual, ''), '|' ORDER BY policyname)
        FROM pg_policies WHERE schemaname = 'public' AND tablename = 'invoices' AND cmd IN ('SELECT', 'ALL'))
     IS DISTINCT FROM 'invoices_select:PERMISSIVE:SELECT:(is_admin() OR (created_by = ( SELECT auth.uid() AS uid)) OR (salesman_id = ( SELECT auth.uid() AS uid)))' THEN
    RAISE EXCEPTION 'STALE_LIST_PREFLIGHT: the invoices read policy is not the reviewed one; re-check which invoices the comparison counts';
  END IF;
END;
$preflight$;

DROP FUNCTION public.allocate_payment(uuid, bigint, text, text, text, date, text, jsonb, uuid, text);

CREATE FUNCTION public.allocate_payment(p_customer_id uuid, p_total_cents bigint, p_payment_method text, p_reference_number text DEFAULT NULL::text, p_check_number text DEFAULT NULL::text, p_payment_date date DEFAULT NULL::date, p_notes text DEFAULT NULL::text, p_allocations jsonb DEFAULT '[]'::jsonb, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_expected_open_invoices jsonb DEFAULT NULL::jsonb)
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
    SELECT 1 FROM profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')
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
                 AND (is_admin() OR created_by = v_actor OR salesman_id = v_actor)) cur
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

ALTER FUNCTION public.allocate_payment(uuid,bigint,text,text,text,date,text,jsonb,uuid,text,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.allocate_payment(uuid,bigint,text,text,text,date,text,jsonb,uuid,text,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.allocate_payment(uuid,bigint,text,text,text,date,text,jsonb,uuid,text,jsonb) TO authenticated, service_role;

DO $postflight$
DECLARE
  v_fn record;
  v_block constant text := '
  -- Stale invoice list (Mason, 2026-11-29): when the screen sends the open invoices it allocated against, they
  -- must still be exactly this customer''s open invoices the caller may read, at those balances, or nothing is saved.
  IF p_expected_open_invoices IS NOT NULL THEN
  DECLARE
    v_stale_locked uuid[];
  BEGIN
    IF jsonb_typeof(p_expected_open_invoices) <> ''array'' THEN
      RAISE EXCEPTION ''STALE_INVOICE_LIST_INVALID: the invoice list sent is not a list'' USING ERRCODE = ''22023'';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_expected_open_invoices) e
      WHERE jsonb_typeof(e) <> ''object''
         OR jsonb_typeof(e->''invoice_id'') IS DISTINCT FROM ''string''
         OR jsonb_typeof(e->''balance_cents'') IS DISTINCT FROM ''number''
    ) THEN
      RAISE EXCEPTION ''STALE_INVOICE_LIST_INVALID: each invoice sent needs an invoice_id and a balance_cents'' USING ERRCODE = ''22023'';
    END IF;
    -- A separate statement, so no cast below meets a value that is not an id or a whole number of cents.
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_expected_open_invoices) e
      WHERE (e->>''invoice_id'') !~* ''^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$''
         OR (e->>''balance_cents'') !~ ''^[0-9]{1,18}$''
    ) THEN
      RAISE EXCEPTION ''STALE_INVOICE_LIST_INVALID: an invoice sent has an invalid id or balance'' USING ERRCODE = ''22023'';
    END IF;
    IF (SELECT count(*) <> count(DISTINCT (e->>''invoice_id'')::uuid) FROM jsonb_array_elements(p_expected_open_invoices) e) THEN
      RAISE EXCEPTION ''STALE_INVOICE_LIST_INVALID: an invoice is listed twice'' USING ERRCODE = ''22023'';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_allocations) a
       WHERE (a->>''amount_cents'')::bigint > 0
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_expected_open_invoices) e
                          WHERE (e->>''invoice_id'')::uuid = (a->>''invoice_id'')::uuid)
    ) THEN
      RAISE EXCEPTION ''STALE_INVOICE_LIST_INVALID: an allocated invoice is not in the invoice list sent'' USING ERRCODE = ''22023'';
    END IF;

    -- Lock the customer''s open invoices, then compare in a later statement: in READ COMMITTED that statement reads
    -- everything committed before it, and a change to a locked invoice waits until this payment ends. An open invoice
    -- the lock did not take (it opened in between) counts as a change. One that becomes open after the comparison is
    -- ordered after this payment, which leaves it untouched. NO KEY UPDATE: balances and status wait, child rows do not.
    SELECT coalesce(array_agg(l.id), ''{}'') INTO v_stale_locked
      FROM (SELECT id FROM invoices
             WHERE customer_id = p_customer_id AND status IN (''posted'', ''overdue'') AND balance_cents > 0
               AND deleted_at IS NULL
             ORDER BY id
               FOR NO KEY UPDATE) l;

    -- The screen lists only what invoices_select lets the caller read (an admin all; a sales rep the invoices they
    -- created or sell), so the comparison mirrors that rule; the preflight pins it.
    IF EXISTS (
      SELECT 1
        FROM (SELECT id, balance_cents FROM invoices
               WHERE customer_id = p_customer_id AND status IN (''posted'', ''overdue'') AND balance_cents > 0
                 AND deleted_at IS NULL
                 AND (is_admin() OR created_by = v_actor OR salesman_id = v_actor)) cur
        FULL JOIN (SELECT (e->>''invoice_id'')::uuid AS id, (e->>''balance_cents'')::bigint AS balance_cents
                     FROM jsonb_array_elements(p_expected_open_invoices) e) sent
          ON sent.id = cur.id
       WHERE cur.id IS NULL OR sent.id IS NULL OR sent.balance_cents IS DISTINCT FROM cur.balance_cents
          OR cur.id <> ALL (v_stale_locked)
    ) THEN
      RAISE EXCEPTION ''STALE_INVOICE_LIST: this customer''''s open invoices changed after the payment was allocated; nothing was saved'';
    END IF;
  END;
  END IF;
';
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'allocate_payment') <> 1
     OR to_regprocedure('public.allocate_payment(uuid,bigint,text,text,text,date,text,jsonb,uuid,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'STALE_LIST_POSTFLIGHT: allocate_payment overload drift';
  END IF;
  SELECT * INTO v_fn FROM pg_proc WHERE oid = 'public.allocate_payment(uuid,bigint,text,text,text,date,text,jsonb,uuid,text,jsonb)'::regprocedure;
  -- The literal's own line ends are stripped too, so a CRLF checkout of this file applies the same.
  IF position(replace(v_block, chr(13), '') IN replace(v_fn.prosrc, chr(13), '')) = 0
     OR md5(replace(replace(v_fn.prosrc, chr(13), ''), replace(v_block, chr(13), ''), '')) <> '4d71e3abd778d2728fecf05f35269026'
     OR pg_get_userbyid(v_fn.proowner) <> 'postgres' OR NOT v_fn.prosecdef
     OR v_fn.provolatile <> 'v'
     OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
     OR v_fn.proacl::text IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}' THEN
    RAISE EXCEPTION 'STALE_LIST_POSTFLIGHT: allocate_payment body or contract is not the expected one';
  END IF;
END;
$postflight$;
