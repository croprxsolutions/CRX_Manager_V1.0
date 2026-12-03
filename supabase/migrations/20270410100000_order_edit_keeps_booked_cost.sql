-- 20270410100000: an order edit never re-costs a line (A1).
--
-- WHY (Mason, 2026-11-25, #crx-work, recorded in docs/manual/decision-log.d/2026-11-25-taha-review-a1-edit-keeps-booked-cost.md:
--   "An edit never re-costs a line, including the edited line. Only a new product line or a product swap takes today's
--   cost. The kept cost is enforced on the server"; plan: Vault Plans/2026-11-30 A1 booked cost kept plan.md, Taha's
--   answers 30 Nov). A booking converted to an order books Herbicide at $36.47; today's catalog cost is $41.47. The office
--   changes only another line's quantity and saves: update_order_items writes every line back, and the
--   zz_crx_below_cost_order_items trigger (_enforce_below_cost_line) re-stamped every line with today's cost, so the
--   untouched line became $41.47, its profit fell by $5 a gallon and the pending commission was recomputed on it. The
--   same trigger judged each line's price against today's cost, so a rep's save of an untouched line asked for an admin.
--
-- CHANGE (_enforce_below_cost_line, re-emitted from the 20270315073100 body; only its order_items path under
--   update_order_items changes, in four marked "A1" blocks plus one new variable, v_kept_cents):
--   1. Kept cost: an UPDATE that keeps the line's product keeps its booked cost (OLD.cost_per_unit), whatever the
--      caller sent: cost_per_unit and cost_at_time_cents both take it (so they agree), and total, profit and margin are
--      recomputed on it (whole cents, as before). Today's catalog cost is not read for such a line, so an edit never
--      fails on a product whose catalog cost is unusable. A kept cost that is missing, zero or not whole cents (old
--      data) takes today's cost; but a line with cost_per_unit 0 and a valid cost_at_time_cents keeps that snapshot and
--      sets cost_per_unit from it (Taha, 1 Dec, Q-B), unless it is a rush line still waiting for a price, which takes
--      today's cost when it is priced (Q2). A rush line still waiting for a price never keeps any cost (desk check on #2805). An INSERT (a new line) or a changed product (a swap) takes today's locked
--      cost, as before.
--   2. Judging (Taha, Q1): a kept line is judged against its kept cost. A line saved back unchanged (same product, same
--      price, no more quantity) is not re-judged, the rule order-linked invoice lines got in #13 (20261106140000).
--
-- NOT CHANGED: price_order (rush pricing takes today's cost, Q2), create_direct_order, bulk_import_order, quotes,
--   invoices, bookkeeping writes with no operation (delivery, Cancel Remaining), the approval and refusal shapes, cost
--   shown only to admins, grants, triggers. No backfill of lines already re-costed (Q3).
--
-- PINS: preflight pins the 20270315073100 body (0efb1da15a45b26a0d7f11b879744833), its header and its EXECUTE grantees;
--   postflight pins this body (cc4e268b5f03883056c6918bd94284c8), its header and the unchanged grants. md5 over the CR-stripped
--   source. Preflight also pins the trigger's timing, events and columns, and takes an advisory lock so two applies
--   (or this and its reverse) never interleave. Mason's open #2798 also pins 0efb1da...: if A1 lands first, #2798
--   re-pins to this body.
--
-- ROLLBACK (its own reviewed migration if needed): scripts/smoke/order-edit-keeps-cost-reverse.sql re-emits the
--   20270315073100 body. Proof: node scripts/smoke/prove-order-edit-keeps-cost-real-schema.mjs.

SET LOCAL lock_timeout = '5s';

-- Dropped at the end of its own statement outside a transaction, so the checks below refuse an autocommit apply.
CREATE TEMP TABLE order_edit_keeps_cost_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  -- One replacement of this function at a time: a second apply (or the reverse) waits here, then its pin below sees
  -- the body the first one committed and refuses.
  PERFORM pg_advisory_xact_lock(hashtext('crx:public._enforce_below_cost_line'));
  IF to_regclass('pg_temp.order_edit_keeps_cost_tx') IS NULL
     OR (SELECT transaction_id FROM pg_temp.order_edit_keeps_cost_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'ORDER_EDIT_KEEPS_COST_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname = '_enforce_below_cost_line'
         AND md5(replace(p.prosrc, chr(13), '')) = '0efb1da15a45b26a0d7f11b879744833'
         AND p.pronargs = 0 AND p.proowner = 'postgres'::regrole AND p.prosecdef
         AND p.provolatile = 'v' AND p.proparallel = 'u' AND NOT p.proisstrict AND NOT p.proleakproof
         AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
         AND ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                     FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
             IS NOT DISTINCT FROM ARRAY['postgres', 'service_role']) <> 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = '_enforce_below_cost_line') <> 1 THEN
    RAISE EXCEPTION 'ORDER_EDIT_KEEPS_COST_PREFLIGHT: _enforce_below_cost_line is not the reviewed 20270315073100 body (or A1 is already applied), or its header or grants changed';
  END IF;
  -- BEFORE INSERT OR UPDATE OF product_id, price_per_unit, total_units_needed, FOR EACH ROW, no WHEN, enabled.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
       WHERE t.tgrelid = 'public.order_items'::regclass AND t.tgname = 'zz_crx_below_cost_order_items'
         AND t.tgfoid = 'public._enforce_below_cost_line()'::regprocedure AND t.tgenabled = 'O'
         AND t.tgtype = 23 AND t.tgqual IS NULL
         AND ARRAY(SELECT a.attname::text FROM unnest(t.tgattr::int2[]) k JOIN pg_attribute a
                    ON a.attrelid = t.tgrelid AND a.attnum = k ORDER BY 1)
             = ARRAY['price_per_unit', 'product_id', 'total_units_needed']) THEN
    RAISE EXCEPTION 'ORDER_EDIT_KEEPS_COST_PREFLIGHT: the zz_crx_below_cost_order_items trigger is missing, disabled or not BEFORE INSERT OR UPDATE OF product_id, price_per_unit, total_units_needed FOR EACH ROW';
  END IF;
  PERFORM set_config('crx.oekc_acl', (SELECT coalesce(proacl::text, '') FROM pg_proc
    WHERE oid = 'public._enforce_below_cost_line()'::regprocedure), true);
END
$preflight$;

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
                    AND NEW.unit_price_cents > round(oi.price_per_unit * 100)::bigint))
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
      -- A1: a kept order line keeps its booked cost; today's catalog cost is neither needed nor used.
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
BEGIN
  IF (SELECT transaction_id FROM pg_temp.order_edit_keeps_cost_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'ORDER_EDIT_KEEPS_COST_POSTFLIGHT: apply this file as one transaction';
  END IF;
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.oid = 'public._enforce_below_cost_line()'::regprocedure
         AND md5(replace(p.prosrc, chr(13), '')) = 'cc4e268b5f03883056c6918bd94284c8'
         AND p.proowner = 'postgres'::regrole AND p.prosecdef
         AND p.provolatile = 'v' AND p.proparallel = 'u' AND NOT p.proisstrict AND NOT p.proleakproof AND NOT p.proretset
         AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]) <> 1 THEN
    RAISE EXCEPTION 'ORDER_EDIT_KEEPS_COST_POSTFLIGHT: _enforce_below_cost_line is not the body this file installs, or its header changed';
  END IF;
  IF (SELECT coalesce(proacl::text, '') FROM pg_proc WHERE oid = 'public._enforce_below_cost_line()'::regprocedure)
     IS DISTINCT FROM current_setting('crx.oekc_acl', true) THEN
    RAISE EXCEPTION 'ORDER_EDIT_KEEPS_COST_POSTFLIGHT: the grants changed across the replacement';
  END IF;
  RAISE NOTICE 'ORDER_EDIT_KEEPS_COST_POSTFLIGHT_OK';
END
$postflight$;
