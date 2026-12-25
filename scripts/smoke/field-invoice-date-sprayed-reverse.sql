-- Reverse of 20270502210000_field_invoice_date_sprayed. Run as ONE transaction (psql -1 with ON_ERROR_STOP).
-- Removes the trigger and its function. Touches no row: drafts made while it was on keep the date sprayed.
-- The migration ledger row (supabase_migrations.schema_migrations) stays; deal with it as its own approved step
-- before applying 20270502210000 again.

DO $reverse$
BEGIN
  -- Set in here so it holds even when the file is run without a transaction.
  PERFORM set_config('lock_timeout', '5s', true);
  IF to_regprocedure('public._field_invoice_date_sprayed_20270502()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.invoices'::regclass AND tgname = 'ab_field_invoice_date_sprayed') THEN
    RAISE EXCEPTION 'FIELD_INVOICE_DATE_SPRAYED_REVERSE_PREFLIGHT: the trigger or its function is not there';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
       WHERE p.oid = to_regprocedure('public._field_invoice_date_sprayed_20270502()'))
       IS DISTINCT FROM 'c265be1b9963abaecea64bae15667c5a' THEN
    RAISE EXCEPTION 'FIELD_INVOICE_DATE_SPRAYED_REVERSE_PREFLIGHT: the function is not the body this file removes';
  END IF;
  -- A trigger changed since (another condition, other columns, another function, switched off) is not the one this file removes.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
       WHERE t.tgrelid = 'public.invoices'::regclass AND t.tgname = 'ab_field_invoice_date_sprayed' AND t.tgenabled = 'O'
         AND t.tgfoid = 'public._field_invoice_date_sprayed_20270502()'::regprocedure
         AND replace(pg_get_triggerdef(t.oid), 'public.', '') = 'CREATE TRIGGER ab_field_invoice_date_sprayed BEFORE INSERT OR UPDATE OF application_date, job_id ON invoices FOR EACH ROW WHEN (((new.invoice_type = ''field_application''::text) AND (new.job_id IS NOT NULL) AND (new.status = ANY (ARRAY[''draft''::text, ''unposted''::text])))) EXECUTE FUNCTION _field_invoice_date_sprayed_20270502()') THEN
    RAISE EXCEPTION 'FIELD_INVOICE_DATE_SPRAYED_REVERSE_PREFLIGHT: the trigger is not the one this file removes';
  END IF;
  DROP TRIGGER ab_field_invoice_date_sprayed ON public.invoices;
  DROP FUNCTION public._field_invoice_date_sprayed_20270502();
  RAISE NOTICE 'REVERSE_OK';
END
$reverse$;
