-- ============================================================================
-- READ-ONLY smoke: the hand-made bill lookups agree with each other and refuse the wrong people (20270510150000)
-- ----------------------------------------------------------------------------
-- Writes nothing. As the signed-in role (authenticated) with real profiles:
--   A  an active admin: for the newest 50 jobs, every invoice named is a live field invoice with no job and no blend ticket;
--      and its fields, products and date name that job back; each job that can match is found by its own fields and planned day; and
--      an ungrouped hand-made invoice on a job's field and planned day is named; an unknown job or field gives an empty answer. With
--      no job that can match (live has none until field work is in use) it says ACCESS ONLY;
--   B  an active driver, an active applicator and an unknown id: both lookups refuse by permission; signed out (anon): no EXECUTE.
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
  v_found int := 0;
BEGIN
  IF to_regprocedure('public.get_hand_made_bills_for_job(uuid)') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270510150000_hand_made_bill_warning is not applied';
  END IF;
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin'; END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  FOR v_job IN SELECT j.id, j.job_date, ARRAY(SELECT jf.field_id FROM public.job_fields jf WHERE jf.job_id = j.id
                  UNION SELECT f.field_id FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
                   WHERE r.job_id = j.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0 AND f.field_id IS NOT NULL) AS fields
                 FROM public.jobs j
                WHERE j.deleted_at IS NULL AND j.status IN ('in_progress', 'completed', 'invoiced') AND j.field_ended_unsprayed_at IS NULL
                  AND j.job_date IS NOT NULL AND EXISTS (SELECT 1 FROM public.job_fields jf WHERE jf.job_id = j.id)
                ORDER BY j.job_date DESC, j.id LIMIT 50 LOOP
    SET LOCAL ROLE authenticated;
    v_bills := public.get_hand_made_bills_for_job(v_job.id);
    v_jobs := public.get_jobs_like_hand_made_invoice(v_job.fields, '{}', v_job.job_date);
    RESET ROLE;
    v_found := v_found + 1;
    IF NOT v_jobs @> jsonb_build_array(jsonb_build_object('job_id', v_job.id)) THEN
      v_fails := v_fails || ' [A: a job is not found by its own fields and day]';
    END IF;
    IF EXISTS (SELECT 1 FROM public.field_app_locations l JOIN public.invoices i ON i.id = l.invoice_id
                WHERE l.field_id = ANY (v_job.fields) AND i.invoice_group_id IS NULL AND i.invoice_date = v_job.job_date
                  AND i.invoice_type = 'field_application' AND i.job_id IS NULL AND i.blend_ticket_id IS NULL AND i.deleted_at IS NULL
                  AND i.status NOT IN ('voided', 'cancelled') AND EXISTS (SELECT 1 FROM public.invoice_items ii WHERE ii.invoice_id = i.id)
                  AND NOT v_bills @> jsonb_build_array(jsonb_build_object('invoice_id', i.id))) THEN
      v_fails := v_fails || ' [A: a hand-made invoice on the same field and day is not named]';
    END IF;
    FOR v_bill IN SELECT * FROM jsonb_array_elements(v_bills) LOOP
      v_seen := v_seen + 1;
      SELECT * INTO v_invoice FROM public.invoices WHERE id = (v_bill ->> 'invoice_id')::uuid;
      IF v_invoice.id IS NULL OR v_invoice.job_id IS NOT NULL OR v_invoice.blend_ticket_id IS NOT NULL OR v_invoice.deleted_at IS NOT NULL
         OR v_invoice.status IN ('voided', 'cancelled') OR v_invoice.invoice_type <> 'field_application'
         OR NOT EXISTS (SELECT 1 FROM public.invoice_items ii WHERE ii.invoice_id = v_invoice.id) THEN
        v_fails := v_fails || ' [A: a named invoice is not a live hand-made one with a line]';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.field_app_locations l
                      WHERE (l.invoice_id = v_invoice.id OR l.invoice_group_id = v_invoice.invoice_group_id) AND l.field_id = ANY (v_job.fields)
                        AND (l.invoice_id = v_invoice.id OR NOT EXISTS (SELECT 1 FROM public.field_app_location_shares s WHERE s.location_id = l.id)
                          OR EXISTS (SELECT 1 FROM public.field_app_location_shares s WHERE s.location_id = l.id AND s.customer_id = v_invoice.customer_id
                                        AND s.acres IS DISTINCT FROM 0))) THEN
        v_fails := v_fails || ' [A: a named invoice is for another farm''s field]';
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
  SET LOCAL ROLE authenticated;
  v_bills := public.get_hand_made_bills_for_job(gen_random_uuid());
  v_jobs := public.get_jobs_like_hand_made_invoice(ARRAY[gen_random_uuid()], NULL, NULL);
  RESET ROLE;
  IF v_bills IS DISTINCT FROM '[]'::jsonb OR v_jobs IS DISTINCT FROM '[]'::jsonb THEN
    v_fails := v_fails || ' [A: an unknown job or field did not give an empty answer]';
  END IF;
  FOR v_who IN (SELECT id FROM public.profiles WHERE role = 'driver' AND is_active = true ORDER BY id LIMIT 1)
               UNION ALL (SELECT id FROM public.profiles WHERE role = 'applicator' AND is_active = true ORDER BY id LIMIT 1)
               UNION ALL SELECT gen_random_uuid() LOOP
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_who, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_who::text, true);
    BEGIN
      SET LOCAL ROLE authenticated;
      PERFORM public.get_hand_made_bills_for_job(gen_random_uuid());
      v_fails := v_fails || ' [B: answered someone who is not office]';
    EXCEPTION WHEN raise_exception OR insufficient_privilege THEN
      IF SQLERRM NOT LIKE 'Permission denied%' THEN v_fails := v_fails || ' [B: refused for another reason]'; END IF;
    END;
    RESET ROLE;
    BEGIN
      SET LOCAL ROLE authenticated;
      PERFORM public.get_jobs_like_hand_made_invoice(ARRAY[gen_random_uuid()], NULL, NULL);
      v_fails := v_fails || ' [B: answered someone who is not office]';
    EXCEPTION WHEN raise_exception OR insufficient_privilege THEN
      IF SQLERRM NOT LIKE 'Permission denied%' THEN v_fails := v_fails || ' [B: refused for another reason]'; END IF;
    END;
    RESET ROLE;
  END LOOP;
  IF has_function_privilege('anon', 'public.get_hand_made_bills_for_job(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_jobs_like_hand_made_invoice(uuid[],uuid[],date)', 'EXECUTE') THEN
    v_fails := v_fails || ' [B: signed-out visitors may call it]';
  END IF;
  IF v_fails <> '' THEN RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails; END IF;
  IF v_found = 0 THEN
    RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: ACCESS ONLY. No job here can match yet, so matching was not checked; the prover covers it';
  END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: % job(s) and % named invoice(s) checked', v_found, v_seen;
END
$smoke$;
