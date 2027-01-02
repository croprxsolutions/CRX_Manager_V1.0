-- ============================================================================
-- READ-ONLY smoke: the P&L commission detail adds up to the P&L, for admins only (20270509130000)
-- ----------------------------------------------------------------------------
-- Reads whatever sales the database holds; writes nothing. As the signed-in role (authenticated) with real profiles:
--   A  an active admin: each of the last 24 months, the two years as one range, and three uneven ranges. The detail's P&L
--      rows are get_bottom_line_pnl's, its net is that Commissions line, its entries add up to its two subtotals, its
--      return entries are the take-back ledger's, every entry's day is in the range and no entry is listed twice; the
--      months together are the two years;
--   B  a range that ends before it starts: zeros and no entries;
--   C  an active sales rep, driver, applicator and office profile (those that exist) and an unknown id: refused;
--      signed out (anon): no EXECUTE.
-- The amounts themselves are proven on invented sales by prove-pnl-commission-detail-real-schema.mjs.
-- Its reads are separate statements: a sale posted or credited while it runs can fail (A). Run it once more before believing that.
-- HOW TO RUN: npm run smoke:live -- --spec get_pnl_commission_detail (one statement; ends in SMOKE_PASS_ROLLBACK).
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_who record;
  v_first date := (date_trunc('month', now() AT TIME ZONE 'America/Chicago') - interval '23 months')::date;
  v_end date := (date_trunc('month', now() AT TIME ZONE 'America/Chicago') + interval '1 month - 1 day')::date;
  v_range record;
  d jsonb;
  v_pnl jsonb;
  v_entries int;
  v_taken numeric;
  v_months numeric := 0;
  v_whole numeric;
  v_read int := 0;
  v_fails text := '';
BEGIN
  IF to_regprocedure('public.get_pnl_commission_detail(date,date)') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270509130000_pnl_commission_detail is not applied';
  END IF;
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin';
  END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  FOR v_range IN
    SELECT 'month' AS what, m::date AS s, (m + interval '1 month - 1 day')::date AS e FROM generate_series(v_first::timestamp, v_end::timestamp, interval '1 month') m
    UNION ALL SELECT 'whole', v_first, v_end
    UNION ALL SELECT 'part', v_first + 11, v_end - 17
    UNION ALL SELECT 'part', v_end - 45, v_end - 13
    UNION ALL SELECT 'part', v_end - 200, v_end - 200
  LOOP
    SET LOCAL ROLE authenticated;
    d := public.get_pnl_commission_detail(v_range.s, v_range.e);
    SELECT jsonb_agg(to_jsonb(r)) INTO v_pnl FROM public.get_bottom_line_pnl(v_range.s, v_range.e) r;
    RESET ROLE;
    v_read := v_read + 1;
    SELECT COALESCE(-sum(t.cents), 0) INTO v_taken FROM public.commission_return_takebacks t WHERE t.recognized_on BETWEEN v_range.s AND v_range.e;
    SELECT count(*) INTO v_entries FROM jsonb_array_elements(d -> 'entries');
    IF d -> 'pnl' IS DISTINCT FROM v_pnl
       OR (d ->> 'net_cents')::numeric IS DISTINCT FROM (SELECT (x ->> 'amount')::numeric * 100 FROM jsonb_array_elements(v_pnl) x WHERE x ->> 'line_item' = 'Commissions')
       OR (d ->> 'net_cents')::numeric IS DISTINCT FROM (d ->> 'earned_cents')::numeric + (d ->> 'adjustment_cents')::numeric
       OR (d ->> 'adjustment_cents')::numeric IS DISTINCT FROM v_taken
       OR (d ->> 'earned_cents')::numeric IS DISTINCT FROM (SELECT COALESCE(sum((x ->> 'amount_cents')::numeric), 0) FROM jsonb_array_elements(d -> 'entries') x WHERE x ->> 'kind' = 'earned')
       OR (d ->> 'adjustment_cents')::numeric IS DISTINCT FROM (SELECT COALESCE(sum((x ->> 'amount_cents')::numeric), 0) FROM jsonb_array_elements(d -> 'entries') x WHERE x ->> 'kind' = 'return')
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(d -> 'entries') x WHERE (x ->> 'date')::date NOT BETWEEN v_range.s AND v_range.e OR (x ->> 'amount_cents')::numeric = 0)
       OR (SELECT count(DISTINCT (x ->> 'kind', x ->> 'id')) FROM jsonb_array_elements(d -> 'entries') x) <> v_entries THEN
      v_fails := v_fails || format(' (A) %s %s to %s does not tie;', v_range.what, v_range.s, v_range.e);
    END IF;
    IF v_range.what = 'month' THEN v_months := v_months + (d ->> 'net_cents')::numeric; END IF;
    IF v_range.what = 'whole' THEN v_whole := (d ->> 'net_cents')::numeric; END IF;
  END LOOP;
  IF v_months IS DISTINCT FROM v_whole THEN
    v_fails := v_fails || ' (A) the 24 months do not add up to the two years;';
  END IF;

  SET LOCAL ROLE authenticated;
  d := public.get_pnl_commission_detail(v_end, v_first);
  RESET ROLE;
  IF d -> 'entries' IS DISTINCT FROM '[]'::jsonb OR (d ->> 'net_cents') IS DISTINCT FROM '0' THEN
    v_fails := v_fails || ' (B) a range ending before it starts is not empty;';
  END IF;

  FOR v_who IN
    SELECT DISTINCT ON (p.role) p.role::text AS role, p.id FROM public.profiles p
     WHERE p.is_active = true AND p.role IN ('sales_rep', 'driver', 'applicator', 'office') ORDER BY p.role, p.created_at, p.id
  LOOP
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_who.id, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_who.id::text, true);
    BEGIN
      SET LOCAL ROLE authenticated;
      PERFORM public.get_pnl_commission_detail(v_first, v_end);
      v_fails := v_fails || format(' (C) %s was answered;', v_who.role);
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM <> 'Permission denied: requires admin role' THEN v_fails := v_fails || format(' (C) %s: %s;', v_who.role, SQLERRM); END IF;
    END;
    RESET ROLE;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000000","role":"authenticated"}', true);
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000000', true);
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM public.get_pnl_commission_detail(v_first, v_end);
    v_fails := v_fails || ' (C) an unknown id was answered;';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'Permission denied: requires admin role' THEN v_fails := v_fails || format(' (C) unknown id: %s;', SQLERRM); END IF;
  END;
  RESET ROLE;
  IF has_function_privilege('anon', 'public.get_pnl_commission_detail(date,date)', 'EXECUTE') THEN
    v_fails := v_fails || ' (C) signed out can call it;';
  END IF;

  IF v_fails IS NULL OR v_fails <> '' THEN
    RAISE EXCEPTION 'SMOKE_FAIL:%', COALESCE(v_fails, ' a check wrote NULL into the failures');
  END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: P&L commission detail (% ranges, two-year net %)', v_read, CASE WHEN v_whole = 0 THEN 'zero' ELSE 'not zero' END;
END
$smoke$;
