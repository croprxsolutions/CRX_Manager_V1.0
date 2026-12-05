-- =============================================================================
-- #2976 / KI-119 and #2971: Customers Page Access and Office customer saves
--
-- WHY: Settings > Page Access governs Customers saves at the database boundary.
-- Mason approved Office customer creation and editing on 2026-12-04.
-- WHAT: Enforce Customers access after the original actor and role checks and
-- before the retry lookup. Office creates unassigned customers through save_customer
-- and gets rep-limited edits through the RPC and direct writes. Apply the page
-- check to the existing direct write policies. Address/contact writers are confined to Customer screens. Call Lists
-- reads contacts and writes interactions, so it keeps its existing access.
-- Address write grants stay as they were. Contacts have no DELETE policy.
-- Read policies, rep self-assignment, other page gates and Office billing are preserved.
-- The boolean helper reads only the caller's own active profile. Its definer
-- context keeps the authorization result independent of caller profile RLS.
-- ROLLBACK: New forward migration restoring the three pinned function definitions,
-- the prior page helper comment and write policies, then dropping caller_page_allowed(text)
-- and the customers_finance_charge_nonnegative trigger and its function.
-- Customers created while Office access was enabled remain unassigned until assigned by an admin.
-- =============================================================================

SET LOCAL lock_timeout = '5s';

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
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
      WHERE p.oid = to_regprocedure('public.guard_customer_rep_edit_20261013()'))
     IS DISTINCT FROM '67f7df38fed4788191db38a4de30575c' THEN
    RAISE EXCEPTION 'PREFLIGHT_CUSTOMER_REP_GUARD_DRIFT: expected the 20261111100000 body';
  END IF;
  -- The seven write policies altered below, as left by 20260206174345 and 20261013220000.
  IF (SELECT md5(string_agg(tablename || '.' || policyname || '|' || cmd || '|' || coalesce(qual, '') || '|' || coalesce(with_check, ''),
                            E'\n' ORDER BY tablename, policyname))
      FROM pg_policies WHERE schemaname = 'public' AND (tablename, policyname) IN (
        ('customers', 'customers_insert'), ('customers', 'customers_update'),
        ('customer_addresses', 'addresses_insert'), ('customer_addresses', 'addresses_update'),
        ('customer_addresses', 'addresses_delete'),
        ('customer_contacts', 'customer_contacts_insert'), ('customer_contacts', 'customer_contacts_update')))
     IS DISTINCT FROM '18d4326fd292fd864ac26eb40bb1db16' THEN
    RAISE EXCEPTION 'PREFLIGHT_CUSTOMER_WRITE_POLICY_DRIFT: expected the 20261013220000 policy texts';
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
  IF (v_role IS DISTINCT FROM 'sales_rep' AND NOT (p_page = 'customers' AND v_role IS NOT DISTINCT FROM 'office'))
     OR p_page = ANY (COALESCE(v_denied, ARRAY[]::text[])) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: %', p_page USING ERRCODE = '42501';
  END IF;
END;
$function$;

COMMENT ON FUNCTION public._require_page_access(text) IS
  'KI-119: allows active admins, and active sales reps without p_page in profiles.denied_pages. Office follows the same denied-page check for customers only. Pages: reports, sales-reports, inventory, customers.';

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
  USING ((public.is_admin() OR public.is_sales_rep() OR public.is_office()) AND (SELECT public.caller_page_allowed('customers')))
  WITH CHECK ((public.is_admin() OR public.is_sales_rep() OR public.is_office()) AND (SELECT public.caller_page_allowed('customers')));

ALTER POLICY addresses_insert ON public.customer_addresses
  WITH CHECK ((public.is_admin() OR public.is_sales_rep() OR public.is_office()) AND (SELECT public.caller_page_allowed('customers')));
ALTER POLICY addresses_update ON public.customer_addresses
  USING ((public.is_admin() OR public.is_sales_rep() OR public.is_office()) AND (SELECT public.caller_page_allowed('customers')))
  WITH CHECK ((public.is_admin() OR public.is_sales_rep() OR public.is_office()) AND (SELECT public.caller_page_allowed('customers')));
ALTER POLICY addresses_delete ON public.customer_addresses
  USING (public.is_admin() AND (SELECT public.caller_page_allowed('customers')));

ALTER POLICY customer_contacts_insert ON public.customer_contacts
  WITH CHECK ((public.is_admin() OR public.is_sales_rep() OR public.is_office()) AND (SELECT public.caller_page_allowed('customers')));
ALTER POLICY customer_contacts_update ON public.customer_contacts
  USING ((public.is_admin() OR public.is_sales_rep() OR public.is_office()) AND (SELECT public.caller_page_allowed('customers')))
  WITH CHECK ((public.is_admin() OR public.is_sales_rep() OR public.is_office()) AND (SELECT public.caller_page_allowed('customers')));

-- The finance-charge run treats grace days as an offset from the due date, so a negative value
-- would charge invoices that are still current. Refuse a negative grace period or a negative or
-- non-finite rate from every writer (save_customer and direct updates) when it is set, changed, or
-- when finance charges are turned on. An unchanged legacy value does not block other edits.
CREATE OR REPLACE FUNCTION public.guard_customer_finance_charge_nonnegative()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_all boolean := TG_OP = 'INSERT'
    OR (NEW.finance_charge_enabled IS DISTINCT FROM false AND OLD.finance_charge_enabled IS NOT DISTINCT FROM false);
BEGIN
  -- The finance-charge run treats a NULL enabled flag as on, so leaving false counts as turning on.
  -- numeric NaN sorts above Infinity, so one comparison refuses both.
  IF (NEW.finance_charge_grace_days < 0
      AND (v_all OR NEW.finance_charge_grace_days IS DISTINCT FROM OLD.finance_charge_grace_days))
     OR ((NEW.finance_charge_rate < 0 OR NEW.finance_charge_rate >= 'Infinity'::numeric)
      AND (v_all OR NEW.finance_charge_rate IS DISTINCT FROM OLD.finance_charge_rate)) THEN
    RAISE EXCEPTION 'FINANCE_CHARGE_NEGATIVE: finance-charge grace days cannot be negative, and the rate must be zero or a positive number'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.guard_customer_finance_charge_nonnegative() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS customers_finance_charge_nonnegative ON public.customers;
CREATE TRIGGER customers_finance_charge_nonnegative
  BEFORE INSERT OR UPDATE OF finance_charge_enabled, finance_charge_grace_days, finance_charge_rate ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.guard_customer_finance_charge_nonnegative();

-- Keep the guard invoker so current_user still distinguishes direct edits from billing RPCs.
CREATE OR REPLACE FUNCTION public.guard_customer_rep_edit_20261013()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_default_tier integer;
BEGIN
  IF public.is_admin() OR NOT (public.is_sales_rep() OR public.is_office()) THEN
    RETURN NEW;
  END IF;
  -- A customer a rep creates directly starts with no prepay balance (prepayments add it later).
  IF TG_OP = 'INSERT' THEN
    IF COALESCE(NEW.prepay_balance_cents, 0) <> 0 AND current_user = 'authenticated' THEN
      RAISE EXCEPTION 'PREPAY_BALANCE_SERVER_ONLY: a prepay balance changes only through prepayments and payments';
    END IF;
    -- Only an admin sets a new customer's split too (Mason 2026-10-27); a rep's create carries none.
    IF COALESCE(NEW.default_commission_split, 'null'::jsonb) <> 'null'::jsonb THEN
      RAISE EXCEPTION 'COMMISSION_SPLIT_ADMIN_ONLY: only an admin can set a customer''s default commission split';
    END IF;
    -- Price tiers and credit limits are admin-only (Mason 2026-11-01): a rep's new customer starts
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
  -- M8 already lets Office read every invoice. The existing definer read is still needed for reps.
  IF OLD.is_active IS TRUE AND NEW.is_active IS NOT TRUE
     AND (CASE WHEN public.is_office() THEN EXISTS (
       SELECT 1 FROM public.invoices i
       WHERE i.customer_id = OLD.id AND i.status IN ('posted', 'overdue') AND i.deleted_at IS NULL
     ) ELSE public._customer_has_open_invoice_20261013(OLD.id) END) THEN
    RAISE EXCEPTION 'CUSTOMER_HAS_OPEN_INVOICES: this customer has posted or overdue invoices; resolve them before deactivating it';
  END IF;
  IF NEW.prepay_balance_cents IS DISTINCT FROM OLD.prepay_balance_cents
     AND current_user = 'authenticated' THEN
    RAISE EXCEPTION 'PREPAY_BALANCE_SERVER_ONLY: a prepay balance changes only through prepayments and payments';
  END IF;
  RETURN NEW;
END;
$function$;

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
    AND role IN ('admin', 'sales_rep', 'office');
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
  IF v_actor_role = 'office' AND v_is_new THEN
    -- The existing screens send the Office caller's ID. Store no assignment for that request.
    IF NULLIF((p_customer_payload->>'assigned_sales_rep')::uuid, v_actor) IS NOT NULL THEN
      RAISE EXCEPTION 'OFFICE_CANNOT_ASSIGN_REP';
    END IF;
  ELSIF v_actor_role <> 'admin' THEN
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
      -- this check and the UPDATE. The admin-only field rules are enforced by
      -- customers_guard_rep_edit_20261013 for reps and Office alike.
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
      -- Office cannot read Settings (settings_select), so its screens fall back to tier 1.
      -- Store the Settings Default Tier the guard expects, read the same way (2 or 3, else 1).
      CASE WHEN v_actor_role = 'office'
        THEN COALESCE((SELECT CASE WHEN s.setting_value IN ('2', '3') THEN s.setting_value::integer ELSE 1 END
                         FROM public.app_settings s WHERE s.setting_key = 'default_tier'), 1)
        ELSE COALESCE((p_customer_payload->>'assigned_tier')::integer, 1) END,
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

DO $postflight$
DECLARE
  v_helper regprocedure := 'public.caller_page_allowed(text)'::regprocedure;
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
      WHERE p.oid = 'public._require_page_access(text)'::regprocedure)
     IS DISTINCT FROM 'c9c220391c5ec19b9fe1fd31de86dd42'
    OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
        WHERE p.oid = 'public.save_customer(uuid,jsonb,jsonb,uuid,text)'::regprocedure)
       IS DISTINCT FROM '032866068b2ffa50bc0f443efce585ab'
    OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
        WHERE p.oid = 'public.guard_customer_rep_edit_20261013()'::regprocedure)
       IS DISTINCT FROM 'e5c1cd5397ea19c81e619bc2922070d9' THEN
    RAISE EXCEPTION 'POSTFLIGHT_CUSTOMER_PAGE_FUNCTION_DRIFT';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = v_helper AND p.prosecdef AND p.provolatile = 's'
       AND md5(replace(p.prosrc, chr(13), '')) = '3fd9431dda048f550b9f15a6ff18e151'
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
       AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
       AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_CUSTOMER_PAGE_HELPER_SECURITY';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_trigger t ON t.tgfoid = p.oid
     WHERE p.oid = 'public.guard_customer_rep_edit_20261013()'::regprocedure
       AND NOT p.prosecdef AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND p.proacl = ARRAY['postgres=X/postgres']::aclitem[]
       AND t.tgrelid = 'public.customers'::regclass
       AND t.tgname = 'customers_guard_rep_edit_20261013' AND t.tgenabled = 'O'
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_CUSTOMER_REP_GUARD_SECURITY';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_trigger t ON t.tgfoid = p.oid
     WHERE p.oid = 'public.guard_customer_finance_charge_nonnegative()'::regprocedure
       AND NOT p.prosecdef AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND md5(replace(p.prosrc, chr(13), '')) = 'a24c505c7eafb6ee0c850e325eed9495'
       AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
       AND t.tgrelid = 'public.customers'::regclass
       AND t.tgname = 'customers_finance_charge_nonnegative' AND t.tgenabled = 'O'
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_CUSTOMER_FINANCE_CHARGE_GUARD';
  END IF;

  IF (SELECT count(*)
      FROM (VALUES
        ('customers', 'customers_insert', 'INSERT', false),
        ('customers', 'customers_update', 'UPDATE', true),
        ('customers', 'customers_delete', 'DELETE', false),
        ('customer_addresses', 'addresses_insert', 'INSERT', true),
        ('customer_addresses', 'addresses_update', 'UPDATE', true),
        ('customer_addresses', 'addresses_delete', 'DELETE', false),
        ('customer_contacts', 'customer_contacts_insert', 'INSERT', true),
        ('customer_contacts', 'customer_contacts_update', 'UPDATE', true)
      ) AS expected(tablename, policyname, cmd, allows_office)
      JOIN pg_policies p ON p.tablename = expected.tablename AND p.policyname = expected.policyname AND p.cmd = expected.cmd
      WHERE p.schemaname = 'public' AND p.permissive = 'PERMISSIVE'
        AND CASE WHEN p.cmd = 'INSERT' THEN p.qual IS NULL
                 WHEN p.policyname = 'customers_delete' THEN p.qual = 'is_admin()'
                 ELSE p.qual LIKE '%AND ( SELECT caller_page_allowed(''customers''::text)%'
                      AND (p.qual LIKE '%is_office()%') = expected.allows_office END
        AND CASE WHEN p.cmd = 'DELETE' THEN p.with_check IS NULL
                 ELSE p.with_check LIKE '%AND ( SELECT caller_page_allowed(''customers''::text)%'
                      AND (p.with_check LIKE '%is_office()%') = expected.allows_office END
        AND (p.policyname <> 'customers_insert' OR p.with_check LIKE '%assigned_sales_rep = ( SELECT auth.uid()%')) <> 8 THEN
    RAISE EXCEPTION 'POSTFLIGHT_CUSTOMER_PAGE_POLICIES';
  END IF;
  -- Permissive policies OR together, so all write policies must be accounted for above.
  IF (SELECT count(*) FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename IN ('customers', 'customer_addresses', 'customer_contacts')
       AND permissive = 'PERMISSIVE'
       AND cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL')) <> 8 THEN
    RAISE EXCEPTION 'POSTFLIGHT_CUSTOMER_PAGE_EXTRA_WRITE_POLICY';
  END IF;
END;
$postflight$;
