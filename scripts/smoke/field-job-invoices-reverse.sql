-- Undo of 20270505090000_field_job_invoices.sql. One transaction. Only while no field job has been billed with it.
--
-- Puts back the eight functions it replaced, the below-cost operation list and the activity feed's insert rule, and takes away
-- its own functions, triggers, table and start-date setting, with that action's saved retry answers. It takes its own row out of the migration ledger,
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
DECLARE v_names text; v_mine constant text[] := ARRAY[
    ['public._field_job_billings_final()', 'dd700d277dad70e886d6673cf3e5e6ec'],
    ['public._field_billing_start_date_guard()', '8bc76ea003daacb3fd8c9f1ca1ed3f2a'],
    ['public._field_billing_start_date()', '0e8f86c937f6731b4ba573c385d4572d'],
    ['public._field_job_line_amounts(uuid,uuid,boolean,text,text,numeric,bigint)', '43db64b6a2cbe56a85d071611320fa6f'],
    ['public._field_job_printed_rate(uuid,uuid,boolean,text)', '033cd190229150f16fb9839993a83bf8'],
    ['public._field_job_invoice_payer_lines()', 'ca4bac18309312eb0d9da86f3e265328'],
    ['public._field_job_bill_basis(uuid)', '73d6a3f5489db71f52cffc0360aede30'],
    ['public._field_job_line_says(jsonb)', '8c7ed05bf97e97303ef6147f94b72643'],
    ['public._field_job_invoice_as_written(uuid)', '468183d93c14150ec14dfb05ef6da3b9'],
    ['public._field_job_as_billed(uuid,jsonb)', '05445e1de49f2f52901c30d1a8a6eab2'],
    ['public._field_job_usage_changed(uuid)', '3e07e9e59e5d041c261995d5f4e6ecda'],
    ['public._field_job_live_invoices(uuid)', '5ffacfd92594576038cdf72fb0f5031e'],
    ['public._field_job_set_state(uuid[])', '918a2c292931a8f08222a38cb68f0474'],
    ['public._field_job_return_blocker(uuid,uuid[],uuid)', '0b9a923c1f3896814041d908d0c26e5a'],
    ['public._field_job_billing_gate(uuid)', 'c44c164338eb4d2beef0a1e0717ecd8d'],
    ['public._field_job_billing_result(uuid)', 'f93e5e6aa5eea44b3abdee55d89a730b'],
    ['public._field_job_not_billed(uuid)', 'a5e6d2a13f0bdf4f465ebf02fab8b2c9'],
    ['public._field_job_post_blocker(uuid[],uuid)', '5fd3c35e7c97d22d9dd3e0fda8db7092'],
    ['public._field_job_billing_key_used(text)', 'a05b83a8334ae415e1f5491d12cc3c34'],
    ['public._field_job_billed_fields(jsonb,jsonb,jsonb)', '0f144970d491f02aeca9c2b383a17e7e'],
    ['public._field_job_record_keeps_invoice()', '5110447bdfd7e9a7b0eb6cfd62b44e17'],
    ['public._enforce_below_cost_line()', 'd116472a528392a0a025b7acb5913a52'],
    ['public.invoice_field_job(uuid,text,text,text)', '30a4a2854805706369177a6359362f0c'],
    ['public.return_field_job_invoices(uuid,uuid,text,text,text)', '6439295db4f19ea34e4eaea5c0d2d321'],
    ['public.get_field_job_invoices(uuid)', '09f8cccf2223955deca191904bd7e311'],
    ['public.set_field_billing_start_date(date,timestamptz,text)', '4ac239a8809709184f6e286f3277e1af'],
    ['public._field_job_billing_answer(uuid)', '0320d9b041fc35c02ed368b725d16503'],
    ['public.preview_field_job_invoices(uuid)', '0776ca7c23aa5067dd50371a3aabcb59'],
    ['public._save_invoice_lineage_unaware_impl_20260827(jsonb,jsonb,text)', '1f32347a680f18333653e93696a544c1'],
    ['public._transfer_invoice_to_job_replay_impl_20261015(uuid,uuid,text)', '5416f0c4177b5ecd4ff06a499af745fb'],
    ['public._refuse_field_job_invoice_side_save(uuid[],text)', '05bd986c8b7fcfe54c4b2d398e3c9d12'],
    ['public._update_field_app_invoice_billing_replay_impl_20261015(uuid[],text,text,text,date,text,text,jsonb,uuid,text,jsonb)', 'fa33ce3f50a79f62beca4cc35c45d24a'],
    ['public._update_field_app_applied_info_replay_impl_20261015(uuid[],text,text,text,uuid,text,numeric,numeric,text,numeric,time,text,numeric,numeric,text,numeric,time,text,boolean,boolean,numeric,boolean)', '9e0ab3b2055c83a1cf5884398188de6c']];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = '20270505090000_field_job_invoices') THEN
    RAISE EXCEPTION 'FIELD_INVOICES_REVERSE: 20270505090000 is not in the ledger, so what came later is unknown';
  END IF;
  -- Anything later may count on what this file takes back. A row's version is its stamp, or on production the time it was applied.
  SELECT string_agg(COALESCE(l.name, 'version ' || l.version), ', ' ORDER BY l.version) INTO v_names
    FROM supabase_migrations.schema_migrations l, supabase_migrations.schema_migrations me
   WHERE me.name = '20270505090000_field_job_invoices' AND (l.version > me.version OR (l.name ~ '^[0-9]{14}_' AND l.name > me.name));
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_INVOICES_REVERSE: later migrations are applied: %. Undo them first, newest first.', v_names;
  END IF;
  -- A body changed outside a migration would be lost.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (SELECT v_mine[n][1] AS sig, v_mine[n][2] AS body_md5 FROM generate_subscripts(v_mine, 1) n) pin
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_INVOICES_REVERSE: a function is not the body 20270505090000 wrote: %. Find out what changed it first.', v_names;
  END IF;
  -- A function put in by hand, so not in the ledger, that uses one of those dropped below would stop working.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_names FROM pg_proc p
   WHERE p.prosrc || ' ' || COALESCE(pg_get_function_sqlbody(p.oid), '') ~ '\m(_field_job_billings_final|_field_billing_start_date_guard|_field_billing_start_date|_field_job_line_amounts|_field_job_printed_rate|_field_job_invoice_payer_lines|_field_job_line_says|_field_job_invoice_as_written|_field_job_as_billed|_field_job_usage_changed|_field_job_live_invoices|_field_job_set_state|_field_job_return_blocker|_field_job_billing_gate|_field_job_billing_result|_field_job_not_billed|_field_job_post_blocker|_field_job_billing_key_used|_field_job_billed_fields|_field_job_record_keeps_invoice|invoice_field_job|return_field_job_invoices|get_field_job_invoices|set_field_billing_start_date|_refuse_field_job_invoice_side_save)\M'
     AND NOT EXISTS (SELECT 1 FROM generate_subscripts(v_mine, 1) n WHERE to_regprocedure(v_mine[n][1]) = p.oid);
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_INVOICES_REVERSE: other functions use what this takes away: %. Take them out first.', v_names;
  END IF;
  -- Its triggers too: each still on, and as written.
  SELECT string_agg(pin.name, ', ' ORDER BY pin.name) INTO v_names
    FROM (VALUES
      ('a0_field_job_invoice_payer_lines', 'public.invoice_shares', 'CREATE TRIGGER a0_field_job_invoice_payer_lines BEFORE INSERT OR DELETE OR UPDATE ON invoice_shares FOR EACH ROW WHEN (CURRENT_USER = ANY (ARRAY[''anon''::name, ''authenticated''::name, ''service_role''::name])) EXECUTE FUNCTION _field_job_invoice_payer_lines()'),
      ('field_billing_start_date_guard', 'public.app_settings', 'CREATE TRIGGER field_billing_start_date_guard BEFORE INSERT OR DELETE OR UPDATE ON app_settings FOR EACH ROW EXECUTE FUNCTION _field_billing_start_date_guard()'),
      ('field_job_billings_final', 'public.field_job_billings', 'CREATE TRIGGER field_job_billings_final BEFORE DELETE OR UPDATE ON field_job_billings FOR EACH ROW EXECUTE FUNCTION _field_job_billings_final()'),
      ('field_job_record_keeps_invoice', 'public.application_records', 'CREATE TRIGGER field_job_record_keeps_invoice BEFORE INSERT ON application_records FOR EACH ROW WHEN (new.source_type = ''job''::text AND new.job_applied_record_id IS NOT NULL AND new.invoice_id IS NULL) EXECUTE FUNCTION _field_job_record_keeps_invoice()'),
      ('set_field_job_billings_updated_at', 'public.field_job_billings', 'CREATE TRIGGER set_field_job_billings_updated_at BEFORE UPDATE ON field_job_billings FOR EACH ROW EXECUTE FUNCTION update_updated_at()')
    ) pin(name, tab, def)
   WHERE (SELECT t.tgenabled::text || ' ' || pg_get_triggerdef(t.oid, true) FROM pg_trigger t WHERE t.tgrelid = to_regclass(pin.tab) AND t.tgname = pin.name) IS DISTINCT FROM 'O ' || pin.def;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_INVOICES_REVERSE: a trigger is not what 20270505090000 wrote: %. Find out what changed it first.', v_names;
  END IF;
  -- The billing table goes, and any trigger on it with it: only this migration's own may be there.
  SELECT string_agg(t.tgname, ', ' ORDER BY t.tgname) INTO v_names FROM pg_trigger t
   WHERE t.tgrelid = 'public.field_job_billings'::regclass AND NOT t.tgisinternal AND t.tgname NOT IN ('field_job_billings_final', 'set_field_job_billings_updated_at');
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_INVOICES_REVERSE: field_job_billings has a trigger 20270505090000 did not make: %. Take it out first.', v_names;
  END IF;
  -- A change to the feed's insert rule or the below-cost list, would be lost too: both are written again below.
  IF (SELECT string_agg(polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text || ' ' || COALESCE(pg_get_expr(polwithcheck, polrelid), 'no check'), ';') FROM pg_policy
       WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a','*'))
     IS DISTINCT FROM 'activity_insert a {authenticated} ((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) '
       || 'AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text) '
       || 'AND (event_type <> ALL (ARRAY[''job_assigned''::text, ''job_location_dispatched''::text, ''job_location_undispatched''::text])) '
       || 'AND (regexp_replace(lower(event_type), ''[^a-z]''::text, ''''::text, ''g''::text) <> ALL (ARRAY[''fieldappsplitdraftcancelled''::text, ''fieldbillingstartdateset''::text, ''jobinvoicessentback''::text])))' THEN
    RAISE EXCEPTION 'FIELD_INVOICES_REVERSE: the activity feed''s insert rule was changed since. Find out what changed it first.';
  END IF;
  -- Which of the two rules to put back is in the note the migration left on the policy. Without it, nothing is guessed.
  IF (SELECT obj_description(oid, 'pg_policy') FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert')
       IN ('field_job_invoices replaced the rule of 20270430110100', 'field_job_invoices replaced the rule of 20270502120000') IS NOT TRUE THEN
    RAISE EXCEPTION 'FIELD_INVOICES_REVERSE: the note on the activity feed''s insert rule, which says which rule to put back, is gone or changed. Find out what changed it first.';
  END IF;
  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
       WHERE c.conrelid = 'public.below_cost_approvals'::regclass AND c.conname = 'below_cost_approvals_operation_check')
     IS DISTINCT FROM 'CHECK ((operation = ANY (ARRAY[''create_direct_order''::text, ''create_rush_order''::text, ''bulk_import_order''::text, '
       || '''update_order_items''::text, ''price_order''::text, ''save_invoice''::text, ''save_quote''::text, ''convert_quote_to_order''::text, '
       || '''draw_down_quote''::text, ''restore_quote_version''::text, ''duplicate_quote''::text, ''create_invoice_from_blend_ticket''::text, '
       || '''field_app_grower_share''::text, ''invoice_field_job''::text])))' THEN
    RAISE EXCEPTION 'FIELD_INVOICES_REVERSE: the below-cost operation list was changed since. Find out what changed it first.';
  END IF;
  -- A bill being made at this moment has either saved its row, and stops the undo, or waits here and then fails whole.
  LOCK TABLE public.field_job_billings IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.field_job_billings) THEN
    RAISE EXCEPTION 'FIELD_INVOICES_REVERSE: jobs have been billed here; pause instead (this file''s header says how)';
  END IF;
END
$reverse_preflight$;

DROP TRIGGER a0_field_job_invoice_payer_lines ON public.invoice_shares;
DROP TRIGGER field_job_record_keeps_invoice ON public.application_records;
DROP TRIGGER field_billing_start_date_guard ON public.app_settings;
DELETE FROM public.app_settings WHERE setting_key = 'field_billing_start_date';
-- A retry after the migration is applied again must not be told that a date from before this is set.
DELETE FROM public.idempotency_keys WHERE operation = 'set_field_billing_start_date';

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

-- From 20270505030000.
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
    -- An amount too large to be real, or a quantity an invoice line cannot hold (8 digits), is left blank: the job is then not complete and is never billed.
    SELECT 'product' AS kind, u.*, CASE WHEN u.qty * u.price < 1e15 AND round(u.qty, 4) < 1e8 THEN round(round(u.qty * u.price, 6))::bigint END AS cents,
           CASE WHEN round(u.qty, 4) < 1e8 THEN GREATEST(CASE WHEN u.cs THEN 1 ELSE 0 END, round(round(u.qty, 8) * 10000))::bigint END AS units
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
CREATE OR REPLACE FUNCTION public._field_job_billing_answer(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_job public.jobs%ROWTYPE; v_basis jsonb; v_calc jsonb; v_answer jsonb; v_reasons jsonb; v_behind jsonb;
BEGIN
  SELECT * INTO v_job FROM public.jobs WHERE id = p_job_id;
  v_basis := public._field_job_bill_basis(p_job_id);
  v_calc := public._field_job_split_bill(v_basis);
  v_reasons := public._field_job_total_reasons(public._field_job_open_questions(p_job_id), v_calc);

  SELECT v_calc || jsonb_build_object(
    'job_id', v_job.id, 'job_number', v_job.job_number, 'status', v_job.status, 'job_customer_id', v_job.customer_id,
    'first_spray_day', public._field_job_first_spray_day(p_job_id),
    'ready', v_reasons = '[]'::jsonb, 'reasons', v_reasons,
    'prices', COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id', pr.product_id, 'product_name', p.product_name,
        'status', pr.status, 'price_cents', pr.price_cents, 'source', pr.source, 'source_quote_number', pr.source_quote_number,
        'pick_why', to_jsonb(pr.pick_why), 'price_day', pr.price_day, 'unit', pr.stock_unit,
        'pick', CASE WHEN pr.pick_id IS NOT NULL THEN jsonb_build_object('id', pr.pick_id, 'reason', pr.pick_reason, 'by', pr.picked_by,
            'by_name', (SELECT f.full_name FROM public.profiles f WHERE f.id = pr.picked_by), 'at', pr.picked_at) END,
        'pick_lapsed', pr.pick_lapsed,
        'options', COALESCE((SELECT jsonb_agg(jsonb_build_object('source', o.source, 'quote_id', o.quote_id, 'quote_number', o.quote_number,
              'quote_was_sent', o.quote_was_sent, 'listed_cents', o.listed_cents, 'listed_unit', o.listed_unit, 'price_cents', o.price_cents)
              ORDER BY o.source, o.quote_number, o.listed_cents, o.listed_unit)
            FROM public._field_job_price_options(p_job_id) o WHERE o.product_id = pr.product_id), '[]'::jsonb))
        ORDER BY p.product_name, pr.product_id)
      FROM public._field_job_prices(p_job_id) pr JOIN public.products p ON p.id = pr.product_id), '[]'::jsonb),
    'service', (SELECT jsonb_build_object('service_id', s.service_id, 'name', s.service_name, 'billed', s.billed, 'acres', s.acres,
        'stored_rate_cents', s.stored_cents, 'rate_cents', s.rate_cents, 'source', s.source,
        'pick', CASE WHEN s.pick_id IS NOT NULL THEN jsonb_build_object('id', s.pick_id, 'reason', s.pick_reason, 'by', s.picked_by,
            'by_name', (SELECT f.full_name FROM public.profiles f WHERE f.id = s.picked_by), 'at', s.picked_at) END,
        'pick_lapsed', s.pick_lapsed) FROM public._field_job_service_rate(p_job_id) s WHERE s.service_id IS NOT NULL),
    -- Fields whose saved job split differs from Field Setup, with each payer's dollars both ways, and any split pick, in use or lapsed.
    'splits', COALESCE((SELECT jsonb_agg(jsonb_build_object('field_id', k.field_id, 'field_name', fl.field_name,
        'using', CASE WHEN k.picked THEN 'job_split' ELSE 'field_setup' END, 'differs', k.differs,
        'can_use_job_split', k.usable AND k.differs AND v_job.status = 'completed' AND v_job.invoice_id IS NULL,
        'pick', CASE WHEN k.pick_id IS NOT NULL THEN jsonb_build_object('id', k.pick_id, 'reason', k.pick_reason, 'by', k.picked_by,
            'by_name', (SELECT f.full_name FROM public.profiles f WHERE f.id = k.picked_by), 'at', k.picked_at) END,
        'pick_lapsed', k.pick_lapsed,
        'job_split', COALESCE((SELECT jsonb_agg(jsonb_build_object('customer_id', s.customer_id, 'name', c.farm_name, 'percent', s.split_pct)
              ORDER BY c.farm_name, s.customer_id) FROM public.job_field_shares s JOIN public.customers c ON c.id = s.customer_id
             WHERE s.job_id = p_job_id AND s.field_id = k.field_id), '[]'::jsonb),
        'field_setup', COALESCE((SELECT jsonb_agg(jsonb_build_object('spray_day', s.spray_day, 'customer_id', s.customer_id, 'name', c.farm_name,
              'product_percent', round(s.product_share * 100, 6), 'application_percent', round(s.application_share * 100, 6), 'source', s.source)
              ORDER BY s.spray_day, c.farm_name, s.customer_id, s.source, s.product_share, s.application_share)
            FROM (SELECT DISTINCT y.spray_day, y.customer_id, y.product_share, y.application_share, y.source
                    FROM public._field_job_setup_payers(p_job_id) y WHERE y.field_id = k.field_id) s
            JOIN public.customers c ON c.id = s.customer_id), '[]'::jsonb),
        'payer_totals', (SELECT jsonb_agg(jsonb_build_object('customer_id', e->'customer_id', 'name', e->'name', 'total_cents', e->'total_cents'))
            FROM jsonb_array_elements(v_calc->'payers') e),
        'payer_totals_other', CASE WHEN k.usable THEN (SELECT jsonb_agg(jsonb_build_object('customer_id', e->'customer_id', 'name', e->'name',
              'total_cents', e->'total_cents'))
            FROM jsonb_array_elements(public._field_job_split_bill(v_basis, k.field_id)->'payers') e) END)
        ORDER BY fl.field_name, k.field_id)
      FROM public._field_job_split_picks(p_job_id) k JOIN public.fields fl ON fl.id = k.field_id
     WHERE k.differs OR k.picked OR k.pick_lapsed), '[]'::jsonb)
  ) INTO v_answer;

  -- No cost goes into the fingerprint, only a mark that moves when one changes: a rep who holds the rest of the answer
  -- could otherwise work the cost out from it.
  SELECT jsonb_build_object(
    'job', jsonb_build_object('customer', v_job.customer_id, 'commission', v_job.commission_split, 'service', v_job.application_service_id,
      'bills', v_job.application_service_bills_customer,
      'service_version', (SELECT s.updated_at FROM public.application_services s WHERE s.id = v_job.application_service_id)),
    'passes', (SELECT jsonb_agg(jsonb_build_array(r.id, r.entry_version, COALESCE(r.spray_date, r.application_date), f.id, f.field_id, f.applied_acres,
          (SELECT jsonb_agg(jsonb_build_array(s.load_id, s.applied_acres) ORDER BY s.load_id, s.applied_acres)
             FROM public.job_applied_record_segments s WHERE s.record_field_id = f.id)) ORDER BY r.id, f.id)
        FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
       WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0),
    'tanks', (SELECT jsonb_agg(jsonb_build_array(l.id, l.current_revision_id, l.finished_gallons, l.carried_in_gallons, l.leftover_gallons,
          l.leftover_disposition, (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.product_id, t.customer_supplied) FROM public._field_job_tank_used(ARRAY[l.id]) t),
          (SELECT sum(s.applied_acres) FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id = s.record_field_id
             JOIN public.job_applied_records r ON r.id = f.application_record_id
            WHERE s.load_id = l.id AND r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres > 0)) ORDER BY l.id)
        FROM public.field_loads l WHERE l.id IN (SELECT lj.load_id FROM public.field_load_jobs lj WHERE lj.job_id = p_job_id)),
    -- Tanks carried into those, up the chain: any fix to one refuses an old screen too.
    'carried', (WITH RECURSIVE chain(load_id, depth) AS (
        SELECT lj.load_id, 0 FROM public.field_load_jobs lj WHERE lj.job_id = p_job_id
        UNION
        SELECT l.carried_in_from_load_id, chain.depth + 1 FROM chain JOIN public.field_loads l ON l.id = chain.load_id
         WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons > 0 AND chain.depth < 100)
      SELECT jsonb_agg(DISTINCT jsonb_build_array(l.id, l.current_revision_id)) FROM chain JOIN public.field_loads l ON l.id = chain.load_id WHERE chain.depth > 0),
    'products', (SELECT jsonb_agg(jsonb_build_array(u.product_id, u.customer_supplied, u.state, u.billable, p.pricing_version, p.inventory_unit)
          ORDER BY u.product_id, u.customer_supplied)
        FROM public._field_job_usage_lines(p_job_id) u JOIN public.products p ON p.id = u.product_id),
    'payers', (SELECT jsonb_agg(jsonb_build_array(y.record_field_id, y.customer_id, y.version_id, y.product_share, y.application_share,
          c.default_commission_split) ORDER BY y.record_field_id, y.customer_id)
        FROM public._field_job_pass_payers(p_job_id) y JOIN public.customers c ON c.id = y.customer_id),
    'field_setup', (SELECT jsonb_agg(jsonb_build_array(y.record_field_id, y.customer_id, y.version_id, y.product_share, y.application_share)
          ORDER BY y.record_field_id, y.customer_id) FROM public._field_job_setup_payers(p_job_id) y),
    -- Every pick ever saved: one put back to automatic still moves the state.
    'picks', (SELECT jsonb_agg(c.id ORDER BY c.id) FROM public.field_job_billing_choices c WHERE c.job_id = p_job_id),
    'job_splits', (SELECT jsonb_agg(jsonb_build_array(k.field_id, k.basis, k.picked) ORDER BY k.field_id) FROM public._field_job_split_picks(p_job_id) k)
  ) INTO v_behind;
  RETURN v_answer || jsonb_build_object('state', md5((v_answer - 'costs')::text || v_behind::text));
END;
$function$;
REVOKE ALL ON FUNCTION public._field_job_billing_answer(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- From 20270504080000.
CREATE OR REPLACE FUNCTION public.preview_field_job_invoices(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_answer jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in to preview a bill.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can preview a bill.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_answer:=public._field_job_billing_answer(p_job_id);
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active AND p.role='admin') THEN
    v_answer:=v_answer-'costs';
  END IF;
  RETURN v_answer;
END;
$function$;

-- From 20270416180000.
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
REVOKE ALL ON FUNCTION public._save_invoice_lineage_unaware_impl_20260827(jsonb,jsonb,text) FROM PUBLIC, anon, authenticated, service_role;

-- From 20260707140000, under the name 20261102180000 gave it.
CREATE OR REPLACE FUNCTION public._transfer_invoice_to_job_replay_impl_20261015(p_invoice_id uuid, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_inv RECORD;
  v_job RECORD;
  v_existing jsonb;
  v_result jsonb;
  v_actor_role text;
  v_commissions_cancelled integer := 0;  -- U8 (#99)
BEGIN
  -- Role gate (active admin/sales_rep) on the authenticated user.
  SELECT role INTO v_actor_role FROM profiles
    WHERE id = auth.uid() AND is_active = true AND role IN ('admin','sales_rep');
  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'Not authorized: requires admin,sales_rep role';
  END IF;

  -- Strict actor: the recorded performer must be the authenticated user
  -- (mirrors transfer_job_to_invoice / complete_job / save_field_app_invoice).
  IF p_performed_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH: p_performed_by must match the authenticated user';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'transfer_invoice_to_job');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_inv FROM invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found: %', p_invoice_id; END IF;

  IF v_inv.invoice_type IS DISTINCT FROM 'field_application' THEN
    RAISE EXCEPTION 'Only a field application invoice can be transferred back to a job';
  END IF;
  IF v_inv.job_id IS NULL THEN
    RAISE EXCEPTION 'This invoice was not created from a job, so it cannot be returned to scheduling';
  END IF;
  IF v_inv.status NOT IN ('draft', 'unposted') THEN
    RAISE EXCEPTION 'Only a draft or unposted invoice can be returned to scheduling (status: %). Void the invoice first.', v_inv.status;
  END IF;

  -- Lock the source job and confirm it still owns this invoice (no race / double reverse).
  SELECT * INTO v_job FROM jobs WHERE id = v_inv.job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source job not found: %', v_inv.job_id; END IF;
  IF v_job.status <> 'invoiced' THEN
    RAISE EXCEPTION 'Source job % is no longer invoiced (status: %); cannot return this invoice to scheduling', v_job.job_number, v_job.status;
  END IF;
  IF v_job.invoice_id IS DISTINCT FROM p_invoice_id THEN
    RAISE EXCEPTION 'Source job % no longer points at this invoice; refusing to reverse', v_job.job_number;
  END IF;

  -- U7: a multi-owner split cannot be reversed member-by-member here (it would release the
  -- job while sibling owner-invoices stay live). Direct the office to void the owner
  -- invoices instead -- voiding the LAST live member reopens the job (group-aware void).
  IF v_inv.invoice_group_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM invoices o
    WHERE o.job_id = v_inv.job_id AND o.id <> p_invoice_id
      AND o.invoice_type = 'field_application'
      AND o.status NOT IN ('voided', 'cancelled') AND o.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'JOB_BILLED_AS_GROUP: job % was invoiced as a multi-owner split; return it to scheduling by voiding each owner invoice (voiding the last one reopens the job).', v_job.job_number;
  END IF;

  -- Detach the as-applied legal records from this invoice (inverse of the forward
  -- UPDATE application_records SET invoice_id = v_invoice_id ...).
  UPDATE application_records SET invoice_id = NULL
    WHERE source_type = 'job' AND source_id = v_inv.job_id AND invoice_id = p_invoice_id;

  -- Tear down the invoice contents the forward transfer built.
  DELETE FROM invoice_shares WHERE invoice_id = p_invoice_id;
  DELETE FROM invoice_items  WHERE invoice_id = p_invoice_id;

  -- Cancel the invoice (draft|unposted -> cancelled is an allowed transition; no override).
  -- total/paid/prepay are already 0 on a never-posted invoice; zero them defensively.
  -- total_cost_cents (the internal COGS header) is ALSO zeroed here (P3 remediation) so a
  -- cancelled, line-less invoice does not keep a stale forward cost total on its PDF.
  UPDATE invoices SET
    status = 'cancelled',
    void_reason = 'Returned to scheduling (job ' || v_job.job_number || ')',
    total_amount_cents = 0,
    paid_amount_cents = 0,
    prepay_applied_cents = 0,
    total_cost_cents = 0,
    updated_at = now()
  WHERE id = p_invoice_id;

  -- U8<<< (#99): the forward transfer minted this invoice's pending commissions —
  -- reverse them with it (a re-transfer creates a fresh pending set). Codex R1 P1:
  -- scoped by commissions.invoice_id so only THIS invoice's generation is touched.
  -- Codex R6 P1: order-channel payout protections (batched-pending blocks; paid
  -- rows stay + admins notified).
  IF EXISTS (
    SELECT 1 FROM commissions c
    JOIN commission_payment_items cpi ON cpi.commission_id = c.id
    JOIN commission_payments cp ON cp.id = cpi.commission_payment_id
    WHERE c.job_id = v_inv.job_id AND c.invoice_id = p_invoice_id
      AND c.status = 'pending' AND cp.status <> 'voided'
  ) THEN
    RAISE EXCEPTION 'JOB_HAS_BATCHED_COMMISSIONS: this job invoice''s pending commissions are in an active payout batch — void that commission payment first';
  END IF;
  IF EXISTS (
    SELECT 1 FROM commissions
    WHERE job_id = v_inv.job_id AND invoice_id = p_invoice_id AND status = 'paid'
  ) THEN
    INSERT INTO notifications (user_id, title, message, notification_type, related_entity_type, related_entity_id)
    SELECT p.id, 'Job invoice returned to scheduling — commissions already paid',
      'Invoice ' || v_inv.invoice_number || ' was returned to scheduling but its commissions were already paid out. Manual review needed before the job is re-invoiced.',
      'commission_review', 'invoice', p_invoice_id
    FROM profiles p WHERE p.role = 'admin' AND p.is_active = true;
  END IF;
  UPDATE commissions SET status = 'cancelled', commission_amount = 0
    WHERE job_id = v_inv.job_id AND invoice_id = p_invoice_id AND status = 'pending';
  GET DIAGNOSTICS v_commissions_cancelled = ROW_COUNT;
  -- >>>U8

  -- Return the job to 'completed' so it is editable / re-transferable. The reverse
  -- invoiced -> completed transition is only sanctioned via the admin-override GUC
  -- (SET LOCAL = transaction-scoped); RESET immediately after the single UPDATE.
  SET LOCAL app.admin_override = 'true';
  UPDATE jobs SET status = 'completed', invoice_id = NULL WHERE id = v_inv.job_id;
  RESET app.admin_override;

  -- Append-only money ledger: record the cancellation (mirrors void_invoice's
  -- draft/unposted -> cancelled audit row), with the source-job provenance.
  INSERT INTO financial_audit_log (
    operation_type, entity_type, entity_id, actor_user_id, actor_role,
    old_values, new_values, total_impact_cents, description
  ) VALUES (
    'invoice_cancelled', 'invoice', p_invoice_id, auth.uid(), v_actor_role,
    jsonb_build_object('status', v_inv.status, 'total_cents', v_inv.total_amount_cents, 'job_id', v_inv.job_id),
    jsonb_build_object('status', 'cancelled', 'reason', 'transfer_to_scheduling', 'job_id', v_inv.job_id, 'commissions_cancelled', v_commissions_cancelled),
    -1 * COALESCE(v_inv.total_amount_cents, 0),
    'Invoice ' || v_inv.invoice_number || ' returned to scheduling (job ' || v_job.job_number || ')'
  );

  INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES ('invoice_transferred_to_scheduling',
    'Invoice ' || v_inv.invoice_number || ' returned to scheduling — job ' || v_job.job_number || ' reopened',
    COALESCE(p_performed_by, auth.uid()), 'job', v_inv.job_id, v_inv.customer_id);

  v_result := jsonb_build_object(
    'success', true,
    'invoice_id', p_invoice_id,
    'job_id', v_inv.job_id,
    'job_number', v_job.job_number,
    'invoice_status', 'cancelled',
    'job_status', 'completed',
    'commissions_cancelled', v_commissions_cancelled
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'transfer_invoice_to_job', v_result);
  END IF;

  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public._transfer_invoice_to_job_replay_impl_20261015(uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;

-- From 20261120100000.
CREATE OR REPLACE FUNCTION public._update_field_app_invoice_billing_replay_impl_20261015(
  p_invoice_ids        uuid[],
  p_purchase_order_ref text DEFAULT NULL,
  p_payment_terms      text DEFAULT NULL,
  p_header_notes       text DEFAULT NULL,
  p_due_date           date DEFAULT NULL,
  p_footer_notes       text DEFAULT NULL,
  p_internal_notes     text DEFAULT NULL,
  -- Per-invoice discount map: { "<invoice_id>": { "amount_cents": <bigint>, "date": "<YYYY-MM-DD|null>" }, ... }
  -- Any id absent from the map keeps amount 0 / date NULL (the column defaults).
  p_discounts          jsonb DEFAULT '{}'::jsonb,
  p_performed_by       uuid DEFAULT NULL,
  p_idempotency_key    text DEFAULT NULL,
  -- KI-14 per-invoice terms: { "<invoice_id>": { "payment_terms": <text|null>, "due_date": "<YYYY-MM-DD|null>" }, ... }
  -- with exactly one entry per id. A due_date is a typed date; NULL follows the terms.
  p_terms_by_invoice   jsonb DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor    uuid := auth.uid();
  v_expected int;
  v_updated  int;
  v_existing jsonb;
  v_result   jsonb;
  v_disc     jsonb := COALESCE(p_discounts, '{}'::jsonb);
  v_terms    jsonb := p_terms_by_invoice;
  v_id       uuid;
  v_amount   bigint;
  v_entry    jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match the authenticated user';
  END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'Not authorized: admin or sales role required to save invoice billing details';
  END IF;

  v_expected := COALESCE(array_length(p_invoice_ids, 1), 0);
  IF v_expected = 0 THEN
    RAISE EXCEPTION 'At least one invoice id is required';
  END IF;

  -- Validate any supplied discount amounts up-front (non-negative; matches the
  -- column CHECK). A blank/absent entry leaves the column at 0 (off).
  FOR v_id, v_amount IN
    SELECT key::uuid, COALESCE((value->>'amount_cents')::bigint, 0)
      FROM jsonb_each(v_disc)
  LOOP
    IF v_amount < 0 THEN
      RAISE EXCEPTION 'Discount Earned cannot be negative for invoice %', v_id;
    END IF;
  END LOOP;

  -- KI-14: per-invoice terms, when sent, must name every invoice exactly once,
  -- and replace the uniform terms/date.
  IF v_terms IS NOT NULL AND jsonb_typeof(v_terms) <> 'null' THEN
    IF jsonb_typeof(v_terms) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'FIELD_INVOICE_TERMS_INVALID: per-invoice terms must be an object' USING ERRCODE = '22023';
    END IF;
    IF p_payment_terms IS NOT NULL OR p_due_date IS NOT NULL THEN
      RAISE EXCEPTION 'FIELD_INVOICE_TERMS_INVALID: send terms per invoice or for all invoices, not both' USING ERRCODE = '22023';
    END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(v_terms)) <> (SELECT count(DISTINCT x) FROM unnest(p_invoice_ids) x)
       OR EXISTS (SELECT 1 FROM unnest(p_invoice_ids) x WHERE NOT (v_terms ? x::text)) THEN
      RAISE EXCEPTION 'FIELD_INVOICE_TERMS_INVALID: per-invoice terms must have exactly one entry for each invoice' USING ERRCODE = '22023';
    END IF;
    FOR v_entry IN SELECT value FROM jsonb_each(v_terms) LOOP
      IF jsonb_typeof(v_entry) IS DISTINCT FROM 'object'
         OR NOT (v_entry ? 'payment_terms' AND v_entry ? 'due_date')
         OR jsonb_typeof(v_entry -> 'payment_terms') NOT IN ('string', 'null')
         OR jsonb_typeof(v_entry -> 'due_date') NOT IN ('string', 'null')
         OR (v_entry ->> 'due_date') !~ '^\d{4}-\d{2}-\d{2}$' THEN
        RAISE EXCEPTION 'FIELD_INVOICE_TERMS_INVALID: each invoice needs payment_terms and due_date (YYYY-MM-DD or null)' USING ERRCODE = '22023';
      END IF;
      PERFORM (v_entry ->> 'due_date')::date;   -- refuses an impossible date such as 2026-02-30
    END LOOP;
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT result INTO v_existing FROM idempotency_keys
     WHERE idempotency_key = p_idempotency_key AND operation = 'update_field_app_invoice_billing';
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  -- An app tab opened before per-invoice terms sends no map: its uniform terms/due date are ignored and each
  -- invoice keeps its own (Mason, 2026-11-06); the PO, notes and discounts still save.
  IF jsonb_typeof(v_terms) = 'null' THEN v_terms := NULL; END IF;

  PERFORM 1 FROM invoices WHERE id = ANY(p_invoice_ids) ORDER BY id FOR UPDATE;

  -- Header fields apply uniformly; the discount and the terms are resolved per invoice.
  -- Only editable field-application invoices.
  UPDATE invoices i SET
    purchase_order_ref    = p_purchase_order_ref,
    payment_terms         = CASE WHEN v_terms IS NULL THEN i.payment_terms
                                 ELSE NULLIF(btrim(v_terms -> i.id::text ->> 'payment_terms'), '') END,
    header_notes          = p_header_notes,
    due_date              = CASE WHEN v_terms IS NULL THEN i.due_date
                                 ELSE (v_terms -> i.id::text ->> 'due_date')::date END,
    due_date_is_custom    = CASE WHEN v_terms IS NULL THEN i.due_date_is_custom
                                 ELSE (v_terms -> i.id::text ->> 'due_date') IS NOT NULL END,
    footer_notes          = p_footer_notes,
    internal_notes        = p_internal_notes,
    discount_earned_cents = COALESCE((v_disc -> i.id::text ->> 'amount_cents')::bigint, 0),
    discount_date         = (v_disc -> i.id::text ->> 'date')::date,
    updated_at            = now()
  WHERE i.id = ANY(p_invoice_ids)
    AND i.invoice_type = 'field_application'
    AND i.status IN ('draft', 'unposted');
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  IF v_updated <> v_expected THEN
    RAISE EXCEPTION 'Invoice billing update affected % of % invoice(s) — some are not editable field-application invoices', v_updated, v_expected;
  END IF;

  v_result := jsonb_build_object('updated', v_updated);

  IF p_idempotency_key IS NOT NULL THEN
    INSERT INTO idempotency_keys (idempotency_key, operation, result)
    VALUES (p_idempotency_key, 'update_field_app_invoice_billing', v_result);
  END IF;

  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public._update_field_app_invoice_billing_replay_impl_20261015(uuid[],text,text,text,date,text,text,jsonb,uuid,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- From 20260630190000, under the name 20261123110000 gave it.
CREATE OR REPLACE FUNCTION public._update_field_app_applied_info_replay_impl_20261015(
  p_invoice_ids uuid[],
  p_wind_direction text DEFAULT NULL::text,
  p_temperature_text text DEFAULT NULL::text,
  p_applicator_name text DEFAULT NULL::text,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text,
  -- Structured START/END weather (Stage 1). NULL-default so the original 6-arg
  -- callers keep working unchanged; written only when p_update_weather = TRUE.
  p_start_temp_f numeric DEFAULT NULL::numeric,
  p_start_wind_mph numeric DEFAULT NULL::numeric,
  p_start_wind_direction text DEFAULT NULL::text,
  p_start_humidity_pct numeric DEFAULT NULL::numeric,
  p_start_weather_time time DEFAULT NULL::time,
  p_start_weather_source text DEFAULT NULL::text,
  p_end_temp_f numeric DEFAULT NULL::numeric,
  p_end_wind_mph numeric DEFAULT NULL::numeric,
  p_end_wind_direction text DEFAULT NULL::text,
  p_end_humidity_pct numeric DEFAULT NULL::numeric,
  p_end_weather_time time DEFAULT NULL::time,
  p_end_weather_source text DEFAULT NULL::text,
  p_weather_manual_override boolean DEFAULT NULL::boolean,
  p_update_weather boolean DEFAULT false,
  -- New (additive) diluent / carrier-water rate per acre. NULL-default so the
  -- existing callers keep working unchanged; passing p_update_diluent = TRUE writes
  -- the column (NULL there = an intentional clear, mirroring the weather sentinel).
  p_diluent_rate_gpa numeric DEFAULT NULL::numeric,
  -- Sentinel: only TRUE callers (the field-app invoice UI) intend to write the
  -- diluent column. A stale OLD-bundle tab calls a shorter form where this defaults
  -- to FALSE, so its NULL diluent param is NOT written — the recorded rate is
  -- preserved (a NULL-param "omitted" must not erase a captured rate). When TRUE,
  -- the column is written exactly as passed (NULL there = an intentional clear).
  p_update_diluent boolean DEFAULT false
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor    uuid := auth.uid();
  v_expected int;
  v_updated  int;
  v_existing jsonb;
  v_result   jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match the authenticated user';
  END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'Not authorized: admin or sales role required to save applied info';
  END IF;

  v_expected := COALESCE(array_length(p_invoice_ids, 1), 0);
  IF v_expected = 0 THEN
    RAISE EXCEPTION 'At least one invoice id is required';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT result INTO v_existing FROM idempotency_keys
     WHERE idempotency_key = p_idempotency_key AND operation = 'update_field_app_applied_info';
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  -- Validate the structured weather at the RPC layer (equivalent to job_applied_records'
  -- DB CHECKs, but kept OFF the invoices money table — invoices must not gain a new CHECK).
  -- Reject only physically-impossible values; NULLs (unentered) always pass. Wind speed and
  -- humidity cannot be negative; humidity is a 0-100 percentage; the source flag, when set,
  -- must be 'auto' or 'manual'. Temperature is left unbounded (legitimately can be sub-zero F).
  IF p_start_wind_mph IS NOT NULL AND p_start_wind_mph < 0
     OR p_end_wind_mph IS NOT NULL AND p_end_wind_mph < 0 THEN
    RAISE EXCEPTION 'Wind speed cannot be negative';
  END IF;
  IF p_start_humidity_pct IS NOT NULL AND (p_start_humidity_pct < 0 OR p_start_humidity_pct > 100)
     OR p_end_humidity_pct IS NOT NULL AND (p_end_humidity_pct < 0 OR p_end_humidity_pct > 100) THEN
    RAISE EXCEPTION 'Humidity must be between 0 and 100 percent';
  END IF;
  IF p_start_weather_source IS NOT NULL AND p_start_weather_source NOT IN ('auto', 'manual')
     OR p_end_weather_source IS NOT NULL AND p_end_weather_source NOT IN ('auto', 'manual') THEN
    RAISE EXCEPTION 'Weather source must be auto or manual';
  END IF;

  -- Validate the diluent rate at the RPC layer (kept OFF the invoices money table — no new
  -- CHECK). A diluent rate is a non-negative quantity; NULL (unentered/cleared) always passes.
  -- Only enforced when this caller actually intends to write diluent (p_update_diluent),
  -- so an old-bundle caller can never trip a validation it does not even pass a value to.
  IF p_update_diluent AND p_diluent_rate_gpa IS NOT NULL AND p_diluent_rate_gpa < 0 THEN
    RAISE EXCEPTION 'Diluent rate cannot be negative';
  END IF;

  -- Only editable field-application invoices — never a posted/voided row or a non-field invoice.
  -- Structured weather columns are written ONLY when p_update_weather = TRUE (the new UI). A
  -- stale 6-arg caller leaves p_update_weather = FALSE, so each weather column keeps its current
  -- value (= column) — captured weather is never silently erased by an old-bundle save. When the
  -- new UI saves (TRUE), the weather columns are written exactly as passed (NULL there = an
  -- intentional clear, mirroring the legacy free-text "blank clears" behavior).
  -- diluent_rate_gpa follows the SAME sentinel rule with p_update_diluent.
  UPDATE invoices SET
    wind_direction          = p_wind_direction,
    temperature_text        = p_temperature_text,
    applicator_name         = p_applicator_name,
    start_temp_f            = CASE WHEN p_update_weather THEN p_start_temp_f         ELSE start_temp_f         END,
    start_wind_mph          = CASE WHEN p_update_weather THEN p_start_wind_mph       ELSE start_wind_mph       END,
    start_wind_direction    = CASE WHEN p_update_weather THEN p_start_wind_direction ELSE start_wind_direction END,
    start_humidity_pct      = CASE WHEN p_update_weather THEN p_start_humidity_pct   ELSE start_humidity_pct   END,
    start_weather_time      = CASE WHEN p_update_weather THEN p_start_weather_time   ELSE start_weather_time   END,
    start_weather_source    = CASE WHEN p_update_weather THEN p_start_weather_source ELSE start_weather_source END,
    end_temp_f              = CASE WHEN p_update_weather THEN p_end_temp_f           ELSE end_temp_f           END,
    end_wind_mph            = CASE WHEN p_update_weather THEN p_end_wind_mph         ELSE end_wind_mph         END,
    end_wind_direction      = CASE WHEN p_update_weather THEN p_end_wind_direction   ELSE end_wind_direction   END,
    end_humidity_pct        = CASE WHEN p_update_weather THEN p_end_humidity_pct     ELSE end_humidity_pct     END,
    end_weather_time        = CASE WHEN p_update_weather THEN p_end_weather_time     ELSE end_weather_time     END,
    end_weather_source      = CASE WHEN p_update_weather THEN p_end_weather_source   ELSE end_weather_source   END,
    weather_manual_override = CASE WHEN p_update_weather THEN COALESCE(p_weather_manual_override, false) ELSE weather_manual_override END,
    diluent_rate_gpa        = CASE WHEN p_update_diluent THEN p_diluent_rate_gpa     ELSE diluent_rate_gpa    END,
    updated_at              = now()
  WHERE id = ANY(p_invoice_ids)
    AND invoice_type = 'field_application'
    AND status IN ('draft', 'unposted');
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  IF v_updated <> v_expected THEN
    RAISE EXCEPTION 'Applied info update affected % of % invoice(s) — some are not editable field-application invoices', v_updated, v_expected;
  END IF;

  v_result := jsonb_build_object('updated', v_updated);

  IF p_idempotency_key IS NOT NULL THEN
    INSERT INTO idempotency_keys (idempotency_key, operation, result)
    VALUES (p_idempotency_key, 'update_field_app_applied_info', v_result);
  END IF;

  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public._update_field_app_applied_info_replay_impl_20261015(uuid[],text,text,text,uuid,text,numeric,numeric,text,numeric,time,text,numeric,numeric,text,numeric,time,text,boolean,boolean,numeric,boolean) FROM PUBLIC, anon, authenticated, service_role;

-- The activity feed's rule as the migration found it.
DO $feed_rule$
BEGIN
  IF (SELECT obj_description(oid, 'pg_policy') FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert') LIKE '%20270502120000' THEN
    -- From 20270502120000.
    ALTER POLICY activity_insert ON public.activity_feed
      WITH CHECK (performed_by = (SELECT auth.uid()) AND event_type NOT LIKE 'auth\_password\_reset%'
                  AND event_type <> 'duplicate_check_recorded_anyway'
                  AND NOT public._activity_is_billing(event_type, related_entity_type)
                  AND event_type NOT LIKE 'po\_%'
                  AND event_type NOT IN ('job_assigned', 'job_location_dispatched', 'job_location_undispatched')
                  AND regexp_replace(lower(event_type), '[^a-z]', '', 'g') <> 'fieldappsplitdraftcancelled');
  ELSE
    -- From 20270430110100.
    ALTER POLICY activity_insert ON public.activity_feed
      WITH CHECK (performed_by = (SELECT auth.uid()) AND event_type NOT LIKE 'auth\_password\_reset%'
                  AND event_type <> 'duplicate_check_recorded_anyway'
                  AND NOT public._activity_is_billing(event_type, related_entity_type)
                  AND event_type NOT LIKE 'po\_%'
                  AND event_type NOT IN ('job_assigned', 'job_location_dispatched', 'job_location_undispatched'));
  END IF;
END
$feed_rule$;
COMMENT ON POLICY activity_insert ON public.activity_feed IS NULL;

DROP FUNCTION public.invoice_field_job(uuid,text,text,text);
DROP FUNCTION public.return_field_job_invoices(uuid,uuid,text,text,text);
DROP FUNCTION public.get_field_job_invoices(uuid);
DROP FUNCTION public.set_field_billing_start_date(date,timestamptz,text);
DROP FUNCTION public._field_job_return_blocker(uuid,uuid[],uuid);
DROP FUNCTION public._field_job_live_invoices(uuid);
DROP FUNCTION public._field_job_usage_changed(uuid);
DROP FUNCTION public._field_job_as_billed(uuid,jsonb);
DROP FUNCTION public._field_job_invoice_as_written(uuid);
DROP FUNCTION public._field_job_line_says(jsonb);
DROP FUNCTION public._field_job_set_state(uuid[]);
DROP FUNCTION public._field_job_billing_gate(uuid);
DROP FUNCTION public._field_job_billing_result(uuid);
DROP FUNCTION public._field_job_not_billed(uuid);
DROP FUNCTION public._field_job_post_blocker(uuid[],uuid);
DROP FUNCTION public._field_job_billing_key_used(text);
DROP FUNCTION public._field_job_billed_fields(jsonb,jsonb,jsonb);
DROP FUNCTION public._field_job_record_keeps_invoice();
DROP FUNCTION public._field_billing_start_date_guard();
DROP FUNCTION public._field_billing_start_date();
DROP FUNCTION public._field_job_line_amounts(uuid,uuid,boolean,text,text,numeric,bigint);
DROP FUNCTION public._field_job_printed_rate(uuid,uuid,boolean,text);
DROP FUNCTION public._field_job_invoice_payer_lines();
DROP FUNCTION public._refuse_field_job_invoice_side_save(uuid[],text);
DROP TABLE public.field_job_billings;
DROP FUNCTION public._field_job_billings_final();

DO $restored$
DECLARE v_names text;
BEGIN
  -- Each body is the one the migration started from, so it can be applied again and the undo before this one still runs.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public._field_job_bill_basis(uuid)', 'd65c6b606909e6c3b2bb7bbcc854459b'),
      ('public._enforce_below_cost_line()', 'edb02d3d924a28a6e3cb3753220919ab'),
      ('public._field_job_billing_answer(uuid)', '4d357cd01552f90ceb002dc12ec704b8'),
      ('public.preview_field_job_invoices(uuid)', '4e2e756e13322d3f05592aaf4f9438c5'),
      ('public._save_invoice_lineage_unaware_impl_20260827(jsonb,jsonb,text)', '583101c1540c5f4964c4aa0038595f99'),
      ('public._transfer_invoice_to_job_replay_impl_20261015(uuid,uuid,text)', '7394bd0343c19e98bf746576a56bf6e4'),
      ('public._update_field_app_invoice_billing_replay_impl_20261015(uuid[],text,text,text,date,text,text,jsonb,uuid,text,jsonb)', 'a28f8cb180a037f2468c749345c1b784'),
      ('public._update_field_app_applied_info_replay_impl_20261015(uuid[],text,text,text,uuid,text,numeric,numeric,text,numeric,time,text,numeric,numeric,text,numeric,time,text,boolean,boolean,numeric,boolean)', 'e6d5f41411e96cd4453d2209c846645d')
    ) AS pin(sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_INVOICES_REVERSE: a function was not put back as it was: %', v_names;
  END IF;
END
$restored$;

DELETE FROM supabase_migrations.schema_migrations WHERE name = '20270505090000_field_job_invoices';
COMMIT;
