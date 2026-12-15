-- Reverse of 20270429100400_booking_hold_no_restore: restores _sync_planned_holds from 20270407100000 (no cap for lines
-- not in the stock unit, #3692). Stored holds stay as they are until each booking's next refresh, which then rebuilds a
-- legacy line's hold at its full 20270429060000 figure (the drawn quantity comes back): review those bookings first
-- (scripts/smoke/booking-draws-review.sql) and reconcile their holds with the owner.
-- Run in one transaction (psql -1) as postgres, only while the preflight matches.
SET LOCAL lock_timeout = '5s';
DO $preflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.oid = to_regprocedure('public._sync_planned_holds(uuid,uuid)')
         AND md5(replace(p.prosrc, chr(13), '')) = '5e6264a39b87b3efa424f16af9edc9e9') <> 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = '_sync_planned_holds') <> 1 THEN
    RAISE EXCEPTION 'BOOKING_HOLD_NO_RESTORE_REVERSE_PREFLIGHT: 20270429100400 is not in place as applied';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public._sync_planned_holds(p_quote_id uuid, p_actor uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_quote quotes%ROWTYPE;
  v_line RECORD;
  v_holds_created integer := 0;
BEGIN
  -- Lock the quote row: draw_down_quote takes the same lock before touching
  -- the ledger/holds, so a rebuild can never interleave with a draw.
  SELECT * INTO v_quote FROM quotes
  WHERE id = p_quote_id AND deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    -- A deleted (or missing) booking holds nothing.
    UPDATE inventory_holds SET is_active = false, updated_at = now()
    WHERE source_id = p_quote_id AND hold_type = 'crop_program' AND is_active = true;
    RETURN 0;
  END IF;

  -- BOOKING CONFIDENCE (switch-on, Mason 2026-11-20 D3 / C2): only the Firm sections of a
  -- sent or revised booking hold stock. A draft holds nothing until it is sent; Maybe and blank
  -- (Just quoting) never hold. The Planned switch no longer decides.
  -- Only booking holds (crop_program) are this function's; any other hold naming the quote stays.
  IF v_quote.status NOT IN ('sent', 'revised') THEN
    UPDATE inventory_holds SET is_active = false, updated_at = now()
    WHERE source_id = p_quote_id AND hold_type = 'crop_program' AND is_active = true;
    RETURN 0;
  END IF;

  -- Rebuild from scratch (same DELETE semantics create_planned_holds used).
  DELETE FROM inventory_holds WHERE source_id = p_quote_id AND hold_type = 'crop_program' AND is_active = true;

  -- Booked minus drawn per Firm line (draw order in _booking_line_remaining).
  FOR v_line IN
    SELECT r.product_id, r.needed_by_date, r.remaining
      FROM _booking_line_remaining(p_quote_id) r
      JOIN quote_sections qs ON qs.id = r.section_id
     WHERE qs.confidence = 'firm' AND r.remaining > 0
     ORDER BY r.needed_by_date NULLS LAST, qs.sort_order, r.item_id
  LOOP
    INSERT INTO inventory_holds (
      product_id, customer_id, quantity, hold_type, source_id,
      notes, created_by, expires_at, is_active
    ) VALUES (
      v_line.product_id,
      v_quote.customer_id,
      v_line.remaining,
      'crop_program',
      p_quote_id,
      'Planned program hold for quote ' || v_quote.quote_number,
      COALESCE(p_actor, v_quote.created_by),
      v_line.needed_by_date + INTERVAL '14 days',
      true
    );
    v_holds_created := v_holds_created + 1;
  END LOOP;

  RETURN v_holds_created;
END;
$function$;
REVOKE ALL ON FUNCTION public._sync_planned_holds(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._sync_planned_holds(uuid, uuid) TO service_role;

DO $postflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.oid = to_regprocedure('public._sync_planned_holds(uuid,uuid)')
         AND md5(replace(p.prosrc, chr(13), '')) = 'a47aa62b2f323f7f53ad7acb7400484d'
         AND pg_get_userbyid(p.proowner) = 'postgres' AND p.prosecdef
         AND p.proconfig = ARRAY['search_path=public, pg_temp']
         AND ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                     FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1) = ARRAY['postgres', 'service_role']) <> 1 THEN
    RAISE EXCEPTION 'BOOKING_HOLD_NO_RESTORE_REVERSE_POSTFLIGHT: earlier definition not restored';
  END IF;
END;
$postflight$;
