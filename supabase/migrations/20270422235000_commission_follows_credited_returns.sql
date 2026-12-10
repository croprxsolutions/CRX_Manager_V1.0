-- Written 2026-12-08. STATUS: NOT APPLIED (staging candidate). Apply status is tracked only in
-- docs/reference/migrations.d/20270422235000_commission_follows_credited_returns.md.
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
--   2. _settle_order_commission_20270306 (M4's settle; every commission writer and posting trigger ends there): the
--      share returns take = billed − billed net of returns, each capped at the booked total as the reports cap billing
--      (Sol r3 HIGH 4: bill 60 at $20, credit all 60, bill the last 40 at $10: the kept $400 still earns $160), and
--      base = M4's base × (1 − share taken ÷ booked). 60 of 100 billed at $12 on a $10 booking ($720), 20 returned
--      ($240, invoice price; Sol r2 HIGH 2): 24% taken, $400 × 0.76 = $304 → $182.40 / $121.60, and the P&L earns $288
--      on the bill and takes back $96: $192. A whole pending set: each row its amount
--      before returns less its part of what the returns took off the set (largest remainder, in proportion to each
--      row's own amount, so exact and never below zero; Sol r1 MED 8, r2 HIGH 1 and MED 11). A row M4 governs (a
--      discount or its marker) takes its share of M4's base; a row M4 leaves to its writer keeps its own amount before
--      returns, so a return never rebases it (Sol r3 HIGH 6). Rows it moves carry commissions.returned_cents = what
--      the returns took off the row, so a voided credit puts them back. Paid or batched rows never move (M4).
--   3. commission_return_takebacks: an append-only take-back ledger the reports read (Mason, M7: "The closed month's
--      numbers should never change; the correction lands in the open month"; Taha, 8 Dec: option A). Each settle
--      brings every counted order commission row of the sale (paid or batched ones too) to its take-back (its row
--      before returns × the billed share the returns undo, in the reports' rounding), and any row no longer counted
--      (deleted, replaced by Fix Delivery) back to zero, writing each change as a new row dated today (America/Chicago,
--      from the clock), or, for billing or a credit dated later in an open month, on that day (Sol r4 HIGH 2), after
--      check_period_open under the month lock a close takes. Rows are never
--      changed or removed (a trigger refuses it), there is no foreign key to cascade, so a closed month's take-backs
--      stay as they were and every correction lands in the open month (Sol r3 HIGH 2 and 3).
--   4. Triggers: a return credit memo settles its sale when its lines are inserted (it is born posted; also the sale
--      its source line is on, Sol r1 MED 11), and the sales its lines reverse when it is voided, deleted or otherwise
--      leaves the posted set, or its lines are deleted (Sol r3 HIGH 5). M4's two invoice triggers count credit memos
--      too. A sale or commission row with a take-back on record can't be hard-deleted (void or cancel it; Sol r4 HIGH
--      3). Any other write of a row's amount (Cancel Remaining, an order edit, a cancel), even of the same dollars,
--      resets its returned_cents, and Fix Delivery's restored copy carries its original's, so amount + returned_cents
--      is always the row before returns (Sol r4 HIGH 1).
--   5. _report_commission_cents_20270203 (Bottom Line P&L, Monthly Summary, the Close receipt): an order commission
--      earns   billed share × G  −  its take-backs dated in the period,   G = commission_amount + returned_cents (the
--      row before returns), and the take-backs of rows no longer counted stay in their own months. A paid or batched
--      row is taken back too: the reports follow the rule, recovering the money from the rep is M16's (Luna r1 HIGH,
--      Sol r1 HIGH 5).
--   6. Sales that already have a credited return are settled once below; their take-backs are dated today, in the open
--      month, so the apply changes no closed month (Sol r3 HIGH 6, MED 9 and 21). If today's month is closed the apply
--      stops (check_period_open). It locks the orders table with the invoice tables before it writes, so an order
--      writer already in flight finishes first and none can deadlock the backfill (Sol r2 HIGH 7). RUNBOOK: apply at a
--      quiet time with no users on: a writer that locks a sale and then reads invoices while the apply holds them can
--      still deadlock with it (Sol r4 HIGH 5, accepted by Taha 8 Dec); PostgreSQL then aborts one side, nothing half-
--      written.
--
-- NOT CHANGED: return, credit and invoice functions; field-job commission (application invoices carry no returns);
-- office-typed credit memos (no source line, not a return); units returned before billing (X9: $0, no memo, so the
-- P&L, which only ever earned billed units, is unchanged); commission payouts (off until M16).
-- KNOWN LIMITS: a row paid or batched before its sale's return keeps its amount (taking it back from a paid rep is
-- M16's; payouts are off until then). The billed share itself still recomputes from today's booked total and base, as
-- it has since 20270206110000: on a sale whose lines have different margins, Cancel Remaining still moves a closed
-- month's billed share (follow-up, known-issues.d 2026-12-08). A legacy credit naming no source line, or a return of
-- units billed on a legacy invoice with no sale on its header, takes nothing back. Lines with different margins are
-- prorated by revenue, as M4 and the P&L already do (Sol r6 H5, accepted). The reports round each row's take-back to
-- the cent, as they round its billed share (Sol r2 MED 12). Review follow-ups: known-issues.d 2026-12-08.
--
-- ROLLBACK (its own reviewed migration; scripts/smoke/commission-follows-credited-returns-reverse.sql, proven by the
--   prover): re-create the two triggers and re-emit the three functions pinned below from 20270308140000 and
--   20270206110000, drop the new triggers, settle every sale with a credited return, drop the new helpers, the
--   take-back ledger and commissions.returned_cents. It stops by name if a closed month's take-backs do not net to 0.
--
-- ORDERING: after 20270308140000_commission_settles_on_posting and 20270409110000_return_credit_invoice_line.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE commission_follows_credited_returns_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

-- Month closes, then invoice writers (the invoice, its lines), then the sales (the settle's sale lock), then commission
-- rows wait from here, in the writers' own order, so a post or order write in flight finishes first, none starts until
-- this commits (Sol r1 HIGH 6), no month closes before the backfill's take-backs commit (Sol r2 HIGH 4), and the
-- backfill never waits for a sale a writer holds while it holds the commission rows that writer needs next (Sol r2
-- HIGH 7: EXCLUSIVE, so a writer's row lock on a sale waits too). Invoices and commissions are taken at the strongest
-- level the trigger and column changes below need, up front, so no lock is upgraded mid-apply (Sol r3 MED 8); plain
-- reads of the two wait too. Apply at a quiet time: a writer that holds a lock for more than 5 s stops this apply
-- (lock_timeout), with nothing written.
LOCK TABLE public.accounting_periods IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.invoices IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.invoice_items IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.orders IN EXCLUSIVE MODE;
LOCK TABLE public.commissions IN ACCESS EXCLUSIVE MODE;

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

-- Every other writer of commission_amount (Cancel Remaining, an order edit, a cancel or void, a payout void) writes the
-- row's amount before returns, or 0, even when it writes the same dollars, so what returns took off it no longer
-- applies (the trigger fires on the column being written, not on a changed value): returned_cents goes back to 0 and
-- the settle that follows takes the returns off again. Fix Delivery's restored copy carries the amount it copies, so it
-- carries that amount's returned_cents too. Without this a writer's fresh amount plus a stale returned_cents would read
-- as a larger amount before returns (Sol r3 HIGH 6's own-amount rule).
CREATE FUNCTION public._commission_returned_cents_follows_writer_20270420()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF current_setting('crx.commission_return_settle', true) IS NOT DISTINCT FROM 'on' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.replaces_commission_id IS NOT NULL THEN
      NEW.returned_cents := COALESCE((SELECT r.returned_cents FROM public.commissions r
                                       WHERE r.id = NEW.replaces_commission_id
                                         AND r.commission_amount = NEW.commission_amount), 0);
    ELSE
      NEW.returned_cents := 0;
    END IF;
  ELSE
    -- any write of the amount, even of the same dollars (Cancel Remaining can write what a return left; Sol r4 HIGH 1)
    NEW.returned_cents := 0;
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public._commission_returned_cents_follows_writer_20270420() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER commissions_returned_cents_follows_writer_20270420
  BEFORE INSERT OR UPDATE OF commission_amount ON public.commissions
  FOR EACH ROW EXECUTE FUNCTION public._commission_returned_cents_follows_writer_20270420();

-- 3. The append-only take-back ledger the reports read (Sol r2 HIGH 3, r3 HIGH 2 and 3; Taha, 8 Dec: option A) ------
-- (here, before the settle that writes it)
-- A sale's billed product cents through a day as the reports count them: the highest cumulative amount on its posted
-- chemical-sale and misc-charge invoices (product lines, no fees) dated through it, as _report_commission_cents_20270203's
-- billed part ('infinity': everything posted).
CREATE FUNCTION public._order_billed_cents_20270420(p_order_id uuid, p_through date)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(max(d.cum), 0)
    FROM (SELECT sum(x.cents) OVER (ORDER BY x.invoice_date) AS cum
            FROM (SELECT i.invoice_date, sum(ii.extended_cents)::numeric AS cents
                    FROM public.invoices i
                    JOIN public.invoice_items ii ON ii.invoice_id = i.id AND ii.charge_type IS NULL
                                                AND ii.is_application_fee IS NOT TRUE AND ii.product_id IS NOT NULL
                   WHERE i.order_id = p_order_id AND i.invoice_type IN ('chemical_sale', 'misc_charge')
                     AND i.status IN ('posted', 'overdue', 'paid') AND i.deleted_at IS NULL
                     AND i.invoice_date <= p_through
                   GROUP BY i.invoice_date) x) d
$function$;
REVOKE ALL ON FUNCTION public._order_billed_cents_20270420(uuid, date) FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.commission_return_takebacks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id uuid NOT NULL,
  commission_id uuid NOT NULL,  -- no foreign key: a take-back outlives its row (a hard delete is a new row, not a gap)
  recognized_on date NOT NULL,
  cents bigint NOT NULL CHECK (cents <> 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.commission_return_takebacks IS
  'Commission follows credited returns (Mason 3 Dec; M7 closed months; Taha 8 Dec, option A): append-only. Each change to what credited returns take back from an order commission row, in cents, dated the day it is written (America/Chicago, in an open month). A void, Fix Delivery, a deleted or replaced row, a rebase or the apply''s backfill is a new row, never an edit, so a closed month''s total never changes. Written only by _commission_return_ledger_20270420; the profit reports sum it by date.';
CREATE INDEX commission_return_takebacks_commission_day ON public.commission_return_takebacks (commission_id, recognized_on);
CREATE INDEX commission_return_takebacks_order ON public.commission_return_takebacks (order_id);
CREATE INDEX commission_return_takebacks_day ON public.commission_return_takebacks (recognized_on);
ALTER TABLE public.commission_return_takebacks ENABLE ROW LEVEL SECURITY;
CREATE POLICY commission_return_takebacks_admin_select ON public.commission_return_takebacks
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active AND p.role = 'admin'));
REVOKE ALL ON TABLE public.commission_return_takebacks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.commission_return_takebacks TO authenticated, service_role;  -- service_role: the report runs as its caller
CREATE FUNCTION public._commission_return_takebacks_append_only_20270420()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RAISE EXCEPTION 'COMMISSION_TAKEBACK_APPEND_ONLY: a take-back is never changed or removed; a correction is a new row';
END
$function$;
REVOKE ALL ON FUNCTION public._commission_return_takebacks_append_only_20270420() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER commission_return_takebacks_append_only BEFORE UPDATE OR DELETE ON public.commission_return_takebacks
  FOR EACH ROW EXECUTE FUNCTION public._commission_return_takebacks_append_only_20270420();
CREATE TRIGGER commission_return_takebacks_no_truncate BEFORE TRUNCATE ON public.commission_return_takebacks
  FOR EACH STATEMENT EXECUTE FUNCTION public._refuse_financial_truncate();

-- Brings every order commission row of the sale to its take-back, writing each change as a new row. A row the reports
-- count (paid or batched too): its amount before returns (commission_amount + returned_cents) × the share returns take,
-- in whole cents as the reports round its billed part. Any other row with a take-back on record (deleted, replaced by
-- Fix Delivery, moved): back to zero. The take-back is what it is as of each day, from billing and credits dated
-- through that day. Changes up to today are dated today; a sale with billing, a credit or a take-back dated later, in
-- an open month, gets the rest of the change on that later day, so billing dated next month never releases a
-- take-back this month (Sol r4 HIGH 2). Today is read from the clock, not the transaction start, and each day is
-- checked open under the month lock a close takes, so nothing lands in a month that closed meanwhile (Sol r3 HIGH 3).
-- Callers hold the sale lock.
CREATE FUNCTION public._commission_return_ledger_20270420(p_order_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_booked numeric;
  v_billed numeric;
  v_returned numeric;
  v_ids uuid[];
  v_cents bigint[];
  v_today date := (clock_timestamp() AT TIME ZONE 'America/Chicago')::date;
  v_day date;
BEGIN
  SELECT CASE WHEN o.total_price < 1e15 THEN round(o.total_price * 100) END INTO v_booked
    FROM public.orders o WHERE o.id = p_order_id;
  -- today, then each later day in an open month that the sale's billing, credits or take-backs carry; the last day
  -- brings the whole record to the whole target
  FOR v_day IN
    SELECT d.day FROM (
      SELECT v_today AS day
      UNION
      SELECT i.invoice_date FROM public.invoices i
       WHERE i.order_id = p_order_id AND i.invoice_date > v_today AND i.deleted_at IS NULL
         AND i.invoice_type IN ('chemical_sale', 'misc_charge') AND i.status IN ('posted', 'overdue', 'paid')
      UNION
      SELECT r.credit_date FROM public._order_returned_cents_20270420(p_order_id) r WHERE r.credit_date > v_today
      UNION
      SELECT t.recognized_on FROM public.commission_return_takebacks t
       WHERE t.order_id = p_order_id AND t.recognized_on > v_today) d
     WHERE d.day = v_today
        OR NOT EXISTS (SELECT 1 FROM public.accounting_periods ap
                        WHERE ap.status = 'closed' AND d.day BETWEEN ap.period_start AND ap.period_end)
     ORDER BY d.day
  LOOP
    v_billed := public._order_billed_cents_20270420(p_order_id, v_day);
    SELECT COALESCE(sum(r.returned_cents), 0) INTO v_returned
      FROM public._order_returned_cents_20270420(p_order_id) r WHERE r.credit_date <= v_day;
    v_ids := NULL;
    SELECT array_agg(k.id ORDER BY k.id), array_agg((COALESCE(x.target, 0) - COALESCE(l.done, 0))::bigint ORDER BY k.id)
      INTO v_ids, v_cents
      FROM (SELECT c.id FROM public.commissions c WHERE c.order_id = p_order_id AND c.invoice_id IS NULL
            UNION
            SELECT t.commission_id FROM public.commission_return_takebacks t WHERE t.order_id = p_order_id) k
      -- counted as the reports count it; anything else (deleted, replaced, moved): target 0
      LEFT JOIN public.commissions c
        ON c.id = k.id AND c.order_id = p_order_id AND c.invoice_id IS NULL AND c.deleted_at IS NULL
       AND c.commission_amount > -1e13 AND c.commission_amount < 1e13  -- a non-finite legacy amount takes nothing
       AND (c.status <> 'cancelled' OR NOT EXISTS (SELECT 1 FROM public.commissions r WHERE r.replaces_commission_id = c.id))
      -- the billed share the returns undo: billed net of returns, each capped at the booked total as the reports cap
      -- it, so a return never takes back commission on product the customer kept and was billed for (Sol r3 HIGH 4)
      LEFT JOIN LATERAL (SELECT CASE WHEN v_booked > 0 AND v_returned > 0
                                     THEN public._report_billed_part_cents_20270203(c.commission_amount * 100 + c.returned_cents, v_billed, v_booked)
                                        - public._report_billed_part_cents_20270203(c.commission_amount * 100 + c.returned_cents,
                                                                                    GREATEST(v_billed - v_returned, 0), v_booked)
                                     ELSE 0 END AS target
                          WHERE c.id IS NOT NULL) x ON true
      LEFT JOIN LATERAL (SELECT sum(t.cents) AS done FROM public.commission_return_takebacks t
                          WHERE t.commission_id = k.id AND t.recognized_on <= v_day) l ON true
     WHERE COALESCE(x.target, 0) <> COALESCE(l.done, 0);
    IF v_ids IS NOT NULL THEN
      PERFORM public.check_period_open(v_day);  -- the month lock a close takes (KI-19), then refused if closed
      INSERT INTO public.commission_return_takebacks (order_id, commission_id, recognized_on, cents)
      SELECT p_order_id, u.id, v_day, u.cents FROM unnest(v_ids, v_cents) AS u(id, cents);
    END IF;
  END LOOP;
END
$function$;
REVOKE ALL ON FUNCTION public._commission_return_ledger_20270420(uuid) FROM PUBLIC, anon, authenticated, service_role;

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
  v_billed numeric;
  v_take numeric;
  v_governed boolean[];
  v_own numeric[];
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
  -- M4's own rule: rows follow a posted discount (or go back from one) only when they are this file's (marked), or when
  -- the sale has a discount. Returns never decide it, so a return never rebases a row an older writer left off M4's
  -- base (Sol r3 HIGH 6): such a row keeps its own amount before returns as its gross.
  v_discounted := v_gross IS DISTINCT FROM round(v_profit, 2);
  -- (returns) What credited returns take: the billed share they undo, at the invoice price (Taha, 8 Dec: "H2 invoice
  -- price"), of the booked total: min(billed, booked) − min(billed − returned, booked), so a return never takes more than
  -- billing earned (a return at a price over the booking can't take commission on product kept and billed; Sol r3
  -- HIGH 4). 60 of 100 billed at $10, 20 back: (600 − 400) / 1000 = 20%; billed at $12: (720 − 480) / 1000 = 24%.
  SELECT COALESCE(sum(r.returned_cents), 0) INTO v_returned FROM public._order_returned_cents_20270420(p_order_id) r;
  v_billed := public._order_billed_cents_20270420(p_order_id, 'infinity');
  v_scale := round(v_price * 100);
  v_take := CASE WHEN v_returned > 0 AND v_scale > 0  -- a sale booked at $0 or less has no share to take (the P&L agrees)
              THEN LEAST(v_billed, v_scale) - LEAST(GREATEST(v_billed - v_returned, 0), v_scale) ELSE 0 END;
  v_base := CASE WHEN v_take > 0 THEN round(v_gross * (v_scale - v_take) / v_scale, 2) ELSE v_gross END;
  v_base_cents := round(GREATEST(v_base, 0) * 100)::bigint;

  LOOP
    -- The rows this may move: pending, in no live payout batch.
    SELECT array_agg(c.id ORDER BY c.id), array_agg(c.split_percentage ORDER BY c.id),
           array_agg(v_discounted OR c.discount_settled_at IS NOT NULL ORDER BY c.id),
           array_agg(c.commission_amount + c.returned_cents / 100.0 ORDER BY c.id)
      INTO v_ids, v_pcts, v_governed, v_own
      FROM commissions c
     WHERE c.order_id = p_order_id AND c.deleted_at IS NULL AND c.status = 'pending'
       AND NOT EXISTS (SELECT 1 FROM commission_payment_items cpi
                         JOIN commission_payments cp ON cp.id = cpi.commission_payment_id
                        WHERE cpi.commission_id = c.id AND cp.status <> 'voided')
       -- No posted discount: only rows this file once moved onto a discount go back to the plain profit; rows it never
       -- moved belong to their writers, whatever base they sit on (Sol posting r3 MED 10). (returns) A return moves
       -- every pending row, and a row a return moved comes back when it is voided.
       AND (v_discounted OR c.discount_settled_at IS NOT NULL OR v_take > 0 OR c.returned_cents <> 0);
    IF v_ids IS NULL THEN
      PERFORM public._commission_return_ledger_20270420(p_order_id);  -- (returns)
      RETURN 0;
    END IF;
    v_whole := NOT EXISTS (SELECT 1 FROM commissions c
                            WHERE c.order_id = p_order_id AND c.deleted_at IS NULL AND c.status <> 'cancelled'
                              AND c.id <> ALL (v_ids));
    IF v_whole THEN
      -- The whole live set is pending: every row exactly its share of the base, the set by largest remainder, so rows
      -- settled one at a time (payouts voided in turn) always add up (Sol posting r1 H1, r2 MED).
      -- (returns) Each row's amount before returns (its share of M4's base by largest remainder; a row M4 leaves to its
      -- writer: its own), less its part of what the returns take off the set: the set's total × the share taken, split in
      -- proportion to each row's own amount by largest remainder, so the set is exact and no row goes below zero (Sol r1
      -- MED 8, r2 HIGH 1 and MED 11).
      SELECT array_agg(CASE WHEN g.gov THEN g.lr ELSE g.own END ORDER BY g.o) INTO v_gross_new
        FROM unnest(public._commission_largest_remainder_20270420(round(GREATEST(v_gross, 0) * 100)::bigint, v_ids, v_pcts),
                    v_governed, v_own) WITH ORDINALITY AS g(lr, gov, own, o);
      SELECT array_agg((floor(r.raw) + CASE WHEN r.rk <= r.extra THEN 1 ELSE 0 END)::bigint ORDER BY r.o) INTO v_ret
        FROM (SELECT u.o, u.raw, row_number() OVER (ORDER BY u.raw - floor(u.raw) DESC, u.id) AS rk,
                     u.pool - sum(floor(u.raw)) OVER () AS extra
                FROM (SELECT x.o, x.id, t.pool,
                             CASE WHEN t.total > 0 THEN t.pool * round(x.g * 100) / t.total ELSE 0 END AS raw
                        FROM unnest(v_ids, v_gross_new) WITH ORDINALITY AS x(id, g, o),
                             (SELECT sum(round(y.g * 100)) AS total,
                                     CASE WHEN v_take > 0
                                          THEN LEAST(GREATEST(round(sum(round(y.g * 100)) * v_take / v_scale), 0), sum(round(y.g * 100)))
                                          ELSE 0 END AS pool
                                FROM unnest(v_gross_new) AS y(g)) t) u) r;
      SELECT array_agg(g - r / 100.0 ORDER BY o) INTO v_new
        FROM unnest(v_gross_new, v_ret) WITH ORDINALITY AS x(g, r, o);
      SELECT array_agg(c.id ORDER BY c.id) INTO v_moving
        FROM commissions c JOIN unnest(v_ids, v_new, v_ret, v_governed) AS r(id, amount, ret, gov) ON r.id = c.id
       WHERE c.order_profit IS DISTINCT FROM v_base OR c.commission_amount IS DISTINCT FROM r.amount
          OR c.returned_cents IS DISTINCT FROM r.ret  -- (returns)
          -- A row already on the discounted base but never marked (a legacy row the backfill finds) is marked now, so
          -- it goes back on an unpost (Sol posting r4 MED 5).
          OR (v_discounted AND c.discount_settled_at IS NULL);
    ELSE
      -- Some rows are paid, batched or left to their writers. Only rows whose stored base differs move (or an unmarked
      -- row on a discount, MED 5 above), so an unchanged base moves no cent. (returns) Only rows M4 governs here.
      SELECT array_agg(c.id ORDER BY c.id) INTO v_moving
        FROM commissions c JOIN unnest(v_ids, v_governed) AS r(id, gov) ON r.id = c.id
       WHERE r.gov AND (c.order_profit IS DISTINCT FROM v_base OR (v_discounted AND c.discount_settled_at IS NULL));
      -- When every row that stays (pending ones already on the base included) sits on this same base, the moving rows
      -- share what is left of the set's exact total by largest remainder, never more, so a frozen row on the same base
      -- or a tie with a pending row can't make the set a cent over (Sol posting r3 MED 9, r4 MED 6); otherwise each
      -- moving row is its own share (the edit paths' rule). (returns) A row M4 leaves to its writer in the set: each
      -- its own share.
      SELECT CASE WHEN bool_and(o.order_profit = v_base) AND NOT (false = ANY (v_governed))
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
      -- (returns) A row M4 governs: its own share of M4's base before returns, less its new amount. A row it leaves to
      -- its writer: its own amount before returns, less the share taken (it moves when that changes).
      SELECT array_agg(CASE WHEN x.gov THEN x.amount
                            ELSE x.own - round(round(x.own * 100) * v_take / NULLIF(v_scale, 0)) / 100.0 END ORDER BY x.o),
             array_agg(CASE WHEN x.gov AND v_take > 0 AND x.amount IS NOT NULL
                              THEN round((public.compute_commission_amount(v_gross, x.pct) - x.amount) * 100)::bigint
                            WHEN x.gov THEN 0
                            ELSE COALESCE(round(round(x.own * 100) * v_take / NULLIF(v_scale, 0)), 0)::bigint END ORDER BY x.o)
        INTO v_new, v_ret
        FROM unnest(v_pcts, v_new, v_governed, v_own) WITH ORDINALITY AS x(pct, amount, gov, own, o);
      SELECT array_agg(DISTINCT m ORDER BY m) INTO v_moving
        FROM (SELECT unnest(v_moving) AS m
              UNION
              SELECT c.id FROM commissions c JOIN unnest(v_ids, v_new, v_ret, v_governed) AS r(id, amount, ret, gov) ON r.id = c.id
               WHERE NOT r.gov AND (c.commission_amount IS DISTINCT FROM r.amount OR c.returned_cents IS DISTINCT FROM r.ret)) s;
    END IF;
    IF v_moving IS NULL THEN
      PERFORM public._commission_return_ledger_20270420(p_order_id);  -- (returns)
      RETURN 0;
    END IF;
    EXIT WHEN v_moving <@ v_locked;
    -- Lock only the rows that move, then decide again: a row a payout took meanwhile drops out, and only locked rows
    -- are written.
    PERFORM 1 FROM commissions WHERE id = ANY (v_moving) AND id <> ALL (v_locked) ORDER BY id FOR UPDATE;
    v_locked := v_locked || ARRAY(SELECT unnest(v_moving) EXCEPT SELECT unnest(v_locked));
  END LOOP;

  PERFORM set_config('crx.commission_return_settle', 'on', true);  -- (returns) this write keeps returned_cents
  UPDATE commissions c
     SET order_profit = v_base, commission_amount = r.amount,
         discount_settled_at = CASE WHEN v_discounted THEN now() END,
         returned_cents = r.ret  -- (returns)
    FROM unnest(v_ids, v_new, v_ret) AS r(id, amount, ret)
   WHERE c.id = r.id AND c.id = ANY (v_moving);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM set_config('crx.commission_return_settle', 'off', true);
  -- (returns) every row of the sale, moved or not (paid and batched too), to its take-back; a change is a new ledger row
  -- dated today (Sol r2 HIGH 3, r3 HIGH 2 and 3)
  PERFORM public._commission_return_ledger_20270420(p_order_id);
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

-- (returns) A return credit reduces the sale whose posted line it reverses, whatever its own header says, so the sales
-- its lines reverse settle too when it starts or stops counting (a void puts their commission back; Sol r3 HIGH 5), and
-- when its lines are deleted (a hard delete takes the lines with it).
CREATE FUNCTION public._credit_settles_source_sales_20270420()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    PERFORM public._settle_order_commission_20270306(s.order_id)
       FROM (SELECT DISTINCT si.order_id FROM invoice_items cl
               JOIN invoice_items src ON src.id = cl.return_credit_source_item_id
               JOIN invoices si ON si.id = src.invoice_id
              WHERE cl.invoice_id = NEW.id AND si.order_id IS NOT NULL
              ORDER BY 1) s;
  ELSE
    PERFORM public._settle_order_commission_20270306(s.order_id)
       FROM (SELECT DISTINCT si.order_id FROM old_lines cl
               JOIN invoice_items src ON src.id = cl.return_credit_source_item_id
               JOIN invoices si ON si.id = src.invoice_id
              WHERE si.order_id IS NOT NULL
              ORDER BY 1) s;
  END IF;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION public._credit_settles_source_sales_20270420() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER invoices_credit_settles_source_sales_20270420
  AFTER UPDATE OF status, deleted_at, invoice_type ON public.invoices
  FOR EACH ROW
  WHEN ((OLD.invoice_type = 'credit_memo' AND OLD.status IN ('posted', 'overdue', 'paid') AND OLD.deleted_at IS NULL)
          IS DISTINCT FROM
        (NEW.invoice_type = 'credit_memo' AND NEW.status IN ('posted', 'overdue', 'paid') AND NEW.deleted_at IS NULL))
  EXECUTE FUNCTION public._credit_settles_source_sales_20270420();
CREATE TRIGGER invoice_items_credit_delete_settles_20270420
  AFTER DELETE ON public.invoice_items
  REFERENCING OLD TABLE AS old_lines
  FOR EACH STATEMENT
  EXECUTE FUNCTION public._credit_settles_source_sales_20270420();

-- (returns) A sale or commission row with a take-back on record is never hard-deleted: its billed share would leave
-- the months it was earned in while its take-backs stayed, so a closed month would move (Sol r4 HIGH 3). Void or
-- cancel it instead (Taha, 8 Dec). Nothing waits for a lock here, so a delete can't deadlock a credit (Sol r4 HIGH 4).
CREATE FUNCTION public._commission_takeback_refuses_delete_20270420()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM commission_return_takebacks t
              WHERE CASE WHEN TG_TABLE_NAME = 'orders' THEN t.order_id ELSE t.commission_id END = OLD.id) THEN
    RAISE EXCEPTION 'COMMISSION_TAKEBACK_DELETE_REFUSED: % % has commission take-backs on record; void or cancel it instead',
      TG_TABLE_NAME, OLD.id;
  END IF;
  RETURN OLD;
END
$function$;
REVOKE ALL ON FUNCTION public._commission_takeback_refuses_delete_20270420() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER commissions_takeback_refuses_delete_20270420
  BEFORE DELETE ON public.commissions
  FOR EACH ROW EXECUTE FUNCTION public._commission_takeback_refuses_delete_20270420();
CREATE TRIGGER orders_takeback_refuses_delete_20270420
  BEFORE DELETE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public._commission_takeback_refuses_delete_20270420();

-- 5. The profit reports take the return back in the month it happens (20270206110000's body; (returns) hunks new) ---
CREATE OR REPLACE FUNCTION public._report_commission_cents_20270203(p_start date, p_end date)
 RETURNS TABLE(earned_cents bigint, paid_count bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Per commission: recognized(d) = its billed part through day d of its amount before returns (commission_amount +
  -- returned_cents), less (returns) its take-backs dated through day d (commission_return_takebacks, append-only,
  -- written by the settle; paid rows too: a paid rep's take-back is M16's, the reports follow the rule), in whole cents,
  -- and every take-back of a row no longer counted, in its own month; the period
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
    SELECT c.id, c.status,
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
    UNION ALL
    -- (returns) take-backs of a row the reports no longer count (deleted, replaced by Fix Delivery, hard-deleted): each
    -- stays in its own month, and the ledger gives it back in the month the row stopped counting (Sol r3 HIGH 2)
    SELECT NULL, -sum(t.cents)
      FROM public.commission_return_takebacks t
     WHERE t.recognized_on BETWEEN p_start AND p_end
       AND NOT EXISTS (SELECT 1 FROM parts p WHERE p.id = t.commission_id)
  )
  -- paid_count: paid commissions with an amount in this period (the same rows the dollar figure counts)
  -- a missing start or end date is no range: 0, as revenue and cost are
  SELECT COALESCE(sum(x.cents), 0)::bigint, count(*) FILTER (WHERE x.status = 'paid' AND x.cents <> 0)::bigint
    FROM periods x
   WHERE p_start IS NOT NULL AND p_end IS NOT NULL;
$function$;

-- 6. Sales that already have a credited return: settled once, in sale order; their take-backs are dated today, in the
-- open month, so no closed month changes (Taha, 8 Dec, option A; Sol r3 HIGH 6, MED 9 and 21) ---------------------
DO $existing$
DECLARE
  v_order uuid;
  v_moved int := 0;
BEGIN
  FOR v_order IN SELECT DISTINCT r.order_id FROM public._order_returned_cents_20270420(NULL) r ORDER BY 1 LOOP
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
                    'public._commission_return_ledger_20270420(uuid)'::regprocedure,
                    'public._order_billed_cents_20270420(uuid,date)'::regprocedure,
                    'public._commission_return_takebacks_append_only_20270420()'::regprocedure,
                    'public._credit_settles_source_sales_20270420()'::regprocedure,
                    'public._commission_takeback_refuses_delete_20270420()'::regprocedure,
                    'public._commission_returned_cents_follows_writer_20270420()'::regprocedure)
                  AND p.proacl IS DISTINCT FROM ARRAY['postgres=X/postgres']::aclitem[])
     OR (SELECT count(*) FROM pg_trigger
          WHERE NOT tgisinternal AND tgenabled = 'O'
            AND (tgrelid, tgname) IN (('public.invoices'::regclass, 'invoices_credit_settles_source_sales_20270420'),
                                      ('public.invoice_items'::regclass, 'invoice_items_credit_delete_settles_20270420'),
                                      ('public.commissions'::regclass, 'commissions_takeback_refuses_delete_20270420'),
                                      ('public.orders'::regclass, 'orders_takeback_refuses_delete_20270420'),
                                      ('public.commissions'::regclass, 'commissions_returned_cents_follows_writer_20270420'),
                                      ('public.commission_return_takebacks'::regclass, 'commission_return_takebacks_append_only'),
                                      ('public.commission_return_takebacks'::regclass, 'commission_return_takebacks_no_truncate'))) <> 7
     OR EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.commission_return_takebacks'::regclass AND contype = 'f')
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
