-- Migration: only an admin or Office settles an opening balance
-- STATUS: NOT APPLIED
-- Record: docs/reference/migrations.d/20270504090000_opening_balance_office_only.md
-- Contract: docs/plans/2026-12-30-opening-balance-office-only-CONTRACT.md
--
-- WHY: Mason, 2026-12-08 14:23Z (question 9): payments on an opening balance are taken by an admin or Office only. This
--   replaces the payment half of item 2 of 20270424020000_m14_rep_scope_followup.sql.
-- WHAT: one trigger on invoices. On an opening balance, a change to the paid, prepay-applied, credit-applied or
--   written-off amount (applied or taken back) is refused unless the signed-in user is an active admin or Office user.
--   It covers every function that settles an invoice, so none of their bodies change.
-- NOT CHANGED: who can open the invoice, statement and AR scope, how an opening balance is recorded, every other invoice
--   type, grants, data. A write with no signed-in user (the database owner) passes: every
--   settling function already refuses a caller who is not signed in.
-- ROLLBACK: a reviewed forward migration running scripts/smoke/opening-balance-office-only-reverse.sql.
SET LOCAL lock_timeout = '2s';

CREATE TEMP TABLE opening_balance_office_only_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.opening_balance_office_only_tx') IS NULL
     OR (SELECT transaction_id FROM pg_temp.opening_balance_office_only_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'OPENING_BALANCE_OFFICE_ONLY_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF to_regprocedure('public._guard_opening_balance_settlement_20270504()') IS NOT NULL THEN
    RAISE EXCEPTION 'OPENING_BALANCE_OFFICE_ONLY_PREFLIGHT: already applied';
  END IF;
  IF to_regprocedure('public._guard_opening_balance_invoice_20270416()') IS NULL
     OR to_regprocedure('public.is_admin()') IS NULL OR to_regprocedure('public.is_office()') IS NULL THEN
    RAISE EXCEPTION 'OPENING_BALANCE_OFFICE_ONLY_PREFLIGHT: opening balances (20270420180000) and the Office role must exist';
  END IF;
END;
$preflight$;

CREATE FUNCTION public._guard_opening_balance_settlement_20270504()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- IS NOT TRUE: a NULL from either helper refuses too.
  IF auth.uid() IS NOT NULL AND public.is_admin() IS NOT TRUE AND public.is_office() IS NOT TRUE THEN
    RAISE EXCEPTION 'OPENING_BALANCE_OFFICE_ONLY: only an admin or Office can record or undo a payment, prepay or credit on an opening balance';
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._guard_opening_balance_settlement_20270504() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._guard_opening_balance_settlement_20270504() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER guard_opening_balance_settlement
  BEFORE UPDATE OF paid_amount_cents, prepay_applied_cents, credit_applied_cents, write_off_cents ON public.invoices
  FOR EACH ROW
  WHEN (OLD.invoice_type = 'opening_balance'
        AND (OLD.paid_amount_cents IS DISTINCT FROM NEW.paid_amount_cents
             OR OLD.prepay_applied_cents IS DISTINCT FROM NEW.prepay_applied_cents
             OR OLD.credit_applied_cents IS DISTINCT FROM NEW.credit_applied_cents
             OR OLD.write_off_cents IS DISTINCT FROM NEW.write_off_cents))
  EXECUTE FUNCTION public._guard_opening_balance_settlement_20270504();

DO $postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger
                  WHERE tgrelid = 'public.invoices'::regclass AND tgname = 'guard_opening_balance_settlement'
                    AND tgenabled = 'O' AND NOT tgisinternal
                    AND tgtype = 19 AND tgqual IS NOT NULL  -- BEFORE UPDATE, each row, only when one of the four changes
                    AND (SELECT string_agg(a.attname, ',' ORDER BY a.attname) FROM pg_attribute a
                          WHERE a.attrelid = tgrelid AND a.attnum = ANY (tgattr::int2[]))
                        = 'credit_applied_cents,paid_amount_cents,prepay_applied_cents,write_off_cents'
                    AND tgfoid = 'public._guard_opening_balance_settlement_20270504()'::regprocedure) THEN
    RAISE EXCEPTION 'OPENING_BALANCE_OFFICE_ONLY_POSTFLIGHT: the trigger is missing, off or not the expected one';
  END IF;
  IF has_function_privilege('anon', 'public._guard_opening_balance_settlement_20270504()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._guard_opening_balance_settlement_20270504()', 'EXECUTE')
     OR has_function_privilege('service_role', 'public._guard_opening_balance_settlement_20270504()', 'EXECUTE') THEN
    RAISE EXCEPTION 'OPENING_BALANCE_OFFICE_ONLY_POSTFLIGHT: the guard must not be callable by app roles';
  END IF;
END;
$postflight$;
