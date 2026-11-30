-- Written 2026-11-18. STATUS: NOT APPLIED (staging candidate). Apply status is tracked only in
-- docs/reference/migrations.d/20270125173000_order_records_its_rep.md.
-- Re-read the live ledger before applying.
--
-- WHY: a sale's rep (orders.salesman_id) is what lets a rep tick sales tax on their own sale, see its invoices and
-- appear under their name in the sales reports, but six of the seven functions that create a sale leave it blank
-- (New Order's create_direct_order, create_rush_order, quick delivery, bulk import, quote convert and draw-down; only
-- the blend-ticket order sets it), and nothing can set it afterwards. Found 11 Nov (F2); Mason OK'd it as the first
-- job after the release. Plan + Taha's decisions (18 Nov): vault Plans/2026-11-18 Item 5 - New Order records the rep.
--
-- WHAT (revised rule, Taha 19 Nov, option a: vault Plans/2026-11-19 Item 5 - revised rule):
--   1. A BEFORE INSERT trigger on orders fills a blank rep, so every creator is covered in one place:
--        a sale from a quote -> the quote's own rep (quotes.salesman_id), else its creator if an active sales rep,
--        else blank: never the person converting (Mason's rule: a rep converting someone else's quote isn't credited);
--        an over-draw's extra sale -> its booking order's rep (active only), else blank;
--        any other sale a sales rep creates -> that rep; an admin's sale with no rep chosen stays blank.
--      It is named to run after orders_guard_rep_salesman_20261015, so the guard (a rep may only name themselves)
--      still judges what the caller typed, and a rep filled from the quote isn't refused.
--   1b. A quote made by a season rollover carries its source quote's rep (Taha 30 Nov), so a booking another rep rolls
--      over stays the original rep's.
--   2. The main customer's chemical-sale drafts follow the sale's rep (set on insert, on any save and when posted; no
--      refusal, so retypes and saves keep working). A Bill Split payer's draft (another customer) keeps its own rep.
--   3. set_order_salesman(order, rep, idempotency key): admin only; sets or clears a sale's rep (an active sales rep
--      or NULL) and moves the main customer's drafts, with an audit entry; only before the sale is billed (Taha,
--      18 Nov, option A); refused for a cancelled or voided sale or one with a field-split draft; replay-safe.
--   4. Existing open, unbilled sales from a quote or an over-draw get their rep as above, then their main-customer
--      drafts follow. Existing quotes are not changed.
--
-- NOT CHANGED: other quotes, commission (orders.commission_split), the guards, posted invoices, every creator's body.
--
-- ROLLBACK (its own reviewed migration): drop the three triggers (z_orders_fill_salesman_20270125,
-- z_quotes_rollover_rep_20270125, a0_invoices_fill_salesman_20270125), their three functions, the two helpers
-- (_quote_rep_20270125, _overdraw_booking_rep_20270125) and set_order_salesman. The backfilled reps stay (they are what the quote or booking already said).

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE order_records_its_rep_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  -- Two checks: in autocommit the temp table is already gone, and a query naming it would fail before the message.
  IF to_regclass('pg_temp.order_records_its_rep_tx') IS NULL THEN
    RAISE EXCEPTION 'ORDER_REP_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.order_records_its_rep_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'ORDER_REP_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'set_order_salesman' AND pronamespace = 'public'::regnamespace) THEN
    RAISE EXCEPTION 'ORDER_REP_PREFLIGHT: already applied (or a set_order_salesman overload exists)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'orders_guard_rep_salesman_20261015'
                  AND tgrelid = 'public.orders'::regclass)
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'quotes'
                     AND column_name = 'salesman_id')
     OR to_regprocedure('public.check_idempotency_intent(text,text,uuid,text)') IS NULL
     OR to_regprocedure('public._replay_fingerprint_20261015(jsonb)') IS NULL
     OR to_regprocedure('public._bind_replay_receipt_20261015(text,text,text)') IS NULL
     OR to_regprocedure('public.save_idempotency(text,text,jsonb)') IS NULL
     OR to_regclass('public.split_invoice_provenance') IS NULL
     OR to_regclass('public.split_invoice_mutation_claims') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'quotes_guard_rep_salesman_20261015'
                     AND tgrelid = 'public.quotes'::regclass) THEN
    RAISE EXCEPTION 'ORDER_REP_PREFLIGHT: the rep guard, quotes.salesman_id or the replay helpers are missing';
  END IF;
END
$preflight$;

-- The quote's rep, when it's an active sales rep: its own rep, else whoever created it. Only a quote of the same
-- customer counts (a sale linked to another customer's quote takes nothing from it).
CREATE FUNCTION public._quote_rep_20270125(p_quote_id uuid, p_customer_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Its own rep if active, else its creator if an active sales rep.
  SELECT p.id
    FROM quotes q
    JOIN profiles p ON p.id IN (q.salesman_id, q.created_by) AND p.role = 'sales_rep' AND p.is_active
   WHERE q.id = p_quote_id AND q.customer_id = p_customer_id
   ORDER BY (p.id = q.salesman_id) DESC
   LIMIT 1
$function$;

REVOKE ALL ON FUNCTION public._quote_rep_20270125(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The booking order's rep named in an over-draw extra sale's note (draw-down's own wording, 20260810 draw impl).
CREATE FUNCTION public._overdraw_booking_rep_20270125(p_program_notes text, p_customer_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT o.salesman_id
    FROM orders o
    JOIN quotes q ON q.id = o.quote_id
    JOIN profiles p ON p.id = o.salesman_id AND p.role = 'sales_rep' AND p.is_active
   WHERE o.order_number = substring(p_program_notes FROM '^Taken over booking .+ \(booking order ([^)]+)\)$')
     AND q.quote_number = substring(p_program_notes FROM '^Taken over booking (.+) \(booking order [^)]+\)$')
     AND o.deleted_at IS NULL AND o.customer_id = p_customer_id
   LIMIT 1
$function$;

REVOKE ALL ON FUNCTION public._overdraw_booking_rep_20270125(text, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 1. Fill a blank rep on every new sale --------------------------------------------------------------------------
CREATE FUNCTION public._order_fill_salesman_20270125()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.salesman_id IS NULL THEN
    IF NEW.quote_id IS NOT NULL THEN
      -- The quote's rep or nobody: never the person converting.
      NEW.salesman_id := public._quote_rep_20270125(NEW.quote_id, NEW.customer_id);
    ELSIF NEW.program_notes ~ '^Taken over booking .+ \(booking order [^)]+\)$' THEN
      -- An over-draw's extra sale (Taha 18 Nov: the booking's rep, or nobody): draw-down writes it with no quote_id
      -- and the note 'Taken over booking <quote> (booking order <order>)', right after inserting that booking order.
      -- Only draw-down and convert write program_notes (the API roles can't insert orders), and the booking order
      -- must be the same customer's.
      NEW.salesman_id := public._overdraw_booking_rep_20270125(NEW.program_notes, NEW.customer_id);
    ELSIF public.is_sales_rep() IS TRUE THEN
      NEW.salesman_id := (SELECT auth.uid());
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION public._order_fill_salesman_20270125() FROM PUBLIC, anon, authenticated, service_role;

-- "z" sorts after orders_guard_rep_salesman_20261015, so the guard sees only what the caller sent.
CREATE TRIGGER z_orders_fill_salesman_20270125
  BEFORE INSERT ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public._order_fill_salesman_20270125();

-- 1b. A quote made by a season rollover carries its source quote's rep (Taha, 30 Nov: Sol HIGH, rollover). The rollover
--     already copies the source's own rep; when the source names none, its creator if an active sales rep is used, so a
--     booking rolled over by another rep stays the original rep's. Only rollover_quote_to_season sets the marker, to
--     its source quote, around its one insert; the source must be the same customer's. Other new quotes are unchanged.
CREATE FUNCTION public._quote_rollover_rep_20270125()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_source text := current_setting('crx.quote_rollover_source', true);
BEGIN
  IF NEW.salesman_id IS NULL
     AND v_source ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    NEW.salesman_id := public._quote_rep_20270125(v_source::uuid, NEW.customer_id);
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION public._quote_rollover_rep_20270125() FROM PUBLIC, anon, authenticated, service_role;

-- "z" sorts after quotes_guard_rep_salesman_20261015, so the guard judges what the rollover sent.
CREATE TRIGGER z_quotes_rollover_rep_20270125
  BEFORE INSERT ON public.quotes
  FOR EACH ROW EXECUTE FUNCTION public._quote_rollover_rep_20270125();

-- 2. The main customer's chemical-sale drafts carry the sale's rep (Taha 19 Nov, option a: even when an admin picks
--    another rep on the draft), so the rep can see them and tick their tax, and a sale and its invoices never disagree.
--    No refusal: a save or a retype just keeps the sale's rep. A Bill Split payer's draft (another customer) keeps
--    whatever its flow or an admin gives it. A sale with no rep leaves its drafts as they are.
CREATE FUNCTION public._invoice_fill_salesman_20270125()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_rep uuid;
  v_customer uuid;
BEGIN
  -- A new draft, or any write to a draft that leaves it open or posts it (so a draft is posted with the sale's rep).
  IF NEW.order_id IS NULL OR NEW.invoice_type IS DISTINCT FROM 'chemical_sale'
     OR (TG_OP = 'INSERT' AND NEW.status IS DISTINCT FROM 'draft')
     OR (TG_OP = 'UPDATE' AND (OLD.status IS DISTINCT FROM 'draft' OR NEW.status IN ('cancelled', 'voided'))) THEN
    RETURN NEW;
  END IF;
  -- A governed split draft (Bill Split) may change its rep only inside save_invoice (its identity guard), so outside
  -- that save it keeps its own.
  IF TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM split_invoice_provenance sip WHERE sip.invoice_id = NEW.id)
     AND NOT EXISTS (SELECT 1 FROM split_invoice_mutation_claims c WHERE c.transaction_id = pg_current_xact_id()
                      AND c.invoice_id = NEW.id AND c.operation = 'save_invoice') THEN
    RETURN NEW;
  END IF;
  -- Locked after the invoice row (every invoice write locks its row, then its sale): a rep change in progress holds the
  -- sale, so this waits and then reads the new rep. NO KEY UPDATE, not SHARE: a new draft's terminal-order guard and a
  -- post's cap trigger then take the sale FOR UPDATE, and two writers both holding SHARE would deadlock upgrading it;
  -- NO KEY UPDATE lets one writer in at a time and still doesn't block foreign-key checks.
  SELECT o.salesman_id, o.customer_id INTO v_rep, v_customer FROM orders o WHERE o.id = NEW.order_id FOR NO KEY UPDATE;
  IF v_rep IS NOT NULL AND NEW.customer_id IS NOT DISTINCT FROM v_customer THEN
    NEW.salesman_id := v_rep;
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION public._invoice_fill_salesman_20270125() FROM PUBLIC, anon, authenticated, service_role;

-- "a0" runs before the other invoice triggers, as if the creator had sent the rep. On every update (not a column list),
-- so any writer holding a draft while the rep changes re-reads the sale's rep (set_order_salesman skips those rows).
CREATE TRIGGER a0_invoices_fill_salesman_20270125
  BEFORE INSERT OR UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public._invoice_fill_salesman_20270125();

-- 3. The office sets or changes a sale's rep -----------------------------------------------------------------------
CREATE FUNCTION public.set_order_salesman(p_order_id uuid, p_salesman_id uuid, p_idempotency_key text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_order orders%ROWTYPE;
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
  v_drafts int := 0;
BEGIN
  IF v_actor IS NULL OR public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'ORDER_REP_ADMIN_ONLY: only an admin can change a sale''s rep' USING ERRCODE = '42501';
  END IF;

  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('order_id', p_order_id, 'salesman_id', p_salesman_id));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'set_order_salesman', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay -> 'result';
  END IF;

  -- Its invoices first, then the sale: the order every invoice write takes (its row, then the sale through the draft-rep
  -- and cap triggers), and a post can't slip in before the "already billed" check. A draft written after this scan
  -- is skipped below rather than waited for (SKIP LOCKED): its writer is waiting for the sale and re-reads its rep, so
  -- nothing here waits on an invoice while holding the sale (no deadlock, Sol HIGH, Taha 30 Nov).
  PERFORM 1 FROM invoices WHERE order_id = p_order_id FOR UPDATE;
  SELECT * INTO v_order FROM orders WHERE id = p_order_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_REP_NOT_FOUND: that sale doesn''t exist' USING ERRCODE = 'P0002';
  END IF;
  IF v_order.status IN ('cancelled', 'voided') THEN
    RAISE EXCEPTION 'ORDER_REP_ORDER_CLOSED: a cancelled or voided sale can''t change its rep' USING ERRCODE = '22023';
  END IF;
  IF p_salesman_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM profiles WHERE id = p_salesman_id AND role = 'sales_rep' AND is_active) THEN
    RAISE EXCEPTION 'ORDER_REP_NOT_A_REP: pick an active sales rep, or no rep' USING ERRCODE = '22023';
  END IF;
  -- Only before billing (Taha, 18 Nov, option A): once any invoice of the sale is posted (or was, and is unposted),
  -- the sale and its invoices keep the rep they were billed with, like their tax and discount (invoices locked above).
  IF v_order.salesman_id IS DISTINCT FROM p_salesman_id AND EXISTS (
       SELECT 1 FROM invoices i
        WHERE i.order_id = p_order_id AND i.deleted_at IS NULL AND i.status NOT IN ('draft', 'cancelled', 'voided')) THEN
    RAISE EXCEPTION 'ORDER_REP_BILLED: this sale is already billed, so its rep can''t change. Void and reissue its invoices to change it'
      USING ERRCODE = '55000';
  END IF;
  -- A governed split draft (Bill Split) can't change its rep outside save_invoice (its identity guard), so the sale
  -- can't either: the sale and its main draft would disagree.
  IF v_order.salesman_id IS DISTINCT FROM p_salesman_id AND EXISTS (
       SELECT 1 FROM invoices i JOIN split_invoice_provenance sip ON sip.invoice_id = i.id
        WHERE i.order_id = p_order_id AND i.status = 'draft' AND i.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'ORDER_REP_SPLIT_LOCKED: this sale has a Bill Split draft, which can''t change its rep. Void the group, change the rep, then redraft it'
      USING ERRCODE = '55000';
  END IF;

  IF v_order.salesman_id IS DISTINCT FROM p_salesman_id THEN
    UPDATE orders SET salesman_id = p_salesman_id, updated_at = now() WHERE id = p_order_id;
    INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_user_id, actor_role, old_values,
                                     new_values, total_impact_cents, description)
    VALUES ('order_updated', 'order', p_order_id, v_actor, (SELECT role FROM profiles WHERE id = v_actor),
            jsonb_build_object('salesman_id', v_order.salesman_id), jsonb_build_object('salesman_id', p_salesman_id), 0,
            CASE WHEN p_salesman_id IS NULL THEN 'Sales rep cleared' ELSE 'Sales rep set' END);
    -- The main customer's chemical-sale drafts follow (the sale has no billed invoice and no field-split draft,
    -- checked above); a Bill Split payer's draft keeps its own rep.
    UPDATE invoices i SET salesman_id = p_salesman_id
     WHERE i.id IN (SELECT d.id FROM invoices d
                     WHERE d.order_id = p_order_id AND d.customer_id = v_order.customer_id
                       AND d.invoice_type = 'chemical_sale' AND d.status = 'draft' AND d.deleted_at IS NULL
                       AND d.salesman_id IS DISTINCT FROM p_salesman_id
                       FOR UPDATE SKIP LOCKED);
    GET DIAGNOSTICS v_drafts = ROW_COUNT;
  END IF;

  v_result := jsonb_build_object('order_id', p_order_id, 'salesman_id', p_salesman_id,
                                 'changed', v_order.salesman_id IS DISTINCT FROM p_salesman_id,
                                 'drafts_updated', v_drafts);
  PERFORM public.save_idempotency(p_idempotency_key, 'set_order_salesman', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'set_order_salesman', v_fingerprint);
  RETURN v_result;
END
$function$;

REVOKE ALL ON FUNCTION public.set_order_salesman(uuid, uuid, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.set_order_salesman(uuid, uuid, text) TO authenticated, service_role;

-- 4. Existing data (Q3) ---------------------------------------------------------------------------------------------
-- 4a. Open, unbilled sales from a quote get the quote's rep. Cancelled, voided and billed sales, and sales with a
--     field-split draft (which can't change its rep), stay as they are, so a sale and its invoices always agree.
UPDATE orders o
   SET salesman_id = public._quote_rep_20270125(o.quote_id, o.customer_id), updated_at = now()
 WHERE o.salesman_id IS NULL AND o.quote_id IS NOT NULL AND o.deleted_at IS NULL
   AND o.status NOT IN ('cancelled', 'voided')
   AND public._quote_rep_20270125(o.quote_id, o.customer_id) IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.order_id = o.id AND i.deleted_at IS NULL
                     AND i.status NOT IN ('draft', 'cancelled', 'voided'))
   AND NOT EXISTS (SELECT 1 FROM invoices i JOIN split_invoice_provenance sip ON sip.invoice_id = i.id
                    WHERE i.order_id = o.id AND i.status = 'draft' AND i.deleted_at IS NULL);

-- 4b. Open over-draw extra sales get their booking order's rep.
UPDATE orders o
   SET salesman_id = public._overdraw_booking_rep_20270125(o.program_notes, o.customer_id), updated_at = now()
 WHERE o.salesman_id IS NULL AND o.quote_id IS NULL AND o.deleted_at IS NULL
   AND o.status NOT IN ('cancelled', 'voided')
   AND public._overdraw_booking_rep_20270125(o.program_notes, o.customer_id) IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.order_id = o.id AND i.deleted_at IS NULL
                     AND i.status NOT IN ('draft', 'cancelled', 'voided'))
   AND NOT EXISTS (SELECT 1 FROM invoices i JOIN split_invoice_provenance sip ON sip.invoice_id = i.id
                    WHERE i.order_id = o.id AND i.status = 'draft' AND i.deleted_at IS NULL);

-- 4c. On open, unbilled sales, the main customer's chemical-sale drafts carry their sale's rep (governed split drafts
--     can't change outside save_invoice and keep theirs; payers' drafts keep their own; billed sales keep their drafts).
UPDATE invoices i
   SET salesman_id = o.salesman_id
  FROM orders o
 WHERE o.id = i.order_id AND o.salesman_id IS NOT NULL
   AND o.deleted_at IS NULL AND o.status NOT IN ('cancelled', 'voided')
   AND NOT EXISTS (SELECT 1 FROM invoices b WHERE b.order_id = o.id AND b.deleted_at IS NULL
                     AND b.status NOT IN ('draft', 'cancelled', 'voided'))
   AND i.salesman_id IS DISTINCT FROM o.salesman_id AND i.customer_id = o.customer_id
   AND i.invoice_type = 'chemical_sale' AND i.status = 'draft' AND i.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM split_invoice_provenance sip WHERE sip.invoice_id = i.id);

DO $postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'z_orders_fill_salesman_20270125'
                  AND tgrelid = 'public.orders'::regclass)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'z_quotes_rollover_rep_20270125'
                     AND tgrelid = 'public.quotes'::regclass)
     OR (SELECT proacl FROM pg_proc WHERE oid = 'public._quote_rollover_rep_20270125()'::regprocedure)
          IS DISTINCT FROM ARRAY['postgres=X/postgres']::aclitem[]
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'a0_invoices_fill_salesman_20270125'
                     AND tgrelid = 'public.invoices'::regclass)
     OR (SELECT proacl FROM pg_proc WHERE oid = 'public._invoice_fill_salesman_20270125()'::regprocedure)
          IS DISTINCT FROM ARRAY['postgres=X/postgres']::aclitem[]
     OR (SELECT proacl FROM pg_proc WHERE oid = 'public._overdraw_booking_rep_20270125(text,uuid)'::regprocedure)
          IS DISTINCT FROM ARRAY['postgres=X/postgres']::aclitem[]
     OR (SELECT proacl FROM pg_proc WHERE oid = 'public._order_fill_salesman_20270125()'::regprocedure)
          IS DISTINCT FROM ARRAY['postgres=X/postgres']::aclitem[]
     OR (SELECT proacl FROM pg_proc WHERE oid = 'public._quote_rep_20270125(uuid,uuid)'::regprocedure)
          IS DISTINCT FROM ARRAY['postgres=X/postgres']::aclitem[]
     OR (SELECT proacl FROM pg_proc WHERE oid = 'public.set_order_salesman(uuid,uuid,text)'::regprocedure)
          IS DISTINCT FROM ARRAY['postgres=X/postgres', 'authenticated=X/postgres', 'service_role=X/postgres']::aclitem[]
     OR has_function_privilege('anon', 'public.set_order_salesman(uuid,uuid,text)', 'EXECUTE')
     OR EXISTS (SELECT 1 FROM orders o
                 WHERE o.salesman_id IS NULL AND o.quote_id IS NOT NULL AND o.deleted_at IS NULL
                   AND o.status NOT IN ('cancelled', 'voided')
                   AND public._quote_rep_20270125(o.quote_id, o.customer_id) IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.order_id = o.id AND i.deleted_at IS NULL
                                     AND i.status NOT IN ('draft', 'cancelled', 'voided'))
                   AND NOT EXISTS (SELECT 1 FROM invoices i JOIN split_invoice_provenance sip ON sip.invoice_id = i.id
                                    WHERE i.order_id = o.id AND i.status = 'draft' AND i.deleted_at IS NULL)) THEN
    RAISE EXCEPTION 'ORDER_REP_POSTFLIGHT: a trigger, grant or backfill is not as written';
  END IF;
END
$postflight$;
