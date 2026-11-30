-- 20270317110000: any change to a booking's order draws moves the booking's version, so a stale Partial Order is
-- refused (audit 2026-11-30 on #2645, LOW; follow-up to 20270309090000 for job draws, KI-190).
--
-- WHY: draw_down_quote refuses a Partial Order (QUOTE_STALE_WRITE) only when quotes.row_version moved since the rep's
--   screen loaded it, and only an UPDATE of quotes moves it (quotes_bump_row_version). Six bodies write
--   quote_product_draws (every one SECURITY DEFINER, every one holding the quote row FOR UPDATE first). Three of them
--   touch the quote only when the booking was 'accepted': _cancel_order_impl_20260714 (cancel_order),
--   _close_undelivered_order_remainder_20260718 (Cancel Remaining) and _void_order_impl_20260714 (void_order). On a
--   part-drawn ('sent') booking they handed units back without moving the version: booking 50 at $8, 30 drawn, a rep
--   opens Partial Order and asks for 50 with the extra at today's price; an admin cancels the 30; the stale send went
--   through as 50 at $8 instead of QUOTE_STALE_WRITE.
--
-- CHANGE: one AFTER ROW trigger on quote_product_draws (insert, delete, or a change of quantity_drawn, product_id or
--   quote_id)
--   touches the booking (UPDATE quotes SET updated_at = now(), the same touch a Partial Order makes) while it can be
--   drawn ('sent' or 'revised', not deleted). Every writer, today's six and any later one, goes through it, so the
--   rule is fixed once where the ledger is written instead of in each body. No new lock: every writer already holds
--   the quote row FOR UPDATE. An 'accepted' booking is not touched here (it cannot be drawn; a reversal that reopens
--   it already updates it to 'sent'), nor a closed or deleted one (the terminal-status guard must not see a touch).
--   A write that leaves the drawn quantity as it was does not move the version.
--
-- ALSO MOVES THE VERSION FOR: draw_down_quote and revert_quote_status (they already touch the quote; the version now
--   moves once more in the same transaction, which nothing reads in between), and any save_quote, restore or Whole
--   Convert screen open on the same booking (they check the same row_version).
--
-- NOT CHANGED: every function body, grant and the screens; no table, column or row. Job draws keep 20270309090000.
--
-- ROLLBACK (its own reviewed migration): scripts/smoke/order-draw-change-bumps-booking-version-reverse.sql drops the
--   trigger and its function.

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF to_regprocedure('public._quote_draws_bump_booking_version()') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.quote_product_draws'::regclass AND NOT tgisinternal)
     -- the touch must move the version: the bump trigger is there, enabled, BEFORE UPDATE FOR EACH ROW ...
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t
          WHERE t.tgrelid = 'public.quotes'::regclass AND t.tgname = 'quotes_bump_row_version'
            AND t.tgfoid = 'public.bump_record_row_version()'::regprocedure
            AND t.tgenabled = 'O' AND t.tgqual IS NULL AND t.tgattr = ''::int2vector AND t.tgtype = 19)
     -- ... and its function still moves the version (the 20260730235031 body)
     OR (SELECT md5(replace(b.prosrc, chr(13), '')) FROM pg_proc b
          WHERE b.oid = to_regprocedure('public.bump_record_row_version()')) IS DISTINCT FROM 'd6f6ccb221314070e69fd7d4890f31f8'
     -- the API roles cannot write the ledger directly (row security on, SELECT the only policy); its writers are the
     -- SECURITY DEFINER bodies above. TRUNCATE fires no row trigger and is no app path.
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.quote_product_draws'::regclass)
     OR (SELECT string_agg(polcmd::text, ',') FROM pg_policy WHERE polrelid = 'public.quote_product_draws'::regclass) IS DISTINCT FROM 'r' THEN
    RAISE EXCEPTION 'ORDER_DRAW_VERSION_PREFLIGHT: quote_product_draws already has a trigger (or this migration already ran), quotes_bump_row_version or its 20260730235031 body is missing, or quote_product_draws is directly writable';
  END IF;
END
$preflight$;

CREATE FUNCTION public._quote_draws_bump_booking_version()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.quote_id IS NOT DISTINCT FROM OLD.quote_id
     AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
     AND NEW.quantity_drawn IS NOT DISTINCT FROM OLD.quantity_drawn THEN
    RETURN NULL;
  END IF;
  -- Partial Order refuses a booking whose row_version moved since the rep opened it; what is left to order just
  -- changed. The writer already holds this quote row FOR UPDATE, so this takes no new lock.
  UPDATE public.quotes SET updated_at = now()
   WHERE id IN (CASE WHEN TG_OP <> 'INSERT' THEN OLD.quote_id END, CASE WHEN TG_OP <> 'DELETE' THEN NEW.quote_id END)
     AND status IN ('sent', 'revised')
     AND deleted_at IS NULL;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public._quote_draws_bump_booking_version() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION public._quote_draws_bump_booking_version() IS
  'Audit 2026-11-30 (#2645): a change to a booking''s order draws touches the open booking, so quotes.row_version moves and a stale Partial Order is refused (QUOTE_STALE_WRITE).';

CREATE TRIGGER quote_draws_bump_booking_version
  AFTER INSERT OR DELETE OR UPDATE OF quantity_drawn, product_id, quote_id ON public.quote_product_draws
  FOR EACH ROW EXECUTE FUNCTION public._quote_draws_bump_booking_version();

DO $postflight$
DECLARE
  p pg_proc%ROWTYPE;
BEGIN
  SELECT * INTO p FROM pg_proc WHERE oid = 'public._quote_draws_bump_booking_version()'::regprocedure;
  IF p.prosecdef OR p.proowner <> 'postgres'::regrole
     OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
     OR EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> 'postgres'::regrole)
     OR (SELECT count(*) FROM pg_trigger t
          WHERE t.tgrelid = 'public.quote_product_draws'::regclass AND NOT t.tgisinternal
            AND t.tgname = 'quote_draws_bump_booking_version' AND t.tgfoid = p.oid AND t.tgenabled = 'O'
            AND t.tgtype = 29) <> 1 -- AFTER INSERT OR DELETE OR UPDATE, FOR EACH ROW
     OR (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.quote_product_draws'::regclass AND NOT tgisinternal) <> 1 THEN
    RAISE EXCEPTION 'ORDER_DRAW_VERSION_POSTFLIGHT: the trigger or its function is not as reviewed';
  END IF;
  RAISE NOTICE 'ORDER_DRAW_VERSION_POSTFLIGHT_OK';
END
$postflight$;
