-- ============================================================================
-- READ-ONLY smoke: the hand-made bill lookups agree with each other and refuse the wrong people (20270510150000)
-- ----------------------------------------------------------------------------
-- Writes nothing. As the signed-in role (authenticated) with real profiles:
--   A  an active admin: for the newest 50 jobs, every invoice named is a live field invoice with no job and no blend ticket;
--      and its fields, products and date name that job back;
--   B  an active driver or applicator and an unknown id: refused; signed out (anon): no EXECUTE.
-- HOW TO RUN: npm run smoke:live -- --spec hand_made_bill_warning (one statement; ends in SMOKE_PASS_ROLLBACK).
-- ============================================================================
DO $smoke$
DECLARE
  v_admin uuid;
  v_who uuid;
  v_job record;
  v_bill jsonb;
  v_bills jsonb;
  v_jobs jsonb;
  v_fields uuid[];
  v_products uuid[];
  v_invoice public.invoices%ROWTYPE;
  v_fails text := '';
  v_seen int := 0;
BEGIN
  IF to_regprocedure('public.get_hand_made_bills_for_job(uuid)') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270510150000_hand_made_bill_warning is not applied';
  END IF;
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin'; END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  FOR v_job IN SELECT id FROM public.jobs WHERE deleted_at IS NULL ORDER BY job_date DESC, id LIMIT 50 LOOP
    SET LOCAL ROLE authenticated;
    v_bills := public.get_hand_made_bills_for_job(v_job.id);
    RESET ROLE;
    FOR v_bill IN SELECT * FROM jsonb_array_elements(v_bills) LOOP
      v_seen := v_seen + 1;
      SELECT * INTO v_invoice FROM public.invoices WHERE id = (v_bill ->> 'invoice_id')::uuid;
      IF v_invoice.id IS NULL OR v_invoice.job_id IS NOT NULL OR v_invoice.blend_ticket_id IS NOT NULL OR v_invoice.deleted_at IS NOT NULL
         OR v_invoice.status IN ('voided', 'cancelled') OR v_invoice.invoice_type <> 'field_application' THEN
        v_fails := v_fails || ' [A: a named invoice is not a live hand-made one]';
      END IF;
      v_fields := ARRAY(SELECT l.field_id FROM public.field_app_locations l WHERE l.invoice_id = v_invoice.id OR l.invoice_group_id = v_invoice.invoice_group_id);
      v_products := ARRAY(SELECT ii.product_id FROM public.invoice_items ii WHERE ii.invoice_id = v_invoice.id AND ii.product_id IS NOT NULL);
      SET LOCAL ROLE authenticated;
      v_jobs := public.get_jobs_like_hand_made_invoice(v_fields, v_products, v_invoice.invoice_date);
      RESET ROLE;
      IF NOT v_jobs @> jsonb_build_array(jsonb_build_object('job_id', v_job.id)) THEN
        v_fails := v_fails || ' [A: an invoice does not name its job back]';
      END IF;
    END LOOP;
  END LOOP;
  FOR v_who IN (SELECT id FROM public.profiles WHERE role IN ('driver', 'applicator') AND is_active = true ORDER BY id LIMIT 2)
               UNION ALL SELECT gen_random_uuid() LOOP
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_who, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_who::text, true);
    BEGIN
      SET LOCAL ROLE authenticated;
      PERFORM public.get_hand_made_bills_for_job(gen_random_uuid());
      v_fails := v_fails || ' [B: answered someone who is not office]';
    EXCEPTION WHEN raise_exception THEN NULL;
    END;
    RESET ROLE;
  END LOOP;
  IF has_function_privilege('anon', 'public.get_hand_made_bills_for_job(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_jobs_like_hand_made_invoice(uuid[],uuid[],date)', 'EXECUTE') THEN
    v_fails := v_fails || ' [B: signed-out visitors may call it]';
  END IF;
  IF v_fails <> '' THEN RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: % named invoice(s) checked', v_seen;
END
$smoke$;
