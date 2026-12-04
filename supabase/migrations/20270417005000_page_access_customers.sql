-- =============================================================================
-- #2976 / KI-119: Customers Page Access on saves
--
-- WHY: Settings > Page Access governs Customers saves at the database boundary.
-- WHAT: Enforce Customers access after the original actor and role checks and
-- before the retry lookup. Apply the same check to existing direct write
-- policies. Address/contact writers are confined to Customer screens. Call Lists
-- reads contacts and writes interactions, so it keeps its existing access.
-- Address write grants stay as they were. Contacts have no DELETE policy.
-- Read policies, role tests, rep self-assignment, and other RPCs are preserved.
-- The boolean helper reads only the caller's own active profile. Its definer
-- context keeps the authorization result independent of caller profile RLS.
-- ROLLBACK: New forward migration restoring the two pinned function definitions
-- and the prior write policy expressions, then dropping caller_page_allowed(text).
-- =============================================================================

DO $preflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
      WHERE p.oid = to_regprocedure('public._require_page_access(text)'))
     IS DISTINCT FROM 'f8d14bb0f4929894eea830a8cf723aba' THEN
    RAISE EXCEPTION 'PREFLIGHT_PAGE_ACCESS_HELPER_DRIFT: expected the 20270228210000 body';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
      WHERE p.oid = to_regprocedure('public.save_customer(uuid,jsonb,jsonb,uuid,text)'))
     IS DISTINCT FROM 'f5e2dd7d6d038c7d49e55c9c0d05b30b' THEN
    RAISE EXCEPTION 'PREFLIGHT_SAVE_CUSTOMER_DRIFT: expected the 20261013220000 body';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public._require_page_access(p_page text)
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_role text;
  v_denied text[];
BEGIN
  IF p_page IS NULL OR p_page NOT IN ('reports', 'sales-reports', 'inventory', 'customers') THEN
    RAISE EXCEPTION 'PAGE_ACCESS_UNKNOWN_PAGE: %', p_page;
  END IF;
  -- The caller's own active profile: no user, no profile or an inactive one is refused below.
  SELECT p.role, p.denied_pages INTO v_role, v_denied
    FROM public.profiles p
   WHERE p.id = auth.uid() AND p.is_active = true;
  IF v_role = 'admin' THEN
    RETURN;
  END IF;
  -- These calls allow admins and sales reps only. For 'customers' this also refuses Office, which src/appPages.tsx
  -- shows the Customers page: harmless while save_customer refuses Office first (INSUFFICIENT_ROLE). If #2971 lets
  -- Office save customers, widen this rule in the same change.
  IF v_role IS DISTINCT FROM 'sales_rep' OR p_page = ANY (COALESCE(v_denied, ARRAY[]::text[])) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: %', p_page USING ERRCODE = '42501';
  END IF;
END;
$function$;

COMMENT ON FUNCTION public._require_page_access(text) IS
  'KI-119: raises PAGE_ACCESS_DENIED unless the active caller is an admin, or a sales rep without p_page in profiles.denied_pages. Pages: reports, sales-reports, inventory, customers. Reveals only the caller''s own access.';

CREATE FUNCTION public.caller_page_allowed(p_page text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE((
    SELECT p.role = 'admin' OR NOT COALESCE(p_page = ANY(p.denied_pages), false)
    FROM public.profiles p
    WHERE p.id = (SELECT auth.uid()) AND p.is_active = true
      -- Known page keys only: a misspelled key fails closed.
      AND p_page IN ('reports', 'sales-reports', 'inventory', 'customers')
  ), false);
$function$;

REVOKE ALL ON FUNCTION public.caller_page_allowed(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.caller_page_allowed(text) TO authenticated;

COMMENT ON FUNCTION public.caller_page_allowed(text) IS
  'Checks Page Access for the caller''s own active profile: true for an active admin, or for any other active role without p_page in denied_pages; false for an unknown page key. It does not check role: use it alongside each policy''s role and row checks.';

-- From 20260206174345 (INSERT/self-assignment and address DELETE) and
-- 20261013220000 (UPDATE and child writes). ALTER POLICY preserves command and roles.
ALTER POLICY customers_insert ON public.customers
  WITH CHECK (
    (public.is_admin() OR (public.is_sales_rep() AND assigned_sales_rep = (SELECT auth.uid())))
    AND (SELECT public.caller_page_allowed('customers'))
  );
ALTER POLICY customers_update ON public.customers
  USING ((public.is_admin() OR public.is_sales_rep()) AND (SELECT public.caller_page_allowed('customers')))
  WITH CHECK ((public.is_admin() OR public.is_sales_rep()) AND (SELECT public.caller_page_allowed('customers')));

ALTER POLICY addresses_insert ON public.customer_addresses
  WITH CHECK ((public.is_admin() OR public.is_sales_rep()) AND (SELECT public.caller_page_allowed('customers')));
ALTER POLICY addresses_update ON public.customer_addresses
  USING ((public.is_admin() OR public.is_sales_rep()) AND (SELECT public.caller_page_allowed('customers')))
  WITH CHECK ((public.is_admin() OR public.is_sales_rep()) AND (SELECT public.caller_page_allowed('customers')));
ALTER POLICY addresses_delete ON public.customer_addresses
  USING (public.is_admin() AND (SELECT public.caller_page_allowed('customers')));

ALTER POLICY customer_contacts_insert ON public.customer_contacts
  WITH CHECK ((public.is_admin() OR public.is_sales_rep()) AND (SELECT public.caller_page_allowed('customers')));
ALTER POLICY customer_contacts_update ON public.customer_contacts
  USING ((public.is_admin() OR public.is_sales_rep()) AND (SELECT public.caller_page_allowed('customers')))
  WITH CHECK ((public.is_admin() OR public.is_sales_rep()) AND (SELECT public.caller_page_allowed('customers')));

-- CREATE OR REPLACE preserves the existing ownership and execute grants.
CREATE OR REPLACE FUNCTION public.save_customer(p_customer_id uuid, p_customer_payload jsonb, p_addresses jsonb, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_role text;
  v_customer_id uuid;
  v_is_new boolean := (p_customer_id IS NULL);
  v_incoming_ids uuid[];
  v_result jsonb;
  v_existing jsonb;
  v_cached_customer_id uuid;
  v_cached_row_version bigint;
  v_old_commission_split jsonb;
  v_old_row_version bigint;
  v_expected_row_version bigint;
  v_request_fingerprint text;
  v_stored_sales_rep uuid;
  v_stored_row_version bigint;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  SELECT role INTO v_actor_role
  FROM profiles
  WHERE id = v_actor
    AND is_active = true
    AND role IN ('admin', 'sales_rep');
  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  PERFORM public._require_page_access('customers');

  v_request_fingerprint := md5(jsonb_build_object(
    'customer_id', p_customer_id,
    'customer_payload', p_customer_payload,
    'addresses', p_addresses,
    'performed_by', p_performed_by
  )::text);

  -- Ownership gates run BEFORE the idempotency early-return (Codex P2, 2026-07-17):
  -- check_idempotency is not actor/customer-scoped, so a cached result must never
  -- be released to an actor the gates below would reject.
  IF v_actor_role <> 'admin' THEN
    IF v_is_new THEN
      -- Mirrors customers_insert WITH CHECK: a sales rep may only create
      -- customers assigned to themselves; NULL/absent is rejected too.
      IF (p_customer_payload->>'assigned_sales_rep')::uuid IS DISTINCT FROM v_actor THEN
        RAISE EXCEPTION 'REP_MUST_SELF_ASSIGN';
      END IF;
    ELSE
      -- Reps edit ANY customer (Mason, 2026-10-13; 20261013220000 removed the
      -- customer-owner test). Only an admin changes who a customer is
      -- assigned to: the edit page always sends the loaded assigned_sales_rep
      -- back, so it is compared with the STORED value (an absent key leaves the
      -- column untouched). FOR UPDATE holds the row lock through the
      -- customer/address DML so a concurrent reassignment can't slip between
      -- this check and the UPDATE. The commission split rule (admin or the
      -- customer's own rep) is enforced by customers_guard_rep_edit_20261013.
      -- A page loaded before the row changed is left to the CUSTOMER_STALE_WRITE
      -- check below (reload dialog) instead of reading as a reassignment.
      SELECT assigned_sales_rep, row_version
        INTO v_stored_sales_rep, v_stored_row_version
        FROM customers
       WHERE id = p_customer_id
       FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'CUSTOMER_NOT_FOUND';
      END IF;
      IF p_customer_payload ? 'assigned_sales_rep'
         AND (p_customer_payload->>'assigned_sales_rep')::uuid IS DISTINCT FROM v_stored_sales_rep
         AND (p_customer_payload->>'row_version_expected') IS NOT DISTINCT FROM v_stored_row_version::text THEN
        RAISE EXCEPTION 'REP_CANNOT_REASSIGN';
      END IF;
    END IF;
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'save_customer');
    IF v_existing IS NOT NULL THEN
      -- Bind the replay to the cached target (Codex r2, 2026-07-17):
      -- check_idempotency is scoped only by key+operation, so the cached result
      -- must name the same customer as this request before it is released (same
      -- pattern as save_purchase_order's replay). Reps may edit any customer
      -- (Mason, 2026-10-13), so there is no ownership re-check here any more.
      v_cached_customer_id := NULLIF(v_existing->>'customer_id', '')::uuid;
      IF v_cached_customer_id IS NULL THEN
        RAISE EXCEPTION 'SAVE_CUSTOMER_RESULT_INVALID';
      END IF;
      IF p_customer_id IS NOT NULL
         AND p_customer_id IS DISTINCT FROM v_cached_customer_id THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_CONFLICT';
      END IF;
      IF v_existing->>'_request_fingerprint' IS DISTINCT FROM v_request_fingerprint THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_CONFLICT';
      END IF;
      IF jsonb_typeof(v_existing->'row_version') <> 'number'
         OR (v_existing->>'row_version') !~ '^(0|[1-9][0-9]*)$' THEN
        RAISE EXCEPTION 'SAVE_CUSTOMER_RESULT_INVALID';
      END IF;
      v_cached_row_version := (v_existing->>'row_version')::bigint;
      SELECT row_version
        INTO v_old_row_version
      FROM customers
      WHERE id = v_cached_customer_id
      FOR UPDATE;
      IF NOT FOUND OR v_old_row_version IS DISTINCT FROM v_cached_row_version THEN
        RAISE EXCEPTION 'CUSTOMER_STALE_WRITE: customer changed after the saved request completed — reload to review the current customer before continuing';
      END IF;
      RETURN v_existing;
    END IF;
  END IF;

  IF p_customer_payload ? 'default_commission_split'
     AND p_customer_payload->'default_commission_split' IS NOT NULL
     AND p_customer_payload->'default_commission_split' <> 'null'::jsonb THEN
    PERFORM public.validate_commission_split_json(p_customer_payload->'default_commission_split');
  END IF;

  IF v_is_new THEN
    INSERT INTO customers (
      farm_name, contact_name, phone, email, billing_address,
      assigned_tier, assigned_sales_rep, total_acres, corn_acres,
      soybean_acres, other_acres, payment_terms,
      default_commission_split, notes, is_active,
      parent_customer_id, credit_limit_cents,
      finance_charge_rate, finance_charge_enabled, finance_charge_grace_days,
      default_application_service_id
    ) VALUES (
      p_customer_payload->>'farm_name',
      NULLIF(p_customer_payload->>'contact_name', ''),
      NULLIF(p_customer_payload->>'phone', ''),
      NULLIF(p_customer_payload->>'email', ''),
      NULLIF(p_customer_payload->>'billing_address', ''),
      COALESCE((p_customer_payload->>'assigned_tier')::integer, 1),
      (p_customer_payload->>'assigned_sales_rep')::uuid,
      (p_customer_payload->>'total_acres')::numeric,
      (p_customer_payload->>'corn_acres')::numeric,
      (p_customer_payload->>'soybean_acres')::numeric,
      (p_customer_payload->>'other_acres')::numeric,
      NULLIF(p_customer_payload->>'payment_terms', ''),
      CASE WHEN p_customer_payload ? 'default_commission_split'
        THEN (p_customer_payload->'default_commission_split') ELSE NULL END,
      NULLIF(p_customer_payload->>'notes', ''),
      COALESCE((p_customer_payload->>'is_active')::boolean, true),
      (p_customer_payload->>'parent_customer_id')::uuid,
      COALESCE((p_customer_payload->>'credit_limit_cents')::bigint, 0),
      COALESCE((p_customer_payload->>'finance_charge_rate')::numeric, 0),
      COALESCE((p_customer_payload->>'finance_charge_enabled')::boolean, true),
      COALESCE((p_customer_payload->>'finance_charge_grace_days')::integer, 0),
      (p_customer_payload->>'default_application_service_id')::uuid
    ) RETURNING id INTO v_customer_id;
  ELSE
    v_customer_id := p_customer_id;

    -- Lost-update guard (2026-07-22): lock the row and compare the stored split
    -- against the value the client loaded (default_commission_split_expected)
    -- before allowing a split overwrite from a stale tab. Callers that omit
    -- default_commission_split_expected behave exactly as before.
    SELECT default_commission_split, row_version
      INTO v_old_commission_split, v_old_row_version
    FROM customers WHERE id = v_customer_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'CUSTOMER_NOT_FOUND'; END IF;
    IF p_customer_payload ? 'default_commission_split_expected'
       AND p_customer_payload ? 'default_commission_split'
       AND COALESCE(v_old_commission_split, 'null'::jsonb) IS DISTINCT FROM COALESCE(p_customer_payload->'default_commission_split_expected', 'null'::jsonb)
       AND COALESCE(v_old_commission_split, 'null'::jsonb) IS DISTINCT FROM p_customer_payload->'default_commission_split' THEN
      RAISE EXCEPTION 'COMMISSION_SPLIT_CONFLICT: this customer''s default commission split was changed elsewhere after you opened it — reload the page and re-apply your change';
    END IF;

    IF NOT (p_customer_payload ? 'row_version_expected')
       OR jsonb_typeof(p_customer_payload->'row_version_expected') <> 'number'
       OR (p_customer_payload->>'row_version_expected') !~ '^(0|[1-9][0-9]*)$' THEN
      RAISE EXCEPTION 'CUSTOMER_STALE_WRITE: customer changed after this page opened — reload to review the current customer before saving';
    END IF;
    v_expected_row_version := (p_customer_payload->>'row_version_expected')::bigint;
    IF v_expected_row_version IS DISTINCT FROM v_old_row_version THEN
      RAISE EXCEPTION 'CUSTOMER_STALE_WRITE: customer changed after this page opened — reload to review the current customer before saving';
    END IF;

    UPDATE customers SET
      farm_name = COALESCE(p_customer_payload->>'farm_name', farm_name),
      contact_name = CASE WHEN p_customer_payload ? 'contact_name' THEN NULLIF(p_customer_payload->>'contact_name', '') ELSE contact_name END,
      phone = CASE WHEN p_customer_payload ? 'phone' THEN NULLIF(p_customer_payload->>'phone', '') ELSE phone END,
      email = CASE WHEN p_customer_payload ? 'email' THEN NULLIF(p_customer_payload->>'email', '') ELSE email END,
      billing_address = CASE WHEN p_customer_payload ? 'billing_address' THEN NULLIF(p_customer_payload->>'billing_address', '') ELSE billing_address END,
      assigned_tier = CASE WHEN p_customer_payload ? 'assigned_tier' THEN COALESCE((p_customer_payload->>'assigned_tier')::integer, 1) ELSE assigned_tier END,
      assigned_sales_rep = CASE WHEN p_customer_payload ? 'assigned_sales_rep' THEN (p_customer_payload->>'assigned_sales_rep')::uuid ELSE assigned_sales_rep END,
      total_acres = CASE WHEN p_customer_payload ? 'total_acres' THEN (p_customer_payload->>'total_acres')::numeric ELSE total_acres END,
      corn_acres = CASE WHEN p_customer_payload ? 'corn_acres' THEN (p_customer_payload->>'corn_acres')::numeric ELSE corn_acres END,
      soybean_acres = CASE WHEN p_customer_payload ? 'soybean_acres' THEN (p_customer_payload->>'soybean_acres')::numeric ELSE soybean_acres END,
      other_acres = CASE WHEN p_customer_payload ? 'other_acres' THEN (p_customer_payload->>'other_acres')::numeric ELSE other_acres END,
      payment_terms = CASE WHEN p_customer_payload ? 'payment_terms' THEN NULLIF(p_customer_payload->>'payment_terms', '') ELSE payment_terms END,
      default_commission_split = CASE WHEN p_customer_payload ? 'default_commission_split' THEN (p_customer_payload->'default_commission_split') ELSE default_commission_split END,
      notes = CASE WHEN p_customer_payload ? 'notes' THEN NULLIF(p_customer_payload->>'notes', '') ELSE notes END,
      is_active = COALESCE((p_customer_payload->>'is_active')::boolean, is_active),
      parent_customer_id = CASE WHEN p_customer_payload ? 'parent_customer_id' THEN (p_customer_payload->>'parent_customer_id')::uuid ELSE parent_customer_id END,
      credit_limit_cents = CASE WHEN p_customer_payload ? 'credit_limit_cents' THEN COALESCE((p_customer_payload->>'credit_limit_cents')::bigint, 0) ELSE credit_limit_cents END,
      finance_charge_rate = CASE WHEN p_customer_payload ? 'finance_charge_rate' THEN COALESCE((p_customer_payload->>'finance_charge_rate')::numeric, 0) ELSE finance_charge_rate END,
      finance_charge_enabled = CASE WHEN p_customer_payload ? 'finance_charge_enabled' THEN COALESCE((p_customer_payload->>'finance_charge_enabled')::boolean, true) ELSE finance_charge_enabled END,
      finance_charge_grace_days = CASE WHEN p_customer_payload ? 'finance_charge_grace_days' THEN COALESCE((p_customer_payload->>'finance_charge_grace_days')::integer, 0) ELSE finance_charge_grace_days END,
      default_application_service_id = CASE WHEN p_customer_payload ? 'default_application_service_id' THEN (p_customer_payload->>'default_application_service_id')::uuid ELSE default_application_service_id END,
      updated_at = now()
    WHERE id = v_customer_id;

    IF NOT FOUND THEN RAISE EXCEPTION 'CUSTOMER_NOT_FOUND'; END IF;

    SELECT array_agg((addr->>'id')::uuid) INTO v_incoming_ids
    FROM jsonb_array_elements(COALESCE(p_addresses, '[]'::jsonb)) AS addr
    WHERE addr->>'id' IS NOT NULL;

    DELETE FROM customer_addresses ca
    WHERE ca.customer_id = v_customer_id
      AND (v_incoming_ids IS NULL OR ca.id != ALL(v_incoming_ids))
      AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.delivery_address_id = ca.id);
  END IF;

  IF p_addresses IS NOT NULL AND jsonb_array_length(p_addresses) > 0 THEN
    UPDATE customer_addresses ca SET
      label = COALESCE(addr->>'label', ''),
      address_line = NULLIF(addr->>'address_line', ''),
      city = NULLIF(addr->>'city', ''),
      state = NULLIF(addr->>'state', ''),
      zip = NULLIF(addr->>'zip', ''),
      delivery_notes = NULLIF(addr->>'delivery_notes', ''),
      is_default = COALESCE((addr->>'is_default')::boolean, false)
    FROM jsonb_array_elements(p_addresses) AS addr
    WHERE ca.id = (addr->>'id')::uuid AND ca.customer_id = v_customer_id;

    INSERT INTO customer_addresses (
      customer_id, label, address_line, city, state, zip, delivery_notes, is_default
    )
    SELECT
      v_customer_id,
      COALESCE(addr->>'label', ''),
      NULLIF(addr->>'address_line', ''),
      NULLIF(addr->>'city', ''),
      NULLIF(addr->>'state', ''),
      NULLIF(addr->>'zip', ''),
      NULLIF(addr->>'delivery_notes', ''),
      COALESCE((addr->>'is_default')::boolean, false)
    FROM jsonb_array_elements(p_addresses) AS addr
    WHERE addr->>'id' IS NULL
      AND (COALESCE(addr->>'label', '') != '' OR COALESCE(addr->>'address_line', '') != '');
  END IF;

  INSERT INTO activity_feed (
    event_type, description, performed_by,
    related_entity_type,
    related_entity_id,
    customer_id
  ) VALUES (
    CASE WHEN v_is_new THEN 'customer_created' ELSE 'customer_updated' END,
    CASE WHEN v_is_new
      THEN 'Customer ' || COALESCE(p_customer_payload->>'farm_name', '') || ' created'
      ELSE 'Customer ' || COALESCE(p_customer_payload->>'farm_name', '') || ' updated'
    END,
    v_actor, 'customer', v_customer_id, v_customer_id
  );

  v_result := jsonb_build_object(
    'status', 'saved',
    'customer_id', v_customer_id,
    '_request_fingerprint', v_request_fingerprint,
    'default_commission_split', (SELECT default_commission_split FROM customers WHERE id = v_customer_id),
    'row_version', (SELECT row_version FROM customers WHERE id = v_customer_id)
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'save_customer', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

DO $postflight$
DECLARE
  v_helper regprocedure := 'public.caller_page_allowed(text)'::regprocedure;
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
      WHERE p.oid = 'public._require_page_access(text)'::regprocedure)
     IS DISTINCT FROM '4b42fb7f542c2dc5ba2c099652023ad7'
    OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
        WHERE p.oid = 'public.save_customer(uuid,jsonb,jsonb,uuid,text)'::regprocedure)
       IS DISTINCT FROM '1eb89011818109fb6b32ad231c2bbc9b' THEN
    RAISE EXCEPTION 'POSTFLIGHT_CUSTOMER_PAGE_FUNCTION_DRIFT';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = v_helper AND p.prosecdef AND p.provolatile = 's'
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
       AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
       AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_CUSTOMER_PAGE_HELPER_SECURITY';
  END IF;

  IF (SELECT count(*) FROM pg_policies
      WHERE schemaname = 'public'
        AND (tablename, policyname) IN (
          ('customers', 'customers_insert'), ('customers', 'customers_update'),
          ('customer_addresses', 'addresses_insert'), ('customer_addresses', 'addresses_update'),
          ('customer_addresses', 'addresses_delete'),
          ('customer_contacts', 'customer_contacts_insert'), ('customer_contacts', 'customer_contacts_update'))
        AND (cmd = 'INSERT' OR qual LIKE '%AND ( SELECT caller_page_allowed(''customers''::text)%')
        AND (cmd = 'DELETE' OR with_check LIKE '%AND ( SELECT caller_page_allowed(''customers''::text)%')) <> 7 THEN
    RAISE EXCEPTION 'POSTFLIGHT_CUSTOMER_PAGE_POLICIES';
  END IF;
  -- Permissive policies OR together: no other write policy may exist on these tables (customers_delete is admin-only).
  IF EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename IN ('customers', 'customer_addresses', 'customer_contacts')
       AND permissive = 'PERMISSIVE'
       AND cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL')
       AND policyname NOT IN ('customers_insert', 'customers_update', 'customers_delete', 'addresses_insert',
                              'addresses_update', 'addresses_delete', 'customer_contacts_insert',
                              'customer_contacts_update')
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_CUSTOMER_PAGE_EXTRA_WRITE_POLICY';
  END IF;
END;
$postflight$;
