-- Undo of 20270503010000_field_job_invoices.sql. One transaction. Only while no field job has been billed with it.
--
-- Puts back the two functions it replaced (from 20270501100000 and 20270502230000) and the below-cost operation list, and
-- takes away its own functions, triggers, table and start-date setting. It takes its own row out of the migration ledger,
-- so the migration can be applied again. No invoice, price, split or stock row is touched.
--
-- Once a job has been billed, do not undo: the billing records are the only copy of what was billed. Pause instead:
--   REVOKE EXECUTE ON FUNCTION public.invoice_field_job(uuid,text,text,text) FROM authenticated;
-- No new set is made then; an existing unposted one can still be sent back or posted. GRANT it again to resume.
--
-- Newest first: it refuses while any later migration is in the ledger. Run it before field-billing-before-invoices-reverse.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

DO $reverse_preflight$
DECLARE v_names text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = '20270503010000_field_job_invoices') THEN
    RAISE EXCEPTION 'FIELD_INVOICES_REVERSE: 20270503010000 is not in the ledger, so what came later is unknown';
  END IF;
  -- Anything later may count on what this file takes back. A row's version is its stamp, or on production the time it was applied.
  SELECT string_agg(l.name, ', ' ORDER BY l.version) INTO v_names
    FROM supabase_migrations.schema_migrations l, supabase_migrations.schema_migrations me
   WHERE me.name = '20270503010000_field_job_invoices' AND (l.version > me.version OR (l.name ~ '^[0-9]{14}_' AND l.name > me.name));
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_INVOICES_REVERSE: later migrations are applied: %. Undo them first, newest first.', v_names;
  END IF;
  -- A body changed outside a migration would be lost.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public._field_job_billings_final()', 'dd700d277dad70e886d6673cf3e5e6ec'),
      ('public._field_billing_start_date_guard()', 'fbf4cd1ac0d9bbccc5e6b77f92f29454'),
      ('public._field_billing_start_date()', '0e8f86c937f6731b4ba573c385d4572d'),
      ('public._field_job_line_amounts(numeric,bigint,boolean)', '8574f6798c82bd40236276179e7de3c5'),
      ('public._field_job_bill_basis(uuid)', 'adcba3e4694aa7b50dc721053e33fd43'),
      ('public._field_job_invoice_as_written(uuid)', '3a7ed1d6d1341b407d48674089b3f67d'),
      ('public._field_job_as_billed(uuid,jsonb)', '5b4e075a69405fa4f63bd0e514be97a6'),
      ('public._field_job_usage_changed(uuid)', 'dee7f50ad11f0f55386f2058dd05ecd9'),
      ('public._field_job_live_invoices(uuid)', '5ffacfd92594576038cdf72fb0f5031e'),
      ('public._field_job_set_state(uuid[])', '918a2c292931a8f08222a38cb68f0474'),
      ('public._field_job_return_blocker(uuid,uuid[],uuid)', '64593492f23bbdf7ab04a210e333e77d'),
      ('public._field_job_billing_gate(uuid)', 'c44c164338eb4d2beef0a1e0717ecd8d'),
      ('public._field_job_billing_result(uuid)', '22a035a4354de5da81cd06c4556467f8'),
      ('public._field_job_billing_key_used(text)', 'a05b83a8334ae415e1f5491d12cc3c34'),
      ('public._field_job_record_keeps_invoice()', '3e691ba35aa56b22907d23f812521593'),
      ('public._enforce_below_cost_line()', 'd116472a528392a0a025b7acb5913a52'),
      ('public.invoice_field_job(uuid,text,text,text)', 'eaac833d71f3c08ad7dec647375e8912'),
      ('public.return_field_job_invoices(uuid,uuid,text,text,text)', 'a152b363618baed54409f1ab1523f4c6'),
      ('public.get_field_job_invoices(uuid)', '86fb0df58287d59c250b7c63c57644d0'),
      ('public.set_field_billing_start_date(date,text)', '7f1b094f7b4277d74c7fbd63f5a342e5')
    ) AS pin(sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_INVOICES_REVERSE: a function is not the body 20270503010000 wrote: %. Find out what changed it first.', v_names;
  END IF;
  -- A bill being made at this moment has either saved its row, and stops the undo, or waits here and then fails whole.
  LOCK TABLE public.field_job_billings IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.field_job_billings) THEN
    RAISE EXCEPTION 'FIELD_INVOICES_REVERSE: jobs have been billed here; pause instead (this file''s header says how)';
  END IF;
END
$reverse_preflight$;

DROP TRIGGER field_job_record_keeps_invoice ON public.application_records;
DROP TRIGGER field_billing_start_date_guard ON public.app_settings;
DELETE FROM public.app_settings WHERE setting_key = 'field_billing_start_date';

-- From 20270501100000.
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
  v_no_cost boolean := false;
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
  -- No-cost items (Mason 2026-12-21, M1-M5): a marked product's line is sold at exactly $0 (until commission
  -- excludes these lines, so it can never earn commission) and always records a $0 cost, on every write this
  -- trigger sees (its column list), including the exempt and early-return paths below. The cost read under
  -- FOR SHARE further down re-checks the price, so a line racing the mark cannot slip through. Nested per table
  -- so NEW's columns are read only on the table that has them.
  IF (to_jsonb(NEW) ->> 'product_id') IS NOT NULL
     AND public._is_no_cost_item((to_jsonb(NEW) ->> 'product_id')::uuid) THEN
    IF TG_TABLE_NAME = 'quote_items' THEN
      IF COALESCE(NEW.price_per_unit, 0) <> 0 OR COALESCE(NEW.price_override, 0) <> 0
         OR COALESCE(NEW.price_per_acre, 0) <> 0 OR COALESCE(NEW.total_price, 0) <> 0 THEN
        RAISE EXCEPTION 'PRICE_FIXED_AT_ZERO:%', NEW.product_id USING ERRCODE = 'P0001';
      END IF;
      IF NEW.cost_at_quote_cents IS DISTINCT FROM 0 THEN
        RAISE EXCEPTION 'COST_BASIS_REQUIRED:%', NEW.product_id;
      END IF;
      NEW.current_cost := 0;
      NEW.profit := 0;
      NEW.net_margin := 0;
    ELSIF TG_TABLE_NAME = 'order_items' THEN
      IF COALESCE(NEW.price_per_unit, 0) <> 0 OR COALESCE(NEW.total_price, 0) <> 0 THEN
        RAISE EXCEPTION 'PRICE_FIXED_AT_ZERO:%', NEW.product_id USING ERRCODE = 'P0001';
      END IF;
      NEW.cost_per_unit := 0;
      NEW.cost_at_time_cents := 0;
      NEW.profit := 0;
      NEW.net_margin := 0;
    ELSIF TG_TABLE_NAME = 'invoice_items' THEN
      IF COALESCE(NEW.unit_price_cents, 0) <> 0 OR COALESCE(NEW.extended_cents, 0) <> 0 THEN
        RAISE EXCEPTION 'PRICE_FIXED_AT_ZERO:%', NEW.product_id USING ERRCODE = 'P0001';
      END IF;
      NEW.cost_cents := 0;
    END IF;
  END IF;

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
                    -- Final Sol HIGH 1: the line's cost here is the larger of its own and its order line's cents
                    -- snapshot, so an old $0 dollar cost cannot let a price under the real cost through.
                    AND NEW.unit_price_cents >= GREATEST(COALESCE(NEW.cost_cents, 0), COALESCE(oi.cost_at_time_cents, 0))))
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
    -- Final Sol HIGH 1: that cost is the larger of the line's own and its order line's cents snapshot, so an old $0
    -- dollar cost is judged against the real cost; with neither above zero, today's cost as before.
    IF v_operation = 'save_invoice' AND NEW.order_item_id IS NOT NULL AND NEW.product_id IS NOT NULL THEN
      SELECT NULLIF(GREATEST(COALESCE(NEW.cost_cents, 0), COALESCE(oi.cost_at_time_cents, 0)), 0)
        INTO v_kept_cents
        FROM public.order_items oi
       WHERE oi.id = NEW.order_item_id AND oi.product_id IS NOT DISTINCT FROM NEW.product_id;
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
    SELECT p.product_name, p.current_cost, p.no_cost_item
      INTO v_product_name, v_cost, v_no_cost
    FROM public.products p
    WHERE p.id = v_product_id
    FOR SHARE;

    IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCT_NOT_FOUND'; END IF;
    -- Re-checked under the lock: a line that raced the mark past the unlocked read above is still held to $0.
    IF v_no_cost AND v_price_cents <> 0 THEN
      RAISE EXCEPTION 'PRICE_FIXED_AT_ZERO:%', v_product_id USING ERRCODE = 'P0001';
    END IF;
    IF v_kept_cents IS NOT NULL THEN
      -- A1: a kept order line keeps its booked cost; today's catalog cost is neither needed nor used. d8/15: so does an
      -- order-linked draft invoice line saved by save_invoice.
      v_cost_cents := v_kept_cents;
    ELSE
      IF v_cost IS NULL
         OR v_cost::text IN ('NaN', 'Infinity', '-Infinity')
         OR v_cost < 0
         OR (v_cost = 0 AND NOT v_no_cost) THEN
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

ALTER TABLE public.below_cost_approvals DROP CONSTRAINT below_cost_approvals_operation_check;
ALTER TABLE public.below_cost_approvals ADD CONSTRAINT below_cost_approvals_operation_check CHECK (operation IN (
  'create_direct_order','create_rush_order','bulk_import_order','update_order_items','price_order','save_invoice','save_quote',
  'convert_quote_to_order','draw_down_quote','restore_quote_version','duplicate_quote','create_invoice_from_blend_ticket',
  'field_app_grower_share'));

-- From 20270502230000.
CREATE OR REPLACE FUNCTION public._field_job_bill_basis(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH j AS (SELECT * FROM public.jobs WHERE id = p_job_id
  ), svc AS MATERIALIZED (SELECT * FROM public._field_job_service_rate(p_job_id)
  ), passes AS MATERIALIZED (
    SELECT f.id AS record_field_id, f.applied_acres AS acres,
           COALESCE((SELECT sum(s.applied_acres) FROM public.job_applied_record_segments s WHERE s.record_field_id = f.id AND s.applied_acres > 0), 0) AS tank_acres
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
  ), segs AS MATERIALIZED (
    SELECT s.record_field_id, s.load_id, s.applied_acres AS acres FROM public.job_applied_record_segments s
     WHERE s.applied_acres > 0 AND s.record_field_id IN (SELECT p.record_field_id FROM passes p)
  ), tank_acres AS (
    -- Every job's kept acres on each of this job's tanks, as 2.5 counts them.
    SELECT s.load_id, sum(s.applied_acres) AS acres
      FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id = s.record_field_id
      JOIN public.job_applied_records r ON r.id = f.application_record_id
     WHERE r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres > 0 AND s.load_id IN (SELECT g.load_id FROM segs g)
     GROUP BY s.load_id
  ), u AS (
    SELECT l.product_id, l.customer_supplied AS cs, l.product_name, l.unit,
           CASE WHEN l.customer_supplied THEN sp.quantity ELSE l.billable END AS qty,
           CASE WHEN l.customer_supplied THEN sp.billed_as
                WHEN NOT l.flagged THEN 'planned' WHEN l.billable IS NOT NULL THEN l.decision_choice END AS billed_as,
           CASE WHEN l.customer_supplied THEN 0 ELSE pr.price_cents END AS price,
           CASE WHEN l.customer_supplied THEN 'customer_supplied' ELSE pr.source END AS price_source,
           CASE WHEN NOT l.customer_supplied THEN pr.cost_cents END AS cost,
           COALESCE(pr.source = 'job' AND pr.pick_id IS NULL, false) AS unsaved, COALESCE(pr.no_cost, false) AS no_cost
      FROM public._field_job_usage_lines(p_job_id) l
      LEFT JOIN public._field_job_prices(p_job_id) pr ON pr.product_id = l.product_id AND NOT l.customer_supplied
      LEFT JOIN public._field_job_supplied_amounts(p_job_id) sp ON sp.product_id = l.product_id AND l.customer_supplied
  ), lines AS (
    -- A customer-supplied amount too small to print shows 0.0001, never nothing (R7).
    -- An amount or quantity too large to be real is left blank: the job is then not complete and is never billed.
    SELECT 'product' AS kind, u.*, CASE WHEN u.qty * u.price < 1e15 THEN round(round(u.qty, 8) * u.price)::bigint END AS cents,
           CASE WHEN u.qty < 1e11 THEN GREATEST(CASE WHEN u.cs THEN 1 ELSE 0 END, round(round(u.qty, 8) * 10000))::bigint END AS units
      FROM u WHERE u.qty IS NULL OR u.qty > 0
    UNION ALL
    SELECT 'service', NULL, false, svc.service_name, 'ac', svc.acres, 'sprayed', svc.rate_cents, svc.source,
           (SELECT NULLIF(s.cost_per_acre_cents, 0)::bigint FROM public.application_services s WHERE s.id = svc.service_id), false, false,
           CASE WHEN svc.acres * svc.rate_cents < 1e15 THEN round(svc.acres * svc.rate_cents)::bigint END, round(svc.acres * 10000)::bigint
      FROM svc WHERE svc.billed AND svc.acres > 0
  )
  SELECT jsonb_build_object('customer_id', j.customer_id,
    'lines', COALESCE((SELECT jsonb_agg(to_jsonb(l)) FROM lines l), '[]'::jsonb),
    'passes', COALESCE((SELECT jsonb_agg(to_jsonb(p)) FROM passes p), '[]'::jsonb),
    'segs', COALESCE((SELECT jsonb_agg(to_jsonb(g)) FROM segs g), '[]'::jsonb),
    'tank_acres', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM tank_acres t), '[]'::jsonb),
    'used', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public._field_job_tank_used(ARRAY(SELECT DISTINCT g.load_id FROM segs g)) t), '[]'::jsonb),
    'pay', COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM public._field_job_payer_options(p_job_id) o), '[]'::jsonb))
    FROM j
$function$;
REVOKE ALL ON FUNCTION public._field_job_bill_basis(uuid) FROM PUBLIC, anon, authenticated, service_role;

DROP FUNCTION public.invoice_field_job(uuid,text,text,text);
DROP FUNCTION public.return_field_job_invoices(uuid,uuid,text,text,text);
DROP FUNCTION public.get_field_job_invoices(uuid);
DROP FUNCTION public.set_field_billing_start_date(date,text);
DROP FUNCTION public._field_job_return_blocker(uuid,uuid[],uuid);
DROP FUNCTION public._field_job_live_invoices(uuid);
DROP FUNCTION public._field_job_usage_changed(uuid);
DROP FUNCTION public._field_job_as_billed(uuid,jsonb);
DROP FUNCTION public._field_job_invoice_as_written(uuid);
DROP FUNCTION public._field_job_set_state(uuid[]);
DROP FUNCTION public._field_job_billing_gate(uuid);
DROP FUNCTION public._field_job_billing_result(uuid);
DROP FUNCTION public._field_job_billing_key_used(text);
DROP FUNCTION public._field_job_record_keeps_invoice();
DROP FUNCTION public._field_billing_start_date_guard();
DROP FUNCTION public._field_billing_start_date();
DROP FUNCTION public._field_job_line_amounts(numeric,bigint,boolean);
DROP TABLE public.field_job_billings;
DROP FUNCTION public._field_job_billings_final();

DELETE FROM supabase_migrations.schema_migrations WHERE name = '20270503010000_field_job_invoices';
COMMIT;
