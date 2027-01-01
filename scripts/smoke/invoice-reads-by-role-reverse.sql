-- Reverse of 20270505040000_invoice_reads_by_role.sql, for the proof's throwaway database. A correction on live goes
-- forward instead and keeps the role test. Amounts removed from saved replies are not put back; the
-- invoice holds them.
SET LOCAL lock_timeout = '1s';
-- The checks compare rule text, which names functions as this path sees them.
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE invoice_reads_by_role_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $reverse$
DECLARE
  v_body text;
  v record;
BEGIN
  IF current_setting('crx.proof_database', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'REVERSE_FAIL: for the proof database only';
  END IF;
  IF to_regclass('pg_temp.invoice_reads_by_role_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'REVERSE_FAIL: run this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.invoice_reads_by_role_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'REVERSE_FAIL: run this file as one transaction';
  END IF;
  LOCK TABLE public.invoices IN ACCESS EXCLUSIVE MODE;
  IF (SELECT regexp_replace(qual, '\s+', ' ', 'g') FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'invoices' AND policyname = 'invoices_select')
     IS DISTINCT FROM '(( SELECT is_admin() AS is_admin) OR ( SELECT is_office() AS is_office) OR (( SELECT is_sales_rep() AS is_sales_rep) AND ((created_by = ( SELECT auth.uid() AS uid)) OR (salesman_id = ( SELECT auth.uid() AS uid)))))' THEN
    RAISE EXCEPTION 'REVERSE_FAIL: invoices_select is not the 20270505040000 rule';
  END IF;
  -- Each function goes back to its earlier text: the changed lines are swapped, and the whole text is checked by its md5.
  FOR v IN SELECT * FROM (VALUES
      ('public.get_invoice_early_pay(uuid[])', '9baa6cf41fbb2e4dcdddf92fcf8395c1', 'd94690a2ed0cac0361de497e58da5353',
       ARRAY[$n$       -- invoices_select, the same test; the service role reads for the emailed PDF.
       AND (v_service OR public.is_admin() OR public.is_office()
            OR (public.is_sales_rep() AND (i.created_by = v_actor OR i.salesman_id = v_actor)))
$n$],
       ARRAY[$o$       -- invoices_select (M8), pinned by the preflight; the service role reads for the emailed PDF.
       AND (v_service OR public.is_admin() OR public.is_office() OR i.created_by = v_actor OR i.salesman_id = v_actor)
$o$]),
      ('public._complete_delivery_body_impl_20270307(uuid,text,uuid,jsonb,text,text,text,timestamp with time zone)',
       '555e2a0dedb90c491e83a37a0d098a1a', 'bbe9c44f7ade7d12f86bfe1c039d16ac',
       ARRAY[$n$'invoice_number', v_auto_invoice_number)$n$, $n$'invoice_number', i.invoice_number)$n$],
       ARRAY[$o$'invoice_number', v_auto_invoice_number, 'total_cents', v_auto_total_cents)$o$,
             $o$'invoice_number', i.invoice_number, 'total_cents', i.total_amount_cents)$o$])
    ) x(sig, md5_now, md5_before, now_text, before_text) LOOP
    SELECT replace(prosrc, chr(13), '') INTO v_body FROM pg_catalog.pg_proc WHERE oid = to_regprocedure(v.sig);
    IF md5(v_body) IS DISTINCT FROM v.md5_now THEN
      RAISE EXCEPTION 'REVERSE_FAIL: % is not the 20270505040000 text', v.sig;
    END IF;
    FOR i IN 1..cardinality(v.now_text) LOOP
      v_body := replace(v_body, v.now_text[i], v.before_text[i]);
    END LOOP;
    IF md5(v_body) IS DISTINCT FROM v.md5_before THEN
      RAISE EXCEPTION 'REVERSE_FAIL: the earlier text of % did not come back', v.sig;
    END IF;
    EXECUTE replace(replace(pg_get_functiondef(to_regprocedure(v.sig)), chr(13), ''),
      (SELECT replace(prosrc, chr(13), '') FROM pg_catalog.pg_proc WHERE oid = to_regprocedure(v.sig)), v_body);
  END LOOP;
  -- Inside this block, so a refusal above covers it.
  ALTER POLICY invoices_select ON public.invoices
    USING (public.is_admin() OR public.is_office() OR created_by = (SELECT auth.uid()) OR salesman_id = (SELECT auth.uid()));
END
$reverse$;

DO $reverse_postflight$
BEGIN
  IF (SELECT regexp_replace(qual, '\s+', ' ', 'g') FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'invoices' AND policyname = 'invoices_select')
     IS DISTINCT FROM '(is_admin() OR is_office() OR (created_by = ( SELECT auth.uid() AS uid)) OR (salesman_id = ( SELECT auth.uid() AS uid)))' THEN
    RAISE EXCEPTION 'REVERSE_FAIL: the earlier read rule did not come back';
  END IF;
  RAISE NOTICE 'REVERSE_OK';
END
$reverse_postflight$;
