-- Written 2026-11-30. STATUS: NOT APPLIED (staging candidate). Apply status is tracked only in
-- docs/reference/migrations.d/20270409120000_bill_rest_minus_returns.md.
-- Re-read the live ledger before applying. Applies after #2763 (20270319110000_bill_rest_whole_order_rounding), M8
-- (20270405130000_m8_office_role: Create Invoice is rebuilt on its Office-access body), #2066 (#2719, restamped at merge
-- to 20270409100000_return_tax_change_credit) and A2 (#2768, restamped at merge to
-- 20270409110000_return_credit_invoice_line); ships with them back to back (v0.2.2; Taha, 30 Nov Q2).
--
-- WHY (X9; Mason, Slack 26 Nov 18:48 UTC: units returned before they are billed come off what is still owed when
--   someone clicks Bill the rest): 10 delivered, the invoice lowered to 6 and posted, then 4 brought back. A2 credits
--   the 4 against the billed 6 (oldest posted lot first) and Bill the rest still offers the 4, so a grower who follows
--   Mason's rule is billed 6, credited 4 and pays for 2 of the 6 he kept.
--
-- WHAT (Taha, 30 Nov: Q1 a return comes off the unbilled units first; after Sol r1 and r2, no bill anywhere may include
--   units a live or settled return holds):
--   1. _return_unbilled_first_20270317: per order line, the units delivered and on no live invoice, less the units on
--      no invoice every other live return already holds. A return takes these first; they get no lot and no credit.
--      None for a split payer (it returns only what it was billed, Mason's #1010 rule) or for a caller who cannot read
--      every live invoice of the sale (Sol r1 M13 on A2: never learn whether a hidden invoice bills them).
--   2. delivery_billing_remainders: the units a live or settled return took off the units on no invoice come off the
--      order line's deliveries, newest completed first, each capped at its own unbilled units; the cents telescope as
--      before (unbilled_cents and #2763's order_rest_cents), from the units billed. Every reader follows with no change:
--      Unbilled, the dashboard counts, Office Cockpit, Integrity Cleanup, Delivery Detail, and
--      create_invoice_for_unbilled_delivery, whose scope check (units and cents the screen showed) binds the new figures
--      under the order row lock every return writer also takes.
--   3. _return_store_lot_allocation_20270315 (A2): the line's units on no invoice first, then the posted lines oldest
--      first (A2's rule). A line staff pick still credits from that line. At receive and credit A2 already prices a
--      line again while it has fewer recorded parts than units (H5): units billed since are then credited from their
--      line, so a race with Bill the rest ends with the units either billed and credited, or neither.
--   4. _create_return_intent_impl_20260812 (A2): a sales rep's limit is unchanged, what the posted lines billed covers
--      this return and every other live return's units on no invoice.
--   5. get_return_line_sources (A2): a last column, unbilled_first_qty, so the Returns preview prices as the server does.
--   6. _return_price_from_invoice_lines_20270315 (A2) and _create_invoice_for_unbilled_delivery_impl_20260718 (M8's
--      body, is_billing_staff kept, so Office bills the rest too):
--      Sol round 1, below.
--   7. _order_invoice_overbilling (20261029160000), the order cap every invoice line and every post goes through: billed
--      units plus the units live or settled returns hold stay within what was delivered (Sol r2 #2 #4 #6; Taha, one
--      mechanism). A cancelled, rejected or deleted return re-prices the other open returns of its lines at once
--      (zz_return_frees_units_reprice_peers; Sol r2 #3).
-- SOL ROUND 2 (30 Nov; Taha: one mechanism): the order cap above; the draft wait counts a draft line of the product in
--   any unit, and units billed on a posted line naming no order line, or in another unit, are refused
--   (RETURN_UNITS_ON_UNLINKED_LINE), never closed at $0 (#6); a stale Bill the rest click whose rest a return took gets
--   UNBILLED_SCOPE_CHANGED (#10); a deleted delivery is never invoiced, DELIVERY_DELETED (#11); the reverse pins grants
--   (#16). KNOWN LIMITS (Taha; issue #2772): a staff pick is re-priced when another return's cancel frees units (#5);
--   Bill the rest binds the units and cents shown, not the lines (#7, A4's design).
-- AFTER SOL ROUND 3 (30 Nov; Taha: fix 3 6 7, refuse 2 4 5, ship; not re-reviewed by Sol): a hold is pinned to the
--   delivery it came off (return_item_holds, _return_pin_holds_20270317), and the order cap also checks each delivery
--   (#3); returns made under A2 are pinned at apply, and one whose units the sale billed since stops the apply by name,
--   BILL_REST_MINUS_RETURNS_RECONCILE (#6); refused, credit by hand (RETURN_CREDIT_BY_HAND): a pick while units on no
--   invoice are free for the line (#2), an invoice line naming no order line for a product on more than one order line
--   (#4, and the cap refuses writing one while a return holds that product), units still short after the unbilled and
--   posted lines (an older credit naming no line, #5). The proof reads the Bill the rest view as a sales rep (#7).
--
-- NOT CHANGED: every money amount already stored, every credit already issued, the view's columns (names, types,
--   order), its security_invoker and grants, Create Invoice's wrappers and every other body. Each re-emitted body is
--   A2's or A4's (pinned below) plus only the hunks marked (X9). CREATE OR REPLACE keeps each OID, owner and ACL.
-- SOL ROUND 1 (30 Nov): a first invoice of a delivery (its draft voided) leaves out units returned before they were
--   billed, and a delivery all of whose units came back has nothing to bill, UNBILLED_ALL_RETURNED (H1; A4's
--   _create_invoice_for_unbilled_delivery_impl_20260718 re-emitted); a rep's limit counts the whole line with a pick
--   too (H2); receive and credit price a line again while units on no invoice are free for it, so a return takes the
--   units an earlier, cancelled return held (H3; A2's _return_price_from_invoice_lines_20270315 re-emitted, a staff pick
--   included); a product-only draft line holds a return as Bill the rest counts it (H6); the reverse is refused while
--   a live return holds units that were on no invoice, and outside one transaction, and pins X9's bodies (H7, #14, #15).
--   H4, H5 (Taha, 30 Nov, option c; widened after Sol r2): Bill the rest subtracts every live return, so the units a return holds are never
--   billed meanwhile through it (no credit at another invoice's rate, no credit against a draft voided later). A staff
--   pick is priced again at receipt while units on no invoice are free; a return whose units went onto a draft waits.
--
-- ROLLBACK (its own reviewed migration): scripts/smoke/bill-rest-minus-returns-reverse.sql, refused while a live return
--   holds units that were on no invoice, re-emits the A2 and A4 bodies and #2763's view exactly (proved byte for byte),
--   then drops the four X9 helpers. Returns priced meanwhile keep
--   their parts; once reversed, A2 prices any line with fewer parts than units again from the posted lines at receive.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE bill_rest_minus_returns_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  IF to_regclass('pg_temp.bill_rest_minus_returns_tx') IS NULL
     OR (SELECT transaction_id FROM pg_temp.bill_rest_minus_returns_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'BILL_REST_MINUS_RETURNS_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF to_regprocedure('public._return_unbilled_first_20270317(uuid,uuid,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'BILL_REST_MINUS_RETURNS_PREFLIGHT: already applied';
  END IF;
  -- #2763's view, exactly (its own postflight pins this md5)
  IF to_regclass('public.delivery_billing_remainders') IS NULL
     OR (SELECT md5(pg_get_viewdef('public.delivery_billing_remainders'::regclass))) IS DISTINCT FROM '7f5c5cc4fe83876a30fb37b8f0acb113'
     OR (SELECT reloptions FROM pg_class WHERE oid = 'public.delivery_billing_remainders'::regclass) IS DISTINCT FROM ARRAY['security_invoker=true']::text[] THEN
    RAISE EXCEPTION 'BILL_REST_MINUS_RETURNS_PREFLIGHT: delivery_billing_remainders is not #2763''s view (#2763, 20270319110000_bill_rest_whole_order_rounding, must be applied first)';
  END IF;
  -- The bodies re-emitted below, exactly as A2 (20270409110000), M8 (20270405130000: Create Invoice with Office access)
  -- and the order cap (20261029160000) left them.
  SELECT string_agg(f.name, ', ') INTO v_bad
    FROM (VALUES
      ('public._return_store_lot_allocation_20270315(uuid,uuid)', 'f0e315c9b6ef753537cb73fa29293e8d', false, 1, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._create_return_intent_impl_20260812(jsonb,jsonb,text)', '12243b9e99278f14a9732a101e1e07e2', true, 2, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public.get_return_line_sources(uuid,uuid)', '719979267b8de23a4c7f4fb2a276cff0', true, 0, ARRAY['postgres=X/postgres', 'authenticated=X/postgres', 'service_role=X/postgres']::aclitem[]),
      ('public._return_price_from_invoice_lines_20270315(uuid,text)', '7f61c0ea517be681db00e3c330ffa1c9', false, 0, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._create_invoice_for_unbilled_delivery_impl_20260718(uuid,uuid,text,text,bigint,numeric)', 'c86386e01f586d4873b5c5de193a169d', true, 5, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._order_invoice_overbilling(uuid)', '4774a4d7b67a0081a5490da16db33f0e', true, 0, ARRAY['postgres=X/postgres']::aclitem[])
    ) AS f(name, md5, secdef, ndef, acl)
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_proc p
      WHERE p.oid = to_regprocedure(f.name)
        AND md5(replace(p.prosrc, chr(13), '')) = f.md5
        AND p.proowner = 'postgres'::regrole
        AND p.prosecdef = f.secdef
        AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
        AND p.proacl = f.acl
        AND p.pronargdefaults = f.ndef);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'BILL_REST_MINUS_RETURNS_PREFLIGHT: drifted from A2: %', v_bad;
  END IF;
END
$preflight$;

-- 0. (X9; Sol r3 #3) Which delivery each held unit came off: a return's units on no invoice are pinned to the deliveries
-- they came off (newest completed first), so no bill on one delivery can move a hold onto another.
CREATE TABLE public.return_item_holds (
  return_item_id uuid NOT NULL REFERENCES public.return_items (id) ON DELETE CASCADE,
  order_item_id uuid NOT NULL REFERENCES public.order_items (id),
  delivery_id uuid NOT NULL REFERENCES public.deliveries (id),
  quantity numeric(14,4) NOT NULL CHECK (quantity > 0 AND quantity < 'Infinity'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (return_item_id, delivery_id)
);
CREATE INDEX return_item_holds_delivery_idx ON public.return_item_holds (delivery_id);
COMMENT ON TABLE public.return_item_holds IS
  'X9 (Taha, 30 Nov): the units on no invoice a return took, pinned to the delivery they came off. A row exists only while its return is live or settled: a return cancelled, rejected or deleted drops its rows. No bill may include them: delivery_billing_remainders and the order cap (_order_invoice_overbilling) subtract them. Written only by _return_pin_holds_20270317 and the cancel trigger.';
ALTER TABLE public.return_item_holds ENABLE ROW LEVEL SECURITY;
-- (Sol on the M8 rebuild, HIGH #2) No Data API role reads the rows (which return holds what): readers get only the
-- totals per delivery and order line, through _return_held_units_20270317 (the Bill the rest view reads that).
REVOKE ALL ON public.return_item_holds FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY return_item_holds_select ON public.return_item_holds FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.deliveries d WHERE d.id = return_item_holds.delivery_id));

-- The units returns hold, as totals per delivery and order line, for the deliveries the caller may read: the same rule
-- as deliveries_select (billing staff, any sales rep, the assigned driver), the service role and a session with no API
-- claims. Office reads them
-- (M8; Office cannot read returns), so every reader of the Bill the rest view sees the rest the server bills.
CREATE FUNCTION public._return_held_units_20270317()
 RETURNS TABLE(delivery_id uuid, order_item_id uuid, qty numeric)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT h.delivery_id, h.order_item_id, sum(h.quantity)
    FROM public.return_item_holds h
    JOIN public.deliveries d ON d.id = h.delivery_id
   WHERE public.is_billing_staff() OR public.is_sales_rep()
      OR d.assigned_driver = (SELECT auth.uid())
      OR auth.role() = 'service_role'
      -- a database session with no API claims (the owner, a scheduled job) reads them all, as it reads every table
      OR coalesce(current_setting('request.jwt.claims', true), '') = ''
   GROUP BY h.delivery_id, h.order_item_id;
$function$;
REVOKE ALL ON FUNCTION public._return_held_units_20270317() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._return_held_units_20270317() TO authenticated, service_role;

-- 1. (X9) The units on no invoice a return takes first --------------------------------------------------------------
-- A payer of a split sale, or a field owner, returns only what it was billed (Mason's #1010 rule; A2's v_share_only).
CREATE FUNCTION public._return_share_only_20270317(p_order_id uuid, p_customer_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p_customer_id IS DISTINCT FROM (SELECT o.customer_id FROM public.orders o WHERE o.id = p_order_id)
    OR EXISTS (SELECT 1 FROM public.orders so WHERE so.id = p_order_id AND COALESCE(so.needs_split_billing, false))
    OR EXISTS (SELECT 1 FROM public.order_item_field_allocations oifa
                 JOIN public.order_items alloc_oi ON alloc_oi.id = oifa.order_item_id
                WHERE alloc_oi.order_id = p_order_id)
    OR EXISTS (SELECT 1 FROM public.split_invoice_provenance sp WHERE sp.order_id = p_order_id);
$function$;

-- The units every live or settled return of one order line (not rejected or cancelled; p_exclude_return_id aside)
-- holds: its pinned units on no invoice (return_item_holds). The one count of
-- the units a live or settled return holds (Taha, 30 Nov): the order cap (_order_invoice_overbilling) keeps every bill
-- off them, and delivery_billing_remainders counts the same.
CREATE FUNCTION public._return_units_on_no_invoice_20270317(p_order_id uuid, p_order_item_id uuid, p_exclude_return_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(sum(h.quantity), 0)
    FROM public.return_item_holds h
    JOIN public.return_items ri ON ri.id = h.return_item_id
    JOIN public.returns rr ON rr.id = ri.return_id
   WHERE rr.order_id = p_order_id AND ri.order_item_id = p_order_item_id
     AND rr.deleted_at IS NULL AND rr.status NOT IN ('rejected', 'cancelled')
     AND rr.id IS DISTINCT FROM p_exclude_return_id;
$function$;

-- Per order line of the sale: its units delivered and on no live invoice (delivery_billing_remainders' delivered less
-- billed, of the line's own product), less what other live returns already hold of them. None for a split payer, and
-- none for a caller who cannot read every live invoice of the sale (it never learns whether a hidden one bills them;
-- every re-pricing path refuses such a caller first, RETURN_SPLIT_INVOICE_NOT_VISIBLE).
CREATE FUNCTION public._return_unbilled_first_20270317(p_order_id uuid, p_customer_id uuid, p_exclude_return_id uuid)
 RETURNS TABLE(order_item_id uuid, quantity numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH gate AS (
    SELECT NOT public._return_share_only_20270317(p_order_id, p_customer_id)
           AND (public.is_admin() OR NOT EXISTS (
                 SELECT 1 FROM public.invoices hidden
                  WHERE hidden.order_id = p_order_id
                    AND hidden.invoice_type <> 'credit_memo'
                    AND hidden.deleted_at IS NULL
                    AND hidden.status IN ('draft', 'unposted', 'posted', 'overdue', 'paid')
                    AND NOT (hidden.created_by IS NOT DISTINCT FROM auth.uid()
                             OR hidden.salesman_id IS NOT DISTINCT FROM auth.uid()))) AS open
  ), raw AS (
    SELECT r.order_item_id, sum(r.delivered_qty - r.billed_qty) AS qty
      FROM public.delivery_billing_remainders r
      JOIN public.order_items line ON line.id = r.order_item_id
     WHERE r.order_id = p_order_id AND r.product_id = line.product_id
     GROUP BY r.order_item_id
  )
  SELECT oi.id,
         CASE WHEN g.open THEN GREATEST(COALESCE(raw.qty, 0)
                - public._return_units_on_no_invoice_20270317(p_order_id, oi.id, p_exclude_return_id), 0)
              ELSE 0 END
    FROM public.order_items oi
    CROSS JOIN gate g
    LEFT JOIN raw ON raw.order_item_id = oi.id
   WHERE oi.order_id = p_order_id;
$function$;

-- (Sol r1 H3) A return line receive and credit price again: one priced at the order price (#2066), or one priced from
-- invoice lines with fewer recorded parts than units (A2 H5) or with units on no invoice free for it (an earlier return
-- that held them was cancelled since). A line staff picked is priced again too while such units are free.
CREATE FUNCTION public._return_line_to_price_20270317(p_return_item_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT ri.priced_from = 'order_price'
      OR (ri.priced_from = 'invoice_lines'
          AND (COALESCE((SELECT sum(src.quantity) FROM public.return_item_sources src WHERE src.return_item_id = ri.id), 0)
                 < ri.quantity
               OR COALESCE((SELECT u.quantity FROM public._return_unbilled_first_20270317(r.order_id, r.customer_id, r.id) u
                             WHERE u.order_item_id = ri.order_item_id), 0) > 0))
    FROM public.return_items ri
    JOIN public.returns r ON r.id = ri.return_id
   WHERE ri.id = p_return_item_id;
$function$;

-- (Sol r3 #3) Pin p_qty units on no invoice of one return line to the deliveries they come off, newest completed first,
-- each within what is delivered, not billed and not held by another live return there. Returns the units pinned.
CREATE FUNCTION public._return_pin_holds_20270317(p_return_item_id uuid, p_qty numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ri record;
BEGIN
  SELECT ri.id, ri.order_item_id, r.order_id INTO v_ri
    FROM public.return_items ri JOIN public.returns r ON r.id = ri.return_id WHERE ri.id = p_return_item_id;
  IF v_ri.id IS NULL THEN RETURN 0; END IF;
  DELETE FROM public.return_item_holds WHERE return_item_id = p_return_item_id;
  IF COALESCE(p_qty, 0) > 0 THEN
    INSERT INTO public.return_item_holds (return_item_id, order_item_id, delivery_id, quantity)
    SELECT p_return_item_id, v_ri.order_item_id, f.delivery_id, LEAST(f.free, p_qty - f.before)
      FROM (
        SELECT g.delivery_id, g.free,
               COALESCE(sum(g.free) OVER (ORDER BY g.completed_at DESC, g.delivery_id DESC
                                          ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before
          FROM (
            SELECT r.delivery_id, d.completed_at,
                   GREATEST(sum(r.delivered_qty - r.billed_qty) - COALESCE((
                     SELECT sum(h.quantity) FROM public.return_item_holds h
                       JOIN public.return_items x ON x.id = h.return_item_id
                       JOIN public.returns xr ON xr.id = x.return_id
                      WHERE h.delivery_id = r.delivery_id AND x.order_item_id = v_ri.order_item_id
                        AND xr.deleted_at IS NULL AND xr.status NOT IN ('rejected', 'cancelled')), 0), 0) AS free
              FROM public.delivery_billing_remainders r
              JOIN public.deliveries d ON d.id = r.delivery_id
              JOIN public.order_items line ON line.id = r.order_item_id
             WHERE r.order_id = v_ri.order_id AND r.order_item_id = v_ri.order_item_id AND r.product_id = line.product_id
             GROUP BY r.delivery_id, d.completed_at
          ) g
      ) f
     WHERE f.free > 0 AND p_qty - f.before > 0;
  END IF;
  RETURN (SELECT COALESCE(sum(h.quantity), 0) FROM public.return_item_holds h WHERE h.return_item_id = p_return_item_id);
END;
$function$;

REVOKE ALL ON FUNCTION public._return_pin_holds_20270317(uuid, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._return_line_to_price_20270317(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._return_share_only_20270317(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._return_units_on_no_invoice_20270317(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._return_unbilled_first_20270317(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 2. (X9) Bill the rest subtracts them: #2763's view, with returned units on no invoice taken off the rest ------
CREATE OR REPLACE VIEW public.delivery_billing_remainders WITH (security_invoker = true) AS
WITH delivered AS (
  SELECT d.id AS delivery_id, d.order_id, d.completed_at, di.order_item_id, di.product_id,
         sum(round(COALESCE(di.quantity_delivered, 0), 4)) AS delivered_qty
    FROM public.deliveries d
    JOIN public.delivery_items di ON di.delivery_id = d.id
   WHERE d.status = 'completed' AND d.deleted_at IS NULL
     AND d.order_id IS NOT NULL AND di.order_item_id IS NOT NULL
   GROUP BY d.id, d.order_id, d.completed_at, di.order_item_id, di.product_id
), sale_lines AS (
  SELECT i.id AS invoice_id, i.order_id, i.delivery_id, ii.order_item_id,
         COALESCE(ii.product_id, oi.product_id) AS product_id, ii.quantity, ii.extended_cents
    FROM public.invoice_items ii
    JOIN public.invoices i ON i.id = ii.invoice_id
    LEFT JOIN public.order_items oi ON oi.id = ii.order_item_id
   WHERE i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL
     AND i.status NOT IN ('voided', 'cancelled') AND i.order_id IS NOT NULL
     AND ii.charge_type IS NULL AND COALESCE(ii.product_id, oi.product_id) IS NOT NULL
), pools AS (
  SELECT s.order_id, s.delivery_id, s.order_item_id, s.product_id, sum(s.quantity) AS qty
    FROM sale_lines s GROUP BY s.order_id, s.delivery_id, s.order_item_id, s.product_id
), step1 AS (
  SELECT dl.*, LEAST(dl.delivered_qty, COALESCE((SELECT sum(p.qty) FROM pools p
           WHERE p.delivery_id = dl.delivery_id AND p.order_item_id = dl.order_item_id AND p.product_id = dl.product_id), 0)) AS b1
    FROM delivered dl
), step2 AS (
  SELECT s.*, LEAST(s.delivered_qty - s.b1, GREATEST(COALESCE((SELECT sum(p.qty) FROM pools p
           WHERE p.delivery_id = s.delivery_id AND p.order_item_id IS NULL AND p.product_id = s.product_id), 0)
         - COALESCE(sum(s.delivered_qty - s.b1) OVER (PARTITION BY s.delivery_id, s.product_id ORDER BY s.order_item_id
             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0), 0)) AS b2
    FROM step1 s
), step3 AS (
  SELECT s.*, LEAST(s.delivered_qty - s.b1 - s.b2, GREATEST(COALESCE((SELECT sum(p.qty) FROM pools p
           WHERE p.delivery_id IS NULL AND p.order_id = s.order_id AND p.order_item_id = s.order_item_id AND p.product_id = s.product_id), 0)
         - COALESCE(sum(s.delivered_qty - s.b1 - s.b2) OVER (PARTITION BY s.order_id, s.order_item_id, s.product_id
             ORDER BY s.completed_at, s.delivery_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0), 0)) AS b3
    FROM step2 s
), step4 AS (
  SELECT s.*, LEAST(s.delivered_qty - s.b1 - s.b2 - s.b3, GREATEST(COALESCE((SELECT sum(p.qty) FROM pools p
           WHERE p.delivery_id IS NULL AND p.order_id = s.order_id AND p.order_item_id IS NULL AND p.product_id = s.product_id), 0)
         - COALESCE(sum(s.delivered_qty - s.b1 - s.b2 - s.b3) OVER (PARTITION BY s.order_id, s.product_id
             ORDER BY s.completed_at, s.delivery_id, s.order_item_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0), 0)) AS b4
    FROM step3 s
), billed AS (
  SELECT s.delivery_id, s.order_id, s.completed_at, s.order_item_id, s.product_id, s.delivered_qty,
         s.b1 + s.b2 + s.b3 + s.b4 AS billed_qty,
         sum(s.b1 + s.b2 + s.b3 + s.b4) OVER (PARTITION BY s.order_item_id) AS line_billed_qty
    FROM step4 s
), pinned AS (
  -- X9 (Mason 26 Nov; Taha 30 Nov): the units a live or settled return holds, each pinned to the delivery it came off
  -- (return_item_holds; Sol r3 #3), so no bill on one delivery can move a hold onto another
  -- (rows exist only while the return is live or settled; totals only, for the deliveries the reader may read)
  SELECT h.delivery_id, h.order_item_id, h.qty FROM public._return_held_units_20270317() h
), netted AS (
  SELECT b.*, LEAST(b.delivered_qty - b.billed_qty, COALESCE(p.qty, 0)) AS returned_qty
    FROM billed b
    JOIN public.order_items line ON line.id = b.order_item_id
    LEFT JOIN pinned p ON p.delivery_id = b.delivery_id AND p.order_item_id = b.order_item_id AND b.product_id = line.product_id
), covered AS (
  SELECT n.delivery_id, n.order_id, n.order_item_id, n.product_id, n.delivered_qty, n.billed_qty, n.line_billed_qty,
         n.delivered_qty - n.billed_qty - n.returned_qty AS rest_qty,
         -- BILL_REST_ORDER_ROUNDING: this line and product's unbilled units on the order through this row
         sum(n.delivered_qty - n.billed_qty - n.returned_qty) OVER (PARTITION BY n.order_item_id, n.product_id
             ORDER BY n.completed_at, n.delivery_id ROWS UNBOUNDED PRECEDING) AS order_unbilled_through
    FROM netted n
)
SELECT c.delivery_id, c.order_id, c.order_item_id, c.product_id, c.delivered_qty, c.billed_qty,
       c.rest_qty AS unbilled_qty, c.line_billed_qty,
       GREATEST(x.cents, 0) AS unbilled_cents,
       -- BILL_REST_ORDER_ROUNDING: this row's share of billing the order's whole rest (rest_order). The rows of one
       -- order line and product telescope, so they add up to the line's rest priced once, as the server drafts it.
       GREATEST(y.cents, 0) AS order_rest_cents
  FROM covered c
  JOIN public.order_items oi ON oi.id = c.order_item_id
  CROSS JOIN LATERAL (
    SELECT sum(v.sign * CASE
             WHEN COALESCE(oi.total_units_needed, 0) <= 0 THEN round(GREATEST(v.qty, 0) * COALESCE(oi.price_per_unit, 0) * 100)
             ELSE round(round(COALESCE(oi.total_price, 0) * 100) * LEAST(GREATEST(v.qty, 0), oi.total_units_needed) / oi.total_units_needed)
           END)::bigint AS cents
      FROM (VALUES (c.line_billed_qty + c.rest_qty, 1), (c.line_billed_qty, -1)) v(qty, sign)
  ) x
  CROSS JOIN LATERAL (
    SELECT sum(v.sign * CASE
             WHEN COALESCE(oi.total_units_needed, 0) <= 0 THEN round(GREATEST(v.qty, 0) * COALESCE(oi.price_per_unit, 0) * 100)
             ELSE round(round(COALESCE(oi.total_price, 0) * 100) * LEAST(GREATEST(v.qty, 0), oi.total_units_needed) / oi.total_units_needed)
           END)::bigint AS cents
      FROM (VALUES (c.line_billed_qty + c.order_unbilled_through, 1),
                   (c.line_billed_qty + c.order_unbilled_through - c.rest_qty, -1)) v(qty, sign)
  ) y;
COMMENT ON VIEW public.delivery_billing_remainders IS
  'A4: per completed delivery, order line and product, units delivered, billed (product lines on active non-credit invoices) and not billed, with the cents billing the rest would add (unbilled_cents: this delivery''s rest alone; order_rest_cents: its share of the order''s whole rest, so an order''s rows add up to what Bill the rest drafts on a whole-order invoice). X9: units a live or settled return took off the units on no invoice are not billed (unbilled_qty = delivered - billed - those). Read under the reader''s own row policies (security_invoker).';
COMMENT ON COLUMN public.delivery_billing_remainders.order_rest_cents IS
  'Audit 2026-11-30 (#2666): this row''s share of billing the order''s whole rest; the rows of one order add up to the cents create_invoice_for_unbilled_delivery drafts for rest_order.';
COMMENT ON COLUMN public.delivery_billing_remainders.unbilled_qty IS
  'X9 (Mason 26 Nov; Taha 30 Nov): delivered less billed less the units a live or settled return took off the units on no invoice (newest completed delivery first). Bill the rest bills exactly these.';

-- 3. (X9) A return takes the units on no invoice first ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._return_store_lot_allocation_20270315(p_return_item_id uuid, p_pick uuid DEFAULT NULL)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ri record;
  v_share_only boolean;
  v_billed numeric;
  v_cents bigint;
  v_restricted boolean := NOT public.is_admin();
  v_unbilled_first numeric := 0;  -- (X9)
BEGIN
  SELECT ri.id, ri.return_id, ri.order_item_id, ri.quantity, r.order_id, r.customer_id, o.customer_id AS order_customer_id
    INTO v_ri
    FROM public.return_items ri
    JOIN public.returns r ON r.id = ri.return_id
    JOIN public.orders o ON o.id = r.order_id
   WHERE ri.id = p_return_item_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'RETURN_SOURCE_NOT_VERIFIED'; END IF;
  -- a field owner, or any payer of a split sale, may return only what it was billed (Mason's #1010 rule)
  -- (X9) the one rule, shared with _return_unbilled_first_20270317
  v_share_only := public._return_share_only_20270317(v_ri.order_id, v_ri.customer_id);
  IF p_pick IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public._return_line_lots_20270315(v_ri.order_id, v_ri.order_item_id, v_ri.customer_id) l WHERE l.id = p_pick
  ) THEN
    RAISE EXCEPTION 'RETURN_INVOICE_LINE_NOT_ON_SALE: the picked invoice line is not a posted line of this product for this customer on this sale';
  END IF;
  -- (X9; Mason 26 Nov, Taha 30 Nov Q1) A return comes off the line's units on no invoice first: those get no lot and no
  -- credit, and Bill the rest no longer offers them once received (delivery_billing_remainders). Only the rest is
  -- credited from the posted lines, oldest first. A line staff pick credits from that line, as A2 does.
  SELECT least(v_ri.quantity, coalesce(max(u.quantity), 0)) INTO v_unbilled_first
    FROM public._return_unbilled_first_20270317(v_ri.order_id, v_ri.customer_id, v_ri.return_id) u
   WHERE u.order_item_id = v_ri.order_item_id;
  -- (Sol r3 #2; Taha 30 Nov: refuse) a pick while units on no invoice are free for the line would leave them billable
  IF p_pick IS NOT NULL AND v_unbilled_first > 0 THEN
    RAISE EXCEPTION 'RETURN_CREDIT_BY_HAND: units of this line are not billed yet, and a return picked from one invoice line would leave them billable; return it without a pick, or credit it by hand';
  END IF;
  -- (Sol r3 #4; Taha 30 Nov: refuse) an invoice line naming no order line for a product the sale has on more than one
  -- order line cannot be matched to this line's units
  IF EXISTS (
       SELECT 1 FROM public.invoice_items ul JOIN public.invoices i ON i.id = ul.invoice_id
         JOIN public.order_items line ON line.id = v_ri.order_item_id
        WHERE ul.order_item_id IS NULL AND ul.charge_type IS NULL AND ul.product_id = line.product_id AND ul.quantity > 0
          AND i.order_id = v_ri.order_id AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL
          AND i.status NOT IN ('voided', 'cancelled'))
     AND (SELECT count(*) FROM public.order_items o2 JOIN public.order_items line ON line.id = v_ri.order_item_id
           WHERE o2.order_id = v_ri.order_id AND o2.product_id = line.product_id) > 1 THEN
    RAISE EXCEPTION 'RETURN_CREDIT_BY_HAND: an invoice line for this product names no order line, and the sale has the product on more than one order line; link that line to its order line, or credit this return by hand';
  END IF;
  -- (Sol r3 #3) pinned to the deliveries they came off (what cannot be pinned is not taken)
  v_unbilled_first := public._return_pin_holds_20270317(p_return_item_id, CASE WHEN p_pick IS NULL THEN v_unbilled_first ELSE 0 END);
  DELETE FROM public.return_item_sources WHERE return_item_id = p_return_item_id;
  INSERT INTO public.return_item_sources (return_item_id, source_invoice_item_id, quantity, extended_cents)
  SELECT p_return_item_id, a.source_invoice_item_id, a.quantity, a.extended_cents
    FROM public._return_line_lot_allocation_20270315(v_ri.order_id, v_ri.order_item_id, v_ri.customer_id, v_ri.return_id,
                                                      v_ri.quantity - v_unbilled_first, p_pick) a;
  SELECT coalesce(sum(s.quantity), 0), coalesce(sum(s.extended_cents), 0)::bigint INTO v_billed, v_cents
    FROM public.return_item_sources s WHERE s.return_item_id = p_return_item_id;
  IF v_billed + v_unbilled_first < v_ri.quantity THEN  -- (X9) units taken off unbilled are accounted for
    IF p_pick IS NOT NULL THEN
      RAISE EXCEPTION 'RETURN_QUANTITY_EXCEEDS_INVOICE_LINE: the picked invoice line has fewer units left to return';
    END IF;
    IF v_share_only THEN
      IF NOT EXISTS (SELECT 1 FROM public._return_line_lots_20270315(v_ri.order_id, v_ri.order_item_id, v_ri.customer_id)) THEN
        RAISE EXCEPTION 'RETURN_SPLIT_SHARE_NOT_BILLED';
      END IF;
      RAISE EXCEPTION 'RETURN_QUANTITY_EXCEEDS_BILLED_SHARE';
    END IF;
    -- (Sol r1 M13) a caller who cannot read every live invoice of the order never learns whether a draft exists
    IF v_restricted AND EXISTS (
      SELECT 1 FROM public.invoices hidden
       WHERE hidden.order_id = v_ri.order_id
         AND hidden.invoice_type <> 'credit_memo'
         AND hidden.deleted_at IS NULL
         AND hidden.status IN ('draft', 'unposted', 'posted', 'overdue', 'paid')
         AND NOT (hidden.created_by IS NOT DISTINCT FROM auth.uid()
                  OR hidden.salesman_id IS NOT DISTINCT FROM auth.uid())
    ) THEN RAISE EXCEPTION 'RETURN_QUANTITY_EXCEEDS_BILLED_SHARE'; END IF;
    -- Units still on a draft wait until it is posted, with or without tax (Mason, 26 Nov; A2).
    IF EXISTS (
      SELECT 1 FROM public.invoice_items di JOIN public.invoices i ON i.id = di.invoice_id
        JOIN public.order_items oi ON oi.id = v_ri.order_item_id
        -- (X9; Sol r1 H6) or a draft line naming no order line, by product, as delivery_billing_remainders counts it
       WHERE (di.order_item_id = v_ri.order_item_id OR (di.order_item_id IS NULL AND di.charge_type IS NULL))
         AND di.quantity > 0
         -- (X9; Sol r2 #6) a draft line of this product in any unit, as delivery_billing_remainders and the order cap count
         -- it billed (one in another unit can never back the credit: correct it, then post it)
         AND di.product_id = oi.product_id
         AND i.order_id = v_ri.order_id AND i.customer_id = v_ri.customer_id
         AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL AND i.status IN ('draft', 'unposted')
    ) THEN
      RAISE EXCEPTION 'RETURN_UNITS_ON_DRAFT: some returned units are still on a draft invoice of this sale; post that invoice first';
    END IF;
    -- (X9; Sol r2 #6) Units billed on a posted line this return cannot credit (one naming no order line, or in another
    -- unit) are not on no invoice: refuse, never close them at $0 while they stay billed.
    IF EXISTS (
      SELECT 1 FROM public.invoice_items pl JOIN public.invoices i ON i.id = pl.invoice_id
        JOIN public.order_items oi ON oi.id = v_ri.order_item_id
       WHERE (pl.order_item_id = v_ri.order_item_id OR (pl.order_item_id IS NULL AND pl.charge_type IS NULL))
         AND pl.quantity > 0 AND pl.product_id = oi.product_id
         AND (pl.order_item_id IS NULL OR pl.unit_size IS DISTINCT FROM coalesce(oi.unit_size, 'ea'))
         AND i.order_id = v_ri.order_id AND i.customer_id = v_ri.customer_id
         AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL AND i.status IN ('posted', 'overdue', 'paid')
    ) THEN
      RAISE EXCEPTION 'RETURN_UNITS_ON_UNLINKED_LINE: some returned units are billed on an invoice line that names no order line, or in another unit; correct that line first';
    END IF;
    -- (X9; Sol r3 #5; Taha 30 Nov: refuse) Every unit on no invoice was taken first above, so what is still short was
    -- billed on lines this return cannot reach (an older credit names no invoice line): credit it by hand.
    RAISE EXCEPTION 'RETURN_CREDIT_BY_HAND: some returned units were billed but cannot be matched to an invoice line they were billed on (an older credit names no line); credit this return by hand';
  END IF;
  UPDATE public.return_items
     SET extended_cents = v_cents,
         -- the billed rate of the units' lines (a line returned in parts shows its own rate, not a rounded part)
         unit_price_cents = coalesce((
           SELECT round(sum(u.lot_cents::numeric / u.lot_qty * s.quantity) / sum(s.quantity))::bigint
             FROM public.return_item_sources s
             CROSS JOIN LATERAL public._return_lot_use_20270315(s.source_invoice_item_id, NULL) u
            WHERE s.return_item_id = p_return_item_id), 0),
         priced_from = 'invoice_lines'
   WHERE id = p_return_item_id;
END;
$function$;

-- 4. (X9) create_return: a rep's limit stays what the posted lines billed ----------------------------------------
CREATE OR REPLACE FUNCTION public._create_return_intent_impl_20260812(p_return jsonb, p_items jsonb DEFAULT '[]'::jsonb, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_return_id uuid;
  v_return_number text;
  v_order_id uuid;
  v_customer_id uuid;
  v_order_status text;
  v_item jsonb;
  v_order_item record;
  v_qty numeric;
  v_prior_qty numeric;
  v_count integer := 0;
  v_existing jsonb;
  -- Phase 3 addition: sorted advisory locks cover all products in this request.
  v_product_ids uuid[];
  -- Split-payer return (20261021155000): see the order check and the per-line share below.
  v_order_customer_id uuid;
  v_share record;
  v_extended bigint;
  v_unit_price bigint;
  v_return_item_id uuid;  -- (A2)
  v_held numeric;  -- (X9)
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')
  ) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := public.check_idempotency(p_idempotency_key, 'create_return');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  v_customer_id := nullif(p_return->>'customer_id', '')::uuid;
  v_order_id := nullif(p_return->>'order_id', '')::uuid;
  IF v_customer_id IS NULL THEN RAISE EXCEPTION 'CUSTOMER_REQUIRED'; END IF;
  IF v_order_id IS NULL THEN RAISE EXCEPTION 'RETURN_ORDER_REQUIRED'; END IF;
  IF coalesce(btrim(p_return->>'reason'), '') = '' THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  IF jsonb_array_length(COALESCE(p_items, '[]'::jsonb)) = 0 THEN RAISE EXCEPTION 'ITEMS_REQUIRED'; END IF;

  -- Split-payer return (20261021155000): the order's customer, or a customer a posted governed
  -- split invoice of this order bills (a field owner such as a landlord), may return its goods.
  SELECT status, customer_id INTO v_order_status, v_order_customer_id FROM public.orders
  WHERE id = v_order_id AND deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND OR (
    v_order_customer_id IS DISTINCT FROM v_customer_id
    AND NOT public._return_customer_is_split_payer(v_order_id, v_customer_id)
  ) THEN RAISE EXCEPTION 'RETURN_ORDER_CUSTOMER_MISMATCH'; END IF;
  IF v_order_status IN ('voided', 'cancelled') THEN
    RAISE EXCEPTION 'RETURN_SOURCE_ORDER_INACTIVE';
  END IF;

  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) item WHERE nullif(item->>'order_item_id', '') IS NULL) THEN
    RAISE EXCEPTION 'RETURN_ORDER_ITEM_REQUIRED';
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(p_items)) <>
     (SELECT count(DISTINCT (item->>'order_item_id')::uuid) FROM jsonb_array_elements(p_items) item) THEN
    RAISE EXCEPTION 'DUPLICATE_RETURN_ORDER_ITEM';
  END IF;

  PERFORM 1
  FROM public.order_items oi
  JOIN jsonb_array_elements(p_items) item
    ON oi.id = (item->>'order_item_id')::uuid
  WHERE oi.order_id = v_order_id
  ORDER BY oi.id
  FOR UPDATE OF oi;
  IF (SELECT count(*) FROM jsonb_array_elements(p_items)) <>
     (SELECT count(*) FROM public.order_items oi
      JOIN jsonb_array_elements(p_items) item ON oi.id = (item->>'order_item_id')::uuid
      WHERE oi.order_id = v_order_id) THEN
    RAISE EXCEPTION 'RETURN_ORDER_ITEM_MISMATCH';
  END IF;

  -- (A2; Sol r2 H7) the per-order-line locks receive, credit and a source void or edit take, in UUID order, before
  -- any line is priced from its invoices
  FOR v_return_item_id IN
    SELECT DISTINCT (item->>'order_item_id')::uuid FROM jsonb_array_elements(p_items) item ORDER BY 1
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(v_return_item_id::text, 361));
  END LOOP;
  v_return_item_id := NULL;

  -- Phase 3 addition: UUID-order locks and a policy re-read happen after all
  -- source order-item locks/validation and before creating any return rows.
  SELECT array_agg(DISTINCT oi.product_id ORDER BY oi.product_id)
    INTO v_product_ids
  FROM public.order_items oi
  JOIN jsonb_array_elements(p_items) item
    ON oi.id = (item->>'order_item_id')::uuid
  WHERE oi.order_id = v_order_id;
  PERFORM public.lock_phase3_product_policy_products(v_product_ids);
  PERFORM public.assert_phase3_return_policy(v_product_ids);

  v_return_number := public.next_return_number();
  INSERT INTO public.returns (
    return_number, customer_id, order_id, reason, reason_notes, notes, requested_by, status
  ) VALUES (
    v_return_number, v_customer_id, v_order_id, p_return->>'reason',
    p_return->>'reason_notes', p_return->>'notes', v_actor, 'requested'
  ) RETURNING id INTO v_return_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    SELECT * INTO v_order_item
    FROM public.order_items
    WHERE id = (v_item->>'order_item_id')::uuid AND order_id = v_order_id;

    v_qty := coalesce((v_item->>'quantity')::numeric, 0);
    IF v_qty <= 0 THEN RAISE EXCEPTION 'RETURN_QUANTITY_MUST_BE_POSITIVE'; END IF;
    -- A return holds 2 decimal places (return_items.quantity numeric(10,2)). A finer quantity, such as a Bill
    -- Split payer's 4-place share or a plain 2.125 line, would be stored rounded but priced in full, then refused at
    -- receive and left stuck; refuse it here in plain words (billing plan M2, 2026-11-09). After the wrapper's
    -- replay, so a retry of an earlier accepted request still answers as before.
    IF v_qty <> round(v_qty, 2) THEN
      RAISE EXCEPTION 'RETURN_QUANTITY_TOO_FINE: a return holds 2 decimal places; return a quantity like 0.70'
        USING ERRCODE = 'check_violation';
    END IF;
    IF coalesce(v_order_item.quantity_delivered, 0) <= 0 THEN
      RAISE EXCEPTION 'RETURN_SOURCE_NOT_DELIVERED';
    END IF;
    IF v_order_item.price_per_unit IS NULL THEN
      RAISE EXCEPTION 'RETURN_SOURCE_PRICE_MISSING';
    END IF;

    SELECT coalesce(sum(ri.quantity), 0) INTO v_prior_qty
    FROM public.return_items ri
    JOIN public.returns r ON r.id = ri.return_id
    WHERE ri.order_item_id = v_order_item.id
      AND r.deleted_at IS NULL
      AND r.status NOT IN ('rejected', 'cancelled');

    IF v_prior_qty + v_qty > v_order_item.quantity_delivered THEN
      RAISE EXCEPTION 'RETURN_QUANTITY_EXCEEDS_DELIVERED';
    END IF;

    -- (A2, Mason 25 Nov) Every line is priced from the returner's own POSTED invoice lines, unit by unit: the line staff
    -- pick (source_invoice_item_id), or oldest first. Never the order price. Its lines and cents are recorded in
    -- return_item_sources and the credit memo reverses exactly those (_return_store_lot_allocation_20270315).
    -- The price comes from the returner's invoices on this order, so a non-admin may create a return only when
    -- invoices_select lets it read every active invoice billing the returner here (it created it or is its
    -- salesperson), as the Returns lookups do.
    IF NOT public.is_admin() AND EXISTS (
      SELECT 1 FROM public.invoices hidden
       WHERE hidden.order_id = v_order_id
         AND hidden.customer_id = v_customer_id
         AND hidden.invoice_type <> 'credit_memo'
         AND hidden.deleted_at IS NULL
         AND hidden.status IN ('posted', 'overdue', 'paid')
         AND NOT (hidden.created_by IS NOT DISTINCT FROM auth.uid()
                  OR hidden.salesman_id IS NOT DISTINCT FROM auth.uid())
    ) THEN RAISE EXCEPTION 'RETURN_SPLIT_INVOICE_NOT_VISIBLE'; END IF;
    -- A posted sale line of this order line whose unit differs from the return's (an order line
    -- with no unit is returned as 'ea', and its invoice lines carry no unit) can never back the
    -- credit: _issue_return_credit_impl refuses every such return with this same code. Refuse it
    -- here, before anything is restocked, rather than as "not billed".
    IF EXISTS (
      SELECT 1
        FROM public.invoice_items ii
        JOIN public.invoices i ON i.id = ii.invoice_id
       WHERE ii.order_item_id = v_order_item.id
         AND ii.product_id = v_order_item.product_id
         AND ii.quantity > 0
         AND i.invoice_type <> 'credit_memo'
         AND i.status IN ('posted', 'overdue', 'paid')
         AND i.deleted_at IS NULL
         AND ii.unit_size IS DISTINCT FROM coalesce(v_order_item.unit_size, 'ea')
    ) THEN RAISE EXCEPTION 'RETURN_CREDIT_UNIT_MISMATCH'; END IF;
    -- (A2) An older open return of this line priced the old way (the order price, a pooled share, or from before #2066)
    -- holds units without naming their invoice lines; a newer one priced now could take the same units. Refuse until
    -- that one is credited or cancelled (#2066's rule, now for every older line not priced from invoice lines).
    IF EXISTS (
      SELECT 1 FROM public.return_items ori JOIN public.returns orr ON orr.id = ori.return_id
       WHERE ori.order_item_id = v_order_item.id AND orr.id <> v_return_id
         AND orr.order_id = v_order_id AND orr.customer_id = v_customer_id
         AND orr.deleted_at IS NULL AND orr.status IN ('requested', 'approved', 'received')
         AND orr.credit_invoice_id IS NULL AND ori.priced_from <> 'invoice_lines'
    ) THEN
      RAISE EXCEPTION 'RETURN_OLDER_RETURN_AT_ORDER_PRICE: an older return of this product for this customer was priced the old way and is not credited yet; credit or cancel it first';
    END IF;

    INSERT INTO public.return_items (
      return_id, order_item_id, product_id, product_name, quantity, unit,
      unit_price_cents, extended_cents, condition, restock, sort_order, notes, priced_from
    ) VALUES (
      v_return_id, v_order_item.id, v_order_item.product_id, v_order_item.product_name,
      v_qty, coalesce(v_order_item.unit_size, 'ea'),
      0, 0,  -- (A2) priced just below from its posted invoice lines
      coalesce(v_item->>'condition', 'unopened'),
      coalesce((v_item->>'restock')::boolean, false),
      coalesce((v_item->>'sort_order')::integer, v_count), v_item->>'notes',
      'invoice_lines'
    ) RETURNING id INTO v_return_item_id;
    PERFORM public._return_store_lot_allocation_20270315(
      v_return_item_id, nullif(v_item->>'source_invoice_item_id', '')::uuid);
    -- (X9) other live returns' units on no invoice of this line
    v_held := public._return_units_on_no_invoice_20270317(v_order_id, v_order_item.id, v_return_id);
    -- (Sol r1 M13) Units on no invoice get no credit (Taha, 27 Nov), but only an admin may return them: a sales rep is
    -- told what it may still return, whether or not a draft it cannot read exists.
    -- (X9) The rep's limit is unchanged: what the posted lines billed covers this return and every other live return's
    -- units on no invoice (as A2 counted them, all from the posted lines), though X9 prices them off unbilled first; a
    -- picked line is held to its own units by the allocation above (Sol r1 H2: the limit is the whole line's).
    IF NOT public.is_admin() AND coalesce((
         SELECT sum(a.quantity)
           FROM public._return_line_lot_allocation_20270315(v_order_id, v_order_item.id, v_customer_id, v_return_id,
                  v_qty + v_held, NULL) a), 0) < v_qty + v_held THEN
      RAISE EXCEPTION 'RETURN_QUANTITY_EXCEEDS_BILLED_SHARE';
    END IF;
    v_count := v_count + 1;
  END LOOP;

  INSERT INTO public.activity_feed (
    event_type, description, performed_by, related_entity_type, related_entity_id, customer_id
  ) VALUES (
    'return_requested', 'Return ' || v_return_number || ' requested for ' || v_count || ' product(s)',
    v_actor, 'return', v_return_id, v_customer_id
  );

  v_existing := jsonb_build_object(
    'success', true, 'return_id', v_return_id,
    'return_number', v_return_number, 'item_count', v_count
  );
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM public.save_idempotency(p_idempotency_key, 'create_return', v_existing);
  END IF;
  RETURN v_existing;
END;
$function$;

-- 4b. (X9; Sol r1 H3) Receive and credit price a line again while units on no invoice are free for it ---------
CREATE OR REPLACE FUNCTION public._return_price_from_invoice_lines_20270315(p_return_id uuid, p_operation text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_order_id uuid;
  v_customer_id uuid;
  v_line record;
  v_lines jsonb := '[]'::jsonb;
  v_delta bigint := 0;
  v_restricted boolean := NOT public.is_admin();
BEGIN
  SELECT r.order_id, r.customer_id INTO v_order_id, v_customer_id FROM public.returns r WHERE r.id = p_return_id;
  -- (Sol r2 H2) A sales rep re-prices only from invoices invoices_select lets them read (as create_return requires),
  -- checked first, for every line that will be priced here: an order-price line, or units on no invoice when made.
  IF v_restricted
     AND EXISTS (
       SELECT 1 FROM public.return_items ri
        WHERE ri.return_id = p_return_id
          AND public._return_line_to_price_20270317(ri.id))  -- (X9)
     AND EXISTS (
       SELECT 1 FROM public.invoices hidden
        WHERE hidden.order_id = v_order_id
          AND hidden.customer_id = v_customer_id
          AND hidden.invoice_type <> 'credit_memo'
          AND hidden.deleted_at IS NULL
          AND hidden.status IN ('draft', 'unposted', 'posted', 'overdue', 'paid')
          AND NOT (hidden.created_by IS NOT DISTINCT FROM auth.uid()
                   OR hidden.salesman_id IS NOT DISTINCT FROM auth.uid())
     ) THEN RAISE EXCEPTION 'RETURN_SPLIT_INVOICE_NOT_VISIBLE'; END IF;
  -- (Sol r1 H4) A posted sale line of the order line in another unit can never back the credit
  -- (_issue_return_credit_impl refuses it): refuse before anything is restocked or re-priced.
  IF EXISTS (
    SELECT 1
      FROM public.return_items ri
      JOIN public.invoice_items ii ON ii.order_item_id = ri.order_item_id AND ii.product_id = ri.product_id AND ii.quantity > 0
      JOIN public.invoices i ON i.id = ii.invoice_id
     WHERE ri.return_id = p_return_id
       AND ri.priced_from IN ('order_price', 'invoice_lines')
       AND i.invoice_type <> 'credit_memo'
       AND i.status IN ('posted', 'overdue', 'paid')
       AND i.deleted_at IS NULL
       AND ii.unit_size IS DISTINCT FROM ri.unit
  ) THEN RAISE EXCEPTION 'RETURN_CREDIT_UNIT_MISMATCH'; END IF;
  -- (Sol r2 H5) An older open return of the line priced the old way ('unrecorded' or a pooled 'billed_share') holds
  -- units without naming its lots and is credited by the old path: price nothing here until it is credited or cancelled.
  IF EXISTS (
    SELECT 1 FROM public.return_items ri
     WHERE ri.return_id = p_return_id
       AND public._return_line_to_price_20270317(ri.id)  -- (X9)
       AND EXISTS (
         SELECT 1 FROM public.return_items ori JOIN public.returns orr ON orr.id = ori.return_id
          WHERE ori.order_item_id = ri.order_item_id AND orr.id <> p_return_id
            AND orr.order_id = v_order_id AND orr.customer_id = v_customer_id
            AND orr.deleted_at IS NULL AND orr.status IN ('requested', 'approved', 'received')
            AND orr.credit_invoice_id IS NULL AND ori.priced_from IN ('unrecorded', 'billed_share'))
  ) THEN
    RAISE EXCEPTION 'RETURN_OLDER_RETURN_AT_ORDER_PRICE: an older return of this product for this customer was priced the old way and is not credited yet; credit or cancel it first';
  END IF;
  -- (Sol r2 H3; r3 H3) The parts already recorded must still be live lines with room before anything is re-priced, so a
  -- voided line is never silently swapped for another; their exact cents are checked after the line is priced again.
  PERFORM public._return_check_parts_20270315(p_return_id, false);
  -- A line priced at the order price before A2 (#2066) is priced from its posted lines now, oldest first, whatever the
  -- sale's tax or prices (this lifts #2066's RETURN_REPRICE_MIXED_RATES), with one audit row. (Sol r1 H5) Units that
  -- were on no invoice when the return was made are priced from the lines that bill them since (or wait on a draft):
  -- the whole line is priced again, oldest first, from live lines only. (X9; Sol r1 H3) So is a line while units on no invoice are
  -- free for it (an earlier return that held them was cancelled): they come back first.
  FOR v_line IN
    SELECT ri.id, ri.order_item_id, ri.extended_cents, ri.priced_from FROM public.return_items ri
     WHERE ri.return_id = p_return_id
       AND public._return_line_to_price_20270317(ri.id)  -- (X9)
     ORDER BY ri.order_item_id
  LOOP
    PERFORM public._return_store_lot_allocation_20270315(v_line.id, NULL);
    SELECT v_lines || jsonb_build_array(jsonb_build_object(
             'return_item_id', ri.id, 'order_item_id', ri.order_item_id, 'from', v_line.priced_from,
             'old_extended_cents', v_line.extended_cents, 'extended_cents', ri.extended_cents,
             'parts', (SELECT jsonb_agg(jsonb_build_object('invoice_item_id', s.source_invoice_item_id, 'quantity', s.quantity,
                                                           'extended_cents', s.extended_cents))
                         FROM public.return_item_sources s WHERE s.return_item_id = ri.id))),
           v_delta + ri.extended_cents - v_line.extended_cents
      INTO v_lines, v_delta
      FROM public.return_items ri WHERE ri.id = v_line.id;
  END LOOP;
  -- one audit row when anything was re-priced: an order-price line, or cents that moved
  v_lines := (SELECT coalesce(jsonb_agg(x), '[]'::jsonb) FROM jsonb_array_elements(v_lines) x
               WHERE x->>'from' = 'order_price'
                  OR (x->>'old_extended_cents')::bigint IS DISTINCT FROM (x->>'extended_cents')::bigint);
  IF jsonb_array_length(v_lines) > 0 THEN
    INSERT INTO public.financial_audit_log (
      operation_type, entity_type, entity_id, actor_user_id, old_values, new_values, total_impact_cents, description
    ) VALUES (
      p_operation, 'return', p_return_id, auth.uid(), NULL, jsonb_build_object('lines', v_lines), v_delta,
      'Return re-priced from the posted invoice lines it reverses (A2)'
    );
  END IF;
  PERFORM public._return_check_parts_20270315(p_return_id, true);
END;
$function$;

-- 4c. (X9; Sol r1 H1) A first invoice of a delivery leaves out units returned before they were billed ---------
CREATE OR REPLACE FUNCTION public._create_invoice_for_unbilled_delivery_impl_20260718(p_delivery_id uuid, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_expected_scope text DEFAULT NULL::text, p_expected_cents bigint DEFAULT NULL::bigint, p_expected_units numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid; v_existing jsonb; v_delivery record; v_existing_count integer;
  v_invoice_id uuid; v_invoice_number text; v_total_cents bigint := 0;
  v_cost_cents bigint := 0; v_item record; v_result jsonb;
  -- CRX-MONEY-LIFECYCLE-001: see public._allocated_delivery_cents.
  v_line_alloc_cents bigint := 0;
  v_invoice_ids uuid[];
  -- A4: v_rest when this bills the units an active invoice left unbilled; v_order_level when a whole-order invoice
  -- covers the order, so the rest is every unbilled unit on the order. v_scope is what this call does.
  v_rest boolean := false;
  v_order_level boolean := false;
  v_scope text := 'new';
  v_ambiguous_product text;
  v_rest_cents bigint;
  v_rest_units numeric;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match authenticated user';
  END IF;
  IF NOT public.is_billing_staff() THEN RAISE EXCEPTION 'Billing staff (Admin or Office) access required to create an invoice for a delivery'; END IF;  -- (X9)
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'create_invoice_for_unbilled_delivery');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;
  SELECT * INTO v_delivery FROM deliveries WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Delivery not found: %', p_delivery_id; END IF;
  IF v_delivery.status != 'completed' THEN
    RAISE EXCEPTION 'Delivery is not completed (current status: %). Only completed deliveries can be invoiced retroactively.', v_delivery.status;
  END IF;
  IF v_delivery.order_id IS NULL THEN RAISE EXCEPTION 'Delivery has no order_id — cannot auto-invoice an orphan delivery'; END IF;
  -- (X9; Sol r2 #11) a deleted delivery is never invoiced (delivery_billing_remainders leaves it out too)
  IF v_delivery.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'DELIVERY_DELETED: delivery % is deleted; restore it before invoicing', v_delivery.delivery_number
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM orders WHERE id = v_delivery.order_id FOR UPDATE;

  -- CODE-RABBIT FIX: child allocation inserts take a KEY SHARE lock on their
  -- parent item. Lock every item in stable id order before checking OIFA rows.
  PERFORM 1
    FROM order_items
   WHERE order_id = v_delivery.order_id
   ORDER BY id
   FOR UPDATE;

  -- The flag alone doesn't refuse a Bill Split sale: a field allocation removed after a part delivery
  -- leaves it set with no field split to bill through.
  IF ((SELECT COALESCE(needs_split_billing, false) FROM orders WHERE id = v_delivery.order_id)
      AND NOT public._order_has_bill_split(v_delivery.order_id))
     OR EXISTS (
       SELECT 1 FROM order_item_field_allocations oifa
       JOIN order_items oi ON oi.id = oifa.order_item_id
       WHERE oi.order_id = v_delivery.order_id
     ) THEN
    RAISE EXCEPTION 'ORDER_NEEDS_SPLIT_BILLING: delivery %''s order uses split billing — a single backfilled invoice would mono-bill it and mis-attribute AR. Create the split invoices through the split-billing flow instead.', v_delivery.delivery_number;
  END IF;

  SELECT COUNT(*) INTO v_existing_count FROM invoices
  WHERE order_id = v_delivery.order_id AND status NOT IN ('voided', 'cancelled')
    AND invoice_type <> 'credit_memo'
    AND (delivery_id = p_delivery_id OR delivery_id IS NULL) AND deleted_at IS NULL;
  IF v_existing_count > 0 THEN
    -- A4 (Mason, 2026-11-25): an invoice that bills fewer units than the delivery delivered leaves the rest on
    -- Unbilled; this bills exactly that rest on a new draft (delivery_billing_remainders).
    IF NOT EXISTS (SELECT 1 FROM public.delivery_billing_remainders r
                    WHERE r.delivery_id = p_delivery_id AND r.unbilled_qty > 0) THEN
      -- (X9; Sol r2 #10) a screen that showed a rest (a return took it since) is told the billing changed
      IF p_expected_scope IN ('rest_delivery', 'rest_order') THEN
        RAISE EXCEPTION 'UNBILLED_SCOPE_CHANGED: delivery %''s billing changed since the screen read it (nothing is left to bill now); reload the delivery and check again', v_delivery.delivery_number
          USING ERRCODE = 'check_violation';
      END IF;
      RAISE EXCEPTION 'This delivery already has an active invoice (or an order-level invoice covers the whole order) — nothing to backfill. Find and review the existing invoice instead.';
    END IF;
    IF public._order_has_bill_split(v_delivery.order_id) THEN
      RAISE EXCEPTION 'BILL_SPLIT_REST_NOT_SUPPORTED: delivery % is billed per payer and part of it is not billed yet; void its Bill Split invoices, then Create Invoice bills it again in full', v_delivery.delivery_number
        USING ERRCODE = 'check_violation';
    END IF;
    v_rest := true;
    -- Beside a whole-order invoice a delivery invoice is refused (ORDER_INVOICE_OVERLAPS_DELIVERY_INVOICE), and the
    -- whole-order lines cover the order rather than one delivery.
    v_order_level := EXISTS (
      SELECT 1 FROM invoices i
       WHERE i.order_id = v_delivery.order_id AND i.delivery_id IS NULL
         AND i.status NOT IN ('voided', 'cancelled') AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL);
    v_scope := CASE WHEN v_order_level THEN 'rest_order' ELSE 'rest_delivery' END;
  END IF;
  -- The screen's confirmation names what it will bill; a change since it was read is refused, not billed. A caller
  -- that names no scope (a screen from before A4) could only ever offer a first invoice, so it gets 'new' only.
  IF COALESCE(p_expected_scope, 'new') IS DISTINCT FROM v_scope THEN
    RAISE EXCEPTION 'UNBILLED_SCOPE_CHANGED: delivery %''s billing changed since the screen read it (it would now be %, not %); reload the delivery and check again', v_delivery.delivery_number, v_scope, COALESCE(p_expected_scope, 'new')
      USING ERRCODE = 'check_violation';
  END IF;
  -- An invoice line with no order line is matched to the order's lines by product. When the order has that product
  -- on more than one order line at different prices, which line it billed is unknown: refuse rather than guess.
  IF v_rest THEN
    SELECT p.product_name INTO v_ambiguous_product
      FROM invoice_items ii
      JOIN invoices i ON i.id = ii.invoice_id
      JOIN products p ON p.id = ii.product_id
     WHERE i.order_id = v_delivery.order_id AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL
       AND i.status NOT IN ('voided', 'cancelled') AND ii.order_item_id IS NULL AND ii.charge_type IS NULL
       AND (SELECT count(*) FROM order_items oi
             WHERE oi.order_id = v_delivery.order_id AND oi.product_id = ii.product_id) > 1
     ORDER BY p.product_name
     LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'UNBILLED_REST_LINE_AMBIGUOUS: an invoice line for % on this order has no order line, and the order has % on more than one order line; link the line to its order line first', v_ambiguous_product, v_ambiguous_product
        USING ERRCODE = 'check_violation';
    END IF;
    -- The screen confirmed these units and cents; a change since (an invoice edited meanwhile) is refused before
    -- anything, an invoice number included, is written.
    SELECT COALESCE(sum(GREATEST(public._allocated_cumulative_cents(x.order_item_id, x.line_billed + x.quantity)
                                 - public._allocated_cumulative_cents(x.order_item_id, x.line_billed), 0)), 0),
           COALESCE(sum(x.quantity), 0)
      INTO v_rest_cents, v_rest_units
      FROM (SELECT r.order_item_id, sum(r.unbilled_qty) AS quantity, max(r.line_billed_qty) AS line_billed
              FROM public.delivery_billing_remainders r
             WHERE r.unbilled_qty > 0
               AND (r.delivery_id = p_delivery_id OR (v_order_level AND r.order_id = v_delivery.order_id))
             GROUP BY r.order_item_id, r.product_id) x;
    IF (p_expected_cents IS NOT NULL AND p_expected_cents IS DISTINCT FROM v_rest_cents)
       OR (p_expected_units IS NOT NULL AND round(p_expected_units, 4) IS DISTINCT FROM round(v_rest_units, 4)) THEN
      RAISE EXCEPTION 'UNBILLED_SCOPE_CHANGED: delivery %''s billing changed since the screen read it (the rest is now % units for % cents, not % for %); reload the delivery and check again', v_delivery.delivery_number, v_rest_units, v_rest_cents, p_expected_units, p_expected_cents
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- Billing plan M2: a Bill Split sale is drafted per payer, as completing the delivery does.
  IF public._order_has_bill_split(v_delivery.order_id) THEN
    v_invoice_ids := public._create_bill_split_delivery_invoices(
      p_delivery_id,
      -- Dated the day it runs, as a plain Create Invoice is (Mason, 2026-11-09): a rush sale billed after pricing
      -- lands in the month it was billed.
      (now() AT TIME ZONE 'America/Chicago')::date,
      v_actor);
    IF cardinality(v_invoice_ids) = 0 THEN
      RAISE EXCEPTION 'BILL_SPLIT_NOTHING_TO_BILL: delivery % delivered no quantity, so there is nothing to bill', v_delivery.delivery_number
        USING ERRCODE = 'check_violation';
    END IF;
    -- The flag stays while another completed delivery on the order is still unbilled.
    UPDATE orders SET needs_split_billing = false, updated_at = now()
     WHERE id = v_delivery.order_id AND needs_split_billing
       AND NOT EXISTS (
         SELECT 1 FROM deliveries d
          WHERE d.order_id = v_delivery.order_id AND d.id <> p_delivery_id
            AND d.status = 'completed' AND d.deleted_at IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM invoices i
               WHERE i.delivery_id = d.id AND i.status NOT IN ('voided', 'cancelled')
                 AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL));
    SELECT id, invoice_number INTO v_invoice_id, v_invoice_number FROM invoices WHERE id = v_invoice_ids[1];
    v_result := jsonb_build_object('success', true, 'delivery_id', p_delivery_id, 'billed_rest', false, 'scope', v_scope,
      'invoice_id', v_invoice_id, 'invoice_number', v_invoice_number, 'invoice_ids', to_jsonb(v_invoice_ids),
      'invoice_numbers', (SELECT jsonb_agg(invoice_number ORDER BY invoice_number) FROM invoices WHERE id = ANY (v_invoice_ids)),
      'total_cents', (SELECT sum(total_amount_cents) FROM invoices WHERE id = ANY (v_invoice_ids)));
    IF p_idempotency_key IS NOT NULL THEN
      PERFORM save_idempotency(p_idempotency_key, 'create_invoice_for_unbilled_delivery', v_result);
    END IF;
    RETURN v_result;
  END IF;
  -- (X9; Sol r1 H1) Units returned before they were billed are not billed by a first invoice either; when every unit
  -- was returned there is nothing to draft (checked before an invoice number is drawn).
  IF NOT v_rest
     AND EXISTS (SELECT 1 FROM public.delivery_billing_remainders r WHERE r.delivery_id = p_delivery_id
                  AND r.delivered_qty - r.billed_qty - r.unbilled_qty > 0)
     AND NOT EXISTS (SELECT 1 FROM public.delivery_billing_remainders r WHERE r.delivery_id = p_delivery_id
                      AND r.unbilled_qty > 0) THEN
    RAISE EXCEPTION 'UNBILLED_ALL_RETURNED: every unit delivery % delivered was returned before it was billed; there is nothing to bill', v_delivery.delivery_number
      USING ERRCODE = 'check_violation';
  END IF;
  v_invoice_number := next_invoice_number('chemical_sale');
  INSERT INTO invoices (invoice_number, invoice_type, order_id, customer_id, delivery_id,
    status, invoice_date, total_amount_cents, total_cost_cents, created_by)
  VALUES (v_invoice_number, 'chemical_sale', v_delivery.order_id, v_delivery.customer_id,
    CASE WHEN v_order_level THEN NULL ELSE p_delivery_id END, 'draft', (now() AT TIME ZONE 'America/Chicago')::date, 0, 0, v_actor) RETURNING id INTO v_invoice_id;
  -- A4: the rest is drafted from delivery_billing_remainders, one line per order line and product, priced at the order
  -- line's allocation for these units after every unit already billed on that line (editor-added lines included). On
  -- a whole-order invoice it bills every unbilled unit on the order.
  IF v_rest THEN
    FOR v_item IN
      SELECT r.order_item_id, r.product_id, sum(r.unbilled_qty) AS quantity, max(r.line_billed_qty) AS line_billed,
             oi.price_per_unit, oi.cost_per_unit, oi.product_name AS oi_product_name, p.product_name AS p_name,
             (SELECT di.unit_size FROM delivery_items di
               WHERE di.order_item_id = r.order_item_id AND di.product_id = r.product_id
                 AND (v_order_level OR di.delivery_id = p_delivery_id)
               ORDER BY di.id LIMIT 1) AS unit_size
        FROM public.delivery_billing_remainders r
        JOIN order_items oi ON oi.id = r.order_item_id
        JOIN products p ON p.id = r.product_id
       WHERE r.unbilled_qty > 0
         AND (r.delivery_id = p_delivery_id OR (v_order_level AND r.order_id = v_delivery.order_id))
       GROUP BY r.order_item_id, r.product_id, oi.price_per_unit, oi.cost_per_unit, oi.product_name, p.product_name
       ORDER BY r.order_item_id, r.product_id
    LOOP
      v_line_alloc_cents := GREATEST(
        public._allocated_cumulative_cents(v_item.order_item_id, v_item.line_billed + v_item.quantity)
        - public._allocated_cumulative_cents(v_item.order_item_id, v_item.line_billed), 0);
      v_total_cents := v_total_cents + v_line_alloc_cents;
      v_cost_cents := v_cost_cents + ROUND(v_item.quantity * COALESCE(v_item.cost_per_unit, 0) * 100)::bigint;
      INSERT INTO invoice_items (invoice_id, order_item_id, product_id, description,
        quantity, unit_price_cents, extended_cents, cost_cents, unit_size)
      VALUES (v_invoice_id, v_item.order_item_id, v_item.product_id,
        COALESCE(v_item.oi_product_name, v_item.p_name), v_item.quantity,
        ROUND(v_item.price_per_unit * 100)::bigint,
        v_line_alloc_cents,
        ROUND(COALESCE(v_item.cost_per_unit, 0) * 100)::bigint, v_item.unit_size);
    END LOOP;
  END IF;
  FOR v_item IN
    -- (X9) less the units returned before they were billed (delivery_billing_remainders), off this delivery's lines of
    -- that order line and product in line order
    SELECT x.product_id, x.quantity_delivered - LEAST(x.quantity_delivered, GREATEST(x.returned - x.before, 0)) AS quantity_delivered,
      x.unit_size, x.order_item_id, x.price_per_unit, x.cost_per_unit, x.oi_product_name, x.p_name
    FROM (
    SELECT di.product_id, di.quantity_delivered, di.unit_size, di.order_item_id,
      oi.price_per_unit, oi.cost_per_unit, oi.product_name AS oi_product_name, p.product_name AS p_name,
      COALESCE(rt.returned, 0) AS returned,
      COALESCE(sum(di.quantity_delivered) OVER (PARTITION BY di.order_item_id, di.product_id ORDER BY di.id
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before
    FROM delivery_items di JOIN order_items oi ON oi.id = di.order_item_id
    JOIN products p ON p.id = di.product_id
    LEFT JOIN (SELECT r.order_item_id, r.product_id, sum(r.delivered_qty - r.billed_qty - r.unbilled_qty) AS returned
                 FROM public.delivery_billing_remainders r WHERE r.delivery_id = p_delivery_id
                GROUP BY r.order_item_id, r.product_id) rt ON rt.order_item_id = di.order_item_id AND rt.product_id = di.product_id
    WHERE di.delivery_id = p_delivery_id AND COALESCE(di.quantity_delivered, 0) > 0
      AND NOT v_rest
    ) x
    WHERE x.quantity_delivered - LEAST(x.quantity_delivered, GREATEST(x.returned - x.before, 0)) > 0
  LOOP
    v_line_alloc_cents := public._allocated_delivery_cents(
                            v_item.order_item_id, v_item.quantity_delivered, NULL);
    v_total_cents := v_total_cents + v_line_alloc_cents;
    v_cost_cents := v_cost_cents + ROUND(v_item.quantity_delivered * COALESCE(v_item.cost_per_unit, 0) * 100)::bigint;
    INSERT INTO invoice_items (invoice_id, order_item_id, product_id, description,
      quantity, unit_price_cents, extended_cents, cost_cents, unit_size)
    VALUES (v_invoice_id, v_item.order_item_id, v_item.product_id,
      COALESCE(v_item.oi_product_name, v_item.p_name), v_item.quantity_delivered,
      ROUND(v_item.price_per_unit * 100)::bigint,
      v_line_alloc_cents,
      ROUND(COALESCE(v_item.cost_per_unit, 0) * 100)::bigint, v_item.unit_size);
  END LOOP;
  UPDATE invoices SET total_amount_cents = v_total_cents, total_cost_cents = v_cost_cents WHERE id = v_invoice_id;
  INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_role,
    new_values, total_impact_cents, description)
  VALUES ('invoice_created', 'invoice', v_invoice_id,
    (SELECT role FROM profiles WHERE id = v_actor),
    jsonb_build_object('invoice_number', v_invoice_number, 'delivery_id', p_delivery_id,
      'order_id', v_delivery.order_id, 'customer_id', v_delivery.customer_id, 'total_cents', v_total_cents, 'billed_rest', v_rest, 'scope', v_scope),
    v_total_cents, 'Invoice ' || v_invoice_number
      || CASE v_scope WHEN 'rest_order' THEN ' bills the unbilled rest of the order of completed delivery '
                      WHEN 'rest_delivery' THEN ' bills the unbilled rest of completed delivery '
                      ELSE ' backfilled for completed delivery ' END
      || v_delivery.delivery_number);
  INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES ('invoice_backfilled_for_delivery', CASE v_scope WHEN 'rest_order' THEN 'Drafted invoice ' || v_invoice_number || ' for the unbilled rest of the order of'
      WHEN 'rest_delivery' THEN 'Drafted invoice ' || v_invoice_number || ' for the unbilled rest of'
      ELSE 'Backfilled draft invoice ' || v_invoice_number || ' for' END ||
    ' completed delivery ' || v_delivery.delivery_number, v_actor, 'invoice', v_invoice_id, v_delivery.customer_id);
  v_result := jsonb_build_object('success', true, 'delivery_id', p_delivery_id,
    'invoice_id', v_invoice_id, 'invoice_number', v_invoice_number, 'total_cents', v_total_cents,
    'billed_rest', v_rest, 'scope', v_scope);
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'create_invoice_for_unbilled_delivery', v_result);
  END IF;
  RETURN v_result;
END;
$function$;

-- 4e. (X9; Taha 30 Nov, Sol r2 #2 #4 #6) The order cap every bill goes through: no bill includes units a return holds
CREATE OR REPLACE FUNCTION public._order_invoice_overbilling(p_order_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE v_bad record; v_pin record;  -- (X9)
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.invoice_items ii JOIN public.invoices i ON i.id = ii.invoice_id
     WHERE i.order_id = p_order_id AND i.invoice_type <> 'credit_memo'
       AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled')
       AND ((ii.product_id IS NULL AND ii.charge_type IS NULL)
         OR (ii.product_id IS NOT NULL AND (ii.quantity IS NULL OR ii.quantity < 0))
         OR (ii.order_item_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM public.order_items oi WHERE oi.id = ii.order_item_id
             AND oi.order_id = p_order_id AND oi.product_id IS NOT DISTINCT FROM ii.product_id)))
  ) THEN
    RETURN 'LINE_INVALID: sale lines need a matching product and nonnegative quantity; non-product lines need a charge type.';
  END IF;
  -- (X9; Sol r3 #4; Taha 30 Nov: refuse) while a return holds units of a product the sale has on more than one order
  -- line, every line billing it names its order line, so the hold stays on the line it came off
  IF EXISTS (
    SELECT 1 FROM public.invoice_items ii JOIN public.invoices i ON i.id = ii.invoice_id
     WHERE i.order_id = p_order_id AND i.invoice_type <> 'credit_memo'
       AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled')
       AND ii.order_item_id IS NULL AND ii.charge_type IS NULL AND ii.product_id IS NOT NULL
       AND (SELECT count(*) FROM public.order_items o2 WHERE o2.order_id = p_order_id AND o2.product_id = ii.product_id) > 1
       AND EXISTS (SELECT 1 FROM public.order_items o3 WHERE o3.order_id = p_order_id AND o3.product_id = ii.product_id
                     AND public._return_units_on_no_invoice_20270317(p_order_id, o3.id, NULL) > 0)
  ) THEN
    RETURN 'LINE_INVALID: a line naming no order line bills a product the sale has on more than one order line while a return holds units of it; link the line to its order line.';
  END IF;
  -- The existing overlap guard enforces one billing shape per order. Match its
  -- document precision: delivery invoices store each row; order splits store a full line.
  WITH invoice_mode AS (
    SELECT EXISTS (
      SELECT 1 FROM public.invoices i WHERE i.order_id = p_order_id AND i.delivery_id IS NOT NULL
        AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL
        AND i.status NOT IN ('voided', 'cancelled')
    ) AS per_delivery
  ), allowed AS (
    SELECT di.order_item_id, di.product_id,
           CASE WHEN (SELECT per_delivery FROM invoice_mode)
             THEN sum(round(coalesce(di.quantity_delivered, 0), 4))
             ELSE round(sum(coalesce(di.quantity_delivered, 0)), 4) END AS qty
      FROM public.delivery_items di
      JOIN public.deliveries d ON d.id = di.delivery_id
     WHERE d.order_id = p_order_id AND d.status = 'completed' AND d.deleted_at IS NULL
     GROUP BY di.order_item_id, di.product_id
  ), billed AS (
      SELECT ii.order_item_id, ii.product_id, ii.quantity AS quantity
      FROM public.invoice_items ii
      JOIN public.invoices i ON i.id = ii.invoice_id
      LEFT JOIN public.deliveries d ON d.id = i.delivery_id
     WHERE i.order_id = p_order_id AND i.invoice_type <> 'credit_memo'
       AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled')
       AND NOT (i.status = 'draft' AND coalesce(d.is_quick_delivery, false)
                AND d.deleted_at IS NULL
                AND (d.status IN ('scheduled', 'in_progress')
                  OR (d.status = 'completed' AND public._delivery_invoice_overbilling(i.id) IS NOT NULL)))
       AND ii.product_id IS NOT NULL
  ), held AS (
    -- (X9; Taha 30 Nov) units a live or settled return took off the order's units on no invoice: no bill, from any
    -- path (the invoice editor, Bill the rest, a first invoice, a split), may include them
    SELECT oi.id AS order_item_id, oi.product_id,
           public._return_units_on_no_invoice_20270317(p_order_id, oi.id, NULL) AS qty
      FROM public.order_items oi WHERE oi.order_id = p_order_id
  ), over_line AS (
    SELECT b.product_id, sum(b.quantity) AS billed_qty,
           (SELECT coalesce(sum(a.qty), 0) FROM allowed a
             WHERE a.order_item_id = b.order_item_id AND a.product_id = b.product_id)
           - (SELECT coalesce(sum(h.qty), 0) FROM held h  -- (X9)
               WHERE h.order_item_id = b.order_item_id AND h.product_id = b.product_id) AS allowed_qty
      FROM billed b WHERE b.order_item_id IS NOT NULL
     GROUP BY b.order_item_id, b.product_id
  ), over_product AS (
    SELECT b.product_id, sum(b.quantity) AS billed_qty,
           (SELECT coalesce(sum(a.qty), 0) FROM allowed a
             WHERE a.product_id = b.product_id)
           - (SELECT coalesce(sum(h.qty), 0) FROM held h WHERE h.product_id = b.product_id) AS allowed_qty  -- (X9)
      FROM billed b GROUP BY b.product_id
  )
  SELECT * INTO v_bad FROM (
    SELECT * FROM over_line UNION ALL SELECT * FROM over_product
  ) quantities WHERE billed_qty > allowed_qty
  ORDER BY product_id LIMIT 1;  -- Split generation conserves source quantities to four places.
  IF FOUND THEN
    RETURN format('Product billing totals %s units; completed deliveries, less units returned before they were billed, allow %s. Refresh the invoice and bill only delivered goods that were not returned.',
                  v_bad.billed_qty, v_bad.allowed_qty);
  END IF;
  -- (X9; Sol r3 #3) and per delivery: a hold is pinned to the delivery it came off, so no bill there may take its units
  IF EXISTS (SELECT 1 FROM public.return_item_holds h JOIN public.return_items ri ON ri.id = h.return_item_id
               JOIN public.returns rr ON rr.id = ri.return_id
              WHERE rr.order_id = p_order_id AND rr.deleted_at IS NULL AND rr.status NOT IN ('rejected', 'cancelled')) THEN
    SELECT r.billed_qty, r.delivered_qty, hp.qty INTO v_pin
      FROM public.delivery_billing_remainders r
      JOIN public.order_items line ON line.id = r.order_item_id AND r.product_id = line.product_id
      JOIN (SELECT h.delivery_id, ri.order_item_id, sum(h.quantity) AS qty
              FROM public.return_item_holds h JOIN public.return_items ri ON ri.id = h.return_item_id
              JOIN public.returns rr ON rr.id = ri.return_id
             WHERE rr.order_id = p_order_id AND rr.deleted_at IS NULL AND rr.status NOT IN ('rejected', 'cancelled')
             GROUP BY h.delivery_id, ri.order_item_id) hp
        ON hp.delivery_id = r.delivery_id AND hp.order_item_id = r.order_item_id
     WHERE r.order_id = p_order_id AND r.billed_qty + hp.qty > r.delivered_qty
     LIMIT 1;
    IF FOUND THEN
      RETURN format('Billing on one delivery totals %s of its %s units, and a return holds %s of them there. Bill only units that were not returned.',
                    v_pin.billed_qty, v_pin.delivered_qty, v_pin.qty);
    END IF;
  END IF;
  RETURN NULL;
END;
$function$;
ALTER FUNCTION public._order_invoice_overbilling(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._order_invoice_overbilling(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 4d. (X9; Sol r2 #3) A return that ends without taking its units (cancelled, rejected or deleted) frees the units on no
-- invoice it held: the other open returns of those order lines are priced again at once, in the same transaction and
-- under the order row and per-line locks receive and credit take, so they take the freed units first and Bill the rest
-- never offers units a live return should hold.
CREATE FUNCTION public._return_frees_units_reprice_peers_20270317()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_line uuid;
  v_peer uuid;
BEGIN
  IF NEW.order_id IS NULL THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.orders o WHERE o.id = NEW.order_id FOR UPDATE;
  -- its holds go: a return that ends holds nothing (the Bill the rest view reads the holds alone)
  DELETE FROM public.return_item_holds h USING public.return_items ri
   WHERE ri.id = h.return_item_id AND ri.return_id = NEW.id;
  FOR v_line IN SELECT oi.id FROM public.order_items oi WHERE oi.order_id = NEW.order_id ORDER BY oi.id LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(v_line::text, 361));
  END LOOP;
  FOR v_peer IN
    SELECT DISTINCT r.id
      FROM public.returns r
      JOIN public.return_items ri ON ri.return_id = r.id
     WHERE r.order_id = NEW.order_id AND r.id <> NEW.id
       AND r.deleted_at IS NULL AND r.status IN ('requested', 'approved', 'received') AND r.credit_invoice_id IS NULL
       AND ri.order_item_id IN (SELECT x.order_item_id FROM public.return_items x WHERE x.return_id = NEW.id)
       AND ri.priced_from = 'invoice_lines'
       AND public._return_line_to_price_20270317(ri.id)
     ORDER BY r.id
  LOOP
    -- the audit row names the re-price (return_approved: an open return's price, before receipt or credit)
    PERFORM public._return_price_from_invoice_lines_20270315(v_peer, 'return_approved');
  END LOOP;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public._return_frees_units_reprice_peers_20270317() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_return_frees_units_reprice_peers
  AFTER UPDATE OF status, deleted_at ON public.returns
  FOR EACH ROW
  WHEN ((NEW.status IN ('cancelled', 'rejected') AND OLD.status NOT IN ('cancelled', 'rejected'))
        OR (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL))
  EXECUTE FUNCTION public._return_frees_units_reprice_peers_20270317();

-- 4f. (X9; Sol on the M8 rebuild, HIGH #3) A soft-deleted return that is restored takes its units on no invoice back,
-- pinned again in the same transaction; when the sale has billed them since, the restore is refused (review it).
CREATE FUNCTION public._return_restored_repin_20270317()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ri record;
  v_line uuid;
BEGIN
  IF NEW.order_id IS NULL OR NEW.status IN ('rejected', 'cancelled') THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.orders o WHERE o.id = NEW.order_id FOR UPDATE;
  FOR v_line IN SELECT oi.id FROM public.order_items oi WHERE oi.order_id = NEW.order_id ORDER BY oi.id LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(v_line::text, 361));
  END LOOP;
  FOR v_ri IN
    SELECT ri.id, ri.quantity - COALESCE((SELECT sum(src.quantity) FROM public.return_item_sources src
                                           WHERE src.return_item_id = ri.id), 0) AS need
      FROM public.return_items ri
     WHERE ri.return_id = NEW.id AND ri.priced_from = 'invoice_lines'
     ORDER BY ri.id
  LOOP
    IF v_ri.need > 0 AND public._return_pin_holds_20270317(v_ri.id, v_ri.need) < v_ri.need THEN
      RAISE EXCEPTION 'RETURN_RESTORE_UNITS_BILLED: units this return held were billed while it was deleted; cancel it and create it again, or credit it by hand';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public._return_restored_repin_20270317() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_return_restored_repin
  AFTER UPDATE OF deleted_at ON public.returns
  FOR EACH ROW
  WHEN (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
  EXECUTE FUNCTION public._return_restored_repin_20270317();

-- 5. (X9) The Returns preview reads the units a return takes first (a new column, so the function is re-created) --
DROP FUNCTION public.get_return_line_sources(uuid, uuid);
CREATE FUNCTION public.get_return_line_sources(p_order_id uuid, p_customer_id uuid)
 RETURNS TABLE(order_item_id uuid, invoice_item_id uuid, invoice_number text, posted_at timestamptz,
               lot_qty numeric, lot_cents bigint, used_qty numeric, used_cents bigint, on_draft boolean,
               unlinked_qty numeric, unlinked_cents bigint, unbilled_first_qty numeric)
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_memos_hidden boolean;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active = true AND role IN ('admin', 'sales_rep')
  ) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  -- Only for a caller who may read every live invoice billing this customer on this order (create_return's rule);
  -- anyone else gets nothing.
  IF NOT public.is_admin() AND EXISTS (
    SELECT 1 FROM public.invoices hidden
     WHERE hidden.order_id = p_order_id
       AND hidden.customer_id = p_customer_id
       AND hidden.invoice_type <> 'credit_memo'
       AND hidden.deleted_at IS NULL
       AND hidden.status IN ('posted', 'overdue', 'paid')
       AND NOT (hidden.created_by IS NOT DISTINCT FROM auth.uid()
                OR hidden.salesman_id IS NOT DISTINCT FROM auth.uid())
  ) THEN RETURN; END IF;
  v_memos_hidden := NOT public.is_admin() AND EXISTS (
    SELECT 1 FROM public.invoices hidden
     WHERE hidden.order_id = p_order_id
       AND hidden.customer_id = p_customer_id
       AND hidden.invoice_type = 'credit_memo'
       AND hidden.deleted_at IS NULL
       AND NOT (hidden.created_by IS NOT DISTINCT FROM auth.uid()
                OR hidden.salesman_id IS NOT DISTINCT FROM auth.uid()));
  RETURN QUERY
  SELECT x.order_item_id, x.invoice_item_id, x.invoice_number, x.posted_at, x.lot_qty, x.lot_cents,
         -- (Sol r4 H1) what is used of a line counts its credit memos: 0 too, to a caller who cannot read them all
         CASE WHEN v_memos_hidden THEN 0 ELSE x.used_qty END,
         CASE WHEN v_memos_hidden THEN 0 ELSE x.used_cents END::bigint, x.on_draft,
         -- (Sol r3 H4) old credits naming no line come from credit memos: 0 to a caller who cannot read them all
         CASE WHEN v_memos_hidden THEN 0 ELSE coalesce(n.qty, 0) END,
         CASE WHEN v_memos_hidden THEN 0 ELSE coalesce(n.cents, 0) END::bigint,
         -- (X9) the line's units on no invoice a new return takes first, at no credit (the allocator's own figure)
         coalesce(uf.quantity, 0)
    FROM (
      SELECT oi.id AS order_item_id, ii.id AS invoice_item_id, i.invoice_number, l.posted_at, l.created_at,
             u.lot_qty, u.lot_cents, u.used_qty, u.used_cents, false AS on_draft
        FROM public.order_items oi
        CROSS JOIN LATERAL public._return_line_lots_20270315(p_order_id, oi.id, p_customer_id) l
        JOIN public.invoice_items ii ON ii.id = l.id
        JOIN public.invoices i ON i.id = ii.invoice_id
        CROSS JOIN LATERAL public._return_lot_use_20270315(l.id, NULL) u
       WHERE oi.order_id = p_order_id
      UNION ALL
      -- (Sol r1 M19) units on this customer's drafts of the line: create_return makes them wait until it is posted
      SELECT oi.id, di.id, i.invoice_number, NULL::timestamptz, di.created_at,
             di.quantity, public._standing_discount_net_cents_20261231(di.id), 0::numeric, 0::bigint, true
        FROM public.order_items oi
        JOIN public.invoice_items di ON di.order_item_id = oi.id AND di.product_id = oi.product_id
         AND di.unit_size IS NOT DISTINCT FROM coalesce(oi.unit_size, 'ea') AND di.quantity > 0
        JOIN public.invoices i ON i.id = di.invoice_id
       WHERE oi.order_id = p_order_id AND i.order_id = p_order_id AND i.customer_id = p_customer_id
         AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL AND i.status IN ('draft', 'unposted')
         -- (Sol r2 H1) only to a caller who may read every live invoice of the order, so a hidden draft never shows
         AND (public.is_admin() OR NOT EXISTS (
               SELECT 1 FROM public.invoices hidden
                WHERE hidden.order_id = p_order_id
                  AND hidden.invoice_type <> 'credit_memo'
                  AND hidden.deleted_at IS NULL
                  AND hidden.status IN ('draft', 'unposted', 'posted', 'overdue', 'paid')
                  AND NOT (hidden.created_by IS NOT DISTINCT FROM auth.uid()
                           OR hidden.salesman_id IS NOT DISTINCT FROM auth.uid())))
    ) x
    -- (Sol r2 #15) the line's credits that name no lot (matched as the allocator matches them)
    LEFT JOIN LATERAL (
      SELECT sum(-cl.quantity) AS qty, sum(-cl.extended_cents) AS cents
        FROM public.invoice_items cl
        JOIN public.invoices ci ON ci.id = cl.invoice_id
        JOIN public.order_items oi ON oi.id = cl.order_item_id
       WHERE cl.order_item_id = x.order_item_id AND cl.product_id = oi.product_id
         AND cl.unit_size IS NOT DISTINCT FROM coalesce(oi.unit_size, 'ea')
         AND cl.quantity < 0 AND cl.return_credit_source_item_id IS NULL
         AND ci.order_id = p_order_id AND ci.customer_id = p_customer_id
         AND ci.invoice_type = 'credit_memo' AND ci.deleted_at IS NULL AND ci.status IN ('posted', 'overdue', 'paid')
    ) n ON true
    LEFT JOIN public._return_unbilled_first_20270317(p_order_id, p_customer_id, NULL) uf ON uf.order_item_id = x.order_item_id
   ORDER BY x.order_item_id, x.on_draft, x.posted_at NULLS LAST, x.created_at, x.invoice_item_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_return_line_sources(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_return_line_sources(uuid, uuid) TO authenticated, service_role;

-- (X9; Sol r3 #6) Returns made under A2 before this file hold units on no invoice without a pin: pin them now, oldest
-- return first. One whose units the sale has billed since cannot be pinned: the apply stops and names it, to review
-- (cancel it and create it again, or credit it by hand) before applying again. Nothing is changed when it stops.
DO $backfill$
DECLARE
  v_ri record;
  v_bad text := '';
BEGIN
  FOR v_ri IN
    SELECT ri.id, rr.return_number,
           ri.quantity - COALESCE((SELECT sum(src.quantity) FROM public.return_item_sources src WHERE src.return_item_id = ri.id), 0) AS need
      FROM public.return_items ri JOIN public.returns rr ON rr.id = ri.return_id
     WHERE ri.priced_from = 'invoice_lines' AND rr.deleted_at IS NULL AND rr.status NOT IN ('rejected', 'cancelled')
       AND ri.quantity > COALESCE((SELECT sum(src.quantity) FROM public.return_item_sources src WHERE src.return_item_id = ri.id), 0)
     ORDER BY rr.created_at, rr.id, ri.id
  LOOP
    IF public._return_pin_holds_20270317(v_ri.id, v_ri.need) < v_ri.need THEN
      v_bad := v_bad || CASE WHEN v_bad = '' THEN '' ELSE ', ' END || v_ri.return_number;
    END IF;
  END LOOP;
  IF v_bad <> '' THEN
    RAISE EXCEPTION 'BILL_REST_MINUS_RETURNS_RECONCILE: these returns hold units on no invoice that the sale has billed since: %. Review each (cancel it and create it again, or credit it by hand), then apply again', v_bad;
  END IF;
END
$backfill$;

DO $postflight$
DECLARE
  v_bad text;
BEGIN
  IF (SELECT string_agg(attname || ':' || format_type(atttypid, atttypmod), ',' ORDER BY attnum)
        FROM pg_attribute WHERE attrelid = 'public.delivery_billing_remainders'::regclass AND attnum > 0 AND NOT attisdropped)
       IS DISTINCT FROM 'delivery_id:uuid,order_id:uuid,order_item_id:uuid,product_id:uuid,delivered_qty:numeric,billed_qty:numeric,unbilled_qty:numeric,line_billed_qty:numeric,unbilled_cents:bigint,order_rest_cents:bigint'
     OR (SELECT md5(pg_get_viewdef('public.delivery_billing_remainders'::regclass))) IS DISTINCT FROM '4ee7859f10393920d59070dbaf4d4655'
     OR (SELECT reloptions FROM pg_class WHERE oid = 'public.delivery_billing_remainders'::regclass) IS DISTINCT FROM ARRAY['security_invoker=true']::text[]
     OR has_table_privilege('anon', 'public.delivery_billing_remainders', 'SELECT')
     OR NOT has_table_privilege('authenticated', 'public.delivery_billing_remainders', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.delivery_billing_remainders', 'SELECT')
     OR has_table_privilege('authenticated', 'public.delivery_billing_remainders', 'INSERT, UPDATE, DELETE, TRUNCATE') THEN
    RAISE EXCEPTION 'BILL_REST_MINUS_RETURNS_POSTFLIGHT: delivery_billing_remainders is not the expected view, options or grants';
  END IF;
  SELECT string_agg(f.name, ', ') INTO v_bad
    FROM (VALUES
      ('public._return_store_lot_allocation_20270315(uuid,uuid)', false, 1, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._create_return_intent_impl_20260812(jsonb,jsonb,text)', true, 2, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public.get_return_line_sources(uuid,uuid)', true, 0, ARRAY['postgres=X/postgres', 'authenticated=X/postgres', 'service_role=X/postgres']::aclitem[]),
      ('public._return_price_from_invoice_lines_20270315(uuid,text)', false, 0, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._create_invoice_for_unbilled_delivery_impl_20260718(uuid,uuid,text,text,bigint,numeric)', true, 5, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._return_line_to_price_20270317(uuid)', false, 0, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._return_pin_holds_20270317(uuid,numeric)', false, 0, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._return_held_units_20270317()', true, 0, ARRAY['postgres=X/postgres', 'authenticated=X/postgres', 'service_role=X/postgres']::aclitem[]),
      ('public._return_restored_repin_20270317()', true, 0, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._order_invoice_overbilling(uuid)', true, 0, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._return_frees_units_reprice_peers_20270317()', true, 0, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._return_share_only_20270317(uuid,uuid)', false, 0, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._return_units_on_no_invoice_20270317(uuid,uuid,uuid)', false, 0, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._return_unbilled_first_20270317(uuid,uuid,uuid)', false, 0, ARRAY['postgres=X/postgres']::aclitem[])
    ) AS f(name, secdef, ndef, acl)
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_proc p
      WHERE p.oid = to_regprocedure(f.name)
        AND (position('(X9)' in p.prosrc) > 0 OR f.name LIKE '%_20270317(%')
        AND p.proowner = 'postgres'::regrole
        AND p.prosecdef = f.secdef
        AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
        AND p.proacl = f.acl
        AND p.pronargdefaults = f.ndef);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'BILL_REST_MINUS_RETURNS_POSTFLIGHT: not as written: %', v_bad;
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.return_item_holds'::regclass)
     OR has_table_privilege('authenticated', 'public.return_item_holds', 'SELECT, INSERT, UPDATE, DELETE')
     OR has_table_privilege('anon', 'public.return_item_holds', 'SELECT') THEN
    RAISE EXCEPTION 'BILL_REST_MINUS_RETURNS_POSTFLIGHT: return_item_holds is writable or readable without RLS';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_return_restored_repin'
                  AND tgrelid = 'public.returns'::regclass AND NOT tgisinternal AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'BILL_REST_MINUS_RETURNS_POSTFLIGHT: the restore re-pin trigger is missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_return_frees_units_reprice_peers'
                  AND tgrelid = 'public.returns'::regclass AND NOT tgisinternal AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'BILL_REST_MINUS_RETURNS_POSTFLIGHT: the peer re-price trigger is missing';
  END IF;
  -- every order already within the cap (no return holds units yet when this ships with A2)
  IF EXISTS (SELECT 1 FROM (SELECT DISTINCT i.order_id FROM public.invoices i WHERE i.order_id IS NOT NULL
                AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled')) x
              WHERE public._order_invoice_overbilling(x.order_id) IS NOT NULL) THEN
    RAISE EXCEPTION 'BILL_REST_MINUS_RETURNS_RECONCILE: these orders bill units a return holds: %. Review their returns first',
      (SELECT string_agg(DISTINCT o.order_number, ', ') FROM public.invoices i JOIN public.orders o ON o.id = i.order_id
        WHERE i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled')
          AND public._order_invoice_overbilling(i.order_id) IS NOT NULL);
  END IF;
  RAISE NOTICE 'BILL_REST_MINUS_RETURNS_POSTFLIGHT_OK: % return line(s) hold units that were on no invoice',
    (SELECT count(*) FROM public.return_items ri JOIN public.returns rr ON rr.id = ri.return_id
      WHERE ri.priced_from = 'invoice_lines' AND rr.deleted_at IS NULL AND rr.status NOT IN ('rejected', 'cancelled')
        AND ri.quantity > COALESCE((SELECT sum(src.quantity) FROM public.return_item_sources src WHERE src.return_item_id = ri.id), 0));
END
$postflight$;
