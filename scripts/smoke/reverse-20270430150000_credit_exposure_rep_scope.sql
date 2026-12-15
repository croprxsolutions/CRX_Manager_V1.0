-- Restore exact prior body; local/reviewed use only. Run as one transaction.
BEGIN;
-- WHY: Limit credit amounts to billing staff and reps on the customer's commission split.
-- WHAT: Off-split reps receive null amounts and a current over boolean from the existing read RPC.
-- NOT CHANGED: Exposure calculation, caller role gate, full response for billing/split reps, grants.
-- ROLLBACK: scripts/smoke/reverse-20270430150000_credit_exposure_rep_scope.sql (one transaction).
-- STATUS: NOT APPLIED. Main restamps at merge time.
-- caller-analysis: customer_credit_exposure :: creditLimitGuard (quote status and transaction warnings).
-- M8's postflight hash includes metadata; the preflight below pins only CR-normalized prosrc.
SET LOCAL lock_timeout = '5s';
CREATE TEMP TABLE credit_exposure_rep_scope_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;
DO $transaction_guard$
BEGIN
  IF to_regclass('pg_temp.credit_exposure_rep_scope_tx') IS NULL THEN
    RAISE EXCEPTION 'CREDIT_REP_SCOPE_TRANSACTION_REQUIRED';
  END IF;
END;
$transaction_guard$;

DO $projected_pin$ BEGIN
 IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.customer_credit_exposure(uuid,bigint)'::regprocedure) IS DISTINCT FROM 'b1101bc787021b1712a06ecdd6369d30' THEN RAISE EXCEPTION 'CREDIT_PROJECTED_REVERSE_PREFLIGHT'; END IF;
END; $projected_pin$;
DROP FUNCTION public.customer_credit_exposure(uuid,bigint);

DO $preflight$
BEGIN
  IF to_regprocedure('public.customer_credit_exposure(uuid)') IS NULL
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname = 'customer_credit_exposure') <> 1 OR EXISTS (
    SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.customer_credit_exposure(uuid)')
    AND (md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM '6bb1d234a158eb13a31360f5aeeb22a5'
      OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef OR p.provolatile <> 's'
      OR p.prorettype <> 'jsonb'::regtype OR p.proretset OR p.proisstrict OR p.proleakproof
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR pg_get_function_arguments(p.oid) IS DISTINCT FROM 'p_customer_id uuid'
      OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                 FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
         IS DISTINCT FROM ARRAY['authenticated', 'postgres', 'service_role']::text[])
  ) THEN
    RAISE EXCEPTION 'CREDIT_REP_SCOPE_PREFLIGHT: unexpected body, settings or grants';
  END IF;
END;
$preflight$;

CREATE TEMP TABLE credit_exposure_rep_scope_metadata ON COMMIT DROP AS
SELECT proowner, proacl, prosecdef, proconfig, provolatile, proisstrict, proleakproof
FROM pg_proc WHERE oid = 'public.customer_credit_exposure(uuid)'::regprocedure;
CREATE OR REPLACE FUNCTION public.customer_credit_exposure(p_customer_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_credit_limit_cents bigint;
  v_exposure_cents bigint;
BEGIN
  -- Office staff only (active admin or sales rep), before anything is read.
  PERFORM public.require_admin_sales_rep_or_office();

  SELECT c.credit_limit_cents
    INTO v_credit_limit_cents
    FROM public.customers c
   WHERE c.id = p_customer_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CUSTOMER_NOT_FOUND: no customer with id %', p_customer_id
      USING ERRCODE = 'P0002';
  END IF;

  -- Every rep's invoices, not only the caller's: this is why the function is SECURITY DEFINER.
  SELECT COALESCE(SUM(GREATEST(i.balance_cents, 0)), 0)::bigint
    INTO v_exposure_cents
    FROM public.invoices i
   WHERE i.customer_id = p_customer_id
     AND i.status IN ('draft', 'unposted', 'posted', 'overdue')
     AND i.deleted_at IS NULL;

  RETURN jsonb_build_object(
    'customer_id', p_customer_id,
    -- 0 or less means "no limit" everywhere else in the database; say so with null.
    'credit_limit_cents', CASE WHEN v_credit_limit_cents > 0 THEN v_credit_limit_cents END,
    'exposure_cents', v_exposure_cents
  );
END;
$function$;

DO $postflight$
BEGIN
  IF to_regprocedure('public.customer_credit_exposure(uuid)') IS NULL
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname = 'customer_credit_exposure') <> 1 OR EXISTS (
    SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.customer_credit_exposure(uuid)')
    AND (md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM '687c1b9655ce7b7c0cd91ae3a302ebc4'
      OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef OR p.provolatile <> 's'
      OR p.prorettype <> 'jsonb'::regtype OR p.proretset OR p.proisstrict OR p.proleakproof
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR pg_get_function_arguments(p.oid) IS DISTINCT FROM 'p_customer_id uuid'
      OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                 FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
         IS DISTINCT FROM ARRAY['authenticated', 'postgres', 'service_role']::text[])
  ) THEN
    RAISE EXCEPTION 'CREDIT_REP_SCOPE_POSTFLIGHT: unexpected body, settings or grants';
  END IF;
END;
$postflight$;

DO $metadata$
BEGIN
  IF EXISTS (
    SELECT proowner, proacl, prosecdef, proconfig, provolatile, proisstrict, proleakproof
    FROM pg_proc WHERE oid = 'public.customer_credit_exposure(uuid)'::regprocedure
    EXCEPT SELECT * FROM pg_temp.credit_exposure_rep_scope_metadata
  ) THEN RAISE EXCEPTION 'CREDIT_REP_SCOPE_METADATA_CHANGED'; END IF;
END;
$metadata$;

DO $preflight$
BEGIN
  IF to_regprocedure('public.check_customer_credit_limit(uuid)') IS NULL
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname = 'check_customer_credit_limit') <> 1 OR EXISTS (
    SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.check_customer_credit_limit(uuid)')
    AND (md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM '9eadc9775bf03bd6a80c1262069e682b'
      OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef OR p.provolatile <> 'v'
      OR p.prorettype <> 'jsonb'::regtype OR p.proretset OR p.proisstrict OR p.proleakproof
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR pg_get_function_arguments(p.oid) IS DISTINCT FROM 'p_customer_id uuid'
      OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                 FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
         IS DISTINCT FROM ARRAY['authenticated', 'postgres', 'service_role']::text[])
  ) THEN
    RAISE EXCEPTION 'CREDIT_REP_SCOPE_PREFLIGHT: unexpected body, settings or grants';
  END IF;
END;
$preflight$;

CREATE TEMP TABLE credit_check_rep_scope_metadata ON COMMIT DROP AS
SELECT proowner, proacl, prosecdef, proconfig, provolatile, proisstrict, proleakproof
FROM pg_proc WHERE oid = 'public.check_customer_credit_limit(uuid)'::regprocedure;

CREATE OR REPLACE FUNCTION public.check_customer_credit_limit(p_customer_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_credit_limit_cents bigint;
  v_farm_name text;
  v_outstanding_ar_cents bigint;
BEGIN
  -- Office staff only (active admin or sales rep); every other account is refused (row 11.4).
  PERFORM public.require_admin_sales_rep_or_office();
  -- Get customer info
  SELECT credit_limit_cents, farm_name
  INTO v_credit_limit_cents, v_farm_name
  FROM customers
  WHERE id = p_customer_id;

  IF v_credit_limit_cents IS NULL OR v_credit_limit_cents <= 0 THEN
    RETURN jsonb_build_object(
      'exceeded', false,
      'credit_limit', 0,
      'outstanding_ar', 0,
      'farm_name', COALESCE(v_farm_name, '')
    );
  END IF;

  SELECT COALESCE(SUM(GREATEST(balance_cents, 0)), 0)
  INTO v_outstanding_ar_cents
  FROM invoices
  WHERE customer_id = p_customer_id
    AND status IN ('posted', 'overdue', 'unposted')
    AND deleted_at IS NULL;

  RETURN jsonb_build_object(
    'exceeded', v_outstanding_ar_cents > v_credit_limit_cents,
    'credit_limit', v_credit_limit_cents / 100.0,
    'outstanding_ar', v_outstanding_ar_cents / 100.0,
    'available_credit', GREATEST(v_credit_limit_cents - v_outstanding_ar_cents, 0) / 100.0,
    'farm_name', COALESCE(v_farm_name, '')
  );
END;
$function$;
DO $postflight$
BEGIN
  IF to_regprocedure('public.check_customer_credit_limit(uuid)') IS NULL
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname = 'check_customer_credit_limit') <> 1 OR EXISTS (
    SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.check_customer_credit_limit(uuid)')
    AND (md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM 'f48899a65f5f9b53c28339dd1020403c'
      OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef OR p.provolatile <> 'v'
      OR p.prorettype <> 'jsonb'::regtype OR p.proretset OR p.proisstrict OR p.proleakproof
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR pg_get_function_arguments(p.oid) IS DISTINCT FROM 'p_customer_id uuid'
      OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                 FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
         IS DISTINCT FROM ARRAY['authenticated', 'postgres', 'service_role']::text[])
  ) THEN
    RAISE EXCEPTION 'CREDIT_REP_SCOPE_POSTFLIGHT: unexpected body, settings or grants';
  END IF;
END;
$postflight$;

DO $metadata$
BEGIN
  IF EXISTS (
    SELECT proowner, proacl, prosecdef, proconfig, provolatile, proisstrict, proleakproof
    FROM pg_proc WHERE oid = 'public.check_customer_credit_limit(uuid)'::regprocedure
    EXCEPT SELECT * FROM pg_temp.credit_check_rep_scope_metadata
  ) THEN RAISE EXCEPTION 'CREDIT_REP_SCOPE_METADATA_CHANGED'; END IF;
END;
$metadata$;

COMMENT ON FUNCTION public.customer_credit_exposure(uuid) IS
  'Admin or sales rep: a customer''s credit limit (null = no limit, including a stored 0 or less) and whole open exposure in bigint cents (draft, unposted, posted and overdue invoice balances, negatives as 0, every rep''s invoices). Raises CUSTOMER_NOT_FOUND for an unknown id. Read-only.';
COMMENT ON FUNCTION public.check_customer_credit_limit(uuid) IS
  'Returns credit limit status for a customer including outstanding AR and whether limit is exceeded.';
COMMIT;
