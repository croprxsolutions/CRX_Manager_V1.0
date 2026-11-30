-- Written 2026-11-27. STATUS: NOT APPLIED (staging candidate). Apply status is tracked only in
-- docs/reference/migrations.d/20270315170000_return_credit_invoice_line.md.
-- Re-read the live ledger before applying. Applies after #2066 (20270315140000_return_tax_change_credit) and ships
-- with it (v0.2.2).
--
-- WHY (A2; Mason, 25 Nov, decision log 2026-11-25-taha-review-a2-return-credit-from-invoice-line): a return credited
--   the order price, or a pooled share of all the line's posted invoices, not what the grower was billed for the units
--   coming back. Order $48.80, invoice lowered to $46.80: a return of 2 credited $97.60, not $93.60. After a $100 lot
--   was credited, one unit of a $110 lot credited $150.63 (with tax; billed $116.88), and of a $50 lot $0 (Sol r3 on
--   #2066). Mason's rule: credit from the exact posted invoice line it reverses, or a line staff pick; never the order
--   price, never a "newest invoice" default.
--
-- WHAT (Taha, 27 Nov: no pick means oldest first, by posting time then line id; units on no invoice get no credit;
--   an old over-credit leaves only what is left; no picker screen, the preview shows the lines):
--   1. return_item_sources: the posted sale line each returned unit is credited from, with its exact cents. RLS: read
--      as the return line and its invoice line are read (Sol r4 H2); no Data API writes. return_items.priced_from gains 'invoice_lines'.
--   2. create_return prices every line from the returner's own posted invoice lines (after each invoice's discount, with
--      its share of its tax): the line staff pick (item source_invoice_item_id; RETURN_INVOICE_LINE_NOT_ON_SALE,
--      RETURN_QUANTITY_EXCEEDS_INVOICE_LINE), or oldest first. Each lot telescopes over what is already credited or held
--      by an open return of it, and never goes past what is left of its cents. Units still on a draft wait, with or
--      without tax (RETURN_UNITS_ON_DRAFT; Mason, 26 Nov). Units on no invoice get no credit (Taha, 27 Nov; X9 takes them
--      off Bill the rest). A split payer still returns only what it was billed. Every rep check stays.
--   3. receive_return and issue_return_credit, under the per-order-line locks they already take and before anything
--      is restocked or credited: a #2066 order-price line is priced from its posted lines oldest first (audit-logged),
--      which lifts #2066's RETURN_REPRICE_MIXED_RATES; every invoice-line price is re-checked against its lines
--      (RETURN_SOURCE_LINE_CHANGED: voided, or credited by another return); the old share and order-price checks skip
--      invoice-line lines.
--   4. _issue_return_credit_impl writes one credit line per recorded invoice line, with exactly its cents and its cost
--      reversal (restocked lines only); no credit line for units on no invoice. Lines priced before A2 keep today's path.
--   5. get_return_line_sources (read only): each posted line of the order for a customer, with what is left on it, for
--      the Returns screen's preview.
--
-- NOT CHANGED: the tax ledger freeze (#2591: credit lines still name their source line), the public wrappers, every
--   trigger, every money amount already stored, lines priced before #2066 ('unrecorded'). Each re-emitted body is the
--   current body (pinned below) plus only the hunks marked (A2). CREATE OR REPLACE keeps each OID, owner and exact ACL.
--
-- ROLLBACK (its own reviewed migration): refuse while any open return (not credited, cancelled or rejected) is priced
--   from invoice lines (a return closed at $0 as "credited" is done; Sol r2 H9), holding an EXCLUSIVE lock on returns
--   (every return writer takes a returns row first, so none waits on the rollback mid-write; Sol r3 #13) and SHARE ROW
--   EXCLUSIVE locks on return_items and return_item_sources (Sol r2 H10); the old bodies would strand it (Sol
--   r1 H7; finish or cancel those first). Then re-emit the four
--   bodies pinned in the preflight, drop get_return_line_sources and the seven _20270315 helpers, put back the priced_from
--   check without 'invoice_lines' after setting such (closed) lines to 'billed_share' (their stored cents stay), then drop
--   return_item_sources. Credits issued meanwhile keep their lines. The prover runs exactly this.
--
-- SOL ROUND 1 (27 Nov; Taha: fix all 7 HIGH and five MED): a part never credits more than its own units' share of the lot
--   (H1); a whole line stays within what its lots billed, counting what credits naming no lot really refunded (H2);
--   parts keep a lot's 4 decimal places (H3); receive refuses a line with a posted lot in another unit before restocking
--   (H4); units on no invoice when the return was made are priced at receive or credit once billed, or wait on a draft
--   (H5); the credit implementation itself re-checks, so the service_role entry point cannot skip it (H6); the rollback
--   above (H7); the draft test matches product and unit (M12); a sales rep cannot return unbilled units and never learns
--   whether a draft it cannot read exists (M13); a return of only unbilled units has nothing to credit
--   (RETURN_NOTHING_TO_CREDIT, M17); the preview lists draft lines (M19).
-- SOL ROUND 2 (28 Nov; Taha: H9 credited $0, fix all 10): the preview shows draft lines only to a caller who can read every
--   invoice (H1); re-pricing at receive checks rep visibility for every line it prices (H2); recorded parts are checked
--   before anything is re-priced, and units billed later are added to them, never swapped (H3); the stale check walks a
--   line in the allocator's order with its whole-line budget (H4); an open older return priced the old way holds
--   re-pricing (H5); duplicate lines compare as uuids (H6); create takes the per-line locks (H7); the credit
--   implementation locks the return row first (H8); nothing to credit ends credited at $0 with a note, no memo (H9);
--   the rollback guard locks the return tables (H10); a retry key replays only its own return (#20); the $0 note
--   says whether the units were billed (#23).
-- SOL ROUND 3 (28 Nov; Taha: refuse billed-at-$0, fix H3 H4 #8 #13, accept H2): only a return none of whose units was
--   billed closes at $0; units billed at $0 or already fully credited are refused, RETURN_CREDIT_BY_HAND (H1; so no
--   $0-closed return holds parts, H2); recorded parts are checked for life and room before units billed since are priced,
--   the whole line is then priced again and checked exactly (H3); preview figures from credit memos a rep cannot read
--   show 0 (H4); an empty return never closes (#8); the rollback locks returns first, then the line tables (#13). Not changed: #21 (the credit header already refuses a session with no
--   user, AUTH_REQUIRED, so that path cannot credit at all); #22 (split payers keep Mason's "not billed" words).
-- SOL ROUND 4 (29 Nov; Taha: fix H1 H2 H5 H6 #14 #16, H3 H4 follow-up): the preview shows 0 used to a caller who cannot
--   read every credit memo (H1); a source row is read only with its invoice (H2); a $0 close checks the period, a live
--   received return, and marks itself a return RPC write (H5); the service_role credit locks the order row before the
--   line locks, as create and issue_return_credit do (H6); a retry key replays only to the user who used it (#14).

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE return_credit_invoice_line_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  IF to_regclass('pg_temp.return_credit_invoice_line_tx') IS NULL
     OR (SELECT transaction_id FROM pg_temp.return_credit_invoice_line_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'RETURN_CREDIT_INVOICE_LINE_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF to_regclass('public.return_item_sources') IS NOT NULL THEN
    RAISE EXCEPTION 'RETURN_CREDIT_INVOICE_LINE_PREFLIGHT: already applied';
  END IF;
  IF to_regprocedure('public._return_order_price_lot_price(uuid,uuid,uuid,uuid,numeric)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                     AND table_name = 'return_items' AND column_name = 'priced_from') THEN
    RAISE EXCEPTION 'RETURN_CREDIT_INVOICE_LINE_PREFLIGHT: #2066 (20270315140000_return_tax_change_credit) must be applied first';
  END IF;
  -- The four SECURITY DEFINER functions re-emitted below, exactly as #2066 (and staging) left them.
  SELECT string_agg(f.name, ', ') INTO v_bad
    FROM (VALUES
      ('public._create_return_intent_impl_20260812(jsonb,jsonb,text)', '01b4a477ced99e9b8257b46714074160', 2, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._receive_return_intent_impl_20260812(uuid,uuid,text)', '1e0bb863015fdab9c87f1fe778c54651', 1, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._issue_return_credit_intent_impl_20260812(uuid,uuid,text)', '9194e89d1892da9b1d7242bcbe5ba7a4', 1, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._issue_return_credit_impl(uuid,uuid,text)', 'a1e3183c3b962501b810e64333313a7c', 1, ARRAY['postgres=X/postgres', 'service_role=X/postgres']::aclitem[])
    ) AS f(name, md5, ndef, acl)
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_proc p
      WHERE p.oid = to_regprocedure(f.name)
        AND md5(replace(p.prosrc, chr(13), '')) = f.md5
        AND p.proowner = 'postgres'::regrole
        AND p.prosecdef
        AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
        AND p.proacl = f.acl
        AND p.pronargdefaults = f.ndef);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'RETURN_CREDIT_INVOICE_LINE_PREFLIGHT: drifted: %', v_bad;
  END IF;
END
$preflight$;

-- 1. (A2) Which posted invoice line each returned unit is credited from ------------------------------------------------
CREATE TABLE public.return_item_sources (
  return_item_id uuid NOT NULL REFERENCES public.return_items (id) ON DELETE CASCADE,
  source_invoice_item_id uuid NOT NULL REFERENCES public.invoice_items (id),
  quantity numeric(14,4) NOT NULL CHECK (quantity > 0 AND quantity < 'Infinity'),  -- (Sol r1 H3) a lot can carry 4 places
  extended_cents bigint NOT NULL CHECK (extended_cents >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (return_item_id, source_invoice_item_id)
);
CREATE INDEX return_item_sources_source_idx ON public.return_item_sources (source_invoice_item_id);
COMMENT ON TABLE public.return_item_sources IS
  'A2 (Mason, 25 Nov): the posted sale invoice line each returned unit is credited from, with its exact cents. Written only by create_return (and receive/credit when they re-price an older order-price line); the credit memo writes one line per row. Units on no invoice have no row and no credit (Taha, 27 Nov).';
ALTER TABLE public.return_item_sources ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.return_item_sources FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.return_item_sources TO authenticated, service_role;
-- Whoever may read the return line may read where it is credited from (return_items_select decides), and only when it
-- may also read that invoice line (Sol r4 H2: invoice_items_select and invoices_select decide).
CREATE POLICY return_item_sources_select ON public.return_item_sources FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.return_items ri WHERE ri.id = return_item_sources.return_item_id)
         AND EXISTS (SELECT 1 FROM public.invoice_items ii JOIN public.invoices i ON i.id = ii.invoice_id
                      WHERE ii.id = return_item_sources.source_invoice_item_id));

ALTER TABLE public.return_items DROP CONSTRAINT return_items_priced_from_check;
ALTER TABLE public.return_items ADD CONSTRAINT return_items_priced_from_check
  CHECK (priced_from IN ('order_price', 'billed_share', 'unrecorded', 'invoice_lines'));
COMMENT ON COLUMN public.return_items.priced_from IS
  'How this line was priced. invoice_lines (A2, 20270315170000): from the returner''s posted invoice lines, unit by unit, recorded in return_item_sources; every line create_return writes from A2 on. order_price / billed_share (#2066): written before A2; an order_price line is re-priced to invoice_lines when it is received or credited. unrecorded: the line existed before #2066; never re-priced.';

-- 2. (A2) The returner's posted sale lines of one order line, oldest first ----------------------------------------------
CREATE FUNCTION public._return_line_lots_20270315(p_order_id uuid, p_order_item_id uuid, p_customer_id uuid)
 RETURNS TABLE(id uuid, posted_at timestamptz, created_at timestamptz)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT ii.id, i.posted_at, ii.created_at
    FROM public.invoice_items ii
    JOIN public.invoices i ON i.id = ii.invoice_id
    JOIN public.order_items oi ON oi.id = ii.order_item_id
    JOIN public.orders o ON o.id = p_order_id
   WHERE ii.order_item_id = p_order_item_id
     AND ii.product_id = oi.product_id
     AND ii.unit_size IS NOT DISTINCT FROM coalesce(oi.unit_size, 'ea')
     AND ii.quantity > 0
     AND i.order_id = p_order_id
     AND i.customer_id = p_customer_id
     AND i.invoice_type <> 'credit_memo'
     AND i.deleted_at IS NULL
     AND i.status IN ('posted', 'overdue', 'paid')
     -- the order's customer, or a payer a governed split invoice of this order bills (as _return_customer_line_share)
     AND (p_customer_id IS NOT DISTINCT FROM o.customer_id
          OR EXISTS (SELECT 1 FROM public.split_invoice_provenance p
                      WHERE p.invoice_id = i.id AND p.order_id = p_order_id
                        AND p.customer_id = p_customer_id AND p.invoice_group_id = i.invoice_group_id))
   -- oldest first: when the invoice posted (Taha, 27 Nov), then when the line was written, then the line id
   ORDER BY i.posted_at NULLS LAST, ii.created_at, ii.id;
$function$;

-- 3. (A2) What one posted sale line billed, and how much of it is already credited or held by an open return ----------
-- lot_cents: after the invoice's discount, with its share of the invoice's tax (what the grower was charged for it).
-- used: credit memo lines naming it, plus the lines of open (not yet credited) returns priced from it.
CREATE FUNCTION public._return_lot_use_20270315(p_lot uuid, p_exclude_return_id uuid)
 RETURNS TABLE(lot_qty numeric, lot_cents bigint, used_qty numeric, used_cents bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT ii.quantity,
         public._standing_discount_net_cents_20261231(ii.id),
         coalesce(c.qty, 0) + coalesce(o.qty, 0),
         (coalesce(c.cents, 0) + coalesce(o.cents, 0))::bigint
    FROM public.invoice_items ii
    LEFT JOIN LATERAL (
      SELECT sum(-cl.quantity) AS qty, sum(-cl.extended_cents) AS cents
        FROM public.invoice_items cl
        JOIN public.invoices ci ON ci.id = cl.invoice_id
       WHERE cl.return_credit_source_item_id = ii.id
         AND cl.quantity < 0
         AND ci.invoice_type = 'credit_memo'
         AND ci.deleted_at IS NULL
         AND ci.status IN ('posted', 'overdue', 'paid')
    ) c ON true
    LEFT JOIN LATERAL (
      SELECT sum(s.quantity) AS qty, sum(s.extended_cents) AS cents
        FROM public.return_item_sources s
        JOIN public.return_items ri ON ri.id = s.return_item_id
        JOIN public.returns r ON r.id = ri.return_id
       WHERE s.source_invoice_item_id = ii.id
         AND r.deleted_at IS NULL
         AND r.status NOT IN ('rejected', 'cancelled')
         AND r.credit_invoice_id IS NULL
         AND r.id IS DISTINCT FROM p_exclude_return_id
    ) o ON true
   WHERE ii.id = p_lot;
$function$;

-- 3b. (A2) The cents of p_take more units of one lot, after p_used_qty units / p_used_cents already used of it ---------
CREATE FUNCTION public._return_lot_part_cents_20270315(p_lot_qty numeric, p_lot_cents bigint, p_used_qty numeric,
  p_used_cents bigint, p_take numeric)
 RETURNS bigint
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- (Sol r1 H1) also never more than these units' own share of the lot (rounded up), so the running total cannot
  -- hand an earlier under-credit back on later units
  SELECT greatest(0, least(
    round(p_lot_cents * (p_used_qty + p_take) / p_lot_qty)::bigint - p_used_cents,
    p_lot_cents - p_used_cents,
    ceil(p_lot_cents * p_take / p_lot_qty)::bigint))::bigint;
$function$;

-- 4. (A2) Price p_quantity returned units from the returner's posted lines: the picked line only, or oldest first -----
-- Within one lot every unit has one rate, so a part is priced as that lot's running total less what is already credited
-- or held from it: a lot returned in parts credits exactly what it billed, whatever order the parts are credited in, and
-- never more than what is left of it (Taha, 27 Nov: an older over-credit leaves less, never more than paid).
-- _return_lot_part_cents_20270315 is the one formula; receive and credit re-check each stored part against it.
-- Units the lots cannot cover are not returned here (no row): the caller decides (draft wait, split refusal, or no credit).
CREATE FUNCTION public._return_line_lot_allocation_20270315(p_order_id uuid, p_order_item_id uuid, p_customer_id uuid,
  p_exclude_return_id uuid, p_quantity numeric, p_pick uuid DEFAULT NULL)
 RETURNS TABLE(source_invoice_item_id uuid, quantity numeric, extended_cents bigint)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_need numeric := p_quantity;
  v_unlinked numeric;
  v_unlinked_cents bigint;
  v_line_left bigint;
  v_lot record;
  v_free numeric;
  v_skip numeric;
  v_used numeric;
  v_take numeric;
BEGIN
  -- Credited units that name no sale line (credits from before lineage, or the old delivered-but-unbilled arm) still
  -- used billed units: retire them against the oldest lots first.
  -- ponytail: oldest by posted_at here, by created_at in _issue_return_credit_impl's legacy arm; both only ever shrink
  -- what is left, so a credit never exceeds a lot. Exact for every line A2 writes (those always name their lot).
  SELECT coalesce(sum(-cl.quantity), 0), coalesce(sum(-cl.extended_cents), 0)::bigint INTO v_unlinked, v_unlinked_cents
    FROM public.invoice_items cl
    JOIN public.invoices ci ON ci.id = cl.invoice_id
    JOIN public.order_items oi ON oi.id = cl.order_item_id
   WHERE cl.order_item_id = p_order_item_id
     AND cl.product_id = oi.product_id
     AND cl.unit_size IS NOT DISTINCT FROM coalesce(oi.unit_size, 'ea')
     AND cl.quantity < 0
     AND cl.return_credit_source_item_id IS NULL
     AND ci.order_id = p_order_id
     AND ci.customer_id = p_customer_id
     AND ci.invoice_type = 'credit_memo'
     AND ci.deleted_at IS NULL
     AND ci.status IN ('posted', 'overdue', 'paid');
  -- (Sol r1 H2) What is left of the whole line for this payer: what its lots billed, less every credit and open part on
  -- them and what the credits naming no lot really refunded. No part goes past it.
  SELECT coalesce(sum(u.lot_cents - u.used_cents), 0)::bigint - v_unlinked_cents INTO v_line_left
    FROM public._return_line_lots_20270315(p_order_id, p_order_item_id, p_customer_id) l
    CROSS JOIN LATERAL public._return_lot_use_20270315(l.id, p_exclude_return_id) u;
  FOR v_lot IN
    SELECT l.id, u.lot_qty, u.lot_cents, u.used_qty, u.used_cents
      FROM public._return_line_lots_20270315(p_order_id, p_order_item_id, p_customer_id) l
      CROSS JOIN LATERAL public._return_lot_use_20270315(l.id, p_exclude_return_id) u
     ORDER BY l.posted_at NULLS LAST, l.created_at, l.id
  LOOP
    v_free := greatest(v_lot.lot_qty - v_lot.used_qty, 0);
    v_skip := least(v_free, v_unlinked);
    v_unlinked := v_unlinked - v_skip;
    v_free := v_free - v_skip;
    CONTINUE WHEN v_need <= 0 OR v_free <= 0 OR (p_pick IS NOT NULL AND v_lot.id IS DISTINCT FROM p_pick);
    v_take := least(v_free, v_need);
    v_used := v_lot.used_qty + v_skip;
    source_invoice_item_id := v_lot.id;
    quantity := v_take;
    extended_cents := greatest(0, least(v_line_left, public._return_lot_part_cents_20270315(v_lot.lot_qty, v_lot.lot_cents,
      v_used, v_lot.used_cents + round(v_lot.lot_cents * v_skip / v_lot.lot_qty)::bigint, v_take)));
    v_line_left := v_line_left - extended_cents;
    RETURN NEXT;
    v_need := v_need - v_take;
  END LOOP;
END;
$function$;

-- 5. (A2) Price one return line from its posted lines and record them -------------------------------------------------
CREATE FUNCTION public._return_store_lot_allocation_20270315(p_return_item_id uuid, p_pick uuid DEFAULT NULL)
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
BEGIN
  SELECT ri.id, ri.return_id, ri.order_item_id, ri.quantity, r.order_id, r.customer_id, o.customer_id AS order_customer_id
    INTO v_ri
    FROM public.return_items ri
    JOIN public.returns r ON r.id = ri.return_id
    JOIN public.orders o ON o.id = r.order_id
   WHERE ri.id = p_return_item_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'RETURN_SOURCE_NOT_VERIFIED'; END IF;
  -- a field owner, or any payer of a split sale, may return only what it was billed (Mason's #1010 rule)
  v_share_only := v_ri.customer_id IS DISTINCT FROM v_ri.order_customer_id
    OR EXISTS (SELECT 1 FROM public.orders so WHERE so.id = v_ri.order_id AND COALESCE(so.needs_split_billing, false))
    OR EXISTS (SELECT 1 FROM public.order_item_field_allocations oifa
                 JOIN public.order_items alloc_oi ON alloc_oi.id = oifa.order_item_id
                WHERE alloc_oi.order_id = v_ri.order_id)
    OR EXISTS (SELECT 1 FROM public.split_invoice_provenance sp WHERE sp.order_id = v_ri.order_id);
  IF p_pick IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public._return_line_lots_20270315(v_ri.order_id, v_ri.order_item_id, v_ri.customer_id) l WHERE l.id = p_pick
  ) THEN
    RAISE EXCEPTION 'RETURN_INVOICE_LINE_NOT_ON_SALE: the picked invoice line is not a posted line of this product for this customer on this sale';
  END IF;
  DELETE FROM public.return_item_sources WHERE return_item_id = p_return_item_id;
  INSERT INTO public.return_item_sources (return_item_id, source_invoice_item_id, quantity, extended_cents)
  SELECT p_return_item_id, a.source_invoice_item_id, a.quantity, a.extended_cents
    FROM public._return_line_lot_allocation_20270315(v_ri.order_id, v_ri.order_item_id, v_ri.customer_id, v_ri.return_id,
                                                      v_ri.quantity, p_pick) a;
  SELECT coalesce(sum(s.quantity), 0), coalesce(sum(s.extended_cents), 0)::bigint INTO v_billed, v_cents
    FROM public.return_item_sources s WHERE s.return_item_id = p_return_item_id;
  IF v_billed < v_ri.quantity THEN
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
        JOIN public.order_items oi ON oi.id = di.order_item_id
       WHERE di.order_item_id = v_ri.order_item_id AND di.quantity > 0
         -- (Sol r1 M12) only a draft line of this product in this unit can ever back the credit
         AND di.product_id = oi.product_id AND di.unit_size IS NOT DISTINCT FROM coalesce(oi.unit_size, 'ea')
         AND i.order_id = v_ri.order_id AND i.customer_id = v_ri.customer_id
         AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL AND i.status IN ('draft', 'unposted')
    ) THEN
      RAISE EXCEPTION 'RETURN_UNITS_ON_DRAFT: some returned units are still on a draft invoice of this sale; post that invoice first';
    END IF;
    -- Units on no invoice of this sale get no credit (Taha, 27 Nov): Bill the rest takes them off what is still owed (X9).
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

-- 5b. (A2; Sol r2 H3/H4, r3 H3) Every recorded part of this return still matches its lines ------------------------------
-- p_exact false checks only that each part's line still exists and has room (before units billed since are priced in);
-- p_exact true also checks each part's cents.
-- Each part is still a live posted sale line of this customer and product on this sale with room for its units and
-- cents (a void, or another return credited meanwhile: RETURN_SOURCE_LINE_CHANGED); and, line by line in the
-- allocator's own order and with its own whole-line budget, each part's cents are still exactly what the allocator
-- gives it now (an earlier return of the lot cancelled after this one was made leaves it stale: Mason's #1010 rule,
-- RETURN_SPLIT_SHARE_REPRICED, cancel and recreate). A line with credits that name no lot (from before lineage) is held
-- only to what is left of it.
CREATE FUNCTION public._return_check_parts_20270315(p_return_id uuid, p_exact boolean DEFAULT true)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_order_id uuid;
  v_customer_id uuid;
  v_line record;
  v_part record;
  v_left bigint;
  v_expected bigint;
  v_unlinked_qty numeric;
  v_unlinked_cents bigint;
BEGIN
  SELECT r.order_id, r.customer_id INTO v_order_id, v_customer_id FROM public.returns r WHERE r.id = p_return_id;
  IF EXISTS (
    SELECT 1
      FROM public.return_items ri
     WHERE ri.return_id = p_return_id AND ri.priced_from = 'invoice_lines'
       AND (coalesce((SELECT sum(s.quantity) FROM public.return_item_sources s WHERE s.return_item_id = ri.id), 0) > ri.quantity
            OR coalesce((SELECT sum(s.extended_cents) FROM public.return_item_sources s WHERE s.return_item_id = ri.id), 0)
               IS DISTINCT FROM ri.extended_cents
            OR EXISTS (
              SELECT 1
                FROM public.return_item_sources s
                CROSS JOIN LATERAL public._return_lot_use_20270315(s.source_invoice_item_id, p_return_id) u
               WHERE s.return_item_id = ri.id
                 AND (NOT EXISTS (SELECT 1 FROM public._return_line_lots_20270315(v_order_id, ri.order_item_id, v_customer_id) l
                                   WHERE l.id = s.source_invoice_item_id)
                      OR s.quantity > u.lot_qty - u.used_qty
                      OR s.extended_cents > greatest(u.lot_cents - u.used_cents, 0))))
  ) THEN
    RAISE EXCEPTION 'RETURN_SOURCE_LINE_CHANGED: an invoice line this return is credited from changed (voided, or credited by another return); cancel this return and create it again';
  END IF;
  IF NOT p_exact THEN RETURN; END IF;
  FOR v_line IN
    SELECT ri.id, ri.order_item_id FROM public.return_items ri
     WHERE ri.return_id = p_return_id AND ri.priced_from = 'invoice_lines' ORDER BY ri.order_item_id
  LOOP
    -- the line's credits that name no lot (matched as the allocator matches them)
    SELECT coalesce(sum(-cl.quantity), 0), coalesce(sum(-cl.extended_cents), 0)::bigint INTO v_unlinked_qty, v_unlinked_cents
      FROM public.invoice_items cl
      JOIN public.invoices ci ON ci.id = cl.invoice_id
      JOIN public.order_items oi ON oi.id = cl.order_item_id
     WHERE cl.order_item_id = v_line.order_item_id
       AND cl.product_id = oi.product_id
       AND cl.unit_size IS NOT DISTINCT FROM coalesce(oi.unit_size, 'ea')
       AND cl.quantity < 0
       AND cl.return_credit_source_item_id IS NULL
       AND ci.order_id = v_order_id AND ci.customer_id = v_customer_id
       AND ci.invoice_type = 'credit_memo' AND ci.deleted_at IS NULL AND ci.status IN ('posted', 'overdue', 'paid');
    SELECT coalesce(sum(u.lot_cents - u.used_cents), 0)::bigint - v_unlinked_cents INTO v_left
      FROM public._return_line_lots_20270315(v_order_id, v_line.order_item_id, v_customer_id) l
      CROSS JOIN LATERAL public._return_lot_use_20270315(l.id, p_return_id) u;
    IF v_unlinked_qty > 0 THEN
      IF coalesce((SELECT sum(s.extended_cents) FROM public.return_item_sources s WHERE s.return_item_id = v_line.id), 0)
         > greatest(v_left, 0) THEN
        RAISE EXCEPTION 'RETURN_SOURCE_LINE_CHANGED: an invoice line this return is credited from changed (voided, or credited by another return); cancel this return and create it again';
      END IF;
      CONTINUE;
    END IF;
    FOR v_part IN
      SELECT s.extended_cents, s.quantity, u.lot_qty, u.lot_cents, u.used_qty, u.used_cents
        FROM public.return_item_sources s
        JOIN public._return_line_lots_20270315(v_order_id, v_line.order_item_id, v_customer_id) l ON l.id = s.source_invoice_item_id
        CROSS JOIN LATERAL public._return_lot_use_20270315(s.source_invoice_item_id, p_return_id) u
       WHERE s.return_item_id = v_line.id
       ORDER BY l.posted_at NULLS LAST, l.created_at, l.id
    LOOP
      v_expected := greatest(0, least(v_left, public._return_lot_part_cents_20270315(
        v_part.lot_qty, v_part.lot_cents, v_part.used_qty, v_part.used_cents, v_part.quantity)));
      IF v_expected IS DISTINCT FROM v_part.extended_cents THEN RAISE EXCEPTION 'RETURN_SPLIT_SHARE_REPRICED'; END IF;
      v_left := v_left - v_expected;
    END LOOP;
  END LOOP;
END;
$function$;

-- 6. (A2) At receive and credit: re-price this return's older order-price lines, then check every invoice-line price ---
-- Runs under the per-order-line locks the caller already holds, before anything is restocked or credited.
CREATE FUNCTION public._return_price_from_invoice_lines_20270315(p_return_id uuid, p_operation text)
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
          AND (ri.priced_from = 'order_price'
               OR (ri.priced_from = 'invoice_lines'
                   AND coalesce((SELECT sum(s.quantity) FROM public.return_item_sources s WHERE s.return_item_id = ri.id), 0)
                       < ri.quantity)))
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
       AND (ri.priced_from = 'order_price'
            OR (ri.priced_from = 'invoice_lines'
                AND coalesce((SELECT sum(s.quantity) FROM public.return_item_sources s WHERE s.return_item_id = ri.id), 0)
                    < ri.quantity))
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
  -- the whole line is priced again, oldest first, from live lines only.
  FOR v_line IN
    SELECT ri.id, ri.order_item_id, ri.extended_cents, ri.priced_from FROM public.return_items ri
     WHERE ri.return_id = p_return_id
       AND (ri.priced_from = 'order_price'
            OR (ri.priced_from = 'invoice_lines'
                AND coalesce((SELECT sum(s.quantity) FROM public.return_item_sources s WHERE s.return_item_id = ri.id), 0)
                    < ri.quantity))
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

REVOKE ALL ON FUNCTION public._return_line_lots_20270315(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._return_lot_use_20270315(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._return_lot_part_cents_20270315(numeric, bigint, numeric, bigint, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._return_line_lot_allocation_20270315(uuid, uuid, uuid, uuid, numeric, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._return_store_lot_allocation_20270315(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._return_check_parts_20270315(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._return_price_from_invoice_lines_20270315(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- 7. (A2) The Returns screen's preview: the customer's posted lines of the order, oldest first, with what each billed and
--    what is already used of it, so the screen prices a preview by the same formula (src/lib/returnCreditPreview.ts) ---
CREATE FUNCTION public.get_return_line_sources(p_order_id uuid, p_customer_id uuid)
 RETURNS TABLE(order_item_id uuid, invoice_item_id uuid, invoice_number text, posted_at timestamptz,
               lot_qty numeric, lot_cents bigint, used_qty numeric, used_cents bigint, on_draft boolean,
               unlinked_qty numeric, unlinked_cents bigint)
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
         CASE WHEN v_memos_hidden THEN 0 ELSE coalesce(n.cents, 0) END::bigint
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
   ORDER BY x.order_item_id, x.on_draft, x.posted_at NULLS LAST, x.created_at, x.invoice_item_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_return_line_sources(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_return_line_sources(uuid, uuid) TO authenticated, service_role;

-- 8. (A2) create_return prices every line from its posted invoice lines ----------------------------------------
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
    -- (Sol r1 M13) Units on no invoice get no credit (Taha, 27 Nov), but only an admin may return them: a sales rep is
    -- told what it may still return, whether or not a draft it cannot read exists.
    IF NOT public.is_admin() AND coalesce((SELECT sum(s.quantity) FROM public.return_item_sources s
                                            WHERE s.return_item_id = v_return_item_id), 0) < v_qty THEN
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

-- 9. (A2) receive_return prices and checks invoice-line prices under its locks ---------------------------------
CREATE OR REPLACE FUNCTION public._receive_return_intent_impl_20260812(p_return_id uuid, p_received_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_existing jsonb;
  v_order_id uuid;
  v_customer_id uuid;
  v_order_customer_id uuid;
  v_order_status text;
  v_is_legacy_unlinked boolean := false;
  -- Phase 3 addition: this wrapper takes the sorted multi-product lock set.
  v_product_ids uuid[];
  -- Split-payer return (20261021155000): see the per-line locks below.
  v_lock_order_item_id uuid;
  -- (#2066) the lines re-priced below
  v_repriced jsonb;
  v_repriced_delta bigint;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_received_by IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')
  ) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := public.check_idempotency(p_idempotency_key, 'receive_return');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT r.order_id, r.customer_id INTO v_order_id, v_customer_id
  FROM public.returns r
  WHERE r.id = p_return_id
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'Return not found: %', p_return_id; END IF;

  IF v_order_id IS NOT NULL THEN
    SELECT o.status, o.customer_id INTO v_order_status, v_order_customer_id
    FROM public.orders o
    WHERE o.id = v_order_id AND o.deleted_at IS NULL
    FOR UPDATE;
    IF NOT FOUND OR v_order_status IN ('voided', 'cancelled') THEN
      RAISE EXCEPTION 'RETURN_SOURCE_ORDER_INACTIVE';
    END IF;
    -- Split-payer return (20261021155000): or a customer a posted governed split invoice of this
    -- order bills.
    IF v_order_customer_id IS DISTINCT FROM v_customer_id
       AND NOT public._return_customer_is_split_payer(v_order_id, v_customer_id) THEN
      RAISE EXCEPTION 'RETURN_ORDER_CUSTOMER_MISMATCH';
    END IF;

    -- Split-payer return (20261021155000): on a split return, hold the per-order-line locks the
    -- credit takes before checking the share, so a source invoice cannot be voided or edited (that
    -- path try-takes them and fails fast) between this check and the restock; a change committed
    -- first is seen by the check below.
    IF v_order_customer_id IS DISTINCT FROM v_customer_id OR EXISTS (  -- (A2) a line priced, or to be priced, from invoice lines
      SELECT 1 FROM public.return_items ri
       WHERE ri.return_id = p_return_id AND ri.priced_from IN ('invoice_lines', 'order_price')
    ) OR EXISTS (
      SELECT 1
        FROM public.return_items ri
        CROSS JOIN LATERAL public._return_customer_line_share(
          v_order_id, ri.order_item_id, v_customer_id, p_return_id
        ) s
       WHERE ri.return_id = p_return_id AND s.share_mode
    ) OR EXISTS (  -- (#2066) an order-price line on a sale with tax or a discount
      SELECT 1
        FROM public.return_items ri
        CROSS JOIN LATERAL public._return_order_price_lot_price(v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
       WHERE ri.return_id = p_return_id
         AND ((ri.priced_from = 'order_price' AND lp.applies) OR (ri.priced_from = 'unrecorded' AND lp.adjusted))
    ) THEN
      FOR v_lock_order_item_id IN
        SELECT DISTINCT ri.order_item_id
          FROM public.return_items ri
         WHERE ri.return_id = p_return_id AND ri.order_item_id IS NOT NULL
         ORDER BY ri.order_item_id
      LOOP
        PERFORM pg_advisory_xact_lock(hashtextextended(v_lock_order_item_id::text, 361));
      END LOOP;
      -- (A2) Under these locks, before anything is restocked: an order-price line is priced from its posted invoice
      -- lines (so #2066's order-price re-price below finds nothing to do), and every invoice-line price is re-checked.
      PERFORM public._return_price_from_invoice_lines_20270315(p_return_id, 'return_received');
      -- (#2066) A line create_return priced at the order price (the sale had no posted sales-tax or discount line yet), of
      -- the order's own customer with no field split, on a sale with tax or a discount (its sales-tax box, or a sales-tax or
      -- discount line on a live invoice of the line) is re-priced here, under these locks, to its share of that customer's
      -- POSTED lots of the line, each after its discount and with its share of its tax, priced as create_return prices a
      -- share (the running total), never beyond those lots (Mason, 22 Nov: the taxed share, never more than is charged).
      -- Units still on a draft wait until it is posted (Mason, 26 Nov: RETURN_UNITS_ON_DRAFT); units on no live invoice
      -- cannot be priced (RETURN_UNITS_NOT_INVOICED; Taha, 26 Nov). Only this return's lines change (Taha, 25 Nov): while
      -- another open return of that customer and order line still has a price that is not what it would be priced at now,
      -- this one is refused (RETURN_REPRICE_OTHER_RETURN_PENDING) and nothing changes. The line keeps priced_from
      -- 'order_price' (its origin), so it is re-priced again if more lots post before it is credited. A line priced from
      -- what was billed (priced_from 'billed_share') is never re-priced: if stale it is refused below as before (Mason's
      -- #1010 rule, cancel and recreate).
      -- A sales rep may re-price only from invoices invoices_select lets them read (as create_return requires). Checked
      -- first, for any line priced from posted lots, so no later refusal describes invoices the rep cannot read.
      IF NOT public.is_admin() AND EXISTS (
        SELECT 1
          FROM public.return_items ri
          CROSS JOIN LATERAL public._return_order_price_lot_price(
            v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
         WHERE ri.return_id = p_return_id AND ri.priced_from = 'order_price' AND lp.applies
      ) AND EXISTS (
        SELECT 1 FROM public.invoices hidden
         WHERE hidden.order_id = v_order_id
           AND hidden.customer_id = v_customer_id
           AND hidden.invoice_type <> 'credit_memo'
           AND hidden.deleted_at IS NULL
           AND hidden.status IN ('draft', 'unposted', 'posted', 'overdue', 'paid')
           AND NOT (hidden.created_by IS NOT DISTINCT FROM auth.uid()
                    OR hidden.salesman_id IS NOT DISTINCT FROM auth.uid())
      ) THEN RAISE EXCEPTION 'RETURN_SPLIT_INVOICE_NOT_VISIBLE'; END IF;
      -- (#2066, Taha 27 Nov) For every line priced from posted lots, whether or not its price changes: a posted sale line in
      -- another unit can never back the credit (create_return's check), and a line billed at more than one price is not
      -- priced automatically (credit it by hand until per-line pricing, A2). Both before anything is restocked.
      IF EXISTS (
        SELECT 1
          FROM public.return_items ri
          CROSS JOIN LATERAL public._return_order_price_lot_price(
            v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
          JOIN public.order_items oi ON oi.id = ri.order_item_id AND oi.order_id = v_order_id
          JOIN public.invoice_items ii ON ii.order_item_id = oi.id AND ii.product_id = oi.product_id AND ii.quantity > 0
          JOIN public.invoices i ON i.id = ii.invoice_id
         WHERE ri.return_id = p_return_id
           AND ri.priced_from = 'order_price' AND lp.applies
           AND i.invoice_type <> 'credit_memo'
           AND i.status IN ('posted', 'overdue', 'paid')
           AND i.deleted_at IS NULL
           AND ii.unit_size IS DISTINCT FROM coalesce(oi.unit_size, 'ea')
      ) THEN RAISE EXCEPTION 'RETURN_CREDIT_UNIT_MISMATCH'; END IF;
      IF EXISTS (
        SELECT 1
          FROM public.return_items ri
          CROSS JOIN LATERAL public._return_order_price_lot_price(
            v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
         WHERE ri.return_id = p_return_id AND ri.priced_from = 'order_price' AND lp.applies AND lp.mixed_rates
      ) THEN
        RAISE EXCEPTION 'RETURN_REPRICE_MIXED_RATES: this product was billed at more than one price on this sale, so the return cannot be re-priced automatically; credit it by hand from the right invoice line';
      END IF;
      IF EXISTS (
        SELECT 1
          FROM public.return_items ri
          CROSS JOIN LATERAL public._return_order_price_lot_price(
            v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
         WHERE ri.return_id = p_return_id AND ri.priced_from = 'order_price' AND lp.applies
           AND (NOT lp.fits
                OR ri.extended_cents IS DISTINCT FROM lp.extended_cents
                OR ri.unit_price_cents IS DISTINCT FROM lp.unit_price_cents)
      ) THEN
        IF EXISTS (
          SELECT 1
            FROM public.return_items ri
            CROSS JOIN LATERAL public._return_order_price_lot_price(
              v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
           WHERE ri.return_id = p_return_id AND ri.priced_from = 'order_price' AND lp.applies AND lp.on_draft
        ) THEN
          RAISE EXCEPTION 'RETURN_UNITS_ON_DRAFT: some returned units are still on a draft invoice of this sale; post that invoice first';
        END IF;
        IF EXISTS (
          SELECT 1
            FROM public.return_items ri
            CROSS JOIN LATERAL public._return_order_price_lot_price(
              v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
           WHERE ri.return_id = p_return_id AND ri.priced_from = 'order_price' AND lp.applies AND lp.not_invoiced
        ) THEN
          RAISE EXCEPTION 'RETURN_UNITS_NOT_INVOICED: some returned units are not on any invoice of this sale yet, and the sale has sales tax or a discount, so their credit cannot be priced; invoice them first';
        END IF;
        IF EXISTS (
          SELECT 1
            FROM public.return_items ol
            JOIN public.returns r ON r.id = ol.return_id
            CROSS JOIN LATERAL public._return_order_price_lot_price(
              v_order_id, ol.order_item_id, v_customer_id, ol.return_id, ol.quantity) olp
            CROSS JOIN LATERAL public._return_customer_line_share(
              v_order_id, ol.order_item_id, v_customer_id, ol.return_id
            ) s
           WHERE ol.order_item_id IN (SELECT mine.order_item_id FROM public.return_items mine
                                       WHERE mine.return_id = p_return_id AND mine.priced_from = 'order_price')
             AND r.id <> p_return_id
             AND r.order_id = v_order_id
             AND r.customer_id = v_customer_id
             AND r.deleted_at IS NULL
             AND r.status NOT IN ('rejected', 'cancelled', 'credited')
             AND r.credit_invoice_id IS NULL
             AND CASE WHEN ol.priced_from = 'order_price' AND olp.applies
                      THEN ol.extended_cents IS DISTINCT FROM olp.extended_cents
                           OR ol.unit_price_cents IS DISTINCT FROM olp.unit_price_cents
                      ELSE s.share_mode
                           AND (ol.extended_cents IS DISTINCT FROM greatest(0,
                                  round(s.billed_cents * (s.other_returned_qty + ol.quantity) / NULLIF(s.billed_qty, 0))::bigint
                                  - s.other_returned_cents)
                                OR ol.unit_price_cents IS DISTINCT FROM round(s.billed_cents / NULLIF(s.billed_qty, 0))::bigint)
                 END
        ) THEN
          RAISE EXCEPTION 'RETURN_REPRICE_OTHER_RETURN_PENDING: another open return of this product for this customer still has its old price; cancel that return, finish this one, then create the other again';
        END IF;
        IF EXISTS (
          SELECT 1
            FROM public.return_items ri
            CROSS JOIN LATERAL public._return_order_price_lot_price(
              v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
           WHERE ri.return_id = p_return_id AND ri.priced_from = 'order_price' AND lp.applies AND NOT lp.fits
        ) THEN RAISE EXCEPTION 'RETURN_CREDIT_EXCEEDS_BILLED_SHARE'; END IF;
        WITH fresh AS (
          SELECT ri.id, ri.order_item_id, ri.quantity, ri.unit_price_cents AS old_unit_price_cents,
                 ri.extended_cents AS old_extended_cents, lp.unit_price_cents, lp.extended_cents
            FROM public.return_items ri
            CROSS JOIN LATERAL public._return_order_price_lot_price(
              v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
           WHERE ri.return_id = p_return_id
             AND ri.priced_from = 'order_price' AND lp.applies AND lp.fits
             AND (ri.extended_cents IS DISTINCT FROM lp.extended_cents
                  OR ri.unit_price_cents IS DISTINCT FROM lp.unit_price_cents)
        ), repriced AS (
          UPDATE public.return_items ri
             SET unit_price_cents = f.unit_price_cents, extended_cents = f.extended_cents
            FROM fresh f
           WHERE ri.id = f.id
          RETURNING f.*
        )
        SELECT jsonb_agg(to_jsonb(repriced) ORDER BY repriced.order_item_id),
               sum(repriced.extended_cents - repriced.old_extended_cents)::bigint
          INTO v_repriced, v_repriced_delta
          FROM repriced;
        IF v_repriced IS NOT NULL THEN
          INSERT INTO public.financial_audit_log (
            operation_type, entity_type, entity_id, actor_user_id, old_values, new_values, total_impact_cents, description
          ) VALUES (
            'return_received', 'return', p_return_id, v_actor, NULL, jsonb_build_object('lines', v_repriced), v_repriced_delta,
            'Return re-priced to its share of the sale''s invoices (tax and discount included) after the sale''s billing changed'
          );
        END IF;
      END IF;
      -- (#2066, Taha 26 Nov) A line from before this change (priced_from 'unrecorded') keeps today's rule: while a live invoice
      -- of the line (a draft too) carries a sales-tax or discount line, it must be exactly the posted billed share and within
      -- it, as staging's share check required (a draft's tax line used to switch the line to share pricing).
      IF EXISTS (
        SELECT 1
          FROM public.return_items ri
          CROSS JOIN LATERAL public._return_customer_line_share(
            v_order_id, ri.order_item_id, v_customer_id, p_return_id
          ) s
          CROSS JOIN LATERAL public._return_order_price_lot_price(v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
         WHERE ri.return_id = p_return_id
           AND ri.priced_from = 'unrecorded'
           AND NOT s.share_mode AND lp.adjusted
           AND (s.billed_qty <= 0
                OR s.other_returned_qty + ri.quantity > s.billed_qty
                OR s.other_returned_cents + ri.extended_cents > s.billed_cents
                OR ri.extended_cents IS DISTINCT FROM greatest(0,
                     round(s.billed_cents * (s.other_returned_qty + ri.quantity) / NULLIF(s.billed_qty, 0))::bigint
                     - s.other_returned_cents)
                OR ri.unit_price_cents IS DISTINCT FROM round(s.billed_cents / NULLIF(s.billed_qty, 0))::bigint)
      ) THEN RAISE EXCEPTION 'RETURN_SPLIT_SHARE_REPRICED'; END IF;
      -- Each share line's stored credit must still be exactly what create_return would price it at
      -- now: an earlier return of the line cancelled or rejected after this one was created leaves it
      -- stale, so refuse before restocking (cancel and recreate the return to reprice it).
      IF EXISTS (
        SELECT 1
          FROM public.return_items ri
          CROSS JOIN LATERAL public._return_customer_line_share(
            v_order_id, ri.order_item_id, v_customer_id, p_return_id
          ) s
          CROSS JOIN LATERAL public._return_order_price_lot_price(v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
         WHERE ri.return_id = p_return_id
           AND s.share_mode
           AND s.billed_qty > 0
           AND NOT (ri.priced_from = 'order_price' AND lp.applies) AND ri.priced_from <> 'invoice_lines' /* (A2) */  -- (#2066) priced from its lots above
           AND (
             ri.extended_cents IS DISTINCT FROM greatest(0,
               round(s.billed_cents * (s.other_returned_qty + ri.quantity) / NULLIF(s.billed_qty, 0))::bigint
               - s.other_returned_cents)
             -- and the unit price shown is the returner's billed rate
             OR ri.unit_price_cents IS DISTINCT FROM round(s.billed_cents / NULLIF(s.billed_qty, 0))::bigint
           )
      ) THEN RAISE EXCEPTION 'RETURN_SPLIT_SHARE_REPRICED'; END IF;
    END IF;

    -- Older linked rows were writable through table policies, so re-derive and
    -- verify every source fact before the legacy implementation can restock.
    IF NOT EXISTS (
      SELECT 1 FROM public.return_items ri WHERE ri.return_id = p_return_id
    ) OR EXISTS (
      SELECT 1
      FROM public.return_items ri
      LEFT JOIN public.order_items oi
        ON oi.id = ri.order_item_id AND oi.order_id = v_order_id
      -- Split-payer return (20261021155000): the returner's billed share of the line.
      LEFT JOIN LATERAL public._return_customer_line_share(
        v_order_id, ri.order_item_id, v_customer_id, p_return_id
      ) s ON true
      -- (#2066) an order-price line on a sale with tax or a discount is priced from its posted lots
      LEFT JOIN LATERAL public._return_order_price_lot_price(v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp ON true
      WHERE ri.return_id = p_return_id
        AND (
          ri.order_item_id IS NULL
          OR oi.id IS NULL
          OR oi.price_per_unit IS NULL
          OR ri.product_id IS DISTINCT FROM oi.product_id
          OR ri.unit IS DISTINCT FROM coalesce(oi.unit_size, 'ea')
          OR ri.quantity <= 0
          OR ri.quantity > coalesce(oi.quantity_delivered, 0)
          OR (NOT s.share_mode AND NOT (ri.priced_from = 'order_price' AND lp.applies) AND ri.priced_from <> 'invoice_lines' /* (A2) */
              AND (ri.unit_price_cents IS DISTINCT FROM round(oi.price_per_unit * 100)::bigint
                   OR ri.extended_cents IS DISTINCT FROM round(ri.quantity * oi.price_per_unit * 100)::bigint))
          -- Split-payer return (20261021155000): within the returner's billed share, in quantity and
          -- in cents (create_return priced it from what was left of its billed cents).
          OR (s.share_mode AND NOT (ri.priced_from = 'order_price' AND lp.applies) AND ri.priced_from <> 'invoice_lines' /* (A2) */ AND (
            s.billed_qty <= 0
            OR ri.extended_cents < 0
            OR s.other_returned_qty + ri.quantity > s.billed_qty
            OR s.other_returned_cents + ri.extended_cents > s.billed_cents
          ))
          -- (#2066) re-priced above under the locks: exactly its lots' price, within them
          OR (ri.priced_from = 'order_price' AND lp.applies AND (
            NOT lp.fits
            OR ri.extended_cents IS DISTINCT FROM lp.extended_cents
            OR ri.unit_price_cents IS DISTINCT FROM lp.unit_price_cents
          ))
        )
    ) OR (
      SELECT count(*) <> count(DISTINCT ri.order_item_id)
      FROM public.return_items ri
      WHERE ri.return_id = p_return_id
    ) OR EXISTS (
      SELECT 1
      FROM public.return_items current_ri
      JOIN public.order_items oi
        ON oi.id = current_ri.order_item_id AND oi.order_id = v_order_id
      WHERE current_ri.return_id = p_return_id
        AND (
          SELECT coalesce(sum(other_ri.quantity), 0)
          FROM public.return_items other_ri
          JOIN public.returns other_r ON other_r.id = other_ri.return_id
          WHERE other_ri.order_item_id = oi.id
            AND other_r.deleted_at IS NULL
            AND other_r.status NOT IN ('rejected', 'cancelled')
        ) > coalesce(oi.quantity_delivered, 0)
    ) THEN
      RAISE EXCEPTION 'RETURN_SOURCE_NOT_VERIFIED';
    END IF;
  ELSE
    -- Exact one-time compatibility for the sole approved production RMA that
    -- predates order-line capture. IDs and immutable source/money fields were
    -- verified read-only immediately before this migration was authored.
    v_is_legacy_unlinked := p_return_id = '0cb556ed-467a-4949-866d-8d9edbb09522'::uuid
      AND EXISTS (
        SELECT 1
        FROM public.returns r
        WHERE r.id = p_return_id
          AND r.return_number = 'RMA-2026-0001'
          AND r.customer_id = 'df6087cb-232f-4962-bb33-c74580a06935'::uuid
          AND r.requested_by = '22c1fc50-4d2a-4baa-8ff8-341c0c7edd4f'::uuid
          AND r.approved_by = '22c1fc50-4d2a-4baa-8ff8-341c0c7edd4f'::uuid
          AND r.reason = 'overstock'
          AND r.created_at = timestamptz '2026-04-30 20:48:18.967975+00'
          AND r.requested_at = timestamptz '2026-04-30 20:48:18.967975+00'
          AND r.approved_at = timestamptz '2026-07-10 16:45:29.044351+00'
          AND r.total_credit_cents = 0
      )
      AND 1 = (
        SELECT count(*) FROM public.return_items ri WHERE ri.return_id = p_return_id
      )
      AND EXISTS (
        SELECT 1
        FROM public.return_items ri
        WHERE ri.return_id = p_return_id
          AND ri.id = 'c4f6cc7d-0bbd-4c25-8bc0-c2c9e84aaadd'::uuid
          AND ri.order_item_id IS NULL
          AND ri.product_id = 'fad3ea45-cd8c-4bb8-b0ce-8a515941586c'::uuid
          AND ri.product_name = 'Gen Capture LFR: (Batallion LFC, Seguro) - 2.5 Gal'
          AND ri.quantity = 15.00
          AND ri.unit = 'ea'
          AND ri.unit_price_cents = 7597
          AND ri.extended_cents = 113955
          AND ri.condition = 'unopened'
          AND ri.restock = true
          AND ri.restocked = false
          AND ri.sort_order = 0
          AND ri.notes IS NULL
          AND ri.created_at = timestamptz '2026-04-30 20:48:19.173027+00'
      );
    IF NOT v_is_legacy_unlinked THEN
      RAISE EXCEPTION 'RETURN_SOURCE_NOT_VERIFIED';
    END IF;
  END IF;

  -- Phase 3 addition: policy is checked after all source verification and
  -- immediately before invoking the untouched private receive implementation.
  SELECT array_agg(DISTINCT ri.product_id ORDER BY ri.product_id)
    INTO v_product_ids
    FROM public.return_items ri
   WHERE ri.return_id = p_return_id;
  PERFORM public.lock_phase3_product_policy_products(v_product_ids);
  PERFORM public.assert_phase3_return_policy(v_product_ids);
  RETURN public._receive_return_impl_20260714(p_return_id, v_actor, p_idempotency_key);
END;
$function$;

-- 10. (A2) issue_return_credit prices and checks them under its locks ------------------------------------------
CREATE OR REPLACE FUNCTION public._issue_return_credit_intent_impl_20260812(p_return_id uuid, p_actor_id uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_existing jsonb;
  v_order_id uuid;
  v_customer_id uuid;
  v_order_customer_id uuid;
  v_order_status text;
  v_is_legacy_unlinked boolean := false;
  -- Phase 3 addition: this wrapper takes the sorted multi-product lock set.
  v_product_ids uuid[];
  -- Split-payer return (20261021155000): see the re-check before the credit below.
  v_lock_order_item_id uuid;
  v_result jsonb;
  v_split_return boolean;
  -- (#2066) the lines re-priced below
  v_repriced jsonb;
  v_repriced_delta bigint;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_actor_id IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := public.check_idempotency(p_idempotency_key, 'issue_return_credit');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT r.order_id, r.customer_id INTO v_order_id, v_customer_id
  FROM public.returns r
  WHERE r.id = p_return_id AND r.status = 'received'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RETURN_NOT_CREDITABLE'; END IF;

  IF v_order_id IS NULL THEN
    -- The same exact production record may be credited after receive_return
    -- advances it to received. No other source-free/caller-priced row qualifies.
    v_is_legacy_unlinked := p_return_id = '0cb556ed-467a-4949-866d-8d9edbb09522'::uuid
      AND EXISTS (
        SELECT 1
        FROM public.returns r
        WHERE r.id = p_return_id
          AND r.return_number = 'RMA-2026-0001'
          AND r.customer_id = 'df6087cb-232f-4962-bb33-c74580a06935'::uuid
          AND r.requested_by = '22c1fc50-4d2a-4baa-8ff8-341c0c7edd4f'::uuid
          AND r.approved_by = '22c1fc50-4d2a-4baa-8ff8-341c0c7edd4f'::uuid
          AND r.reason = 'overstock'
          AND r.created_at = timestamptz '2026-04-30 20:48:18.967975+00'
          AND r.requested_at = timestamptz '2026-04-30 20:48:18.967975+00'
          AND r.approved_at = timestamptz '2026-07-10 16:45:29.044351+00'
          AND r.total_credit_cents = 0
      )
      AND 1 = (
        SELECT count(*) FROM public.return_items ri WHERE ri.return_id = p_return_id
      )
      AND EXISTS (
        SELECT 1
        FROM public.return_items ri
        WHERE ri.return_id = p_return_id
          AND ri.id = 'c4f6cc7d-0bbd-4c25-8bc0-c2c9e84aaadd'::uuid
          AND ri.order_item_id IS NULL
          AND ri.product_id = 'fad3ea45-cd8c-4bb8-b0ce-8a515941586c'::uuid
          AND ri.product_name = 'Gen Capture LFR: (Batallion LFC, Seguro) - 2.5 Gal'
          AND ri.quantity = 15.00
          AND ri.unit = 'ea'
          AND ri.unit_price_cents = 7597
          AND ri.extended_cents = 113955
          AND ri.condition = 'unopened'
          AND ri.restock = true
          AND ri.sort_order = 0
          AND ri.notes IS NULL
          AND ri.created_at = timestamptz '2026-04-30 20:48:19.173027+00'
      );
    IF NOT v_is_legacy_unlinked THEN
      RAISE EXCEPTION 'RETURN_SOURCE_NOT_VERIFIED';
    END IF;
  ELSE
    SELECT o.status, o.customer_id INTO v_order_status, v_order_customer_id
    FROM public.orders o
    WHERE o.id = v_order_id AND o.deleted_at IS NULL
    FOR UPDATE;
    IF NOT FOUND OR v_order_status IN ('voided', 'cancelled') THEN
      RAISE EXCEPTION 'RETURN_SOURCE_ORDER_INACTIVE';
    END IF;
    -- Split-payer return (20261021155000): or a customer a posted governed split invoice of this
    -- order bills.
    IF v_order_customer_id IS DISTINCT FROM v_customer_id
       AND NOT public._return_customer_is_split_payer(v_order_id, v_customer_id) THEN
      RAISE EXCEPTION 'RETURN_ORDER_CUSTOMER_MISMATCH';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.return_items ri WHERE ri.return_id = p_return_id
    ) OR EXISTS (
      SELECT 1
      FROM public.return_items ri
      LEFT JOIN public.order_items oi
        ON oi.id = ri.order_item_id AND oi.order_id = v_order_id
      -- Split-payer return (20261021155000): the returner's billed share of the line.
      LEFT JOIN LATERAL public._return_customer_line_share(
        v_order_id, ri.order_item_id, v_customer_id, p_return_id
      ) s ON true
      -- (#2066) an order-price line on a sale with tax or a discount is priced from its posted lots
      LEFT JOIN LATERAL public._return_order_price_lot_price(v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp ON true
      WHERE ri.return_id = p_return_id
        AND (
          ri.order_item_id IS NULL
          OR oi.id IS NULL
          OR oi.price_per_unit IS NULL
          OR ri.product_id IS DISTINCT FROM oi.product_id
          OR ri.unit IS DISTINCT FROM coalesce(oi.unit_size, 'ea')
          OR ri.quantity <= 0
          OR ri.quantity > coalesce(oi.quantity_delivered, 0)
          OR (NOT s.share_mode AND NOT (ri.priced_from = 'order_price' AND lp.applies) AND ri.priced_from <> 'invoice_lines' /* (A2) */
              AND (ri.unit_price_cents IS DISTINCT FROM round(oi.price_per_unit * 100)::bigint
                   OR ri.extended_cents IS DISTINCT FROM round(ri.quantity * oi.price_per_unit * 100)::bigint))
          -- Split-payer return (20261021155000): within the returner's billed share, in quantity and
          -- in cents (create_return priced it from what was left of its billed cents).
          OR (s.share_mode AND NOT (ri.priced_from = 'order_price' AND lp.applies) AND ri.priced_from <> 'invoice_lines' /* (A2) */ AND (
            s.billed_qty <= 0
            OR ri.extended_cents < 0
            OR s.other_returned_qty + ri.quantity > s.billed_qty
            -- (#2066) the cents bound is checked after the re-price, under the locks (RETURN_CREDIT_EXCEEDS_BILLED_SHARE)
          ))
        )
    ) OR (
      SELECT count(*) <> count(DISTINCT ri.order_item_id)
      FROM public.return_items ri
      WHERE ri.return_id = p_return_id
    ) OR EXISTS (
      SELECT 1
      FROM public.return_items current_ri
      JOIN public.order_items oi
        ON oi.id = current_ri.order_item_id AND oi.order_id = v_order_id
      WHERE current_ri.return_id = p_return_id
        AND (
          SELECT coalesce(sum(other_ri.quantity), 0)
          FROM public.return_items other_ri
          JOIN public.returns other_r ON other_r.id = other_ri.return_id
          WHERE other_ri.order_item_id = oi.id
            AND other_r.deleted_at IS NULL
            AND other_r.status NOT IN ('rejected', 'cancelled')
        ) > coalesce(oi.quantity_delivered, 0)
    ) THEN RAISE EXCEPTION 'RETURN_SOURCE_NOT_VERIFIED'; END IF;
  END IF;

  -- Phase 3 addition: policy is checked after all source verification and
  -- immediately before invoking the untouched private credit implementation.
  SELECT array_agg(DISTINCT ri.product_id ORDER BY ri.product_id)
    INTO v_product_ids
    FROM public.return_items ri
   WHERE ri.return_id = p_return_id;
  PERFORM public.lock_phase3_product_policy_products(v_product_ids);
  PERFORM public.assert_phase3_return_policy(v_product_ids);

  -- Split-payer return (20261021155000): re-check every line's billed share under the same
  -- per-order-line locks the credit takes (a source void or edit try-takes them), so the share
  -- cannot shrink between this check and the credit. The credit memo is created inside this
  -- return's claim: the invoice guards admit a return credit memo on a split order, or for a field
  -- owner who is not the order's customer, only inside it. On a split return every credited unit
  -- must come from the returner's own billed line (no zero-cost remainder without source lineage).
  IF v_order_id IS NOT NULL THEN
    FOR v_lock_order_item_id IN
      SELECT DISTINCT ri.order_item_id
        FROM public.return_items ri
       WHERE ri.return_id = p_return_id AND ri.order_item_id IS NOT NULL
       ORDER BY ri.order_item_id
    LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended(v_lock_order_item_id::text, 361));
    END LOOP;
    -- (A2) Under these locks: an order-price line received before A2 is priced from its posted invoice lines, and every
    -- invoice-line price is re-checked before the credit memo is written.
    PERFORM public._return_price_from_invoice_lines_20270315(p_return_id, 'return_credit_issued');
    -- (A2; Sol r2 H9, Taha 28 Nov) Nothing to credit because no returned unit was billed: the return ends credited at $0
    -- with a note, and no credit memo is made. (Sol r3 H1, Taha) Units that were billed but come to $0 (billed at $0, or
    -- already fully credited) are refused: their cost may need reversing, so they are credited by hand.
    IF EXISTS (SELECT 1 FROM public.return_items ri WHERE ri.return_id = p_return_id)
       AND NOT EXISTS (SELECT 1 FROM public.return_items ri WHERE ri.return_id = p_return_id
                        AND ri.priced_from IS DISTINCT FROM 'invoice_lines')
       AND coalesce((SELECT sum(ri.extended_cents) FROM public.return_items ri WHERE ri.return_id = p_return_id), 0) = 0
       AND EXISTS (SELECT 1 FROM public.return_item_sources s JOIN public.return_items ri ON ri.id = s.return_item_id
                    WHERE ri.return_id = p_return_id) THEN
      RAISE EXCEPTION 'RETURN_CREDIT_BY_HAND: these units were billed at $0 or are already fully credited, so there is nothing to credit automatically; credit it by hand';
    END IF;
    -- (Sol r3 #8) only a return with lines can close at $0
    IF EXISTS (SELECT 1 FROM public.return_items ri WHERE ri.return_id = p_return_id)
       AND NOT EXISTS (SELECT 1 FROM public.return_items ri WHERE ri.return_id = p_return_id
                        AND ri.priced_from IS DISTINCT FROM 'invoice_lines')
       AND coalesce((SELECT sum(ri.extended_cents) FROM public.return_items ri WHERE ri.return_id = p_return_id), 0) = 0 THEN
      -- (Sol r4 H5) only where the credit itself could close it: a live received return, in an open period (checked
      -- after, so a deleted return is never told a period is the problem; the raise undoes the write); and as a return
      -- RPC write (the lifecycle guard), as the credit header marks its own
      PERFORM set_config('app.return_rpc', 'true', true);
      UPDATE public.returns
         SET status = 'credited', credited_at = now(), credited_by = v_actor, total_credit_cents = 0,
             notes = concat_ws(E'
', nullif(notes, ''), 'Nothing to credit: none of these units was billed.')
       WHERE id = p_return_id AND deleted_at IS NULL AND status = 'received';
      IF NOT FOUND THEN RAISE EXCEPTION 'RETURN_NOT_CREDITABLE'; END IF;
      PERFORM public.check_period_open((now() AT TIME ZONE 'America/Chicago')::date);
      INSERT INTO public.financial_audit_log (
        operation_type, entity_type, entity_id, actor_user_id, old_values, new_values, total_impact_cents, description
      ) VALUES (
        'return_credit_issued', 'return', p_return_id, v_actor, NULL, jsonb_build_object('nothing_to_credit', true), 0,
        'Return closed at $0: nothing to credit (A2)'
      );
      v_result := jsonb_build_object('success', true, 'return_id', p_return_id, 'credit_invoice_id', NULL,
                                     'credit_amount_cents', 0, 'nothing_to_credit', true);
      IF p_idempotency_key IS NOT NULL THEN
        PERFORM public.save_idempotency(p_idempotency_key, 'issue_return_credit', v_result);
      END IF;
      RETURN v_result;
    END IF;
    -- (#2066) A line create_return priced at the order price (the sale had no posted sales-tax or discount line yet), of
    -- the order's own customer with no field split, on a sale with tax or a discount (its sales-tax box, or a sales-tax or
    -- discount line on a live invoice of the line) is re-priced here, under these locks, to its share of that customer's
    -- POSTED lots of the line, each after its discount and with its share of its tax, priced as create_return prices a
    -- share (the running total), never beyond those lots (Mason, 22 Nov: the taxed share, never more than is charged).
    -- Units still on a draft wait until it is posted (Mason, 26 Nov: RETURN_UNITS_ON_DRAFT); units on no live invoice
    -- cannot be priced (RETURN_UNITS_NOT_INVOICED; Taha, 26 Nov). Only this return's lines change (Taha, 25 Nov): while
    -- another open return of that customer and order line still has a price that is not what it would be priced at now,
    -- this one is refused (RETURN_REPRICE_OTHER_RETURN_PENDING) and nothing changes. The line keeps priced_from
    -- 'order_price' (its origin), so it is re-priced again if more lots post before it is credited. A line priced from
    -- what was billed (priced_from 'billed_share') is never re-priced: if stale it is refused below as before (Mason's
    -- #1010 rule, cancel and recreate).
    -- A sales rep may re-price only from invoices invoices_select lets them read (as create_return requires). Checked
    -- first, for any line priced from posted lots, so no later refusal describes invoices the rep cannot read.
    IF NOT public.is_admin() AND EXISTS (
      SELECT 1
        FROM public.return_items ri
        CROSS JOIN LATERAL public._return_order_price_lot_price(
          v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
       WHERE ri.return_id = p_return_id AND ri.priced_from = 'order_price' AND lp.applies
    ) AND EXISTS (
      SELECT 1 FROM public.invoices hidden
       WHERE hidden.order_id = v_order_id
         AND hidden.customer_id = v_customer_id
         AND hidden.invoice_type <> 'credit_memo'
         AND hidden.deleted_at IS NULL
         AND hidden.status IN ('draft', 'unposted', 'posted', 'overdue', 'paid')
         AND NOT (hidden.created_by IS NOT DISTINCT FROM auth.uid()
                  OR hidden.salesman_id IS NOT DISTINCT FROM auth.uid())
    ) THEN RAISE EXCEPTION 'RETURN_SPLIT_INVOICE_NOT_VISIBLE'; END IF;
    -- (#2066, Taha 27 Nov) For every line priced from posted lots, whether or not its price changes: a posted sale line in
    -- another unit can never back the credit (create_return's check), and a line billed at more than one price is not
    -- priced automatically (credit it by hand until per-line pricing, A2). Both before anything is restocked.
    IF EXISTS (
      SELECT 1
        FROM public.return_items ri
        CROSS JOIN LATERAL public._return_order_price_lot_price(
          v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
        JOIN public.order_items oi ON oi.id = ri.order_item_id AND oi.order_id = v_order_id
        JOIN public.invoice_items ii ON ii.order_item_id = oi.id AND ii.product_id = oi.product_id AND ii.quantity > 0
        JOIN public.invoices i ON i.id = ii.invoice_id
       WHERE ri.return_id = p_return_id
         AND ri.priced_from = 'order_price' AND lp.applies
         AND i.invoice_type <> 'credit_memo'
         AND i.status IN ('posted', 'overdue', 'paid')
         AND i.deleted_at IS NULL
         AND ii.unit_size IS DISTINCT FROM coalesce(oi.unit_size, 'ea')
    ) THEN RAISE EXCEPTION 'RETURN_CREDIT_UNIT_MISMATCH'; END IF;
    IF EXISTS (
      SELECT 1
        FROM public.return_items ri
        CROSS JOIN LATERAL public._return_order_price_lot_price(
          v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
       WHERE ri.return_id = p_return_id AND ri.priced_from = 'order_price' AND lp.applies AND lp.mixed_rates
    ) THEN
      RAISE EXCEPTION 'RETURN_REPRICE_MIXED_RATES: this product was billed at more than one price on this sale, so the return cannot be re-priced automatically; credit it by hand from the right invoice line';
    END IF;
    IF EXISTS (
      SELECT 1
        FROM public.return_items ri
        CROSS JOIN LATERAL public._return_order_price_lot_price(
          v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
       WHERE ri.return_id = p_return_id AND ri.priced_from = 'order_price' AND lp.applies
         AND (NOT lp.fits
              OR ri.extended_cents IS DISTINCT FROM lp.extended_cents
              OR ri.unit_price_cents IS DISTINCT FROM lp.unit_price_cents)
    ) THEN
      IF EXISTS (
        SELECT 1
          FROM public.return_items ri
          CROSS JOIN LATERAL public._return_order_price_lot_price(
            v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
         WHERE ri.return_id = p_return_id AND ri.priced_from = 'order_price' AND lp.applies AND lp.on_draft
      ) THEN
        RAISE EXCEPTION 'RETURN_UNITS_ON_DRAFT: some returned units are still on a draft invoice of this sale; post that invoice first';
      END IF;
      IF EXISTS (
        SELECT 1
          FROM public.return_items ri
          CROSS JOIN LATERAL public._return_order_price_lot_price(
            v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
         WHERE ri.return_id = p_return_id AND ri.priced_from = 'order_price' AND lp.applies AND lp.not_invoiced
      ) THEN
        RAISE EXCEPTION 'RETURN_UNITS_NOT_INVOICED: some returned units are not on any invoice of this sale yet, and the sale has sales tax or a discount, so their credit cannot be priced; invoice them first';
      END IF;
      IF EXISTS (
        SELECT 1
          FROM public.return_items ol
          JOIN public.returns r ON r.id = ol.return_id
          CROSS JOIN LATERAL public._return_order_price_lot_price(
            v_order_id, ol.order_item_id, v_customer_id, ol.return_id, ol.quantity) olp
          CROSS JOIN LATERAL public._return_customer_line_share(
            v_order_id, ol.order_item_id, v_customer_id, ol.return_id
          ) s
         WHERE ol.order_item_id IN (SELECT mine.order_item_id FROM public.return_items mine
                                     WHERE mine.return_id = p_return_id AND mine.priced_from = 'order_price')
           AND r.id <> p_return_id
           AND r.order_id = v_order_id
           AND r.customer_id = v_customer_id
           AND r.deleted_at IS NULL
           AND r.status NOT IN ('rejected', 'cancelled', 'credited')
           AND r.credit_invoice_id IS NULL
           AND CASE WHEN ol.priced_from = 'order_price' AND olp.applies
                    THEN ol.extended_cents IS DISTINCT FROM olp.extended_cents
                         OR ol.unit_price_cents IS DISTINCT FROM olp.unit_price_cents
                    ELSE s.share_mode
                         AND (ol.extended_cents IS DISTINCT FROM greatest(0,
                                round(s.billed_cents * (s.other_returned_qty + ol.quantity) / NULLIF(s.billed_qty, 0))::bigint
                                - s.other_returned_cents)
                              OR ol.unit_price_cents IS DISTINCT FROM round(s.billed_cents / NULLIF(s.billed_qty, 0))::bigint)
               END
      ) THEN
        RAISE EXCEPTION 'RETURN_REPRICE_OTHER_RETURN_PENDING: another open return of this product for this customer still has its old price; cancel that return, finish this one, then create the other again';
      END IF;
      IF EXISTS (
        SELECT 1
          FROM public.return_items ri
          CROSS JOIN LATERAL public._return_order_price_lot_price(
            v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
         WHERE ri.return_id = p_return_id AND ri.priced_from = 'order_price' AND lp.applies AND NOT lp.fits
      ) THEN RAISE EXCEPTION 'RETURN_CREDIT_EXCEEDS_BILLED_SHARE'; END IF;
      WITH fresh AS (
        SELECT ri.id, ri.order_item_id, ri.quantity, ri.unit_price_cents AS old_unit_price_cents,
               ri.extended_cents AS old_extended_cents, lp.unit_price_cents, lp.extended_cents
          FROM public.return_items ri
          CROSS JOIN LATERAL public._return_order_price_lot_price(
            v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
         WHERE ri.return_id = p_return_id
           AND ri.priced_from = 'order_price' AND lp.applies AND lp.fits
           AND (ri.extended_cents IS DISTINCT FROM lp.extended_cents
                OR ri.unit_price_cents IS DISTINCT FROM lp.unit_price_cents)
      ), repriced AS (
        UPDATE public.return_items ri
           SET unit_price_cents = f.unit_price_cents, extended_cents = f.extended_cents
          FROM fresh f
         WHERE ri.id = f.id
        RETURNING f.*
      )
      SELECT jsonb_agg(to_jsonb(repriced) ORDER BY repriced.order_item_id),
             sum(repriced.extended_cents - repriced.old_extended_cents)::bigint
        INTO v_repriced, v_repriced_delta
        FROM repriced;
      IF v_repriced IS NOT NULL THEN
        INSERT INTO public.financial_audit_log (
          operation_type, entity_type, entity_id, actor_user_id, old_values, new_values, total_impact_cents, description
        ) VALUES (
          'return_credit_issued', 'return', p_return_id, v_actor, NULL, jsonb_build_object('lines', v_repriced), v_repriced_delta,
          'Return re-priced to its share of the sale''s invoices (tax and discount included) after the sale''s billing changed'
        );
      END IF;
    END IF;
    IF EXISTS (
      SELECT 1
        FROM public.return_items ri
        CROSS JOIN LATERAL public._return_customer_line_share(
          v_order_id, ri.order_item_id, v_customer_id, p_return_id
        ) s
        CROSS JOIN LATERAL public._return_order_price_lot_price(v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
       WHERE ri.return_id = p_return_id
         AND s.share_mode
         AND NOT (ri.priced_from = 'order_price' AND lp.applies) AND ri.priced_from <> 'invoice_lines' /* (A2) */  -- (#2066) capped at its lots above
         AND (
           s.billed_qty <= 0
           OR s.other_returned_qty + ri.quantity > s.billed_qty
           OR s.other_returned_cents + ri.extended_cents > s.billed_cents
         )
    ) THEN RAISE EXCEPTION 'RETURN_CREDIT_EXCEEDS_BILLED_SHARE'; END IF;
    -- (#2066, Taha 26 Nov) A line from before this change (priced_from 'unrecorded') keeps today's rule: while a live invoice
    -- of the line (a draft too) carries a sales-tax or discount line, it must be exactly the posted billed share and within
    -- it, as staging's share check required (a draft's tax line used to switch the line to share pricing).
    IF EXISTS (
      SELECT 1
        FROM public.return_items ri
        CROSS JOIN LATERAL public._return_customer_line_share(
          v_order_id, ri.order_item_id, v_customer_id, p_return_id
        ) s
        CROSS JOIN LATERAL public._return_order_price_lot_price(v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
       WHERE ri.return_id = p_return_id
         AND ri.priced_from = 'unrecorded'
         AND NOT s.share_mode AND lp.adjusted
         AND (s.billed_qty <= 0
              OR s.other_returned_qty + ri.quantity > s.billed_qty
              OR s.other_returned_cents + ri.extended_cents > s.billed_cents
              OR ri.extended_cents IS DISTINCT FROM greatest(0,
                   round(s.billed_cents * (s.other_returned_qty + ri.quantity) / NULLIF(s.billed_qty, 0))::bigint
                   - s.other_returned_cents)
              OR ri.unit_price_cents IS DISTINCT FROM round(s.billed_cents / NULLIF(s.billed_qty, 0))::bigint)
    ) THEN RAISE EXCEPTION 'RETURN_SPLIT_SHARE_REPRICED'; END IF;
    -- And each share line's stored credit is still exactly what create_return would price it at
    -- now: an earlier return of the line cancelled or rejected after this one was created leaves it
    -- stale, so refuse rather than credit a stale price (cancel and recreate the return).
    IF EXISTS (
      SELECT 1
        FROM public.return_items ri
        CROSS JOIN LATERAL public._return_customer_line_share(
          v_order_id, ri.order_item_id, v_customer_id, p_return_id
        ) s
        CROSS JOIN LATERAL public._return_order_price_lot_price(v_order_id, ri.order_item_id, v_customer_id, p_return_id, ri.quantity) lp
       WHERE ri.return_id = p_return_id
         AND s.share_mode
         AND s.billed_qty > 0
         AND NOT (ri.priced_from = 'order_price' AND lp.applies) AND ri.priced_from <> 'invoice_lines' /* (A2) */  -- (#2066) priced from its lots above
         AND (
           ri.extended_cents IS DISTINCT FROM greatest(0,
             round(s.billed_cents * (s.other_returned_qty + ri.quantity) / NULLIF(s.billed_qty, 0))::bigint
             - s.other_returned_cents)
           -- and the unit price shown is the returner's billed rate
           OR ri.unit_price_cents IS DISTINCT FROM round(s.billed_cents / NULLIF(s.billed_qty, 0))::bigint
         )
    ) THEN RAISE EXCEPTION 'RETURN_SPLIT_SHARE_REPRICED'; END IF;
    v_split_return := v_order_customer_id IS DISTINCT FROM v_customer_id OR EXISTS (
      SELECT 1
        FROM public.return_items ri
        CROSS JOIN LATERAL public._return_customer_line_share(
          v_order_id, ri.order_item_id, v_customer_id, p_return_id
        ) s
       WHERE ri.return_id = p_return_id AND s.share_mode
    );

    INSERT INTO public.return_credit_customer_claims (return_id, order_id, customer_id)
    VALUES (p_return_id, v_order_id, v_customer_id);
    v_result := public._issue_return_credit_impl(p_return_id, v_actor, p_idempotency_key);
    DELETE FROM public.return_credit_customer_claims
     WHERE return_id = p_return_id AND transaction_id = pg_current_xact_id();
    IF v_split_return AND EXISTS (
      SELECT 1
        FROM public.returns r
        JOIN public.invoice_items ii ON ii.invoice_id = r.credit_invoice_id
       WHERE r.id = p_return_id
         AND ii.quantity < 0
         AND ii.return_credit_source_item_id IS NULL
    ) THEN RAISE EXCEPTION 'RETURN_SPLIT_CREDIT_UNBACKED'; END IF;
    RETURN v_result;
  END IF;
  RETURN public._issue_return_credit_impl(p_return_id, v_actor, p_idempotency_key);
END;
$function$;

-- 11. (A2) the credit memo reverses exactly the recorded invoice lines -----------------------------------------
CREATE OR REPLACE FUNCTION public._issue_return_credit_impl(p_return_id uuid, p_actor_id uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cached jsonb; v_header jsonb; v_result jsonb; v_invoice_id uuid;
  v_business_date date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_cogs bigint;
  v_lock_order_item_id uuid;
  v_cap_violation jsonb;
BEGIN
  IF p_idempotency_key IS NOT NULL THEN
    v_cached := public.check_idempotency(p_idempotency_key, 'issue_return_credit');
    IF v_cached IS NOT NULL THEN
      -- (Sol r4 #14, r5 #3 #4) the credit header's actor and role checks first, so nothing about the key is told to a
      -- caller the header would refuse
      IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
      IF p_actor_id IS NOT NULL AND p_actor_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
      IF NOT EXISTS (SELECT 1 FROM public.profiles
                      WHERE id = auth.uid() AND is_active = true AND role IN ('admin', 'sales_rep')) THEN
        RAISE EXCEPTION 'INSUFFICIENT_ROLE';
      END IF;
      -- (A2; Sol r2 #20) a retry key replays only the return it was used for, and (Sol r4 #14) only to its user
      IF v_cached->>'return_id' IS DISTINCT FROM p_return_id::text THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this retry key was used for another return';
      END IF;
      IF (SELECT r.credited_by FROM public.returns r WHERE r.id = p_return_id) IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this retry key was used by another user';
      END IF;
      RETURN v_cached;
    END IF;
  END IF;

  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'RETURN_CREDIT_ISOLATION_UNSUPPORTED';
  END IF;

  -- (A2; Sol r2 H8) the return row first, as issue_return_credit takes it, so the two paths never wait on each other
  PERFORM 1 FROM public.returns WHERE id = p_return_id FOR UPDATE;
  -- (Sol r4 H6) then its order row, before the line locks, as create_return and issue_return_credit take them: the
  -- credit memo's order reference needs that row, so taking it after the line locks could deadlock with a create
  PERFORM 1 FROM public.orders o WHERE o.id = (SELECT r.order_id FROM public.returns r WHERE r.id = p_return_id) FOR UPDATE;
  -- Lock before the header-only helper changes the return or creates its
  -- credit memo. A concurrent source void/edit must therefore either commit
  -- first and be visible to the helper, or wait and be rejected after the
  -- credit lines exist. Every participant uses the same UUID order.
  FOR v_lock_order_item_id IN
    SELECT DISTINCT ri.order_item_id
    FROM public.return_items ri
    WHERE ri.return_id = p_return_id AND ri.order_item_id IS NOT NULL
    ORDER BY ri.order_item_id
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(v_lock_order_item_id::text, 361));
  END LOOP;
  -- (A2; Sol r1 H6) every entry point, the service_role one included, prices and re-checks the invoice-line parts
  -- under these locks before the memo is written
  PERFORM public._return_price_from_invoice_lines_20270315(p_return_id, 'return_credit_issued');
  IF NOT EXISTS (SELECT 1 FROM public.return_items ri WHERE ri.return_id = p_return_id
                  AND ri.priced_from IS DISTINCT FROM 'invoice_lines')
     AND coalesce((SELECT sum(ri.extended_cents) FROM public.return_items ri WHERE ri.return_id = p_return_id), 0) = 0 THEN
    RAISE EXCEPTION 'RETURN_NOTHING_TO_CREDIT: nothing to credit automatically; close it through issue_return_credit, or credit it by hand';
  END IF;

  -- The delegated header helper uses CURRENT_DATE for its period gate and
  -- invoice/due dates. Bind that entire header to the same Chicago business
  -- date used for the credit season, including during the UTC/local-midnight
  -- gap; defer caching until the cost lines are complete. This statement
  -- receives a fresh READ COMMITTED snapshot after any wait.
  PERFORM set_config('TimeZone', 'America/Chicago', true);
  v_header := public._issue_return_credit_header_only_impl_20260825(p_return_id, p_actor_id, NULL);
  v_invoice_id := (v_header ->> 'credit_invoice_id')::uuid;
  IF v_invoice_id IS NULL THEN RAISE EXCEPTION 'RETURN_CREDIT_HEADER_RESULT_INVALID'; END IF;

  -- A source unit mismatch indicates broken lineage. Do not silently turn a
  -- known sale lot into a zero-cost reversal.
  IF EXISTS (
    SELECT 1 FROM public.return_items ri
    JOIN public.invoice_items ii ON ii.order_item_id = ri.order_item_id AND ii.product_id = ri.product_id AND ii.quantity > 0
    JOIN public.invoices i ON i.id = ii.invoice_id
    WHERE ri.return_id = p_return_id AND i.invoice_type <> 'credit_memo'
      AND i.status IN ('posted','overdue','paid') AND i.deleted_at IS NULL
      AND ii.unit_size IS DISTINCT FROM ri.unit
  ) THEN RAISE EXCEPTION 'RETURN_CREDIT_UNIT_MISMATCH'; END IF;

  -- A manually created cost credit without order-item lineage cannot be
  -- allocated safely against one source lot. Fail closed instead of risking a
  -- second reversal of the same recognized cost.
  IF EXISTS (
    SELECT 1
    FROM public.return_items ri
    JOIN public.returns r ON r.id = ri.return_id
    JOIN public.invoices ci
      ON ci.customer_id = r.customer_id
     AND (ci.order_id = r.order_id OR ci.order_id IS NULL)
     AND ci.invoice_type = 'credit_memo'
     AND ci.status IN ('posted','overdue','paid')
     AND ci.deleted_at IS NULL
    JOIN public.invoice_items ii
      ON ii.invoice_id = ci.id
     AND ii.product_id = ri.product_id
     AND ii.order_item_id IS NULL
     AND ii.quantity < 0
     AND ii.cost_cents > 0
    WHERE ri.return_id = p_return_id
      AND ri.order_item_id IS NOT NULL
      AND ci.id <> v_invoice_id
  ) THEN RAISE EXCEPTION 'RETURN_CREDIT_UNLINKED_COST_LINE'; END IF;

  PERFORM set_config('app.crx_return_credit_lineage', '1', true);

  WITH return_src AS (
    SELECT ri.id, ri.order_item_id, ri.product_id, ri.product_name, ri.quantity, ri.unit_price_cents, ri.extended_cents, ri.unit, ri.sort_order, ri.restocked, r.customer_id, ri.priced_from
    FROM public.return_items ri
    JOIN public.returns r ON r.id = ri.return_id
    WHERE ri.return_id = p_return_id
  ), source_lots AS (
    SELECT rs.*, ii.id AS source_item_id, ii.cost_cents AS line_cost_cents, ii.quantity AS posted_qty, i.invoice_date, ii.created_at
    FROM return_src rs JOIN public.invoice_items ii ON ii.order_item_id = rs.order_item_id AND ii.product_id = rs.product_id AND ii.quantity > 0 AND ii.cost_cents >= 0 AND ii.unit_size IS NOT DISTINCT FROM rs.unit
    JOIN public.invoices i ON i.id = ii.invoice_id AND i.customer_id = rs.customer_id AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL AND i.status IN ('posted','overdue','paid')
    WHERE rs.priced_from IS DISTINCT FROM 'invoice_lines'  -- (A2) credited from its recorded lines below
  ), prior_returned_lots AS (
    SELECT rs.id AS return_item_id,
           ii.return_credit_source_item_id AS source_item_id,
           SUM(-ii.quantity) AS returned_qty
    FROM return_src rs JOIN public.invoice_items ii ON ii.order_item_id = rs.order_item_id AND ii.product_id = rs.product_id AND ii.quantity < 0 AND ii.unit_size IS NOT DISTINCT FROM rs.unit
    JOIN public.invoices i ON i.id = ii.invoice_id AND i.customer_id = rs.customer_id AND i.invoice_type = 'credit_memo' AND i.deleted_at IS NULL AND i.status IN ('posted','overdue','paid')
    WHERE ii.return_credit_source_item_id IS NOT NULL
    GROUP BY rs.id, ii.return_credit_source_item_id
  ), prior_cogs_lots AS (
    SELECT rs.id AS return_item_id,
           ii.return_credit_source_item_id AS source_item_id,
           SUM(-ii.quantity) AS cogs_reversed_qty
    FROM return_src rs JOIN public.invoice_items ii ON ii.order_item_id = rs.order_item_id AND ii.product_id = rs.product_id AND ii.quantity < 0 AND ii.cost_cents > 0 AND ii.unit_size IS NOT DISTINCT FROM rs.unit
    JOIN public.invoices i ON i.id = ii.invoice_id AND i.customer_id = rs.customer_id AND i.invoice_type = 'credit_memo' AND i.deleted_at IS NULL AND i.status IN ('posted','overdue','paid')
    WHERE ii.return_credit_source_item_id IS NOT NULL
    GROUP BY rs.id, ii.return_credit_source_item_id
  ), prior_unlinked_credit AS (
    -- Prior credit lines that carry NO exact source lineage. The remainder path
    -- below deliberately writes NULL lineage for quantity with no recognized
    -- sale line, and any credit issued before this cutover has none at all.
    -- Those lines still consumed posted quantity. Counting only linked lines
    -- (prior_returned_lots) reports an already-credited quantity as available
    -- and lets the same posted quantity be credited twice, so match the
    -- lineage-less remainder by order item, product, and unit instead.
    SELECT rs.id AS return_item_id,
           SUM(-ii.quantity) AS unlinked_qty
    FROM return_src rs
    JOIN public.invoice_items ii
      ON ii.order_item_id = rs.order_item_id
     AND ii.product_id = rs.product_id
     AND ii.quantity < 0
     AND ii.unit_size IS NOT DISTINCT FROM rs.unit
     AND ii.return_credit_source_item_id IS NULL
    JOIN public.invoices i
      ON i.id = ii.invoice_id
     AND i.customer_id = rs.customer_id
     AND i.invoice_type = 'credit_memo'
     AND i.deleted_at IS NULL
     AND i.status IN ('posted','overdue','paid')
    GROUP BY rs.id
  ), available_lots AS (
    -- This is the stable deterministic order for still-unconsumed source lots.
    -- Rows inserted in one transaction can share created_at, so source_item_id
    -- is the explicit immutable tiebreaker. Prior consumption is joined to its
    -- exact source_item_id below, so later source rows cannot shift an earlier
    -- allocation. Invoice dates are backdateable and cannot anchor this order.
    SELECT sl.*,
      GREATEST(sl.posted_qty - COALESCE(prl.returned_qty, 0), 0) AS available_qty,
      COALESCE(pcl.cogs_reversed_qty, 0) AS prior_cogs_qty,
      COALESCE(puc.unlinked_qty, 0) AS unlinked_qty
    FROM source_lots sl
    LEFT JOIN prior_returned_lots prl
      ON prl.return_item_id = sl.id AND prl.source_item_id = sl.source_item_id
    LEFT JOIN prior_cogs_lots pcl
      ON pcl.return_item_id = sl.id AND pcl.source_item_id = sl.source_item_id
    LEFT JOIN prior_unlinked_credit puc
      ON puc.return_item_id = sl.id
  ), net_lots AS (
    -- A lineage-less credit cannot name the lot it consumed, so retire it
    -- against the front of the SAME deterministic FIFO order the allocator
    -- uses. That consumes each unlinked unit exactly once and never lets it
    -- reduce two lots. Ordering matches source_parts below verbatim.
    SELECT al.*,
      GREATEST(
        al.available_qty
          - GREATEST(
              al.unlinked_qty
                - COALESCE(SUM(al.available_qty) OVER (
                    PARTITION BY al.id
                    ORDER BY al.created_at, al.source_item_id, al.line_cost_cents
                    ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0),
              0),
        0) AS net_available_qty
    FROM available_lots al
  ), source_parts AS (
    SELECT nl.*, ROW_NUMBER() OVER (PARTITION BY nl.id ORDER BY nl.created_at, nl.source_item_id, nl.line_cost_cents) AS part_order,
      GREATEST(LEAST(nl.quantity - COALESCE(SUM(nl.net_available_qty) OVER (PARTITION BY nl.id ORDER BY nl.created_at, nl.source_item_id, nl.line_cost_cents ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0), nl.net_available_qty),0) AS part_qty
    FROM net_lots nl WHERE nl.net_available_qty > 0
  ), allocated_parts AS (
    SELECT sp.*,
      CASE WHEN sp.restocked THEN
        (ROUND(sp.line_cost_cents * (sp.prior_cogs_qty + sp.part_qty))
         - ROUND(sp.line_cost_cents * sp.prior_cogs_qty))::bigint
      ELSE 0::bigint END AS part_cost_cents,
      CASE WHEN sp.restocked THEN sp.line_cost_cents ELSE 0::bigint END AS credit_line_cost_cents
    FROM source_parts sp WHERE sp.part_qty > 0
  ), all_parts AS (
    SELECT id, order_item_id, product_id, product_name, quantity, unit_price_cents, extended_cents, unit, sort_order, part_order, part_qty, credit_line_cost_cents, part_cost_cents, source_item_id, restocked,
      NULL::bigint AS exact_cents, NULL::bigint AS exact_rate
    FROM allocated_parts
    UNION ALL
    -- (A2) one credit line per recorded invoice line, with exactly its cents; its cost reverses only when restocked
    SELECT rs.id, rs.order_item_id, rs.product_id, rs.product_name, rs.quantity,
      rs.unit_price_cents, rs.extended_cents, rs.unit, rs.sort_order,
      ROW_NUMBER() OVER (PARTITION BY rs.id ORDER BY src.id),
      s.quantity,
      CASE WHEN rs.restocked THEN COALESCE(src.cost_cents, 0) ELSE 0::bigint END,
      CASE WHEN rs.restocked THEN
        (ROUND(COALESCE(src.cost_cents, 0) * (COALESCE(pcl.cogs_reversed_qty, 0) + s.quantity))
         - ROUND(COALESCE(src.cost_cents, 0) * COALESCE(pcl.cogs_reversed_qty, 0)))::bigint
      ELSE 0::bigint END,
      src.id, rs.restocked, s.extended_cents,
      ROUND(public._standing_discount_net_cents_20261231(src.id) / NULLIF(src.quantity, 0))::bigint
    FROM return_src rs
    JOIN public.return_item_sources s ON s.return_item_id = rs.id
    JOIN public.invoice_items src ON src.id = s.source_invoice_item_id
    LEFT JOIN prior_cogs_lots pcl ON pcl.return_item_id = rs.id AND pcl.source_item_id = src.id
    WHERE rs.priced_from = 'invoice_lines'
    UNION ALL
    SELECT rs.id, rs.order_item_id, rs.product_id, rs.product_name, rs.quantity,
      rs.unit_price_cents, rs.extended_cents, rs.unit, rs.sort_order,
      2147483647::bigint,
      rs.quantity - COALESCE((SELECT SUM(ap.part_qty) FROM allocated_parts ap WHERE ap.id = rs.id), 0),
      0::bigint, 0::bigint, NULL::uuid, rs.restocked, NULL::bigint, NULL::bigint
    FROM return_src rs
    WHERE rs.quantity > COALESCE((SELECT SUM(ap.part_qty) FROM allocated_parts ap WHERE ap.id = rs.id), 0)
      -- (A2) units on no invoice get no credit line (Taha, 27 Nov)
      AND rs.priced_from IS DISTINCT FROM 'invoice_lines'
  ), sequenced AS (
    SELECT ap.*, SUM(ap.part_qty) OVER (PARTITION BY ap.id ORDER BY ap.part_order, ap.credit_line_cost_cents ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum_qty,
      COALESCE(SUM(ap.part_qty) OVER (PARTITION BY ap.id ORDER BY ap.part_order, ap.credit_line_cost_cents ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS prior_qty
    FROM all_parts ap
  ), inserted AS (
    INSERT INTO public.invoice_items (invoice_id, order_item_id, product_id, description, quantity, unit_price_cents, extended_cents, cost_cents, return_credit_cogs_cents, return_credit_source_item_id, unit_size, sort_order)
    SELECT v_invoice_id, s.order_item_id, s.product_id, 'Return credit - ' || s.product_name, -s.part_qty,
      COALESCE(s.exact_rate, s.unit_price_cents),  -- (A2) the billed rate of the line it reverses
      COALESCE(-s.exact_cents,  -- (A2) exactly the recorded line's cents
        -(ROUND(s.extended_cents * s.cum_qty / NULLIF(s.quantity,0)) - ROUND(s.extended_cents * s.prior_qty / NULLIF(s.quantity,0)))),
      s.credit_line_cost_cents, -s.part_cost_cents,
      -- RETURN_CREDIT_ZERO_COGS_SOURCE_LINEAGE_BEGIN
      s.source_item_id,
      -- RETURN_CREDIT_ZERO_COGS_SOURCE_LINEAGE_END
      s.unit, s.sort_order
    FROM sequenced s
    RETURNING id
  )
  SELECT COALESCE(SUM(s.part_cost_cents),0)::bigint INTO v_cogs FROM sequenced s;

  -- One return header can credit only its own customer. A quantity with no
  -- recognized sale line remains an explicit unlinked zero-COGS remainder,
  -- preserving the existing delivered-but-unbilled return path. But if that
  -- order line was recognized to another split-billing customer, refuse to
  -- move the other customer's AR into the order customer's credit memo.
  --
  -- Scope that refusal to the UNALLOCATED remainder only. Split billing
  -- recognizes one order item across several customers by design, so testing
  -- merely "does a foreign-customer recognized line exist" rejects every
  -- split-billed return, including ones the order customer's own lots fully
  -- cover, and leaves no way to credit them at all. The remainder rows
  -- inserted above are the exact evidence of quantity that same-customer
  -- allocation could not satisfy: they carry NULL lineage on this new credit
  -- invoice, and they exist only when leftover quantity remains. Requiring one
  -- keeps the fail-closed behavior precisely where foreign AR could actually
  -- be moved.
  IF EXISTS (
    SELECT 1
    FROM public.return_items ri
    JOIN public.returns r ON r.id = ri.return_id
    JOIN public.invoice_items remainder
      ON remainder.invoice_id = v_invoice_id
     AND remainder.return_credit_source_item_id IS NULL
     AND remainder.quantity < 0
     AND remainder.order_item_id = ri.order_item_id
     AND remainder.product_id = ri.product_id
     AND remainder.unit_size IS NOT DISTINCT FROM ri.unit
    JOIN public.invoice_items source_line
      ON source_line.order_item_id = ri.order_item_id
     AND source_line.product_id = ri.product_id
     AND source_line.unit_size IS NOT DISTINCT FROM ri.unit
     AND source_line.quantity > 0
     AND source_line.cost_cents >= 0
    JOIN public.invoices source_invoice
      ON source_invoice.id = source_line.invoice_id
     AND source_invoice.customer_id <> r.customer_id
     AND source_invoice.invoice_type <> 'credit_memo'
     AND source_invoice.status IN ('posted','overdue','paid')
     AND source_invoice.deleted_at IS NULL
    WHERE ri.return_id = p_return_id
  ) THEN
    RAISE EXCEPTION 'RETURN_CREDIT_SPLIT_CUSTOMER_SOURCE_REQUIRES_LINEAGE';
  END IF;

  -- A new, backdated same-cost source lot can change the quantity allocator's
  -- FIFO anchors after an earlier fractional return. Cap against the exact
  -- extended cents persisted above, never against a re-derived line product.
  IF EXISTS (
    SELECT 1
    FROM public.invoice_items credit_line
    JOIN public.invoices credit_invoice ON credit_invoice.id = credit_line.invoice_id
    WHERE credit_line.order_item_id IN (
      SELECT ri.order_item_id FROM public.return_items ri
      WHERE ri.return_id = p_return_id AND ri.order_item_id IS NOT NULL
    )
      AND credit_line.quantity < 0
      AND credit_line.cost_cents > 0
      AND (credit_line.return_credit_cogs_cents IS NULL
           OR credit_line.return_credit_source_item_id IS NULL)
      AND credit_invoice.invoice_type = 'credit_memo'
      AND credit_invoice.status IN ('posted','overdue','paid')
      AND credit_invoice.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'RETURN_CREDIT_COGS_LEDGER_MISSING';
  END IF;
  -- RETURN_CREDIT_RECOGNIZED_CAP_BEGIN
  WITH reversed AS (
      SELECT credit_line.order_item_id, credit_line.product_id,
             credit_line.unit_size, credit_line.cost_cents,
             SUM(-credit_line.return_credit_cogs_cents)::bigint AS reversed_cents
      FROM public.invoice_items credit_line
      JOIN public.invoices credit_invoice ON credit_invoice.id = credit_line.invoice_id
      WHERE credit_line.order_item_id IN (
        SELECT ri.order_item_id FROM public.return_items ri
        WHERE ri.return_id = p_return_id AND ri.order_item_id IS NOT NULL
      )
        AND credit_line.quantity < 0
        AND credit_line.cost_cents > 0
        AND credit_line.return_credit_cogs_cents IS NOT NULL
        AND credit_invoice.invoice_type = 'credit_memo'
        AND credit_invoice.status IN ('posted','overdue','paid')
        AND credit_invoice.deleted_at IS NULL
      GROUP BY credit_line.order_item_id, credit_line.product_id,
               credit_line.unit_size, credit_line.cost_cents
    ), recognized AS (
      SELECT source_line.order_item_id, source_line.product_id,
             source_line.unit_size, source_line.cost_cents,
             SUM(ROUND(source_line.cost_cents * source_line.quantity))::bigint AS recognized_cents
      FROM public.invoice_items source_line
      JOIN public.invoices source_invoice ON source_invoice.id = source_line.invoice_id
      WHERE source_line.order_item_id IN (
        SELECT ri.order_item_id FROM public.return_items ri
        WHERE ri.return_id = p_return_id AND ri.order_item_id IS NOT NULL
      )
        AND source_line.quantity > 0
        AND source_line.cost_cents > 0
        AND source_invoice.invoice_type <> 'credit_memo'
        AND source_invoice.status IN ('posted','overdue','paid')
        AND source_invoice.deleted_at IS NULL
      GROUP BY source_line.order_item_id, source_line.product_id,
               source_line.unit_size, source_line.cost_cents
    )
    SELECT jsonb_agg(jsonb_build_object(
      'order_item_id', r.order_item_id,
      'product_id', r.product_id,
      'unit_size', r.unit_size,
      'cost_cents', r.cost_cents,
      'reversed_cents', r.reversed_cents,
      'recognized_cents', COALESCE(s.recognized_cents, 0)
    )) INTO v_cap_violation
    FROM reversed r
    LEFT JOIN recognized s
      ON s.order_item_id = r.order_item_id
     AND s.product_id = r.product_id
     AND s.unit_size IS NOT DISTINCT FROM r.unit_size
     AND s.cost_cents = r.cost_cents
    WHERE r.reversed_cents > COALESCE(s.recognized_cents, 0);
  IF v_cap_violation IS NOT NULL THEN
    RAISE EXCEPTION USING
      MESSAGE = 'RETURN_CREDIT_REVERSAL_EXCEEDS_RECOGNIZED',
      DETAIL = 'The requested reversal exceeded the recognized whole-cent source-cost ceiling.',
      HINT = 'Void or unapply conflicting credits and review source-invoice COGS before retrying.';
  END IF;
  -- RETURN_CREDIT_RECOGNIZED_CAP_END

  -- Cost allocation telescopes per source line, so sequential fractional
  -- returns share the exact whole-cent source cost without double-rounding.
  UPDATE public.invoices
  -- Owner decision 2026-08-26: keep prior customer year-end summaries stable
  -- by recognizing the return credit in the current crop season. A late return
  -- can therefore produce negative current-season usage instead of restating
  -- the season in which the original sale occurred.
  SET total_cost_cents = -v_cogs,
      season = public.compute_season(v_business_date)
  WHERE id = v_invoice_id;
  IF EXISTS (
    SELECT 1
    FROM public.invoices i
    WHERE i.id = v_invoice_id
      AND i.total_amount_cents IS DISTINCT FROM (
        SELECT COALESCE(SUM(ii.extended_cents), 0)::bigint
        FROM public.invoice_items ii
        WHERE ii.invoice_id = v_invoice_id
      )
  ) THEN
    RAISE EXCEPTION 'RETURN_CREDIT_LINE_TOTAL_MISMATCH';
  END IF;
  PERFORM set_config('app.crx_return_credit_lineage', '0', true);
  v_result := v_header || jsonb_build_object('cogs_reversed_cents', v_cogs);
  IF p_idempotency_key IS NOT NULL THEN PERFORM public.save_idempotency(p_idempotency_key, 'issue_return_credit', v_result); END IF;
  RETURN v_result;
END;
$function$;

DO $postflight$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(f.name, ', ') INTO v_bad
    FROM (VALUES
      ('public._create_return_intent_impl_20260812(jsonb,jsonb,text)', 2, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._receive_return_intent_impl_20260812(uuid,uuid,text)', 1, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._issue_return_credit_intent_impl_20260812(uuid,uuid,text)', 1, ARRAY['postgres=X/postgres']::aclitem[]),
      ('public._issue_return_credit_impl(uuid,uuid,text)', 1, ARRAY['postgres=X/postgres', 'service_role=X/postgres']::aclitem[])
    ) AS f(name, ndef, acl)
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_proc p
      WHERE p.oid = to_regprocedure(f.name)
        AND position('(A2)' in p.prosrc) > 0
        AND p.proowner = 'postgres'::regrole
        AND p.prosecdef
        AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
        AND p.proacl = f.acl
        AND p.pronargdefaults = f.ndef);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'RETURN_CREDIT_INVOICE_LINE_POSTFLIGHT: not as written: %', v_bad;
  END IF;
  -- The private helpers: not SECURITY DEFINER, callable by no Data API role.
  SELECT string_agg(f.name, ', ') INTO v_bad
    FROM (VALUES
      ('public._return_line_lots_20270315(uuid,uuid,uuid)'),
      ('public._return_lot_use_20270315(uuid,uuid)'),
      ('public._return_lot_part_cents_20270315(numeric,bigint,numeric,bigint,numeric)'),
      ('public._return_line_lot_allocation_20270315(uuid,uuid,uuid,uuid,numeric,uuid)'),
      ('public._return_store_lot_allocation_20270315(uuid,uuid)'),
      ('public._return_check_parts_20270315(uuid,boolean)'),
      ('public._return_price_from_invoice_lines_20270315(uuid,text)')
    ) AS f(name)
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_proc p
      WHERE p.oid = to_regprocedure(f.name)
        AND p.proowner = 'postgres'::regrole AND NOT p.prosecdef
        AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
        AND p.proacl = ARRAY['postgres=X/postgres']::aclitem[]);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'RETURN_CREDIT_INVOICE_LINE_POSTFLIGHT: helper not as written: %', v_bad;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = to_regprocedure('public.get_return_line_sources(uuid,uuid)')
       AND p.prosecdef AND p.provolatile = 's'
       AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
       AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'RETURN_CREDIT_INVOICE_LINE_POSTFLIGHT: get_return_line_sources not as written';
  END IF;
  -- No Data API role may write where a return is credited from; RLS is on.
  IF has_table_privilege('authenticated', 'public.return_item_sources', 'INSERT')
     OR has_table_privilege('authenticated', 'public.return_item_sources', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.return_item_sources', 'DELETE')
     OR has_table_privilege('anon', 'public.return_item_sources', 'SELECT')
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.return_item_sources'::regclass) THEN
    RAISE EXCEPTION 'RETURN_CREDIT_INVOICE_LINE_POSTFLIGHT: return_item_sources is writable or readable without RLS';
  END IF;
  RAISE NOTICE 'RETURN_CREDIT_INVOICE_LINE_POSTFLIGHT_OK: % line(s) order_price, % billed_share, % unrecorded, % invoice_lines',
    (SELECT count(*) FROM public.return_items WHERE priced_from = 'order_price'),
    (SELECT count(*) FROM public.return_items WHERE priced_from = 'billed_share'),
    (SELECT count(*) FROM public.return_items WHERE priced_from = 'unrecorded'),
    (SELECT count(*) FROM public.return_items WHERE priced_from = 'invoice_lines');
END
$postflight$;
