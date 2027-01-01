-- Rollback of 20270508150000_commission_follows_credited_returns.sql (its own reviewed migration when needed; proven by
-- scripts/smoke/prove-commission-follows-credited-returns-real-schema.mjs). Run as ONE transaction, at a quiet time.
-- Puts back the settle and the report as they were (20270308140000, 20270206110000), puts every pending row a return
-- reduced back to its amount before returns, then drops the new triggers and helpers, the take-back ledger and
-- commissions.returned_cents. Paid or batched rows keep their amount, as on apply.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE commission_follows_credited_returns_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

-- The month locks first, as a close takes them, so the two can never wait for each other (as the apply).
SELECT public._lock_accounting_months(ARRAY(
  SELECT g.m::date FROM generate_series(date_trunc('month', now() AT TIME ZONE 'America/Chicago') - interval '36 months',
                                        date_trunc('month', now() AT TIME ZONE 'America/Chicago') + interval '12 months', interval '1 month') AS g(m)), false);
-- The apply's own lock order, each table once at the strongest level used below (dropping a trigger needs the strongest).
LOCK TABLE public.accounting_periods IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.invoices, public.invoice_items IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.orders IN ACCESS EXCLUSIVE MODE;  -- its delete guard trigger goes too
LOCK TABLE public.commissions IN ACCESS EXCLUSIVE MODE;

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  IF to_regclass('pg_temp.commission_follows_credited_returns_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_REVERSE_NOT_IN_TRANSACTION: run this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.commission_follows_credited_returns_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_REVERSE_NOT_IN_TRANSACTION: run this file as one transaction';
  END IF;
  IF to_regprocedure('public._order_returned_cents_20270420(uuid)') IS NULL
     OR to_regclass('public.commission_return_takebacks') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.commissions'::regclass
                     AND attname = 'returned_cents' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_REVERSE_PREFLIGHT: 20270508150000 is not applied';
  END IF;
  -- The twelve bodies exactly as 20270508150000 wrote them, so this never overwrites a later change.
  IF (SELECT string_agg(md5(replace(prosrc, chr(13), '')), ',' ORDER BY oid::regprocedure::text COLLATE "C") FROM pg_proc
       WHERE oid IN ('public._settle_order_commission_20270306(uuid)'::regprocedure,
                     'public._report_commission_cents_20270203(date,date)'::regprocedure,
                     'public._order_returned_cents_20270420(uuid)'::regprocedure,
                     'public._commission_split_cents_20270420(numeric,uuid[],numeric[],numeric)'::regprocedure,
                     'public._commission_return_ledger_20270420(uuid)'::regprocedure,
                     'public._order_billed_cents_20270420(uuid,date)'::regprocedure,
                     'public._order_billed_booked_cents_20270420(uuid,date,boolean)'::regprocedure,
                     'public._commission_return_takebacks_append_only_20270420()'::regprocedure,
                     'public._credit_settles_source_sales_20270420()'::regprocedure,
                     'public._commission_direct_edit_settles_20270420()'::regprocedure,
                     'public._commission_takeback_refuses_delete_20270420()'::regprocedure,
                     'public._commission_returned_cents_follows_writer_20270420()'::regprocedure))
     IS DISTINCT FROM '3f87d57a82b855736c012d6855966350,c993c7b8b3cd609c64b5e96354ecaa9c,765a291a152c67c3f656584342ad4242,dc5927e832d281b8ff6d10f395e816fb,abae4c9b28481978be520eb3be4a2c4a,99c7519caa2ca4b9b54a81eaffa23d6f,cf94fc353ef4b68debb68a4ad272de91,37a4bb2c25217a70449f5e3077126c3c,9e626d96b931c8b34c4da7aafd0b8a0f,e03159baf562e7165f8c9d22a182642f,dd460299a198450663876573163a3ebf,791eee1490983c9101ef3c3439bac351' THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_REVERSE_PREFLIGHT: a body changed after 20270508150000';
  END IF;
  SELECT string_agg(x.m::text, ', ' ORDER BY x.m) INTO v_bad
    FROM (SELECT ap.period_start AS m
            FROM public.commission_return_takebacks t
            JOIN public.accounting_periods ap ON ap.status = 'closed' AND t.recognized_on BETWEEN ap.period_start AND ap.period_end
           GROUP BY ap.period_start) x;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_REVERSE_CLOSED_MONTH: these closed months have commission take-backs: %', v_bad;
  END IF;
  -- A row paid or batched after a return carries the cents it gave up; dropping them would move the months it was billed
  -- in. Void that payout first. A cancelled or hidden row (only by hand) is never settled again: writing back the amount it had before the return (its amount plus its returned_cents) clears it.
  -- A row tied to an invoice by hand is left alone by the settle, so its cents would be lost: untie it first.
  SELECT string_agg(c.id::text, ', ' ORDER BY c.id) INTO v_bad FROM public.commissions c
              WHERE c.returned_cents <> 0
                AND (c.status <> 'pending' OR c.deleted_at IS NOT NULL OR c.invoice_id IS NOT NULL
                     OR EXISTS (SELECT 1 FROM public.commission_payment_items cpi
                                  JOIN public.commission_payments cp ON cp.id = cpi.commission_payment_id
                                 WHERE cpi.commission_id = c.id AND cp.status <> 'voided'))
                AND NOT EXISTS (SELECT 1 FROM public.commissions r WHERE r.replaces_commission_id = c.id);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_REVERSE_PAID_ROW: these commission rows still carry a return: %. Void the payout of a paid or batched row; set the amount of a cancelled or hidden row to its amount plus its returned_cents, which clears it; take a row tied to an invoice off that invoice', v_bad;
  END IF;
END
$preflight$;

-- The sales to put back, read while the helper still exists.
CREATE TEMP TABLE commission_follows_credited_returns_reverse_sales ON COMMIT DROP AS
SELECT DISTINCT r.order_id FROM public._order_returned_cents_20270420(NULL) r;

DROP TRIGGER invoices_credit_settles_source_sales_20270420 ON public.invoices;
DROP TRIGGER invoice_items_credit_insert_settles_20270420 ON public.invoice_items;
DROP TRIGGER invoice_items_credit_delete_settles_20270420 ON public.invoice_items;
DROP TRIGGER commissions_takeback_refuses_delete_20270420 ON public.commissions;
DROP TRIGGER commissions_direct_insert_settles_20270420 ON public.commissions;
DROP TRIGGER commissions_direct_edit_settles_20270420 ON public.commissions;
DROP TRIGGER commissions_returned_cents_by_settle_only_20270420 ON public.commissions;
DROP TRIGGER orders_takeback_refuses_delete_20270420 ON public.orders;
DROP TRIGGER commissions_returned_cents_follows_writer_20270420 ON public.commissions;
CREATE OR REPLACE FUNCTION public._report_commission_cents_20270203(p_start date, p_end date)
 RETURNS TABLE(earned_cents bigint, paid_count bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Per commission: recognized(d) = its billed part through day d, in whole cents; the period gets
  -- recognized(end) - recognized(start - 1), so consecutive periods add up exactly to the whole range, and a period
  -- is never negative.
  WITH daily AS (
    -- product-line cents on each order's recognized sale invoices (chemical sale, or misc charge, which a draft may
    -- switch to and keep its order lines), per invoice day. Return credits are not counted here (follow-up: KI-184).
    SELECT i.order_id, i.invoice_date, sum(ii.extended_cents)::numeric AS sale_cents
      FROM public.invoices i
      JOIN public.invoice_items ii ON ii.invoice_id = i.id AND ii.charge_type IS NULL AND ii.is_application_fee IS NOT TRUE
                                  AND ii.product_id IS NOT NULL  -- a legacy untyped charge has no product
     WHERE i.order_id IS NOT NULL
       AND i.invoice_type IN ('chemical_sale', 'misc_charge')
       AND i.status IN ('posted', 'overdue', 'paid')
       AND i.deleted_at IS NULL
       AND i.invoice_date <= p_end
     GROUP BY i.order_id, i.invoice_date
  ), cumulative AS (
    SELECT d.order_id, d.invoice_date,
           sum(d.sale_cents) OVER (PARTITION BY d.order_id ORDER BY d.invoice_date) AS cum_sale_cents
      FROM daily d
  ), billed AS (
    -- billed through a day = the highest cumulative billed amount so far, so a later downward adjustment never makes
    -- a period negative and never lets the total pass 100%. The helper keeps it between 0 and the booked total.
    SELECT c.order_id,
           max(c.cum_sale_cents) FILTER (WHERE c.invoice_date < p_start) AS before_cents,
           max(c.cum_sale_cents) AS through_cents
      FROM cumulative c
     GROUP BY c.order_id
  ), parts AS (
    SELECT c.status,
           CASE
             WHEN c.invoice_id IS NOT NULL THEN  -- application commission: all of it once its invoice is recognized
               (SELECT CASE WHEN ci.invoice_date < p_start THEN c.commission_amount * 100 ELSE 0 END FROM public.invoices ci
                 WHERE ci.id = c.invoice_id AND ci.status IN ('posted', 'overdue', 'paid') AND ci.deleted_at IS NULL
                   AND ci.invoice_date <= p_end)
             ELSE public._report_billed_part_cents_20270203(c.commission_amount * 100, b.before_cents, o.booked_cents)
           END AS part_before,
           CASE
             WHEN c.invoice_id IS NOT NULL THEN
               (SELECT c.commission_amount * 100 FROM public.invoices ci
                 WHERE ci.id = c.invoice_id AND ci.status IN ('posted', 'overdue', 'paid') AND ci.deleted_at IS NULL
                   AND ci.invoice_date <= p_end)
             ELSE public._report_billed_part_cents_20270203(c.commission_amount * 100, b.through_cents, o.booked_cents)
           END AS part_through
      FROM public.commissions c
      -- booked total in cents; a non-finite legacy value (NaN and Infinity sort above 1e15) is unusable (NULL)
      LEFT JOIN LATERAL (SELECT CASE WHEN ord.total_price < 1e15 THEN ROUND(ord.total_price * 100) END AS booked_cents
                           FROM public.orders ord WHERE ord.id = c.order_id) o ON true
      LEFT JOIN billed b ON b.order_id = c.order_id
     -- A cancelled commission still counts unless a row replaced it (Fix Delivery re-creates the order's commission),
     -- deleted or not, as before: a deleted middle copy in A -> B -> C must not bring A back.
     WHERE c.deleted_at IS NULL
       AND (c.status <> 'cancelled'
            OR NOT EXISTS (SELECT 1 FROM public.commissions r WHERE r.replaces_commission_id = c.id))
  ), periods AS (
    SELECT p.status, COALESCE(p.part_through, 0) - COALESCE(p.part_before, 0) AS cents
      FROM parts p
  )
  -- paid_count: paid commissions with an amount in this period (the same rows the dollar figure counts)
  -- a missing start or end date is no range: 0, as revenue and cost are
  SELECT COALESCE(sum(x.cents), 0)::bigint, count(*) FILTER (WHERE x.status = 'paid' AND x.cents <> 0)::bigint
    FROM periods x
   WHERE p_start IS NOT NULL AND p_end IS NOT NULL;
$function$;

CREATE OR REPLACE FUNCTION public._settle_order_commission_20270306(p_order_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_profit numeric;
  v_price numeric;
  v_base numeric;
  v_base_cents bigint;
  v_discounted boolean;
  v_whole boolean;
  v_ids uuid[];
  v_pcts numeric[];
  v_new numeric[];
  v_moving uuid[];
  v_locked uuid[] := '{}';
  v_count int;
  v_pool bigint;
BEGIN
  IF p_order_id IS NULL THEN
    RETURN 0;
  END IF;
  -- The sale lock first, waited for (after the invoice row on an invoice update, the house order for invoice writers;
  -- header point 4), then everything is read under it, so two posts of one sale settle one after the other on what the
  -- first committed (Sol posting r2 H1).
  SELECT COALESCE(total_profit, 0), total_price INTO v_profit, v_price FROM orders WHERE id = p_order_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  -- A legacy non-finite profit or booked total can't be settled; leave the sale exactly as it is (Sol posting r3 H3; a
  -- NaN total_price would otherwise skip the part-billed scaling and take the whole discount, r4 MED 7).
  IF NOT (v_profit > -1e15 AND v_profit < 1e15) OR NOT (v_price < 1e15) THEN
    RETURN 0;
  END IF;
  v_base := public._order_commission_base_20270306(p_order_id);
  v_base_cents := round(GREATEST(v_base, 0) * 100)::bigint;
  v_discounted := v_base IS DISTINCT FROM round(v_profit, 2);

  LOOP
    -- The rows this may move: pending, in no live payout batch.
    SELECT array_agg(c.id ORDER BY c.id), array_agg(c.split_percentage ORDER BY c.id)
      INTO v_ids, v_pcts
      FROM commissions c
     WHERE c.order_id = p_order_id AND c.deleted_at IS NULL AND c.status = 'pending'
       AND NOT EXISTS (SELECT 1 FROM commission_payment_items cpi
                         JOIN commission_payments cp ON cp.id = cpi.commission_payment_id
                        WHERE cpi.commission_id = c.id AND cp.status <> 'voided')
       -- No posted discount: only rows this file once moved onto a discount go back to the plain profit; rows it never
       -- moved belong to their writers, whatever base they sit on (Sol posting r3 MED 10).
       AND (v_discounted OR c.discount_settled_at IS NOT NULL);
    IF v_ids IS NULL THEN
      RETURN 0;
    END IF;
    v_whole := NOT EXISTS (SELECT 1 FROM commissions c
                            WHERE c.order_id = p_order_id AND c.deleted_at IS NULL AND c.status <> 'cancelled'
                              AND c.id <> ALL (v_ids));
    IF v_whole THEN
      -- The whole live set is pending: every row exactly its share of the base, the set by largest remainder, so rows
      -- settled one at a time (payouts voided in turn) always add up (Sol posting r1 H1, r2 MED).
      SELECT array_agg((floor(r.raw) + CASE WHEN r.remainder_rank <= r.share - r.floored THEN 1 ELSE 0 END) / 100.0
                       ORDER BY r.id)
        INTO v_new
        FROM (SELECT u.id, u.raw,
                     row_number() OVER (ORDER BY u.raw - floor(u.raw) DESC, u.id) AS remainder_rank,
                     sum(floor(u.raw)) OVER () AS floored,
                     round(sum(u.raw) OVER ()) AS share
                FROM (SELECT x.id, v_base_cents * x.pct / 100 AS raw FROM unnest(v_ids, v_pcts) AS x(id, pct)) u) r;
      SELECT array_agg(c.id ORDER BY c.id) INTO v_moving
        FROM commissions c JOIN unnest(v_ids, v_new) AS r(id, amount) ON r.id = c.id
       WHERE c.order_profit IS DISTINCT FROM v_base OR c.commission_amount IS DISTINCT FROM r.amount
          -- A row already on the discounted base but never marked (a legacy row the backfill finds) is marked now, so
          -- it goes back on an unpost (Sol posting r4 MED 5).
          OR (v_discounted AND c.discount_settled_at IS NULL);
    ELSE
      -- Some rows are paid, batched or left to their writers. Only rows whose stored base differs move (or an unmarked
      -- row on a discount, MED 5 above), so an unchanged base moves no cent.
      SELECT array_agg(c.id ORDER BY c.id) INTO v_moving
        FROM commissions c
       WHERE c.id = ANY (v_ids)
         AND (c.order_profit IS DISTINCT FROM v_base OR (v_discounted AND c.discount_settled_at IS NULL));
      -- When every row that stays (pending ones already on the base included) sits on this same base, the moving rows
      -- share what is left of the set's exact total by largest remainder, never more, so a frozen row on the same base
      -- or a tie with a pending row can't make the set a cent over (Sol posting r3 MED 9, r4 MED 6); otherwise each
      -- moving row is its own share (the edit paths' rule).
      SELECT CASE WHEN bool_and(o.order_profit = v_base)
               THEN round(v_base_cents * (SELECT sum(a.split_percentage) FROM commissions a
                                           WHERE a.order_id = p_order_id AND a.deleted_at IS NULL AND a.status <> 'cancelled') / 100)
                    - round(sum(o.commission_amount) * 100)
             END
        INTO v_pool
        FROM commissions o
       WHERE o.order_id = p_order_id AND o.deleted_at IS NULL AND o.status <> 'cancelled'
         AND o.id <> ALL (COALESCE(v_moving, '{}'));
      IF v_pool IS NOT NULL THEN
        -- Non-moving rows get NULL here and are not written. k = the pool less every moving row's floor. k >= 0: one
        -- cent each to the k largest remainders (never more). k < 0 (staying rows already rounded up): the pool itself
        -- is shared in proportion to the moving rows' shares, by largest remainder, so the moving rows add up to
        -- exactly the pool and none goes below zero; the set never ends above the rule's total (Sol posting r6 H2:
        -- $300.05 at 30/30/40 had written $300.06; a zero clamp on a tiny row still left it a cent over, r7 MED 9).
        SELECT array_agg((floor(r.fair) + CASE WHEN r.remainder_rank <= r.extra THEN 1 ELSE 0 END) / 100.0
                           * CASE WHEN r.id IS NOT NULL THEN 1 END
                         ORDER BY x.id)
          INTO v_new
          FROM unnest(v_ids) AS x(id)
          LEFT JOIN (SELECT f.id, f.fair,
                            row_number() OVER (ORDER BY f.fair - floor(f.fair) DESC, f.id) AS remainder_rank,
                            f.target - sum(floor(f.fair)) OVER () AS extra
                       FROM (SELECT u.id,
                                    CASE WHEN u.k >= 0 THEN u.raw
                                         ELSE COALESCE(u.raw * GREATEST(v_pool, 0) / NULLIF(u.total, 0), 0) END AS fair,
                                    CASE WHEN u.k >= 0 THEN u.floored + LEAST(u.k, u.n) ELSE GREATEST(v_pool, 0) END AS target
                               FROM (SELECT y.id, v_base_cents * y.pct / 100 AS raw,
                                            v_pool - sum(floor(v_base_cents * y.pct / 100)) OVER () AS k,
                                            sum(floor(v_base_cents * y.pct / 100)) OVER () AS floored,
                                            sum(v_base_cents * y.pct / 100) OVER () AS total,
                                            count(*) OVER () AS n
                                       FROM unnest(v_ids, v_pcts) AS y(id, pct) WHERE y.id = ANY (v_moving)) u) f) r
            ON r.id = x.id;
      ELSE
        SELECT array_agg(public.compute_commission_amount(v_base, x.pct) ORDER BY x.id) INTO v_new
          FROM unnest(v_ids, v_pcts) AS x(id, pct);
      END IF;
    END IF;
    IF v_moving IS NULL THEN
      RETURN 0;
    END IF;
    EXIT WHEN v_moving <@ v_locked;
    -- Lock only the rows that move, then decide again: a row a payout took meanwhile drops out, and only locked rows
    -- are written.
    PERFORM 1 FROM commissions WHERE id = ANY (v_moving) AND id <> ALL (v_locked) ORDER BY id FOR UPDATE;
    v_locked := v_locked || ARRAY(SELECT unnest(v_moving) EXCEPT SELECT unnest(v_locked));
  END LOOP;

  UPDATE commissions c
     SET order_profit = v_base, commission_amount = r.amount,
         discount_settled_at = CASE WHEN v_discounted THEN now() END
    FROM unnest(v_ids, v_new) AS r(id, amount)
   WHERE c.id = r.id AND c.id = ANY (v_moving);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END
$function$;

DO $resettle$
DECLARE
  v_order uuid;
  v_moved int := 0;
BEGIN
  -- Every pending row a return moved back to its amount before returns (a row M4 leaves to its writer is never
  -- re-based by M4's settle; the rows it governs it re-bases below anyway). Paid or batched rows keep their amount.
  UPDATE public.commissions c
     SET commission_amount = c.commission_amount + c.returned_cents / 100.0,
         order_profit = CASE WHEN abs(c.commission_amount + c.returned_cents / 100.0
                                      - public.compute_commission_amount(public._order_commission_base_20270306(c.order_id), c.split_percentage)) < 0.05
                          THEN public._order_commission_base_20270306(c.order_id) ELSE c.order_profit END,
         returned_cents = 0
   WHERE (c.returned_cents <> 0 OR c.order_id IN (SELECT order_id FROM pg_temp.commission_follows_credited_returns_reverse_sales))
     AND c.invoice_id IS NULL AND c.status = 'pending' AND c.deleted_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.commission_payment_items cpi
                       JOIN public.commission_payments cp ON cp.id = cpi.commission_payment_id
                      WHERE cpi.commission_id = c.id AND cp.status <> 'voided');
  FOR v_order IN SELECT order_id FROM pg_temp.commission_follows_credited_returns_reverse_sales ORDER BY 1 LOOP
    v_moved := v_moved + public._settle_order_commission_20270306(v_order);
  END LOOP;
  RAISE NOTICE 'COMMISSION_FOLLOWS_RETURNS_REVERSE: % pending commission row(s) put back on the base before returns', v_moved;
END
$resettle$;

DROP FUNCTION public._commission_split_cents_20270420(numeric, uuid[], numeric[], numeric);
DROP FUNCTION public._credit_settles_source_sales_20270420();
DROP FUNCTION public._commission_direct_edit_settles_20270420();
DROP FUNCTION public._commission_takeback_refuses_delete_20270420();
DROP FUNCTION public._commission_returned_cents_follows_writer_20270420();
DROP FUNCTION public._commission_return_ledger_20270420(uuid);
DROP FUNCTION public._order_billed_cents_20270420(uuid, date);
DROP FUNCTION public._order_billed_booked_cents_20270420(uuid, date, boolean);
DROP FUNCTION public._order_returned_cents_20270420(uuid);
DROP TABLE public.commission_return_takebacks;
DROP FUNCTION public._commission_return_takebacks_append_only_20270420();
ALTER TABLE public.commissions DROP COLUMN returned_cents;

DO $postflight$
BEGIN
  IF (SELECT string_agg(md5(replace(prosrc, chr(13), '')), ',' ORDER BY oid::regprocedure::text COLLATE "C") FROM pg_proc
       WHERE oid IN ('public._settle_order_commission_20270306(uuid)'::regprocedure,
                     'public._report_commission_cents_20270203(date,date)'::regprocedure))
     IS DISTINCT FROM 'f5c2e4236728a2748127ebf285efe198,cab4541d7dfad65ba21d183c9795653e'
     OR (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.invoices'::regclass
          AND tgname IN ('invoices_settle_commission_20270306', 'invoices_delete_settle_commission_20270306')
          AND position('credit_memo' IN pg_get_triggerdef(oid)) = 0) <> 2 THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_REVERSE_POSTFLIGHT: a body or trigger is not M4''s';
  END IF;
  RAISE NOTICE 'REVERSE_OK';
END
$postflight$;
