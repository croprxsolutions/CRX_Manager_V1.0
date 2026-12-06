-- Migration: crew customer addresses
-- STATUS: NOT APPLIED
-- Record: docs/reference/migrations.d/20270417140000_crew_customer_addresses.md
-- Contract: docs/plans/2026-12-06-crew-customer-addresses-CONTRACT.md (follows #3142; KI-73 address bullet, To-Do 11.7).
--
-- WHAT: addresses_select on customer_addresses stops letting every active account read every customer's addresses.
--   Admin, office and sales rep read every address, as before. Anyone else reads only the address a delivery assigned
--   to them goes to (any status, any date, so a driver keeps an overdue or past stop; soft-deleted deliveries do not
--   count), and only while their profile is active.
-- BEHAVIOR: drivers keep the stop address on My Route and Delivery Detail; applicators read none (no applicator screen
--   reads addresses). Admin, office and sales rep are unchanged.
-- NOT CHANGED: write policies, grants, function bodies (the three SQL readers, _create_delivery_with_items_replay_impl_20261015,
--   save_customer and get_team_board_deliveries, are SECURITY DEFINER), data. No app change: every driver read is by the
--   delivery's own address id.
-- ROLLBACK: a reviewed corrective migration: ALTER POLICY addresses_select ON public.customer_addresses
--   USING ((SELECT public.is_active_profile()));
--   That re-opens every address to every active account: prefer a targeted forward fix; the full reverse needs Mason's yes.

-- Fail fast: ALTER POLICY takes an ACCESS EXCLUSIVE lock on customer_addresses; give up after 1s rather than queue every
-- address read behind this transaction (nothing has changed on timeout; re-run).
SET LOCAL lock_timeout = '1s';

CREATE TEMP TABLE crew_customer_addresses_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.crew_customer_addresses_tx') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.crew_customer_addresses_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;

  -- Hold customer_addresses until commit so the rule checked here cannot change before ours commits.
  LOCK TABLE public.customer_addresses IN ACCESS EXCLUSIVE MODE;

  IF (SELECT count(*) FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'customer_addresses' AND cmd IN ('SELECT', 'ALL')) <> 1 THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: customer_addresses has a read rule this file does not know';
  END IF;
  IF (SELECT qual FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'customer_addresses' AND policyname = 'addresses_select' AND cmd = 'SELECT'
         AND permissive = 'PERMISSIVE' AND roles = '{authenticated}'::name[])
     IS DISTINCT FROM '( SELECT is_active_profile() AS is_active_profile)' THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: addresses_select is not the 20260727174657 rule (already applied?)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
                  WHERE oid = 'public.customer_addresses'::regclass AND relrowsecurity) THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: customer_addresses must have row level security on';
  END IF;
END
$preflight$;

ALTER POLICY addresses_select ON public.customer_addresses
  USING ((SELECT public.is_admin() OR public.is_office() OR public.is_sales_rep())
         OR ((SELECT public.is_active_profile())
             AND EXISTS (SELECT 1 FROM public.deliveries d
                          WHERE d.delivery_address_id = customer_addresses.id
                            AND d.assigned_driver = (SELECT auth.uid())
                            AND d.deleted_at IS NULL)));

DO $postflight$
BEGIN
  IF (SELECT transaction_id FROM pg_temp.crew_customer_addresses_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: not the transaction the preflight ran in';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'customer_addresses' AND cmd IN ('SELECT', 'ALL')) <> 1
     OR (SELECT qual FROM pg_catalog.pg_policies
          WHERE schemaname = 'public' AND tablename = 'customer_addresses' AND policyname = 'addresses_select' AND cmd = 'SELECT'
            AND permissive = 'PERMISSIVE' AND roles = '{authenticated}'::name[])
        IS DISTINCT FROM '(( SELECT (is_admin() OR is_office() OR is_sales_rep())) OR (( SELECT is_active_profile() AS is_active_profile) AND (EXISTS ( SELECT 1
   FROM deliveries d
  WHERE ((d.delivery_address_id = customer_addresses.id) AND (d.assigned_driver = ( SELECT auth.uid() AS uid)) AND (d.deleted_at IS NULL))))))' THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: expected one read rule on customer_addresses: office roles, or the address of a delivery assigned to me';
  END IF;
  RAISE NOTICE 'POSTFLIGHT_OK';
END
$postflight$;
