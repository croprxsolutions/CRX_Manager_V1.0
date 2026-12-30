-- ============================================================================
-- order_deposits
-- T1.3: a check taken on an order before delivery is held for that order.
-- LOCAL CANDIDATE — NOT APPLIED. Its number must stay above faster_unbilled_view.
-- ============================================================================
-- WHY: the office takes a deposit check when an order is placed. Until now it could only be recorded as ordinary
--   customer prepay, which any invoice could use up before the order was delivered.
--   Contract: docs/plans/2026-12-24-order-deposits-CONTRACT.md.
--
-- THIS VERSION: hold, show, release by hand. Nothing here moves held money by itself: no trigger on invoices
--   or returns (the one on orders, item 8, only refuses), no call into Apply Prepay, no early-pay logic. Held money reaches an invoice only when a
--   person releases it (it is free prepay again) and then applies prepay on the existing Prepay path, unchanged.
--
-- WHAT (all new; no existing function, table, column, policy or grant changes, and no rows change):
--   1. order_deposit_entries: an append-only list of holds and releases. A hold reserves part of a prepay credit's
--      balance for one order; no money moves. RLS on, readable by admin and Office, written only by the functions here.
--      Each row is its own audit record: who, when, how much, why. It is never changed or deleted.
--   2. _order_deposit_held_cents(order, credit, as_of): the one rule for "how much is held": holds - releases, from
--      this list alone. As of a day: the entries dated on or before it. Nothing that happens to an invoice or a
--      payment later can change what was held on an earlier day.
--   3. get_order_deposits_held(customer, as_of) and get_order_deposit_summary(order): the two reads. The first
--      returns the rows of the internal _order_deposits_held(customer, as_of), which has no role check and no API
--      grant, and names what is held on each credit. The summary says what is held for the order, what its invoices have been paid, how much more the
--      order can hold, and whether a payment is taken (order_open).
--   4. take_order_payment(...): one check receipt through the Prepayment Manager's own writer
--      (_create_prepay_check_splits_replay_impl_20261015: one check one receipt, the receipt lock, the closed-month
--      check, Record Anyway), then a hold for at most what the order can still hold (the summary's balance). The
--      rest stays free prepay. Refused on an order that is closed, cancelled, voided or deleted
--      (ORDER_NOT_OPEN), and for a check number with no letter or digit in it (the receipt writer compares by those).
--      The receipt writer asks about the same number at the same amount. The same number already on this order at
--      any other amount is asked about here (ORDER_DEPOSIT_DUPLICATE, with a token to confirm it): after a lost
--      answer and a reload the screen fills in what is still to collect, a smaller amount than the check.
--   5. move_prepay_to_order(...): holds on prepay the customer already has. No receipt.
--      release_order_deposit(...): an admin or Office user takes a hold off; the money is the customer's free
--      prepay again. A note is required. Allowed whatever the order's state: a closed or cancelled order keeps
--      its hold until someone releases it.
--      Both refuse the same entry made twice (ORDER_DEPOSIT_DUPLICATE: the same order and amount by anyone, for a
--      release the same payment too, within 7 days) until the caller confirms with the token in the refusal's
--      DETAIL, as a check is refused twice by DUPLICATE_CHECK_RECEIPT: a retry key lives only in the page.
--   6. The rule that protects the money: for every prepay credit, what is held for orders is never more than its
--      balance (a deferred constraint trigger on prepay_credits.balance_cents and on new holds). It refuses
--      ORDER_DEPOSIT_HELD, so apply (to any invoice, the order's own included), batch apply, edit and delete
--      cannot spend held money. The refusal names each order and its amount only to a caller who may read that
--      customer's deposits (the read rule of item 3's summary); anyone else gets the code and one plain sentence.
--      Everything here is decided from what other transactions have committed, so it is written only in a READ
--      COMMITTED transaction, as every app call is. A REPEATABLE READ or SERIALIZABLE one is not saved
--      (ORDER_DEPOSIT_NEEDS_READ_COMMITTED, a serialization failure) when it writes any entry of the list (hold
--      or release, from any path), lowers a prepay credit's balance, or changes an order's customer.
--   7. A hold ends without a person only when the money itself is gone and nobody chose it: a returned check
--      releases the hold by the shortfall (a statement trigger on money_reversal_lines, after the balance was
--      recomputed), and a voided payment releases what was held on the prepay it left (a trigger on
--      allocation_sets, when the payment is marked voided). A refund is a choice: it meets item 6 like every
--      other spend and is refused while the money is held (release it on the order first, or pick another credit).
--   8. An order that has any entry in the list keeps its customer: a change of orders.customer_id is refused
--      (ORDER_HAS_DEPOSITS; a BEFORE UPDATE OF customer_id trigger on orders). The entries, the credit and the
--      order then always name one customer, so a hold can always be released and the order's deposit history is
--      read only by people who may read that customer. It stays refused after everything was released.
--      Outside READ COMMITTED every change of an order's customer is refused, with deposits or without: such a
--      transaction cannot see a hold made since it began.
--
-- LOCKS: the three writers take the caller's profile row (shared), today's month check, the customer's receipt
--   lock, the order row, then credits (take: the order's; move and release: every credit of the customer), then
--   (take and move, before they read what the order can still hold) the order's posted invoices; never a draft.
--   Then move takes the customer's row (shared) without waiting for it: refused ORDER_DEPOSIT_CUSTOMER_BUSY.
--   Every new entry locks its prepay credit row, so a balance change on that credit and a new hold never pass
--   each other; every new hold locks its order's row (shared) first, so a change of the order's customer and a
--   new hold never pass each other. The take's receipt writes the customer row, as the Prepayment Manager's does.
--   Older writers take some of these rows in another order: posting an invoice of the order (against a take only),
--   unposting or voiding one, taking a credit memo of the order off an invoice of the same order, and applying
--   several prepay credits in one batch. Against a take or a move in the same instant the database may cancel one of
--   the two (40P01): it rolls back whole, and the same request sent again works. Their lock orders are not changed here.
--
-- APPLY: as ONE transaction (the migration runner, or psql -1 with ON_ERROR_STOP), at a quiet time: the new
--   triggers on prepay_credits, money_reversal_lines, allocation_sets and orders wait up to 5 seconds for writes already
--   running, and new writes wait behind them.
-- ROLLBACK: scripts/smoke/order-deposits-reverse.sql (one transaction; refuses while any entry exists).
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE order_deposits_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v_missing text;
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.order_deposits_tx') IS NULL THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.order_deposits_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF to_regclass('public.order_deposit_entries') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
                 AND (proname LIKE '\_order\_deposit\_%'
                      OR proname IN ('take_order_payment', 'move_prepay_to_order', 'release_order_deposit',
                                     'get_order_deposit_summary', 'get_order_deposits_held', '_order_deposits_held')))
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal
                 AND tgname IN ('zz_order_deposit_invariant', 'zz_order_deposit_release_on_reversal',
                                'zz_order_deposit_release_on_payment_void', 'zz_order_deposit_keep_customer')) THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_PREFLIGHT: already applied, or a name is taken';
  END IF;
  -- The existing functions this file calls, by exact signature.
  SELECT string_agg(s.sig, ', ') INTO v_missing
    FROM (VALUES
      ('public._create_prepay_check_splits_replay_impl_20261015(uuid,text,jsonb,uuid,text,bigint,text)'),
      ('public._replay_fingerprint_20261015(jsonb)'),
      ('public.check_idempotency_intent(text,text,uuid,text)'),
      ('public.save_idempotency(text,text,jsonb)'),
      ('public._bind_replay_receipt_20261015(text,text,text)'),
      ('public.check_period_open(date)'),
      ('public.customer_financing_rep_owns(uuid)'),
      ('public.is_billing_staff()'),
      ('public._deliveries_all_returned_unbilled_20270416()'),
      ('public._allocated_cumulative_cents(uuid,numeric)'),
      ('public._order_has_bill_split(uuid)'),
      ('public._bill_split_line_shares(uuid,bigint,bigint)'),
      ('public.calculate_billing_splits(bigint,numeric[])'),
      ('public._billing_m4_enabled_20270117()'),
      ('public._normalize_check_ref_20261213(text)')
    ) AS s(sig)
   WHERE to_regprocedure(s.sig) IS NULL;
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_PREFLIGHT: missing function(s): %', v_missing;
  END IF;
  -- _order_deposit_line_own_cents follows this writer's arithmetic for a field split; another body may split otherwise.
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid =
        to_regprocedure('public._create_split_invoices_from_order_provenance_impl_20260719(uuid,uuid,text,text)'))
     IS DISTINCT FROM '8ba3059541ebe47678897f6770636b2f' THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_PREFLIGHT: the field split invoice writer is not the one the customer''s own share was read from';
  END IF;
  -- The balance recompute this file's returned-check trigger must run after, and the columns this file reads.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_recompute_prepay_credits_m9'
                  AND tgrelid = 'public.money_reversal_lines'::regclass AND tgenabled = 'O' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_PREFLIGHT: the prepay recompute trigger on money_reversal_lines is missing';
  END IF;
  -- What an order can still hold counts goods not yet delivered beside its order-level invoices: this guard is why
  -- an order-level invoice's units have been delivered when it is saved.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
                  WHERE p.proname = 'enforce_order_invoice_within_delivered' AND p.pronamespace = 'public'::regnamespace
                    AND t.tgrelid = 'public.invoice_items'::regclass AND t.tgenabled = 'O' AND NOT t.tgisinternal) THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_PREFLIGHT: the cap of an order''s invoices at its delivered units is missing';
  END IF;
  IF (SELECT count(*) FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid AND c.relnamespace = 'public'::regnamespace
       WHERE NOT a.attisdropped AND (c.relname::text, a.attname::text, format_type(a.atttypid, a.atttypmod)) IN (
         ('orders', 'total_price', 'numeric'), ('orders', 'status', 'text'), ('orders', 'customer_id', 'uuid'),
         ('orders', 'deleted_at', 'timestamp with time zone'), ('prepay_credits', 'balance_cents', 'bigint'),
         ('prepay_credits', 'allocation_set_id', 'uuid'), ('prepay_credits', 'source_type', 'text'),
         ('prepay_credits', 'original_amount_cents', 'bigint'), ('prepay_credits', 'payment_method', 'text'),
         ('prepay_credits', 'reference_number', 'text'), ('invoices', 'order_id', 'uuid'),
         ('invoices', 'balance_cents', 'bigint'), ('invoices', 'total_amount_cents', 'bigint'),
         ('invoices', 'delivery_id', 'uuid'), ('deliveries', 'status', 'text'),
         ('invoice_items', 'extended_cents', 'bigint'), ('invoice_items', 'charge_type', 'text'),
         ('allocation_sets', 'is_active', 'boolean'), ('delivery_billing_remainders', 'delivery_id', 'uuid'),
         ('delivery_billing_remainders', 'unbilled_qty', 'numeric'),
         ('delivery_billing_remainders', 'order_rest_cents', 'bigint'), ('order_items', 'total_units_needed', 'numeric'),
         ('order_items', 'quantity_remaining', 'numeric'))) <> 23 THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_PREFLIGHT: a column this file reads is not the expected shape';
  END IF;
END
$preflight$;

-- 1. The ledger ---------------------------------------------------------------------------------------------------
CREATE TABLE public.order_deposit_entries (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id      uuid NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  order_id         uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  prepay_credit_id uuid NOT NULL REFERENCES public.prepay_credits(id) ON DELETE RESTRICT,
  kind             text NOT NULL CHECK (kind IN ('hold', 'release')),
  reason           text NOT NULL CHECK (reason IN ('check_taken', 'prepay_moved', 'check_returned', 'payment_voided',
                                                    'staff_released')),
  amount_cents     bigint NOT NULL CHECK (amount_cents > 0),
  -- The Chicago day it was written; never in a closed month (the insert trigger checks).
  entry_date       date NOT NULL,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  note             text,
  -- The credit as it was when this entry was written (set by the insert trigger): its original amount, payment
  -- method and reference. A later edit or delete of the credit does not change what the order's history says.
  credit_amount_cents bigint,
  credit_method    text,
  credit_reference text,
  CONSTRAINT order_deposit_entries_kind_reason CHECK ((kind = 'hold') = (reason IN ('check_taken', 'prepay_moved')))
);
COMMENT ON TABLE public.order_deposit_entries IS
  'T1.3: holds and releases of customer prepay for one order. A hold reserves part of a prepay credit''s balance; no money moves. Append-only; written only by take_order_payment, move_prepay_to_order, release_order_deposit and the two triggers that follow money leaving a held credit without anyone choosing it (returned check, voided payment).';
CREATE INDEX order_deposit_entries_order ON public.order_deposit_entries (order_id);
CREATE INDEX order_deposit_entries_credit ON public.order_deposit_entries (prepay_credit_id);
CREATE INDEX order_deposit_entries_customer ON public.order_deposit_entries (customer_id);

ALTER TABLE public.order_deposit_entries OWNER TO postgres;
ALTER TABLE public.order_deposit_entries ENABLE ROW LEVEL SECURITY;
-- No API role reads or writes the table itself; the screens read through the two functions below. The policy is
-- what a later SELECT grant would be held to: admin and Office.
REVOKE ALL ON public.order_deposit_entries FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
CREATE POLICY order_deposit_entries_select ON public.order_deposit_entries FOR SELECT TO authenticated
  USING ((SELECT public.is_billing_staff()));

CREATE FUNCTION public._order_deposit_entries_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  RAISE EXCEPTION 'ORDER_DEPOSIT_APPEND_ONLY: % rows cannot be changed or deleted', TG_TABLE_NAME USING ERRCODE = '42501';
END;
$function$;
ALTER FUNCTION public._order_deposit_entries_append_only() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_deposit_entries_append_only() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER order_deposit_entries_append_only BEFORE UPDATE OR DELETE ON public.order_deposit_entries
  FOR EACH ROW EXECUTE FUNCTION public._order_deposit_entries_append_only();
CREATE TRIGGER order_deposit_entries_truncate_refused BEFORE TRUNCATE ON public.order_deposit_entries
  FOR EACH STATEMENT EXECUTE FUNCTION public._order_deposit_entries_append_only();

-- Every new entry comes through here, whoever writes it: the three functions, the two release triggers, or an
-- insert by the table's owner. So what must hold for all of them is decided here, once.
-- (a) Only a READ COMMITTED transaction writes an entry. Every writer decides from what is held at that moment. A
--     REPEATABLE READ or SERIALIZABLE transaction keeps the view of the data it started with: it would release
--     money another release has already taken, or hold what is no longer free, and write an audit row from the
--     old figures. Every app call runs READ COMMITTED. Any other transaction is refused here, hold or release,
--     and nothing it wrote is saved (the entry, its audit row, a receipt, a saved retry answer).
-- (b) A hold locks its order's row (shared) while it checks that the order is this customer's. A change of an
--     order's customer (section 9) takes the same row, so the two wait for each other whoever writes the hold;
--     the later one then sees the earlier and is refused. take and move already hold that row, and it is taken
--     before the credit, as they do. A release takes no order lock: it is written only for an order that already
--     has a hold, and such an order's customer cannot change.
-- (c) It locks its prepay credit row. A balance change on that credit (an apply, a refund, an edit) holds the same
--     row lock until it commits, so the two wait for each other and the later one's commit check
--     (_order_deposit_invariant) sees both. It copies what the credit is at that moment onto the entry.
-- (d) Under that lock, a release is never more than the order holds on that credit (RELEASE_MORE_THAN_HELD), for
--     every writer. release_order_deposit makes the same check first and says the amounts to its caller; the
--     two release triggers release what is gone, never more than is held.
-- (e) A release by hand (staff_released) names a person who has a profile and says why (RELEASE_NEEDS_WHO_AND_WHY),
--     and writes its financial_audit_log row here: one release, one audit row, whoever writes it.
--     release_order_deposit writes none of its own.
-- Before that audit row, the closed-month check on the entry's date.
CREATE FUNCTION public._order_deposit_entry_before_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_held bigint;
BEGIN
  IF current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'ORDER_DEPOSIT_NEEDS_READ_COMMITTED: nothing was saved. An order''s holds and releases are written only in a READ COMMITTED transaction (this one is %).',
      current_setting('transaction_isolation') USING ERRCODE = 'serialization_failure';
  END IF;
  IF NEW.kind = 'hold' THEN
    PERFORM 1 FROM public.orders o WHERE o.id = NEW.order_id AND o.customer_id = NEW.customer_id FOR SHARE;
  ELSE
    PERFORM 1 FROM public.orders o WHERE o.id = NEW.order_id AND o.customer_id = NEW.customer_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_DEPOSIT_CUSTOMER_MISMATCH: the order is not this customer''s';
  END IF;
  -- What was left over from a recorded payment is a credit with no method or number of its own: the payment's then.
  SELECT pc.original_amount_cents,
         COALESCE(NULLIF(pc.payment_method, ''), (SELECT a.payment_method FROM public.allocation_sets a WHERE a.id = pc.allocation_set_id)),
         COALESCE(NULLIF(pc.reference_number, ''), (SELECT COALESCE(NULLIF(a.check_number, ''), NULLIF(a.reference_number, ''))
                                                      FROM public.allocation_sets a WHERE a.id = pc.allocation_set_id))
    INTO NEW.credit_amount_cents, NEW.credit_method, NEW.credit_reference
    FROM public.prepay_credits pc
   WHERE pc.id = NEW.prepay_credit_id AND pc.customer_id = NEW.customer_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_DEPOSIT_CUSTOMER_MISMATCH: the prepay credit is not this customer''s';
  END IF;
  v_held := public._order_deposit_held_cents(NEW.order_id, NEW.prepay_credit_id);
  IF NEW.kind = 'release' AND NEW.amount_cents > v_held THEN
    RAISE EXCEPTION 'RELEASE_MORE_THAN_HELD: a release cannot be more than the order holds on that payment';
  END IF;
  PERFORM public.check_period_open(NEW.entry_date);
  IF NEW.reason = 'staff_released' THEN
    IF NEW.note IS NULL OR NEW.note !~ '\S' OR NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = NEW.created_by) THEN
      RAISE EXCEPTION 'RELEASE_NEEDS_WHO_AND_WHY: a release by hand names the person who made it and the reason; nothing was saved';
    END IF;
    NEW.note := btrim(NEW.note);
    INSERT INTO public.financial_audit_log (
      operation_type, entity_type, entity_id, actor_user_id, old_values, new_values, total_impact_cents, description
    ) SELECT
      'order_updated', 'order', NEW.order_id, NEW.created_by,
      jsonb_build_object('prepay_credit_id', NEW.prepay_credit_id, 'held_cents', v_held, 'customer_id', NEW.customer_id),
      jsonb_build_object('held_cents', v_held - NEW.amount_cents, 'released_cents', NEW.amount_cents,
                         'reason', NEW.reason, 'note', NEW.note),
      0,
      'Released $' || to_char(NEW.amount_cents / 100.0, 'FM999,999,999,990.00') || ' held for order '
        || o.order_number || ' — ' || NEW.note
      FROM public.orders o WHERE o.id = NEW.order_id;
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._order_deposit_entry_before_insert() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_deposit_entry_before_insert() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER order_deposit_entry_before_insert BEFORE INSERT ON public.order_deposit_entries
  FOR EACH ROW EXECUTE FUNCTION public._order_deposit_entry_before_insert();

-- 2. The one rule for "held" --------------------------------------------------------------------------------------
-- holds - releases, from this ledger alone; never below zero. With p_as_of, the entries dated on or before that
-- day. It reads no invoice, payment or prepay application, so nothing done to one of those later (a void, a
-- reversal) can change what was held on an earlier day. A plain read: no locks, no writes.
CREATE FUNCTION public._order_deposit_held_cents(p_order_id uuid, p_credit_id uuid, p_as_of date DEFAULT NULL)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT GREATEST(0, COALESCE(sum(CASE e.kind WHEN 'hold' THEN e.amount_cents ELSE -e.amount_cents END), 0))::bigint
    FROM public.order_deposit_entries e
   WHERE e.order_id = p_order_id AND e.prepay_credit_id = p_credit_id
     AND (p_as_of IS NULL OR e.entry_date <= p_as_of)
$function$;
ALTER FUNCTION public._order_deposit_held_cents(uuid, uuid, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_deposit_held_cents(uuid, uuid, date) FROM PUBLIC, anon, authenticated, service_role;

-- Who may read deposits: an active admin or Office user, or an active sales rep the customer's commission split names.
-- By role, as get_customer_statement. Never NULL.
CREATE FUNCTION public._order_deposit_may_read(p_customer_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = (SELECT auth.uid()) AND p.is_active
       AND (p.role IN ('admin', 'office')
            OR (p.role = 'sales_rep' AND public.customer_financing_rep_owns(p_customer_id))))
$function$;
ALTER FUNCTION public._order_deposit_may_read(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_deposit_may_read(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 3. The reads ----------------------------------------------------------------------------------------------------
-- One row per order of the customer with money held, today or at the end of a past day. As of a day D, an order's
-- held money is every hold less every release with entry_date <= D. A plain read: no locks, no writes.
-- No role check: for a database function that has made its own (the customer statement). Not callable by any API
-- role.
CREATE FUNCTION public._order_deposits_held(p_customer_id uuid, p_as_of date DEFAULT NULL)
RETURNS TABLE(order_id uuid, order_number text, held_cents bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT o.id, o.order_number, h.cents
    FROM (SELECT x.oid, sum(public._order_deposit_held_cents(x.oid, x.cid, p_as_of))::bigint AS cents
            FROM (SELECT DISTINCT e.order_id AS oid, e.prepay_credit_id AS cid
                    FROM public.order_deposit_entries e
                   WHERE e.customer_id = p_customer_id) x
           GROUP BY x.oid) h
    JOIN public.orders o ON o.id = h.oid
   WHERE h.cents > 0
   ORDER BY o.order_number, o.id
$function$;
ALTER FUNCTION public._order_deposits_held(uuid, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_deposits_held(uuid, date) FROM PUBLIC, anon, authenticated, service_role;

-- The same rows for a signed-in user who may read this customer's deposits. Anyone else, and a call with no
-- signed-in user, is refused; a database function that has made its own check reads _order_deposits_held.
-- credits: the same money by prepay credit ([{credit_id, held_cents}], adding up to held_cents), so the prepay screens
-- never offer a credit's held part (a refund or an apply that takes it is refused).
CREATE FUNCTION public.get_order_deposits_held(p_customer_id uuid, p_as_of date DEFAULT NULL)
RETURNS TABLE(order_id uuid, order_number text, held_cents bigint, credits jsonb)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT public._order_deposit_may_read(p_customer_id) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: you cannot read this customer''s order deposits' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT h.order_id, h.order_number, h.held_cents,
           (SELECT jsonb_agg(jsonb_build_object('credit_id', c.id, 'held_cents', c.cents) ORDER BY c.id)
              FROM (SELECT x.id, public._order_deposit_held_cents(h.order_id, x.id, p_as_of) AS cents
                      FROM (SELECT DISTINCT e.prepay_credit_id AS id FROM public.order_deposit_entries e
                             WHERE e.order_id = h.order_id) x) c
             WHERE c.cents > 0)
      FROM public._order_deposits_held(p_customer_id, p_as_of) h;
END;
$function$;
ALTER FUNCTION public.get_order_deposits_held(uuid, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_order_deposits_held(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_order_deposits_held(uuid, date) TO authenticated, service_role;

-- Where an order stands for its deposits: cancelled, voided, closed or open. 'closed' = fulfilled, no invoice still
-- a draft, and no completed delivery with anything left to bill: nothing more will be billed on it. A read only:
-- the summary and the two writers use it for order_open, and the screens to say that a closed order still holds
-- money. It moves nothing.
-- "Left to bill" is the Unbilled lists' test (get_month_end_unbilled, get_dashboard_action_items), read from the
-- two things they read; no arithmetic of its own here:
--   * units delivered and on no invoice: delivery_billing_remainders.unbilled_qty > 0 (what Bill the rest bills; an
--     invoice for part of a delivery leaves the rest here, and units a live return took are already off it); or
--   * no invoice at all for the delivery, unless every unit was returned before it was billed
--     (_deliveries_all_returned_unbilled_20270416: Bill the rest refuses that delivery, UNBILLED_ALL_RETURNED).
-- A delivery billed outside CRX is left out, as those lists leave it out. The view shows a return's units only to a
-- reader who may read the delivery (_return_held_units_20270317: billing staff, any rep, its driver); for anyone
-- else they count as still to bill, so the order reads open and the money stays held.
-- ponytail: the view computes every delivery in the database (its window steps stop a filter going in), as Bill the
-- rest does on each call: about 0.1 s with 6,000 deliveries on file, growing with their number, once
-- faster_unbilled_view is applied, which must come first (before it: about 8 s). CASE keeps it to
-- fulfilled orders with no draft; a per-order view if the order page slows.
CREATE FUNCTION public._order_deposit_order_state(p_order_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT CASE
           WHEN o.status IN ('cancelled', 'voided') THEN o.status
           WHEN o.status = 'fulfilled'
                AND NOT EXISTS (SELECT 1 FROM public.invoices i
                                 WHERE i.order_id = o.id AND i.status IN ('draft', 'unposted') AND i.deleted_at IS NULL)
           THEN CASE WHEN EXISTS (
                      SELECT 1 FROM public.deliveries d
                       WHERE d.order_id = o.id AND d.status = 'completed' AND d.deleted_at IS NULL
                         AND NOT EXISTS (SELECT 1 FROM public.delivery_external_billings eb WHERE eb.delivery_id = d.id)
                         AND CASE
                               WHEN EXISTS (SELECT 1 FROM public.delivery_billing_remainders r
                                             WHERE r.delivery_id = d.id AND r.unbilled_qty > 0) THEN true
                               WHEN EXISTS (SELECT 1 FROM public.invoices i
                                             WHERE i.order_id = d.order_id AND i.status NOT IN ('voided', 'cancelled')
                                               AND (i.delivery_id = d.id OR i.delivery_id IS NULL)
                                               AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL) THEN false
                               ELSE d.id NOT IN (SELECT a.id FROM public._deliveries_all_returned_unbilled_20270416() AS a(id))
                             END)
                     THEN 'open' ELSE 'closed' END
           ELSE 'open' END
    FROM public.orders o WHERE o.id = p_order_id
$function$;
ALTER FUNCTION public._order_deposit_order_state(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_deposit_order_state(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The part of p_cents of one order line that the order's own customer pays: all of it, unless the sale is split
-- between payers. It runs the arithmetic the invoice writers run, so what an order says it can hold is what its
-- customer is then billed, to the cent (proof case F21 compares the two for both kinds of split):
--   * Bill Split (a card on the order, or the line's own shares): _bill_split_line_shares, the function
--     _create_bill_split_delivery_invoices drafts with (20261215110000_chem_sale_bill_split_invoices.sql:458).
--   * a line spread over fields: by acres, then by each field's owners, each time with calculate_billing_splits, in
--     the order _create_split_invoices_from_order_provenance_impl_20260719 calls it
--     (20261029160000_cap_order_invoices_at_delivered.sql). That writer does it in the middle of its own loop, with
--     nothing to call, and re-creating it to share the loop would change how field splits are billed. The preflight
--     stops this file if that writer is not the one this was read from.
-- A field split wins over a card (_order_has_bill_split); a line of such an order with no field is the customer's.
-- Owners that do not add up to exactly 100 are scaled as the writer scales them (it refuses to bill when they are
-- further than 0.01 off; here they only bound a hold).
CREATE FUNCTION public._order_deposit_line_own_cents(p_order_item_id uuid, p_cents bigint)
RETURNS bigint
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_order       uuid;
  v_main        uuid;
  v_fields      uuid[];
  v_acre_pcts   numeric[];
  v_field_cents bigint[];
  v_owners      uuid[];
  v_owner_pcts  numeric[];
  v_owner_cents bigint[];
  v_own         bigint := 0;
BEGIN
  SELECT oi.order_id, o.customer_id INTO v_order, v_main
    FROM public.order_items oi JOIN public.orders o ON o.id = oi.order_id WHERE oi.id = p_order_item_id;
  SELECT array_agg(a.field_id ORDER BY a.field_id), array_agg(a.acres / t.acres * 100 ORDER BY a.field_id)
    INTO v_fields, v_acre_pcts
    FROM public.order_item_field_allocations a
   CROSS JOIN (SELECT sum(x.acres) AS acres FROM public.order_item_field_allocations x WHERE x.order_item_id = p_order_item_id) t
   WHERE a.order_item_id = p_order_item_id;
  IF v_fields IS NULL THEN
    IF public._order_has_bill_split(v_order) THEN
      RETURN COALESCE((SELECT s.cents FROM public._bill_split_line_shares(p_order_item_id, p_cents, 0) s WHERE s.customer_id = v_main), 0);
    END IF;
    RETURN p_cents;
  END IF;
  v_field_cents := public.calculate_billing_splits(p_cents, v_acre_pcts);
  FOR f IN 1 .. array_length(v_fields, 1) LOOP
    SELECT array_agg(d.customer_id ORDER BY d.customer_id), array_agg(d.split_pct / t.pct * 100 ORDER BY d.customer_id)
      INTO v_owners, v_owner_pcts
      FROM public.field_billing_defaults d
     CROSS JOIN (SELECT NULLIF(sum(x.split_pct), 0) AS pct FROM public.field_billing_defaults x WHERE x.field_id = v_fields[f]) t
     WHERE d.field_id = v_fields[f] AND t.pct IS NOT NULL;
    IF v_owners IS NULL THEN
      -- No owners recorded: the field's own customer pays for it.
      IF (SELECT fl.customer_id FROM public.fields fl WHERE fl.id = v_fields[f]) = v_main THEN
        v_own := v_own + v_field_cents[f];
      END IF;
      CONTINUE;
    END IF;
    v_owner_cents := public.calculate_billing_splits(v_field_cents[f], v_owner_pcts);
    FOR w IN 1 .. array_length(v_owners, 1) LOOP
      IF v_owners[w] = v_main THEN
        v_own := v_own + v_owner_cents[w];
      END IF;
    END LOOP;
  END LOOP;
  RETURN v_own;
END;
$function$;
ALTER FUNCTION public._order_deposit_line_own_cents(uuid, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_deposit_line_own_cents(uuid, bigint) FROM PUBLIC, anon, authenticated, service_role;

-- What the order's own customer is still to be billed for: the order's goods that are on no invoice of theirs, at the
-- order's price, their own share, after their standing discount. For each line:
--     goods not yet delivered     quantity_remaining, in cents by _allocated_cumulative_cents (the proration
--                                 deliveries are drafted with; it caps the quantity at the line's planned units:
--                                 20260817120000_carry_allocated_line_cents_through_lifecycle.sql:78)
--   + goods of completed deliveries that are on no invoice
--                                 delivery_billing_remainders.order_rest_cents (what Bill the rest would draft; the
--                                 view counts a unit as billed when an invoice that is not voided or cancelled
--                                 carries it, a draft included: 20270409120000_bill_rest_minus_returns.sql:304).
--                                 A delivery billed outside CRX is left out.
--   - goods on the customer's own draft for a delivery that has not gone out
--                                 a quick delivery writes its draft while the delivery is scheduled and
--                                 quantity_remaining is still full (20270430160000_quick_delivery_roles.sql:352,
--                                 :358, :379). The summary counts that draft at its total, so a price already
--                                 changed on it is known.
-- Split between payers, the share is taken of the whole line and what the customer has been billed comes off it, so
-- the cents a payer's earlier invoices rounded away are not counted twice. Another payer's cents round down on each invoice and the customer gets the rest, so goods delivered in
-- parts bill the customer up to a cent more per payer, line and delivery than this figure, not less.
-- The discount is what a draft gets today (_standing_discount_expected_20261231: rounded once per invoice, so goods
-- billed in parts can differ from this by a cent an invoice); none while the billing switch is off.
CREATE FUNCTION public._order_deposit_goods_to_bill_cents(p_order_id uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  WITH o AS (
    SELECT ord.id, ord.customer_id,
           (public._order_has_bill_split(ord.id)
            OR EXISTS (SELECT 1 FROM public.order_item_field_allocations a JOIN public.order_items x ON x.id = a.order_item_id
                        WHERE x.order_id = ord.id)) AS split,
           (SELECT CASE WHEN public._billing_m4_enabled_20270117() THEN COALESCE(c.standing_discount_pct, 0) ELSE 0 END
              FROM public.customers c WHERE c.id = ord.customer_id) AS pct
      FROM public.orders ord WHERE ord.id = p_order_id
  ), billed AS (
    -- The product lines of the order's live invoices. ahead: its delivery has not gone out. done: its goods have.
    SELECT ii.order_item_id, ii.quantity, ii.extended_cents, i.customer_id = o.customer_id AS own,
           COALESCE(dl.status IN ('scheduled', 'in_progress') AND dl.deleted_at IS NULL, false) AS ahead,
           (i.delivery_id IS NULL OR COALESCE(dl.status = 'completed' AND dl.deleted_at IS NULL, false)) AS done
      FROM o JOIN public.invoices i ON i.order_id = o.id
      JOIN public.invoice_items ii ON ii.invoice_id = i.id
      LEFT JOIN public.deliveries dl ON dl.id = i.delivery_id
     WHERE i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled')
       AND ii.order_item_id IS NOT NULL AND ii.charge_type IS NULL
  ), rest AS MATERIALIZED (
    -- The view computes every delivery in the database: once here, not once a line (MATERIALIZED), and not at all for
    -- an order with no completed delivery (EXISTS names no row of the view, so it is tested before the view is read).
    SELECT r.order_item_id, sum(r.order_rest_cents)::bigint AS cents
      FROM public.delivery_billing_remainders r
     WHERE r.order_id = p_order_id
       AND EXISTS (SELECT 1 FROM public.deliveries d
                    WHERE d.order_id = p_order_id AND d.status = 'completed' AND d.deleted_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM public.delivery_external_billings eb WHERE eb.delivery_id = r.delivery_id)
     GROUP BY r.order_item_id
  ), line AS (
    SELECT oi.id, o.split,
           public._allocated_cumulative_cents(oi.id, oi.total_units_needed) - public._allocated_cumulative_cents(oi.id, oi.gone)
             + COALESCE((SELECT rest.cents FROM rest WHERE rest.order_item_id = oi.id), 0) AS open_cents,
           public._allocated_cumulative_cents(oi.id, oi.gone + COALESCE((SELECT sum(b.quantity) FROM billed b
                                                WHERE b.order_item_id = oi.id AND b.own AND b.ahead), 0))
             - public._allocated_cumulative_cents(oi.id, oi.gone) AS ahead_cents,
           COALESCE((SELECT sum(b.extended_cents) FROM billed b WHERE b.order_item_id = oi.id AND b.done), 0)::bigint AS billed_cents,
           COALESCE((SELECT sum(b.extended_cents) FROM billed b WHERE b.order_item_id = oi.id AND b.done AND b.own), 0)::bigint AS own_billed_cents
      FROM o JOIN (SELECT x.id, x.order_id, x.total_units_needed, GREATEST(x.total_units_needed - x.quantity_remaining, 0) AS gone
                     FROM public.order_items x) oi ON oi.order_id = o.id
  ), goods AS (
    SELECT COALESCE(sum(CASE WHEN l.split THEN public._order_deposit_line_own_cents(l.id, l.open_cents + l.billed_cents) - l.own_billed_cents
                             ELSE l.open_cents END - l.ahead_cents), 0)::bigint AS cents
      FROM line l
  )
  SELECT (g.cents - CASE WHEN o.pct > 0 AND g.cents > 0 THEN round(g.cents * o.pct / 100) ELSE 0 END)::bigint FROM goods g, o
$function$;
ALTER FUNCTION public._order_deposit_goods_to_bill_cents(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_deposit_goods_to_bill_cents(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The order page's figures, with no role check (the public read and the three writers call it after theirs). ONE
-- definition of how much more an order can hold; the summary, take's cap and move's cap all read it here.
--   held     = holds - releases: what is reserved for this order now.
--   paid_other = what the order's invoices no longer owe, by any route: a payment, prepay applied (money that was
--              held here, released and then applied counts here too), a credit memo, an early-pay discount, a
--              write-off. Counted per invoice as total - balance, for every posted, overdue or paid invoice
--              billed to the order's own customer. An invoice of the order billed to another payer (a Bill Split
--              sale) is that payer's: its payments are not this customer's and are not shown here.
--   balance  = how much more the order can hold while it is open; zero once it is closed, cancelled, voided or
--              deleted. take holds at most this and move refuses more. It is the SMALLER of two readings of what
--              is still to collect for the order from its own customer, each less what is held, and not below
--              zero. The figure is too high only where both readings are; where that is known is said below.
--              FORWARD (what is still to be billed, and what is billed and still owed, less what is credited):
--                _order_deposit_goods_to_bill_cents: the customer's own share of the goods on no invoice of theirs, at
--                  the order's price, after their standing discount (see that function)
--                + the customer's own invoices of the order (not credit memos, not deleted), unless their delivery is
--                  cancelled, voided or deleted (its goods are counted as not yet delivered): draft and unposted at
--                  their total, posted and overdue at their balance
--                - the order's credit memos to the customer that are not applied to an invoice yet (a return's credit,
--                  issue_return_credit). Applied to one of the order's invoices, the credit lowers that invoice's
--                  balance instead; applied to another order's, it is no longer this order's.
--              A completed delivery with a posted, overdue or paid invoice, its own or an order-level one, is not
--              voided or cancelled until that invoice is voided (DELIVERY_HAS_POSTED_INVOICE:
--              enforce_delivery_void_needs_invoice_void, 20261029160000_cap_order_invoices_at_delivered.sql:217,
--              trigger :259), so the units a void puts back in quantity_remaining are not also on such an invoice.
--              An invoice that names no delivery is an order-level invoice: made for the order, not for one of its
--              deliveries. When it is saved its product units have been delivered, so they are not in
--              quantity_remaining: enforce_order_invoice_within_delivered
--              (20261029160000_cap_order_invoices_at_delivered.sql:95, triggers :186 and :190) refuses units beyond
--              those of completed deliveries, and its one exemption is a quick delivery's own draft, which names
--              its delivery (20270409120000_bill_rest_minus_returns.sql:1196).
--              BACKWARD (the order's value less what has come off it):
--                order total (orders.total_price) - held
--                - what the customer's own posted, overdue or paid invoices of the order no longer owe (paid_other)
--                - the standing discounts on those invoices and on other payers' invoices of the order (their
--                  standing_discount lines)
--                - the totals of the order's invoices billed to other payers (any status but voided or cancelled).
--              This reading is at most order total - held. It does not know a price lowered on an invoice (it is
--              then too high by the cut, and the forward reading is the bound once the goods are delivered), and
--              it counts tax, freight and a price raised on an invoice, once paid, as paid toward the order's goods
--              (it is then too low).
--              What no reading can know is a change nobody has made yet: a price lowered later on an invoice for goods
--              still to be billed, a return still to be credited, a field's owners or a standing discount changed after the
--              hold. Held money is shown on the order and can be released.
--              Take and move lock the order row, the credits this order holds
--              and the order's posted and overdue invoices.
--              The standing discount cannot change while they save:
--              the take's receipt writes the customer's row,
--              the move locks it.
--   ponytail: the view computes every delivery in the database on each call (see _order_deposit_order_state).
--   order_open = a payment can be taken: the order's state is open. The two writers refuse ORDER_NOT_OPEN on
--              exactly this. Nothing here applies held money, so a hold taken on a closed order would only sit
--              beside its unpaid invoice: money for a posted invoice is recorded on the invoice, with the
--              existing payment and prepay tools.
--   free prepay = the customer's prepay that no order holds.
-- held can be more than the order needs, and is shown as it is: an order edited down, cancelled or closed after
-- its deposit keeps the hold until someone releases it. order total, held and paid_other add up to balance only
-- where the backward reading is the smaller one, no invoice of the order carries a standing discount and the order
-- bills no other payer.
-- Each entry names its credit. A hold line says where the money came from as recorded when it was held
-- (source_kind: check = a check taken on the order, prepay = customer prepay moved in; payment_method, reference
-- and credit_amount_cents: the credit's own, copied onto the entry then) and carries still_held_cents: what is
-- held for this order on that credit now, the figure release_order_deposit caps against. Held is per credit, not
-- per line, so when one credit has more than one hold line on the order the latest carries the figure and the
-- earlier ones carry 0; the hold lines add up to held_cents.
CREATE FUNCTION public._order_deposit_summary(p_order_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  WITH o AS (
    SELECT ord.id, ord.order_number, ord.customer_id, round(COALESCE(ord.total_price, 0) * 100)::bigint AS total_cents,
           CASE WHEN ord.deleted_at IS NOT NULL THEN 'deleted' ELSE public._order_deposit_order_state(ord.id) END AS state
      FROM public.orders ord WHERE ord.id = p_order_id
  ), pairs AS (
    SELECT x.credit_id, public._order_deposit_held_cents(p_order_id, x.credit_id) AS held
      FROM (SELECT DISTINCT e.prepay_credit_id AS credit_id FROM public.order_deposit_entries e
             WHERE e.order_id = p_order_id) x
  ), t AS (
    SELECT COALESCE(sum(p.held), 0)::bigint AS held FROM pairs p
  ), inv AS (
    -- settled, discounts, others: the backward reading. owed: the forward reading's invoices.
    SELECT COALESCE(sum(GREATEST(0, i.total_amount_cents - COALESCE(i.balance_cents, i.total_amount_cents)))
                      FILTER (WHERE i.customer_id = o.customer_id AND i.status IN ('posted', 'overdue', 'paid')), 0)::bigint AS settled,
           COALESCE(sum(GREATEST(0, -(SELECT sum(d.extended_cents) FROM public.invoice_items d
                                       WHERE d.invoice_id = i.id AND d.charge_type = 'standing_discount')))
                      FILTER (WHERE CASE WHEN i.customer_id = o.customer_id THEN i.status IN ('posted', 'overdue', 'paid')
                                         ELSE i.status NOT IN ('voided', 'cancelled') END), 0)::bigint AS discounts,
           COALESCE(sum(i.total_amount_cents)
                      FILTER (WHERE i.customer_id <> o.customer_id AND i.status NOT IN ('voided', 'cancelled')), 0)::bigint AS others,
           COALESCE(sum(GREATEST(0, COALESCE(i.balance_cents, i.total_amount_cents)))
                      FILTER (WHERE i.customer_id = o.customer_id AND i.status IN ('draft', 'unposted', 'posted', 'overdue')
                                AND (i.delivery_id IS NULL
                                     OR (dl.status IN ('scheduled', 'in_progress', 'completed') AND dl.deleted_at IS NULL))), 0)::bigint AS owed
      FROM public.invoices i CROSS JOIN o LEFT JOIN public.deliveries dl ON dl.id = i.delivery_id
     WHERE i.order_id = p_order_id AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL
  ), credit AS (
    SELECT COALESCE(sum(GREATEST(0, -i.balance_cents)), 0)::bigint AS unapplied
      FROM public.invoices i CROSS JOIN o
     WHERE i.order_id = p_order_id AND i.customer_id = o.customer_id AND i.invoice_type = 'credit_memo'
       AND i.deleted_at IS NULL AND i.status IN ('posted', 'overdue')
  ), n AS (
    SELECT (CASE WHEN o.state = 'open'
                 THEN GREATEST(0, LEAST(public._order_deposit_goods_to_bill_cents(p_order_id) + inv.owed - credit.unapplied - t.held,
                                        o.total_cents - t.held - inv.settled - inv.discounts - inv.others))
                 ELSE 0 END)::bigint AS needs
      FROM o, t, inv, credit
  ), free AS (
    SELECT COALESCE(sum(GREATEST(0, pc.balance_cents - COALESCE((
             SELECT sum(public._order_deposit_held_cents(x.oid, pc.id))
               FROM (SELECT DISTINCT e.order_id AS oid FROM public.order_deposit_entries e
                      WHERE e.prepay_credit_id = pc.id) x), 0))), 0)::bigint AS cents
      FROM public.prepay_credits pc
     WHERE pc.customer_id = (SELECT o.customer_id FROM o) AND pc.balance_cents > 0
  ), lines AS (
    SELECT e.entry_date AS on_date, e.created_at AS at, CASE e.kind WHEN 'hold' THEN 0 ELSE 1 END AS rank,
           e.kind, e.reason, e.amount_cents, e.credit_reference AS reference, e.note, e.prepay_credit_id AS credit_id,
           CASE WHEN e.kind = 'hold' THEN e.credit_amount_cents END AS credit_amount,
           CASE WHEN e.kind = 'hold' THEN CASE e.reason WHEN 'check_taken' THEN 'check' ELSE 'prepay' END END AS source_kind,
           CASE WHEN e.kind = 'hold' THEN e.credit_method END AS payment_method,
           CASE WHEN e.kind <> 'hold' THEN NULL
                WHEN row_number() OVER (PARTITION BY e.prepay_credit_id, e.kind
                                        ORDER BY e.created_at DESC, e.amount_cents DESC, e.id) = 1
                THEN (SELECT p.held FROM pairs p WHERE p.credit_id = e.prepay_credit_id)
                ELSE 0 END AS still_held
      FROM public.order_deposit_entries e
     WHERE e.order_id = p_order_id
  )
  SELECT jsonb_build_object(
           'order_id', o.id, 'order_number', o.order_number, 'order_total_cents', o.total_cents,
           'order_state', o.state, 'order_open', (o.state = 'open'),
           'held_cents', t.held, 'paid_other_cents', inv.settled, 'balance_cents', n.needs,
           'free_prepay_cents', free.cents,
           'entries', COALESCE((
             SELECT jsonb_agg(jsonb_build_object('date', l.on_date, 'kind', l.kind, 'reason', l.reason,
                                                 'amount_cents', l.amount_cents, 'reference', l.reference,
                                                 'note', l.note, 'prepay_credit_id', l.credit_id,
                                                 'source_kind', l.source_kind, 'payment_method', l.payment_method,
                                                 'credit_amount_cents', l.credit_amount,
                                                 'still_held_cents', l.still_held)
                              ORDER BY l.at, l.rank, l.amount_cents DESC)
               FROM lines l), '[]'::jsonb))
    FROM o, t, inv, n, free
$function$;
ALTER FUNCTION public._order_deposit_summary(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_deposit_summary(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.get_order_deposit_summary(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_customer uuid;
  v_found boolean;
BEGIN
  SELECT o.customer_id, true INTO v_customer, v_found FROM public.orders o WHERE o.id = p_order_id;
  -- The role check first, so someone who may not read deposits learns nothing about which orders exist.
  IF auth.uid() IS NULL OR NOT public._order_deposit_may_read(v_customer) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: you cannot read this order''s deposits' USING ERRCODE = '42501';
  END IF;
  IF v_found IS NOT TRUE THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND: %', p_order_id;
  END IF;
  RETURN public._order_deposit_summary(p_order_id);
END;
$function$;
ALTER FUNCTION public.get_order_deposit_summary(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_order_deposit_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_order_deposit_summary(uuid) TO authenticated, service_role;

-- 4. The rule that protects held money ------------------------------------------------------------------------------
-- At commit, for a credit whose balance went down or that got a new entry: what is held for orders is at most the
-- credit's balance. Deferred, because a returned check lowers the balance first and its hold is released in the same
-- statement.
-- It makes no exception for the order's own invoices: held money is released by a person first, then applied.
-- It counts what other transactions have committed, so it has to see the data as it stands at commit. A REPEATABLE
-- READ or SERIALIZABLE transaction keeps the view it started with and would not count a hold or a balance change
-- committed since. Every app call runs READ COMMITTED; any other transaction that writes a hold or lowers a prepay
-- credit's balance is refused here, before the early return (that test would read the same old view), and nothing
-- it wrote is saved. One place: every balance decrease comes through this function (and every new hold, which the
-- ledger's insert trigger has refused already).
-- What the refusal says depends on who is told. Prepay is spent by people who may not read this customer's
-- deposits (Apply Prepay admits any active sales rep). Which orders, and how much each holds, is deposit detail:
-- it is given only to a caller who passes the read rule the summary uses (_order_deposit_may_read), decided once,
-- before any of it is read. Everyone else, a run with no signed-in user included, is refused with the same code
-- and one plain sentence that names no order and no amount.
CREATE FUNCTION public._order_deposit_invariant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_credit   uuid;
  v_balance  bigint;
  v_customer uuid;
  v_held     bigint;
  v_orders   text;
BEGIN
  IF current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'ORDER_DEPOSIT_NEEDS_READ_COMMITTED: nothing was saved. Prepay is held for an order, or taken off a prepay credit, only in a READ COMMITTED transaction (this one is %).',
      current_setting('transaction_isolation') USING ERRCODE = 'serialization_failure';
  END IF;
  IF TG_TABLE_NAME = 'prepay_credits' THEN
    v_credit := NEW.id;
  ELSE
    v_credit := NEW.prepay_credit_id;
  END IF;
  -- Nearly every credit is held for no order.
  IF NOT EXISTS (SELECT 1 FROM public.order_deposit_entries e WHERE e.prepay_credit_id = v_credit) THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(sum(GREATEST(public._order_deposit_held_cents(x.oid, v_credit), 0)), 0) INTO v_held
    FROM (SELECT DISTINCT e.order_id AS oid FROM public.order_deposit_entries e WHERE e.prepay_credit_id = v_credit) x;
  SELECT pc.balance_cents, pc.customer_id INTO v_balance, v_customer FROM public.prepay_credits pc WHERE pc.id = v_credit;
  IF v_held <= COALESCE(v_balance, 0) THEN
    RETURN NULL;
  END IF;
  -- Refused either way. Who is asking is decided here, once, before any order number or amount is read.
  IF NOT public._order_deposit_may_read(v_customer) THEN
    RAISE EXCEPTION 'ORDER_DEPOSIT_HELD: Some of this prepay is held for orders. Ask the office.' USING ERRCODE = '23514';
  END IF;
  -- Each order with its own amount, the largest first: "order A ($700.00 held), order B ($300.00 held)".
  SELECT string_agg('order ' || o.order_number || ' ($' || to_char(h.cents / 100.0, 'FM999,999,999,990.00') || ' held)', ', '
                    ORDER BY h.cents DESC, o.order_number)
    INTO v_orders
    FROM (SELECT x.oid, public._order_deposit_held_cents(x.oid, v_credit) AS cents
            FROM (SELECT DISTINCT e.order_id AS oid FROM public.order_deposit_entries e
                   WHERE e.prepay_credit_id = v_credit) x) h
    JOIN public.orders o ON o.id = h.oid
   WHERE h.cents > 0;
  RAISE EXCEPTION 'ORDER_DEPOSIT_HELD: this prepay is held for %; $% would be left on the credit. Release it on the order first, or pick another credit.',
    v_orders, to_char(COALESCE(v_balance, 0) / 100.0, 'FM999,999,999,990.00')
    USING ERRCODE = '23514';
END;
$function$;
ALTER FUNCTION public._order_deposit_invariant() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_deposit_invariant() FROM PUBLIC, anon, authenticated, service_role;
CREATE CONSTRAINT TRIGGER zz_order_deposit_invariant
  AFTER UPDATE ON public.prepay_credits
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.balance_cents < OLD.balance_cents)
  EXECUTE FUNCTION public._order_deposit_invariant();
CREATE CONSTRAINT TRIGGER zz_order_deposit_invariant
  AFTER INSERT ON public.order_deposit_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.kind = 'hold')
  EXECUTE FUNCTION public._order_deposit_invariant();

-- 5. The same entry made twice ------------------------------------------------------------------------------------------
-- A retry key lives only in the page: after a lost reply and a reload (or a retry after the saved answer expired),
-- the same move or release would run again under a new key. A check is protected by its number
-- (DUPLICATE_CHECK_RECEIPT, in the receipt writer take_order_payment calls). A move and a release have no number,
-- so the match is: the same order, the same amount (a release: the same payment too), written within the last
-- 7 days by ANYONE, as a check is matched whoever recorded it: clerk A's move loses its reply, A asks clerk B to
-- do it, and B must get the same warning.
-- Shaped as that refusal is (_check_duplicate_receipt_20261213): SQLSTATE P0001, a JSON
-- DETAIL with the matches and match_token; the token is a fingerprint of the whole request (p_request: the caller's
-- own fingerprint of who asks and for what, a release's reason included), the retry key and the matches, so it
-- confirms this request only and a new match asks again. The caller sends the same request
-- again with the token. Called after the customer's receipt lock, so the first of two saves is committed and seen,
-- and after every other refusal: it is the last check before the entry is written.
-- A move can write several entries (one per credit) in one transaction: they share created_at and are summed.
CREATE FUNCTION public._order_deposit_refuse_repeat(p_reason text, p_order_id uuid, p_prepay_credit_id uuid,
                                                    p_amount_cents bigint, p_request text, p_idempotency_key text,
                                                    p_token text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_count integer;
  v_all   jsonb;
  v_token text;
BEGIN
  SELECT count(*), jsonb_agg(jsonb_build_object('kind', p_reason, 'payment_date', m.on_date, 'total_cents', m.cents, 'at', m.at)
                             ORDER BY m.at DESC)
    INTO v_count, v_all
    FROM (SELECT e.created_at AS at, min(e.entry_date) AS on_date, sum(e.amount_cents)::bigint AS cents
            FROM public.order_deposit_entries e
           WHERE e.order_id = p_order_id AND e.reason = p_reason
             AND e.created_at > now() - interval '7 days'
             AND (p_reason = 'prepay_moved' OR e.prepay_credit_id = p_prepay_credit_id)
           GROUP BY e.created_at
          HAVING sum(e.amount_cents) = p_amount_cents) m;
  IF v_count = 0 THEN
    RETURN;
  END IF;
  v_token := public._replay_fingerprint_20261015(jsonb_build_array(
    p_request, p_idempotency_key, v_all));
  IF p_token IS NOT NULL AND p_token = v_token THEN
    RETURN;
  END IF;
  RAISE EXCEPTION 'ORDER_DEPOSIT_DUPLICATE: $% on %. If this really is a second one, confirm it.',
    to_char(p_amount_cents / 100.0, 'FM999,999,999,990.00')
      || CASE p_reason WHEN 'prepay_moved' THEN ' of customer prepay was already moved onto this order'
                       ELSE ' of this payment was already released from this order' END,
    to_char((v_all -> 0 ->> 'payment_date')::date, 'MM/DD/YYYY')
    USING ERRCODE = 'P0001',
          DETAIL = jsonb_build_object(
            'kind', p_reason, 'payment_date', v_all -> 0 -> 'payment_date', 'match_count', v_count,
            'matches', (SELECT jsonb_agg(t.e - 'at' ORDER BY t.i)
                          FROM (SELECT e, i FROM jsonb_array_elements(v_all) WITH ORDINALITY AS q(e, i) ORDER BY i LIMIT 5) t),
            'match_token', v_token)::text;
END;
$function$;
ALTER FUNCTION public._order_deposit_refuse_repeat(text, uuid, uuid, bigint, text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_deposit_refuse_repeat(text, uuid, uuid, bigint, text, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- 6. Take a check on an order ---------------------------------------------------------------------------------------
-- One receipt through the Prepayment Manager's writer, then a hold for at most what the order can still hold. Check
-- only, dated today: that writer takes no method or date. A cash, ACH or back-dated payment goes through Record
-- Payment and then move_prepay_to_order.
CREATE FUNCTION public.take_order_payment(
  p_order_id uuid,
  p_amount_cents bigint,
  p_payment_method text,
  p_reference_number text,
  p_payment_date date,
  p_notes text DEFAULT NULL,
  p_performed_by uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_confirm_duplicate_token text DEFAULT NULL,
  p_shown_customer_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor       uuid := auth.uid();
  v_today       date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_reference   text := NULLIF(btrim(p_reference_number), '');
  v_notes       text := NULLIF(btrim(p_notes), '');
  v_receipt_key text := p_idempotency_key || ':receipt';
  v_fingerprint text;
  v_replay      jsonb;
  v_customer    uuid;
  v_order       record;
  v_splits      jsonb;
  v_receipt     jsonb;
  v_credit_id   uuid;
  v_summary     jsonb;
  v_hold        bigint;
  v_result      jsonb;
  v_same        jsonb;
  v_same_held   bigint;
  v_token       text;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  -- FOR SHARE holds off a deactivation or demotion until this call commits.
  PERFORM 1 FROM public.profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'office') FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: only an active admin or Office user can take a payment on an order' USING ERRCODE = '42501';
  END IF;
  IF p_idempotency_key IS NULL OR p_idempotency_key !~ '\S' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: take_order_payment requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;

  -- The Record Anyway token is not part of the request: the same save confirmed is the same request.
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'order_id', p_order_id, 'amount_cents', p_amount_cents, 'payment_method', p_payment_method,
    'reference_number', v_reference, 'payment_date', p_payment_date, 'notes', v_notes));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'take_order_payment', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
    RETURN v_replay -> 'result';
  END IF;

  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: the payment must be more than $0.00';
  END IF;
  IF p_payment_method IS DISTINCT FROM 'check' OR p_payment_date IS DISTINCT FROM v_today THEN
    RAISE EXCEPTION 'ORDER_PAYMENT_CHECK_TODAY_ONLY: a payment taken on an order is a check dated today (%). Record any other payment on the Payments page, then use the customer''s prepay on the order.',
      to_char(v_today, 'MM/DD/YYYY');
  END IF;
  IF v_reference IS NULL THEN
    RAISE EXCEPTION 'CHECK_NUMBER_REQUIRED: enter the check number';
  END IF;
  -- One check, one receipt compares check numbers by their letters and digits (_normalize_check_ref_20261213, the
  -- receipt writer's own rule). A number with neither has nothing to compare: refused here.
  IF public._normalize_check_ref_20261213(v_reference) = '' THEN
    RAISE EXCEPTION 'CHECK_NUMBER_REQUIRED: enter the check number (letters or digits)';
  END IF;
  SELECT o.customer_id INTO v_customer FROM public.orders o WHERE o.id = p_order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ORDER_NOT_FOUND: %', p_order_id; END IF;

  -- p_shown_customer_id: the customer whose name the screen showed. It only refuses: whose money this is comes from
  -- the order. An order changed to another customer after the window opened is not paid with a check the clerk
  -- took from the first one, and a call that does not say which customer it showed is refused the same way. It is not
  -- part of the request: a saved answer is returned whatever the order is now.
  -- Today's month (refused when closed), the customer's receipt lock, then the order row: the payment writers'
  -- order. Two people taking a payment on one order wait here, so the second sees the first one's hold.
  PERFORM public.check_period_open(v_today);
  PERFORM pg_advisory_xact_lock(hashtextextended('crx.receipt_customer:' || v_customer::text, 0));
  SELECT o.id, o.order_number, o.customer_id, o.status, o.deleted_at, o.total_price
    INTO v_order FROM public.orders o WHERE o.id = p_order_id FOR UPDATE;
  IF v_order.customer_id IS DISTINCT FROM v_customer OR v_order.customer_id IS DISTINCT FROM p_shown_customer_id THEN
    RAISE EXCEPTION 'ORDER_CHANGED: the order''s customer changed while this was saving. Reload the order and try again.';
  END IF;
  -- The order's credits, then its posted invoices (a credit before an invoice, as Apply Prepay locks them): what
  -- the order can still hold is read from those invoices, so a write-off, payment or void of one that is still
  -- saving is waited for and then counted, not missed. Only the credits this order holds, not every credit of
  -- the customer: this check has no need of the others.
  PERFORM 1 FROM public.prepay_credits pc
   WHERE pc.id IN (SELECT e.prepay_credit_id FROM public.order_deposit_entries e WHERE e.order_id = p_order_id)
   ORDER BY pc.id
   FOR UPDATE;
  PERFORM 1 FROM public.invoices i
   WHERE i.order_id = p_order_id AND i.status IN ('posted', 'overdue')
   ORDER BY i.id
   FOR UPDATE;
  -- Open for a payment: not cancelled, voided or deleted, and not closed (delivered and invoiced in full,
  -- also when Cancel Remaining dropped the rest). Money for a posted invoice of a closed order is recorded on the
  -- invoice.
  v_summary := public._order_deposit_summary(p_order_id);
  IF (v_summary ->> 'order_open')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'ORDER_NOT_OPEN: order % is % and cannot take a payment', v_order.order_number, v_summary ->> 'order_state';
  END IF;

  -- The receipt: one prepay credit, through the Prepayment Manager's own writer. Its label names no order: that
  -- writer copies the label onto the credit (bucket_label, and notes as "Check #... — label"), and every sales rep
  -- may read every prepay credit. Which order a deposit is for is read only through the two deposit reads. A duplicate
  -- check is refused there (DUPLICATE_CHECK_RECEIPT, with the Record Anyway token in its DETAIL) and passes through.
  v_splits := jsonb_build_array(jsonb_build_object('label', 'Order deposit', 'amount_cents', p_amount_cents));
  v_receipt := public._create_prepay_check_splits_replay_impl_20261015(
    v_customer, v_reference, v_splits, p_performed_by, v_receipt_key, p_amount_cents, p_confirm_duplicate_token);
  -- That writer saved its own receipt under the inner key; bind it as its public wrapper does. An inner key someone
  -- used before for another receipt cannot be bound (IDEMPOTENCY_RECEIPT_MISSING), and everything here rolls back.
  PERFORM public._bind_replay_receipt_20261015(v_receipt_key, 'create_prepay_check_splits',
    public._replay_fingerprint_20261015(jsonb_build_object(
      'actor_id', v_actor, 'customer_id', v_customer, 'reference_number', v_reference, 'splits', v_splits,
      'expected_total_cents', p_amount_cents)));
  v_credit_id := (v_receipt -> 'credit_ids' ->> 0)::uuid;
  IF v_credit_id IS NULL OR jsonb_array_length(v_receipt -> 'credit_ids') <> 1 THEN
    RAISE EXCEPTION 'ORDER_PAYMENT_RECEIPT_INVALID: the receipt was not written as one prepay credit; nothing was saved';
  END IF;

  -- The same check number already on this order, whatever its amount: ask, showing what is there (refused with a token
  -- to confirm; everything above rolls back). A returned or deleted check does not count: that check can be taken
  -- again. Not asked when the receipt writer has just been given its own confirmation for the same number and
  -- amount (it says so on its audit row): one save is never asked about twice, by two rules with two tokens.
  SELECT jsonb_agg(jsonb_build_object('kind', 'check_taken', 'id', m.id, 'payment_date', m.on_date, 'total_cents', m.cents,
                                      'shown_number', m.shown) ORDER BY m.at DESC, m.id),
         sum(m.held)::bigint
    INTO v_same, v_same_held
    -- The numbers the receipt writer's own match reads: a check's as entered and as corrected since, and for what was
    -- left over from a recorded payment, the payment's, with its total (that credit carries neither number nor
    -- method). Shown is the corrected number. A check split into several credits is one check, at its whole amount:
    -- the row its receipt wrote names all of them (r). One part's number finds it, and the bank's
    -- return of any part is the return of the check.
    FROM (SELECT p.id, max(p.cents) AS cents, max(p.shown) FILTER (WHERE p.matches) AS shown, min(p.on_date) AS on_date, min(p.at) AS at, sum(p.held) AS held FROM (
          SELECT COALESCE((r.ids ->> 0)::uuid, pc.id) AS id, COALESCE(a.total_payment_cents, r.cents, pc.original_amount_cents) AS cents,
                 COALESCE(NULLIF(pc.reference_number, ''), NULLIF(a.check_number, ''), NULLIF(a.reference_number, ''), pc.source_reference) AS shown,
                 min(e.entry_date) AS on_date, min(e.created_at) AS at, public._order_deposit_held_cents(p_order_id, pc.id) AS held,
                 public._normalize_check_ref_20261213(v_reference) IN (
                   public._normalize_check_ref_20261213(pc.reference_number), public._normalize_check_ref_20261213(pc.source_reference),
                   public._normalize_check_ref_20261213(a.check_number), public._normalize_check_ref_20261213(a.reference_number)) AS matches
            FROM public.order_deposit_entries e
            JOIN public.prepay_credits pc ON pc.id = e.prepay_credit_id
            LEFT JOIN public.allocation_sets a ON a.id = pc.allocation_set_id
            LEFT JOIN LATERAL (
              SELECT f.new_values -> 'credit_ids' AS ids,
                     (SELECT sum(s.original_amount_cents)::bigint FROM public.prepay_credits s
                       WHERE s.customer_id = v_customer AND f.new_values -> 'credit_ids' ? s.id::text) AS cents
                FROM public.financial_audit_log f
               WHERE f.operation_type = 'prepay_credit_created' AND f.entity_type = 'prepay_credit' AND f.entity_id = v_customer
                 AND f.new_values -> 'credit_ids' ? pc.id::text
               ORDER BY f.id LIMIT 1) r ON true
           WHERE e.order_id = p_order_id AND e.kind = 'hold'
             AND COALESCE(pc.payment_method, a.payment_method) = 'check' AND pc.original_amount_cents > 0
             AND NOT EXISTS (SELECT 1 FROM public.money_reversals mr
                              WHERE mr.kind = 'returned_check'
                                AND (mr.prepay_credit_id = pc.id OR r.ids ? mr.prepay_credit_id::text
                                     OR mr.allocation_set_id = pc.allocation_set_id))
           GROUP BY pc.id, a.id, r.ids, r.cents) p GROUP BY p.id HAVING bool_or(p.matches)) m;
  IF v_same IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.financial_audit_log f
        WHERE f.operation_type = 'prepay_credit_created' AND f.entity_type = 'prepay_credit' AND f.entity_id = v_customer
          AND f.new_values -> 'credit_ids' ? v_credit_id::text AND f.new_values -> 'duplicate_check_override' = 'true'::jsonb) THEN
    v_token := public._replay_fingerprint_20261015(jsonb_build_array(v_fingerprint, p_idempotency_key, v_same));
    IF p_confirm_duplicate_token IS DISTINCT FROM v_token THEN
      RAISE EXCEPTION 'ORDER_DEPOSIT_DUPLICATE: Check % is already on this order: %. $% is held from it now. If this really is a second check, confirm it.',
        v_same -> 0 ->> 'shown_number',
        (SELECT string_agg('$' || to_char((x.e ->> 'total_cents')::bigint / 100.0, 'FM999,999,999,990.00') || ' on '
                           || to_char((x.e ->> 'payment_date')::date, 'MM/DD/YYYY'), ', ' ORDER BY x.i)
           FROM jsonb_array_elements(v_same) WITH ORDINALITY AS x(e, i)),
        to_char(v_same_held / 100.0, 'FM999,999,999,990.00')
        USING ERRCODE = 'P0001',
              DETAIL = jsonb_build_object(
                'kind', 'check_taken', 'payment_date', v_same -> 0 -> 'payment_date', 'match_count', jsonb_array_length(v_same),
                'matches', (SELECT jsonb_agg(t.e - 'id' ORDER BY t.i)
                              FROM (SELECT e, i FROM jsonb_array_elements(v_same) WITH ORDINALITY AS q(e, i) ORDER BY i LIMIT 5) t),
                'match_token', v_token)::text;
    END IF;
  END IF;

  -- Hold at most what the order can still hold (the summary's balance: the smaller of its two readings of what is
  -- still to collect for the order from its customer, less what is held); the rest of the check stays free prepay. Read
  -- after the receipt: it has just written the customer row, and Record Payment (the receipt lock, taken above)
  -- and Apply Prepay (that same customer row) either committed before this line and are counted, or wait for this
  -- payment to commit. So do not reuse v_summary here to save a read: an invoice posted, and paid from prepay,
  -- after the lock above and before the receipt would be missed. The clerk's note is kept on the hold; a check that holds nothing keeps only the receipt's
  -- own note (the receipt writer takes none).
  v_hold := LEAST(p_amount_cents, (public._order_deposit_summary(p_order_id) ->> 'balance_cents')::bigint);
  IF v_hold > 0 THEN
    INSERT INTO public.order_deposit_entries (customer_id, order_id, prepay_credit_id, kind, reason, amount_cents,
                                              entry_date, created_by, note)
    VALUES (v_customer, p_order_id, v_credit_id, 'hold', 'check_taken', v_hold, v_today, v_actor, v_notes);
  END IF;

  -- Of this check: what is held for the order, and the rest, which is the customer's free prepay.
  v_result := jsonb_build_object(
    'receipt_credit_id', v_credit_id, 'held_cents', v_hold, 'extra_to_prepay_cents', p_amount_cents - v_hold,
    'order_summary', public._order_deposit_summary(p_order_id));
  PERFORM public.save_idempotency(p_idempotency_key, 'take_order_payment', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'take_order_payment', v_fingerprint);
  RETURN v_result;
END;
$function$;
ALTER FUNCTION public.take_order_payment(uuid, bigint, text, text, date, text, uuid, text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.take_order_payment(uuid, bigint, text, text, date, text, uuid, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.take_order_payment(uuid, bigint, text, text, date, text, uuid, text, text, uuid) TO authenticated, service_role;

-- 7. Use prepay the customer already has on an order -----------------------------------------------------------------
CREATE FUNCTION public.move_prepay_to_order(
  p_order_id uuid,
  p_amount_cents bigint,
  p_performed_by uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_confirm_duplicate_token text DEFAULT NULL,
  p_shown_customer_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor       uuid := auth.uid();
  v_today       date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_fingerprint text;
  v_replay      jsonb;
  v_customer    uuid;
  v_order       record;
  v_credit      record;
  v_ids         uuid[] := ARRAY[]::uuid[];
  v_free        bigint[] := ARRAY[]::bigint[];
  v_free_total  bigint := 0;
  v_one         bigint;
  v_summary     jsonb;
  v_needs       bigint;
  v_locked      uuid[];
  v_left        bigint;
  v_take        bigint;
  v_i           integer;
  v_result      jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  PERFORM 1 FROM public.profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'office') FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: only an active admin or Office user can use prepay on an order' USING ERRCODE = '42501';
  END IF;
  IF p_idempotency_key IS NULL OR p_idempotency_key !~ '\S' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: move_prepay_to_order requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;

  -- The confirm token is not part of the request: the same save confirmed is the same request.
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'order_id', p_order_id, 'amount_cents', p_amount_cents));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'move_prepay_to_order', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
    RETURN v_replay -> 'result';
  END IF;

  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: the amount must be more than $0.00';
  END IF;
  SELECT o.customer_id INTO v_customer FROM public.orders o WHERE o.id = p_order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ORDER_NOT_FOUND: %', p_order_id; END IF;

  -- The same lock order as take_order_payment; then every credit of the customer in id order (the refund's order).
  PERFORM public.check_period_open(v_today);
  PERFORM pg_advisory_xact_lock(hashtextextended('crx.receipt_customer:' || v_customer::text, 0));
  SELECT o.id, o.order_number, o.customer_id, o.status, o.deleted_at, o.total_price
    INTO v_order FROM public.orders o WHERE o.id = p_order_id FOR UPDATE;
  IF v_order.customer_id IS DISTINCT FROM v_customer OR v_order.customer_id IS DISTINCT FROM p_shown_customer_id THEN
    RAISE EXCEPTION 'ORDER_CHANGED: the order''s customer changed while this was saving. Reload the order and try again.';
  END IF;
  -- Every credit of the customer, then the order's posted invoices, before anything is read from them (as
  -- take_order_payment).
  SELECT array_agg(l.id) INTO v_locked
    FROM (SELECT pc.id FROM public.prepay_credits pc WHERE pc.customer_id = v_customer ORDER BY pc.id FOR UPDATE) l;
  PERFORM 1 FROM public.invoices i
   WHERE i.order_id = p_order_id AND i.status IN ('posted', 'overdue')
   ORDER BY i.id
   FOR UPDATE;
  -- Last, the customer: their standing discount is part of what the order can hold, so no change of it may pass while
  -- this is being saved. It never waits for that row: reopening a paid invoice (a credit memo taken off) locks the customer first
  -- and then rows held here, and two that wait for each other are a deadlock. So a customer being saved by someone
  -- else refuses this move, and nothing after this line waits for another transaction either.
  -- (take_order_payment needs no such line: its receipt writes the customer's row
  -- before the limit is read.)
  BEGIN
    PERFORM 1 FROM public.customers c WHERE c.id = v_customer FOR SHARE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'ORDER_DEPOSIT_CUSTOMER_BUSY: someone else is saving this customer at the same moment. Nothing was saved. Try again.';
  END;
  -- Open for a payment: not cancelled, voided or deleted, and not closed (delivered and invoiced in full,
  -- also when Cancel Remaining dropped the rest). Money for a posted invoice of a closed order is recorded on the
  -- invoice.
  v_summary := public._order_deposit_summary(p_order_id);
  IF (v_summary ->> 'order_open')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'ORDER_NOT_OPEN: order % is % and cannot take a payment', v_order.order_number, v_summary ->> 'order_state';
  END IF;

  -- Free on each credit = its balance less what any order holds of it. Oldest credit first. Only the credits locked
  -- above: one that arrived since is not, and the hold's insert would wait for whoever is using it.
  FOR v_credit IN
    SELECT pc.id, pc.balance_cents FROM public.prepay_credits pc
     WHERE pc.id = ANY (v_locked) AND pc.balance_cents > 0
     ORDER BY pc.created_at, pc.id
  LOOP
    SELECT GREATEST(0, v_credit.balance_cents - COALESCE(sum(public._order_deposit_held_cents(x.oid, v_credit.id)), 0))
      INTO v_one
      FROM (SELECT DISTINCT e.order_id AS oid FROM public.order_deposit_entries e
             WHERE e.prepay_credit_id = v_credit.id) x;
    IF v_one > 0 THEN
      v_ids := v_ids || v_credit.id;
      v_free := v_free || v_one;
      v_free_total := v_free_total + v_one;
    END IF;
  END LOOP;
  IF p_amount_cents > v_free_total THEN
    RAISE EXCEPTION 'PREPAY_NOT_ENOUGH: this customer has $% of prepay free to use; $% was asked for',
      to_char(v_free_total / 100.0, 'FM999,999,999,990.00'), to_char(p_amount_cents / 100.0, 'FM999,999,999,990.00');
  END IF;
  -- The most that can be moved is what the order can still hold: the same figure the summary shows and
  -- take_order_payment holds up to (the summary's balance).
  v_needs := (public._order_deposit_summary(p_order_id) ->> 'balance_cents')::bigint;
  IF p_amount_cents > v_needs THEN
    RAISE EXCEPTION 'ORDER_ALREADY_PAID: order % needs only $% more; $% was asked for', v_order.order_number,
      to_char(v_needs / 100.0, 'FM999,999,999,990.00'), to_char(p_amount_cents / 100.0, 'FM999,999,999,990.00');
  END IF;
  -- Last, when the move would otherwise be written: the same move made twice needs the confirm token.
  PERFORM public._order_deposit_refuse_repeat('prepay_moved', p_order_id, NULL, p_amount_cents, v_fingerprint,
                                              p_idempotency_key, p_confirm_duplicate_token);

  v_left := p_amount_cents;
  FOR v_i IN 1 .. cardinality(v_ids) LOOP
    EXIT WHEN v_left = 0;
    v_take := LEAST(v_free[v_i], v_left);
    INSERT INTO public.order_deposit_entries (customer_id, order_id, prepay_credit_id, kind, reason, amount_cents,
                                              entry_date, created_by)
    VALUES (v_customer, p_order_id, v_ids[v_i], 'hold', 'prepay_moved', v_take, v_today, v_actor);
    v_left := v_left - v_take;
  END LOOP;

  v_result := jsonb_build_object('moved_cents', p_amount_cents, 'order_summary', public._order_deposit_summary(p_order_id));
  PERFORM public.save_idempotency(p_idempotency_key, 'move_prepay_to_order', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'move_prepay_to_order', v_fingerprint);
  RETURN v_result;
END;
$function$;
ALTER FUNCTION public.move_prepay_to_order(uuid, bigint, uuid, text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.move_prepay_to_order(uuid, bigint, uuid, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.move_prepay_to_order(uuid, bigint, uuid, text, text, uuid) TO authenticated, service_role;

-- 7b. Take a hold off ------------------------------------------------------------------------------------------------
-- The money is the customer's free prepay again; the receipt and the credit do not change. This is how held money
-- gets to an invoice (release it, then apply prepay on the Prepay screens), how a check taken on the wrong order or
-- for a wrong amount is corrected (release it, delete it, take it again), and how the hold of a closed or
-- cancelled order is given back: it is allowed whatever the order's state.
-- Who may: an active admin or Office user, held to commit, as take and move. Each release is one ledger row with
-- who and why, and one financial_audit_log row.
CREATE FUNCTION public.release_order_deposit(
  p_order_id uuid,
  p_prepay_credit_id uuid,
  p_amount_cents bigint,
  p_note text,
  p_performed_by uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_confirm_duplicate_token text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor       uuid := auth.uid();
  v_today       date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_fingerprint text;
  v_replay      jsonb;
  v_customer    uuid;
  v_order       record;
  v_held        bigint;
  v_result      jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  -- Held to commit: every lock below can wait, and a user demoted or deactivated meanwhile must not finish.
  PERFORM 1 FROM public.profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'office') FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  IF p_idempotency_key IS NULL OR p_idempotency_key !~ '\S' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: release_order_deposit requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;

  -- The confirm token is not part of the request: the same save confirmed is the same request.
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'order_id', p_order_id, 'prepay_credit_id', p_prepay_credit_id,
    'amount_cents', p_amount_cents, 'note', p_note));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'release_order_deposit', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
    RETURN v_replay -> 'result';
  END IF;

  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: the amount must be more than $0.00';
  END IF;
  IF p_note IS NULL OR p_note !~ '\S' THEN
    RAISE EXCEPTION 'NOTE_REQUIRED: say why this payment is being released from the order';
  END IF;
  SELECT o.customer_id INTO v_customer FROM public.orders o WHERE o.id = p_order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ORDER_NOT_FOUND: %', p_order_id; END IF;

  -- The same lock order as move_prepay_to_order.
  PERFORM public.check_period_open(v_today);
  PERFORM pg_advisory_xact_lock(hashtextextended('crx.receipt_customer:' || v_customer::text, 0));
  SELECT o.id, o.order_number, o.customer_id INTO v_order FROM public.orders o WHERE o.id = p_order_id FOR UPDATE;
  IF v_order.customer_id IS DISTINCT FROM v_customer THEN
    RAISE EXCEPTION 'ORDER_CHANGED: the order''s customer changed while this was saving. Reload the order and try again.';
  END IF;
  PERFORM 1 FROM public.prepay_credits pc WHERE pc.customer_id = v_customer ORDER BY pc.id FOR UPDATE;

  v_held := public._order_deposit_held_cents(p_order_id, p_prepay_credit_id);
  IF p_amount_cents > v_held THEN
    RAISE EXCEPTION 'RELEASE_MORE_THAN_HELD: $% of this payment is held for order %; $% was asked for',
      to_char(v_held / 100.0, 'FM999,999,999,990.00'), v_order.order_number,
      to_char(p_amount_cents / 100.0, 'FM999,999,999,990.00');
  END IF;
  -- Last, when the release would otherwise be written: the same release made twice needs the confirm token.
  PERFORM public._order_deposit_refuse_repeat('staff_released', p_order_id, p_prepay_credit_id, p_amount_cents, v_fingerprint,
                                              p_idempotency_key, p_confirm_duplicate_token);
  -- The ledger writes the audit row with it (_order_deposit_entry_before_insert, e).
  INSERT INTO public.order_deposit_entries (customer_id, order_id, prepay_credit_id, kind, reason, amount_cents,
                                            entry_date, created_by, note)
  VALUES (v_customer, p_order_id, p_prepay_credit_id, 'release', 'staff_released', p_amount_cents, v_today, v_actor,
          btrim(p_note));

  v_result := jsonb_build_object('released_cents', p_amount_cents, 'order_summary', public._order_deposit_summary(p_order_id));
  PERFORM public.save_idempotency(p_idempotency_key, 'release_order_deposit', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'release_order_deposit', v_fingerprint);
  RETURN v_result;
END;
$function$;
ALTER FUNCTION public.release_order_deposit(uuid, uuid, bigint, text, uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.release_order_deposit(uuid, uuid, bigint, text, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_order_deposit(uuid, uuid, bigint, text, uuid, text, text) TO authenticated, service_role;
COMMENT ON FUNCTION public.release_order_deposit(uuid, uuid, bigint, text, uuid, text, text) IS
  'Takes a hold off an order: the money is the customer''s free prepay again, to apply by hand or leave. Admin or Office. A note is required. Refused past what is held. Replay-safe (key required); the same release twice within 7 days needs the confirm token.';

-- 8. A returned check on a held credit releases the hold by what is no longer there ------------------------------------
-- A hold ends without a person only when the money itself is gone and nobody chose it: the bank returned the
-- check (here), or the payment that left the prepay was voided (8b). A refund is a choice. It writes the same
-- reversal lines, and nothing is released for it here: it lowers the credit's balance, so it meets the rule of
-- section 4 like every other spend and is refused while that money is held, whichever credit the refund drew on.
-- Once per INSERT statement on money_reversal_lines, after trg_recompute_prepay_credits_m9 (trigger names fire in
-- alphabetical order) has set each credit's new balance. Dated today, like the reversal itself, so a closed month
-- never changes. A returned check takes the whole credit, so every order's hold on it is released; were only
-- part of it gone, the newest hold would give way first.
CREATE FUNCTION public._order_deposit_release_on_reversal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_today  date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_credit record;
  v_order  record;
  v_short  bigint;
  v_take   bigint;
BEGIN
  FOR v_credit IN
    SELECT pc.id, pc.customer_id, pc.balance_cents
      FROM (SELECT DISTINCT n.prepay_credit_id AS id
              FROM odep_new_reversal_lines n
              JOIN public.money_reversals r ON r.id = n.reversal_id
             WHERE n.prepay_credit_id IS NOT NULL AND r.kind = 'returned_check'
               AND EXISTS (SELECT 1 FROM public.order_deposit_entries e WHERE e.prepay_credit_id = n.prepay_credit_id)) t
      JOIN public.prepay_credits pc ON pc.id = t.id
     ORDER BY pc.id
     FOR UPDATE OF pc
  LOOP
    SELECT COALESCE(sum(public._order_deposit_held_cents(x.oid, v_credit.id)), 0) - v_credit.balance_cents INTO v_short
      FROM (SELECT DISTINCT e.order_id AS oid FROM public.order_deposit_entries e
             WHERE e.prepay_credit_id = v_credit.id) x;
    FOR v_order IN
      SELECT h.oid, h.cents
        FROM (SELECT x.oid, x.newest, public._order_deposit_held_cents(x.oid, v_credit.id) AS cents
                FROM (SELECT e.order_id AS oid, max(e.created_at) FILTER (WHERE e.kind = 'hold') AS newest
                        FROM public.order_deposit_entries e
                       WHERE e.prepay_credit_id = v_credit.id
                       GROUP BY e.order_id) x) h
       WHERE h.cents > 0
       ORDER BY h.newest DESC, h.oid
    LOOP
      EXIT WHEN v_short <= 0;
      v_take := LEAST(v_order.cents, v_short);
      INSERT INTO public.order_deposit_entries (customer_id, order_id, prepay_credit_id, kind, reason, amount_cents,
                                                entry_date, created_by)
      VALUES (v_credit.customer_id, v_order.oid, v_credit.id, 'release', 'check_returned', v_take, v_today, auth.uid());
      v_short := v_short - v_take;
    END LOOP;
  END LOOP;
  RETURN NULL;
END;
$function$;
ALTER FUNCTION public._order_deposit_release_on_reversal() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_deposit_release_on_reversal() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_order_deposit_release_on_reversal AFTER INSERT ON public.money_reversal_lines
  REFERENCING NEW TABLE AS odep_new_reversal_lines
  FOR EACH STATEMENT EXECUTE FUNCTION public._order_deposit_release_on_reversal();

-- 8b. A voided payment releases what was held on the prepay it left --------------------------------------------------
-- void_payment (_void_payment_replay_impl_20261015) takes back the prepay credit the payment left: it deletes that
-- credit's applications, sets the credit to $0.00, and then marks the payment not active. That last write is the
-- signal: nothing else sets allocation_sets.is_active to false, and no app role can write the table. By then the
-- credit is empty, so everything any order holds on it is released here (payment_voided).
-- A balance change of any other kind (an apply elsewhere, an edit, a deleted check) is still refused while held.
CREATE FUNCTION public._order_deposit_release_on_payment_void()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_row   record;
BEGIN
  FOR v_row IN
    SELECT pc.id AS credit_id, pc.customer_id, x.oid, public._order_deposit_held_cents(x.oid, pc.id) AS cents
      FROM public.prepay_credits pc
      JOIN (SELECT DISTINCT e.prepay_credit_id, e.order_id AS oid FROM public.order_deposit_entries e) x
        ON x.prepay_credit_id = pc.id
     WHERE pc.allocation_set_id = NEW.id AND pc.source_type = 'overpayment'
     ORDER BY pc.id, x.oid
  LOOP
    IF v_row.cents > 0 THEN
      INSERT INTO public.order_deposit_entries (customer_id, order_id, prepay_credit_id, kind, reason, amount_cents,
                                                entry_date, created_by)
      VALUES (v_row.customer_id, v_row.oid, v_row.credit_id, 'release', 'payment_voided', v_row.cents, v_today, auth.uid());
    END IF;
  END LOOP;
  RETURN NULL;
END;
$function$;
ALTER FUNCTION public._order_deposit_release_on_payment_void() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_deposit_release_on_payment_void() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_order_deposit_release_on_payment_void AFTER UPDATE OF is_active ON public.allocation_sets
  FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active)
  EXECUTE FUNCTION public._order_deposit_release_on_payment_void();

-- 9. An order with deposit history keeps its customer ----------------------------------------------------------------
-- The entries of an order name the customer whose prepay was held. If the order then moved to another customer,
-- a release could no longer be written (the entry check above refuses a credit that is not the order's customer's)
-- and the summary, which is read by the order's customer, would show the first customer's payments to people who
-- may read only the second. So the customer of an order with ANY entry cannot change, held or fully released: the
-- history stays with its customer. Release what is held and make a new order instead. Fires only when the value
-- really changes. Named zz_ so it runs after every other BEFORE trigger on orders and judges the final value.
-- An update waits for the order row first, and every hold takes that row (the ledger's insert trigger, (b)), so
-- a hold being written is committed and seen here, or this change is committed first and the hold is refused
-- (ORDER_CHANGED by take and move, ORDER_DEPOSIT_CUSTOMER_MISMATCH by the ledger itself).
-- That is true only of a READ COMMITTED transaction. A REPEATABLE READ or SERIALIZABLE one keeps the view it
-- started with and cannot see a hold committed since; it cannot know whether the order has deposits. So outside
-- READ COMMITTED every change of an order's customer is refused, with deposits or without. No app call and no
-- database function changes an order's customer at all; an admin's own edit runs READ COMMITTED.
CREATE FUNCTION public._order_deposit_keep_customer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF NEW.customer_id IS NOT DISTINCT FROM OLD.customer_id THEN
    RETURN NEW;
  END IF;
  IF current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'ORDER_DEPOSIT_NEEDS_READ_COMMITTED: nothing was saved. An order''s customer is changed only in a READ COMMITTED transaction (this one is %).',
      current_setting('transaction_isolation') USING ERRCODE = 'serialization_failure';
  END IF;
  IF EXISTS (SELECT 1 FROM public.order_deposit_entries e WHERE e.order_id = OLD.id) THEN
    RAISE EXCEPTION 'ORDER_HAS_DEPOSITS: This order has payments recorded for its customer. Its customer cannot be changed. Release what is held, then make a new order for the other customer.';
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._order_deposit_keep_customer() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_deposit_keep_customer() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_order_deposit_keep_customer BEFORE UPDATE OF customer_id ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public._order_deposit_keep_customer();

DO $postflight$
DECLARE
  v_bad text;
BEGIN
  -- Every function: owned by postgres, SECURITY DEFINER, the pinned search_path, and exactly its grants.
  SELECT string_agg(e.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public.take_order_payment(uuid,bigint,text,text,date,text,uuid,text,text,uuid)', true),
      ('public.move_prepay_to_order(uuid,bigint,uuid,text,text,uuid)', true),
      ('public.release_order_deposit(uuid,uuid,bigint,text,uuid,text,text)', true),
      ('public.get_order_deposit_summary(uuid)', true),
      ('public.get_order_deposits_held(uuid,date)', true),
      ('public._order_deposit_held_cents(uuid,uuid,date)', false),
      ('public._order_deposit_summary(uuid)', false),
      ('public._order_deposit_may_read(uuid)', false),
      ('public._order_deposit_invariant()', false),
      ('public._order_deposit_entries_append_only()', false),
      ('public._order_deposit_entry_before_insert()', false),
      ('public._order_deposit_release_on_reversal()', false),
      ('public._order_deposit_release_on_payment_void()', false),
      ('public._order_deposits_held(uuid,date)', false),
      ('public._order_deposit_order_state(uuid)', false),
      ('public._order_deposit_line_own_cents(uuid,bigint)', false),
      ('public._order_deposit_goods_to_bill_cents(uuid)', false),
      ('public._order_deposit_refuse_repeat(text,uuid,uuid,bigint,text,text,text)', false),
      ('public._order_deposit_keep_customer()', false)
    ) AS e(sig, api)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(e.sig)
   WHERE p.oid IS NULL
      OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
      OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                 FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
         IS DISTINCT FROM CASE WHEN e.api THEN ARRAY['authenticated', 'postgres', 'service_role'] ELSE ARRAY['postgres'] END;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_POSTFLIGHT: owner, SECURITY DEFINER, search_path or grants wrong for: %', v_bad;
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
       AND (proname LIKE '\_order\_deposit\_%'
            OR proname IN ('take_order_payment', 'move_prepay_to_order', 'release_order_deposit',
                           'get_order_deposit_summary', 'get_order_deposits_held', '_order_deposits_held'))) <> 19 THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_POSTFLIGHT: wrong function set (an overload or a stray function)';
  END IF;
  -- The reads the statements call are plain reads.
  IF EXISTS (SELECT 1 FROM pg_proc p
              WHERE p.oid IN ('public._order_deposit_held_cents(uuid,uuid,date)'::regprocedure,
                              'public._order_deposits_held(uuid,date)'::regprocedure,
                              'public.get_order_deposits_held(uuid,date)'::regprocedure)
                AND (p.provolatile <> 's' OR p.prosrc ~* '\mFOR\s+(UPDATE|SHARE|NO\s+KEY|KEY\s+SHARE)\M'
                     OR p.prosrc ~* 'advisory' OR p.prosrc ~* '\m(INSERT|UPDATE|DELETE)\M')) THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_POSTFLIGHT: a held read is not a plain STABLE read';
  END IF;
  -- Held is the ledger alone: the rule reads no invoice, payment, application or reversal.
  IF (SELECT p.prosrc ~* 'invoice|payment|prepay_applications|prepay_credits|allocation|reversal'
        FROM pg_proc p WHERE p.oid = 'public._order_deposit_held_cents(uuid,uuid,date)'::regprocedure) THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_POSTFLIGHT: the held rule reads something other than the ledger';
  END IF;
  -- Nothing here acts on an invoice, an order or a return: no trigger of this file on those tables, but the one
  -- that keeps an order's customer (it only refuses).
  IF EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
              WHERE NOT t.tgisinternal AND p.proname LIKE '\_order\_deposit\_%'
                AND p.proname <> '_order_deposit_keep_customer'
                AND t.tgrelid IN ('public.invoices'::regclass, 'public.orders'::regclass, 'public.returns'::regclass)) THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_POSTFLIGHT: a deposit trigger other than the customer guard is on invoices, orders or returns';
  END IF;
  -- The table: owner, row security, one policy, and no privilege for any API role.
  IF NOT EXISTS (SELECT 1 FROM pg_class c
                  WHERE c.oid = 'public.order_deposit_entries'::regclass AND c.relowner = 'postgres'::regrole
                    AND c.relrowsecurity)
     OR (SELECT array_agg(policyname || '|' || cmd || '|' || roles::text || '|' || qual ORDER BY policyname)
           FROM pg_policies WHERE schemaname = 'public' AND tablename = 'order_deposit_entries')
        IS DISTINCT FROM ARRAY['order_deposit_entries_select|SELECT|{authenticated}|( SELECT is_billing_staff() AS is_billing_staff)']
     OR EXISTS (SELECT 1 FROM information_schema.role_table_grants g
                 WHERE g.table_schema = 'public' AND g.table_name = 'order_deposit_entries'
                   AND g.grantee IN ('PUBLIC', 'anon', 'authenticated', 'service_role', 'metabase_ro')) THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_POSTFLIGHT: order_deposit_entries owner, row security, policy or grants are not as written';
  END IF;
  -- The triggers: each one present, enabled, on its table, running its function, deferred where it must be.
  SELECT string_agg(e.tbl || '.' || e.name, ', ') INTO v_bad
    FROM (VALUES
      ('public.order_deposit_entries', 'order_deposit_entries_append_only', 'public._order_deposit_entries_append_only()', false),
      ('public.order_deposit_entries', 'order_deposit_entries_truncate_refused', 'public._order_deposit_entries_append_only()', false),
      ('public.order_deposit_entries', 'order_deposit_entry_before_insert', 'public._order_deposit_entry_before_insert()', false),
      ('public.order_deposit_entries', 'zz_order_deposit_invariant', 'public._order_deposit_invariant()', true),
      ('public.prepay_credits', 'zz_order_deposit_invariant', 'public._order_deposit_invariant()', true),
      ('public.money_reversal_lines', 'zz_order_deposit_release_on_reversal', 'public._order_deposit_release_on_reversal()', false),
      ('public.allocation_sets', 'zz_order_deposit_release_on_payment_void', 'public._order_deposit_release_on_payment_void()', false),
      ('public.orders', 'zz_order_deposit_keep_customer', 'public._order_deposit_keep_customer()', false)
    ) AS e(tbl, name, fn, deferred)
   WHERE NOT EXISTS (SELECT 1 FROM pg_trigger t
                      WHERE t.tgrelid = e.tbl::regclass AND t.tgname = e.name AND NOT t.tgisinternal
                        AND t.tgenabled = 'O' AND t.tgfoid = e.fn::regprocedure
                        AND t.tgdeferrable = e.deferred AND t.tginitdeferred = e.deferred);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_POSTFLIGHT: trigger missing or not as written: %', v_bad;
  END IF;
  -- The returned-check release must fire after the balance recompute on the same statement.
  IF NOT ('zz_order_deposit_release_on_reversal' > 'trg_recompute_prepay_credits_m9') THEN
    RAISE EXCEPTION 'ORDER_DEPOSITS_POSTFLIGHT: the release trigger would fire before the balance recompute';
  END IF;
END
$postflight$;
