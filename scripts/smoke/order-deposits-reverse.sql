-- Rollback for 20270505020000_order_deposits. Run as ONE transaction (psql -1).
-- Drops the order-deposit table, its functions and the triggers on prepay_credits, money_reversal_lines,
-- allocation_sets and orders. Refuses while any hold or release exists: the rows say which prepay is held for which order,
-- and dropping them would free that money silently. Deletes no rows. The migration's ledger row stays: remove it by
-- hand before applying the file again. Refuses too while a function outside this change calls one of these (the
-- statements read _order_deposits_held): undo that change first, or every statement would fail.
-- Take the order-payment screens back first: they call these functions.
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE order_deposits_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $pre$
DECLARE
  v_users text;
BEGIN
  IF to_regclass('pg_temp.order_deposits_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_REVERSE: run this file as one transaction (psql -1)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.order_deposits_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_REVERSE: run this file as one transaction (psql -1)';
  END IF;
  IF to_regclass('public.order_deposit_entries') IS NULL
     OR to_regprocedure('public.take_order_payment(uuid,bigint,text,text,date,text,uuid,text,text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_REVERSE: not applied, or already rolled back';
  END IF;
  -- PostgreSQL does not track calls inside a function body, so a drop would succeed and break the caller.
  SELECT string_agg(p.proname, ', ' ORDER BY p.proname) INTO v_users
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.prosrc ~ 'order_deposit|take_order_payment|move_prepay_to_order'
     -- This change's own functions, by name: another function may have order_deposit in its name too.
     AND p.proname NOT IN ('take_order_payment', 'move_prepay_to_order', 'release_order_deposit', 'get_order_deposit_summary',
       'get_order_deposits_held', '_order_deposits_held', '_order_deposit_entries_append_only', '_order_deposit_entry_before_insert',
       '_order_deposit_held_cents', '_order_deposit_may_read', '_order_deposit_order_state', '_order_deposit_line_own_cents',
       '_order_deposit_goods_to_bill_cents', '_order_deposit_summary', '_order_deposit_invariant', '_order_deposit_refuse_repeat',
       '_order_deposit_release_on_reversal', '_order_deposit_release_on_payment_void', '_order_deposit_keep_customer');
  IF v_users IS NOT NULL THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_REVERSE: still used by %; undo that change first', v_users;
  END IF;
  -- No new entry can slip in between this check and the drop.
  LOCK TABLE public.order_deposit_entries IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.order_deposit_entries) THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_REVERSE: order deposits have been recorded (% rows); this cannot be rolled back by script',
      (SELECT count(*) FROM public.order_deposit_entries);
  END IF;
END
$pre$;

DROP TRIGGER zz_order_deposit_keep_customer ON public.orders;
DROP TRIGGER zz_order_deposit_release_on_payment_void ON public.allocation_sets;
DROP TRIGGER zz_order_deposit_release_on_reversal ON public.money_reversal_lines;
DROP TRIGGER zz_order_deposit_invariant ON public.prepay_credits;
DROP FUNCTION public._order_deposit_keep_customer();
DROP FUNCTION public.take_order_payment(uuid, bigint, text, text, date, text, uuid, text, text, uuid);
DROP FUNCTION public.move_prepay_to_order(uuid, bigint, uuid, text, text, uuid);
DROP FUNCTION public.release_order_deposit(uuid, uuid, bigint, text, uuid, text, text);
DROP FUNCTION public._order_deposit_refuse_repeat(text, uuid, uuid, bigint, text, text, text);
DROP FUNCTION public.get_order_deposit_summary(uuid);
DROP FUNCTION public.get_order_deposits_held(uuid, date);
DROP FUNCTION public._order_deposits_held(uuid, date);
DROP FUNCTION public._order_deposit_release_on_payment_void();
DROP FUNCTION public._order_deposit_release_on_reversal();
DROP FUNCTION public._order_deposit_summary(uuid);
DROP FUNCTION public._order_deposit_goods_to_bill_cents(uuid);
DROP FUNCTION public._order_deposit_line_own_cents(uuid, bigint);
DROP FUNCTION public._order_deposit_order_state(uuid);
DROP FUNCTION public._order_deposit_may_read(uuid);
-- The table takes its own triggers and policy with it; then the functions those triggers ran.
DROP TABLE public.order_deposit_entries;
DROP FUNCTION public._order_deposit_invariant();
DROP FUNCTION public._order_deposit_entry_before_insert();
DROP FUNCTION public._order_deposit_entries_append_only();
DROP FUNCTION public._order_deposit_held_cents(uuid, uuid, date);

DO $post$
BEGIN
  IF to_regclass('public.order_deposit_entries') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
                 AND (proname LIKE '\_order\_deposit\_%'
                      OR proname IN ('take_order_payment', 'move_prepay_to_order', 'release_order_deposit',
                                     'get_order_deposit_summary', 'get_order_deposits_held', '_order_deposits_held')))
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE '%order\_deposit%') THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_REVERSE: something of the order-deposit change is still there';
  END IF;
END
$post$;
