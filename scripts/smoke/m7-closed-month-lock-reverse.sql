-- Rollback of 20270319130000_m7_closed_month_lock.sql (its own reviewed migration when needed).
-- Drops the six M7 row triggers, the two TRUNCATE guards, the two trigger functions and get_month_end_unbilled. No function body or row changes.
-- Run as one transaction (psql -1). Proven by scripts/smoke/prove-m7-closed-month-lock-real-schema.mjs.
SET LOCAL lock_timeout = '5s';
CREATE TEMP TABLE m7_closed_month_lock_reverse_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;
DO $preflight$
BEGIN
  IF to_regclass('pg_temp.m7_closed_month_lock_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'M7_LOCK_REVERSE: run this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.m7_closed_month_lock_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'M7_LOCK_REVERSE: run this file as one transaction';
  END IF;
  IF to_regprocedure('public._m7_refuse_closed_month_write()') IS NULL
     OR to_regprocedure('public._m7_period_close_guard()') IS NULL THEN
    RAISE EXCEPTION 'M7_LOCK_REVERSE: M7 is not installed';
  END IF;
END;
$preflight$;
DROP TRIGGER zzzz_m7_closed_month_invoices ON public.invoices;
DROP TRIGGER zzzz_m7_closed_month_allocation_sets ON public.allocation_sets;
DROP TRIGGER zzzz_m7_closed_month_prepay_credits ON public.prepay_credits;
DROP TRIGGER zzzz_m7_closed_month_payments ON public.payments;
DROP TRIGGER zzzz_m7_closed_month_money_reversals ON public.money_reversals;
DROP TRIGGER zzzz_m7_period_close_guard ON public.accounting_periods;
DROP TRIGGER m7_refuse_prepay_credit_truncate ON public.prepay_credits;
DROP TRIGGER m7_refuse_accounting_period_truncate ON public.accounting_periods;
DROP FUNCTION public._m7_refuse_closed_month_write();
DROP FUNCTION public._m7_period_close_guard();
DROP FUNCTION public.get_month_end_unbilled(date, date);
DO $done$ BEGIN RAISE NOTICE 'M7_LOCK_REVERSE_OK'; END; $done$;
