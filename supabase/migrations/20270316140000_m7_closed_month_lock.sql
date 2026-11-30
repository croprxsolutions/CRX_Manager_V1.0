-- Written 2026-11-28. STATUS: NOT APPLIED (local candidate). Apply status is tracked only in
-- docs/reference/migrations.d/20270316140000_m7_closed_month_lock.md. Re-read the live ledger before applying.
--
-- M7: Close Month locked in the database (Mason, 4 Nov: "After that the month is locked in the database, and fixes
-- are by credit or void only, dated in the open month"; 23 Nov: keep prepay checks locked). Mason's answers, Slack
-- 28 Nov: Q2 the fix is a credit memo dated today ("The closed month's numbers should never change; the correction
-- lands in the open month, linked to the original"; a void dated today comes with M6); Q3 field application invoices
-- are locked too ("a closed month should be closed for every invoice"); Q4 gap 21 (deliveries delivered but not
-- billed) is a WARNING Month-End lists for the admin to review, not a block. Plan: vault Plans/2026-11-28 M7
-- closed-month lock plan (Taha OK 28 Nov).
--
-- WHAT:
--   1. _m7_refuse_closed_month_write(): one row trigger function. TG_ARGV: [0] the row's date column, [1] 'date' or
--      'timestamp' (a timestamp counts on its America/Chicago day), [2] the columns that may still change on a row
--      dated in a closed month. INSERT checks the new date, DELETE the old date, and an UPDATE that changes any other
--      column checks the old date and the new one. The check is check_period_open (unchanged), which also takes the
--      shared month lock (KI-19), so a write and a close of the same month serialize.
--      Triggers (the last BEFORE trigger on each table):
--        invoices          invoice_date. Payment-driven fields may change (paid, prepay/credit/write-off applied,
--                          balance, early-pay discount earned, send status), and status may move only among posted,
--                          paid and overdue. So paying, crediting or writing off a closed-month invoice today still
--                          works; editing, re-dating, unposting, voiding or deleting it does not (Q2 default: the fix
--                          is a credit memo dated today). New or re-dated drafts in a closed month are refused (B12b).
--                          Every invoice type, field application invoices included (Q3).
--        allocation_sets   payment_date (a Record Payment; sets without a payment date are skipped). Only
--                          total_allocated_cents may change: an open-month unpost or void can move where the check is
--                          applied, and Month-End counts the whole check.
--        prepay_credits    created_at (the Chicago day a Prepayment Manager check or credit was entered). balance,
--                          notes and bucket label may change (applied, refunded or returned today); the amount,
--                          customer, source, check number and entry day may not, and the row cannot be deleted.
--        payments          payment_date (the legacy table Month-End still counts; no writer is left, so nothing on
--                          a closed-month row may change).
--        money_reversals   entry_date (M9 refunds and returned checks, which Month-End nets in their entry month;
--                          already append-only, so this refuses an entry dated in a closed month).
--   2. _m7_period_close_guard(): a BEFORE INSERT, UPDATE or DELETE trigger on accounting_periods. A closed period's
--      dates cannot change and its row cannot be deleted (reopen it first; Sol round 2 HIGH 1 and 2). When a row becomes
--      closed it takes the exclusive month lock itself (as close_accounting_period does; a re-take there is a no-op),
--      so a write already holding the month finishes first even on a direct UPDATE, and refuses a draft or unposted
--      invoice dated in the period (the close's own rule, repeated for a direct write).
--   2b. TRUNCATE skips row triggers (Sol round 3 HIGH 3; Taha, 30 Nov: "a"): prepay_credits and accounting_periods
--      refuse TRUNCATE with the existing _refuse_financial_truncate() (FINANCIAL_TRUNCATE_REFUSED), as invoices,
--      allocation_sets and payments already do (money_reversals refuses it too). Before, a service_role TRUNCATE could
--      wipe every accounting period, closed ones included.
--   3. get_month_end_unbilled(p_period_start, p_period_end) (admin, read-only): what Month-End lists for review before
--      a close (Q4 warning, not a block): chemical deliveries (with an order) completed in the period that are unbilled
--      by the Unbilled list's own rule (get_dashboard_action_items section 9, A4: no active non-credit invoice covers
--      it, or delivery_billing_remainders shows units still unbilled; a delivery marked billed outside CRX does not
--      count), and the rush orders still waiting for pricing dated on or before the period end (the screen's own rule).
-- NOT CHANGED: every function body (check_period_open, close_accounting_period, save_invoice, the payment and prepay
--   writers), grants on tables, rows. Rows already dated in a closed month are not re-validated; the preflight stops
--   if a draft or unposted invoice already sits in a closed month (it could never be fixed or deleted afterwards).
-- ACCEPTED KNOWN LIMITS (Taha, 28 Nov; Sol round 1):
--   H1: a delivery that becomes unbilled after its month closed (invoice voided, outside-billing mark removed) is not
--       caught by the close; it shows on the Unbilled list and is billed in the open month.
--   H3: the month lock serializes READ COMMITTED transactions (every app path); a REPEATABLE READ snapshot taken before
--       a close does not see it, as with check_period_open today. The KI-19 lock-order deadlock can cancel one writer
--       (40P01) with nothing written.
--   H4: payment-driven invoice fields and a prepay credit's balance stay writable by anyone with table UPDATE rights,
--       as in an open month; the guard protects dates and amounts, not the ledger behind each change. Likewise a direct
--       write to accounting_periods (postgres or service_role only; signed-in users can only read it) can set a closed
--       period back to open without the reopen reason (Sol round 2 HIGH 2, accepted).
-- NOT COVERED: write_offs, credit_memo_applications and prepay_applications get no trigger: every writer of those
--   already checks the period.
-- caller-analysis: no function is re-created or dropped. The two trigger functions are not callable (EXECUTE revoked
--   from PUBLIC, anon, authenticated and service_role). get_month_end_unbilled is new and read-only (require_admin);
--   its one caller is the Month-End screen (next commit, after the design OK).
-- ROLLBACK: scripts/smoke/m7-closed-month-lock-reverse.sql (drops the six row triggers, the two TRUNCATE guards and three functions; proven by
--   scripts/smoke/prove-m7-closed-month-lock-real-schema.mjs).

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE m7_closed_month_lock_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v_fn record;
  v_stuck integer;
BEGIN
  -- Hold off invoice and period writers from the stranded-draft scan until the triggers are in place (released at
  -- commit): a month closed directly in between would otherwise strand a draft (Sol round 2 HIGH 4).
  LOCK TABLE public.invoices, public.accounting_periods IN SHARE ROW EXCLUSIVE MODE;
  -- Under autocommit the ON COMMIT DROP marker is already gone here.
  IF to_regclass('pg_temp.m7_closed_month_lock_tx') IS NULL THEN
    RAISE EXCEPTION 'M7_LOCK_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.m7_closed_month_lock_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'M7_LOCK_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF to_regprocedure('public._m7_refuse_closed_month_write()') IS NOT NULL
     OR to_regprocedure('public._m7_period_close_guard()') IS NOT NULL
     OR to_regprocedure('public.get_month_end_unbilled(date,date)') IS NOT NULL THEN
    RAISE EXCEPTION 'M7_LOCK_PREFLIGHT: already applied';
  END IF;
  -- The guard relies on check_period_open's KI-19 body (takes the shared month lock, then reads closed periods).
  SELECT * INTO v_fn FROM pg_proc WHERE oid = to_regprocedure('public.check_period_open(date)');
  IF NOT FOUND OR md5(replace(v_fn.prosrc, chr(13), '')) <> 'f8b3cf053ef67bd669990705ea5b7094' THEN
    RAISE EXCEPTION 'M7_LOCK_PREFLIGHT: check_period_open body drift; re-review before applying';
  END IF;
  -- The TRUNCATE guards rely on _refuse_financial_truncate's 20261115160000 body (it raises; Sol round 4).
  SELECT * INTO v_fn FROM pg_proc WHERE oid = to_regprocedure('public._refuse_financial_truncate()');
  IF NOT FOUND OR md5(replace(v_fn.prosrc, chr(13), '')) <> '53f9dd80910655c97c2b85fcef6d3075' THEN
    RAISE EXCEPTION 'M7_LOCK_PREFLIGHT: _refuse_financial_truncate body drift or missing; re-review before applying';
  END IF;
  IF to_regclass('public.delivery_billing_remainders') IS NULL THEN
    RAISE EXCEPTION 'M7_LOCK_PREFLIGHT: delivery_billing_remainders (A4, 20270311010000) is not installed';
  END IF;
  SELECT count(*) INTO v_stuck
    FROM public.invoices i
    JOIN public.accounting_periods ap ON ap.status = 'closed' AND i.invoice_date BETWEEN ap.period_start AND ap.period_end
   WHERE i.status IN ('draft', 'unposted') AND i.deleted_at IS NULL;
  IF v_stuck > 0 THEN
    RAISE EXCEPTION 'M7_LOCK_PREFLIGHT: % draft or unposted invoice(s) are dated in a closed month; resolve them first', v_stuck;
  END IF;
END;
$preflight$;

CREATE FUNCTION public._m7_refuse_closed_month_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_old jsonb;
  v_new jsonb;
  v_free text[] := TG_ARGV[2]::text[];
  v_old_date date;
  v_new_date date;
  c_paid_states constant text[] := ARRAY['posted', 'paid', 'overdue'];
BEGIN
  IF TG_OP <> 'INSERT' THEN v_old := to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN v_new := to_jsonb(NEW); END IF;

  IF TG_ARGV[1] = 'timestamp' THEN
    v_old_date := ((v_old ->> TG_ARGV[0])::timestamptz AT TIME ZONE 'America/Chicago')::date;
    v_new_date := ((v_new ->> TG_ARGV[0])::timestamptz AT TIME ZONE 'America/Chicago')::date;
  ELSE
    v_old_date := (v_old ->> TG_ARGV[0])::date;
    v_new_date := (v_new ->> TG_ARGV[0])::date;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF v_new_date IS NOT NULL THEN PERFORM public.check_period_open(v_new_date); END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF v_old_date IS NOT NULL THEN PERFORM public.check_period_open(v_old_date); END IF;
    RETURN OLD;
  END IF;

  v_old := v_old - v_free;
  v_new := v_new - v_free;
  -- A closed-month invoice can still be paid, go overdue and be paid back down (status among posted/paid/overdue).
  IF TG_TABLE_NAME = 'invoices' AND (v_old ->> 'status') = ANY (c_paid_states) AND (v_new ->> 'status') = ANY (c_paid_states) THEN
    v_old := v_old - 'status';
    v_new := v_new - 'status';
  END IF;
  IF v_old IS DISTINCT FROM v_new THEN
    IF v_old_date IS NOT NULL THEN PERFORM public.check_period_open(v_old_date); END IF;
    IF v_new_date IS NOT NULL AND v_new_date IS DISTINCT FROM v_old_date THEN PERFORM public.check_period_open(v_new_date); END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE FUNCTION public._m7_period_close_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_count integer;
BEGIN
  -- A closed period keeps its dates and its row; reopen it first (reopen_accounting_period, reason required).
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'closed' THEN
      RAISE EXCEPTION 'PERIOD_CLOSED_LOCKED: % is closed and cannot be deleted; reopen it first', to_char(OLD.period_start, 'FMMonth YYYY');
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'closed'
     AND (OLD.period_start IS DISTINCT FROM NEW.period_start OR OLD.period_end IS DISTINCT FROM NEW.period_end) THEN
    RAISE EXCEPTION 'PERIOD_CLOSED_LOCKED: % is closed and its dates cannot change; reopen it first', to_char(OLD.period_start, 'FMMonth YYYY');
  END IF;
  IF NEW.status IS DISTINCT FROM 'closed' OR (TG_OP = 'UPDATE' AND OLD.status = 'closed') THEN
    RETURN NEW;
  END IF;
  -- The close's exclusive month lock, taken here too so a direct write waits for writers holding the month.
  PERFORM _lock_accounting_months(ARRAY[NEW.period_start, NEW.period_end], true);
  SELECT count(*) INTO v_count
    FROM invoices
   WHERE invoice_date BETWEEN NEW.period_start AND NEW.period_end
     AND status IN ('draft', 'unposted')
     AND deleted_at IS NULL;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'Cannot close period: % unposted invoice(s) exist between % and %', v_count, NEW.period_start, NEW.period_end;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE FUNCTION public.get_month_end_unbilled(p_period_start date, p_period_end date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_from timestamptz := p_period_start::timestamp AT TIME ZONE 'America/Chicago';
  v_to timestamptz := (p_period_end + 1)::timestamp AT TIME ZONE 'America/Chicago';
BEGIN
  PERFORM require_admin();
  IF p_period_start IS NULL OR p_period_end IS NULL OR p_period_end < p_period_start THEN
    RAISE EXCEPTION 'BAD_VALUE: give the period''s first and last day';
  END IF;
  RETURN jsonb_build_object(
    'deliveries', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'delivery_id', d.id, 'delivery_number', d.delivery_number, 'farm_name', c.farm_name,
               'completed_on', (d.completed_at AT TIME ZONE 'America/Chicago')::date,
               'delivered_qty', r.delivered, 'unbilled_qty', COALESCE(r.unbilled, r.delivered), 'unit', r.unit,
               'unbilled_cents', r.cents, 'nothing_billed', NOT x.covered)
             ORDER BY d.completed_at, d.delivery_number)
        FROM deliveries d
        JOIN customers c ON c.id = d.customer_id
        CROSS JOIN LATERAL (SELECT EXISTS (
            SELECT 1 FROM invoices i
             WHERE i.order_id = d.order_id
               AND i.status NOT IN ('voided', 'cancelled')
               AND (i.delivery_id = d.id OR i.delivery_id IS NULL)
               AND i.invoice_type <> 'credit_memo'
               AND i.deleted_at IS NULL) AS covered) x
        LEFT JOIN LATERAL (
          SELECT sum(b.delivered_qty) AS delivered,
                 sum(b.unbilled_qty) FILTER (WHERE b.unbilled_qty > 0) AS unbilled,
                 -- null when any unbilled line has no price, so a partial sum is never shown as the whole amount
                 CASE WHEN bool_and(b.unbilled_cents IS NOT NULL) FILTER (WHERE b.unbilled_qty > 0)
                      THEN sum(b.unbilled_cents) FILTER (WHERE b.unbilled_qty > 0) END AS cents,
                 -- one unit when every line has the same known unit (the screen says "4 of 10 gal"); else null and
                 -- the screen shows no quantities (adding gallons to pounds means nothing)
                 CASE WHEN count(DISTINCT oi.unit_size) = 1 AND count(oi.unit_size) = count(*) THEN max(oi.unit_size) END AS unit
            FROM delivery_billing_remainders b
            JOIN order_items oi ON oi.id = b.order_item_id
           WHERE b.delivery_id = d.id) r ON true
       WHERE d.status = 'completed'
         AND d.deleted_at IS NULL
         AND d.order_id IS NOT NULL
         AND d.completed_at >= v_from AND d.completed_at < v_to
         AND NOT EXISTS (SELECT 1 FROM delivery_external_billings eb WHERE eb.delivery_id = d.id)
         AND (NOT x.covered OR r.unbilled > 0)), '[]'::jsonb),
    'rush_orders', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('order_id', o.id, 'order_number', o.order_number, 'farm_name', c.farm_name,
               'order_date', o.order_date) ORDER BY o.order_date, o.order_number)
        FROM orders o
        JOIN customers c ON c.id = o.customer_id
       WHERE o.pricing_status = 'needs_pricing'
         AND o.status NOT IN ('cancelled', 'voided')
         AND o.deleted_at IS NULL
         AND o.order_date <= p_period_end), '[]'::jsonb));
END;
$function$;

ALTER FUNCTION public._m7_refuse_closed_month_write() OWNER TO postgres;
ALTER FUNCTION public._m7_period_close_guard() OWNER TO postgres;
ALTER FUNCTION public.get_month_end_unbilled(date, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._m7_refuse_closed_month_write() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._m7_period_close_guard() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_month_end_unbilled(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_month_end_unbilled(date, date) TO authenticated, service_role;

CREATE TRIGGER zzzz_m7_closed_month_invoices
  BEFORE INSERT OR UPDATE OR DELETE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public._m7_refuse_closed_month_write(
    'invoice_date', 'date',
    '{paid_amount_cents,prepay_applied_cents,credit_applied_cents,write_off_cents,balance_cents,discount_earned_cents,send_disposition,updated_at}');
CREATE TRIGGER zzzz_m7_closed_month_allocation_sets
  BEFORE INSERT OR UPDATE OR DELETE ON public.allocation_sets
  FOR EACH ROW EXECUTE FUNCTION public._m7_refuse_closed_month_write(
    'payment_date', 'date', '{total_allocated_cents,updated_at}');
CREATE TRIGGER zzzz_m7_closed_month_prepay_credits
  BEFORE INSERT OR UPDATE OR DELETE ON public.prepay_credits
  FOR EACH ROW EXECUTE FUNCTION public._m7_refuse_closed_month_write(
    'created_at', 'timestamp', '{balance_cents,notes,bucket_label,updated_at}');
CREATE TRIGGER zzzz_m7_closed_month_payments
  BEFORE INSERT OR UPDATE OR DELETE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public._m7_refuse_closed_month_write('payment_date', 'date', '{}');
CREATE TRIGGER zzzz_m7_closed_month_money_reversals
  BEFORE INSERT ON public.money_reversals
  FOR EACH ROW EXECUTE FUNCTION public._m7_refuse_closed_month_write('entry_date', 'date', '{}');
CREATE TRIGGER zzzz_m7_period_close_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.accounting_periods
  FOR EACH ROW EXECUTE FUNCTION public._m7_period_close_guard();
-- Statement triggers, named outside zzzz_m7_ so the row-trigger order check below does not count them.
CREATE TRIGGER m7_refuse_prepay_credit_truncate
  BEFORE TRUNCATE ON public.prepay_credits
  FOR EACH STATEMENT EXECUTE FUNCTION public._refuse_financial_truncate();
CREATE TRIGGER m7_refuse_accounting_period_truncate
  BEFORE TRUNCATE ON public.accounting_periods
  FOR EACH STATEMENT EXECUTE FUNCTION public._refuse_financial_truncate();

DO $postflight$
DECLARE
  v_fn record;
  v_count integer;
BEGIN
  FOR v_fn IN
    SELECT p.proname, p.prosecdef, p.proconfig, p.proacl, pg_get_userbyid(p.proowner) AS owner
      FROM pg_proc p
     WHERE p.oid IN ('public._m7_refuse_closed_month_write()'::regprocedure,
                     'public._m7_period_close_guard()'::regprocedure,
                     'public.get_month_end_unbilled(date,date)'::regprocedure)
  LOOP
    IF NOT v_fn.prosecdef OR v_fn.owner <> 'postgres'
       OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
       OR v_fn.proacl::text IS DISTINCT FROM (CASE WHEN v_fn.proname = 'get_month_end_unbilled'
            THEN '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}' ELSE '{postgres=X/postgres}' END) THEN
      RAISE EXCEPTION 'M7_LOCK_POSTFLIGHT: % security, owner, search_path or grants wrong', v_fn.proname;
    END IF;
  END LOOP;
  SELECT count(*) INTO v_count
    FROM pg_trigger t
   WHERE NOT t.tgisinternal AND t.tgenabled = 'O'
     AND (t.tgrelid, t.tgname) IN (('public.invoices'::regclass, 'zzzz_m7_closed_month_invoices'),
                                   ('public.allocation_sets'::regclass, 'zzzz_m7_closed_month_allocation_sets'),
                                   ('public.prepay_credits'::regclass, 'zzzz_m7_closed_month_prepay_credits'),
                                   ('public.payments'::regclass, 'zzzz_m7_closed_month_payments'),
                                   ('public.money_reversals'::regclass, 'zzzz_m7_closed_month_money_reversals'),
                                   ('public.accounting_periods'::regclass, 'zzzz_m7_period_close_guard'));
  IF v_count <> 6 THEN
    RAISE EXCEPTION 'M7_LOCK_POSTFLIGHT: expected 6 enabled M7 triggers, found %', v_count;
  END IF;
  SELECT count(*) INTO v_count
    FROM pg_trigger t
   WHERE NOT t.tgisinternal AND t.tgenabled = 'O' AND t.tgtype = 34 -- BEFORE (2) + TRUNCATE (32), per statement
     AND t.tgfoid = 'public._refuse_financial_truncate()'::regprocedure
     AND (t.tgrelid, t.tgname) IN (('public.prepay_credits'::regclass, 'm7_refuse_prepay_credit_truncate'),
                                   ('public.accounting_periods'::regclass, 'm7_refuse_accounting_period_truncate'));
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'M7_LOCK_POSTFLIGHT: expected 2 enabled M7 TRUNCATE guards, found %', v_count;
  END IF;
  -- Each guard must be the last BEFORE row trigger on its table, so no later trigger can change a date it approved.
  SELECT count(*) INTO v_count
    FROM pg_trigger m
    JOIN pg_trigger o ON o.tgrelid = m.tgrelid AND NOT o.tgisinternal AND o.tgname > m.tgname
                     AND (o.tgtype & 3) = 3
   WHERE m.tgname LIKE 'zzzz\_m7\_%' AND NOT m.tgisinternal;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'M7_LOCK_POSTFLIGHT: % BEFORE row trigger(s) run after an M7 guard', v_count;
  END IF;
  RAISE NOTICE 'M7_LOCK_POSTFLIGHT_OK';
END;
$postflight$;
