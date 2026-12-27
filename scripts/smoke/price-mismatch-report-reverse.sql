-- Rollback for 20270502310000_price_mismatch_report. Run as ONE transaction (psql -1).
-- Drops exactly what the migration created: the trigger, three functions and the three order_items columns WITH THEIR
-- VALUES (the kept quote prices are lost; they cannot be worked out again later) and the reasons' retry receipts.
-- Reasons already written stay in financial_audit_log (kind quote_price_reason). Take the screens back first.
SET LOCAL lock_timeout = '5s';

DO $pre$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION 'PRICE_MISMATCH_REPORT_REVERSE: run this file as one transaction (psql -1)';
  END IF;
  IF to_regprocedure('public._keep_quote_price_20270502()') IS NULL THEN
    RAISE EXCEPTION 'PRICE_MISMATCH_REPORT_REVERSE: not applied, or already rolled back';
  END IF;
END
$pre$;

DROP TRIGGER zzzzz_keep_quote_price_20270502 ON public.order_items;
DROP FUNCTION public._keep_quote_price_20270502();
DROP FUNCTION public.get_price_mismatch_report(date, date, uuid);
DROP FUNCTION public.set_price_mismatch_reasons(jsonb, uuid, text);
ALTER TABLE public.order_items DROP COLUMN quoted_price_cents, DROP COLUMN quoted_quote_id, DROP COLUMN priced_by;
DELETE FROM public.idempotency_keys WHERE operation = 'set_price_mismatch_reasons';
