-- ============================================================================
-- ROLLED-BACK smoke: Payment History and Month-End count one list (X3/X7, 20270410120000)
-- ----------------------------------------------------------------------------
-- REQUIRES 20270410120000_payments_received_one_list. Read-only on existing rows; its own fixtures roll back.
--   R1  every month of the last 14: Month-End's payments figure = the shared list's count and sum
--   R2  get_payments_received (as the first active admin) returns exactly the list's rows for those months
--   R3  with no signed-in user it is refused (Permission denied)
--   C1  a $1,234.00 check recorded today and returned today: this month's Month-End count goes up by 1 and its total
--       is unchanged; the list has the payment (+, counted) and the return (-, not counted) on today
--
-- HOW TO RUN: execute this whole file as ONE statement. It ALWAYS ends with
-- RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so nothing persists. Any other error is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_month date := date_trunc('month', (now() AT TIME ZONE 'America/Chicago')::date)::date;
  v_m date;
  v_me record;
  v_before record;
  v_list record;
  v_customer uuid;
  v_set uuid;
  v_suffix text := substr(md5(random()::text), 1, 8);
  v_err text;
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: active admin required'; END IF;

  -- R3 first, before any claims are set.
  BEGIN
    PERFORM public.get_payments_received();
    RAISE EXCEPTION 'SMOKE_FAIL: get_payments_received answered with no signed-in user';
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
    IF v_err LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF v_err NOT LIKE 'Permission denied%' THEN RAISE EXCEPTION 'SMOKE_FAIL: wrong refusal: %', v_err; END IF;
  END;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  FOR i IN 0 .. 13 LOOP
    v_m := (v_month - make_interval(months => i))::date;
    SELECT * INTO v_me FROM public._month_payments_received_20270208(v_m, (v_m + interval '1 month - 1 day')::date);
    SELECT count(*) FILTER (WHERE counts) AS n, COALESCE(sum(cents), 0)::bigint AS cents INTO v_list
      FROM public._payments_received_rows_20270410(v_m, (v_m + interval '1 month - 1 day')::date);
    IF (v_me.payment_count, v_me.total_cents) IS DISTINCT FROM (v_list.n, v_list.cents) THEN
      RAISE EXCEPTION 'SMOKE_FAIL: R1 % Month-End %/% vs list %/%', v_m, v_me.payment_count, v_me.total_cents, v_list.n, v_list.cents;
    END IF;
    -- Row by row: kind, day, customer, reference, cents, counted and payment/credit, not only the totals.
    IF (SELECT string_agg(t, ',' ORDER BY t) FROM (
          SELECT concat_ws('|', r.kind, r.day, r.customer_id, r.farm_name, r.reference, r.cents, r.counts, r.payment_id, r.credit_id,
                           r.paid_on, r.bank_returned_on) AS t
            FROM jsonb_to_recordset(public.get_payments_received(v_m, (v_m + interval '1 month - 1 day')::date))
              AS r(kind text, day date, customer_id uuid, farm_name text, reference text, cents bigint, counts boolean,
                   payment_id uuid, credit_id uuid, paid_on date, bank_returned_on date)) x)
       IS DISTINCT FROM
       (SELECT string_agg(t, ',' ORDER BY t) FROM (
          SELECT concat_ws('|', l.kind, l.day, l.customer_id, c.farm_name, l.reference, l.cents, l.counts, l.payment_id, l.credit_id,
                           l.paid_on, l.bank_returned_on) AS t
            FROM public._payments_received_rows_20270410(v_m, (v_m + interval '1 month - 1 day')::date) l
            LEFT JOIN public.customers c ON c.id = l.customer_id) y) THEN
      RAISE EXCEPTION 'SMOKE_FAIL: R2 % get_payments_received rows differ from the list', v_m;
    END IF;
  END LOOP;

  -- C1: a check paid and returned today.
  SELECT * INTO v_before FROM public._month_payments_received_20270208(v_month, (v_month + interval '1 month - 1 day')::date);
  INSERT INTO public.customers (farm_name) VALUES ('[E2E] X3X7 Returned Check ' || v_suffix) RETURNING id INTO v_customer;
  v_set := (public.allocate_payment(v_customer, 123400, 'check', 'X3X7-' || v_suffix, 'X3X7-' || v_suffix, v_today, 'smoke',
    '[]'::jsonb, v_admin, 'smoke-x3x7-pay-' || v_suffix) ->> 'allocation_set_id')::uuid;
  PERFORM public.record_returned_check(v_set, v_today, 'NSF (smoke)', v_admin, 'smoke-x3x7-ret-' || v_suffix);
  SELECT * INTO v_me FROM public._month_payments_received_20270208(v_month, (v_month + interval '1 month - 1 day')::date);
  IF (v_me.payment_count, v_me.total_cents) IS DISTINCT FROM (v_before.payment_count + 1, v_before.total_cents) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: C1 Month-End went %/% -> %/%', v_before.payment_count, v_before.total_cents, v_me.payment_count, v_me.total_cents;
  END IF;
  IF (SELECT string_agg(kind || ':' || cents || ':' || counts || ':' || day, ',' ORDER BY kind)
        FROM jsonb_to_recordset(public.get_payments_received(NULL, NULL, v_customer)) AS r(kind text, cents bigint, counts boolean, day date))
     IS DISTINCT FROM format('payment:123400:true:%s,returned_check:-123400:false:%s', v_today, v_today) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: C1 list rows for the fixture customer are wrong';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
