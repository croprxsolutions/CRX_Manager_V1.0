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
-- WHAT:
--   1. A BEFORE INSERT trigger on orders fills a blank rep, so every creator is covered in one place:
--        a sale from a quote or booking -> the quote's rep (quotes.salesman_id, else its creator) when that person is
--        an active sales rep (Q1: a booking converted by another rep stays the booking's rep's sale, like commission);
--        otherwise a sale a sales rep creates -> that rep;
--        an admin's sale with no rep chosen stays blank (the New Order picker sends one; Q2).
--      It is named to run after orders_guard_rep_salesman_20261015, so the guard (a rep may only name themselves)
--      still judges what the caller typed, and a rep filled from the quote isn't refused.
--   2. set_order_salesman(order, rep, idempotency key): admin only; sets or clears a sale's rep (an active sales rep
--      or NULL), with an audit entry; refused for a cancelled or voided sale; replay-safe.
--   3. Existing sales (Q3): an open sale from a quote gets the quote's rep when blank (cancelled and voided sales are
--      left as they are); sales entered directly stay blank for the office to set on the sale page.
--
-- ALSO (attack run, Taha 18 Nov): a quote records its creating rep; a new chemical-sale draft copies its sale's rep, and
-- the backfill gives blank drafts their sale's rep; an over-draw's extra sale takes its booking's rep.
-- A sale's rep changes only before it's billed (Taha, 18 Nov, option A), so a sale and its invoices always show the
-- same rep. NOT CHANGED: commission (orders.commission_split), the guards, posted invoices, every creator's body.
--
-- ROLLBACK (its own reviewed migration): drop the trigger, its function and set_order_salesman. The backfilled reps
-- stay (they are what the quote already said).

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE order_records_its_rep_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.order_records_its_rep_tx') IS NULL
     OR (SELECT transaction_id FROM pg_temp.order_records_its_rep_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'ORDER_REP_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF to_regprocedure('public.set_order_salesman(uuid,uuid,text)') IS NOT NULL
     OR to_regprocedure('public.set_order_salesman(uuid,uuid)') IS NOT NULL THEN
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
     OR to_regclass('public.split_invoice_provenance') IS NULL THEN
    RAISE EXCEPTION 'ORDER_REP_PREFLIGHT: the rep guard, quotes.salesman_id or the replay helpers are missing';
  END IF;
END
$preflight$;

-- The quote's rep, when it's an active sales rep: its own rep, else whoever created it.
CREATE FUNCTION public._quote_rep_20270125(p_quote_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Its own rep if active, else its creator if an active sales rep.
  SELECT p.id
    FROM quotes q
    JOIN profiles p ON p.id IN (q.salesman_id, q.created_by) AND p.role = 'sales_rep' AND p.is_active
   WHERE q.id = p_quote_id
   ORDER BY (p.id = q.salesman_id) DESC
   LIMIT 1
$function$;

REVOKE ALL ON FUNCTION public._quote_rep_20270125(uuid) FROM PUBLIC, anon, authenticated, service_role;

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
      NEW.salesman_id := public._quote_rep_20270125(NEW.quote_id);
    ELSE
      -- An over-draw's extra sale (Taha 18 Nov: the booking's rep): draw-down writes it with no quote_id and the note
      -- 'Taken over booking <quote> (booking order <order>)', right after inserting that booking order.
      -- Only draw-down and convert write program_notes (the API roles can't insert orders), and the booking order
      -- must be the same customer's.
      NEW.salesman_id := public._overdraw_booking_rep_20270125(NEW.program_notes, NEW.customer_id);
    END IF;
    IF NEW.salesman_id IS NULL AND public.is_sales_rep() IS TRUE THEN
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

-- 1b. A quote records its rep: the creating sales rep. A season rollover already copies the old quote's rep (the
--     guard accepts it through crx.quote_rollover_source, Mason 15 Oct), so a booking rolled over by another rep stays
--     its original rep's (attack run, 18 Nov: before this, quotes never carried a rep, so the roller became it).
CREATE FUNCTION public._quote_fill_salesman_20270125()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Every quote insert is a definer function writing created_by = the signed-in user (the API roles can't insert
  -- quotes); the creator is still bound to the caller here, or to a service-side insert with no user.
  IF NEW.salesman_id IS NULL
     AND (NEW.created_by = (SELECT auth.uid()) OR (SELECT auth.uid()) IS NULL)
     AND EXISTS (SELECT 1 FROM profiles WHERE id = NEW.created_by AND role = 'sales_rep' AND is_active) THEN
    NEW.salesman_id := NEW.created_by;
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION public._quote_fill_salesman_20270125() FROM PUBLIC, anon, authenticated, service_role;

-- After quotes_guard_rep_salesman_20261015 ("z"), so the guard judges what the caller sent.
CREATE TRIGGER z_quotes_fill_salesman_20270125
  BEFORE INSERT ON public.quotes
  FOR EACH ROW EXECUTE FUNCTION public._quote_fill_salesman_20270125();

-- 1c. A chemical-sale draft always carries its sale's rep (Taha, 18 Nov: "always"), so the rep can see it and tick its
--     tax, and a sale and its invoices never disagree. A new draft takes the sale's rep (whatever its creator sent);
--     changing an existing draft's rep away from its sale's is refused: change the sale's rep instead. A sale with no
--     rep leaves its drafts as they are.
CREATE FUNCTION public._invoice_fill_salesman_20270125()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_rep uuid;
BEGIN
  IF NEW.order_id IS NULL OR NEW.invoice_type IS DISTINCT FROM 'chemical_sale' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.status IS DISTINCT FROM 'draft' THEN
    RETURN NEW;
  END IF;
  -- An update is checked when it moves the rep, the sale or the type of a draft (before or after the update), so a
  -- draft can't be posted, moved or retyped into a rep that isn't its sale's. (The API roles can't update invoices;
  -- this binds the definer functions too.)
  IF TG_OP = 'UPDATE' AND (
       (NEW.salesman_id IS NOT DISTINCT FROM OLD.salesman_id AND NEW.order_id IS NOT DISTINCT FROM OLD.order_id
        AND NEW.invoice_type IS NOT DISTINCT FROM OLD.invoice_type)
       OR (OLD.status IS DISTINCT FROM 'draft' AND NEW.status IS DISTINCT FROM 'draft')) THEN
    RETURN NEW;
  END IF;
  -- FOR SHARE: a rep change in progress holds the sale, so this waits and reads the new rep.
  v_rep := (SELECT o.salesman_id FROM orders o WHERE o.id = NEW.order_id FOR SHARE);
  IF v_rep IS NULL OR NEW.salesman_id IS NOT DISTINCT FROM v_rep THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.salesman_id := v_rep;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'INVOICE_REP_FOLLOWS_SALE: a sale''s draft invoices carry the sale''s rep. Change the sale''s rep instead'
    USING ERRCODE = '55000';
END
$function$;

REVOKE ALL ON FUNCTION public._invoice_fill_salesman_20270125() FROM PUBLIC, anon, authenticated, service_role;

-- "a0" runs before the other invoice triggers, as if the creator had sent the rep.
CREATE TRIGGER a0_invoices_fill_salesman_20270125
  BEFORE INSERT OR UPDATE OF salesman_id, order_id, invoice_type ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public._invoice_fill_salesman_20270125();

-- 2. The office sets or changes a sale's rep -----------------------------------------------------------------------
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

  -- Its invoices first, then the sale: the same order a draft save takes (the invoice row, then the sale through the
  -- draft-rep trigger), so the two can't deadlock; and a post can't slip in before the "already billed" check.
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
  -- A governed field-split draft can't change its rep (its identity guard), so the sale can't either: the rep would
  -- own a sale whose draft they can't open.
  IF v_order.salesman_id IS DISTINCT FROM p_salesman_id AND EXISTS (
       SELECT 1 FROM invoices i JOIN split_invoice_provenance sip ON sip.invoice_id = i.id
        WHERE i.order_id = p_order_id AND i.status = 'draft' AND i.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'ORDER_REP_SPLIT_LOCKED: this sale has a field-split draft, which can''t change its rep. Void the group and redraft it, then change the rep'
      USING ERRCODE = '55000';
  END IF;

  IF v_order.salesman_id IS DISTINCT FROM p_salesman_id THEN
    UPDATE orders SET salesman_id = p_salesman_id, updated_at = now() WHERE id = p_order_id;
    INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_user_id, actor_role, old_values,
                                     new_values, total_impact_cents, description)
    VALUES ('order_updated', 'order', p_order_id, v_actor, (SELECT role FROM profiles WHERE id = v_actor),
            jsonb_build_object('salesman_id', v_order.salesman_id), jsonb_build_object('salesman_id', p_salesman_id), 0,
            CASE WHEN p_salesman_id IS NULL THEN 'Sales rep cleared' ELSE 'Sales rep set' END);
    -- The sale's chemical-sale drafts follow (the sale has no billed invoice, checked above).
    UPDATE invoices i SET salesman_id = p_salesman_id
     WHERE i.order_id = p_order_id AND i.invoice_type = 'chemical_sale' AND i.status = 'draft' AND i.deleted_at IS NULL
       AND i.salesman_id IS DISTINCT FROM p_salesman_id;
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

-- 3. Existing data (Q3) ---------------------------------------------------------------------------------------------
-- 3a. Quotes made by an active sales rep record that rep, so later rollovers carry it.
UPDATE quotes q
   SET salesman_id = q.created_by, updated_at = now()
 WHERE q.salesman_id IS NULL AND q.deleted_at IS NULL
   AND EXISTS (SELECT 1 FROM profiles p WHERE p.id = q.created_by AND p.role = 'sales_rep' AND p.is_active);

-- 3b. Open, unbilled sales from a quote get the quote's rep. Cancelled, voided and billed sales, and sales with a
--     field-split draft (which can't change its rep), stay as they are, so a sale and its invoices always agree.
UPDATE orders o
   SET salesman_id = public._quote_rep_20270125(o.quote_id), updated_at = now()
 WHERE o.salesman_id IS NULL AND o.quote_id IS NOT NULL AND o.deleted_at IS NULL
   AND o.status NOT IN ('cancelled', 'voided')
   AND public._quote_rep_20270125(o.quote_id) IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.order_id = o.id AND i.deleted_at IS NULL
                     AND i.status NOT IN ('draft', 'cancelled', 'voided'))
   AND NOT EXISTS (SELECT 1 FROM invoices i JOIN split_invoice_provenance sip ON sip.invoice_id = i.id
                    WHERE i.order_id = o.id AND i.status = 'draft' AND i.deleted_at IS NULL);

-- 3c. Open over-draw extra sales get their booking order's rep.
UPDATE orders o
   SET salesman_id = public._overdraw_booking_rep_20270125(o.program_notes, o.customer_id), updated_at = now()
 WHERE o.salesman_id IS NULL AND o.quote_id IS NULL AND o.deleted_at IS NULL
   AND o.status NOT IN ('cancelled', 'voided')
   AND public._overdraw_booking_rep_20270125(o.program_notes, o.customer_id) IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.order_id = o.id AND i.deleted_at IS NULL
                     AND i.status NOT IN ('draft', 'cancelled', 'voided'))
   AND NOT EXISTS (SELECT 1 FROM invoices i JOIN split_invoice_provenance sip ON sip.invoice_id = i.id
                    WHERE i.order_id = o.id AND i.status = 'draft' AND i.deleted_at IS NULL);

-- 3d. Chemical-sale drafts carry their sale's rep (governed field-split drafts can't change and keep theirs; their sales
--     were left blank above).
UPDATE invoices i
   SET salesman_id = o.salesman_id
  FROM orders o
 WHERE o.id = i.order_id AND o.salesman_id IS NOT NULL
   AND i.salesman_id IS DISTINCT FROM o.salesman_id
   AND i.invoice_type = 'chemical_sale' AND i.status = 'draft' AND i.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM split_invoice_provenance sip WHERE sip.invoice_id = i.id);

DO $postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'z_orders_fill_salesman_20270125'
                  AND tgrelid = 'public.orders'::regclass)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'z_quotes_fill_salesman_20270125'
                     AND tgrelid = 'public.quotes'::regclass)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'a0_invoices_fill_salesman_20270125'
                     AND tgrelid = 'public.invoices'::regclass)
     OR (SELECT proacl FROM pg_proc WHERE oid = 'public._quote_fill_salesman_20270125()'::regprocedure)
          IS DISTINCT FROM ARRAY['postgres=X/postgres']::aclitem[]
     OR (SELECT proacl FROM pg_proc WHERE oid = 'public._invoice_fill_salesman_20270125()'::regprocedure)
          IS DISTINCT FROM ARRAY['postgres=X/postgres']::aclitem[]
     OR (SELECT proacl FROM pg_proc WHERE oid = 'public._overdraw_booking_rep_20270125(text,uuid)'::regprocedure)
          IS DISTINCT FROM ARRAY['postgres=X/postgres']::aclitem[]
     OR (SELECT proacl FROM pg_proc WHERE oid = 'public._order_fill_salesman_20270125()'::regprocedure)
          IS DISTINCT FROM ARRAY['postgres=X/postgres']::aclitem[]
     OR (SELECT proacl FROM pg_proc WHERE oid = 'public._quote_rep_20270125(uuid)'::regprocedure)
          IS DISTINCT FROM ARRAY['postgres=X/postgres']::aclitem[]
     OR (SELECT proacl FROM pg_proc WHERE oid = 'public.set_order_salesman(uuid,uuid,text)'::regprocedure)
          IS DISTINCT FROM ARRAY['postgres=X/postgres', 'authenticated=X/postgres', 'service_role=X/postgres']::aclitem[]
     OR has_function_privilege('anon', 'public.set_order_salesman(uuid,uuid,text)', 'EXECUTE')
     OR EXISTS (SELECT 1 FROM orders o
                 WHERE o.salesman_id IS NULL AND o.quote_id IS NOT NULL AND o.deleted_at IS NULL
                   AND o.status NOT IN ('cancelled', 'voided')
                   AND public._quote_rep_20270125(o.quote_id) IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.order_id = o.id AND i.deleted_at IS NULL
                                     AND i.status NOT IN ('draft', 'cancelled', 'voided'))
                   AND NOT EXISTS (SELECT 1 FROM invoices i JOIN split_invoice_provenance sip ON sip.invoice_id = i.id
                                    WHERE i.order_id = o.id AND i.status = 'draft' AND i.deleted_at IS NULL)) THEN
    RAISE EXCEPTION 'ORDER_REP_POSTFLIGHT: a trigger, grant or backfill is not as written';
  END IF;
END
$postflight$;
