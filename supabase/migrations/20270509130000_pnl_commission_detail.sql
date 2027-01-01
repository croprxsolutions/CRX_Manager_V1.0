-- The P&L's Commissions line, entry by entry: a new read-only report function. Nothing else changes.
-- STATUS: NOT APPLIED. Apply status is tracked only in
-- docs/reference/migrations.d/20270509130000_pnl_commission_detail.md. Re-read the live ledger first.
-- Contract: docs/plans/2027-01-01-pnl-commission-detail-CONTRACT.md
--
-- WHAT: public.get_pnl_commission_detail(p_start_date, p_end_date) returns, in whole cents, the commissions earned, the
--   return adjustments (negative: taken back; positive: given back) and the net for the dates, with the entries behind them:
--   earned: per commission row and billing day, how much its billed part grew that day (a field job's: all of it on its
--     invoice's day), with that day's invoices;
--   return: each commission_return_takebacks row dated in the period, sign turned round, whether or not the reports still
--     count its commission row. A take-back stores its sale and day, not a credit memo, so none is named.
--   It uses the rows, lines, amounts before returns and rounding of _report_commission_cents_20270203 (20270508150000), which
--   the P&L's Commissions line is. get_bottom_line_pnl itself is also read, in the same snapshot: its rows come back as
--   pnl, so the screen shows both from one reading, and net_cents is its Commissions line. If the entries do not add up to
--   that line exactly, this raises PNL_COMMISSION_DETAIL_MISMATCH and shows nothing.
--   A missing date, or a start after the end: zeros and no entries, as the P&L.
-- ACCESS: require_admin() first, before any read, as get_bottom_line_pnl. STABLE, SECURITY DEFINER (the rounding helper
--   is closed to signed-in users), search_path public, pg_temp. EXECUTE: authenticated, service_role.
-- caller-analysis: get_pnl_commission_detail :: new; Reports.tsx P&L, Commissions detail (admin)
-- ROLLBACK (its own reviewed migration, after the screen is reverted): scripts/smoke/pnl-commission-detail-reverse.sql
-- ORDERING: after 20270508150000_commission_follows_credited_returns. No app version depends on it until the screen ships.

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'get_pnl_commission_detail') THEN
    RAISE EXCEPTION 'PNL_COMMISSION_DETAIL_PREFLIGHT: already applied';
  END IF;
  IF to_regclass('public.commission_return_takebacks') IS NULL
     OR to_regprocedure('public.get_bottom_line_pnl(date,date)') IS NULL
     OR to_regprocedure('public._report_billed_part_cents_20270203(numeric,numeric,numeric)') IS NULL
     OR to_regprocedure('public.require_admin()') IS NULL THEN
    RAISE EXCEPTION 'PNL_COMMISSION_DETAIL_PREFLIGHT: needs 20270508150000_commission_follows_credited_returns';
  END IF;
END
$preflight$;

CREATE FUNCTION public.get_pnl_commission_detail(p_start_date date, p_end_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_entries jsonb;
  v_earned numeric;
  v_adjustments numeric;
  v_pnl jsonb;
  v_net numeric;
BEGIN
  PERFORM public.require_admin();

  WITH lines AS (
    -- the recognized sale invoices and product lines the P&L counts
    SELECT i.order_id, i.invoice_date, i.id, i.invoice_number, sum(ii.extended_cents)::numeric AS cents
      FROM public.invoices i
      JOIN public.invoice_items ii ON ii.invoice_id = i.id AND ii.charge_type IS NULL AND ii.is_application_fee IS NOT TRUE
                                  AND ii.product_id IS NOT NULL
     WHERE i.order_id IS NOT NULL
       AND i.invoice_type IN ('chemical_sale', 'misc_charge')
       AND i.status IN ('posted', 'overdue', 'paid')
       AND i.deleted_at IS NULL
       AND i.invoice_date <= p_end_date
     GROUP BY i.order_id, i.invoice_date, i.id, i.invoice_number
  ), daily AS (
    SELECT l.order_id, l.invoice_date, sum(l.cents) AS cents,
           jsonb_agg(jsonb_build_object('id', l.id, 'number', l.invoice_number) ORDER BY l.invoice_number, l.id) AS invoices
      FROM lines l
     GROUP BY l.order_id, l.invoice_date
  ), cumulative AS (
    SELECT d.order_id, d.invoice_date, d.invoices,
           sum(d.cents) OVER (PARTITION BY d.order_id ORDER BY d.invoice_date) AS cum_cents
      FROM daily d
  ), billed AS (
    -- billed through a day: the highest cumulative amount so far
    SELECT c.order_id, c.invoice_date, c.invoices,
           max(c.cum_cents) OVER (PARTITION BY c.order_id ORDER BY c.invoice_date) AS through_cents
      FROM cumulative c
  ), counted AS (
    -- the commission rows the P&L counts: a cancelled one only while no row replaced it
    SELECT c.id, c.recipient, c.order_id, c.order_number, c.job_id, c.invoice_id,
           c.commission_amount * 100 AS amount_cents, c.returned_cents
      FROM public.commissions c
     WHERE c.deleted_at IS NULL
       AND (c.status <> 'cancelled'
            OR NOT EXISTS (SELECT 1 FROM public.commissions r WHERE r.replaces_commission_id = c.id))
  ), parts AS (
    SELECT c.id, c.recipient, c.order_id, c.order_number, b.invoice_date, b.invoices,
           public._report_billed_part_cents_20270203(c.amount_cents + c.returned_cents, b.through_cents, o.booked_cents) AS through_cents
      FROM counted c
      JOIN billed b ON b.order_id = c.order_id
      LEFT JOIN LATERAL (SELECT CASE WHEN ord.total_price < 1e15 THEN round(ord.total_price * 100) END AS booked_cents
                           FROM public.orders ord WHERE ord.id = c.order_id) o ON true
     WHERE c.invoice_id IS NULL
  ), entries AS (
    SELECT 'earned'::text AS kind, p.id::text || ':' || p.invoice_date AS id, p.invoice_date AS day, p.recipient AS rep,
           p.order_id, p.order_number AS order_text, NULL::uuid AS job_id, p.invoices,
           p.through_cents - COALESCE(lag(p.through_cents) OVER (PARTITION BY p.id ORDER BY p.invoice_date), 0) AS cents
      FROM parts p
    UNION ALL
    -- a field job's commission: all of it on its invoice's day
    SELECT 'earned', c.id::text || ':' || i.invoice_date, i.invoice_date, c.recipient,
           c.order_id, c.order_number, c.job_id, jsonb_build_array(jsonb_build_object('id', i.id, 'number', i.invoice_number)),
           c.amount_cents
      FROM counted c
      JOIN public.invoices i ON i.id = c.invoice_id
     WHERE i.status IN ('posted', 'overdue', 'paid') AND i.deleted_at IS NULL AND i.invoice_date <= p_end_date
    UNION ALL
    SELECT 'return', t.id::text, t.recognized_on, c.recipient,
           t.order_id, c.order_number, NULL, '[]'::jsonb, -t.cents
      FROM public.commission_return_takebacks t
      LEFT JOIN public.commissions c ON c.id = t.commission_id
     WHERE t.recognized_on <= p_end_date
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'kind', e.kind, 'id', e.id, 'date', e.day, 'rep', e.rep,
             'order_id', e.order_id, 'order_number', COALESCE(o.order_number, CASE WHEN e.order_id IS NOT NULL THEN e.order_text END),
             'job_id', e.job_id, 'job_number', j.job_number,
             'invoices', e.invoices, 'amount_cents', e.cents::bigint)
           ORDER BY e.day, COALESCE(o.order_number, j.job_number, e.order_text), e.rep, e.kind, e.id), '[]'::jsonb),
         COALESCE(sum(e.cents) FILTER (WHERE e.kind = 'earned'), 0),
         COALESCE(sum(e.cents) FILTER (WHERE e.kind = 'return'), 0)
    INTO v_entries, v_earned, v_adjustments
    FROM entries e
    LEFT JOIN public.orders o ON o.id = e.order_id
    LEFT JOIN public.jobs j ON j.id = e.job_id
   WHERE e.day >= p_start_date AND e.cents <> 0;

  -- The P&L itself, from the snapshot this call already reads, in its own order.
  SELECT jsonb_agg(jsonb_build_object('line_item', r.line_item, 'amount', r.amount, 'pct_of_revenue', r.pct_of_revenue) ORDER BY r.ord),
         sum(r.amount * 100) FILTER (WHERE r.line_item = 'Commissions')
    INTO v_pnl, v_net
    FROM public.get_bottom_line_pnl(p_start_date, p_end_date) WITH ORDINALITY AS r(line_item, amount, pct_of_revenue, ord);
  IF v_earned + v_adjustments IS DISTINCT FROM v_net THEN
    RAISE EXCEPTION 'PNL_COMMISSION_DETAIL_MISMATCH: the entries do not add up to the P&L Commissions line';
  END IF;

  RETURN jsonb_build_object('start_date', p_start_date, 'end_date', p_end_date,
    'earned_cents', v_earned::bigint, 'adjustment_cents', v_adjustments::bigint, 'net_cents', v_net::bigint, 'pnl', v_pnl,
    'entries', v_entries);
END;
$function$;

COMMENT ON FUNCTION public.get_pnl_commission_detail(date, date) IS
  'Read-only, admin-only: the entries behind the Bottom Line P&L Commissions line for the same dates (earned by billing day, signed return adjustments, net), in whole cents, with the P&L rows from the same reading. Refuses to answer unless they add up to that line exactly.';

ALTER FUNCTION public.get_pnl_commission_detail(date, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_pnl_commission_detail(date, date) FROM PUBLIC, anon;
-- Default privileges can give a new function to other logins: take those back too.
DO $strip_grants$
DECLARE v_role regrole;
BEGIN
  FOR v_role IN SELECT DISTINCT a.grantee::regrole FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.oid = 'public.get_pnl_commission_detail(date,date)'::regprocedure AND a.grantee <> p.proowner AND a.grantee <> 0
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.get_pnl_commission_detail(date, date) FROM %s', v_role);
  END LOOP;
END
$strip_grants$;
GRANT EXECUTE ON FUNCTION public.get_pnl_commission_detail(date, date) TO authenticated, service_role;

DO $postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p
                  WHERE p.oid = 'public.get_pnl_commission_detail(date,date)'::regprocedure
                    AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.provolatile = 's'
                    AND p.proconfig = ARRAY['search_path=public, pg_temp']
                    AND (SELECT string_agg(a.grantee::regrole::text || '=' || a.privilege_type, ',' ORDER BY a.grantee::regrole::text COLLATE "C")
                           FROM aclexplode(p.proacl) a WHERE a.grantee <> p.proowner)
                        = 'authenticated=EXECUTE,service_role=EXECUTE') THEN
    RAISE EXCEPTION 'PNL_COMMISSION_DETAIL_POSTFLIGHT: owner, security, volatility, search_path or grants are not as written';
  END IF;
  RAISE NOTICE 'POSTFLIGHT_OK';
END
$postflight$;
