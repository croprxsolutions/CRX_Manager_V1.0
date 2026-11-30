-- Written 2026-11-30. Apply status is tracked in docs/reference/migrations.d/.
--
-- WHAT: saving an invoice that is no longer a draft is refused, never reported as saved (Sol, M8 round 2, HIGH 2).
--   Until now, when an invoice was posted (or voided, or cancelled) between opening it and pressing Save, the save
--   changed nothing but returned the invoice id, which the screen reports as "Invoice saved", and kept a no-op receipt
--   under the key. Now _save_invoice_lineage_unaware_impl_20260827 refuses: INVOICE_SAVE_NOT_DRAFT (SQLSTATE 55000),
--   nothing is written and the key is not kept, so the editor reloads and sees the posted invoice. The status read is
--   the row _save_invoice_scoped_impl locked FOR UPDATE, so a post that commits first is always seen, and one that
--   comes after waits for the save. Drafts and unposted invoices save exactly as before; the two SQL callers
--   (set_order_sales_tax, set_invoice_standing_discount) re-save drafts they have locked, so they never meet this.
--   Old no-op receipts (Taha, 2026-11-30, Sol round 1 on this PR): a save_invoice receipt the old body kept for a
--   discarded save would still replay "saved" on a retry with its key for up to 24 hours. This file expires exactly
--   those receipts (operation save_invoice, result no_op true, not yet expired) by setting expires_at to now; the
--   receipt lookup ignores expired rows, so such a retry runs fresh and is refused. No other row is touched.
-- HOW: the body is re-emitted from 20270318110000 (md5 pinned below); only the not-a-draft branch changes. One UPDATE
--   of idempotency_keys, scoped as above.
-- ROLLBACK: a new forward migration re-emitting the 20270318110000 body (md5 9024a890693a8b251e914f6705575292). The
--   expired no-op receipts are not restored (they only ever replayed a save that saved nothing; a retry under the old
--   body would write a new no-op receipt). No other data changes.
-- ============================================================================

SET LOCAL lock_timeout = '10s';

DO $preflight$
DECLARE
  v_save oid := to_regprocedure('public._save_invoice_lineage_unaware_impl_20260827(jsonb,jsonb,text)');
BEGIN
  IF v_save IS NULL
     OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace
            AND o.proname = '_save_invoice_lineage_unaware_impl_20260827') <> 1
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = v_save) IS DISTINCT FROM '9024a890693a8b251e914f6705575292'
     OR NOT COALESCE((SELECT p.prosecdef AND p.proowner = 'postgres'::regrole
                             AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
                             AND ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                                         FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
                                 = ARRAY['postgres']
                        FROM pg_proc p WHERE p.oid = v_save), false) THEN
    RAISE EXCEPTION 'DRAFT_SAVE_NOT_DRAFT_PREFLIGHT: the save body, owner, settings or grants are not the reviewed ones (20270318110000)';
  END IF;
END;
$preflight$;

-- Re-emitted from 20270318110000; only the not-a-draft branch changes.
CREATE OR REPLACE FUNCTION public._save_invoice_lineage_unaware_impl_20260827(p_invoice jsonb, p_items jsonb DEFAULT '[]'::jsonb, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid(); v_invoice_id uuid; v_is_new boolean := false; v_item jsonb;
  v_total_cents bigint := 0; v_qty numeric; v_unit_price bigint; v_extended bigint;
  v_cost_cents bigint; v_product record; v_order_id uuid; v_blend_id uuid; v_existing jsonb;
  v_total_cost bigint := 0;
  v_is_field boolean := false;
  v_is_fee boolean;
  v_from_scratch boolean := false;  -- Goal 3 (20261021050000)
  v_charge_type text;               -- Goal 3 (20261021050000)
  -- #13: each order-linked line of this draft, keyed by line id, before the rebuild.
  v_kept jsonb := '{}'::jsonb;
  v_kept_line jsonb;
  v_order_item_id uuid;
  -- Job invoice cents (Mason, 2026-11-26; Taha, 2026-11-27): each product line of a job's owner invoice, by line id.
  v_job_cents jsonb := '{}'::jsonb;
  v_job_line jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'Not authorized: admin or sales role required to save invoices';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'save_invoice');
    IF v_existing IS NOT NULL THEN RETURN (v_existing->>'invoice_id')::uuid; END IF;
  END IF;

  v_invoice_id := (p_invoice->>'id')::uuid;
  v_order_id := (p_invoice->>'order_id')::uuid;
  v_blend_id := (p_invoice->>'blend_ticket_id')::uuid;

  IF v_invoice_id IS NULL THEN
    -- PARKED-002 (codex-driven cycle 1 #1 MED): credit memos must come exclusively
    -- from issue_return_credit (the ONLY caller that derives the credit from a
    -- 'received' return and gates on check_period_open). save_invoice's NEW-invoice
    -- branch otherwise allows an admin/sales-rep to forge a posted credit memo by
    -- riding on the enforce_invoice_draft_on_insert credit_memo exemption. Reject
    -- BEFORE the order/blend check so the error surfaced is the intent-mismatch one.
    IF (p_invoice->>'invoice_type') = 'credit_memo' THEN
      RAISE EXCEPTION 'CREDIT_MEMO_VIA_SAVE_INVOICE: credit memos can only be created via issue_return_credit (from a received Return)';
    END IF;
    -- Manual miscellaneous charges are the one controlled orderless invoice
    -- type. Chemical sales still require a source order/blend ticket.
    IF v_order_id IS NULL
       AND v_blend_id IS NULL
       AND COALESCE(NULLIF(p_invoice->>'invoice_type', ''), 'chemical_sale') <> 'misc_charge' THEN
      RAISE EXCEPTION 'Invoices must link to an order or blend ticket. Provide order_id or blend_ticket_id in p_invoice payload.';
    END IF;
    IF COALESCE(NULLIF(p_invoice->>'invoice_type', ''), 'chemical_sale') = 'misc_charge'
       AND COALESCE(NULLIF(p_invoice->>'status', ''), 'draft') <> 'draft' THEN
      RAISE EXCEPTION 'MISC_CHARGE_MUST_START_DRAFT: orderless miscellaneous charges must be reviewed before posting';
    END IF;
    v_is_new := true;
    INSERT INTO invoices (order_id, blend_ticket_id, customer_id, invoice_type, status, season, salesman_id,
      invoice_date, due_date, payment_terms, purchase_order_ref, header_notes, footer_notes, total_amount_cents, created_by)
    VALUES (v_order_id, v_blend_id, (p_invoice->>'customer_id')::uuid,
      COALESCE(p_invoice->>'invoice_type', 'chemical_sale'),
      COALESCE(p_invoice->>'status', 'draft'),
      -- Season follows the SAME date this row is stamped with (2026-09-04). It previously read
      -- the current-season helper, which is compute_season of the UTC current-date built-in --
      -- an INDEPENDENT clock read of the UTC calendar day. From 7 pm America/Chicago on 2026-09-30
      -- the helper returns 2027 while the line below stamps invoice_date 2026-09-30 (season 2026),
      -- and season drives customer_application_rates lookups and year-end statements.
      -- A caller-supplied season still wins; only the fallback changes. This is the INSERT path:
      -- the UPDATE path below still keeps whatever season the row already carries.
      COALESCE((p_invoice->>'season')::int,
               compute_season(COALESCE((p_invoice->>'invoice_date')::date, (now() AT TIME ZONE 'America/Chicago')::date))),
      (p_invoice->>'salesman_id')::uuid,
      COALESCE((p_invoice->>'invoice_date')::date, (now() AT TIME ZONE 'America/Chicago')::date),  -- fallback is the America/Chicago business date, never UTC (2026-09-03)
      (p_invoice->>'due_date')::date,
      NULLIF(btrim(COALESCE(p_invoice->>'payment_terms', '')), ''),
      p_invoice->>'purchase_order_ref',
      p_invoice->>'header_notes',
      p_invoice->>'footer_notes',
      0, v_actor) RETURNING id INTO v_invoice_id;
  ELSE
    -- An orderless miscellaneous charge must remain a miscellaneous charge.
    -- The edit payload does not carry source IDs, so enforce this against the
    -- stored invoice rather than trusting the client to keep the type locked.
    IF EXISTS (
      SELECT 1
       FROM invoices
       WHERE id = v_invoice_id
         AND invoice_type = 'misc_charge'
         AND order_id IS NULL
         AND blend_ticket_id IS NULL
         AND COALESCE(NULLIF(p_invoice->>'invoice_type', ''), invoice_type) <> 'misc_charge'
    ) THEN
      RAISE EXCEPTION 'ORDERLESS_INVOICE_TYPE_LOCKED: an orderless miscellaneous charge cannot be reclassified';
    END IF;

    -- PARKED-002 (Codex r3): EXPLICIT pre-UPDATE guard on the credit_memo boundary.
    -- A silent CASE-keep would swallow an attempted chemical_sale -> credit_memo flip
    -- (other payload fields still save) so the caller never sees the rejection. Fail
    -- LOUDLY with CREDIT_MEMO_VIA_SAVE_INVOICE whenever OLD or NEW crosses 'credit_memo'.
    -- Mirrors how enforce_field_application_type_lock errors on its boundary cross,
    -- except this is RPC-side because credit_memo is born 'posted' and the trigger only
    -- fires on UPDATE OF invoice_type (a posted credit_memo never gets here at all).
    -- PARKED-002 (Codex r4): drop the status filter — surface the boundary cross even
    -- when the target invoice is posted/voided/etc. The existing post-UPDATE
    -- "NOT EXISTS ... status IN ('draft','unposted')" path would otherwise silently
    -- no-op a posted-invoice credit_memo attempt; the caller deserves a clear error.
    IF EXISTS (
      SELECT 1 FROM invoices
       WHERE id = v_invoice_id
         AND (
              invoice_type = 'credit_memo'
           OR COALESCE(p_invoice->>'invoice_type', invoice_type) = 'credit_memo'
         )
         AND invoice_type IS DISTINCT FROM COALESCE(p_invoice->>'invoice_type', invoice_type)
    ) THEN
      RAISE EXCEPTION 'CREDIT_MEMO_VIA_SAVE_INVOICE: credit memos can only be created via issue_return_credit (from a received Return)';
    END IF;

    UPDATE invoices SET
      customer_id = CASE WHEN invoice_type = 'field_application'
                         THEN customer_id
                         ELSE COALESCE((p_invoice->>'customer_id')::uuid, customer_id) END,
      -- PARKED-002 (Codex r2): symmetric lock — credit_memo is a SEGREGATION boundary like
      -- field_application. The pre-UPDATE guard above ALREADY rejected any cross-boundary
      -- attempt with CREDIT_MEMO_VIA_SAVE_INVOICE; this CASE is the second-line invariant
      -- so a bug in the guard can't silently let the column flip. Stacks on top of DELTA-F.
      invoice_type = CASE
        WHEN invoice_type = 'field_application'
          OR COALESCE(p_invoice->>'invoice_type', invoice_type) = 'field_application'
        THEN invoice_type
        WHEN invoice_type = 'credit_memo'
          OR COALESCE(p_invoice->>'invoice_type', invoice_type) = 'credit_memo'
        THEN invoice_type
        ELSE COALESCE(p_invoice->>'invoice_type', invoice_type) END,
      season = COALESCE((p_invoice->>'season')::int, season),
      salesman_id = (p_invoice->>'salesman_id')::uuid,
      invoice_date = COALESCE((p_invoice->>'invoice_date')::date, invoice_date),
      due_date = CASE WHEN p_invoice ? 'due_date' THEN (p_invoice->>'due_date')::date ELSE due_date END,
      payment_terms = CASE WHEN p_invoice ? 'payment_terms' THEN NULLIF(btrim(p_invoice->>'payment_terms'), '') ELSE payment_terms END,
      purchase_order_ref = p_invoice->>'purchase_order_ref',
      header_notes = p_invoice->>'header_notes',
      footer_notes = p_invoice->>'footer_notes',
      updated_at = now()
    WHERE id = v_invoice_id AND status IN ('draft', 'unposted');
  END IF;

  IF NOT v_is_new THEN
    -- Posted, voided or cancelled since it was opened (Sol, M8 round 2): refuse, never a silent "saved".
    IF NOT EXISTS (SELECT 1 FROM invoices WHERE id = v_invoice_id AND status IN ('draft', 'unposted')) THEN
      RAISE EXCEPTION 'INVOICE_SAVE_NOT_DRAFT: this invoice is no longer a draft (it was posted, voided or cancelled after you opened it); nothing was saved. Reload it to see the current version'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  v_is_field := (SELECT invoice_type FROM invoices WHERE id = v_invoice_id) = 'field_application';

  IF (SELECT invoice_type FROM invoices WHERE id = v_invoice_id) = 'field_application' THEN
    DECLARE v_share_n int; v_has_ovr boolean;
    BEGIN
      SELECT count(*), COALESCE(bool_or(price_per_acre_cents IS NOT NULL), false)
        INTO v_share_n, v_has_ovr
        FROM invoice_shares WHERE invoice_id = v_invoice_id;
      IF v_share_n > 1 OR v_has_ovr THEN
        RAISE EXCEPTION 'FIELD_INVOICE_SPLIT_LOCKED: this field invoice is split across growers (or has a fixed-price grower) — void and reissue to change it';
      END IF;
    END;
  END IF;

  -- Goal 3 (Mason, 2026-10-14 6e; 2026-10-15): an invoice made from scratch -- a misc_charge or
  -- chemical_sale invoice with no order and no delivery behind it -- carries no product lines.
  -- Each of its lines is a typed charge line (freight, application fee, service, other) with a
  -- description and an amount. Judged on the stored row after the header write above, so a new
  -- and an edited invoice are treated alike. The invoice_items trigger
  -- trg_refuse_from_scratch_invoice_product_lines enforces the product half on every other path.
  SELECT i.invoice_type IN ('misc_charge', 'chemical_sale')
         AND i.order_id IS NULL
         AND i.delivery_id IS NULL
    INTO v_from_scratch
    FROM invoices i
   WHERE i.id = v_invoice_id;
  IF v_from_scratch THEN
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_items) AS line(item)
       WHERE NULLIF(btrim(line.item->>'product_id'), '') IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'FROM_SCRATCH_INVOICE_PRODUCT_LINE_REFUSED: an invoice with no order or delivery cannot carry product lines; sell product through an order or a quick delivery'
        USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_items) AS line(item)
       WHERE NULLIF(btrim(line.item->>'charge_type'), '') IS NULL
    ) THEN
      RAISE EXCEPTION 'FROM_SCRATCH_INVOICE_CHARGE_TYPE_REQUIRED: every line on an invoice with no order or delivery must be a charge line with a type (freight, application fee, service, other)'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- #13 (bug list): a draft is rebuilt line by line, and a product line used to take today's
  -- product cost. An order-linked line saved back as the same product and unit keeps the cost it
  -- was invoiced at and its order line, so a later cost change neither re-costs the draft nor
  -- makes the below-cost check refuse a note edit. Only a line at its saved price and no larger
  -- than it was saved keeps them, and each saved line is kept once, so a re-save cannot lower a
  -- price or raise the below-cost exposure without the check.
  SELECT COALESCE(jsonb_object_agg(ii.id::text, jsonb_build_object(
           'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
           'unit_size', ii.unit_size, 'cost_cents', ii.cost_cents,
           'quantity', ii.quantity, 'unit_price_cents', ii.unit_price_cents)), '{}'::jsonb)
    INTO v_kept
    FROM invoice_items ii
   WHERE ii.invoice_id = v_invoice_id
     AND ii.order_item_id IS NOT NULL
     AND ii.quantity > 0;

  -- Job invoice cents (Mason, 2026-11-26; Taha, 2026-11-27): Create Invoice shares a job line's cents between its
  -- owners' invoices, so an owner's line can differ from round(quantity x price). A line of such an invoice saved back as
  -- the same product in the same unit at its saved quantity and unit price keeps its stored cents (once per saved line),
  -- the way S16b keeps an order line's; a changed unit, quantity or price is re-rounded as before.
  IF v_is_field AND EXISTS (SELECT 1 FROM invoices i
                             WHERE i.id = v_invoice_id AND i.job_id IS NOT NULL AND i.invoice_group_id IS NOT NULL) THEN
    SELECT COALESCE(jsonb_object_agg(ii.id::text, jsonb_build_object(
             'product_id', ii.product_id, 'unit_size', ii.unit_size, 'quantity', ii.quantity,
             'unit_price_cents', ii.unit_price_cents, 'extended_cents', ii.extended_cents)), '{}'::jsonb)
      INTO v_job_cents
      FROM invoice_items ii
     WHERE ii.invoice_id = v_invoice_id
       AND ii.product_id IS NOT NULL
       AND NOT COALESCE(ii.is_application_fee, false);
  END IF;

  DELETE FROM invoice_items WHERE invoice_id = v_invoice_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_qty := COALESCE((v_item->>'quantity')::numeric, 0);
    IF v_qty <= 0 THEN RAISE EXCEPTION 'Invoice line item quantity must be greater than zero'; END IF;
    v_unit_price := COALESCE((v_item->>'unit_price_cents')::bigint, 0);
    v_is_fee := COALESCE((v_item->>'is_application_fee')::boolean, false) AND (v_item->>'product_id') IS NULL;
    v_extended := ROUND(v_qty * v_unit_price)::bigint;
    IF v_is_fee
       AND (v_item->>'extended_cents') IS NOT NULL
       AND ABS((v_item->>'extended_cents')::bigint - v_extended) <= CEIL(v_qty)::bigint + 1 THEN
      v_extended := (v_item->>'extended_cents')::bigint;
    END IF;
    -- Keyed by the id as a uuid, so any spelling Postgres accepts finds its line. Only on a job owner invoice being
    -- edited, whose line ids _save_invoice_scoped_impl has already cast and checked, so the cast cannot fail here.
    v_job_line := CASE WHEN v_job_cents <> '{}'::jsonb AND NULLIF(v_item->>'id', '') IS NOT NULL
                       THEN v_job_cents -> ((v_item->>'id')::uuid)::text END;
    IF v_job_line IS NOT NULL THEN
      v_job_cents := v_job_cents - ((v_item->>'id')::uuid)::text;  -- used up by the first entry with its id, kept or not
      IF (v_job_line->>'product_id')::uuid IS NOT DISTINCT FROM (v_item->>'product_id')::uuid
         AND (v_job_line->>'unit_size') IS NOT DISTINCT FROM (v_item->>'unit_size')
         AND (v_job_line->>'quantity')::numeric = v_qty
         AND (v_job_line->>'unit_price_cents')::bigint = v_unit_price THEN
        v_extended := (v_job_line->>'extended_cents')::bigint;
      END IF;
    END IF;
    v_cost_cents := COALESCE((v_item->>'cost_cents')::bigint, 0);
    IF (v_item->>'product_id') IS NOT NULL AND NOT v_is_field THEN
      SELECT * INTO v_product FROM products WHERE id = (v_item->>'product_id')::uuid;
      IF FOUND AND v_product.current_cost IS NOT NULL THEN
        v_cost_cents := (v_product.current_cost * 100)::bigint;
      END IF;
    END IF;
    v_kept_line := v_kept -> lower(NULLIF(v_item->>'id', ''));
    IF v_kept_line IS NOT NULL THEN
      v_kept := v_kept - lower(v_item->>'id');  -- the first entry with a saved line's id uses it up, kept or not
    END IF;
    v_order_item_id := NULL;
    IF v_kept_line IS NOT NULL AND NOT v_is_field
       AND (v_kept_line->>'product_id')::uuid IS NOT DISTINCT FROM (v_item->>'product_id')::uuid
       AND (v_kept_line->>'unit_size') IS NOT DISTINCT FROM (v_item->>'unit_size')
       AND v_qty <= (v_kept_line->>'quantity')::numeric
       AND v_unit_price = (v_kept_line->>'unit_price_cents')::bigint THEN
      v_cost_cents := (v_kept_line->>'cost_cents')::bigint;
      v_order_item_id := (v_kept_line->>'order_item_id')::uuid;
    END IF;
    -- A charge line carries no cost (Mason, 2026-10-15); the shape CHECK refuses anything else.
    v_charge_type := NULLIF(btrim(v_item->>'charge_type'), '');
    IF v_charge_type IS NOT NULL THEN
      v_cost_cents := 0;
    END IF;
    INSERT INTO invoice_items (invoice_id, product_id, description, quantity, unit_price_cents, extended_cents,
      cost_cents, sort_order, rate_per_acre, acres, unit_size, notes,
      rate_unit, is_application_fee, total_applied, total_applied_unit,
      total_applied_gl_lb, gl_lb_unit, epa_registration, product_form,
      price_source, quoted_price_cents, charge_type, order_item_id)
    VALUES (v_invoice_id, (v_item->>'product_id')::uuid,
      COALESCE(v_item->>'description', ''),
      v_qty, v_unit_price, v_extended, v_cost_cents,
      COALESCE((v_item->>'sort_order')::int, 0),
      (v_item->>'rate_per_acre')::numeric, (v_item->>'acres')::numeric,
      v_item->>'unit_size', v_item->>'notes',
      v_item->>'rate_unit',
      v_is_fee,
      (v_item->>'total_applied')::numeric,
      v_item->>'total_applied_unit',
      (v_item->>'total_applied_gl_lb')::numeric,
      v_item->>'gl_lb_unit',
      v_item->>'epa_registration',
      v_item->>'product_form',
      CASE WHEN v_item->>'price_source' IN ('quoted','tier','manual') THEN v_item->>'price_source' ELSE NULL END,
      (v_item->>'quoted_price_cents')::bigint,
      v_charge_type,
      v_order_item_id);
    v_total_cents := v_total_cents + v_extended;
    v_total_cost := v_total_cost + CASE
      WHEN v_is_fee THEN v_cost_cents
      ELSE ROUND(v_cost_cents * v_qty)::bigint END;
  END LOOP;

  UPDATE invoices SET total_amount_cents = v_total_cents,
    total_cost_cents = CASE WHEN invoice_type = 'field_application' THEN v_total_cost ELSE total_cost_cents END,
    updated_at = now()
  WHERE id = v_invoice_id AND status IN ('draft', 'unposted');

  IF (SELECT invoice_type FROM invoices WHERE id = v_invoice_id) = 'field_application' THEN
    WITH s AS (
      SELECT id, COALESCE(amount_cents, 0) AS amount_cents,
             row_number() OVER (ORDER BY is_primary DESC, sort_order, id) AS rn,
             SUM(COALESCE(amount_cents, 0)) OVER () AS tot
      FROM invoice_shares WHERE invoice_id = v_invoice_id
    ),
    alloc AS (
      SELECT id, rn,
             CASE WHEN tot > 0 THEN ROUND(v_total_cents * amount_cents / tot)::bigint
                  WHEN rn = 1 THEN v_total_cents ELSE 0 END AS part
      FROM s
    ),
    recon AS (
      SELECT id, rn, part, v_total_cents - COALESCE(SUM(part) OVER (), 0) AS rem
      FROM alloc
    )
    UPDATE invoice_shares isr
       SET amount_cents = r.part + CASE WHEN r.rn = 1 THEN r.rem ELSE 0 END
      FROM recon r WHERE isr.id = r.id;
  END IF;

  -- U8<<< (Codex R2 P1): a job-born field_application invoice stays editable while
  -- draft/unposted, and the items rewrite above changes chemical-line profit without
  -- touching the pending job commissions minted at transfer time. Recompute them from
  -- the just-written lines — the exact mirror of update_order_items' commission-
  -- recompute-on-edit (20260617040000), including its batch-freeze guard. Scoped by
  -- commissions.invoice_id (generation-precise): order-channel rows and other
  -- generations are untouched, and a non-job invoice simply matches zero rows.
  IF (SELECT invoice_type FROM invoices WHERE id = v_invoice_id) = 'field_application' THEN
    DECLARE
      v_u8_profit numeric;
    BEGIN
      -- Codex R6 P2: an edit while any of this generation's pending commissions sit
      -- in an active payout batch would leave that batch stale (post_commission_payment
      -- pays the OLD amount) — block, mirroring the reversal paths' guard.
      IF EXISTS (
        SELECT 1 FROM commissions c
        JOIN commission_payment_items cpi ON cpi.commission_id = c.id
        JOIN commission_payments cp ON cp.id = cpi.commission_payment_id
        WHERE c.invoice_id = v_invoice_id AND c.job_id IS NOT NULL
          AND c.status = 'pending' AND cp.status <> 'voided'
      ) THEN
        RAISE EXCEPTION 'JOB_HAS_BATCHED_COMMISSIONS: this invoice''s pending commissions are in an active payout batch — void that commission payment before editing';
      END IF;
      -- Codex R7 P1: commissions already PAID against this still-unposted invoice
      -- must also block the edit — the recompute below only touches pending rows,
      -- so an edit would silently strand the paid ledger on the old profit. Fully
      -- recoverable: void the commission payment (rows reset to pending because
      -- this invoice is live), edit, then re-batch.
      IF EXISTS (
        SELECT 1 FROM commissions c
        WHERE c.invoice_id = v_invoice_id AND c.job_id IS NOT NULL AND c.status = 'paid'
      ) THEN
        RAISE EXCEPTION 'JOB_COMMISSIONS_PAID: this invoice''s commissions were already paid out — void that commission payment before editing the invoice';
      END IF;

      -- Codex R6 P2: COGS per line is cost_cents × quantity (save_invoice stores
      -- per-unit cost — the SAME math its own v_total_cost uses); transfer-minted
      -- lines carry quantity=1 with line-total cost, so ×1 is identical there.
      SELECT COALESCE(SUM(COALESCE(ii.extended_cents, 0) - ROUND(COALESCE(ii.cost_cents, 0) * COALESCE(ii.quantity, 1))::bigint), 0)::numeric / 100.0
        INTO v_u8_profit
      FROM invoice_items ii
      WHERE ii.invoice_id = v_invoice_id
        AND COALESCE(ii.is_application_fee, false) = false
        AND ii.product_id IS NOT NULL;

      UPDATE commissions c
         SET order_profit      = ROUND(COALESCE(v_u8_profit, 0), 2),
             commission_amount = calc.new_amount
        FROM (
          SELECT x.id,
                 -- Codex R5 P2: mirror the mint's last-row penny reconciliation so the
                 -- recomputed rows sum EXACTLY to the rounded profit (a 33.33/33.33/33.34
                 -- split of $0.02 must not round up to $0.03). Only safe when the eligible
                 -- pending rows ARE the whole generation (x.cnt = x.cnt_all, and cnt_all
                 -- counts EVERY non-deleted row of the generation regardless of status —
                 -- drift-review R6 H1: a sibling already PAID via a posted batch must
                 -- force the per-row fallback, or the last pending row would absorb the
                 -- paid recipient's entire share, not a penny). The mixed case keeps the
                 -- per-row math (update_order_items parity).
                 CASE WHEN x.rn = x.cnt AND x.cnt = x.cnt_all THEN
                     GREATEST(ROUND(COALESCE(v_u8_profit, 0), 2), 0)
                     - COALESCE(SUM(compute_commission_amount(v_u8_profit, x.split_percentage))
                         OVER (ORDER BY x.rn ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)
                   ELSE compute_commission_amount(v_u8_profit, x.split_percentage)
                 END AS new_amount
          FROM (
            SELECT c2.id, c2.split_percentage,
                   row_number() OVER (ORDER BY c2.id) AS rn,
                   count(*) OVER () AS cnt,
                   (SELECT count(*) FROM commissions c3
                     WHERE c3.invoice_id = v_invoice_id AND c3.job_id IS NOT NULL
                       AND c3.deleted_at IS NULL) AS cnt_all
            FROM commissions c2
            WHERE c2.invoice_id = v_invoice_id
              AND c2.job_id IS NOT NULL
              AND c2.status = 'pending'
              AND c2.deleted_at IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM commission_payment_items cpi
                JOIN commission_payments cp ON cp.id = cpi.commission_payment_id
                WHERE cpi.commission_id = c2.id AND cp.status <> 'voided'
              )
          ) x
        ) calc
       WHERE c.id = calc.id;
    END;
  END IF;
  -- >>>U8

  IF v_is_new THEN
    INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
    VALUES ('invoice_created',
      'Invoice ' || (SELECT invoice_number FROM invoices WHERE id = v_invoice_id) || ' created',
      v_actor, 'invoice', v_invoice_id, (p_invoice->>'customer_id')::uuid);
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'save_invoice', jsonb_build_object('invoice_id', v_invoice_id, 'is_new', v_is_new));
  END IF;

  RETURN v_invoice_id;
END;
$function$

;

-- Old no-op receipts stop replaying "saved" (expired, not deleted; the receipt lookup clears expired rows itself).
UPDATE public.idempotency_keys
   SET expires_at = now()
 WHERE operation = 'save_invoice'
   AND result->>'no_op' = 'true'
   AND expires_at >= now();

DO $postflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
       WHERE p.oid = 'public._save_invoice_lineage_unaware_impl_20260827(jsonb,jsonb,text)'::regprocedure) IS DISTINCT FROM '06fe94ac9dae168e6e6a3506e8a4b987'
     OR NOT COALESCE((SELECT p.prosecdef AND p.proowner = 'postgres'::regrole
                             AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
                             AND ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                                         FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
                                 = ARRAY['postgres']
                        FROM pg_proc p
                       WHERE p.oid = 'public._save_invoice_lineage_unaware_impl_20260827(jsonb,jsonb,text)'::regprocedure), false) THEN
    RAISE EXCEPTION 'DRAFT_SAVE_NOT_DRAFT_POSTFLIGHT: the save body, owner, settings or grants are not this file''s';
  END IF;
  IF EXISTS (SELECT 1 FROM public.idempotency_keys
              WHERE operation = 'save_invoice' AND result->>'no_op' = 'true' AND expires_at > now()) THEN
    RAISE EXCEPTION 'DRAFT_SAVE_NOT_DRAFT_POSTFLIGHT: a no-op save receipt can still replay';
  END IF;
END;
$postflight$;
