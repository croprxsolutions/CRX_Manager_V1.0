-- ROLLBACK for 20270420140000_early_pay_discount_at_payment.sql (M5 early-pay discount at payment).
-- Shipped as its own reviewed migration only if needed. Apply as ONE transaction.
-- Refused while any early-pay discount row exists (taken or given back): dropping write_offs.kind would turn those
-- rows into plain write-offs and change what statements and screens call them. Offers already set on chemical-sale
-- invoices stay as printed figures (the pre-M5 meaning); nothing else changes.
-- Proven by scripts/smoke/prove-early-pay-discount-real-schema.mjs.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE m5_early_pay_reverse_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $reverse$
BEGIN
  IF to_regclass('pg_temp.m5_early_pay_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'M5_EARLY_PAY_REVERSE: apply this file as ONE transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.m5_early_pay_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'M5_EARLY_PAY_REVERSE: apply this file as ONE transaction';
  END IF;
  IF to_regprocedure('public._early_pay_discount_sync_20270410(uuid,boolean)') IS NULL THEN
    RAISE EXCEPTION 'M5_EARLY_PAY_REVERSE: 20270420140000 is not applied';
  END IF;
  LOCK TABLE public.write_offs IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.write_offs WHERE kind = 'early_pay_discount') THEN
    RAISE EXCEPTION 'M5_EARLY_PAY_REVERSE: early-pay discount rows exist; a reverse would relabel them as write-offs';
  END IF;
END;
$reverse$;

DROP TRIGGER invoices_early_pay_discount_20270410 ON public.invoices;
DROP FUNCTION public._early_pay_discount_on_money_20270410();
DROP FUNCTION public.set_invoice_early_pay_discount(uuid, numeric, date, text);
DROP FUNCTION public.get_invoice_early_pay(uuid[]);
DROP FUNCTION public._early_pay_discount_sync_20270410(uuid, boolean);
DROP FUNCTION public._early_pay_eligibility_20270410(uuid);
DROP FUNCTION public._early_pay_prepay_counts_20270410();
DROP FUNCTION public._early_pay_discount_base_cents_20270410(uuid);
DROP INDEX public.write_offs_one_active_early_pay;
ALTER TABLE public.write_offs DROP CONSTRAINT write_offs_kind_check;
ALTER TABLE public.write_offs DROP COLUMN kind;
