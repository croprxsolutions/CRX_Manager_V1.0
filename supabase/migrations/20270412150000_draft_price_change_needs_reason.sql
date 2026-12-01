-- 20270412150000: a draft invoice price change shows the booked price, needs a reason and is logged (decisions 8 + 15).
--
-- WHY (Mason, 2026-11-22, decision 8, "Changing a price on a draft invoice": "Allowed, but the screen shows the
--   booked/order price beside it and requires a short reason when they differ; who, old, new and why are logged.
--   Below-cost still needs an admin." 2026-11-23, decision 15: "A logged reason is enough, up or down. No "grower
--   agreed" tick on the invoice. Below cost still needs an admin." Recorded in docs/research/2026-11-25-chemical-sales-
--   final-plan.md, "Invoice price"; plan: Vault Plans/2026-12-01 Decisions 8 + 15 booked price change plan.md, Taha's
--   answers 1 Dec: Q1 kept cost, Q2 one reason per line, Q3 booked = the order line's price, Q4 financial_audit_log,
--   Q5 order edits out of scope).
--   Herbicide is booked at $40.00 with a kept cost of $36.47 (A1); today's catalog cost is $41.47. Before this file a
--   rep's draft price change saved with no reason and no log, and the rebuild dropped the repriced line's order line,
--   so the below-cost check judged it against today's $41.47: a raise to $41.00 and a cut to $39.00 both asked for an
--   admin, while the stored cost stayed $36.47.
--
-- CHANGE (three bodies, each re-emitted from the current one with marked "d8/15" blocks):
--   1. save_invoice (public wrapper, from 20261019230000): notes each product line's saved price under the invoice row
--      lock, saves as before, then for each order-linked line whose stored price changed: a new price that differs from
--      the order line's price needs that line's price_change_reason (its own key only), or the whole save is refused
--      with PRICE_CHANGE_REASON_REQUIRED:{"lines":[...]} (no cost in it). A line the editor added for a product on the
--      sale (no order line) at a price none of that product's order prices is a price change too, unless it was saved
--      at that product and price before (Sol r1). Each changed line writes one financial_audit_log row ('invoice_updated',
--      kind 'price_change': who, old, new, booked, why; the impact is the billed cents moved). A price put back to the
--      booked price needs no reason and is logged. A reason over 500 characters is refused. A save sent from an older
--      view of a line's price (loaded_price_cents differs) is refused INVOICE_PRICE_STALE unless its key already saved.
--      Replays and saves that change no price ask nothing and log nothing.
--      Sol r2 (Taha, 2026-12-01: fix 2, 4, 5, 6): a rep's scope (the save's own test) is checked before the row lock and
--      the price checks; a save that changes an order-linked line's price without loaded_price_cents (an older screen)
--      is refused INVOICE_SCREEN_OUT_OF_DATE; each added line reads only its own item (one reason per line); a line
--      split off a repriced order line at another price, back to booked too, is logged from that line's price. Dropping
--      an order-linked line stays refused (GENERATED_INVOICE_LINEAGE_LINE_REQUIRED), so its order line is kept.
--   2. _save_invoice_lineage_unaware_impl_20260827 (from 20270408120000): a saved order-linked line written back as
--      the same product and unit at no larger quantity keeps its order line and kept cost even when its price changed
--      (before: only at its saved price).
--   3. _enforce_below_cost_line (from the A1 body 20270410100000): an order-linked draft line written by save_invoice
--      as its order line's product is judged against the cost it carries, its kept cost (Q1), as A1 judges order lines;
--      a raise above the order price stays exempt only at or above that cost (Sol r1). Below cost still needs an
--      admin, whose approval is logged at the kept cost.
--
-- NOT CHANGED: update_order_items (Q5), complete_delivery, Bill the rest, price_order, quotes and bookings, field-app,
--   blend and job invoices (their lines carry no order line), the below-cost prompt and its shown-list check, grants,
--   triggers, tables. No backfill: earlier draft price changes were never logged.
--
-- PINS: preflight pins the three current bodies (md5 over the CR-stripped source), headers and EXECUTE grantees, and
--   takes advisory locks so two applies (or this and its reverse) never interleave; postflight pins the three new bodies
--   and the unchanged grants. Refused outside one transaction.
--
-- ROLLBACK (its own reviewed migration if needed): scripts/smoke/draft-price-reason-reverse.sql re-emits the three old
--   bodies. Proof: node scripts/smoke/prove-draft-price-reason-real-schema.mjs.

SET LOCAL lock_timeout = '5s';

-- Dropped at the end of its own statement outside a transaction, so the checks below refuse an autocommit apply.
CREATE TEMP TABLE draft_price_reason_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v_pin record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('crx:public._enforce_below_cost_line'));
  PERFORM pg_advisory_xact_lock(hashtext('crx:public.save_invoice'));
  -- Two statements: the second names the table, so it is only planned once the table is known to exist.
  IF to_regclass('pg_temp.draft_price_reason_tx') IS NULL THEN
    RAISE EXCEPTION 'DRAFT_PRICE_REASON_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.draft_price_reason_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'DRAFT_PRICE_REASON_PREFLIGHT: apply this file as one transaction';
  END IF;
  FOR v_pin IN
    SELECT * FROM (VALUES
      ('save_invoice', 'public.save_invoice(jsonb,jsonb,text)', '4b4e529948e1c91a44951a50cf16da76', ARRAY['authenticated', 'postgres', 'service_role']),
      ('_save_invoice_lineage_unaware_impl_20260827', 'public._save_invoice_lineage_unaware_impl_20260827(jsonb,jsonb,text)',
        '21347d1638dfaa77e1e9d3631f3f4dab', ARRAY['postgres']),
      ('_enforce_below_cost_line', 'public._enforce_below_cost_line()', 'cc4e268b5f03883056c6918bd94284c8',
        ARRAY['postgres', 'service_role'])
    ) AS t(fn, sig, body_md5, execs)
  LOOP
    IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = v_pin.fn) <> 1
       OR (SELECT count(*) FROM pg_proc p
            WHERE p.oid = to_regprocedure(v_pin.sig)
              AND md5(replace(p.prosrc, chr(13), '')) = v_pin.body_md5
              AND p.proowner = 'postgres'::regrole AND p.prosecdef
              AND p.provolatile = 'v' AND p.proparallel = 'u' AND NOT p.proisstrict AND NOT p.proleakproof
              AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
              AND ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                          FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
                  IS NOT DISTINCT FROM v_pin.execs) <> 1 THEN
      RAISE EXCEPTION 'DRAFT_PRICE_REASON_PREFLIGHT: % is not the reviewed body (or this file is already applied), or its header or grants changed', v_pin.fn;
    END IF;
    PERFORM set_config('crx.dpr_acl_' || md5(v_pin.sig), (SELECT coalesce(proacl::text, '') FROM pg_proc
      WHERE oid = to_regprocedure(v_pin.sig)), true);
  END LOOP;
  -- The below-cost trigger on invoice_items exactly as reviewed (events, columns, WHEN, function), and enabled.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
       WHERE t.tgrelid = 'public.invoice_items'::regclass AND t.tgname = 'zz_crx_below_cost_invoice_items'
         AND t.tgfoid = 'public._enforce_below_cost_line()'::regprocedure AND t.tgenabled = 'O'
         AND md5(pg_get_triggerdef(t.oid)) = '88f221e66893045f6883073fdd75cc1f') THEN
    RAISE EXCEPTION 'DRAFT_PRICE_REASON_PREFLIGHT: the zz_crx_below_cost_invoice_items trigger is missing, disabled or not the reviewed definition';
  END IF;
  -- The log row this file writes is an allowed one: the operation-type list exactly as reviewed (M9, 20270301180000).
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
       WHERE conrelid = 'public.financial_audit_log'::regclass AND conname = 'financial_audit_log_operation_type_check'
         AND md5(pg_get_constraintdef(oid)) = '7ff1ec1491e3652862b2d9032a830ba5') THEN
    RAISE EXCEPTION 'DRAFT_PRICE_REASON_PREFLIGHT: the financial_audit_log operation-type list is not the reviewed one';
  END IF;
END
$preflight$;

-- 1. save_invoice: the reason and the log (d8/15).
CREATE OR REPLACE FUNCTION public.save_invoice(
  p_invoice jsonb, p_items jsonb DEFAULT '[]'::jsonb, p_idempotency_key text DEFAULT NULL::text
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_invoice_id uuid;
  v_order_id uuid;
  v_items jsonb := CASE WHEN jsonb_typeof(p_items) = 'array' THEN p_items ELSE '[]'::jsonb END;
  v_role text;
  v_owner uuid;
  v_creator uuid;
  v_before jsonb;
  v_before_added jsonb := '{}'::jsonb;
  v_result uuid;
  v_lines jsonb := '[]'::jsonb;
  v_missing jsonb;
  v_added record;
  v_e jsonb;
  v_n bigint;
  v_used bigint[] := ARRAY[]::bigint[];
  v_item_id text;
  v_old bigint;
  v_reason text;
BEGIN
  -- d8/15 (Mason, 2026-11-22, decision 8: "the screen shows the booked/order price beside it and requires a short
  -- reason when they differ; who, old, new and why are logged"; 2026-11-23, decision 15: "A logged reason is enough,
  -- up or down"): before the save, note each product line's saved price, under the invoice row lock the save takes
  -- next, so the check after the save sees exactly what this save changed. A replay, a note edit and the SQL re-saves
  -- (standing discount, sales tax) change no price, so they never ask for a reason or log a row. Any spelling Postgres
  -- accepts for the id is read as that invoice (Sol r1).
  IF jsonb_typeof(p_invoice) = 'object' AND (public.is_admin() OR public.is_sales_rep() OR public.is_office()) THEN
    BEGIN
      v_invoice_id := NULLIF(p_invoice->>'id', '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      v_invoice_id := NULL;
    END;
  END IF;
  IF v_invoice_id IS NOT NULL THEN
    -- Sol r2: scope first. A rep saves only an invoice under their own name (its salesperson, or it has none and they
    -- created it), the save's own test (20261013220000, M8). Checked before the row lock and the price checks, so a rep
    -- never waits on, or learns a price from, another rep's invoice; checked again under the lock.
    SELECT pr.role INTO v_role FROM public.profiles pr WHERE pr.id = auth.uid() AND pr.is_active;
    SELECT i.salesman_id, i.created_by INTO v_owner, v_creator FROM public.invoices i WHERE i.id = v_invoice_id;
    IF FOUND AND v_role = 'sales_rep'
       AND NOT (v_owner IS NOT DISTINCT FROM auth.uid() OR (v_owner IS NULL AND v_creator IS NOT DISTINCT FROM auth.uid())) THEN
      RAISE EXCEPTION 'INVOICE_SCOPE_DENIED';
    END IF;
    SELECT i.order_id, i.salesman_id, i.created_by INTO v_order_id, v_owner, v_creator
      FROM public.invoices i WHERE i.id = v_invoice_id FOR UPDATE;
    IF FOUND AND v_role = 'sales_rep'
       AND NOT (v_owner IS NOT DISTINCT FROM auth.uid() OR (v_owner IS NULL AND v_creator IS NOT DISTINCT FROM auth.uid())) THEN
      RAISE EXCEPTION 'INVOICE_SCOPE_DENIED';
    END IF;
    SELECT jsonb_object_agg(ii.id::text, jsonb_build_object('price', ii.unit_price_cents, 'extended', ii.extended_cents,
             'product_id', ii.product_id))
      INTO v_before
      FROM public.invoice_items ii
     WHERE ii.invoice_id = v_invoice_id
       AND ii.order_item_id IS NOT NULL
       AND ii.quantity > 0;
    -- A line the editor added for a product on this sale (no order line): its product and price before the save.
    SELECT COALESCE(jsonb_object_agg(ii.id::text, jsonb_build_object('product_id', ii.product_id, 'price', ii.unit_price_cents)),
             '{}'::jsonb)
      INTO v_before_added
      FROM public.invoice_items ii
     WHERE ii.invoice_id = v_invoice_id
       AND ii.order_item_id IS NULL
       AND ii.product_id IS NOT NULL
       AND ii.charge_type IS NULL
       AND ii.quantity > 0;
    -- Sol r1: a save made from an older view of a line's price is refused, so it cannot undo a newer price change. The
    -- screen sends the price each order-linked line had when it loaded (loaded_price_cents). Sol r2: a save that changes
    -- an order-linked line's price without it (an older screen) is refused too; one that sends every price as stored
    -- (a note edit, the SQL re-saves) needs none. A retry under a key that already saved is answered by the save's own
    -- replay, not refused here. Only a lowercase id reaches a saved order-linked line (the save matches them as text).
    IF NOT EXISTS (SELECT 1 FROM public.idempotency_keys k
                    WHERE p_idempotency_key IS NOT NULL AND k.idempotency_key = p_idempotency_key
                      AND k.operation = 'save_invoice' AND k.expires_at >= now()) THEN
      IF EXISTS (
        SELECT 1
          FROM jsonb_array_elements(v_items) AS x(e)
          CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(e) = 'object'
                                           AND (e->>'id') ~* '^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$'
                                          THEN (e->>'id')::uuid::text END AS id) k
         WHERE v_before ? k.id
           AND jsonb_typeof(e->'loaded_price_cents') = 'number'
           AND (e->>'loaded_price_cents')::numeric IS DISTINCT FROM (v_before->k.id->>'price')::numeric) THEN
        RAISE EXCEPTION USING
          ERRCODE = 'P0001',
          MESSAGE = 'INVOICE_PRICE_STALE: a line price on this invoice changed since you opened it. Reload the invoice, then make your change again.';
      END IF;
      IF EXISTS (
        SELECT 1
          FROM jsonb_array_elements(v_items) AS x(e)
          CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(e) = 'object'
                                           AND (e->>'id') ~* '^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$'
                                          THEN (e->>'id')::uuid::text END AS id) k
         WHERE v_before ? k.id
           AND jsonb_typeof(e->'loaded_price_cents') IS DISTINCT FROM 'number'
           AND NOT COALESCE(CASE WHEN (e->>'unit_price_cents') ~ '^\s*[0-9]{1,18}\s*$'
                                 THEN (e->>'unit_price_cents')::numeric = (v_before->k.id->>'price')::numeric END, false)) THEN
        RAISE EXCEPTION USING
          ERRCODE = 'P0001',
          MESSAGE = 'INVOICE_SCREEN_OUT_OF_DATE: this copy of CRX is out of date and did not send the price each line had when you opened the invoice. Tap Reload on the new-version notice (or close CRX and open it again), then make your change again.';
      END IF;
    END IF;
  END IF;

  -- Cost is admin-only (Mason, 2026-10-15): a non-admin's line cost comes from the server.
  IF public.is_admin() THEN
    v_result := public._save_invoice_cost_step2_impl(p_invoice, p_items, p_idempotency_key);
  ELSE
    v_result := public._save_invoice_cost_step2_impl(
      p_invoice, public._cost_step2_invoice_items(p_invoice, p_items), p_idempotency_key);
  END IF;

  IF v_invoice_id IS NOT NULL AND v_result IS NOT DISTINCT FROM v_invoice_id THEN
    -- 1. Each order-linked line whose stored price this save changed. Its booked price is its order line's price
    -- (Taha, 2026-12-01, Q3). Its reason is read only from that line's own price_change_reason key (#2755's lesson).
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'line_id', ii.id,
             'order_item_id', ii.order_item_id,
             'product_id', ii.product_id,
             'product_name', COALESCE(NULLIF(btrim(p.product_name), ''), NULLIF(btrim(ii.description), ''), 'Product'),
             'quantity', ii.quantity,
             'old_price_cents', (v_before->(ii.id::text)->>'price')::bigint,
             'new_price_cents', ii.unit_price_cents,
             'booked_price_cents', round(oi.price_per_unit * 100)::bigint,
             'from_booking', oi.quote_item_id IS NOT NULL,
             'impact_cents', ii.extended_cents - (v_before->(ii.id::text)->>'extended')::bigint,
             'reason', r.reason) ORDER BY ii.sort_order, ii.id), '[]'::jsonb)
      INTO v_lines
      FROM public.invoice_items ii
      JOIN public.order_items oi ON oi.id = ii.order_item_id
      LEFT JOIN public.products p ON p.id = ii.product_id
      LEFT JOIN LATERAL (
        SELECT NULLIF(btrim(e->>'price_change_reason', E' \t\r\n\f' || chr(11) || chr(160)), '') AS reason
          FROM jsonb_array_elements(v_items) AS x(e)
         WHERE jsonb_typeof(e) = 'object'
           AND jsonb_typeof(e->'price_change_reason') = 'string'
           AND (CASE WHEN (e->>'id') ~* '^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$'
                     THEN (e->>'id')::uuid END) = ii.id
         LIMIT 1) r ON true
     WHERE ii.invoice_id = v_invoice_id
       AND v_before ? ii.id::text
       AND ii.unit_price_cents IS DISTINCT FROM (v_before->(ii.id::text)->>'price')::bigint;

    -- 2. Sol r1: a line the editor added for a product on this sale (no order line) is a price change too. Sol r2: each
    -- added line reads only its own item, so one reason covers one line: in order, the k-th added line of a product and
    -- price takes the k-th unused item of that product and price that is not an order-linked line (the save writes the
    -- lines in item order). It is unchanged when it was saved before (its item names that line) at the same price, or, when new, at the
    -- price its product's order line on this invoice had (a split at that price), or at one of the product's order
    -- prices when no order line of that product is on this invoice. A split from a repriced order line at another price
    -- (back to booked too) is logged from that line's price.
    IF v_order_id IS NOT NULL THEN
      FOR v_added IN
        SELECT ii.id, ii.product_id, ii.unit_price_cents, ii.quantity, ii.extended_cents,
               COALESCE(NULLIF(btrim(p.product_name), ''), NULLIF(btrim(ii.description), ''), 'Product') AS product_name,
               op.prices, op.from_booking,
               (SELECT array_agg(DISTINCT (b.value->>'price')::bigint ORDER BY (b.value->>'price')::bigint)
                  FROM jsonb_each(COALESCE(v_before, '{}'::jsonb)) AS b
                 WHERE b.value->>'product_id' = ii.product_id::text) AS sibling_prices
          FROM public.invoice_items ii
          LEFT JOIN public.products p ON p.id = ii.product_id
          JOIN LATERAL (
            SELECT array_agg(DISTINCT round(oi.price_per_unit * 100)::bigint) AS prices,
                   bool_or(oi.quote_item_id IS NOT NULL) AS from_booking
              FROM public.order_items oi
             WHERE oi.order_id = v_order_id AND oi.product_id = ii.product_id) op ON op.prices IS NOT NULL
         WHERE ii.invoice_id = v_invoice_id
           AND ii.order_item_id IS NULL
           AND ii.product_id IS NOT NULL
           AND ii.charge_type IS NULL
           AND ii.quantity > 0
         ORDER BY ii.sort_order, ii.id
      LOOP
        v_e := NULL;
        v_n := NULL;
        SELECT x.e, x.n INTO v_e, v_n
          FROM jsonb_array_elements(v_items) WITH ORDINALITY AS x(e, n)
         WHERE jsonb_typeof(x.e) = 'object'
           AND NOT (x.n = ANY (v_used))
           AND lower(regexp_replace(COALESCE(x.e->>'product_id', ''), '[^0-9A-Fa-f]', '', 'g'))
               = replace(v_added.product_id::text, '-', '')
           AND CASE WHEN (x.e->>'unit_price_cents') ~ '^\s*[0-9]{1,18}\s*$'
                    THEN (x.e->>'unit_price_cents')::numeric = v_added.unit_price_cents END
           AND NOT COALESCE(v_before ? (CASE WHEN (x.e->>'id') ~* '^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$'
                                             THEN (x.e->>'id')::uuid::text END), false)
         ORDER BY x.n
         LIMIT 1;
        IF v_n IS NOT NULL THEN
          v_used := v_used || v_n;
        END IF;
        v_item_id := CASE WHEN jsonb_typeof(v_e) = 'object'
                           AND (v_e->>'id') ~* '^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$'
                          THEN (v_e->>'id')::uuid::text END;
        v_old := NULL;
        IF v_item_id IS NOT NULL AND v_before_added->v_item_id->>'product_id' = v_added.product_id::text THEN
          v_old := (v_before_added->v_item_id->>'price')::bigint;
          CONTINUE WHEN v_old = v_added.unit_price_cents;
        ELSIF v_added.unit_price_cents = ANY (COALESCE(v_added.sibling_prices, ARRAY[]::bigint[])) THEN
          CONTINUE;
        ELSIF v_added.sibling_prices IS NOT NULL THEN
          v_old := v_added.sibling_prices[1];
        ELSIF v_added.unit_price_cents = ANY (v_added.prices) THEN
          CONTINUE;
        END IF;
        v_reason := CASE WHEN jsonb_typeof(v_e) = 'object' AND jsonb_typeof(v_e->'price_change_reason') = 'string'
                         THEN NULLIF(btrim(v_e->>'price_change_reason', E' \t\r\n\f' || chr(11) || chr(160)), '') END;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'line_id', v_added.id, 'order_item_id', NULL, 'product_id', v_added.product_id,
          'product_name', v_added.product_name, 'quantity', v_added.quantity,
          'old_price_cents', v_old, 'new_price_cents', v_added.unit_price_cents,
          'booked_price_cents', CASE WHEN v_added.unit_price_cents = ANY (v_added.prices) THEN v_added.unit_price_cents
                                     ELSE v_added.prices[1] END,
          'from_booking', COALESCE(v_added.from_booking, false),
          'impact_cents', v_added.extended_cents - round(COALESCE(v_old, v_added.prices[1]) * v_added.quantity)::bigint,
          'added_line', true, 'reason', v_reason));
      END LOOP;
    END IF;

    -- A new price that differs from the booked price needs a reason, up or down. A price put back to the booked price
    -- needs none. The refusal carries no cost (reps and Office never see cost, Mason 2026-10-15).
    SELECT jsonb_agg(jsonb_build_object('line_id', l->'line_id', 'product_id', l->'product_id',
             'product_name', l->'product_name', 'booked_price_cents', l->'booked_price_cents',
             'old_price_cents', l->'old_price_cents', 'new_price_cents', l->'new_price_cents',
             'from_booking', l->'from_booking'))
      INTO v_missing
      FROM jsonb_array_elements(v_lines) AS x(l)
     WHERE (l->>'new_price_cents')::bigint IS DISTINCT FROM (l->>'booked_price_cents')::bigint
       AND l->>'reason' IS NULL;
    IF v_missing IS NOT NULL THEN
      RAISE EXCEPTION USING
        ERRCODE = 'P0001',
        MESSAGE = 'PRICE_CHANGE_REASON_REQUIRED:' || jsonb_build_object('lines', v_missing)::text;
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_lines) AS x(l) WHERE length(l->>'reason') > 500) THEN
      RAISE EXCEPTION USING
        ERRCODE = 'P0001',
        MESSAGE = 'PRICE_CHANGE_REASON_TOO_LONG: keep each price change reason to 500 characters.';
    END IF;

    -- Who, old, new and why: one append-only row per changed line (admin-only read). The impact is the line's billed
    -- cents moved (for an added line, against its earlier price, else its booked price).
    INSERT INTO public.financial_audit_log (
      operation_type, entity_type, entity_id, actor_user_id, actor_role,
      old_values, new_values, total_impact_cents, description
    )
    SELECT 'invoice_updated', 'invoice', v_invoice_id, auth.uid(),
           (SELECT pr.role FROM public.profiles pr WHERE pr.id = auth.uid()),
           jsonb_build_object('invoice_item_id', l->'line_id', 'order_item_id', l->'order_item_id',
             'product_id', l->'product_id', 'unit_price_cents', l->'old_price_cents'),
           jsonb_build_object('kind', 'price_change', 'unit_price_cents', l->'new_price_cents',
             'booked_price_cents', l->'booked_price_cents', 'from_booking', l->'from_booking',
             'quantity', l->'quantity', 'added_line', COALESCE((l->>'added_line')::boolean, false), 'reason', l->'reason'),
           (l->>'impact_cents')::bigint,
           format('Price changed on %s%s: %s to $%s (%s $%s). Reason: %s',
             l->>'product_name',
             CASE WHEN COALESCE((l->>'added_line')::boolean, false) AND l->>'old_price_cents' IS NOT NULL
                  THEN ' (a line added on the invoice)' ELSE '' END,
             CASE WHEN l->>'old_price_cents' IS NULL THEN 'a line added on the invoice'
                  ELSE '$' || to_char((l->>'old_price_cents')::numeric / 100, 'FM999,999,990.00') END,
             to_char((l->>'new_price_cents')::numeric / 100, 'FM999,999,990.00'),
             CASE WHEN (l->>'from_booking')::boolean THEN 'booked at' ELSE 'ordered at' END,
             to_char((l->>'booked_price_cents')::numeric / 100, 'FM999,999,990.00'),
             COALESCE(l->>'reason', CASE WHEN (l->>'from_booking')::boolean
               THEN 'none (back to the booked price)' ELSE 'none (back to the ordered price)' END))
      FROM jsonb_array_elements(v_lines) AS x(l);
  END IF;

  RETURN v_result;
END;
$function$;

-- 2. The rebuild: a repriced order-linked line keeps its order line and kept cost (d8/15).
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
  IF NOT (is_admin() OR is_sales_rep() OR public.is_office()) THEN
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
  -- M8: Office bills chemical sales and charges; a field application invoice is saved by an admin or sales rep.
  IF v_is_field AND public.is_office() THEN
    RAISE EXCEPTION 'OFFICE_FIELD_INVOICE_REFUSED: a field application invoice is saved by an admin or sales rep';
  END IF;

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
  -- makes the below-cost check refuse a note edit. Only a line no larger than it was saved keeps
  -- them, and each saved line is kept once. d8/15 (Mason, 2026-11-22/23; Taha, 2026-12-01): a line
  -- whose price changed keeps them too, so the below-cost check sees the order line and judges a
  -- lower price against the kept cost; a re-save still cannot lower a price without the check.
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
       AND v_qty <= (v_kept_line->>'quantity')::numeric THEN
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
$function$;

-- 3. The below-cost check: an order-linked draft line is judged against its kept cost (d8/15, Q1).
CREATE OR REPLACE FUNCTION public._enforce_below_cost_line()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_operation text := current_setting('app.crx_below_cost_operation', true);
  v_reason text := NULLIF(btrim(current_setting('app.crx_below_cost_reason', true)), '');
  v_actor uuid := auth.uid();
  v_actor_role text;
  v_product_name text;
  v_cost numeric;
  v_cost_cents bigint;
  v_price_cents bigint;
  v_quantity numeric;
  v_entity_type text;
  v_entity_id uuid;
  v_line_id uuid;
  v_product_id uuid;
  v_is_application_fee boolean;
  v_detail jsonb;
  v_grower_share boolean := false;
  v_pending jsonb;
  v_pending_key text;
  v_carried jsonb;
  v_shortfall_cents bigint;
  v_shown text;
  v_kept_cents bigint;
BEGIN
  -- #2617 (Mason, 2026-11-26: "Yes, refuse if changed"): a reason ending in [shown:<32 hex>] was typed for the list
  -- with that fingerprint. The marker is not part of the reason; the lines it covers are checked at commit.
  v_shown := substring(v_reason FROM '\[shown:([0-9a-f]{32})\][[:space:]]*$');
  IF v_shown IS NOT NULL THEN
    v_reason := NULLIF(btrim(regexp_replace(v_reason, '[[:space:]]*\[shown:[0-9a-f]{32}\][[:space:]]*$', '')), '');
  END IF;

  -- Pricing audit fix 1: a noted row keeps its note until it is judged at or above cost (forgotten at that RETURN
  -- below) or noted again (replaced). An exempt write (bookkeeping, a quantity cut, a restore) returns early and keeps
  -- it, so the save still asks. A row whose id changes (save_invoice restoring a kept line's saved id, #13) takes its
  -- note to the new id; an invoice product line's note takes the new quantity and its shortfall. A carried order or
  -- quote line exempted with less quantity keeps its old, larger shortfall: the prompt can only overstate.
  IF TG_OP = 'UPDATE' AND NEW.id IS DISTINCT FROM OLD.id
     AND COALESCE(current_setting('app.crx_below_cost_pending', true), '') <> '' THEN
    v_pending := current_setting('app.crx_below_cost_pending', true)::jsonb;
    v_carried := v_pending -> 'lines' -> (TG_TABLE_NAME || ':' || COALESCE(OLD.id::text, ''));
    IF v_carried IS NOT NULL THEN
      v_pending := v_pending #- ARRAY['lines', TG_TABLE_NAME || ':' || COALESCE(OLD.id::text, '')];
      v_carried := v_carried || jsonb_build_object('line_id', NEW.id);
      -- Nested so NEW's invoice columns are read only on an invoice_items row.
      IF TG_TABLE_NAME = 'invoice_items' THEN
        IF v_carried ->> 'per' = 'unit' THEN
          v_carried := v_carried || jsonb_build_object('quantity', COALESCE(NEW.quantity, 0),
            'line_shortfall_cents', round(((v_carried ->> 'locked_unit_cost_cents')::numeric
              - (v_carried ->> 'unit_price_cents')::numeric) * COALESCE(NEW.quantity, 0))::bigint);
        END IF;
      END IF;
      v_pending := jsonb_set(v_pending, ARRAY['lines', TG_TABLE_NAME || ':' || COALESCE(NEW.id::text, '')], v_carried);
      PERFORM set_config('app.crx_below_cost_pending', v_pending::text, true);
    END IF;
    v_pending := NULL;
    v_carried := NULL;
  END IF;

  -- KI-156 (Mason, 2026-11-15: "Admins and reps"): _save_field_app_invoice_impl_20260714 declares
  -- 'field_app_grower_share' around its $0 "included in grower share" line only. That line is not a
  -- below-cost sale; it is judged at the refusal below. For every other check this context counts as none.
  IF v_operation = 'field_app_grower_share' THEN
    v_grower_share := TG_TABLE_NAME = 'invoice_items' AND TG_OP = 'INSERT';
    v_operation := NULL;
  END IF;

  IF TG_TABLE_NAME = 'order_items' THEN
    -- Delivery completion and cancellation update fulfillment counters on an
    -- already-approved sale. They do not make a new pricing decision. Let
    -- context-free bookkeeping (and exposure-reducing quantity corrections)
    -- proceed, while a product/price change or quantity increase still reaches
    -- the fail-closed approval wall below.
    IF TG_OP = 'UPDATE'
       AND COALESCE(v_operation, '') = ''
       AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
       AND NEW.price_per_unit IS NOT DISTINCT FROM OLD.price_per_unit
       AND COALESCE(NEW.total_units_needed, 0)
           <= COALESCE(OLD.total_units_needed, 0) THEN
      RETURN NEW;
    END IF;
    -- Rush orders intentionally carry zero prices until price_order. They are
    -- not sales decisions yet, so defer the wall to the pricing RPC.
    IF NEW.pricing_pending = true AND NEW.price_per_unit = 0 THEN
      RETURN NEW;
    END IF;
    IF NEW.price_per_unit IS NULL
       OR NEW.price_per_unit::text IN ('NaN', 'Infinity', '-Infinity')
       OR NEW.price_per_unit <> round(NEW.price_per_unit, 2) THEN
      RAISE EXCEPTION 'INVALID_UNIT_PRICE_CENTS';
    END IF;
    v_entity_type := 'order';
    v_entity_id := NEW.order_id;
    v_line_id := NEW.id;
    v_product_id := NEW.product_id;
    v_price_cents := round(NEW.price_per_unit * 100)::bigint;
    v_quantity := NEW.total_units_needed;
    -- A1 (Mason, 2026-11-25: "An edit never re-costs a line, including the edited line. Only a new product line or a
    -- product swap takes today's cost."): an order edit that keeps a line's product keeps the cost the line was booked
    -- at, whatever the caller sent. That kept cost is the line's cost below (stored and judged, Taha 2026-11-30 Q1), so
    -- today's cost is not needed for it. Taha, 2026-12-01 (Q-B): a line with no dollar cost (0) but a valid cents
    -- snapshot keeps the snapshot, unless it is a rush line still waiting for a price (priced at today's cost, Q2).
    -- Any other missing, zero or fractional cost (old data) leaves v_kept_cents NULL: today's cost, as before. A new
    -- line, a swap, a new order, an import and price_order (Q2) take today's cost too.
    -- Desk #2805: a rush line still waiting for a price keeps no cost at all (a $0 pending line can carry a caller-written
    -- cost the stamp below never judged); it takes today's cost when it is priced (Q2).
    IF v_operation = 'update_order_items'
       AND TG_OP = 'UPDATE'
       AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
       AND NOT COALESCE(OLD.pricing_pending, false) THEN
      IF OLD.cost_per_unit > 0
         AND OLD.cost_per_unit < 'Infinity'::numeric
         AND OLD.cost_per_unit = round(OLD.cost_per_unit, 2) THEN
        v_kept_cents := round(OLD.cost_per_unit * 100)::bigint;
      ELSIF COALESCE(OLD.cost_per_unit, 0) = 0
            AND OLD.cost_at_time_cents > 0 THEN
        v_kept_cents := OLD.cost_at_time_cents;
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'invoice_items' THEN
    -- complete_delivery can materialize an invoice line from an already-made
    -- order pricing decision. Permit only an exact, exposure-bounded descendant
    -- of that governed order line; a caller cannot use this hatch to substitute
    -- another Product, price, cost snapshot, or larger quantity. Browser roles
    -- also have no direct INSERT privilege on invoice_items.
    -- save_invoice rebuilds a draft's lines; an order-linked line it writes back
    -- unchanged is the same descendant and is judged the same way (#13), not
    -- against today's product cost. A draft line repriced above its order price
    -- (checked against cost when it was repriced) keeps that higher price: it
    -- is less exposed below cost than the order decision it descends from.
    IF TG_OP = 'INSERT'
       AND COALESCE(v_operation, '') IN ('', 'save_invoice')
       AND NEW.order_item_id IS NOT NULL
       AND EXISTS (
         SELECT 1
         FROM public.order_items oi
         WHERE oi.id = NEW.order_item_id
           AND oi.product_id IS NOT DISTINCT FROM NEW.product_id
           AND (round(oi.price_per_unit * 100)::bigint = NEW.unit_price_cents
                OR (COALESCE(v_operation, '') = 'save_invoice'
                    AND NEW.unit_price_cents > round(oi.price_per_unit * 100)::bigint
                    -- d8/15 (Sol r1): a raise above the order price that is still under the line's cost is judged.
                    AND NEW.unit_price_cents >= COALESCE(NEW.cost_cents, 0)))
           AND round(COALESCE(oi.cost_per_unit, 0) * 100)::bigint = NEW.cost_cents
           AND COALESCE(NEW.quantity, 0) >= 0
           AND COALESCE(NEW.quantity, 0) <= COALESCE(oi.total_units_needed, 0)
       ) THEN
      RETURN NEW;
    END IF;
    -- Partial delivery can reduce a draft invoice line and tote-copy updates
    -- bookkeeping only. Neither increases the approved below-cost exposure.
    -- save_invoice restores a rebuilt line's identity the same way (#13).
    IF TG_OP = 'UPDATE'
       AND COALESCE(v_operation, '') IN ('', 'save_invoice')
       AND NEW.product_id IS NOT NULL
       AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
       AND NEW.order_item_id IS NOT DISTINCT FROM OLD.order_item_id
       AND NEW.unit_price_cents IS NOT DISTINCT FROM OLD.unit_price_cents
       AND NEW.cost_cents IS NOT DISTINCT FROM OLD.cost_cents
       AND COALESCE(NEW.is_application_fee, false)
           IS NOT DISTINCT FROM COALESCE(OLD.is_application_fee, false)
       AND COALESCE(NEW.quantity, 0) <= COALESCE(OLD.quantity, 0) THEN
      RETURN NEW;
    END IF;
    -- d8/15 (Mason, 2026-11-22: "Below-cost still needs an admin"; Taha, 2026-12-01, Q1): an order-linked draft line
    -- that save_invoice writes back as its order line's product is judged against the cost it carries, the line's kept
    -- cost (the rebuild keeps it from the saved line; a caller cannot set it), as an order line is under
    -- update_order_items. That cost is the one stored and logged. Any other invoice line is judged against today's cost,
    -- as before.
    IF v_operation = 'save_invoice' AND NEW.order_item_id IS NOT NULL AND NEW.product_id IS NOT NULL
       AND NEW.cost_cents > 0
       AND EXISTS (SELECT 1 FROM public.order_items oi
                    WHERE oi.id = NEW.order_item_id AND oi.product_id IS NOT DISTINCT FROM NEW.product_id) THEN
      v_kept_cents := NEW.cost_cents;
    END IF;
    v_is_application_fee := COALESCE(NEW.is_application_fee, false);
    IF v_is_application_fee AND NEW.product_id IS NOT NULL THEN
      RAISE EXCEPTION 'APPLICATION_FEE_PRODUCT_INVALID';
    END IF;
    v_entity_type := 'invoice';
    v_entity_id := NEW.invoice_id;
    v_line_id := NEW.id;
    v_product_id := NEW.product_id;
    IF v_product_id IS NULL THEN
      -- A non-product line has no catalog row to lock, but save_invoice lets a
      -- caller supply cost_cents. Zero-cost fees/miscellaneous charges are not
      -- below cost. Positive-cost lines compare their total stored revenue to
      -- total stored cost and use quantity=1 in the approval audit so neither
      -- an application fee nor a null-product misc line can bypass the wall.
      IF COALESCE(NEW.cost_cents, 0) < 0 THEN
        RAISE EXCEPTION 'INVALID_COST';
      END IF;
      IF NEW.quantity IS NULL
         OR NEW.quantity::text IN ('NaN', 'Infinity', '-Infinity')
         OR NEW.quantity <= 0 THEN
        RAISE EXCEPTION 'INVALID_QUANTITY';
      END IF;
      IF COALESCE(NEW.cost_cents, 0) = 0 THEN
        -- Pricing audit fix 1: a zero-cost line is not below cost, so forget any earlier note of this row.
        IF COALESCE(current_setting('app.crx_below_cost_pending', true), '') <> '' THEN
          PERFORM set_config('app.crx_below_cost_pending', (current_setting('app.crx_below_cost_pending', true)::jsonb
            #- ARRAY['lines', TG_TABLE_NAME || ':' || COALESCE(NEW.id::text, '')])::text, true);
        END IF;
        RETURN NEW;
      END IF;
      v_product_name := COALESCE(
        NULLIF(btrim(NEW.description), ''),
        CASE WHEN v_is_application_fee
          THEN 'Application fee'
          ELSE 'Non-product invoice line'
        END
      );
      v_price_cents := COALESCE(
        NEW.extended_cents,
        round(COALESCE(NEW.unit_price_cents, 0) * COALESCE(NEW.quantity, 0))::bigint
      );
      v_cost_cents := CASE
        WHEN v_is_application_fee THEN NEW.cost_cents
        ELSE round(NEW.cost_cents * COALESCE(NEW.quantity, 0))::bigint
      END;
      v_quantity := 1;
    ELSE
      v_price_cents := NEW.unit_price_cents;
      v_quantity := NEW.quantity;
    END IF;
  ELSIF TG_TABLE_NAME = 'quote_items' THEN
    -- save_quote first inserts the client shape and then, in the same
    -- transaction, recomputes every line from the locked Product row. App
    -- roles cannot insert quote_items directly. Defer this private transient
    -- INSERT so the authoritative UPDATE below is the single enforcement and
    -- approval-audit point; any failure there rolls the entire save back.
    IF TG_OP = 'INSERT' AND v_operation = 'save_quote' THEN
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE'
       AND COALESCE(v_operation, '') = ''
       AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
       AND NEW.price_per_unit IS NOT DISTINCT FROM OLD.price_per_unit
       AND COALESCE(NEW.total_units_needed, 0)
           <= COALESCE(OLD.total_units_needed, 0) THEN
      RETURN NEW;
    END IF;
    IF NEW.price_per_unit IS NULL
       OR NEW.price_per_unit::text IN ('NaN', 'Infinity', '-Infinity')
       OR NEW.price_per_unit <> round(NEW.price_per_unit, 2) THEN
      RAISE EXCEPTION 'INVALID_UNIT_PRICE_CENTS';
    END IF;
    v_entity_type := 'quote';
    v_entity_id := NEW.quote_id;
    v_line_id := NEW.id;
    v_product_id := NEW.product_id;
    v_price_cents := round(NEW.price_per_unit * 100)::bigint;
    v_quantity := COALESCE(NEW.total_units_needed, 0);
  ELSE
    RAISE EXCEPTION 'BELOW_COST_TRIGGER_TABLE_INVALID';
  END IF;

  IF v_price_cents < 0 THEN RAISE EXCEPTION 'INVALID_PRICE'; END IF;

  IF v_product_id IS NOT NULL THEN
    -- FOR SHARE prevents products.current_cost from changing between the check
    -- and the line write, while allowing unrelated product rows to proceed.
    SELECT p.product_name, p.current_cost
      INTO v_product_name, v_cost
    FROM public.products p
    WHERE p.id = v_product_id
    FOR SHARE;

    IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCT_NOT_FOUND'; END IF;
    IF v_kept_cents IS NOT NULL THEN
      -- A1: a kept order line keeps its booked cost; today's catalog cost is neither needed nor used. d8/15: so does an
      -- order-linked draft invoice line saved by save_invoice.
      v_cost_cents := v_kept_cents;
    ELSE
      IF v_cost IS NULL
         OR v_cost::text IN ('NaN', 'Infinity', '-Infinity')
         OR v_cost <= 0 THEN
        RAISE EXCEPTION 'COST_BASIS_REQUIRED:%', v_product_id;
      END IF;
      IF v_cost <> round(v_cost, 2) THEN
        RAISE EXCEPTION 'COST_BASIS_CENTS_REQUIRED:%', v_product_id;
      END IF;

      v_cost_cents := round(v_cost * 100)::bigint;
    END IF;
  END IF;

  -- update_order_items previously trusted p_items.cost_per_unit, and
  -- price_order previously reused an older snapshot. Both must write the same
  -- locked current cost used by this guard, including every dependent amount.
  IF TG_TABLE_NAME = 'order_items'
     AND v_operation IN (
       'create_direct_order', 'bulk_import_order',
       'update_order_items', 'price_order'
     ) THEN
    -- A1: for a kept order line v_cost_cents is its kept cost, so both cost columns keep it (and agree).
    NEW.cost_per_unit := v_cost_cents::numeric / 100;
    NEW.cost_at_time_cents := v_cost_cents;
    -- This trigger sorts after trg_order_items_round_money, so it must preserve
    -- that canonical whole-cent invariant after replacing caller/stale cost.
    NEW.total_price := round(NEW.price_per_unit * NEW.total_units_needed, 2);
    NEW.profit := NEW.total_price
                  - round(NEW.cost_per_unit * NEW.total_units_needed, 2);
    NEW.net_margin := CASE
      WHEN NEW.price_per_unit > 0
        THEN round(((NEW.price_per_unit - NEW.cost_per_unit) / NEW.price_per_unit) * 100, 2)
      ELSE 0
    END;
    -- A1 (Taha, 2026-11-30, Q1): a kept line saved back unchanged (same product, same price, no more quantity, its
    -- booked cost kept) is not re-judged, as an order-linked invoice line saved back unchanged is not (#13). Like the
    -- other exempt writes, it keeps any note of this row. A kept line whose price drops or whose quantity rises is
    -- judged against its kept cost; a line whose missing cost was just filled with today's is judged as before.
    IF v_kept_cents IS NOT NULL
       AND NEW.price_per_unit IS NOT DISTINCT FROM OLD.price_per_unit
       AND COALESCE(NEW.total_units_needed, 0) <= COALESCE(OLD.total_units_needed, 0) THEN
      RETURN NEW;
    END IF;
  END IF;

  IF v_price_cents >= v_cost_cents THEN
    -- Pricing audit fix 1: judged at or above cost, so forget any earlier note of this row.
    IF COALESCE(current_setting('app.crx_below_cost_pending', true), '') <> '' THEN
      PERFORM set_config('app.crx_below_cost_pending', (current_setting('app.crx_below_cost_pending', true)::jsonb
        #- ARRAY['lines', TG_TABLE_NAME || ':' || COALESCE(NEW.id::text, '')])::text, true);
    END IF;
    RETURN NEW;
  END IF;

  -- KI-156: the declared $0 grower-share line (no price, no amount, not a fee, not from an order) saves for an
  -- active admin or sales rep. Nested so NEW's invoice columns are read only on an invoice_items row.
  IF v_grower_share THEN
    IF NEW.unit_price_cents = 0
       AND COALESCE(NEW.extended_cents, 0) = 0
       AND NOT COALESCE(NEW.is_application_fee, false)
       AND NEW.order_item_id IS NULL
       AND (public.is_admin() OR public.is_sales_rep()) THEN
      -- #1990 Sol (Mason, 2026-11-20: "Reps if price covers cost"): a sales rep's grower-share chemicals must be
      -- paid for by the per-acre price. The save writes this invoice's per-acre lines (no product, acres set, not a
      -- fee) before any $0 line, so these sums are the whole invoice's by its last $0 line. Earlier $0 lines are
      -- counted from their approval rows whose line still exists (a re-save deletes the old lines). An admin may
      -- save it uncovered, as before. The message never states a cost (cost is admin-only, 2026-10-15).
      -- Mason, 2026-11-21 (#2068 Sol round 3, chose "Add a cushion"): each $0 line's cost is counted as it is
      -- booked (rounded per line, as the invoice records it) plus 51 cents. The save already refuses a line whose
      -- booked cost differs from its exact cost by more than 50 cents (20270129171000), so the per-acre total then
      -- covers the chemicals' exact cost however the lines are split or rounded.
      IF NOT public.is_admin()
         AND (SELECT COALESCE(sum(a.total_shortfall_cents + 51), 0)
                FROM public.below_cost_approvals a
               WHERE a.operation = 'field_app_grower_share'
                 AND a.entity_type = 'invoice'
                 AND a.entity_id = NEW.invoice_id
                 AND EXISTS (SELECT 1 FROM public.invoice_items ii
                              WHERE ii.id = a.line_id AND ii.invoice_id = NEW.invoice_id))
             + round((v_cost_cents - v_price_cents) * v_quantity)::bigint + 51
           > (SELECT COALESCE(sum(ii.extended_cents), 0)
                FROM public.invoice_items ii
               WHERE ii.invoice_id = NEW.invoice_id
                 AND ii.product_id IS NULL
                 AND ii.acres IS NOT NULL
                 AND NOT COALESCE(ii.is_application_fee, false)
                 AND ii.order_item_id IS NULL) THEN
        RAISE EXCEPTION USING
          ERRCODE = 'P0001',
          MESSAGE = 'FIELD_APP_GROWER_SHARE_BELOW_COST: the grower''s per-acre price on this invoice does not cover the cost of the chemicals included in it, with a small allowance for rounding. Raise the per-acre price, bill the chemicals on their own lines, or ask an admin to save this invoice.';
      END IF;
      -- Mason, 2026-11-16 ("Yes, record it"): log who approved this $0 line, in this transaction.
      INSERT INTO public.below_cost_approvals (
        operation, entity_type, entity_id, line_id, product_id, actor_user_id,
        reason, unit_price_cents, locked_unit_cost_cents, quantity,
        total_shortfall_cents
      ) VALUES (
        'field_app_grower_share', v_entity_type, v_entity_id, v_line_id, v_product_id, v_actor,
        'Included in the grower''s per-acre price', v_price_cents, v_cost_cents, v_quantity,
        round((v_cost_cents - v_price_cents) * v_quantity)::bigint
      );
      RETURN NEW;
    END IF;
  END IF;

  -- Cost is admin-only (Mason, 2026-10-15). Look the caller up BEFORE the
  -- refusal detail is built: the detail travels back to the browser in the
  -- error message, so it may carry the locked cost only for an active admin.
  -- Without this, a sales rep could type a one-cent price and read the exact
  -- product cost out of BELOW_COST_ADMIN_REQUIRED.
  SELECT p.role INTO v_actor_role
  FROM public.profiles p
  WHERE p.id = v_actor
    AND p.is_active = true;

  v_detail := jsonb_build_object(
    'operation', v_operation,
    'entity_type', v_entity_type,
    'entity_id', v_entity_id,
    'line_id', v_line_id,
    'product_id', v_product_id,
    'product_name', v_product_name,
    'unit_price_cents', v_price_cents,
    'locked_unit_cost_cents', v_cost_cents
  );
  IF v_actor_role IS DISTINCT FROM 'admin' THEN
    v_detail := v_detail - 'locked_unit_cost_cents';
  END IF;

  -- There are many owner-run RPCs and triggers that can write these shared line
  -- tables. A missing context may proceed above cost, but it can never create a
  -- below-cost sale. Known customer-facing paths declare context through thin
  -- wrappers below; any missed future path fails closed here automatically.
  IF v_operation IS NULL OR v_operation = '' THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'BELOW_COST_CONTEXT_REQUIRED:' || v_detail::text;
  END IF;

  IF v_actor_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'BELOW_COST_ADMIN_REQUIRED:' || v_detail::text;
  END IF;
  -- #2617: a reason with a [shown:] marker notes the line like a missing reason does (plus approved_shown, the reason
  -- and the approver) and logs nothing yet: at commit, _raise_below_cost_reason_list compares the surviving lines with
  -- what the prompt showed and logs their approvals only if they match. A reason without a marker (the screen deployed
  -- before #2617) notes nothing and logs the approval here, as before.
  IF v_reason IS NULL OR v_shown IS NOT NULL THEN
    -- Pricing audit fix 1 (Mason, 2026-11-25): instead of stopping at this first line, note it and
    -- let the save write on. _raise_below_cost_reason_list (a deferred trigger) then refuses the
    -- save ONCE, after the RPC returns, listing every below-cost line it wrote; the whole save rolls
    -- back as before. Only an active admin reaches this branch, so the noted detail may carry cost.
    -- A line written twice in one save is noted once, with its latest values (this note replaces the
    -- earlier one). The shortfall is the approval log's formula; a missing quantity counts as 0.
    v_shortfall_cents := round((v_cost_cents - v_price_cents) * COALESCE(v_quantity, 0))::bigint;
    v_pending := COALESCE(
      NULLIF(current_setting('app.crx_below_cost_pending', true), '')::jsonb,
      '{"seq": 0, "lines": {}}'::jsonb);
    v_pending_key := TG_TABLE_NAME || ':' || COALESCE(v_line_id::text, '');
    v_pending := jsonb_set(v_pending, ARRAY['lines', v_pending_key], v_detail || jsonb_build_object(
      'quantity', COALESCE(v_quantity, 0),
      'line_shortfall_cents', v_shortfall_cents,
      'per', CASE WHEN TG_TABLE_NAME = 'invoice_items' AND v_product_id IS NULL THEN 'line' ELSE 'unit' END,
      'order_item_id', to_jsonb(NEW) -> 'order_item_id',
      'approved_shown', CASE WHEN v_reason IS NULL THEN NULL ELSE v_shown END,
      'approved_reason', left(v_reason, 1000),
      'approved_by', v_actor,
      'seq', (v_pending ->> 'seq')::bigint));
    v_pending := jsonb_set(v_pending, '{seq}', to_jsonb((v_pending ->> 'seq')::bigint + 1));
    PERFORM set_config('app.crx_below_cost_pending', v_pending::text, true);
    -- #2617: a marked approval is logged at commit, for the lines that survive the save, only if they match.
    RETURN NEW;
  END IF;

  INSERT INTO public.below_cost_approvals (
    operation, entity_type, entity_id, line_id, product_id, actor_user_id,
    reason, unit_price_cents, locked_unit_cost_cents, quantity,
    total_shortfall_cents
  ) VALUES (
    v_operation, v_entity_type, v_entity_id, v_line_id, v_product_id, v_actor,
    left(v_reason, 1000), v_price_cents, v_cost_cents, v_quantity,
    round((v_cost_cents - v_price_cents) * v_quantity)::bigint
  );

  RETURN NEW;
END;
$function$;

DO $postflight$
DECLARE
  v_pin record;
BEGIN
  IF (SELECT transaction_id FROM pg_temp.draft_price_reason_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'DRAFT_PRICE_REASON_POSTFLIGHT: apply this file as one transaction';
  END IF;
  FOR v_pin IN
    SELECT * FROM (VALUES
      ('public.save_invoice(jsonb,jsonb,text)', '65942ac995ebae4e029e85cb0a8fe03c'),
      ('public._save_invoice_lineage_unaware_impl_20260827(jsonb,jsonb,text)', '583101c1540c5f4964c4aa0038595f99'),
      ('public._enforce_below_cost_line()', '94913d21a556ff3595ae588c1af4c1b4')
    ) AS t(sig, body_md5)
  LOOP
    IF (SELECT count(*) FROM pg_proc p
         WHERE p.oid = to_regprocedure(v_pin.sig)
           AND md5(replace(p.prosrc, chr(13), '')) = v_pin.body_md5
           AND p.proowner = 'postgres'::regrole AND p.prosecdef
           AND p.provolatile = 'v' AND p.proparallel = 'u' AND NOT p.proisstrict AND NOT p.proleakproof AND NOT p.proretset
           AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]) <> 1 THEN
      RAISE EXCEPTION 'DRAFT_PRICE_REASON_POSTFLIGHT: % is not the body this file installs, or its header changed', v_pin.sig;
    END IF;
    IF (SELECT coalesce(proacl::text, '') FROM pg_proc WHERE oid = to_regprocedure(v_pin.sig))
       IS DISTINCT FROM current_setting('crx.dpr_acl_' || md5(v_pin.sig), true) THEN
      RAISE EXCEPTION 'DRAFT_PRICE_REASON_POSTFLIGHT: the grants of % changed across the replacement', v_pin.sig;
    END IF;
  END LOOP;
  RAISE NOTICE 'DRAFT_PRICE_REASON_POSTFLIGHT_OK';
END
$postflight$;
