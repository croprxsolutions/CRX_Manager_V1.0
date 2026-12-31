-- ============================================================================
-- 20270502210000_field_invoice_date_sprayed
-- A field invoice made from a job carries the date the job was sprayed (Mason, 2026-12-23; #3269).
-- ============================================================================
-- Contract: docs/plans/2026-12-23-office-complete-sprayed-acres-CONTRACT.md.
--
-- WHY: Transfer to Invoice (by hand and automatic) and the split save copy jobs.job_date, the PLANNED day, into
--   invoices.application_date. A job planned for June 1 and sprayed on June 3 was filed on its spray record as June 3
--   and billed as June 1.
--
-- WHAT: one trigger. When a draft or unposted field-application invoice with a source job is inserted, or a save names
--   its application_date or job_id, application_date becomes the application_date of that job's completion record: the
--   record that kept the sprayed acres (as _job_sprayed_record_20270418), else the older one without them. That date is
--   the day sprayed as confirmed when the job was completed (20270503130000). A completion that sends no day (the phone
--   form, saved offline work, a page opened before the update, or any before that migration) is filed under the day the
--   job was started, or the planned day when no start was recorded.
--   A job with no such record keeps the date the caller sent, as today. Field-work (batch) jobs are among these: they
--   file one record per logged pass, and they cannot be invoiced yet (a3_refuse_batch_invoice_before_billing). The
--   release that lets them bill must choose their date.
--
-- WHY A TRIGGER: two private billing bodies write this column (_transfer_job_to_invoice_intent_impl_20260908 in two
--   places and _save_field_app_split_invoice_impl in two); one rule covers them all without rewriting either.
-- WHY SECURITY DEFINER: the date must not depend on which spray records the person billing may read. It returns no data.
--
-- NOT CHANGED: amounts, due dates, invoice_date, season, status, jobs.job_date, grants and posted invoices. The split
--   save still decides whether a quote price is valid by the planned day. Nothing is backfilled; an open draft made
--   earlier moves to the date sprayed only when the split save writes it again.
-- caller-analysis: _field_invoice_date_sprayed_20270502 :: trigger only; EXECUTE revoked from every API role
--
-- APPLY: as ONE transaction (the migration runner, or psql -1 with ON_ERROR_STOP).
-- ROLLBACK: scripts/smoke/field-invoice-date-sprayed-reverse.sql. No row is touched either way.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE field_invoice_date_sprayed_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  -- Statement by statement (autocommit) the marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.field_invoice_date_sprayed_tx') IS NULL THEN
    RAISE EXCEPTION 'FIELD_INVOICE_DATE_SPRAYED_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.field_invoice_date_sprayed_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'FIELD_INVOICE_DATE_SPRAYED_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  -- The bodies this rule was checked against. A changed one may write or read the date differently.
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
       WHERE p.oid = to_regprocedure('public._transfer_job_to_invoice_intent_impl_20260908(uuid,uuid,text)'))
       IS DISTINCT FROM '48235b24409328ff4a6c7cf864f9cb87' THEN
    RAISE EXCEPTION 'FIELD_INVOICE_DATE_SPRAYED_PREFLIGHT: Transfer to Invoice is not the reviewed body';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
       WHERE p.oid = to_regprocedure('public._save_field_app_split_invoice_impl(uuid,uuid,jsonb,jsonb,jsonb,uuid,uuid,text,text)'))
       IS DISTINCT FROM '64acc9fc21ce7d251c34cefde4ac3ff9' THEN
    RAISE EXCEPTION 'FIELD_INVOICE_DATE_SPRAYED_PREFLIGHT: the split save is not the reviewed body';
  END IF;
END
$preflight$;

CREATE FUNCTION public._field_invoice_date_sprayed_20270502()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_sprayed_on date;
BEGIN
  SELECT ar.application_date INTO v_sprayed_on
    FROM public.application_records ar
   WHERE ar.source_type = 'job' AND ar.source_id = NEW.job_id
     AND ar.job_applied_record_id IS NULL
   ORDER BY (ar.sprayed_revision IS NULL), ar.created_at, ar.id
   LIMIT 1;
  IF v_sprayed_on IS NOT NULL THEN
    NEW.application_date := v_sprayed_on;
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._field_invoice_date_sprayed_20270502() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._field_invoice_date_sprayed_20270502() FROM PUBLIC, anon, authenticated, service_role;

-- Runs before the guards that sort after it, so they judge the row as it will be stored.
CREATE TRIGGER ab_field_invoice_date_sprayed
  BEFORE INSERT OR UPDATE OF application_date, job_id ON public.invoices
  FOR EACH ROW
  WHEN (NEW.invoice_type = 'field_application' AND NEW.job_id IS NOT NULL AND NEW.status IN ('draft', 'unposted'))
  EXECUTE FUNCTION public._field_invoice_date_sprayed_20270502();

DO $postflight$
BEGIN
  -- tgtype 23 = BEFORE, FOR EACH ROW, INSERT OR UPDATE.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                  WHERE t.tgrelid = 'public.invoices'::regclass AND t.tgname = 'ab_field_invoice_date_sprayed'
                    AND t.tgenabled = 'O' AND t.tgtype = 23 AND t.tgqual IS NOT NULL
                    AND t.tgfoid = 'public._field_invoice_date_sprayed_20270502()'::regprocedure) THEN
    RAISE EXCEPTION 'FIELD_INVOICE_DATE_SPRAYED_POSTFLIGHT: the trigger is missing or off';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p
                  WHERE p.oid = to_regprocedure('public._field_invoice_date_sprayed_20270502()')
                    AND md5(replace(p.prosrc, chr(13), '')) = 'c265be1b9963abaecea64bae15667c5a'
                    AND pg_get_userbyid(p.proowner) = 'postgres' AND p.prosecdef
                    AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']) THEN
    RAISE EXCEPTION 'FIELD_INVOICE_DATE_SPRAYED_POSTFLIGHT: the trigger function has the wrong body, owner, mode or search_path';
  END IF;
  IF has_function_privilege('anon', 'public._field_invoice_date_sprayed_20270502()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._field_invoice_date_sprayed_20270502()', 'EXECUTE')
     OR has_function_privilege('service_role', 'public._field_invoice_date_sprayed_20270502()', 'EXECUTE') THEN
    RAISE EXCEPTION 'FIELD_INVOICE_DATE_SPRAYED_POSTFLIGHT: an API role can call the trigger function';
  END IF;
END
$postflight$;
