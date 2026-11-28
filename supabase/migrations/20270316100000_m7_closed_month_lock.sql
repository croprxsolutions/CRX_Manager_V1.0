-- Written 2026-11-28. STATUS: NOT APPLIED (local candidate). Apply status is tracked only in
-- docs/reference/migrations.d/20270316100000_m7_closed_month_lock.md. Re-read the live ledger before applying.
--
-- M7: Close Month locked in the database, chemical sales and payments (Mason, 4 Nov: "After that the month is
-- locked in the database, and fixes are by credit or void only, dated in the open month"; 23 Nov: keep prepay
-- checks locked, chemical side only). Plus gap 21: Month-End can't close while deliveries are unbilled.
-- Plan: vault Plans/2026-11-28 M7 closed-month lock plan (Taha OK 28 Nov; Q2-Q4 defaults below, each easy to change).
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
--                          field_application invoices are skipped (Q3 default; to include them, delete the one
--                          IF ... 'field_application' line in the function and the preflight's matching filter).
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
--   2. _m7_refuse_close_with_unbilled_deliveries(): a BEFORE INSERT OR UPDATE trigger on accounting_periods. When a
--      row becomes closed, or a closed row's dates change, it takes the exclusive month lock itself (as
--      close_accounting_period does; a re-take there is a no-op), so a write already holding the month finishes first
--      even on a direct UPDATE. It then refuses a draft or unposted invoice dated in the period (the close's own rule,
--      repeated for a direct write) and CLOSE_UNBILLED_DELIVERIES while any chemical delivery (one with an order)
--      completed in the period (Chicago time) is unbilled by the Unbilled list's own rule (get_dashboard_action_items
--      section 9, A4): no active non-credit invoice covers it, or delivery_billing_remainders shows units still
--      unbilled; a delivery marked billed outside CRX (delivery_external_billings) does not count (Q4 default).
-- NOT CHANGED: every function body (check_period_open, close_accounting_period, save_invoice, the payment and prepay
--   writers), grants on tables, rows. Rows already dated in a closed month are not re-validated; the preflight stops
--   if a draft or unposted invoice already sits in a closed month (it could never be fixed or deleted afterwards).
-- KNOWN LIMITS: the month lock serializes only READ COMMITTED transactions (every app path; a REPEATABLE READ
--   snapshot taken before a close does not see it, as with check_period_open today). A delivery that becomes unbilled
--   after its month closed (its invoice voided, its outside-billing mark removed) shows on the Unbilled list and is
--   billed in the open month. A writer locking a row and then the month, while a close of that month is queued behind a writer
--   holding the month, can deadlock; PostgreSQL cancels one (40P01) and nothing is written (KI-19 class). Payment-driven
--   invoice fields stay writable by anyone with table UPDATE rights, as in an open month. write_offs,
--   credit_memo_applications and prepay_applications get no trigger: every writer of those already checks the period.
-- caller-analysis: no function is re-created or dropped; the two new functions are trigger functions only (EXECUTE
--   revoked from PUBLIC, anon, authenticated and service_role).
-- ROLLBACK: scripts/smoke/m7-closed-month-lock-reverse.sql (drops the six triggers and two functions; proven by
--   scripts/smoke/prove-m7-closed-month-lock-real-schema.mjs).

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE m7_closed_month_lock_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v_fn record;
  v_stuck integer;
BEGIN
  -- Hold off invoice writers from the stranded-draft scan until the trigger is in place (released at commit).
  LOCK TABLE public.invoices IN SHARE ROW EXCLUSIVE MODE;
  -- Under autocommit the ON COMMIT DROP marker is already gone here.
  IF to_regclass('pg_temp.m7_closed_month_lock_tx') IS NULL THEN
    RAISE EXCEPTION 'M7_LOCK_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.m7_closed_month_lock_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'M7_LOCK_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF to_regprocedure('public._m7_refuse_closed_month_write()') IS NOT NULL
     OR to_regprocedure('public._m7_refuse_close_with_unbilled_deliveries()') IS NOT NULL THEN
    RAISE EXCEPTION 'M7_LOCK_PREFLIGHT: already applied';
  END IF;
  -- The guard relies on check_period_open's KI-19 body (takes the shared month lock, then reads closed periods).
  SELECT * INTO v_fn FROM pg_proc WHERE oid = to_regprocedure('public.check_period_open(date)');
  IF NOT FOUND OR md5(replace(v_fn.prosrc, chr(13), '')) <> 'f8b3cf053ef67bd669990705ea5b7094' THEN
    RAISE EXCEPTION 'M7_LOCK_PREFLIGHT: check_period_open body drift; re-review before applying';
  END IF;
  IF to_regclass('public.delivery_billing_remainders') IS NULL THEN
    RAISE EXCEPTION 'M7_LOCK_PREFLIGHT: delivery_billing_remainders (A4, 20270311010000) is not installed';
  END IF;
  SELECT count(*) INTO v_stuck
    FROM public.invoices i
    JOIN public.accounting_periods ap ON ap.status = 'closed' AND i.invoice_date BETWEEN ap.period_start AND ap.period_end
   WHERE i.status IN ('draft', 'unposted') AND i.deleted_at IS NULL AND i.invoice_type <> 'field_application';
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

  -- M7 Q3 default (Mason, 23 Nov: chemical side only). Delete this line to lock field application invoices too.
  IF TG_TABLE_NAME = 'invoices' AND COALESCE(v_new, v_old) ->> 'invoice_type' = 'field_application' AND COALESCE(v_old, v_new) ->> 'invoice_type' = 'field_application' THEN RETURN COALESCE(NEW, OLD); END IF;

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

CREATE FUNCTION public._m7_refuse_close_with_unbilled_deliveries()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_count integer;
  v_from timestamptz := NEW.period_start::timestamp AT TIME ZONE 'America/Chicago';
  v_to timestamptz := (NEW.period_end + 1)::timestamp AT TIME ZONE 'America/Chicago';
BEGIN
  IF NEW.status IS DISTINCT FROM 'closed'
     OR (TG_OP = 'UPDATE' AND OLD.status = 'closed'
         AND OLD.period_start = NEW.period_start AND OLD.period_end = NEW.period_end) THEN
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

  -- The Unbilled list's rule (get_dashboard_action_items section 9, A4), for chemical deliveries completed in the period.
  SELECT count(*) INTO v_count
    FROM deliveries d
   WHERE d.status = 'completed'
     AND d.deleted_at IS NULL
     AND d.order_id IS NOT NULL
     AND d.completed_at >= v_from AND d.completed_at < v_to
     AND NOT EXISTS (SELECT 1 FROM delivery_external_billings b WHERE b.delivery_id = d.id)
     AND (NOT EXISTS (
            SELECT 1 FROM invoices i
             WHERE i.order_id = d.order_id
               AND i.status NOT IN ('voided', 'cancelled')
               AND (i.delivery_id = d.id OR i.delivery_id IS NULL)
               AND i.invoice_type <> 'credit_memo'
               AND i.deleted_at IS NULL)
          OR d.id IN (SELECT r.delivery_id FROM delivery_billing_remainders r WHERE r.unbilled_qty > 0));
  IF v_count > 0 THEN
    RAISE EXCEPTION 'CLOSE_UNBILLED_DELIVERIES: % % completed in % % not fully billed. Bill them, or mark them billed outside CRX, then close.',
      v_count, CASE WHEN v_count = 1 THEN 'delivery' ELSE 'deliveries' END,
      to_char(NEW.period_start, 'FMMonth YYYY'), CASE WHEN v_count = 1 THEN 'is' ELSE 'are' END;
  END IF;
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public._m7_refuse_closed_month_write() OWNER TO postgres;
ALTER FUNCTION public._m7_refuse_close_with_unbilled_deliveries() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._m7_refuse_closed_month_write() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._m7_refuse_close_with_unbilled_deliveries() FROM PUBLIC, anon, authenticated, service_role;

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
CREATE TRIGGER m7_close_refuses_unbilled_deliveries
  BEFORE INSERT OR UPDATE ON public.accounting_periods
  FOR EACH ROW EXECUTE FUNCTION public._m7_refuse_close_with_unbilled_deliveries();

DO $postflight$
DECLARE
  v_fn record;
  v_count integer;
BEGIN
  FOR v_fn IN
    SELECT p.proname, p.prosecdef, p.proconfig, p.proacl, pg_get_userbyid(p.proowner) AS owner
      FROM pg_proc p
     WHERE p.oid IN ('public._m7_refuse_closed_month_write()'::regprocedure,
                     'public._m7_refuse_close_with_unbilled_deliveries()'::regprocedure)
  LOOP
    IF NOT v_fn.prosecdef OR v_fn.owner <> 'postgres'
       OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
       OR v_fn.proacl::text IS DISTINCT FROM '{postgres=X/postgres}' THEN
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
                                   ('public.accounting_periods'::regclass, 'm7_close_refuses_unbilled_deliveries'));
  IF v_count <> 6 THEN
    RAISE EXCEPTION 'M7_LOCK_POSTFLIGHT: expected 6 enabled M7 triggers, found %', v_count;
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
