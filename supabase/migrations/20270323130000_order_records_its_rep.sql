-- Written 2026-11-18. STATUS: NOT APPLIED (staging candidate). Apply status is tracked only in
-- docs/reference/migrations.d/20270323130000_order_records_its_rep.md.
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
--      over stays the original rep's; an admin's booking with no rep stays blank (quote_rollover_sources records it).
--   2. The main customer's chemical-sale drafts follow the sale's rep (set on insert, on any save and when posted; no
--      refusal, so retypes and saves keep working). A Bill Split payer's draft (another customer) keeps its own rep,
--      and so does every draft of a field-split sale (Taha, 30 Nov).
--   3. set_order_salesman(order, rep, expected row_version, idempotency key): admin only; sets or clears a sale's rep (an active sales rep
--      or NULL), with an audit entry; only before the sale is billed (Taha, 18 Nov, option A), with no open draft
--      invoice (Taha, 30 Nov, option a: ORDER_REP_DRAFTS_OPEN) and from the sale's current row_version (ORDER_REP_STALE);
--      refused for a cancelled or voided sale; replay-safe. It returns the sale's new row_version.
--      It moves no draft.
--   4. Existing open, unbilled sales from a quote or an over-draw get their rep as above; then every open main-customer
--      draft on an open sale with a rep takes that rep, Bill Split drafts included (Taha, 30 Nov). Field-split sales and
--      their drafts keep their own rep. Existing quotes are not changed.
--
-- NOT CHANGED: other quotes, commission (orders.commission_split), the guards, posted invoices, every creator's body.
--
-- ROLLBACK (its own reviewed migration): drop the three triggers (z_orders_fill_salesman_20270125,
-- z_quotes_rollover_rep_20270125, a0_invoices_fill_salesman_20270125), their three functions, the two helpers
-- (_quote_rep_20270125, _overdraw_booking_rep_20270125, _order_is_field_split_20270125), set_order_salesman and the
-- table quote_rollover_sources. The backfilled reps stay (they are what the quote or booking already said).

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
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'set_order_salesman' AND pronamespace = 'public'::regnamespace)
     OR to_regclass('public.quote_rollover_sources') IS NOT NULL THEN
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
     OR to_regprocedure('public._order_has_bill_split(uuid)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'quotes_guard_rep_salesman_20261015'
                     AND tgrelid = 'public.quotes'::regclass) THEN
    RAISE EXCEPTION 'ORDER_REP_PREFLIGHT: the rep guard, quotes.salesman_id or the replay helpers are missing';
  END IF;
END
$preflight$;

-- Quotes made by a season rollover, with their source (written by z_quotes_rollover_rep_20270125). A rolled-over
-- quote's creator is whoever rolled it over, so its creator never stands in for its rep (Taha, 30 Nov).
CREATE TABLE public.quote_rollover_sources (
  quote_id        uuid PRIMARY KEY,
  source_quote_id uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.quote_rollover_sources ENABLE ROW LEVEL SECURITY;
CREATE POLICY quote_rollover_sources_deny_all ON public.quote_rollover_sources FOR ALL USING (false) WITH CHECK (false);
REVOKE ALL ON public.quote_rollover_sources FROM PUBLIC, anon, authenticated, service_role;

-- The quote's rep, when it's an active sales rep: its own rep, else whoever created it (not for a rolled-over quote).
-- Only a quote of the same customer counts (a sale linked to another customer's quote takes nothing from it).
CREATE FUNCTION public._quote_rep_20270125(p_quote_id uuid, p_customer_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Its own rep if active, else its creator if an active sales rep and the quote isn't a rollover.
  SELECT p.id
    FROM quotes q
    JOIN profiles p ON p.role = 'sales_rep' AND p.is_active
     AND (p.id = q.salesman_id
          OR (p.id = q.created_by AND NOT EXISTS (SELECT 1 FROM quote_rollover_sources r WHERE r.quote_id = q.id)))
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

-- A field-split sale (Taha 30 Nov: it and its drafts keep their own rep; the backfill leaves it alone): a line with a
-- field allocation, or a governed split invoice on a sale that isn't a Bill Split (_order_has_bill_split, the rule
-- save_invoice itself uses).
CREATE FUNCTION public._order_is_field_split_20270125(p_order_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM order_item_field_allocations a JOIN order_items oi ON oi.id = a.order_item_id
                  WHERE oi.order_id = p_order_id)
      OR (EXISTS (SELECT 1 FROM invoices i JOIN split_invoice_provenance sip ON sip.invoice_id = i.id
                   WHERE i.order_id = p_order_id)
          AND NOT public._order_has_bill_split(p_order_id))
$function$;

REVOKE ALL ON FUNCTION public._order_is_field_split_20270125(uuid) FROM PUBLIC, anon, authenticated, service_role;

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

-- 1b. A quote made by a season rollover carries its source quote's rep (Taha, 30 Nov). The rollover copies the source's
--     own rep; when that is blank or no longer an active rep, the source's rep is worked out as for a sale (its own,
--     else its creator if an active rep and not itself a rollover), so a booking another rep rolls over stays the
--     original rep's. A booking with no rep (an admin's) stays blank: the quote is recorded as a rollover, so its
--     creator, the person rolling it over, never becomes its rep. Only rollover_quote_to_season sets the marker, to
--     its source quote, around its one insert; the source must be the same customer's. Other new quotes are unchanged.
--     Taha's call (30 Nov): a rolled-over booking now stamps commission to the original rep when another person
--     converts it, since the quote names that rep.
CREATE FUNCTION public._quote_rollover_rep_20270125()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_source text := current_setting('crx.quote_rollover_source', true);
  v_rep uuid;
BEGIN
  IF v_source IS NULL OR v_source !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NEW;
  END IF;
  INSERT INTO quote_rollover_sources (quote_id, source_quote_id) VALUES (NEW.id, v_source::uuid);
  IF NEW.salesman_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM profiles WHERE id = NEW.salesman_id AND role = 'sales_rep' AND is_active) THEN
    v_rep := public._quote_rep_20270125(v_source::uuid, NEW.customer_id);
    IF v_rep IS NOT NULL THEN
      NEW.salesman_id := v_rep;
    END IF;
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
--    No refusal: a save, a retype or a post just keeps the sale's rep. A Bill Split payer's draft (another customer)
--    keeps whatever its flow or an admin gives it. A sale with no rep leaves its drafts as they are.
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
  -- A field-split sale's drafts keep their own rep, when made and when saved (Taha, 30 Nov).
  IF public._order_is_field_split_20270125(NEW.order_id) THEN
    RETURN NEW;
  END IF;
  -- A governed split draft (Bill Split) may change its rep only inside save_invoice (its identity guard), so outside
  -- that save it keeps its own.
  IF TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM split_invoice_provenance sip WHERE sip.invoice_id = NEW.id)
     AND NOT EXISTS (SELECT 1 FROM split_invoice_mutation_claims c WHERE c.transaction_id = pg_current_xact_id()
                      AND c.invoice_id = NEW.id AND c.operation = 'save_invoice') THEN
    RETURN NEW;
  END IF;
  -- A new draft locks its sale FOR UPDATE, as the terminal-order guard right after this does anyway: a rep change in
  -- progress holds the sale, so this waits and then reads the new rep (and the change, seeing this draft once it
  -- commits, refuses). An existing draft can't race a rep change, which refuses while any draft is open, so its
  -- writes just read the sale.
  IF TG_OP = 'INSERT' THEN
    SELECT o.salesman_id, o.customer_id INTO v_rep, v_customer FROM orders o WHERE o.id = NEW.order_id FOR UPDATE;
  ELSE
    SELECT o.salesman_id, o.customer_id INTO v_rep, v_customer FROM orders o WHERE o.id = NEW.order_id;
  END IF;
  IF v_rep IS NOT NULL AND NEW.customer_id IS NOT DISTINCT FROM v_customer THEN
    NEW.salesman_id := v_rep;
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION public._invoice_fill_salesman_20270125() FROM PUBLIC, anon, authenticated, service_role;

-- "a0" runs before the other invoice triggers, as if the creator had sent the rep. On every update (not a column list),
-- so a save of any part of a draft, or its post, carries the sale's rep.
CREATE TRIGGER a0_invoices_fill_salesman_20270125
  BEFORE INSERT OR UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public._invoice_fill_salesman_20270125();

-- 3. The office sets or changes a sale's rep -----------------------------------------------------------------------
CREATE FUNCTION public.set_order_salesman(p_order_id uuid, p_salesman_id uuid, p_expected_row_version bigint,
                                          p_idempotency_key text DEFAULT NULL)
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
BEGIN
  IF v_actor IS NULL OR public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'ORDER_REP_ADMIN_ONLY: only an admin can change a sale''s rep' USING ERRCODE = '42501';
  END IF;

  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('order_id', p_order_id, 'salesman_id', p_salesman_id,
                                                                          'expected_row_version', p_expected_row_version));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'set_order_salesman', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay -> 'result';
  END IF;

  -- Only the sale is locked. Holding it, no invoice of the sale can be created, posted or written as a draft (the
  -- terminal-order guard locks the sale on every invoice insert, the cap trigger on every post, the draft-rep trigger
  -- on every new draft), so the checks below read a settled set; and this never waits on an invoice while holding the
  -- sale, so it can't deadlock with invoice writers (Sol HIGH, Taha 30 Nov: option a).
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
  -- the sale and its invoices keep the rep they were billed with, like their tax and discount.
  IF v_order.salesman_id IS DISTINCT FROM p_salesman_id AND EXISTS (
       SELECT 1 FROM invoices i
        WHERE i.order_id = p_order_id AND i.deleted_at IS NULL AND i.status NOT IN ('draft', 'cancelled', 'voided')) THEN
    RAISE EXCEPTION 'ORDER_REP_BILLED: this sale is already billed, so its rep can''t change. Void and reissue its invoices to change it'
      USING ERRCODE = '55000';
  END IF;
  -- Only with no open draft (Taha, 30 Nov, option a): a draft carries the rep it was made with, so the office voids
  -- the drafts first (posting one bills the sale, which refuses too). Nothing here moves a draft.
  IF v_order.salesman_id IS DISTINCT FROM p_salesman_id AND EXISTS (
       SELECT 1 FROM invoices i WHERE i.order_id = p_order_id AND i.deleted_at IS NULL AND i.status = 'draft') THEN
    RAISE EXCEPTION 'ORDER_REP_DRAFTS_OPEN: void this sale''s draft invoices first, then change the rep'
      USING ERRCODE = '55000';
  END IF;
  -- The sale as the office saw it (Sol MED, Taha 30 Nov): any change to the sale since, another rep change included,
  -- bumps orders.row_version, so a stale screen is refused instead of overwriting it. Checked after the state checks,
  -- so a closed, billed or drafted sale names that reason. A retry with the same key never gets here: the replay
  -- helper takes an advisory lock on the key, so it waits for the first call and replays its receipt.
  IF v_order.row_version IS DISTINCT FROM p_expected_row_version THEN
    RAISE EXCEPTION 'ORDER_REP_STALE: this sale changed since you opened it. Reload it, then change the rep'
      USING ERRCODE = '40001';
  END IF;

  IF v_order.salesman_id IS DISTINCT FROM p_salesman_id THEN
    UPDATE orders SET salesman_id = p_salesman_id, updated_at = now() WHERE id = p_order_id;
    INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_user_id, actor_role, old_values,
                                     new_values, total_impact_cents, description)
    VALUES ('order_updated', 'order', p_order_id, v_actor, (SELECT role FROM profiles WHERE id = v_actor),
            jsonb_build_object('salesman_id', v_order.salesman_id), jsonb_build_object('salesman_id', p_salesman_id), 0,
            CASE WHEN p_salesman_id IS NULL THEN 'Sales rep cleared' ELSE 'Sales rep set' END);
  END IF;

  v_result := jsonb_build_object('order_id', p_order_id, 'salesman_id', p_salesman_id,
                                 'changed', v_order.salesman_id IS DISTINCT FROM p_salesman_id,
                                 'row_version', (SELECT row_version FROM orders WHERE id = p_order_id));
  PERFORM public.save_idempotency(p_idempotency_key, 'set_order_salesman', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'set_order_salesman', v_fingerprint);
  RETURN v_result;
END
$function$;

REVOKE ALL ON FUNCTION public.set_order_salesman(uuid, uuid, bigint, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.set_order_salesman(uuid, uuid, bigint, text) TO authenticated, service_role;

-- 4. Existing data (Q3) ---------------------------------------------------------------------------------------------
-- 4a. Open, unbilled sales from a quote get the quote's rep. Cancelled, voided, billed and field-split sales stay as
--     they are.
UPDATE orders o
   SET salesman_id = public._quote_rep_20270125(o.quote_id, o.customer_id), updated_at = now()
 WHERE o.salesman_id IS NULL AND o.quote_id IS NOT NULL AND o.deleted_at IS NULL
   AND o.status NOT IN ('cancelled', 'voided')
   AND public._quote_rep_20270125(o.quote_id, o.customer_id) IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.order_id = o.id AND i.deleted_at IS NULL
                     AND i.status NOT IN ('draft', 'cancelled', 'voided'))
   AND NOT public._order_is_field_split_20270125(o.id);

-- 4b. Open, unbilled over-draw extra sales get their booking order's rep (field-split sales stay as they are).
UPDATE orders o
   SET salesman_id = public._overdraw_booking_rep_20270125(o.program_notes, o.customer_id), updated_at = now()
 WHERE o.salesman_id IS NULL AND o.quote_id IS NULL AND o.deleted_at IS NULL
   AND o.status NOT IN ('cancelled', 'voided')
   AND public._overdraw_booking_rep_20270125(o.program_notes, o.customer_id) IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.order_id = o.id AND i.deleted_at IS NULL
                     AND i.status NOT IN ('draft', 'cancelled', 'voided'))
   AND NOT public._order_is_field_split_20270125(o.id);

-- 4c. Every open draft of the main customer on an open sale with a rep carries that rep (Taha, 30 Nov: old drafts,
--     Bill Split ones too, take the sale's rep, so none is posted with another). A governed Bill Split draft's rep may
--     change only under a save claim (its identity guard), so this file takes that claim for exactly those drafts, in
--     its own transaction, and removes it after. Field-split sales and their drafts keep their own rep (Taha, 30 Nov),
--     decided per invoice by save_invoice's own Bill Split test, and payers' drafts keep theirs.
-- Per invoice: a plain draft on a sale that isn't a field split, or a Bill Split draft by save_invoice's own test (a
-- governed draft with a delivery and a group, on a sale with a Bill Split). Every other governed draft keeps its rep.
CREATE TEMP TABLE order_rep_drafts_tx ON COMMIT DROP AS
SELECT i.id AS invoice_id, o.salesman_id, (sip.invoice_id IS NOT NULL) AS governed
  FROM invoices i JOIN orders o ON o.id = i.order_id
  LEFT JOIN split_invoice_provenance sip ON sip.invoice_id = i.id
 WHERE o.salesman_id IS NOT NULL AND o.deleted_at IS NULL AND o.status NOT IN ('cancelled', 'voided')
   AND i.customer_id = o.customer_id AND i.invoice_type = 'chemical_sale' AND i.status = 'draft' AND i.deleted_at IS NULL
   AND i.salesman_id IS DISTINCT FROM o.salesman_id
   AND CASE WHEN sip.invoice_id IS NULL THEN NOT public._order_is_field_split_20270125(o.id)
            ELSE i.delivery_id IS NOT NULL AND i.invoice_group_id IS NOT NULL AND public._order_has_bill_split(o.id) END;

INSERT INTO split_invoice_mutation_claims (transaction_id, invoice_id, operation)
SELECT pg_current_xact_id(), d.invoice_id, 'save_invoice' FROM pg_temp.order_rep_drafts_tx d WHERE d.governed;

UPDATE invoices i SET salesman_id = d.salesman_id FROM pg_temp.order_rep_drafts_tx d WHERE i.id = d.invoice_id;

DELETE FROM split_invoice_mutation_claims c
 USING pg_temp.order_rep_drafts_tx d
 WHERE c.transaction_id = pg_current_xact_id() AND c.invoice_id = d.invoice_id AND c.operation = 'save_invoice' AND d.governed;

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
     OR (SELECT proacl FROM pg_proc WHERE oid = 'public.set_order_salesman(uuid,uuid,bigint,text)'::regprocedure)
          IS DISTINCT FROM ARRAY['postgres=X/postgres', 'authenticated=X/postgres', 'service_role=X/postgres']::aclitem[]
     OR has_function_privilege('anon', 'public.set_order_salesman(uuid,uuid,bigint,text)', 'EXECUTE')
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.quote_rollover_sources'::regclass)
     OR has_table_privilege('authenticated', 'public.quote_rollover_sources', 'SELECT')
     OR EXISTS (SELECT 1 FROM split_invoice_mutation_claims c WHERE c.transaction_id = pg_current_xact_id())
     -- every backfill left nothing it should have filled
     OR EXISTS (SELECT 1 FROM orders o
                 WHERE o.salesman_id IS NULL AND o.deleted_at IS NULL AND o.status NOT IN ('cancelled', 'voided')
                   AND (public._quote_rep_20270125(o.quote_id, o.customer_id) IS NOT NULL
                        OR (o.quote_id IS NULL AND public._overdraw_booking_rep_20270125(o.program_notes, o.customer_id) IS NOT NULL))
                   AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.order_id = o.id AND i.deleted_at IS NULL
                                     AND i.status NOT IN ('draft', 'cancelled', 'voided'))
                   AND NOT public._order_is_field_split_20270125(o.id))
     OR EXISTS (SELECT 1 FROM invoices i JOIN orders o ON o.id = i.order_id
                  LEFT JOIN split_invoice_provenance sip ON sip.invoice_id = i.id
                 WHERE o.salesman_id IS NOT NULL AND o.deleted_at IS NULL AND o.status NOT IN ('cancelled', 'voided')
                   AND i.customer_id = o.customer_id AND i.invoice_type = 'chemical_sale' AND i.status = 'draft'
                   AND i.deleted_at IS NULL AND i.salesman_id IS DISTINCT FROM o.salesman_id
                   AND CASE WHEN sip.invoice_id IS NULL THEN NOT public._order_is_field_split_20270125(o.id)
                            ELSE i.delivery_id IS NOT NULL AND i.invoice_group_id IS NOT NULL
                                 AND public._order_has_bill_split(o.id) END)
     OR (SELECT proacl FROM pg_proc WHERE oid = 'public._order_is_field_split_20270125(uuid)'::regprocedure)
          IS DISTINCT FROM ARRAY['postgres=X/postgres']::aclitem[] THEN
    RAISE EXCEPTION 'ORDER_REP_POSTFLIGHT: a trigger, grant or backfill is not as written';
  END IF;
END
$postflight$;
