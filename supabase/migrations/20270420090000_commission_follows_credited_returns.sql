-- Written 2026-12-08. STATUS: NOT APPLIED (staging candidate). Apply status is tracked only in
-- docs/reference/migrations.d/20270420090000_commission_follows_credited_returns.md.
-- Re-read the live ledger before applying.
--
-- WHY (Mason, 3 Dec, Thursday audit answers #2: "A credited return reduces the rep's commission (10 ordered, 6 billed,
-- 2 returned → commission on 4). Before M16 payouts."; KI-13 return part, KI-184): a return credit memo changed no
-- commission row, and the profit reports kept the returned sale's commission cost. 100 gal at $10, cost $6, 60/40,
-- 60 billed, 20 returned and credited: the rows stayed $240 / $160 on $400 and the P&L kept earning $240.
--
-- WHAT (plan: vault Plans/2026-12-08 Commission follows credited returns plan; Taha "go commission", 8 Dec; Sol r2
-- decisions, Taha 8 Dec: "H2 invoice price, H3 fix, H7 fix"):
--   1. _order_returned_cents_20270420(sale | NULL for all): per sale and credit-memo date, what each posted return
--      credit takes back, valued at the price of the invoice line it credits, as A2 credits it: the exact posted sale
--      line the credit reverses (A2, invoice_items.return_credit_source_item_id), its product cents per unit × the units
--      credited, and only lines the P&L counts as billed (product line, no fee, on the sale's posted chemical-sale or
--      misc-charge invoice). Billing is earned at the invoice price, so the return is taken back at the same price (Sol r2
--      HIGH 2: 60 billed at $12 on a $10 booking, 20 back: the P&L earns $288 and takes back $96, not $80). A credit's own
--      cents carry tax and discount and are never used (KI-184's Sol findings).
--   2. _settle_order_commission_20270306 (M4's settle; every commission writer and posting trigger ends there):
--      base = M4's base × (1 − returned ÷ booked). 60 of 100 billed at $10, 20 returned: $400 × (1 − 200/1000) = $320
--      → $192 / $128; Cancel Remaining then (booked 60): $240 × (1 − 200/600) = $160. A whole pending set: each row its
--      share of the base before returns less its part of what the returns took off the set (largest remainder, in
--      proportion to each row's own share, so exact and never below zero; Sol r1 MED 8, r2 HIGH 1 and MED 11). Rows it
--      moves carry commissions.returned_cents = what the returns took off the row, and are marked as M4 marks them, so a
--      voided credit puts them back. Paid or batched rows never move (M4).
--   3. commission_return_takebacks: the dated take-back ledger the reports read (Sol r2 HIGH 3; Mason, M7: "The closed
--      month's numbers should never change; the correction lands in the open month"). Each settle brings every counted
--      order commission row of the sale (paid or batched ones too) to its take-back: its row before returns
--      (commission_amount + returned_cents) × returned ÷ booked, in whole cents, and writes any change as a new row dated
--      today (America/Chicago). A credit takes back in its own month; a later Cancel Remaining, discount or void that
--      changes what is taken back lands in the month it happens, never in a closed one.
--   4. Triggers: a return credit memo now settles its sale when its lines are inserted (it is born posted; also the
--      sale its source line is on, Sol r1 MED 11), and when it is voided, deleted or otherwise leaves the posted set
--      (M4's two trigger rules, credit_memo added).
--   5. _report_commission_cents_20270203 (Bottom Line P&L, Monthly Summary, the Close receipt): an order commission
--      earns   billed share × G  −  its take-backs dated in the period,   G = commission_amount + returned_cents (the
--      row before returns). A paid or batched row is taken back too: the reports follow the rule, recovering the money
--      from the rep is M16's (Luna r1 HIGH, Sol r1 HIGH 5).
--   6. Sales that already have a credited return are settled once below, their take-backs written on each credit's own
--      date. The apply stops by name if such a credit is dated in a closed month on a sale with commission (Sol r1
--      HIGH 3, r2 MED 17). It locks the orders table with the invoice tables before it writes, so an order writer
--      already in flight finishes first and none can deadlock the backfill (Sol r2 HIGH 7): apply at a quiet time.
--
-- NOT CHANGED: return, credit and invoice functions; field-job commission (application invoices carry no returns);
-- office-typed credit memos (no source line, not a return); units returned before billing (X9: $0, no memo, so the
-- P&L, which only ever earned billed units, is unchanged); commission payouts (off until M16).
-- KNOWN LIMITS: a row paid or batched before its sale's return keeps its amount (taking it back from a paid rep is
-- M16's; payouts are off until then). The billed share itself still recomputes from today's booked total and base, as
-- it has since 20270206110000: on a sale whose lines have different margins, Cancel Remaining still moves a closed
-- month's billed share (follow-up, known-issues.d 2026-12-08). A legacy credit naming no source line, or a return of
-- units billed on a legacy invoice with no sale on its header, takes nothing back. Lines with different margins are
-- prorated by revenue, as M4 and the P&L already do (Sol r6 H5, accepted). A row an older writer left off its sale's
-- base is moved onto it by a return, as M4 moves it on a discount (Sol r1 HIGH 4). The reports round each row's
-- take-back to the cent, as they round its billed share (Sol r2 MED 12).
--
-- ROLLBACK (its own reviewed migration; scripts/smoke/commission-follows-credited-returns-reverse.sql, proven by the
--   prover): re-create the two triggers and re-emit the three functions pinned below from 20270308140000 and
--   20270206110000, settle every sale with a credited return, drop the three new helpers, the take-back ledger and
--   commissions.returned_cents. It stops by name if a take-back is dated in a closed month.
--
-- ORDERING: after 20270308140000_commission_settles_on_posting and 20270409110000_return_credit_invoice_line.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE commission_follows_credited_returns_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

-- Month closes, then invoice writers (the invoice, its lines), then the sales (the settle's sale lock), then commission
-- rows wait from here, in the writers' own order, so a post or order write in flight finishes first, none starts until
-- this commits (Sol r1 HIGH 6), no month closes between the closed-month check below and the commit (Sol r2 HIGH 4),
-- and the backfill never waits for a sale a writer holds while it holds the commission rows that writer needs next
-- (Sol r2 HIGH 7: EXCLUSIVE, so a writer's row lock on a sale waits too; plain reads go on). Apply at a quiet time:
-- a writer that holds a lock for more than 5 s stops this apply (lock_timeout), with nothing written.
LOCK TABLE public.accounting_periods, public.invoices, public.invoice_items IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.orders IN EXCLUSIVE MODE;
LOCK TABLE public.commissions IN SHARE ROW EXCLUSIVE MODE;

DO $preflight$
DECLARE
  v_bad text;
  v_path text := current_setting('search_path');
BEGIN
  -- Two checks, not one OR: the second can only be planned once the table exists.
  IF to_regclass('pg_temp.commission_follows_credited_returns_tx') IS NULL THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.commission_follows_credited_returns_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF to_regprocedure('public._order_returned_cents_20270420(uuid)') IS NOT NULL
     OR to_regprocedure('public._commission_largest_remainder_20270420(bigint,uuid[],numeric[])') IS NOT NULL
     OR to_regclass('public.commission_return_takebacks') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.commissions'::regclass
                   AND attname = 'returned_cents' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_PREFLIGHT: already applied';
  END IF;
  IF to_regprocedure('public._order_commission_base_20270306(uuid)') IS NULL
     OR to_regclass('public.return_item_sources') IS NULL THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_PREFLIGHT: needs M4 (20270308140000) and A2 (20270409110000)';
  END IF;
  -- The three functions re-emitted below, exactly as staging has them (read 2026-12-08 from a39e58aed's replay).
  SELECT string_agg(f.name, ', ') INTO v_bad
    FROM (VALUES
      ('public._settle_order_commission_20270306(uuid)', 'cab4541d7dfad65ba21d183c9795653e', true,
       ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._invoice_lines_settle_commission_20270306()', 'e7b37ce84c35899aef99ffd030a4f711', true,
       ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._report_commission_cents_20270203(date,date)', 'f5c2e4236728a2748127ebf285efe198', false,
       ARRAY['postgres=X/postgres', 'service_role=X/postgres']::aclitem[])
    ) AS f(name, md5, secdef, acl)
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_proc p
      WHERE p.oid = to_regprocedure(f.name)
        AND md5(replace(p.prosrc, chr(13), '')) = f.md5
        AND p.proowner = 'postgres'::regrole
        AND p.prosecdef = f.secdef
        AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
        AND p.proacl = f.acl);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_PREFLIGHT: drifted: %', v_bad;
  END IF;
  -- M4's three triggers, exactly as 20270308140000 made them (whole definitions, read with every name qualified; the
  -- two invoice triggers are re-created below with credit memos; Sol r1 MED 14).
  PERFORM set_config('search_path', 'pg_catalog', true);
  SELECT string_agg(t.name, ', ') INTO v_bad
    FROM (VALUES ('invoices_settle_commission_20270306', 'public.invoices', '4d821568d31a7b4e040fe3be7702c4be'),
                 ('invoices_delete_settle_commission_20270306', 'public.invoices', 'fa4e7976df277234cfe55394e0427c57'),
                 ('invoice_items_settle_commission_20270306', 'public.invoice_items', '35e82d3192b2eea3ca5b96735f226a4a')
         ) AS t(name, tbl, md5)
   WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger g
                      WHERE g.tgrelid = t.tbl::regclass AND g.tgname = t.name AND NOT g.tgisinternal
                        AND g.tgenabled = 'O' AND md5(pg_catalog.pg_get_triggerdef(g.oid)) = t.md5);
  PERFORM set_config('search_path', v_path, true);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_PREFLIGHT: M4''s triggers are not as 20270308140000 made them: %', v_bad;
  END IF;
  -- A return credit dated in a closed month on a sale with commission would write a take-back into that month (the
  -- backfill dates each on its credit) and leave its close receipt stale (Sol r1 HIGH 3): stop by name, for Taha to
  -- review before the apply. A sale with no order commission row takes nothing back (Sol r2 MED 17).
  SELECT string_agg(DISTINCT ci.invoice_number || ' (' || ci.invoice_date || ')', ', ') INTO v_bad
    FROM public.invoices ci
    JOIN public.invoice_items cl ON cl.invoice_id = ci.id AND cl.return_credit_source_item_id IS NOT NULL
    JOIN public.invoice_items s ON s.id = cl.return_credit_source_item_id
    JOIN public.invoices si ON si.id = s.invoice_id
    JOIN public.accounting_periods ap ON ap.status = 'closed' AND ci.invoice_date BETWEEN ap.period_start AND ap.period_end
   WHERE ci.invoice_type = 'credit_memo' AND ci.status IN ('posted', 'overdue', 'paid') AND ci.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM public.commissions c WHERE c.order_id = si.order_id AND c.invoice_id IS NULL
                   AND c.deleted_at IS NULL);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_CLOSED_MONTH: these return credits are dated in a closed month: %', v_bad;
  END IF;
END
$preflight$;


-- 1. What each credited return takes back ------------------------------------------------------------------------
ALTER TABLE public.commissions ADD COLUMN returned_cents bigint NOT NULL DEFAULT 0;
-- Readable where the row's other non-cost columns are (commissions is column-carved), as M4's marker.
GRANT SELECT (returned_cents) ON public.commissions TO authenticated;
GRANT REFERENCES (returned_cents) ON public.commissions TO authenticated;
COMMENT ON COLUMN public.commissions.returned_cents IS
  'Commission follows credited returns (Mason 3 Dec): cents credited returns took off this row (its amount on its sale''s base before returns, less commission_amount), written by _settle_order_commission_20270306; 0 when no return reduced it. commission_amount + returned_cents is the row before returns, which the P&L takes the returned share of in each credit''s month.';

CREATE FUNCTION public._order_returned_cents_20270420(p_order_id uuid)
 RETURNS TABLE(order_id uuid, credit_date date, returned_cents numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Each posted return credit line, on the exact posted sale line it reverses (A2), valued at that line's own price
  -- (its product cents per unit) for the units it credits back, as the P&L earned it and A2 credits it (Taha, 8 Dec:
  -- "H2 invoice price"), never the credit's own cents (tax, discount; KI-184). Only lines the P&L counts as billed. A
  -- return's value is fixed by its line, so later billing never changes it (Sol r1 HIGH 1).
  -- p_order_id NULL: every sale.
  SELECT si.order_id, ci.invoice_date, sum(s.extended_cents::numeric * (-cl.quantity) / s.quantity)
    FROM public.invoice_items cl
    JOIN public.invoices ci ON ci.id = cl.invoice_id
    JOIN public.invoice_items s ON s.id = cl.return_credit_source_item_id
    JOIN public.invoices si ON si.id = s.invoice_id
   WHERE cl.quantity < 0
     AND ci.invoice_type = 'credit_memo' AND ci.status IN ('posted', 'overdue', 'paid') AND ci.deleted_at IS NULL
     AND s.quantity > 0 AND s.product_id IS NOT NULL AND s.charge_type IS NULL AND s.is_application_fee IS NOT TRUE
     AND si.order_id IS NOT NULL AND (p_order_id IS NULL OR si.order_id = p_order_id)
     AND si.invoice_type IN ('chemical_sale', 'misc_charge') AND si.status IN ('posted', 'overdue', 'paid')
     AND si.deleted_at IS NULL
   GROUP BY si.order_id, ci.invoice_date
$function$;
REVOKE ALL ON FUNCTION public._order_returned_cents_20270420(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public._order_returned_cents_20270420(uuid) TO service_role;

-- M4's whole-set split (every row its share of the base, the set exact by largest remainder), so the settle splits the
-- base before and after returns the same way. Dollars, in the order of p_ids (sorted by the caller).
CREATE FUNCTION public._commission_largest_remainder_20270420(p_base_cents bigint, p_ids uuid[], p_pcts numeric[])
 RETURNS numeric[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT array_agg((floor(r.raw) + CASE WHEN r.remainder_rank <= r.share - r.floored THEN 1 ELSE 0 END) / 100.0
                   ORDER BY r.ord)
    FROM (SELECT u.ord, u.raw,
                 row_number() OVER (ORDER BY u.raw - floor(u.raw) DESC, u.id) AS remainder_rank,
                 sum(floor(u.raw)) OVER () AS floored,
                 round(sum(u.raw) OVER ()) AS share
            FROM (SELECT x.id, x.ord, p_base_cents * x.pct / 100 AS raw
                    FROM unnest(p_ids, p_pcts) WITH ORDINALITY AS x(id, pct, ord)) u) r
$function$;
REVOKE ALL ON FUNCTION public._commission_largest_remainder_20270420(bigint, uuid[], numeric[]) FROM PUBLIC, anon, authenticated, service_role;

-- 3. The dated take-back ledger the reports read (Sol r2 HIGH 3; here, before the settle that writes it) -------------
CREATE TABLE public.commission_return_takebacks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  commission_id uuid NOT NULL REFERENCES public.commissions(id) ON DELETE CASCADE,
  recognized_on date NOT NULL,
  cents bigint NOT NULL CHECK (cents <> 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.commission_return_takebacks IS
  'Commission follows credited returns (Mason 3 Dec; M7 closed months): each change to what credited returns take back from an order commission row, in cents, dated the day it happened (America/Chicago; at apply, each credit''s own date). Written only by _commission_return_ledger_20270420 from the settle; the profit reports sum it by date, so a closed month''s take-back never moves.';
CREATE INDEX commission_return_takebacks_commission_day ON public.commission_return_takebacks (commission_id, recognized_on);
CREATE INDEX commission_return_takebacks_day ON public.commission_return_takebacks (recognized_on);
ALTER TABLE public.commission_return_takebacks ENABLE ROW LEVEL SECURITY;
CREATE POLICY commission_return_takebacks_admin_select ON public.commission_return_takebacks
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active AND p.role = 'admin'));
REVOKE ALL ON TABLE public.commission_return_takebacks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.commission_return_takebacks TO authenticated, service_role;  -- service_role: the report runs as its caller
CREATE TRIGGER commission_return_takebacks_no_truncate BEFORE TRUNCATE ON public.commission_return_takebacks
  FOR EACH STATEMENT EXECUTE FUNCTION public._refuse_financial_truncate();

-- Brings each counted order commission row of the sale (paid or batched too) to its take-back on the credits dated
-- through p_through (NULL: all), writing the change dated p_day. Run under the settle's sale lock.
CREATE FUNCTION public._commission_return_ledger_20270420(p_order_id uuid, p_day date, p_through date)
 RETURNS void
 LANGUAGE sql
 SET search_path TO 'public', 'pg_temp'
AS $function$
  INSERT INTO public.commission_return_takebacks (commission_id, recognized_on, cents)
  SELECT c.id, p_day, (x.target - COALESCE(l.done, 0))::bigint
    FROM public.commissions c
    CROSS JOIN (SELECT CASE WHEN o.total_price < 1e15 THEN round(o.total_price * 100) END AS booked
                  FROM public.orders o WHERE o.id = p_order_id) b
    CROSS JOIN (SELECT COALESCE(sum(r.returned_cents), 0) AS returned
                  FROM public._order_returned_cents_20270420(p_order_id) r
                 WHERE p_through IS NULL OR r.credit_date <= p_through) rt
    -- the same share and rounding the reports use for the billed part (a sale booked at $0 or less: nothing)
    CROSS JOIN LATERAL (SELECT CASE WHEN b.booked > 0 THEN public._report_billed_part_cents_20270203(
                                 c.commission_amount * 100 + c.returned_cents, rt.returned, b.booked) ELSE 0 END AS target) x
    LEFT JOIN LATERAL (SELECT sum(t.cents) AS done FROM public.commission_return_takebacks t
                        WHERE t.commission_id = c.id) l ON true
   WHERE c.order_id = p_order_id AND c.invoice_id IS NULL AND c.deleted_at IS NULL
     AND c.commission_amount > -1e13 AND c.commission_amount < 1e13  -- a non-finite legacy amount is left alone
     -- the rows the reports count (a cancelled row still counts unless a row replaced it)
     AND (c.status <> 'cancelled' OR NOT EXISTS (SELECT 1 FROM public.commissions r WHERE r.replaces_commission_id = c.id))
     AND x.target IS DISTINCT FROM COALESCE(l.done, 0)
   ORDER BY c.id
$function$;
REVOKE ALL ON FUNCTION public._commission_return_ledger_20270420(uuid, date, date) FROM PUBLIC, anon, authenticated, service_role;

-- 2. The settle (20270308140000's body; the hunks marked (returns) are new) ----------------------------------------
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
  -- (returns)
  v_gross numeric;
  v_returned numeric;
  v_scale numeric;
  v_gross_new numeric[];
  v_ret bigint[];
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
  v_gross := public._order_commission_base_20270306(p_order_id);
  -- (returns) Credited returns take their share of the sale off the base: returned ÷ booked, both at the booked price
  -- (Mason, 3 Dec: 10 ordered, 6 billed, 2 returned → commission on 4). The P&L takes back the same share.
  v_base := v_gross;
  SELECT COALESCE(sum(r.returned_cents), 0) INTO v_returned FROM public._order_returned_cents_20270420(p_order_id) r;
  v_scale := round(v_price * 100);
  IF v_returned > 0 AND v_scale > 0 THEN  -- a sale booked at $0 or less has no share to take (the P&L agrees)
    v_base := round(v_gross * GREATEST(v_scale - LEAST(v_returned, v_scale), 0) / v_scale, 2);
  END IF;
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
      PERFORM public._commission_return_ledger_20270420(p_order_id, (now() AT TIME ZONE 'America/Chicago')::date, NULL);  -- (returns)
      RETURN 0;
    END IF;
    v_whole := NOT EXISTS (SELECT 1 FROM commissions c
                            WHERE c.order_id = p_order_id AND c.deleted_at IS NULL AND c.status <> 'cancelled'
                              AND c.id <> ALL (v_ids));
    IF v_whole THEN
      -- The whole live set is pending: every row exactly its share of the base, the set by largest remainder, so rows
      -- settled one at a time (payouts voided in turn) always add up (Sol posting r1 H1, r2 MED).
      -- (returns) Each row's share of the base before returns, less its share of what the returns took (both by largest
      -- remainder, so the set is exact and no row's take is below zero; Sol r1 MED 8).
      IF v_returned > 0 THEN
        v_gross_new := public._commission_largest_remainder_20270420(round(GREATEST(v_gross, 0) * 100)::bigint, v_ids, v_pcts);
        -- the take, in cents: the set's gross less the set's own share of the base after returns (its percentages may
        -- add up to less than 100 when a row is cancelled; Sol r2 MED 11), split in proportion to each row's own gross
        -- cents, so no row's take is above its gross (no row goes below zero; Sol r2 HIGH 1), exact by largest remainder
        SELECT array_agg((floor(r.raw) + CASE WHEN r.rk <= r.extra THEN 1 ELSE 0 END)::bigint ORDER BY r.o) INTO v_ret
          FROM (SELECT u.o, u.raw, row_number() OVER (ORDER BY u.raw - floor(u.raw) DESC, u.id) AS rk,
                       u.pool - sum(floor(u.raw)) OVER () AS extra
                  FROM (SELECT x.o, x.id, t.pool,
                               CASE WHEN t.total > 0 THEN t.pool * round(x.g * 100) / t.total ELSE 0 END AS raw
                          FROM unnest(v_ids, v_gross_new) WITH ORDINALITY AS x(id, g, o),
                               (SELECT sum(round(y.g * 100)) AS total,
                                       LEAST(GREATEST(sum(round(y.g * 100))
                                                      - round(v_base_cents * (SELECT sum(z) FROM unnest(v_pcts) AS z) / 100), 0),
                                             sum(round(y.g * 100))) AS pool
                                  FROM unnest(v_gross_new) AS y(g)) t) u) r;
        SELECT array_agg(g - r / 100.0 ORDER BY o) INTO v_new
          FROM unnest(v_gross_new, v_ret) WITH ORDINALITY AS x(g, r, o);
      ELSE
        v_new := public._commission_largest_remainder_20270420(v_base_cents, v_ids, v_pcts);
        v_ret := array_fill(0::bigint, ARRAY[cardinality(v_ids)]);
      END IF;
      SELECT array_agg(c.id ORDER BY c.id) INTO v_moving
        FROM commissions c JOIN unnest(v_ids, v_new, v_ret) AS r(id, amount, ret) ON r.id = c.id
       WHERE c.order_profit IS DISTINCT FROM v_base OR c.commission_amount IS DISTINCT FROM r.amount
          OR c.returned_cents IS DISTINCT FROM r.ret  -- (returns)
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
      -- (returns) each moving row's own share of the base before returns, less its new amount
      SELECT array_agg(CASE WHEN v_returned > 0 AND x.amount IS NOT NULL
                            THEN round((public.compute_commission_amount(v_gross, x.pct) - x.amount) * 100)::bigint
                            ELSE 0 END ORDER BY x.o)
        INTO v_ret
        FROM unnest(v_pcts, v_new) WITH ORDINALITY AS x(pct, amount, o);
    END IF;
    IF v_moving IS NULL THEN
      PERFORM public._commission_return_ledger_20270420(p_order_id, (now() AT TIME ZONE 'America/Chicago')::date, NULL);  -- (returns)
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
         discount_settled_at = CASE WHEN v_discounted THEN now() END,
         returned_cents = r.ret  -- (returns)
    FROM unnest(v_ids, v_new, v_ret) AS r(id, amount, ret)
   WHERE c.id = r.id AND c.id = ANY (v_moving);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  -- (returns) every counted row of the sale, moved or not (paid and batched too), to its take-back, dated today, so a
  -- change lands in the month it happens (Sol r2 HIGH 3)
  PERFORM public._commission_return_ledger_20270420(p_order_id, (now() AT TIME ZONE 'America/Chicago')::date, NULL);
  RETURN v_count;
END
$function$;

-- 4. A return credit memo settles its sale ----------------------------------------------------------------------
-- Lines added to an invoice that already counts settle every sale they touch, once per statement (Sol posting r5 HIGH
-- 4). (returns) A return credit memo is born posted and gets its lines right after, so it is counted too.
CREATE OR REPLACE FUNCTION public._invoice_lines_settle_commission_20270306()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM public._settle_order_commission_20270306(s.order_id)
     FROM (SELECT i.order_id FROM new_lines n JOIN invoices i ON i.id = n.invoice_id
            WHERE i.order_id IS NOT NULL AND i.invoice_type IN ('chemical_sale', 'misc_charge', 'credit_memo')
              AND i.status IN ('posted', 'overdue', 'paid') AND i.deleted_at IS NULL
           UNION
           SELECT oi.order_id FROM new_lines n JOIN invoices i ON i.id = n.invoice_id
             JOIN order_items oi ON oi.id = n.order_item_id
            WHERE i.invoice_type IN ('chemical_sale', 'misc_charge', 'credit_memo')
              AND i.status IN ('posted', 'overdue', 'paid') AND i.deleted_at IS NULL
           UNION
           -- (returns) the sale whose posted line a credit line reverses, as the return helper counts it (Sol r1 MED 11)
           SELECT si.order_id FROM new_lines n JOIN invoices i ON i.id = n.invoice_id
             JOIN invoice_items s ON s.id = n.return_credit_source_item_id
             JOIN invoices si ON si.id = s.invoice_id
            WHERE i.invoice_type = 'credit_memo' AND i.status IN ('posted', 'overdue', 'paid') AND i.deleted_at IS NULL
              AND si.order_id IS NOT NULL
           ORDER BY 1) s;
  RETURN NULL;
END
$function$;

-- M4's invoice rules, credit memos added: settle when one starts or stops counting (a voided return credit puts the
-- commission back), when a counted one moves to another sale, or when a counted one is deleted outright.
DROP TRIGGER invoices_settle_commission_20270306 ON public.invoices;
DROP TRIGGER invoices_delete_settle_commission_20270306 ON public.invoices;
CREATE TRIGGER invoices_settle_commission_20270306
  AFTER UPDATE OF status, deleted_at, invoice_type, order_id ON public.invoices
  FOR EACH ROW
  WHEN ((OLD.invoice_type IN ('chemical_sale', 'misc_charge', 'credit_memo') AND OLD.status IN ('posted', 'overdue', 'paid') AND OLD.deleted_at IS NULL)
          IS DISTINCT FROM
        (NEW.invoice_type IN ('chemical_sale', 'misc_charge', 'credit_memo') AND NEW.status IN ('posted', 'overdue', 'paid') AND NEW.deleted_at IS NULL)
        OR (NEW.invoice_type IN ('chemical_sale', 'misc_charge', 'credit_memo') AND NEW.status IN ('posted', 'overdue', 'paid')
            AND NEW.deleted_at IS NULL AND (OLD.order_id IS DISTINCT FROM NEW.order_id
                                            OR OLD.invoice_type IS DISTINCT FROM NEW.invoice_type)))
  EXECUTE FUNCTION public._invoice_settles_commission_20270306();
CREATE TRIGGER invoices_delete_settle_commission_20270306
  AFTER DELETE ON public.invoices
  FOR EACH ROW
  WHEN (OLD.invoice_type IN ('chemical_sale', 'misc_charge', 'credit_memo') AND OLD.status IN ('posted', 'overdue', 'paid') AND OLD.deleted_at IS NULL)
  EXECUTE FUNCTION public._invoice_settles_commission_20270306();

-- 5. The profit reports take the return back in the month it happens (20270206110000's body; (returns) hunks new) ---
CREATE OR REPLACE FUNCTION public._report_commission_cents_20270203(p_start date, p_end date)
 RETURNS TABLE(earned_cents bigint, paid_count bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Per commission: recognized(d) = its billed part through day d of its amount before returns (commission_amount +
  -- returned_cents), less (returns) its take-backs dated through day d (commission_return_takebacks, written by the
  -- settle; paid rows too: a paid rep's take-back is M16's, the reports follow the rule), in whole cents; the period
  -- gets recognized(end) - recognized(start - 1), so consecutive periods add up exactly to the whole range. A period
  -- with a return can be negative: that is the commission the return takes back.
  WITH daily AS (
    -- product-line cents on each order's recognized sale invoices (chemical sale, or misc charge, which a draft may
    -- switch to and keep its order lines), per invoice day.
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
  ), taken AS (
    -- (returns) each row's take-backs dated before the period and through it (a range ending before it starts has
    -- none: both sums stop at its end; Sol r2 MED 15)
    SELECT t.commission_id,
           sum(t.cents) FILTER (WHERE t.recognized_on < p_start) AS before_cents,
           sum(t.cents) AS through_cents
      FROM public.commission_return_takebacks t
     WHERE t.recognized_on <= p_end
     GROUP BY t.commission_id
  ), parts AS (
    SELECT c.status,
           CASE
             WHEN c.invoice_id IS NOT NULL THEN  -- application commission: all of it once its invoice is recognized
               (SELECT CASE WHEN ci.invoice_date < p_start THEN c.commission_amount * 100 ELSE 0 END FROM public.invoices ci
                 WHERE ci.id = c.invoice_id AND ci.status IN ('posted', 'overdue', 'paid') AND ci.deleted_at IS NULL
                   AND ci.invoice_date <= p_end)
             ELSE public._report_billed_part_cents_20270203(c.commission_amount * 100 + c.returned_cents, b.before_cents, o.booked_cents)
                  - COALESCE(tk.before_cents, 0)  -- (returns)
           END AS part_before,
           CASE
             WHEN c.invoice_id IS NOT NULL THEN
               (SELECT c.commission_amount * 100 FROM public.invoices ci
                 WHERE ci.id = c.invoice_id AND ci.status IN ('posted', 'overdue', 'paid') AND ci.deleted_at IS NULL
                   AND ci.invoice_date <= p_end)
             ELSE public._report_billed_part_cents_20270203(c.commission_amount * 100 + c.returned_cents, b.through_cents, o.booked_cents)
                  - COALESCE(tk.through_cents, 0)  -- (returns)
           END AS part_through
      FROM public.commissions c
      -- booked total in cents; a non-finite legacy value (NaN and Infinity sort above 1e15) is unusable (NULL)
      LEFT JOIN LATERAL (SELECT CASE WHEN ord.total_price < 1e15 THEN ROUND(ord.total_price * 100) END AS booked_cents
                           FROM public.orders ord WHERE ord.id = c.order_id) o ON true
      LEFT JOIN billed b ON b.order_id = c.order_id
      LEFT JOIN taken tk ON tk.commission_id = c.id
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

-- 6. Sales that already have a credited return (take-backs on each credit's date, then settled once, in sale order) --
DO $existing$
DECLARE
  v_order uuid;
  v_day date;
  v_moved int := 0;
BEGIN
  FOR v_order IN SELECT DISTINCT r.order_id FROM public._order_returned_cents_20270420(NULL) r ORDER BY 1 LOOP
    -- each credit's take-back on its own date, from the rows as they stand (before returns), so the reports show each
    -- month as they would have; then the settle moves the pending rows (and dates any rebase today)
    PERFORM 1 FROM public.orders WHERE id = v_order FOR NO KEY UPDATE;
    FOR v_day IN SELECT DISTINCT r.credit_date FROM public._order_returned_cents_20270420(v_order) r ORDER BY 1 LOOP
      PERFORM public._commission_return_ledger_20270420(v_order, v_day, v_day);
    END LOOP;
    v_moved := v_moved + public._settle_order_commission_20270306(v_order);
  END LOOP;
  RAISE NOTICE 'COMMISSION_FOLLOWS_RETURNS: % pending commission row(s) settled after credited returns', v_moved;
END
$existing$;

DO $postflight$
BEGIN
  IF (SELECT count(*) FROM pg_trigger
       WHERE tgrelid = 'public.invoices'::regclass
         AND tgname IN ('invoices_settle_commission_20270306', 'invoices_delete_settle_commission_20270306')
         AND tgfoid = 'public._invoice_settles_commission_20270306()'::regprocedure
         AND NOT tgdeferrable AND tgenabled = 'O'
         AND position('credit_memo' IN pg_get_triggerdef(oid)) > 0) <> 2
     OR EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid IN ('public._settle_order_commission_20270306(uuid)'::regprocedure,
                    'public._invoice_lines_settle_commission_20270306()'::regprocedure,
                    'public._commission_largest_remainder_20270420(bigint,uuid[],numeric[])'::regprocedure,
                    'public._commission_return_ledger_20270420(uuid,date,date)'::regprocedure)
                  AND p.proacl IS DISTINCT FROM ARRAY['postgres=X/postgres']::aclitem[])
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.commission_return_takebacks'::regclass)
     OR has_table_privilege('anon', 'public.commission_return_takebacks', 'SELECT')
     OR has_table_privilege('authenticated', 'public.commission_return_takebacks', 'INSERT,UPDATE,DELETE')
     OR EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid IN ('public._report_commission_cents_20270203(date,date)'::regprocedure,
                    'public._order_returned_cents_20270420(uuid)'::regprocedure)
                  AND p.proacl IS DISTINCT FROM ARRAY['postgres=X/postgres', 'service_role=X/postgres']::aclitem[])
     OR position('_order_returned_cents_20270420' IN
                 (SELECT prosrc FROM pg_proc WHERE oid = 'public._settle_order_commission_20270306(uuid)'::regprocedure)) = 0
     OR position('commission_return_takebacks' IN
                 (SELECT prosrc FROM pg_proc WHERE oid = 'public._report_commission_cents_20270203(date,date)'::regprocedure)) = 0
     OR position('_commission_return_ledger_20270420' IN
                 (SELECT prosrc FROM pg_proc WHERE oid = 'public._settle_order_commission_20270306(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_POSTFLIGHT: a trigger, grant or re-emitted body is not as written';
  END IF;
  RAISE NOTICE 'POSTFLIGHT_OK';
END
$postflight$;
