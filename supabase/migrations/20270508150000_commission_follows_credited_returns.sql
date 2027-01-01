-- A credited return takes back its share of the sale's commission, in the commission rows and in the profit reports.
-- STATUS: NOT APPLIED. Apply status is tracked only in
-- docs/reference/migrations.d/20270508150000_commission_follows_credited_returns.md. Re-read the live ledger first.
--
-- ORIGIN: designed and first written by Muhammad Taha Khan (branch taha/commission-credited-returns at 4304769aba,
-- 2026-12-10, never opened as a PR). Carried onto current Dev on 2027-01-01 with the changes listed in the contract,
-- docs/plans/2027-01-01-credited-return-commission-CONTRACT.md. Object names keep his _20270420 suffix.
--
-- WHY (Mason, 2026-08-09, again 2026-11-13 and 2026-12-03: "10 ordered, 6 billed, 2 returned -> commission on 4"; KI-13
-- return part, KI-184, issue 4531): a return credit changed no commission row, and the profit reports kept charging the
-- returned product's commission. 20 gal at $7.91 (cost $6.96), 2.5 gal credited: $19.00 stayed pending and charged.
--
-- WHAT:
--   1. _order_returned_cents_20270420 and _order_billed_booked_cents_20270420: the units credited back and the units
--      billed, each at the price they were booked at, which is what the commission was worked out on. So a row gives up
--      the share of the product that came back, whatever the invoice charged (billed below or above the booked price). The
--      reports earn by invoiced cents, so they also need the same units at the invoice line's price. A credit's own cents
--      carry tax and discount; never used.
--   2. commissions.returned_cents: what returns took off the row, so commission_amount + returned_cents is always the
--      row before returns, and voiding the credit puts it back.
--   3. _settle_order_commission_20270306 (M4's settle, where every order commission writer and posting already ends):
--      M4's arithmetic unchanged on the amounts before returns, then the returned share of the sale comes off: the cents
--      taken are rounded once and split by largest remainder. Paid or batched rows never move (M4; recovering commission
--      already paid is M16's).
--   4. commission_return_takebacks: append-only, what the reports take back and when. Each change is a new row, dated the
--      day it happens (Mason, 2027-01-01; Taha, 2026-12-08), or the day of a bill or credit dated later than that. Nothing
--      is ever written on an earlier day, so no past month, closed or open, changes (M7). A credit voided in a later month
--      gives its cents back in that later month.
--   5. _report_commission_cents_20270203 (Bottom Line P&L, Monthly Summary, the Close receipt): an order commission
--      earns its billed share of the row before returns, less its take-backs dated in the period. Paid rows too.
--   6. Sales that already have a credited return are settled once; their take-backs are dated the day of the apply.
--
-- EXAMPLES: the sale above: $16.62 on a $16.62 base, and the P&L earns $16.62. 100 gal at $10 (cost $6), 60/40, 60
-- billed, 20 returned: $240 / $160 becomes $192 / $128 and the P&L earns $160 (commission on 40 gal).
--
-- NOT CHANGED: return, credit, invoice and posting functions or triggers; field-job commission; payouts (off until M16);
-- credits that name no sale line; returns of units never billed ($0, no memo).
-- KNOWN LIMITS: a row paid or batched keeps its amount, both when product comes back after it is paid and when a credit that
-- had reduced it is voided after it is paid; settling either with the rep is M16's. The billed share itself is still worked out
-- from today's booked total and base, as since 20270206110000, so a later discount or Cancel Remaining can still move a
-- closed month's billed commission; the take-backs here do not. Lines with different margins are prorated by revenue, as
-- M4 and the P&L already do.
--
-- An admin writing a commission row by hand locks the row before its sale, the other way round from a credit: at the same
-- moment PostgreSQL can cancel one of the two, whole; it is done again.
--
-- ROLLBACK: scripts/smoke/commission-follows-credited-returns-reverse.sql, as its own reviewed migration, proven by
-- scripts/smoke/prove-commission-follows-credited-returns-real-schema.mjs. It stops by name if a closed
-- month holds any take-back, then puts the rows back; from then on a fix goes forward as a new migration.
--
-- ORDERING: after 20270308140000_commission_settles_on_posting and 20270409110000_return_credit_invoice_line.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE commission_follows_credited_returns_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

-- The month locks first, as a close takes them (its month, then the tables), so the two can never wait for each other: every
-- month a close could still be working on, and the months ahead a backfilled take-back can be dated in.
SELECT public._lock_accounting_months(ARRAY(
  SELECT g.m::date FROM generate_series(date_trunc('month', now() AT TIME ZONE 'America/Chicago') - interval '36 months',
                                        date_trunc('month', now() AT TIME ZONE 'America/Chicago') + interval '12 months', interval '1 month') AS g(m)), false);
-- Then invoice writers, then the sales (the settle's own lock), then commission rows wait from here, so none
-- starts until this commits and no month closes before the backfill's take-backs commit. Each table is taken once, at the
-- strongest level used below. Reading invoices and sales goes on; reading commissions waits. Each wait is at most 5
-- seconds, then the apply stops with nothing written. Apply at a quiet time: a writer that locked its sale before its
-- invoices (a return credit, Fix Delivery) can deadlock with this; PostgreSQL then cancels one side, nothing half-written.
LOCK TABLE public.accounting_periods IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.invoices IN EXCLUSIVE MODE;
LOCK TABLE public.invoice_items IN EXCLUSIVE MODE;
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
     OR to_regprocedure('public._commission_split_cents_20270420(numeric,uuid[],numeric[],numeric)') IS NOT NULL
     OR to_regclass('public.commission_return_takebacks') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.commissions'::regclass
                   AND attname = 'returned_cents' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_PREFLIGHT: already applied';
  END IF;
  IF to_regprocedure('public._order_commission_base_20270306(uuid)') IS NULL
     OR to_regclass('public.return_item_sources') IS NULL THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_PREFLIGHT: needs M4 (20270308140000) and A2 (20270409110000)';
  END IF;
  -- The two functions re-emitted below, and the M4 functions they rest on, exactly as Dev has them (read 2027-01-01 from
  -- the replay of edaa6a4569; the same at f31b61aeeb).
  SELECT string_agg(f.name, ', ') INTO v_bad
    FROM (VALUES
      ('public._settle_order_commission_20270306(uuid)', 'cab4541d7dfad65ba21d183c9795653e', true,
       ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._invoice_lines_settle_commission_20270306()', 'e7b37ce84c35899aef99ffd030a4f711', true,
       ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._invoice_settles_commission_20270306()', '171244ed0829737d2898d76e862d9d53', true,
       ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._order_commission_base_20270306(uuid)', 'c11a203df1575f41b0e2d59036c678ed', false,
       ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._order_commission_lines_20270306(uuid)', '97e1823be8fc36a3c33b75071b40fe44', false,
       ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._report_billed_part_cents_20270203(numeric,numeric,numeric)', 'd09a5038705872b72f7bf7003c0ccaf3', false,
       ARRAY['postgres=X/postgres', 'service_role=X/postgres']::aclitem[]),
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
  -- The functions that write rows and leave the returns to the settle still call it.
  SELECT string_agg(f.name, ', ') INTO v_bad
    FROM unnest(ARRAY['_insert_commissions_for_order', 'fix_delivery', 'cancel_order', 'void_commission_payment']) AS f(name)
   WHERE NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = f.name)
      OR EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = f.name
                    AND position('_settle_order_commission_20270306' IN p.prosrc) = 0);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'COMMISSION_FOLLOWS_RETURNS_PREFLIGHT: no longer settles: %', v_bad;
  END IF;
  -- M4's three triggers, which this file relies on and does not change (whole definitions, every name qualified).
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
ALTER TABLE public.commissions ADD COLUMN returned_cents bigint NOT NULL DEFAULT 0
  CONSTRAINT commissions_returned_cents_non_negative_chk CHECK (returned_cents >= 0);
-- Readable where the row's other non-cost columns are (commissions is column-carved), as M4's marker.
GRANT SELECT (returned_cents) ON public.commissions TO authenticated;
GRANT REFERENCES (returned_cents) ON public.commissions TO authenticated;
COMMENT ON COLUMN public.commissions.returned_cents IS
  'Cents credited returns took off this row (its amount on its sale''s base before returns, less commission_amount), written by _settle_order_commission_20270306; 0 when no return reduced it. commission_amount + returned_cents is the row before returns. Written only by the settle.';

CREATE FUNCTION public._order_returned_cents_20270420(p_order_id uuid)
 RETURNS TABLE(order_id uuid, credit_date date, returned_cents numeric, counted_cents numeric, invoiced_cents numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Each posted return credit line, on the exact posted sale line it reverses (A2), the units it credits back at two
  -- prices. returned_cents: as booked (their part of the order line's own total, so a line rounded to the cent adds up; a
  -- line with no order line, at its own price), as the commission was worked out. invoiced_cents: as the sale line charged
  -- them, as the P&L earned them. Never the credit's own cents (tax, discount; KI-184). Only lines the P&L counts as
  -- billed. Later billing never changes either. A line is its order line's sale, or with no order line its invoice's
  -- (M4's rule): an older invoice can name no sale itself, or another one. The P&L never earned such an invoice on this
  -- sale, so the reports give nothing back for it here: counted_cents is returned_cents without those, and invoiced_cents leaves them out too.
  -- credit_date: the credit's day, or the day of the invoice it reverses when that is dated later, so nothing is taken back
  -- before the day it was earned.
  -- p_order_id NULL: every sale. Units count at the four decimals an invoice line holds, so a line ordered at 50.00001 is
  -- billed in full at 50. Divided to 120 places and kept to 110, so the one rounding to a cent is exact.
  SELECT COALESCE(oi.order_id, si.order_id), GREATEST(ci.invoice_date, si.invoice_date),
         round(sum(CASE WHEN round(oi.total_units_needed, 4) > 0 THEN round(-cl.quantity * oi.total_price * 100, 120) / round(oi.total_units_needed, 4)
                        WHEN oi.id IS NOT NULL THEN -cl.quantity * oi.price_per_unit * 100
                        ELSE round(s.extended_cents * (-cl.quantity), 120) / s.quantity END), 110),
         round(COALESCE(sum(CASE WHEN round(oi.total_units_needed, 4) > 0 THEN round(-cl.quantity * oi.total_price * 100, 120) / round(oi.total_units_needed, 4)
                        WHEN oi.id IS NOT NULL THEN -cl.quantity * oi.price_per_unit * 100
                        ELSE round(s.extended_cents * (-cl.quantity), 120) / s.quantity END)
                          FILTER (WHERE si.order_id = COALESCE(oi.order_id, si.order_id)), 0), 110),
         round(COALESCE(sum(round(s.extended_cents * (-cl.quantity), 120) / s.quantity)
                          FILTER (WHERE si.order_id = COALESCE(oi.order_id, si.order_id)), 0), 110)
    FROM public.invoice_items cl
    JOIN public.invoices ci ON ci.id = cl.invoice_id
    JOIN public.invoice_items s ON s.id = cl.return_credit_source_item_id
    JOIN public.invoices si ON si.id = s.invoice_id
    LEFT JOIN public.order_items oi ON oi.id = s.order_item_id
   WHERE cl.quantity < 0
     AND ci.invoice_type = 'credit_memo' AND ci.status IN ('posted', 'overdue', 'paid') AND ci.deleted_at IS NULL
     AND s.quantity > 0 AND s.product_id IS NOT NULL AND s.charge_type IS NULL AND s.is_application_fee IS NOT TRUE
     AND COALESCE(oi.order_id, si.order_id) IS NOT NULL
     AND (p_order_id IS NULL OR COALESCE(oi.order_id, si.order_id) = p_order_id)
     AND si.invoice_type IN ('chemical_sale', 'misc_charge') AND si.status IN ('posted', 'overdue', 'paid')
     AND si.deleted_at IS NULL
   GROUP BY COALESCE(oi.order_id, si.order_id), GREATEST(ci.invoice_date, si.invoice_date)
$function$;
REVOKE ALL ON FUNCTION public._order_returned_cents_20270420(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The sale's posted units through a day at the price they were booked at, on the same lines and by the same rule, so what
-- came back is always measured against what was billed. p_counted: only what the P&L counts (the invoice names the sale).
CREATE FUNCTION public._order_billed_booked_cents_20270420(p_order_id uuid, p_through date, p_counted boolean)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(round(sum(x.cents), 110), 0)
    FROM (SELECT CASE WHEN round(oi.total_units_needed, 4) > 0 THEN round(ii.quantity * oi.total_price * 100, 120) / round(oi.total_units_needed, 4)
                      ELSE ii.quantity * oi.price_per_unit * 100 END AS cents, ii.invoice_id, ii.product_id, ii.charge_type, ii.is_application_fee
            FROM public.order_items oi
            JOIN public.invoice_items ii ON ii.order_item_id = oi.id
           WHERE oi.order_id = p_order_id
          UNION ALL
          SELECT ii.extended_cents, ii.invoice_id, ii.product_id, ii.charge_type, ii.is_application_fee
            FROM public.invoices h
            JOIN public.invoice_items ii ON ii.invoice_id = h.id AND ii.order_item_id IS NULL
           WHERE h.order_id = p_order_id) x
    JOIN public.invoices i ON i.id = x.invoice_id
   WHERE x.charge_type IS NULL AND x.is_application_fee IS NOT TRUE AND x.product_id IS NOT NULL
     AND i.invoice_type IN ('chemical_sale', 'misc_charge') AND i.status IN ('posted', 'overdue', 'paid')
     AND i.deleted_at IS NULL AND i.invoice_date <= p_through
     AND (NOT p_counted OR i.order_id = p_order_id)
$function$;
REVOKE ALL ON FUNCTION public._order_billed_booked_cents_20270420(uuid, date, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- p_total_cents split over the rows in proportion to their weights, in whole cents, by largest remainder (ties by row id).
-- p_weight_sum is what a full set weighs (100 for percentages), so a set that weighs less gets its share, rounded once.
CREATE FUNCTION public._commission_split_cents_20270420(p_total_cents numeric, p_ids uuid[], p_weights numeric[], p_weight_sum numeric)
 RETURNS bigint[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT array_agg((floor(r.raw) + CASE WHEN r.remainder_rank <= r.share - r.floored THEN 1 ELSE 0 END)::bigint ORDER BY r.ord)
    FROM (SELECT u.ord, u.raw,
                 row_number() OVER (ORDER BY u.raw - floor(u.raw) DESC, u.id) AS remainder_rank,
                 sum(floor(u.raw)) OVER () AS floored,
                 round(sum(u.raw) OVER ()) AS share
            FROM (SELECT x.id, x.ord, p_total_cents * x.weight / p_weight_sum AS raw
                    FROM unnest(p_ids, p_weights) WITH ORDINALITY AS x(id, weight, ord)) u) r
$function$;
REVOKE ALL ON FUNCTION public._commission_split_cents_20270420(numeric, uuid[], numeric[], numeric) FROM PUBLIC, anon, authenticated, service_role;

-- Every other writer of commission_amount (Cancel Remaining, an order edit, a cancel or void, a payout void) writes the
-- row's amount before returns, or 0, even when it writes the same dollars, so what returns took off it no longer
-- applies (the trigger fires on the column being written, not on a changed value): returned_cents goes back to 0 and
-- the settle that follows takes the returns off again. Fix Delivery's restored copy carries the amount it copies, so it
-- carries that amount's returned_cents too. Without this a writer's fresh amount plus a stale returned_cents would read
-- as a larger amount before returns.
CREATE FUNCTION public._commission_returned_cents_follows_writer_20270420()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- the settle's own write of this sale (it runs as the owner; the flag alone is not enough)
  IF current_setting('crx.commission_return_settle', true) = NEW.order_id::text
     AND current_user = (SELECT pg_get_userbyid(p.proowner) FROM pg_proc p
                          WHERE p.oid = 'public._settle_order_commission_20270306(uuid)'::regprocedure) THEN
    RETURN NEW;
  END IF;
  IF TG_NARGS > 0 THEN  -- another write names returned_cents, even at the value it has
    RAISE EXCEPTION 'COMMISSION_RETURNED_CENTS_BY_SETTLE_ONLY: what returns took off a commission row is worked out, never typed in';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.replaces_commission_id IS NOT NULL THEN
      NEW.returned_cents := COALESCE((SELECT r.returned_cents FROM public.commissions r
                                       WHERE r.id = NEW.replaces_commission_id
                                         AND r.commission_amount = round(NEW.commission_amount, 2)), 0);
    ELSE
      NEW.returned_cents := 0;
    END IF;
  ELSIF NEW.status = 'paid' AND round(NEW.commission_amount, 2) = OLD.commission_amount THEN
    NULL;  -- the settle never comes back to a paid row, so the same dollars written again must not lose its record
  ELSE
    -- any write of the amount, even of the same dollars (Cancel Remaining can write what a return left)
    NEW.returned_cents := 0;
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public._commission_returned_cents_follows_writer_20270420() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER commissions_returned_cents_follows_writer_20270420
  BEFORE INSERT OR UPDATE OF commission_amount ON public.commissions
  FOR EACH ROW EXECUTE FUNCTION public._commission_returned_cents_follows_writer_20270420();
-- A statement that names returned_cents is refused, changed or not: written back beside an unchanged amount it would
-- otherwise read as a fresh amount, and the return would come off twice. (Runs before the one above, by name.)
CREATE TRIGGER commissions_returned_cents_by_settle_only_20270420
  BEFORE UPDATE OF returned_cents ON public.commissions
  FOR EACH ROW EXECUTE FUNCTION public._commission_returned_cents_follows_writer_20270420('named');

-- The append-only take-back ledger the reports read, and what it is worked out from ------------------------------------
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
  commission_id uuid NOT NULL,  -- no foreign key: a take-back outlives its row (see the delete guard below)
  recognized_on date NOT NULL,
  cents bigint NOT NULL CHECK (cents <> 0),
  created_by uuid DEFAULT auth.uid(),  -- whoever was signed in when it was written; empty when nobody was (the apply, the server role)
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE public.commission_return_takebacks IS
  'Append-only. Each change to what credited returns take back from an order commission row, in cents, dated the day it is written (America/Chicago), or the later day of the bill or credit it belongs to. A void, Fix Delivery, a deleted or replaced row, a rebase or the apply''s backfill is a new row, never an edit and never on an earlier day, so no past month''s total changes. Written only by _commission_return_ledger_20270420; the profit reports sum it by date.';
CREATE INDEX commission_return_takebacks_commission_day ON public.commission_return_takebacks (commission_id, recognized_on);
CREATE INDEX commission_return_takebacks_order ON public.commission_return_takebacks (order_id);
CREATE INDEX commission_return_takebacks_day ON public.commission_return_takebacks (recognized_on);
ALTER TABLE public.commission_return_takebacks ENABLE ROW LEVEL SECURITY;
CREATE POLICY commission_return_takebacks_admin_select ON public.commission_return_takebacks
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.is_active AND p.role = 'admin'));
REVOKE ALL ON TABLE public.commission_return_takebacks FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
REVOKE ALL ON SEQUENCE public.commission_return_takebacks_id_seq FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
-- Default privileges can give a new table to other logins on production: take those back too.
DO $strip_grants$
DECLARE v_role regrole;
BEGIN
  FOR v_role IN SELECT DISTINCT a.grantee::regrole FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'public.commission_return_takebacks'::regclass AND a.grantee <> c.relowner AND a.grantee <> 0
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.commission_return_takebacks FROM %s', v_role);
  END LOOP;
END
$strip_grants$;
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

-- Brings every order commission row of the sale to its take-back, writing each change as a new row. What a row's
-- take-back is, as of a day, from the billing and credits dated through that day:
--   * the sale billed in full by then: the row's share of the units that came back, at their booked price. With nothing
--     dated later, exactly the cents the row gave up (returned_cents), so the reports earn the row to the cent, and go on
--     earning it once it is paid. A row paid before the return gave up nothing, so its share is taken back here;
--   * otherwise: what the reports earn on the row's billed part, less what they would earn had the returned units never
--     been invoiced, so a sale with everything billed returned earns zero, and lines repriced differently each give back
--     their own part. Billed above the whole booking, the share of the invoiced cents that came back comes off the capped
--     part, so billing over the booking never absorbs a return;
--   * a row they no longer count (deleted, replaced by Fix Delivery): zero.
-- Which of the two a day uses depends only on what is dated through it, so a later credit never re-prices an earlier one.
-- It looks at today, then at each later day that has billing, a credit or a take-back. Whatever today is missing is written
-- today, whichever day the credit or void belongs to; a bill or credit dated later gets its own change on its own day, so
-- billing dated next month never releases a take-back this month. Earlier days are never written. Today is read from the
-- clock, not the transaction start, and each day is checked open under the month lock a close takes, so a change is never
-- written into a closed month. The clock is read again once that lock is held: if the day being written has passed by then,
-- it starts over on the new day, so an entry is never dated before the moment it is written. Callers hold the sale lock.
CREATE FUNCTION public._commission_return_ledger_20270420(p_order_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_booked numeric;
  v_take numeric;   -- the booked units the settle took off the rows
  v_billed numeric;
  v_returned numeric;
  v_back numeric;   -- the returned units at the price they were invoiced at
  v_part numeric;   -- the billed units at their booked price, capped at the booked total
  v_left numeric;   -- the same, less what came back
  v_full boolean;   -- billed in full by this day
  v_ids uuid[];
  v_cents bigint[];
  v_now timestamptz := clock_timestamp();
  v_today date := (v_now AT TIME ZONE 'America/Chicago')::date;
  v_day date;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public._order_returned_cents_20270420(p_order_id) r WHERE r.counted_cents <> 0 OR r.invoiced_cents <> 0)
     AND NOT EXISTS (SELECT 1 FROM public.commission_return_takebacks t WHERE t.order_id = p_order_id) THEN
    RETURN;  -- a sale with no return the reports count
  END IF;
  SELECT CASE WHEN o.total_price < 1e15 THEN round(o.total_price * 100) END INTO v_booked
    FROM public.orders o WHERE o.id = p_order_id;
  v_billed := public._order_billed_booked_cents_20270420(p_order_id, 'infinity', false);
  SELECT COALESCE(sum(r.returned_cents), 0) INTO v_returned FROM public._order_returned_cents_20270420(p_order_id) r;
  v_take := LEAST(v_billed, v_booked) - LEAST(GREATEST(v_billed - v_returned, 0), v_booked);
  <<whole_sale>>
  LOOP
    FOR v_day IN
      SELECT v_today
      UNION
      SELECT x.d FROM (
        SELECT i.invoice_date FROM public.invoices i
         WHERE i.order_id = p_order_id AND i.deleted_at IS NULL
           AND i.invoice_type IN ('chemical_sale', 'misc_charge') AND i.status IN ('posted', 'overdue', 'paid')
        UNION ALL
        SELECT r.credit_date FROM public._order_returned_cents_20270420(p_order_id) r
        UNION ALL
        SELECT t.recognized_on FROM public.commission_return_takebacks t WHERE t.order_id = p_order_id) AS x(d)
       WHERE x.d > v_today
      ORDER BY 1
    LOOP
      v_billed := public._order_billed_cents_20270420(p_order_id, v_day);
      SELECT COALESCE(sum(r.counted_cents), 0), COALESCE(sum(r.invoiced_cents), 0) INTO v_returned, v_back
        FROM public._order_returned_cents_20270420(p_order_id) r WHERE r.credit_date <= v_day;
      v_part := public._order_billed_booked_cents_20270420(p_order_id, v_day, true);
      v_left := LEAST(GREATEST(v_part - v_returned, 0), v_booked);
      v_part := LEAST(v_part, v_booked);
      v_full := v_booked > 0 AND v_billed >= v_booked AND v_part >= v_booked;
      v_ids := NULL;
      SELECT array_agg(k.id ORDER BY k.id), array_agg((x.target - d.done)::bigint ORDER BY k.id)
        INTO v_ids, v_cents
        FROM (SELECT c.id FROM public.commissions c WHERE c.order_id = p_order_id AND c.invoice_id IS NULL
              UNION
              SELECT t.commission_id FROM public.commission_return_takebacks t WHERE t.order_id = p_order_id) k
        -- counted as the reports count it; anything else (deleted, replaced, moved to another sale): target 0. Only this
        -- sale's own entries count as done, so a row moved between sales is given back here and taken back there.
        LEFT JOIN public.commissions c
          ON c.id = k.id AND c.order_id = p_order_id AND c.invoice_id IS NULL AND c.deleted_at IS NULL
         AND (c.status <> 'cancelled' OR NOT EXISTS (SELECT 1 FROM public.commissions r WHERE r.replaces_commission_id = c.id))
        CROSS JOIN LATERAL (SELECT COALESCE(sum(t.cents), 0) AS done FROM public.commission_return_takebacks t
                             WHERE t.order_id = p_order_id AND t.commission_id = k.id AND t.recognized_on <= v_day) d
        CROSS JOIN LATERAL (SELECT c.commission_amount * 100 + c.returned_cents AS whole,
                                   c.status = 'pending' AND NOT EXISTS (
                                     SELECT 1 FROM public.commission_payment_items cpi
                                       JOIN public.commission_payments cp ON cp.id = cpi.commission_payment_id
                                      WHERE cpi.commission_id = c.id AND cp.status <> 'voided') AS moves) w
        CROSS JOIN LATERAL (SELECT w.whole * (v_part - v_left) / NULLIF(v_booked, 0) AS share) h
        CROSS JOIN LATERAL (
          SELECT CASE
                   WHEN c.id IS NULL OR (v_returned <= 0 AND v_back <= 0) OR COALESCE(v_booked, 0) <= 0 OR v_billed <= 0 THEN 0
                   WHEN v_full AND v_part <= v_left THEN 0  -- every credit voided
                   -- A row the settle moves gave up exactly returned_cents for the units that are back by this day.
                   WHEN v_full AND w.moves AND v_part - v_left = v_take THEN c.returned_cents
                   -- A paid or batched row that a return reduced keeps its cents while its share is still about what it gave
                   -- up: a split row can sit up to a cent and a half from its own share (the pool's rounding and the row's).
                   WHEN v_full AND NOT w.moves AND c.returned_cents > 0 AND abs(h.share - c.returned_cents) < 1.5 THEN c.returned_cents
                   WHEN v_full THEN round(round(h.share, 100))
                   ELSE public._report_billed_part_cents_20270203(w.whole, v_billed, v_booked)
                      - round(round(w.whole * LEAST(v_billed, v_booked) * GREATEST(v_billed - v_back, 0) / v_billed / v_booked, 100))
                 END AS target) x
       WHERE x.target <> d.done;
      IF v_ids IS NOT NULL THEN
        PERFORM public._lock_accounting_months(ARRAY[v_day], false);  -- the month lock a close takes, waited for
        v_now := clock_timestamp();
        IF (v_now AT TIME ZONE 'America/Chicago')::date > v_day THEN
          v_today := (v_now AT TIME ZONE 'America/Chicago')::date;
          CONTINUE whole_sale;
        END IF;
        PERFORM public.check_period_open(v_day);  -- refused if the month is closed
        INSERT INTO public.commission_return_takebacks (order_id, commission_id, recognized_on, cents, created_at)
        SELECT p_order_id, u.id, v_day, u.cents, v_now FROM unnest(v_ids, v_cents) AS u(id, cents);
      END IF;
    END LOOP;
    EXIT;
  END LOOP;
END
$function$;
REVOKE ALL ON FUNCTION public._commission_return_ledger_20270420(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 2. The settle --------------------------------------------------------------------------------------------------
-- 20270308140000's body, in two steps. Step 1 is M4's own arithmetic, unchanged, run on each row's amount BEFORE
-- returns (commission_amount + returned_cents) and the sale's base before returns. Step 2 (marked (returns)) takes the
-- credited returns off. On a sale that never had a return credit, step 2 does nothing and this is M4's settle exactly.
CREATE OR REPLACE FUNCTION public._settle_order_commission_20270306(p_order_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_profit numeric;
  v_price numeric;
  v_gross numeric;         -- the sale's base before returns (M4's base)
  v_gross_cents bigint;
  v_discounted boolean;
  v_whole boolean;
  v_ids uuid[];
  v_pcts numeric[];
  v_governed boolean[];    -- M4 sets this row's amount (a posted discount, or its marker); otherwise its writer did
  v_own bigint[];          -- each row's stored amount before returns, in cents
  v_new numeric[];
  v_moving uuid[];
  v_locked uuid[] := '{}';
  v_count int;
  v_pool bigint;
  -- (returns)
  v_touched boolean;
  v_booked numeric;
  v_billed numeric;
  v_returned numeric;
  v_take numeric := 0;
  v_base numeric;          -- the sale's base after returns
  v_before bigint[];       -- each row's amount before returns as step 1 leaves it, in cents
  v_total bigint;
  v_off bigint[];          -- what returns take off each row, in cents
BEGIN
  IF p_order_id IS NULL THEN
    RETURN 0;
  END IF;
  -- The sale lock first, waited for (after the invoice row on an invoice update, the house order for invoice writers),
  -- then everything is read under it, so two posts or credits of one sale settle one after the other on what the first
  -- committed.
  SELECT COALESCE(total_profit, 0), total_price INTO v_profit, v_price FROM orders WHERE id = p_order_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  -- A legacy non-finite profit or booked total can't be settled; leave the sale exactly as it is.
  IF NOT (v_profit > -1e15 AND v_profit < 1e15) OR NOT (v_price < 1e15) THEN
    RETURN 0;
  END IF;
  v_gross := public._order_commission_base_20270306(p_order_id);
  v_gross_cents := round(GREATEST(v_gross, 0) * 100)::bigint;
  v_discounted := v_gross IS DISTINCT FROM round(v_profit, 2);

  -- (returns) Has a return credit ever named a line of this sale? Voided ones count, so a void finds every row back.
  v_touched := EXISTS (SELECT 1 FROM invoices si
                         JOIN invoice_items s ON s.invoice_id = si.id
                         JOIN invoice_items cl ON cl.return_credit_source_item_id = s.id
                        WHERE si.order_id = p_order_id)
            OR EXISTS (SELECT 1 FROM order_items oi
                         JOIN invoice_items s ON s.order_item_id = oi.id
                         JOIN invoice_items cl ON cl.return_credit_source_item_id = s.id
                        WHERE oi.order_id = p_order_id)
            OR EXISTS (SELECT 1 FROM commissions c WHERE c.order_id = p_order_id AND c.returned_cents <> 0)
            OR EXISTS (SELECT 1 FROM commission_return_takebacks t WHERE t.order_id = p_order_id);
  v_base := v_gross;
  IF v_touched THEN
    -- What returns take, of the booked total: the billed units less the units that came back, at their booked price, each
    -- capped at the booked total. 10 ordered, 6 billed, 2 returned takes 2 of 10, at any invoice price.
    v_booked := round(v_price * 100);
    v_billed := public._order_billed_booked_cents_20270420(p_order_id, 'infinity', false);
    SELECT COALESCE(sum(r.returned_cents), 0) INTO v_returned FROM public._order_returned_cents_20270420(p_order_id) r;
    IF v_returned > 0 AND v_booked > 0 THEN
      v_take := LEAST(v_billed, v_booked) - LEAST(GREATEST(v_billed - v_returned, 0), v_booked);
    END IF;
    IF v_take > 0 THEN
      -- The cents taken are rounded, never the cents left, here and for the rows below, so the two always agree. (The
      -- inner 100 places only put back a true half cent that a repeating decimal left a hair under; a real amount just
      -- below a half is far further from it than that, so it still rounds down.)
      v_base := round(v_gross - round(round(v_gross * 100 * v_take / v_booked, 100)) / 100, 2);
    END IF;
  END IF;

  LOOP
    -- The rows this may move: pending, in no live payout batch.
    SELECT array_agg(c.id ORDER BY c.id), array_agg(c.split_percentage ORDER BY c.id),
           array_agg(v_discounted OR c.discount_settled_at IS NOT NULL ORDER BY c.id),
           array_agg(round(c.commission_amount * 100)::bigint + c.returned_cents ORDER BY c.id)
      INTO v_ids, v_pcts, v_governed, v_own
      FROM commissions c
     WHERE c.order_id = p_order_id AND c.deleted_at IS NULL AND c.status = 'pending'
       AND NOT EXISTS (SELECT 1 FROM commission_payment_items cpi
                         JOIN commission_payments cp ON cp.id = cpi.commission_payment_id
                        WHERE cpi.commission_id = c.id AND cp.status <> 'voided')
       -- No posted discount: only rows this file once moved onto a discount go back to the plain profit; rows it never
       -- moved belong to their writers, whatever base they sit on. (returns) A return moves every pending row.
       AND (v_discounted OR c.discount_settled_at IS NOT NULL OR (v_touched AND c.invoice_id IS NULL));
    IF v_ids IS NULL THEN
      IF v_touched THEN PERFORM public._commission_return_ledger_20270420(p_order_id); END IF;  -- (returns) paid and batched rows too
      RETURN 0;
    END IF;
    v_whole := NOT EXISTS (SELECT 1 FROM commissions c
                            WHERE c.order_id = p_order_id AND c.deleted_at IS NULL AND c.status <> 'cancelled'
                              AND c.id <> ALL (v_ids));

    -- Step 1: each row before returns.
    IF v_whole THEN
      -- The whole live set is pending: every governed row exactly its share of the base, the set by largest remainder,
      -- so rows settled one at a time (payouts voided in turn) always add up. A writer's row keeps its own amount.
      SELECT array_agg(CASE WHEN g.gov THEN g.cents ELSE g.own END ORDER BY g.o)
        INTO v_before
        FROM unnest(public._commission_split_cents_20270420(v_gross_cents, v_ids, v_pcts, 100), v_governed, v_own)
             WITH ORDINALITY AS g(cents, gov, own, o);
    ELSE
      -- Some rows are paid, batched or left to their writers. Only governed rows whose stored base differs move (or an
      -- unmarked row on a discount), so an unchanged base moves no cent. (returns) With a return the stored base is
      -- the one after it, so every governed row is worked out again.
      SELECT array_agg(c.id ORDER BY c.id) INTO v_moving
        FROM commissions c JOIN unnest(v_ids, v_governed) AS r(id, gov) ON r.id = c.id
       WHERE r.gov AND (v_touched OR c.order_profit IS DISTINCT FROM v_gross
                        OR (v_discounted AND c.discount_settled_at IS NULL));
      -- When every row that stays (pending ones already on the base included) sits on this same base, the moving rows
      -- share what is left of the set's exact total by largest remainder, never more, so a frozen row on the same base
      -- or a tie with a pending row can't make the set a cent over; otherwise each moving row is its own share (the
      -- edit paths' rule).
      -- (returns) A row paid after a return keeps the base it was paid on; it still sits on this one.
      SELECT CASE WHEN bool_and(o.order_profit = v_gross
                                OR (o.returned_cents <> 0 AND abs(o.commission_amount + o.returned_cents / 100.0
                                      - public.compute_commission_amount(v_gross, o.split_percentage)) < 0.05))
               THEN round(v_gross_cents * (SELECT sum(a.split_percentage) FROM commissions a
                                            WHERE a.order_id = p_order_id AND a.deleted_at IS NULL AND a.status <> 'cancelled') / 100)
                    - sum(round(o.commission_amount * 100) + o.returned_cents)
             END
        INTO v_pool
        FROM commissions o
       WHERE o.order_id = p_order_id AND o.deleted_at IS NULL AND o.status <> 'cancelled'
         AND o.id <> ALL (COALESCE(v_moving, '{}'));
      IF v_pool IS NOT NULL THEN
        -- Non-moving rows get NULL here and keep their own amount. k = the pool less every moving row's floor. k >= 0:
        -- one cent each to the k largest remainders (never more). k < 0 (staying rows already rounded up): the pool
        -- itself is shared in proportion to the moving rows' shares, by largest remainder, so the moving rows add up to
        -- exactly the pool and none goes below zero; the set never ends above the rule's total.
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
                               FROM (SELECT y.id, v_gross_cents * y.pct / 100 AS raw,
                                            v_pool - sum(floor(v_gross_cents * y.pct / 100)) OVER () AS k,
                                            sum(floor(v_gross_cents * y.pct / 100)) OVER () AS floored,
                                            sum(v_gross_cents * y.pct / 100) OVER () AS total,
                                            count(*) OVER () AS n
                                       FROM unnest(v_ids, v_pcts) AS y(id, pct) WHERE y.id = ANY (v_moving)) u) f) r
            ON r.id = x.id;
      ELSE
        SELECT array_agg(CASE WHEN x.id = ANY (v_moving) THEN public.compute_commission_amount(v_gross, x.pct) END ORDER BY x.id)
          INTO v_new
          FROM unnest(v_ids, v_pcts) AS x(id, pct);
      END IF;
      SELECT array_agg(COALESCE(round(x.amount * 100)::bigint, x.own) ORDER BY x.o)
        INTO v_before
        FROM unnest(v_new, v_own) WITH ORDINALITY AS x(amount, own, o);
    END IF;

    -- Step 2 (returns): what returns take off these rows together, in whole cents, split by largest remainder in
    -- proportion to each row, so the rows add up exactly and none goes below zero.
    SELECT sum(b) INTO v_total FROM unnest(v_before) AS b;
    IF v_take > 0 AND v_total > 0 THEN
      v_off := public._commission_split_cents_20270420(round(round(v_total * v_take / v_booked, 100)), v_ids, v_before::numeric[], v_total);
    ELSE
      v_off := array_fill(0::bigint, ARRAY[cardinality(v_ids)]);
    END IF;

    SELECT array_agg(c.id ORDER BY c.id) INTO v_moving
      FROM commissions c
      JOIN unnest(v_ids, v_before, v_off, v_governed, v_pcts) AS r(id, before, off, gov, pct) ON r.id = c.id
     WHERE c.commission_amount IS DISTINCT FROM (r.before - r.off) / 100.0
        OR c.returned_cents IS DISTINCT FROM r.off
        -- A row already on the discounted base but never marked (a legacy row the backfill finds) is marked now, so it
        -- goes back on an unpost.
        OR (v_discounted AND c.discount_settled_at IS NULL)
        -- The stored base follows the sale's, except on a row its writer priced on some other base (its amount is not
        -- its share of this one): there the base is the writer's record, and a return leaves it alone.
        OR (c.order_profit IS DISTINCT FROM v_base
            AND (r.gov OR abs(r.before / 100.0 - public.compute_commission_amount(v_gross, r.pct)) < 0.05));
    IF v_moving IS NULL THEN
      IF v_touched THEN PERFORM public._commission_return_ledger_20270420(p_order_id); END IF;  -- (returns)
      RETURN 0;
    END IF;
    EXIT WHEN v_moving <@ v_locked;
    -- Lock only the rows that move, then decide again: a row a payout took meanwhile drops out, and only locked rows
    -- are written.
    PERFORM 1 FROM commissions WHERE id = ANY (v_moving) AND id <> ALL (v_locked) ORDER BY id FOR UPDATE;
    v_locked := v_locked || ARRAY(SELECT unnest(v_moving) EXCEPT SELECT unnest(v_locked));
  END LOOP;

  PERFORM set_config('crx.commission_return_settle', p_order_id::text, true);  -- (returns) this write keeps returned_cents
  UPDATE commissions c
     SET order_profit = CASE WHEN r.gov OR abs(r.before / 100.0 - public.compute_commission_amount(v_gross, r.pct)) < 0.05
                          THEN v_base ELSE c.order_profit END,
         commission_amount = (r.before - r.off) / 100.0,
         discount_settled_at = CASE WHEN v_discounted THEN now() END,
         returned_cents = r.off
    FROM unnest(v_ids, v_before, v_off, v_governed, v_pcts) AS r(id, before, off, gov, pct)
   WHERE c.id = r.id AND c.id = ANY (v_moving);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM set_config('crx.commission_return_settle', 'off', true);
  IF v_touched THEN PERFORM public._commission_return_ledger_20270420(p_order_id); END IF;  -- (returns)
  RETURN v_count;
END
$function$;

-- 3. A return credit settles the sales its lines reverse ------------------------------------------------------------
-- When its lines are added (a return credit is born posted and gets its lines right after), when it is voided, deleted
-- or otherwise starts or stops counting, and when its lines are deleted (a hard delete takes the lines with it). The
-- sale is found through the line credited (its order line's, else its invoice's), whatever the memo's header says. M4's own triggers are not changed.
CREATE FUNCTION public._credit_settles_source_sales_20270420()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_orders uuid[];
BEGIN
  IF TG_TABLE_NAME = 'invoices' THEN
    SELECT array_agg(DISTINCT COALESCE(oi.order_id, si.order_id) ORDER BY COALESCE(oi.order_id, si.order_id)) INTO v_orders
      FROM invoice_items cl
      JOIN invoice_items s ON s.id = cl.return_credit_source_item_id
      JOIN invoices si ON si.id = s.invoice_id
      LEFT JOIN order_items oi ON oi.id = s.order_item_id
     WHERE cl.invoice_id = NEW.id AND COALESCE(oi.order_id, si.order_id) IS NOT NULL;
  ELSIF TG_OP = 'INSERT' THEN
    SELECT array_agg(DISTINCT COALESCE(oi.order_id, si.order_id) ORDER BY COALESCE(oi.order_id, si.order_id)) INTO v_orders
      FROM new_lines cl
      JOIN invoices ci ON ci.id = cl.invoice_id
      JOIN invoice_items s ON s.id = cl.return_credit_source_item_id
      JOIN invoices si ON si.id = s.invoice_id
      LEFT JOIN order_items oi ON oi.id = s.order_item_id
     WHERE ci.invoice_type = 'credit_memo' AND ci.status IN ('posted', 'overdue', 'paid') AND ci.deleted_at IS NULL
       AND COALESCE(oi.order_id, si.order_id) IS NOT NULL;
  ELSE
    SELECT array_agg(DISTINCT COALESCE(oi.order_id, si.order_id) ORDER BY COALESCE(oi.order_id, si.order_id)) INTO v_orders
      FROM old_lines cl
      JOIN invoice_items s ON s.id = cl.return_credit_source_item_id
      JOIN invoices si ON si.id = s.invoice_id
      LEFT JOIN order_items oi ON oi.id = s.order_item_id
     WHERE COALESCE(oi.order_id, si.order_id) IS NOT NULL;
  END IF;
  FOR i IN 1 .. COALESCE(cardinality(v_orders), 0) LOOP
    PERFORM public._settle_order_commission_20270306(v_orders[i]);
  END LOOP;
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
CREATE TRIGGER invoice_items_credit_insert_settles_20270420
  AFTER INSERT ON public.invoice_items
  REFERENCING NEW TABLE AS new_lines
  FOR EACH STATEMENT
  EXECUTE FUNCTION public._credit_settles_source_sales_20270420();
CREATE TRIGGER invoice_items_credit_delete_settles_20270420
  AFTER DELETE ON public.invoice_items
  REFERENCING OLD TABLE AS old_lines
  FOR EACH STATEMENT
  EXECUTE FUNCTION public._credit_settles_source_sales_20270420();

-- (returns) A sale or commission row with a take-back on record is never hard-deleted: its billed share would leave
-- the months it was earned in while its take-backs stayed, so a closed month would move. Void or
-- cancel it instead (Taha, 8 Dec). Nothing waits for a lock here, so a delete can't deadlock a credit.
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

-- (returns) An admin can add or write a commission row directly (no screen does). On a sale with a credited return that
-- would leave the rows or the reports on the old figures until the sale's next settle, so it settles at once. Once per
-- statement, after every row's own history is recorded, so the last state in the history is the settled one. The
-- functions that write commissions run as their owner and settle themselves; a sale with no return is left alone.
CREATE FUNCTION public._commission_direct_edit_settles_20270420()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_written uuid[];
  v_order uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT array_agg(DISTINCT n.order_id) INTO v_written FROM new_rows n;
  ELSE
    SELECT array_agg(DISTINCT x.order_id) INTO v_written
      FROM (SELECT n.order_id FROM new_rows n UNION ALL SELECT o.order_id FROM old_rows o) x;
  END IF;
  FOR v_order IN
    SELECT x.id FROM unnest(v_written) AS x(id)
     WHERE x.id IS NOT NULL
       AND (EXISTS (SELECT 1 FROM commission_return_takebacks t WHERE t.order_id = x.id)
            OR EXISTS (SELECT 1 FROM commissions c WHERE c.order_id = x.id AND c.returned_cents <> 0)
            OR EXISTS (SELECT 1 FROM public._order_returned_cents_20270420(x.id)))
     ORDER BY 1
  LOOP
    PERFORM public._settle_order_commission_20270306(v_order);
  END LOOP;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION public._commission_direct_edit_settles_20270420() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER commissions_direct_insert_settles_20270420
  AFTER INSERT ON public.commissions
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT WHEN (current_user IN ('authenticated', 'service_role'))
  EXECUTE FUNCTION public._commission_direct_edit_settles_20270420();
CREATE TRIGGER commissions_direct_edit_settles_20270420
  AFTER UPDATE ON public.commissions
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT WHEN (current_user IN ('authenticated', 'service_role'))
  EXECUTE FUNCTION public._commission_direct_edit_settles_20270420();

-- Default privileges can give new functions, and the ledger's sequence, to other logins on production: nobody but the owner
-- keeps any of them.
DO $strip_more_grants$
DECLARE v_grant record;
BEGIN
  FOR v_grant IN
    SELECT DISTINCT p.oid::regprocedure AS fn, a.grantee::regrole AS role
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ '_20270420$' AND a.grantee <> p.proowner AND a.grantee <> 0
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s', v_grant.fn, v_grant.role);
  END LOOP;
  FOR v_grant IN
    SELECT DISTINCT a.grantee::regrole AS role FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'public.commission_return_takebacks_id_seq'::regclass AND a.grantee <> c.relowner AND a.grantee <> 0
  LOOP
    EXECUTE format('REVOKE ALL ON SEQUENCE public.commission_return_takebacks_id_seq FROM %s', v_grant.role);
  END LOOP;
END
$strip_more_grants$;

-- 4. The profit reports take the return back in the month it happens (20270206110000's body; (returns) hunks new) ---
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
    -- none: both sums stop at its end)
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
           END AS part_before,
           CASE
             WHEN c.invoice_id IS NOT NULL THEN
               (SELECT c.commission_amount * 100 FROM public.invoices ci
                 WHERE ci.id = c.invoice_id AND ci.status IN ('posted', 'overdue', 'paid') AND ci.deleted_at IS NULL
                   AND ci.invoice_date <= p_end)
             ELSE public._report_billed_part_cents_20270203(c.commission_amount * 100 + c.returned_cents, b.through_cents, o.booked_cents)
           END AS part_through,
           -- (returns) application rows never have any
           COALESCE(tk.through_cents, 0) - COALESCE(tk.before_cents, 0) AS taken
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
    SELECT p.status, COALESCE(p.part_through, 0) - COALESCE(p.part_before, 0) AS billed, p.taken
      FROM parts p
    UNION ALL
    -- (returns) take-backs of a row the reports no longer count (deleted, replaced by Fix Delivery, hard-deleted): each
    -- stays in its own month, and the ledger gives it back in the month the row stopped counting
    SELECT NULL, 0, sum(t.cents)
      FROM public.commission_return_takebacks t
     WHERE t.recognized_on BETWEEN p_start AND p_end
       AND NOT EXISTS (SELECT 1 FROM parts p WHERE p.id = t.commission_id)
  )
  -- paid_count: paid commissions billed in this period (a take-back alone does not count one again)
  -- a missing start or end date is no range: 0, as revenue and cost are
  SELECT COALESCE(sum(x.billed - x.taken), 0)::bigint, count(*) FILTER (WHERE x.status = 'paid' AND x.billed <> 0)::bigint
    FROM periods x
   WHERE p_start IS NOT NULL AND p_end IS NOT NULL;
$function$;

-- 5. Sales that already have a credited return: settled once, in sale order. Their take-backs are dated today (a credit dated
-- later: its own day), so no past month changes ---------------------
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
         AND position('credit_memo' IN pg_get_triggerdef(oid)) = 0) <> 2
     OR EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid IN ('public._settle_order_commission_20270306(uuid)'::regprocedure,
                    'public._invoice_lines_settle_commission_20270306()'::regprocedure,
                    'public._commission_split_cents_20270420(numeric,uuid[],numeric[],numeric)'::regprocedure,
                    'public._commission_return_ledger_20270420(uuid)'::regprocedure,
                    'public._order_returned_cents_20270420(uuid)'::regprocedure,
                    'public._order_billed_cents_20270420(uuid,date)'::regprocedure,
                    'public._order_billed_booked_cents_20270420(uuid,date,boolean)'::regprocedure,
                    'public._commission_return_takebacks_append_only_20270420()'::regprocedure,
                    'public._credit_settles_source_sales_20270420()'::regprocedure,
                    'public._commission_direct_edit_settles_20270420()'::regprocedure,
                    'public._commission_takeback_refuses_delete_20270420()'::regprocedure,
                    'public._commission_returned_cents_follows_writer_20270420()'::regprocedure)
                  AND p.proacl IS DISTINCT FROM ARRAY['postgres=X/postgres']::aclitem[])
     OR (SELECT count(*) FROM pg_trigger
          WHERE NOT tgisinternal AND tgenabled = 'O'
            AND (tgrelid, tgname) IN (('public.invoices'::regclass, 'invoices_credit_settles_source_sales_20270420'),
                                      ('public.invoice_items'::regclass, 'invoice_items_credit_insert_settles_20270420'),
                                      ('public.invoice_items'::regclass, 'invoice_items_credit_delete_settles_20270420'),
                                      ('public.commissions'::regclass, 'commissions_takeback_refuses_delete_20270420'),
                                      ('public.commissions'::regclass, 'commissions_direct_insert_settles_20270420'),
                                      ('public.commissions'::regclass, 'commissions_direct_edit_settles_20270420'),
                                      ('public.orders'::regclass, 'orders_takeback_refuses_delete_20270420'),
                                      ('public.commissions'::regclass, 'commissions_returned_cents_follows_writer_20270420'),
                                      ('public.commissions'::regclass, 'commissions_returned_cents_by_settle_only_20270420'),
                                      ('public.commission_return_takebacks'::regclass, 'commission_return_takebacks_append_only'),
                                      ('public.commission_return_takebacks'::regclass, 'commission_return_takebacks_no_truncate'))) <> 11
     OR EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.commission_return_takebacks'::regclass AND contype = 'f')
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.commission_return_takebacks'::regclass)
     -- besides its owner, only signed-in users (through the admin policy) and the server role, and only to read
     OR (SELECT string_agg(a.grantee::regrole || '=' || a.privilege_type, ',' ORDER BY a.grantee::regrole::text COLLATE "C", a.privilege_type)
           FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
          WHERE c.oid = 'public.commission_return_takebacks'::regclass AND a.grantee <> c.relowner)
        IS DISTINCT FROM 'authenticated=SELECT,service_role=SELECT'
     OR (SELECT string_agg(polcmd::text || ':' || (polroles = ARRAY['authenticated'::regrole::oid])::text
                           || ':' || (pg_get_expr(polqual, polrelid) ~ 'is_active AND .*role = .admin.')::text, ',')
           FROM pg_policy WHERE polrelid = 'public.commission_return_takebacks'::regclass) IS DISTINCT FROM 'r:true:true'
     OR EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) AS r(role_name)
                 WHERE has_column_privilege(r.role_name, 'public.commissions', 'returned_cents', 'INSERT,UPDATE'))
     OR has_column_privilege('anon', 'public.commissions', 'returned_cents', 'SELECT')
     OR EXISTS (SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
                 WHERE c.oid = 'public.commission_return_takebacks_id_seq'::regclass AND a.grantee <> c.relowner)
     OR EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid IN ('public._report_commission_cents_20270203(date,date)'::regprocedure,
                    'public._report_billed_part_cents_20270203(numeric,numeric,numeric)'::regprocedure)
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
