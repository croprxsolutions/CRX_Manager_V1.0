-- Written 2026-12-15. Apply status is tracked in docs/reference/migrations.d/.
-- Release v0.5.0 live-apply review of 20270429060000_booking_draws_firm_first (migration-drift-reviewer H1, #3692):
--   H1: since 20270429060000, a booking line whose unit is not the product's stock unit (a legacy line, e.g. booked in
--       quarts for a product stocked in gallons) absorbs none of the booking's draws, because a stock-unit draw cannot be
--       taken off a line in another unit. So a Firm legacy line booked 10 with 4 drawn, holding 6 today, was rebuilt as
--       a hold of 10 by the next refresh: the 4 already drawn came back as held stock.
--       Fix (Taha, 2026-12-15, conservative): once a booking has a draw of a product, a refresh never raises what
--       that product's legacy lines hold over what is already drawn. Together they hold at most the larger of
--         (a) what the booking holds of the product now, less what this refresh gives its stock-unit lines (one legacy
--             line, the usual case: min(new figure, current hold)), and
--         (b) their booked quantity less the draws no stock-unit line takes (every draw _booking_line_remaining counts,
--             less what its stock-unit lines absorb).
--       (b) is the apply-review-3 fix (Sol HIGH): with (a) alone, a draw given back to a stock-unit line (a cancelled
--       job, an undone or reduced draw) came off the legacy lines instead (two stock-unit passes of 5 drawn by jobs,
--       a legacy pass of 10: cancelling one job left 10 held, not 15). With a given-back draw the larger bound never
--       falls below what the legacy lines held, and (b) never exceeds booked less drawn; where the bounds differ the
--       larger (the safer over-hold) wins.
--       Stock-unit lines, and legacy lines of a product with no draw on the booking, keep the 20270429060000 figures.
--       The cap is per product, not per line, because a hold row does not name its line, and an in-place hold change
--       (draw_down_quote takes a draw off the product's oldest hold row) can land on any line's row; per product it
--       cancels out exactly.
--   Known limits, by choice: a drawn legacy line grows only as far as (b) allows (booked quantity raised, section made
--   Firm, or the booking re-sent after going back to draft, when it holds nothing to start from). Where one product has
--   both kinds of line on a booking, a new draw taken by the stock-unit lines can shift up to that much of the hold onto
--   the legacy lines (the product total still never rises from a new draw). Correcting the line's unit to the stock
--   unit ends the cap for it. scripts/smoke/booking-draws-review.sql lists every legacy line.
--   M1 (live ledger ordering) is an apply-time check of the apply gate, not a change to this database.
-- Only _sync_planned_holds(uuid, uuid) changes; _booking_line_remaining keeps its 20270429060000 body. No stored hold
-- changes at install; each booking's next refresh applies the cap.
-- Apply after 20270429060000 in one transaction.
-- Rollback: scripts/smoke/booking-hold-no-restore-reverse.sql.
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE booking_hold_no_restore_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  IF to_regclass('pg_temp.booking_hold_no_restore_tx') IS NULL
     OR (SELECT transaction_id FROM pg_temp.booking_hold_no_restore_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'BOOKING_HOLD_NO_RESTORE_PREFLIGHT: run as one transaction';
  END IF;
  SELECT string_agg(e.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public._sync_planned_holds(uuid,uuid)', 'a47aa62b2f323f7f53ad7acb7400484d', true),
      ('public._booking_line_remaining(uuid)', '1e79a6f8ca90199ca4b675fc98636c71', false)
    ) AS e(sig, body_md5, secdef)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(e.sig)
   WHERE p.oid IS NULL
      OR md5(replace(p.prosrc, chr(13), '')) <> e.body_md5
      OR pg_get_userbyid(p.proowner) <> 'postgres' OR p.prosecdef IS DISTINCT FROM e.secdef
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                 FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1) IS DISTINCT FROM ARRAY['postgres', 'service_role']
      OR EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.is_grantable AND a.grantee <> p.proowner);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'BOOKING_HOLD_NO_RESTORE_PREFLIGHT: body, owner, search_path or grants wrong for: % (already applied, or changed since)', v_bad;
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = '_sync_planned_holds') <> 1
     OR to_regprocedure('public._unit_matches_stock_unit(text,text)') IS NULL THEN
    RAISE EXCEPTION 'BOOKING_HOLD_NO_RESTORE_PREFLIGHT: wrong overload set';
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
  v_before jsonb;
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

  -- What the booking holds of each product now (the legacy-unit cap below, #3692).
  SELECT COALESCE(jsonb_object_agg(h.product_id, h.quantity), '{}'::jsonb) INTO v_before
    FROM (SELECT product_id, SUM(quantity) AS quantity FROM inventory_holds
           WHERE source_id = p_quote_id AND hold_type = 'crop_program' AND is_active = true
           GROUP BY product_id) h;

  -- Rebuild from scratch (same DELETE semantics create_planned_holds used).
  DELETE FROM inventory_holds WHERE source_id = p_quote_id AND hold_type = 'crop_program' AND is_active = true;

  -- Booked minus drawn per Firm line (draw order in _booking_line_remaining).
  -- A line not in the stock unit absorbs no draw there. Once the booking has a draw of its product, such lines
  -- together hold at most the larger of: the product's hold now less this refresh's stock-unit lines of it; and their
  -- booked quantity less the draws no stock-unit line takes (so a draw given back to a stock-unit line never comes off them).
  FOR v_line IN
    WITH lines AS (
      SELECT * FROM _booking_line_remaining(p_quote_id)
    ),
    -- Every draw _booking_line_remaining counts (the same job filter; its body is pinned above), less what the
    -- stock-unit lines absorb (booked - remaining; a legacy line absorbs none): the draws only a legacy line can carry.
    spare AS (
      SELECT x.product_id,
             GREATEST(SUM(x.q) - COALESCE((SELECT SUM(l.booked - l.remaining) FROM lines l WHERE l.product_id = x.product_id), 0), 0) AS left_over
        FROM (SELECT d.product_id, COALESCE(d.quantity_drawn, 0) AS q FROM quote_product_draws d WHERE d.quote_id = p_quote_id
              UNION ALL
              SELECT d.product_id, COALESCE(d.quantity_drawn, 0) FROM job_product_draws d
               WHERE d.quote_id = p_quote_id AND NOT EXISTS (
                 SELECT 1 FROM jobs j JOIN job_chemicals c ON c.job_id = j.id JOIN products p ON p.id = c.product_id
                  WHERE j.id = d.job_id AND j.deleted_at IS NULL AND j.status IN ('scheduled', 'in_progress')
                    AND c.product_id = d.product_id AND c.customer_supplied IS NOT TRUE
                    AND c.quantity > 0
                    AND (NOT abs(c.quantity) < 'Infinity'::numeric
                         OR (field_app_priced_quantity(c.quantity, normalize_rate_unit(c.unit), p.inventory_unit, p.product_form) IS NULL
                             AND NOT _unit_matches_stock_unit(c.unit, coalesce(nullif(btrim(p.inventory_unit), ''), p.unit_size)))))) x
       GROUP BY x.product_id
    ),
    firm AS (
      SELECT r.item_id, r.product_id, r.needed_by_date, r.remaining, qs.sort_order AS s_sort,
             _unit_matches_stock_unit(qi.unit_size, COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size)) IS NOT TRUE
               AND (EXISTS (SELECT 1 FROM quote_product_draws d
                             WHERE d.quote_id = p_quote_id AND d.product_id = r.product_id AND d.quantity_drawn > 0)
                    OR EXISTS (SELECT 1 FROM job_product_draws d
                                WHERE d.quote_id = p_quote_id AND d.product_id = r.product_id AND d.quantity_drawn > 0)) AS capped
        FROM lines r
        JOIN quote_sections qs ON qs.id = r.section_id
        JOIN quote_items qi ON qi.id = r.item_id
        JOIN products p ON p.id = r.product_id
       WHERE qs.confidence = 'firm' AND r.remaining > 0
    ),
    room AS (
      SELECT f.*,
             GREATEST(COALESCE((v_before ->> f.product_id::text)::numeric, 0)
                        - COALESCE(SUM(f.remaining) FILTER (WHERE NOT f.capped) OVER (PARTITION BY f.product_id), 0),
                      COALESCE(SUM(f.remaining) FILTER (WHERE f.capped) OVER (PARTITION BY f.product_id), 0)
                        - COALESCE(s.left_over, 0),
                      0) AS room,
             COALESCE(SUM(f.remaining) FILTER (WHERE f.capped) OVER (PARTITION BY f.product_id
                        ORDER BY f.needed_by_date NULLS LAST, f.s_sort, f.item_id ROWS UNBOUNDED PRECEDING), 0)
               - f.remaining AS ahead
        FROM firm f LEFT JOIN spare s ON s.product_id = f.product_id
    ),
    held AS (
      SELECT room.product_id, room.needed_by_date, room.s_sort, room.item_id,
             CASE WHEN room.capped THEN LEAST(room.remaining, GREATEST(room.room - room.ahead, 0))
                  ELSE room.remaining END AS remaining
        FROM room
    )
    SELECT c.product_id, c.needed_by_date, c.remaining
      FROM held c
     WHERE c.remaining > 0
     ORDER BY c.needed_by_date NULLS LAST, c.s_sort, c.item_id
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
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(e.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public._sync_planned_holds(uuid,uuid)', '46991f72ae61735313b2b7cc8edcd785', true),
      ('public._booking_line_remaining(uuid)', '1e79a6f8ca90199ca4b675fc98636c71', false)
    ) AS e(sig, body_md5, secdef)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(e.sig)
   WHERE p.oid IS NULL
      OR md5(replace(p.prosrc, chr(13), '')) <> e.body_md5
      OR pg_get_userbyid(p.proowner) <> 'postgres' OR p.prosecdef IS DISTINCT FROM e.secdef
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                 FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1) IS DISTINCT FROM ARRAY['postgres', 'service_role']
      OR EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.is_grantable AND a.grantee <> p.proowner);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'BOOKING_HOLD_NO_RESTORE_POSTFLIGHT: body, owner, search_path or grants wrong for: %', v_bad;
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = '_sync_planned_holds') <> 1
     OR has_function_privilege('authenticated', 'public._sync_planned_holds(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public._sync_planned_holds(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'BOOKING_HOLD_NO_RESTORE_POSTFLIGHT: wrong overload set or grants';
  END IF;
END;
$postflight$;
