-- STATUS: NOT APPLIED
-- #2976 / #2971: Customers Page Access controls writes. Active Office staff can
-- create, import and edit customer records, including contacts and crops.
--
-- Callers: CustomerDetail and BulkCustomerImport call save_customer. CustomerDetail
-- writes crops directly to customers; Customers also uses that policy for deactivation.
-- CustomerContacts uses direct contact writes and set_primary_customer_contact, an
-- invoker function subject to the same policies. Contact synchronization also runs
-- as invoker. Customer/address writes inside save_customer run as owner, so the
-- function checks Page Access itself before replay. Assignment stays admin-only.
-- Direct insert of customers and direct address writes retain their previous roles.
-- Reports, Sales Reports and Inventory keep the same access checks as before.
-- Document and fact functions check access before replay. Call Lists also logs
-- interactions, so interaction writes keep their existing rules.
-- Rollback: a forward migration restores the pinned bodies, trigger and policies,
-- then removes _can_write_customers. Existing customer rows are retained.

-- Fail fast instead of queueing behind a long transaction on the customer tables.
SET LOCAL lock_timeout = '5s';

DO $preflight$
DECLARE
  v_pin record;
  v_md5 text;
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
      WHERE oid = to_regprocedure('public._require_page_access(text)'))
      IS DISTINCT FROM 'f8d14bb0f4929894eea830a8cf723aba' THEN
    RAISE EXCEPTION 'CUSTOMER_WRITES_PREFLIGHT: _require_page_access differs from 20270228210000';
  END IF;
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
      WHERE oid = to_regprocedure('public.save_customer(uuid,jsonb,jsonb,uuid,text)'))
      IS DISTINCT FROM 'f5e2dd7d6d038c7d49e55c9c0d05b30b' THEN
    RAISE EXCEPTION 'CUSTOMER_WRITES_PREFLIGHT: save_customer differs from 20261013220000';
  END IF;
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
      WHERE oid = to_regprocedure('public.guard_customer_rep_edit_20261013()'))
      IS DISTINCT FROM '67f7df38fed4788191db38a4de30575c' THEN
    RAISE EXCEPTION 'CUSTOMER_WRITES_PREFLIGHT: customer field guard differs from 20261111100000';
  END IF;
  IF (SELECT pg_get_triggerdef(oid) FROM pg_trigger
      WHERE tgrelid = 'public.customers'::regclass AND tgname = 'customers_guard_rep_edit_20261013')
      IS DISTINCT FROM 'CREATE TRIGGER customers_guard_rep_edit_20261013 BEFORE INSERT OR UPDATE OF assigned_sales_rep, default_commission_split, is_active, prepay_balance_cents, assigned_tier, credit_limit_cents ON public.customers FOR EACH ROW EXECUTE FUNCTION guard_customer_rep_edit_20261013()' THEN
    RAISE EXCEPTION 'CUSTOMER_WRITES_PREFLIGHT: customer field trigger differs from 20261111100000';
  END IF;
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
      WHERE oid = to_regprocedure('public.soft_delete_customer_document(uuid,uuid,text)'))
      IS DISTINCT FROM '1f0cb967e24b642b323dd4e4cc92d4ac' THEN
    RAISE EXCEPTION 'CUSTOMER_WRITES_PREFLIGHT: soft_delete_customer_document differs from the reviewed body';
  END IF;
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
      WHERE oid = to_regprocedure('public.log_customer_fact(uuid,text,text,text,jsonb,numeric,timestamptz,boolean,text)'))
      IS DISTINCT FROM '9d055c503e30186e8bd93c3264d89162' THEN
    RAISE EXCEPTION 'CUSTOMER_WRITES_PREFLIGHT: log_customer_fact differs from the reviewed body';
  END IF;
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
      WHERE oid = to_regprocedure('public.review_customer_fact(uuid,text,text,text)'))
      IS DISTINCT FROM 'a060172ddc9e5ad9a7414cda16f6e35a' THEN
    RAISE EXCEPTION 'CUSTOMER_WRITES_PREFLIGHT: review_customer_fact differs from the reviewed body';
  END IF;
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
      WHERE oid = to_regprocedure('public.supersede_customer_fact(uuid,text,jsonb,numeric,timestamptz,text)'))
      IS DISTINCT FROM 'bb8863ec1002aa76da6d261c32a826c6' THEN
    RAISE EXCEPTION 'CUSTOMER_WRITES_PREFLIGHT: supersede_customer_fact differs from the reviewed body';
  END IF;
  FOR v_pin IN SELECT * FROM (VALUES
    ('customers', 'customers_update', '411cb7f99f5481de48fbc35064a0a849'),
    ('customers', 'customers_insert', '0a7feda96a200c68e780447837b79892'),
    ('customer_contacts', 'customer_contacts_insert', 'e5ca188a3e2901d57253b2c007f5a3bf'),
    ('customer_contacts', 'customer_contacts_update', '411cb7f99f5481de48fbc35064a0a849'),
    ('customer_addresses', 'addresses_insert', 'e5ca188a3e2901d57253b2c007f5a3bf'),
    ('customer_addresses', 'addresses_update', '411cb7f99f5481de48fbc35064a0a849'),
    ('customer_documents', 'customer_documents_rep_insert', 'be72d4819939a2591ebfd35f48318ef3'),
    ('customer_documents', 'customer_documents_rep_update', 'cb37286c345c94f8f4897b046a7819f7'),
    ('customer_facts', 'customer_facts_rep_insert', '08dcdfdc1772b438f54923fed6405239'),
    ('external_identities', 'external_identities_insert', 'c2e1384c81c8b4b74f508747f83b5ed0'),
    ('external_identities', 'external_identities_update', 'd4c845b2aceb4d2a8fe728bde9602a95')
  ) AS pins(table_name, policy_name, digest) LOOP
    SELECT md5(cmd || '|' || roles::text || '|' || COALESCE(qual, '') || '|' || COALESCE(with_check, ''))
      INTO v_md5 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = v_pin.table_name AND policyname = v_pin.policy_name;
    IF v_md5 IS DISTINCT FROM v_pin.digest THEN
      RAISE EXCEPTION 'CUSTOMER_WRITES_PREFLIGHT: policy %.% drifted (md5 %, expected %)',
        v_pin.table_name, v_pin.policy_name, v_md5, v_pin.digest;
    END IF;
  END LOOP;
END;
$preflight$;

-- RLS needs a boolean so denied UPDATEs filter rows in USING. Checking only the
-- signed-in profile under owner rights avoids coupling the policy to profile reads.
CREATE FUNCTION public._can_write_customers()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = (SELECT auth.uid())
       AND p.is_active = true
       AND (p.role = 'admin'
         OR (p.role IN ('sales_rep', 'office')
           AND array_position(p.denied_pages, 'customers') IS NULL))
  );
$function$;

REVOKE ALL ON FUNCTION public._can_write_customers() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public._can_write_customers() TO authenticated;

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
  IF p_page = 'customers' THEN
    IF NOT public._can_write_customers() THEN
      RAISE EXCEPTION 'PAGE_ACCESS_DENIED: %', p_page USING ERRCODE = '42501';
    END IF;
    RETURN;
  END IF;
  -- The caller's own active profile: no user, no profile or an inactive one is refused below.
  SELECT p.role, p.denied_pages INTO v_role, v_denied
    FROM public.profiles p
   WHERE p.id = auth.uid() AND p.is_active = true;
  IF v_role = 'admin' THEN
    RETURN;
  END IF;
  -- Reports, Sales Reports and Inventory allow admins and sales reps (see src/appPages.tsx).
  IF v_role IS DISTINCT FROM 'sales_rep' OR p_page = ANY (COALESCE(v_denied, ARRAY[]::text[])) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: %', p_page USING ERRCODE = '42501';
  END IF;
END;
$function$;

COMMENT ON FUNCTION public._require_page_access(text) IS
  'Enforces page access for the signed-in active profile. Reports, sales-reports and inventory allow admins and sales reps. Customers writes also allow Office. Admins ignore denied_pages.';

REVOKE ALL ON FUNCTION public._require_page_access(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public._require_page_access(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.guard_customer_rep_edit_20261013()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_default_tier integer;
  v_is_office boolean := public.is_office();
BEGIN
  IF public.is_admin() OR NOT (public.is_sales_rep() OR v_is_office) THEN
    RETURN NEW;
  END IF;
  IF v_is_office THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.is_active IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'CUSTOMER_STATUS_ROLE_REQUIRED: only an admin or sales rep can create an inactive customer'
          USING ERRCODE = '42501';
      END IF;
    ELSE
      IF NEW.is_active IS DISTINCT FROM OLD.is_active THEN
        RAISE EXCEPTION 'CUSTOMER_STATUS_ROLE_REQUIRED: only an admin or sales rep can change a customer''s active status'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  -- Customers created by staff start with no prepay balance (prepayments add it later).
  IF TG_OP = 'INSERT' THEN
    IF COALESCE(NEW.prepay_balance_cents, 0) <> 0 AND current_user = 'authenticated' THEN
      RAISE EXCEPTION 'PREPAY_BALANCE_SERVER_ONLY: a prepay balance changes only through prepayments and payments';
    END IF;
    -- Only an admin sets a new customer's split too (Mason 2026-10-27); a rep's create carries none.
    IF COALESCE(NEW.default_commission_split, 'null'::jsonb) <> 'null'::jsonb THEN
      RAISE EXCEPTION 'COMMISSION_SPLIT_ADMIN_ONLY: only an admin can set a customer''s default commission split';
    END IF;
    -- Price tiers and credit limits are admin-only (Mason 2026-11-01): a staff-created customer starts
    -- on the Settings Default Tier (read the way the screen reads it: 2 or 3, else 1) with no limit.
    SELECT CASE WHEN s.setting_value IN ('2', '3') THEN s.setting_value::integer ELSE 1 END
      INTO v_default_tier
      FROM public.app_settings s WHERE s.setting_key = 'default_tier';
    IF NEW.assigned_tier IS DISTINCT FROM COALESCE(v_default_tier, 1) THEN
      RAISE EXCEPTION 'TIER_ADMIN_ONLY: only an admin can set a customer''s price tier; a new customer starts on the Settings Default Tier';
    END IF;
    IF COALESCE(NEW.credit_limit_cents, 0) <> 0 THEN
      RAISE EXCEPTION 'CREDIT_LIMIT_ADMIN_ONLY: only an admin can set a customer''s credit limit';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.assigned_sales_rep IS DISTINCT FROM OLD.assigned_sales_rep THEN
    RAISE EXCEPTION 'REP_CANNOT_REASSIGN';
  END IF;
  -- Only an admin changes a split, even the customer's own rep (Mason 2026-10-14, 2026-10-26).
  -- Compared after canonical recipient stamping on both sides, so a rep re-saving a split they
  -- did not change (with or without stamped recipient ids) is never refused.
  -- SQL NULL and JSON null both mean "no split".
  IF COALESCE(NEW.default_commission_split, 'null'::jsonb) IS DISTINCT FROM COALESCE(OLD.default_commission_split, 'null'::jsonb)
     AND COALESCE(public.commission_split_with_recipient_ids(NEW.default_commission_split), 'null'::jsonb)
         IS DISTINCT FROM COALESCE(public.commission_split_with_recipient_ids(OLD.default_commission_split), 'null'::jsonb) THEN
    RAISE EXCEPTION 'COMMISSION_SPLIT_ADMIN_ONLY: only an admin can change a customer''s default commission split';
  END IF;
  -- Only an admin changes a price tier or a credit limit (Mason 2026-11-01). Re-sending the
  -- unchanged value (the edit page always sends both) is not a change; NULL and 0 are both "no limit".
  IF NEW.assigned_tier IS DISTINCT FROM OLD.assigned_tier THEN
    RAISE EXCEPTION 'TIER_ADMIN_ONLY: only an admin can change a customer''s price tier';
  END IF;
  IF COALESCE(NEW.credit_limit_cents, 0) IS DISTINCT FROM COALESCE(OLD.credit_limit_cents, 0) THEN
    RAISE EXCEPTION 'CREDIT_LIMIT_ADMIN_ONLY: only an admin can change a customer''s credit limit';
  END IF;
  IF OLD.is_active IS TRUE AND NEW.is_active IS NOT TRUE
     AND public._customer_has_open_invoice_20261013(OLD.id) THEN
    RAISE EXCEPTION 'CUSTOMER_HAS_OPEN_INVOICES: this customer has posted or overdue invoices; resolve them before deactivating it';
  END IF;
  IF NEW.prepay_balance_cents IS DISTINCT FROM OLD.prepay_balance_cents
     AND current_user = 'authenticated' THEN
    RAISE EXCEPTION 'PREPAY_BALANCE_SERVER_ONLY: a prepay balance changes only through prepayments and payments';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_customer_rep_edit_20261013() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER customers_guard_rep_edit_20261013
  BEFORE INSERT OR UPDATE OF assigned_sales_rep, default_commission_split, is_active, prepay_balance_cents,
    assigned_tier, credit_limit_cents
  ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.guard_customer_rep_edit_20261013();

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
    AND role IN ('admin', 'sales_rep', 'office');
  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  -- Check current page access before reading any cached result or touching a customer.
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
      IF v_actor_role = 'sales_rep' THEN
        -- Mirrors customers_insert WITH CHECK, including rejection of NULL.
        IF (p_customer_payload->>'assigned_sales_rep')::uuid IS DISTINCT FROM v_actor THEN
          RAISE EXCEPTION 'REP_MUST_SELF_ASSIGN';
        END IF;
      ELSIF NULLIF((p_customer_payload->>'assigned_sales_rep')::uuid, v_actor) IS NOT NULL THEN
        RAISE EXCEPTION 'REP_CANNOT_REASSIGN';
      END IF;
    ELSE
      -- Reps and Office edit ANY customer (20261013220000 removed the rep
      -- customer-owner test). Only an admin changes who a customer is
      -- assigned to: the edit page always sends the loaded assigned_sales_rep
      -- back, so it is compared with the STORED value (an absent key leaves the
      -- column untouched). FOR UPDATE holds the row lock through the
      -- customer/address DML so a concurrent reassignment can't slip between
      -- this check and the UPDATE. The column guard enforces admin-only fields.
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
      -- Existing create and import clients can send the Office user's own ID.
      CASE WHEN v_actor_role = 'office' THEN NULL ELSE (p_customer_payload->>'assigned_sales_rep')::uuid END,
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

REVOKE ALL ON FUNCTION public.save_customer(uuid, jsonb, jsonb, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_customer(uuid, jsonb, jsonb, uuid, text) TO authenticated, service_role;

ALTER POLICY customers_update ON public.customers
  USING ((SELECT public._can_write_customers()))
  WITH CHECK ((SELECT public._can_write_customers()));

-- Reps using an existing direct insert still have to self-assign. Office
-- creates use save_customer so they start without an assigned salesperson.
ALTER POLICY customers_insert ON public.customers
  WITH CHECK (
    (SELECT public._can_write_customers())
    AND (public.is_admin() OR (public.is_sales_rep() AND assigned_sales_rep = (SELECT auth.uid())))
  );

ALTER POLICY customer_contacts_insert ON public.customer_contacts
  WITH CHECK ((SELECT public._can_write_customers()));
ALTER POLICY customer_contacts_update ON public.customer_contacts
  USING ((SELECT public._can_write_customers()))
  WITH CHECK ((SELECT public._can_write_customers()));

-- The form writes addresses inside save_customer. Retain the existing direct
-- roles for addresses and apply the same Page Access restriction to those writes.
ALTER POLICY addresses_insert ON public.customer_addresses
  WITH CHECK ((SELECT public._can_write_customers()) AND (public.is_admin() OR public.is_sales_rep()));
ALTER POLICY addresses_update ON public.customer_addresses
  USING ((SELECT public._can_write_customers()) AND (public.is_admin() OR public.is_sales_rep()))
  WITH CHECK ((SELECT public._can_write_customers()) AND (public.is_admin() OR public.is_sales_rep()));

-- These routines write with owner rights and therefore check Page Access themselves.
CREATE OR REPLACE FUNCTION public.soft_delete_customer_document(p_document_id uuid, p_customer_id uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_is_admin boolean;
  v_fingerprint text;
  v_replay jsonb;
  v_customer_id uuid;
  v_deleted_at timestamptz;
  v_result jsonb;
  v_helper_detail text;
BEGIN
  -- Who is calling. All of this runs BEFORE any receipt is looked at.
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: Authentication required';
  END IF;

  -- Same predicates as is_admin() / is_sales_rep(): active profiles only.
  -- FOR SHARE holds off a concurrent deactivation or role change until this
  -- (permanent) removal has committed or rolled back.
  SELECT p.role = 'admin'
    INTO v_is_admin
    FROM public.profiles p
   WHERE p.id = v_actor
     AND p.role IN ('admin', 'sales_rep')
     AND p.is_active = true
     FOR SHARE;
  IF v_is_admin IS NULL THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: Only active admins and sales reps can remove customer documents';
  END IF;
  PERFORM public._require_page_access('customers');

  IF p_idempotency_key IS NULL
     OR length(p_idempotency_key) > 255
     OR p_idempotency_key !~ '[^[:space:]]'
     OR p_idempotency_key COLLATE "C" ~ '[^!-~]' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: soft_delete_customer_document requires a p_idempotency_key of at most 255 characters';
  END IF;

  IF p_document_id IS NULL OR p_customer_id IS NULL THEN
    RAISE EXCEPTION 'CUSTOMER_DOCUMENT_NOT_FOUND: No active document you can remove was found';
  END IF;

  -- The actor, the document AND its customer are the whole request. The
  -- customer is in the fingerprint as well as the WHERE clause, so the same
  -- key cannot be replayed against a different customer.
  v_fingerprint := encode(extensions.digest(convert_to(jsonb_build_object(
    'actor_id', v_actor,
    'customer_id', p_customer_id,
    'document_id', p_document_id
  )::text, 'UTF8'), 'sha256'), 'hex');

  -- Takes pg_advisory_xact_lock on the key for the rest of this transaction
  -- and replays only a receipt bound to THIS actor and THIS document.
  -- The helper's IDEMPOTENCY_INTENT_MISMATCH carries the committed receipt in
  -- DETAIL. Here that receipt names an earlier document and customer the
  -- caller may no longer be allowed to see (a key reused on another document
  -- after a reassignment), so it is re-raised with the same message and
  -- SQLSTATE but no DETAIL. The page keys per document and never hits this.
  --
  -- The scrub is STRUCTURAL: no path below re-raises the helper's exception, so
  -- the DETAIL can never reach a client, and leak safety does NOT depend on the
  -- helper's message text. That is deliberate. An earlier revision of this
  -- round classified by message and called bare RAISE for the non-mismatch
  -- case; a later re-emit of the helper that renamed or prefixed its 22023
  -- message would then have leaked the receipt (rls-security-reviewer M1,
  -- 2026-09-23). The message is now used ONLY to pick which token to answer
  -- with, so a drifted message mislabels a fault and leaks nothing.
  --
  -- starts_with(), NOT LIKE: `_` is a LIKE single-character wildcard, so
  -- 'IDEMPOTENCY_INTENT_MISMATCH%' also matches 'IDEMPOTENCYxINTENTyMISMATCH'
  -- (measured on live 2026-09-23, both operators, same round).
  --
  -- Read from the live installed definition 2026-09-23: the helper's only 22023
  -- raises are its two IDEMPOTENCY_INTENT_MISMATCH branches, and
  -- IDEMPOTENCY_ACTOR_MISMATCH and IDEMPOTENCY_CROSS_OP_KEY_REUSE carry no
  -- ERRCODE (P0001), so the FAULT branch is unreachable today. The prover
  -- drives it anyway with a shadow helper, because a security branch no test
  -- can reach is a branch whose first execution is its first test.
  BEGIN
    v_replay := public.check_idempotency_intent(
      p_idempotency_key, 'soft_delete_customer_document', v_actor, v_fingerprint
    );
  EXCEPTION WHEN SQLSTATE '22023' THEN
    -- Keep the diagnostic on the SERVER side of the boundary, where it is not
    -- an oracle. Without this a real key collision leaves no record anywhere.
    GET STACKED DIAGNOSTICS v_helper_detail = PG_EXCEPTION_DETAIL;
    RAISE LOG 'soft_delete_customer_document: idempotency helper raised 22023 (%); detail: %',
      SQLERRM, coalesce(v_helper_detail, '(none)');
    IF starts_with(SQLERRM, 'IDEMPOTENCY_INTENT_MISMATCH') THEN
      RAISE EXCEPTION 'IDEMPOTENCY_INTENT_MISMATCH: This idempotency key was already used for a different request'
        USING ERRCODE = '22023';
    END IF;
    -- Any OTHER 22023 is an internal fault, not a client replay problem. A
    -- distinct token keeps the page from showing "we do not know whether your
    -- removal happened" for a failure that provably happened before the UPDATE.
    RAISE EXCEPTION 'IDEMPOTENCY_HELPER_FAULT: The idempotency check failed before anything was removed'
      USING ERRCODE = '22023';
  END;
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object'
       OR v_replay -> 'result' ->> 'customer_id' IS NULL
       OR v_replay -> 'result' ->> 'document_id' IS NULL THEN
      RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID: The stored receipt for this request is unusable';
    END IF;
    -- The fingerprint already binds BOTH ids, so these can only fail for a
    -- receipt written by an older version of this function or inserted by hand
    -- as postgres. Both are checked, not just the customer: a receipt naming
    -- another document would otherwise return a success envelope claiming that
    -- OTHER document was removed (migration-drift-reviewer L1, 2026-09-23).
    IF (v_replay -> 'result' ->> 'customer_id')::uuid IS DISTINCT FROM p_customer_id
       OR (v_replay -> 'result' ->> 'document_id')::uuid IS DISTINCT FROM p_document_id THEN
      RAISE EXCEPTION 'CUSTOMER_DOCUMENT_NOT_FOUND: No active document you can remove was found';
    END IF;
    -- Reps remove documents of ANY customer (Mason, 2026-10-13); the replay's
    -- assigned-rep re-check is removed by 20261013220000.
    -- KI-07 (20261222100000): an admin may have restored the document after this removal
    -- committed. Replaying the old receipt would tell the caller it is removed while it is live.
    IF NOT EXISTS (SELECT 1 FROM public.customer_documents d
                    WHERE d.id = p_document_id AND d.deleted_at IS NOT NULL) THEN
      RAISE EXCEPTION 'CUSTOMER_DOCUMENT_RESTORED: An admin restored this document after your removal; it is still on file';
    END IF;
    RETURN v_replay -> 'result';
  END IF;

  -- One statement: find the active document and lock it (document FOR UPDATE,
  -- customer FOR SHARE). Reps remove documents of ANY customer (Mason,
  -- 2026-10-13; 20261013220000 removed the assignment test). Missing and
  -- removed are one error.
  SELECT d.customer_id
    INTO v_customer_id
    FROM public.customer_documents d
    JOIN public.customers c ON c.id = d.customer_id
   WHERE d.id = p_document_id
     AND d.customer_id = p_customer_id
     AND d.deleted_at IS NULL
     FOR UPDATE OF d
     FOR SHARE OF c;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CUSTOMER_DOCUMENT_NOT_FOUND: No active document you can remove was found';
  END IF;

  -- guard_customer_document_update still fires and requires deleted_by to be
  -- auth.uid(), which v_actor is.
  UPDATE public.customer_documents
     SET deleted_at = now(),
         deleted_by = v_actor
   WHERE id = p_document_id
     AND deleted_at IS NULL
  RETURNING deleted_at INTO v_deleted_at;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CUSTOMER_DOCUMENT_NOT_FOUND: No active document you can remove was found';
  END IF;

  v_result := jsonb_build_object(
    'success', true,
    'document_id', p_document_id,
    'customer_id', v_customer_id,
    'deleted_at', v_deleted_at
  );

  -- The receipt, bound to the actor and the request. No row can exist for this
  -- key here: check_idempotency_intent returned NULL under the advisory lock.
  INSERT INTO public.idempotency_keys (
    idempotency_key, operation, result, request_actor_id, request_fingerprint
  ) VALUES (
    p_idempotency_key, 'soft_delete_customer_document', v_result, v_actor, v_fingerprint
  );

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.log_customer_fact(p_customer_id uuid, p_category text, p_fact_key text, p_value_text text DEFAULT NULL::text, p_value_json jsonb DEFAULT NULL::jsonb, p_confidence numeric DEFAULT NULL::numeric, p_expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_save_verified boolean DEFAULT false, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_fact_id uuid;
  v_fact_key text;
  v_value_text text;
  v_status text;
  v_existing jsonb;
  v_result jsonb;
  v_fingerprint text;
BEGIN
  -- The idempotency key is REQUIRED: an omitted key would silently give the
  -- caller zero retry protection — the exact double-log this RPC exists to fix
  -- (pending_review facts have no unique index to catch the duplicate).
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'FACT_IDEMPOTENCY_KEY_REQUIRED';
  END IF;

  -- Argument validation mirrors the customer_facts CHECK constraints so callers
  -- get stable machine-readable tokens instead of raw constraint errors. Every
  -- check below is deterministic on the arguments, so running them before the
  -- idempotency replay cannot reject a replay of a committed call. The one
  -- non-deterministic check — p_expires_at against now() — deliberately runs
  -- AFTER the replay return, or a committed call retried after a short expiry
  -- passed would error instead of replaying (the bug 20260716195012 fixed for
  -- supersede_customer_fact on this same table).
  IF p_customer_id IS NULL THEN
    RAISE EXCEPTION 'CUSTOMER_ID_REQUIRED';
  END IF;
  IF p_category IS NULL OR p_category NOT IN (
       'product_preference', 'constraint', 'operating_preference',
       'agronomy', 'relationship', 'communication') THEN
    RAISE EXCEPTION 'FACT_CATEGORY_INVALID';
  END IF;

  v_fact_key := lower(btrim(COALESCE(p_fact_key, '')));
  IF v_fact_key = '' OR v_fact_key !~ '^[a-z0-9]+(_[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'FACT_KEY_INVALID';
  END IF;

  v_value_text := CASE WHEN p_value_text IS NULL THEN NULL ELSE btrim(p_value_text) END;
  IF v_value_text = '' THEN
    v_value_text := NULL;
  END IF;
  -- customer_facts_value_check: exactly one of text/json, and text is nonblank.
  IF (v_value_text IS NULL) = (p_value_json IS NULL) THEN
    RAISE EXCEPTION 'FACT_VALUE_INVALID';
  END IF;
  IF p_value_json IS NOT NULL AND jsonb_typeof(p_value_json) NOT IN ('object', 'array') THEN
    RAISE EXCEPTION 'FACT_VALUE_INVALID';
  END IF;
  IF p_confidence IS NOT NULL AND (p_confidence < 0 OR p_confidence > 1) THEN
    RAISE EXCEPTION 'FACT_CONFIDENCE_INVALID';
  END IF;
  v_status := CASE WHEN COALESCE(p_save_verified, false) THEN 'verified' ELSE 'pending_review' END;

  IF NOT EXISTS (
       SELECT 1 FROM public.profiles p
       WHERE p.id = auth.uid() AND p.is_active
     )
     OR NOT (public.is_admin() OR (public.is_sales_rep() AND EXISTS (
       SELECT 1 FROM public.customers c
       WHERE c.id = p_customer_id
     ))) THEN
    RAISE EXCEPTION 'FACT_ACCESS_DENIED';
  END IF;
  PERFORM public._require_page_access('customers');

  -- Exact-request replay only (same rule as log_customer_interaction): a
  -- replayed key must carry the same payload, or the rep's edits between a
  -- lost-response commit and the retry would be silently discarded.
  v_fingerprint := md5(jsonb_build_object(
    'customer_id', p_customer_id,
    'category', p_category,
    'fact_key', v_fact_key,
    'value_text', v_value_text,
    'value_json', p_value_json,
    'confidence', p_confidence,
    'expires_at', CASE WHEN p_expires_at IS NULL THEN NULL
                  ELSE to_char(p_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END,
    'status', v_status
  )::text);

  v_existing := public.check_idempotency(p_idempotency_key, 'log_customer_fact');
  IF v_existing IS NOT NULL THEN
    IF v_existing->>'request_fingerprint' IS DISTINCT FROM v_fingerprint THEN
      RAISE EXCEPTION 'FACT_REPLAY_PAYLOAD_MISMATCH: this key already saved a fact with different values';
    END IF;
    RETURN v_existing;
  END IF;

  -- Non-deterministic (clock-dependent) check: must stay AFTER the replay
  -- return above — see the ordering note at the top of this function.
  IF p_expires_at IS NOT NULL AND p_expires_at <= now() THEN
    RAISE EXCEPTION 'FACT_EXPIRY_INVALID';
  END IF;

  BEGIN
    INSERT INTO public.customer_facts (
      customer_id, category, fact_key, value_text, value_json, confidence,
      status, source, entered_by, reviewed_by, reviewed_at, expires_at
    ) VALUES (
      p_customer_id, p_category, v_fact_key, v_value_text, p_value_json, p_confidence,
      v_status, 'rep', auth.uid(),
      CASE WHEN v_status = 'verified' THEN auth.uid() END,
      CASE WHEN v_status = 'verified' THEN now() END,
      p_expires_at
    )
    RETURNING id INTO v_fact_id;
  EXCEPTION WHEN unique_violation THEN
    -- customer_facts_current_verified_key: one current verified fact per
    -- (customer, category, key). Correcting an existing one goes through
    -- supersede_customer_fact, so return a stable token the UI can explain.
    RAISE EXCEPTION 'FACT_DUPLICATE_CURRENT_VERIFIED: a current verified fact already exists for this category and key; correct it instead';
  END;

  v_result := jsonb_build_object(
    'success', true,
    'fact_id', v_fact_id,
    'status', v_status,
    'request_fingerprint', v_fingerprint
  );
  PERFORM public.save_idempotency(p_idempotency_key, 'log_customer_fact', v_result);
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.review_customer_fact(p_fact_id uuid, p_verdict text, p_review_note text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: review_customer_fact requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The pinned body runs these statements before its own receipt lookup.
  DECLARE
    v_fact public.customer_facts%ROWTYPE;
    v_existing jsonb;
    v_result jsonb;
  BEGIN
  IF p_verdict NOT IN ('verified', 'rejected') THEN
    RAISE EXCEPTION 'FACT_VERDICT_INVALID';
  END IF;

  SELECT * INTO v_fact FROM public.customer_facts WHERE id = p_fact_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FACT_NOT_FOUND'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active)
     OR NOT (public.is_admin() OR (public.is_sales_rep() AND EXISTS (
       SELECT 1 FROM public.customers c
       WHERE c.id = v_fact.customer_id
     ))) THEN
    RAISE EXCEPTION 'FACT_ACCESS_DENIED';
  END IF;
  PERFORM public._require_page_access('customers');
  END;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'p_fact_id', p_fact_id, 'p_verdict', p_verdict, 'p_review_note', p_review_note));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'review_customer_fact', v_actor, v_fingerprint);
  v_result := public._review_customer_fact_replay_impl_20261015(p_fact_id, p_verdict, p_review_note, p_idempotency_key);
  IF v_replay IS NULL AND EXISTS (
    SELECT 1 FROM public.idempotency_keys k
    WHERE k.idempotency_key=p_idempotency_key AND k.operation='review_customer_fact'
      AND k.request_actor_id IS NULL AND k.request_fingerprint IS NULL
  ) THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'review_customer_fact', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.supersede_customer_fact(p_fact_id uuid, p_value_text text, p_value_json jsonb, p_confidence numeric, p_expires_at timestamp with time zone, p_idempotency_key text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: supersede_customer_fact requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The pinned body runs these statements before its own receipt lookup.
  DECLARE
    v_fact public.customer_facts%ROWTYPE;
    v_new_fact_id uuid;
    v_existing jsonb;
    v_result jsonb;
  BEGIN
  IF (p_value_text IS NULL) = (p_value_json IS NULL)
     OR (p_value_text IS NOT NULL AND btrim(p_value_text) = '')
     OR (p_value_json IS NOT NULL AND jsonb_typeof(p_value_json) NOT IN ('object', 'array'))
     OR (p_confidence IS NOT NULL AND p_confidence NOT BETWEEN 0 AND 1) THEN
    RAISE EXCEPTION 'FACT_VALUE_INVALID';
  END IF;

  SELECT * INTO v_fact FROM public.customer_facts WHERE id = p_fact_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FACT_NOT_FOUND'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active)
     OR NOT (public.is_admin() OR (public.is_sales_rep() AND EXISTS (
       SELECT 1 FROM public.customers c
       WHERE c.id = v_fact.customer_id
     ))) THEN
    RAISE EXCEPTION 'FACT_ACCESS_DENIED';
  END IF;
  PERFORM public._require_page_access('customers');
  END;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'p_fact_id', p_fact_id, 'p_value_text', p_value_text, 'p_value_json', p_value_json, 'p_confidence', p_confidence, 'p_expires_at', p_expires_at));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'supersede_customer_fact', v_actor, v_fingerprint);
  v_result := public._supersede_customer_fact_replay_impl_20261015(p_fact_id, p_value_text, p_value_json, p_confidence, p_expires_at, p_idempotency_key);
  IF v_replay IS NULL AND EXISTS (
    SELECT 1 FROM public.idempotency_keys k
    WHERE k.idempotency_key=p_idempotency_key AND k.operation='supersede_customer_fact'
      AND k.request_actor_id IS NULL AND k.request_fingerprint IS NULL
  ) THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'supersede_customer_fact', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

-- Preserve the role and row checks on document, fact and identity writes.
ALTER POLICY customer_documents_rep_insert ON public.customer_documents
  WITH CHECK (
    (SELECT public._can_write_customers())
    AND is_sales_rep()
    AND uploaded_by = (SELECT auth.uid())
    AND source = 'rep'::text
    AND deleted_at IS NULL
    AND deleted_by IS NULL
  );
ALTER POLICY customer_documents_rep_update ON public.customer_documents
  USING ((SELECT public._can_write_customers()) AND is_sales_rep() AND deleted_at IS NULL)
  WITH CHECK ((SELECT public._can_write_customers()) AND is_sales_rep());

ALTER POLICY customer_facts_rep_insert ON public.customer_facts
  WITH CHECK (
    (SELECT public._can_write_customers())
    AND is_sales_rep()
    AND source = 'rep'::text
    AND entered_by = (SELECT auth.uid())
    AND (status = 'pending_review'::text
         OR (status = 'verified'::text
             AND reviewed_by = (SELECT auth.uid())
             AND reviewed_at IS NOT NULL))
    AND superseded_at IS NULL
    AND superseded_by IS NULL
  );

ALTER POLICY external_identities_insert ON public.external_identities
  WITH CHECK (
    (SELECT public._can_write_customers())
    AND (is_admin() OR (is_sales_rep() AND verified_at IS NULL AND verified_by IS NULL))
  );
ALTER POLICY external_identities_update ON public.external_identities
  USING (
    (SELECT public._can_write_customers())
    AND (is_admin() OR (is_sales_rep() AND verified_at IS NULL AND verified_by IS NULL))
  )
  WITH CHECK (
    (SELECT public._can_write_customers())
    AND (is_admin() OR (is_sales_rep() AND verified_at IS NULL AND verified_by IS NULL))
  );

DO $postflight$
DECLARE
  v_signature text;
  v_policy record;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'public._can_write_customers()',
    'public._require_page_access(text)',
    'public.save_customer(uuid,jsonb,jsonb,uuid,text)',
    'public.soft_delete_customer_document(uuid,uuid,text)',
    'public.log_customer_fact(uuid,text,text,text,jsonb,numeric,timestamptz,boolean,text)',
    'public.review_customer_fact(uuid,text,text,text)',
    'public.supersede_customer_fact(uuid,text,jsonb,numeric,timestamptz,text)'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc
       WHERE oid = to_regprocedure(v_signature)
         AND prosecdef AND proconfig = ARRAY['search_path=public, pg_temp']
    ) OR has_function_privilege('anon', v_signature, 'EXECUTE')
      OR NOT has_function_privilege('authenticated', v_signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'CUSTOMER_WRITES_POSTFLIGHT: security or grants drifted for %', v_signature;
    END IF;
  END LOOP;

  FOR v_policy IN SELECT * FROM (VALUES
    ('customers', 'customers_update', 'UPDATE'),
    ('customers', 'customers_insert', 'INSERT'),
    ('customer_contacts', 'customer_contacts_insert', 'INSERT'),
    ('customer_contacts', 'customer_contacts_update', 'UPDATE'),
    ('customer_addresses', 'addresses_insert', 'INSERT'),
    ('customer_addresses', 'addresses_update', 'UPDATE'),
    ('customer_documents', 'customer_documents_rep_insert', 'INSERT'),
    ('customer_documents', 'customer_documents_rep_update', 'UPDATE'),
    ('customer_facts', 'customer_facts_rep_insert', 'INSERT'),
    ('external_identities', 'external_identities_insert', 'INSERT'),
    ('external_identities', 'external_identities_update', 'UPDATE')
  ) AS expected(table_name, policy_name, command) LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = v_policy.table_name AND policyname = v_policy.policy_name
         AND cmd = v_policy.command
         AND strpos(with_check, '_can_write_customers()') > 0
         AND (cmd = 'INSERT' OR strpos(qual, '_can_write_customers()') > 0)
    ) THEN
      RAISE EXCEPTION 'CUSTOMER_WRITES_POSTFLIGHT: missing access check in %.%', v_policy.table_name, v_policy.policy_name;
    END IF;
  END LOOP;

  -- The guard keeps its six reviewed columns and now carries the Office branch.
  IF (SELECT pg_get_triggerdef(oid) FROM pg_trigger
      WHERE tgrelid = 'public.customers'::regclass AND tgname = 'customers_guard_rep_edit_20261013')
      IS DISTINCT FROM 'CREATE TRIGGER customers_guard_rep_edit_20261013 BEFORE INSERT OR UPDATE OF assigned_sales_rep, default_commission_split, is_active, prepay_balance_cents, assigned_tier, credit_limit_cents ON public.customers FOR EACH ROW EXECUTE FUNCTION guard_customer_rep_edit_20261013()'
     OR NOT EXISTS (SELECT 1 FROM pg_proc
       WHERE oid = to_regprocedure('public.guard_customer_rep_edit_20261013()')
         AND strpos(prosrc, 'CUSTOMER_STATUS_ROLE_REQUIRED') > 0) THEN
    RAISE EXCEPTION 'CUSTOMER_WRITES_POSTFLIGHT: customer field guard or trigger drifted';
  END IF;

  -- Match the reviewed boolean expression after removing deparser aliases and whitespace.
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'customers' AND policyname = 'customers_insert'
       AND regexp_replace(with_check, '( AS [a-z_]+)|[[:space:]]', '', 'g') =
           '((SELECT_can_write_customers())AND(is_admin()OR(is_sales_rep()AND(assigned_sales_rep=(SELECTauth.uid())))))'
  ) THEN
    RAISE EXCEPTION 'CUSTOMER_WRITES_POSTFLIGHT: customers_insert must require sales reps to self-assign';
  END IF;
END;
$postflight$;

