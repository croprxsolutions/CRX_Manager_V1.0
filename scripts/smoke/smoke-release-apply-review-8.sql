-- 20270429140000 (release v0.5.0 apply review 8). Invented customers, users, booking and jobs plus the real active admin
-- and sales rep. Every block rolls back.
-- H1: a REPEATABLE READ or SERIALIZABLE transaction cannot save a payment (allocate_payment) or a Prepay Credits check
--     (create_prepay_check_splits): RECEIPT_NEEDS_READ_COMMITTED, nothing saved.
-- H2: two identical duplicate warnings (admin, and a redacted one for a sales rep) carry different Record Anyway tokens;
--     a token from before a change to the matched receipts is refused; the fresh warning's token saves.
-- H3: a signed-in user cannot insert a billing activity entry a definer writer owns (payment_returned,
--     prepay_refunded_outside, payment_allocated), nor (unless admin or Office) one of the ten billing events the screens
--     log; admin and Office still log those ten, a rep still logs an ordinary entry.
-- H4: Start gives Billing Office and an applicator the same refusal for a missing job, and Office the same refusal for a
--     batch job; an admin still gets BATCH_JOB_START_FORBIDDEN.
-- G (regression, passes before and after): READ COMMITTED payment and Prepay Credits check save and log their entries;
--     Record Anyway with a fresh token saves; admin and Office start at-completion jobs.

  -- [H1]
BEGIN ISOLATION LEVEL REPEATABLE READ;
DO $h1$
DECLARE
  v_admin uuid;
  v_c uuid := gen_random_uuid();
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  INSERT INTO public.customers (id, farm_name, is_active) VALUES (v_c, '[R8] Invented isolation farm ' || v_c, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.allocate_payment(v_c, 40000, 'check', NULL, 'R8-101', NULL, 'smoke', '[]'::jsonb, v_admin, gen_random_uuid()::text);
    RAISE EXCEPTION 'SMOKE_FAIL: a REPEATABLE READ transaction saved a payment (H1)';
  EXCEPTION WHEN feature_not_supported THEN
    IF SQLERRM NOT LIKE 'RECEIPT_NEEDS_READ_COMMITTED:%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.create_prepay_check_splits(v_c, 'R8-102', '[{"label":"A","amount_cents":40000}]'::jsonb, v_admin,
                                              gen_random_uuid()::text, 40000);
    RAISE EXCEPTION 'SMOKE_FAIL: a REPEATABLE READ transaction saved a Prepay Credits check (H1)';
  EXCEPTION WHEN feature_not_supported THEN
    IF SQLERRM NOT LIKE 'RECEIPT_NEEDS_READ_COMMITTED:%' THEN RAISE; END IF;
  END;
  RESET ROLE;
  IF EXISTS (SELECT 1 FROM public.allocation_sets WHERE customer_id = v_c)
     OR EXISTS (SELECT 1 FROM public.prepay_credits WHERE customer_id = v_c) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a refused REPEATABLE READ save left a receipt (H1)';
  END IF;
END;
$h1$;
ROLLBACK;
BEGIN ISOLATION LEVEL SERIALIZABLE;
DO $h1s$
DECLARE
  v_admin uuid;
  v_c uuid := gen_random_uuid();
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  INSERT INTO public.customers (id, farm_name, is_active) VALUES (v_c, '[R8] Invented isolation farm ' || v_c, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.allocate_payment(v_c, 40000, 'check', NULL, 'R8-103', NULL, 'smoke', '[]'::jsonb, v_admin, gen_random_uuid()::text);
    RAISE EXCEPTION 'SMOKE_FAIL: a SERIALIZABLE transaction saved a payment (H1)';
  EXCEPTION WHEN feature_not_supported THEN
    IF SQLERRM NOT LIKE 'RECEIPT_NEEDS_READ_COMMITTED:%' THEN RAISE; END IF;
  END;
  RESET ROLE;
END;
$h1s$;
ROLLBACK;
  -- [/H1]

DO $smoke$
DECLARE
  v_admin uuid;
  v_rep uuid;
  v_c uuid := gen_random_uuid();
  v_c2 uuid := gen_random_uuid();
  v_set uuid;
  v_key text;
  v_text text;
  v_detail jsonb;
  v_detail2 jsonb;
  v_result jsonb;
  v_ev text;
  office_id uuid := gen_random_uuid();
  appl uuid := gen_random_uuid();
  customer uuid := gen_random_uuid();
  booking uuid := gen_random_uuid();
  section uuid := gen_random_uuid();
  j_batch uuid := gen_random_uuid();
  j_ok_admin uuid := gen_random_uuid();
  j_ok_office uuid := gen_random_uuid();
  c record;
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO v_rep FROM public.profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL OR v_rep IS NULL THEN RAISE EXCEPTION 'SMOKE_FAIL: an active admin and sales rep are required'; END IF;
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
    SELECT id, id::text || '@fixture.example.test' FROM unnest(ARRAY[office_id, appl]) id;
  INSERT INTO public.profiles (id, email, full_name, role, is_active, denied_pages)
    SELECT id, id::text || '@fixture.example.test', '[SMOKE] ' || id::text, role, true, '{}'::text[]
    FROM (VALUES (office_id, 'office'), (appl, 'applicator')) p(id, role);
  INSERT INTO public.customers (id, farm_name, is_active) VALUES
    (v_c, '[R8] Invented token farm ' || v_c, true), (v_c2, '[R8] Invented prepay farm ' || v_c2, true);
  INSERT INTO public.customers (id, farm_name, account_number) VALUES (customer, '[R8] Invented start farm', customer::text);
  INSERT INTO public.quotes (id, quote_number, customer_id, created_by, salesman_id, status)
    VALUES (booking, booking::text, customer, v_admin, v_rep, 'sent');
  INSERT INTO public.quote_sections (id, quote_id) VALUES (section, booking);
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres, stock_path,
                           quote_id, quote_section_id, season, applicator_id)
    SELECT j.id, j.id::text, customer, current_date, 'scheduled', v_admin, 10, j.path, booking, section, 2026, appl
    FROM (VALUES (j_batch, 'batch'), (j_ok_admin, 'at_completion'), (j_ok_office, 'at_completion')) j(id, path);
  SET LOCAL session_replication_role = origin;

  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  -- [G1] READ COMMITTED: a payment and a Prepay Credits check save, and their definer writers still log.
  v_result := public.allocate_payment(v_c, 41000, 'check', NULL, 'R8-201', NULL, 'smoke', '[]'::jsonb, v_admin, gen_random_uuid()::text);
  v_set := (v_result->>'allocation_set_id')::uuid;
  v_result := public.create_prepay_check_splits(v_c2, 'R8-301', '[{"label":"A","amount_cents":42000}]'::jsonb, v_admin,
                                                gen_random_uuid()::text, 42000);
  RESET ROLE;
  IF v_set IS NULL OR NOT EXISTS (SELECT 1 FROM public.prepay_credits WHERE customer_id = v_c2 AND original_amount_cents = 42000)
     OR NOT EXISTS (SELECT 1 FROM public.activity_feed WHERE customer_id = v_c AND event_type = 'payment_allocated') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a READ COMMITTED payment or Prepay Credits check did not save or log (G1)';
  END IF;
  SET LOCAL ROLE authenticated;
  -- [/G1]

  -- [H2] Two identical duplicate warnings: different tokens (admin, then a redacted sales rep).
  v_key := gen_random_uuid()::text;
  FOR c IN SELECT * FROM (VALUES (v_admin, false), (v_rep, true)) u(uid, redacted) LOOP
    PERFORM set_config('request.jwt.claim.sub', c.uid::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', c.uid, 'role', 'authenticated')::text, true);
    v_key := gen_random_uuid()::text;
    v_detail := NULL;
    FOR i IN 1..2 LOOP
      BEGIN
        PERFORM public.allocate_payment(v_c, 41000, 'check', NULL, 'R8-201', NULL, 'smoke', '[]'::jsonb, c.uid, v_key);
        RAISE EXCEPTION 'SMOKE_FAIL: a duplicate check saved without a warning (H2)';
      EXCEPTION WHEN SQLSTATE 'P0001' THEN
        IF SQLERRM NOT LIKE 'DUPLICATE_CHECK_RECEIPT:%' THEN RAISE; END IF;
        GET STACKED DIAGNOSTICS v_text = PG_EXCEPTION_DETAIL;
        v_detail2 := v_detail;
        v_detail := v_text::jsonb;
      END;
    END LOOP;
    IF COALESCE(v_detail->'redacted' = 'true'::jsonb, false) IS DISTINCT FROM c.redacted OR (v_detail - 'match_token') IS DISTINCT FROM (v_detail2 - 'match_token') THEN
      RAISE EXCEPTION 'SMOKE_FAIL: (H2) the two warnings differ beyond the token: % / %', v_detail2, v_detail;
    END IF;
    IF v_detail->>'match_token' = v_detail2->>'match_token' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: two identical warnings carry the same Record Anyway token (H2): %', CASE WHEN c.redacted THEN 'redacted' ELSE 'admin' END;
    END IF;
  END LOOP;
  -- A token from before the matched receipts changed is refused: the receipt gains reference R8-202, which this
  -- request also enters, so its matching set grows.
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_key := gen_random_uuid()::text;
  BEGIN
    PERFORM public.allocate_payment(v_c, 41000, 'check', 'R8-202', 'R8-201', NULL, 'smoke', '[]'::jsonb, v_admin, v_key);
    RAISE EXCEPTION 'SMOKE_FAIL: a duplicate check saved without a warning (H2 stale)';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'DUPLICATE_CHECK_RECEIPT:%' THEN RAISE; END IF;
    GET STACKED DIAGNOSTICS v_text = PG_EXCEPTION_DETAIL;
    v_detail := v_text::jsonb;
  END;
  RESET ROLE;
  SET LOCAL session_replication_role = replica;
  UPDATE public.allocation_sets SET reference_number = 'R8-202' WHERE id = v_set;
  SET LOCAL session_replication_role = origin;
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.allocate_payment(v_c, 41000, 'check', 'R8-202', 'R8-201', NULL, 'smoke', '[]'::jsonb, v_admin, v_key,
                                    p_confirm_duplicate_token => v_detail->>'match_token');
    RAISE EXCEPTION 'SMOKE_FAIL: Record Anyway accepted a stale token (H2)';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE 'DUPLICATE_CHECK_RECEIPT:%' THEN RAISE; END IF;
    GET STACKED DIAGNOSTICS v_text = PG_EXCEPTION_DETAIL;
    v_detail2 := v_text::jsonb;
  END;
  -- [/H2]

  -- [G2] Record Anyway with the fresh warning's token saves and logs the override.
  IF v_detail2 IS NULL THEN
    v_key := gen_random_uuid()::text;
    BEGIN
      PERFORM public.allocate_payment(v_c, 41000, 'check', NULL, 'R8-201', NULL, 'smoke', '[]'::jsonb, v_admin, v_key);
      RAISE EXCEPTION 'SMOKE_FAIL: a duplicate check saved without a warning (G2)';
    EXCEPTION WHEN SQLSTATE 'P0001' THEN
      IF SQLERRM NOT LIKE 'DUPLICATE_CHECK_RECEIPT:%' THEN RAISE; END IF;
      GET STACKED DIAGNOSTICS v_text = PG_EXCEPTION_DETAIL;
      v_detail2 := v_text::jsonb;
    END;
    v_result := public.allocate_payment(v_c, 41000, 'check', NULL, 'R8-201', NULL, 'smoke', '[]'::jsonb, v_admin, v_key,
                                        p_confirm_duplicate_token => v_detail2->>'match_token');
  ELSE
    v_result := public.allocate_payment(v_c, 41000, 'check', 'R8-202', 'R8-201', NULL, 'smoke', '[]'::jsonb, v_admin, v_key,
                                        p_confirm_duplicate_token => v_detail2->>'match_token');
  END IF;
  RESET ROLE;
  IF (v_result->>'success')::boolean IS NOT TRUE
     OR NOT EXISTS (SELECT 1 FROM public.activity_feed WHERE customer_id = v_c AND event_type = 'duplicate_check_recorded_anyway') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: Record Anyway with a fresh token did not save or log (G2): %', v_result;
  END IF;
  -- [/G2]

  -- [H3] Billing activity: definer-only events refused for everyone signed in; screen events only for admin and Office.
  FOR c IN SELECT * FROM (VALUES
      (v_rep, 'payment_returned', 'money_reversal', false), (v_rep, 'prepay_refunded_outside', 'prepay_credit', false),
      (v_admin, 'payment_returned', 'money_reversal', false), (v_admin, 'payment_allocated', 'allocation_set', false),
      (office_id, 'prepay_refunded_outside', NULL, false), (v_rep, 'prepay_applied', 'customer', false),
      (v_rep, 'commission_payment_posted', 'commission_payment', false), (v_rep, 'job_started', 'job', true),
      (v_admin, 'apply_write_off', 'invoice', true), (v_admin, 'write_off_reversed', 'invoice', true),
      (v_admin, 'return_credited', 'return', true), (v_admin, 'prepay_check_created', 'customer', true),
      (v_admin, 'prepay_applied', 'customer', true), (v_admin, 'prepay_batch_applied', NULL, true),
      (v_admin, 'commission_payment_created', 'commission_payment', true), (v_admin, 'commission_payment_posted', 'commission_payment', true),
      (v_admin, 'commission_payment_voided', 'commission_payment', true), (v_admin, 'commission_payment_batch_created', NULL, true),
      (office_id, 'prepay_check_created', 'customer', true)
    ) t(uid, ev, ent, allowed) LOOP
    PERFORM set_config('request.jwt.claim.sub', c.uid::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', c.uid, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    BEGIN
      INSERT INTO public.activity_feed (event_type, description, performed_by, related_entity_type, customer_id)
      VALUES (c.ev, '[R8] client entry', c.uid, c.ent, v_c);
      v_ev := 'inserted';
    EXCEPTION WHEN insufficient_privilege THEN
      v_ev := 'refused';
    END;
    RESET ROLE;
    IF c.allowed AND v_ev <> 'inserted' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: % (%) can no longer log % (H3)', c.uid, (SELECT role FROM public.profiles WHERE id = c.uid), c.ev;
    END IF;
    IF NOT c.allowed AND v_ev <> 'refused' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: a % inserted a forged % activity entry (H3)', (SELECT role FROM public.profiles WHERE id = c.uid), c.ev;
    END IF;
  END LOOP;
  -- [/H3]

  -- [H4] Start: one refusal for a missing job (Office, applicator) and for Office on a batch job.
  FOR c IN SELECT * FROM (VALUES
      ('office missing', office_id, gen_random_uuid(), 'Not authorized to start this job'),
      ('applicator missing', appl, gen_random_uuid(), 'Not authorized to start this job'),
      ('office batch', office_id, j_batch, 'Not authorized to start this job'),
      ('admin batch', v_admin, j_batch, 'BATCH_JOB_START_FORBIDDEN:%')
    ) t(label, uid, job, want) LOOP
    PERFORM set_config('request.jwt.claim.sub', c.uid::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', c.uid, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    BEGIN
      v_result := public.start_job(c.job, c.uid, gen_random_uuid()::text);
      RAISE EXCEPTION 'SMOKE_FAIL: % started (H4): %', c.label, v_result;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM LIKE 'SMOKE_FAIL%' THEN RAISE; END IF;
      IF SQLERRM NOT LIKE c.want THEN
        RAISE EXCEPTION 'SMOKE_FAIL: Start told % something else (H4): %', c.label, SQLERRM;
      END IF;
    END;
    RESET ROLE;
  END LOOP;
  -- [/H4]

  -- [G3] Admin and Office still start at-completion jobs.
  FOR c IN SELECT * FROM (VALUES (v_admin, j_ok_admin), (office_id, j_ok_office)) t(uid, job) LOOP
    PERFORM set_config('request.jwt.claim.sub', c.uid::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', c.uid, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    v_result := public.start_job(c.job, c.uid, gen_random_uuid()::text);
    RESET ROLE;
    IF v_result->>'status' IS DISTINCT FROM 'in_progress'
       OR NOT EXISTS (SELECT 1 FROM public.jobs WHERE id = c.job AND status = 'in_progress') THEN
      RAISE EXCEPTION 'SMOKE_FAIL: % did not start an at-completion job (G3): %', c.uid, v_result;
    END IF;
  END LOOP;
  -- [/G3]

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: release apply review 8 (read committed receipts, random Record Anyway token, no forged billing activity, one Start refusal)';
END;
$smoke$;
