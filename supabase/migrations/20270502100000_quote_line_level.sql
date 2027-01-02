-- ============================================================================
-- 20270502100000_quote_line_level
-- Firm / Maybe / Just quoting per quote line, changed on a sent booking without a re-send (Mason, 2026-12-20:
-- "the customer commits to only 4 of 8 products now but may need the other 4 in season").
-- STATUS: LOCAL CANDIDATE — NOT APPLIED. Main restamps at merge time.
-- ============================================================================
-- WHAT:
--   1. quote_items.confidence: NULL = the line follows its section's level (every existing line); 'firm' / 'maybe' =
--      this line's own level; 'none' = this line is Just quoting inside a Firm or Maybe section.
--      Effective level everywhere: NULLIF(COALESCE(qi.confidence, qs.confidence), 'none').
--   2. set_quote_line_levels: an admin or the booking's own rep sets lines' levels on a draft, sent or revised quote.
--      No new version, no status change, prices untouched; the row version moves once so an open draw window
--      reloads. A line with any draw is refused. Holds re-sync at once; a short product is saved with a warning
--      naming the growers whose holds use the stock. Each change is logged (source 'line').
--      A booking that was rolled over takes no line-level change, up or down, until the new booking's first Send.
--   3. Readers switch from the section level to the effective level, nothing else changed:
--      _booking_line_remaining (draw order: Firm first; a job draw comes off its section's Firm or Maybe lines only),
--      _sync_planned_holds (holds follow Firm), get_purchasing_plan (committed vs shown), rollover (3b: its draw split
--      reads the old booking's line levels; the new season's lines start at their section's level), the Firm quantity a rollover records (3c) and the nightly expiry (3d: a booking with a
--      Firm line stays open). md5 pinned before and after.
-- NOT CHANGED: save_quote (it re-inserts kept lines under their ids; two triggers carry a line's own level across
--   that in the same section, 1b; a line under a new id or in a new section starts at its section's level; when the
--   save changes the booking's customer a trigger on quotes puts every line back at its section's level, or refuses
--   the save while a line with its own level has a draw, 1c), quote PDF and grower view, prices, versions, draws.
--   Restoring an older version rebuilds every section anew, so its lines start at their section's level
--   (version snapshots never held line levels); a duplicate's copy starts blank as before.
-- ROLLBACK: scripts/smoke/quote-line-level-reverse.sql (refuses unless these bodies are still in place).
-- Proof: scripts/smoke/prove-quote-line-level-real-schema.mjs.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE quote_line_level_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.quote_line_level_tx') IS NULL THEN
    RAISE EXCEPTION 'QUOTE_LINE_LEVEL_PREFLIGHT: apply this file as one transaction';
  ELSIF (SELECT transaction_id FROM pg_temp.quote_line_level_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'QUOTE_LINE_LEVEL_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'quote_items' AND column_name = 'confidence')
     OR to_regprocedure('public.set_quote_line_levels(uuid,jsonb,uuid,text,bigint)') IS NOT NULL THEN
    RAISE EXCEPTION 'QUOTE_LINE_LEVEL_PREFLIGHT: already applied';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (VALUES
        ('public._booking_line_remaining(uuid)', '1e79a6f8ca90199ca4b675fc98636c71'),
        ('public._sync_planned_holds(uuid,uuid)', 'a47aa62b2f323f7f53ad7acb7400484d'),
        ('public.get_purchasing_plan(integer)', '10bc300591ca2252c0114ab147d20fa5'),
        ('public._rollover_quote_to_season_replay_impl_20261015(uuid,integer,uuid,text)', 'c9307649ef39e20f49964ecf1b86e43b'),
        ('public._rollover_firm_qty_20270417(uuid)', '1cefc5d1ce7812d741874f433fddd4a7'),
        ('public.auto_expire_quotes(text)', '3e90e26e3b86d442f1fa1274c684efef')) AS pin(sig, body_md5)
      LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
  ) OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
         AND proname IN ('_booking_line_remaining', '_sync_planned_holds', 'get_purchasing_plan',
                         '_rollover_quote_to_season_replay_impl_20261015', '_rollover_firm_qty_20270417', 'auto_expire_quotes')) <> 6 THEN
    RAISE EXCEPTION 'QUOTE_LINE_LEVEL_PREFLIGHT: a re-emitted body is not the one this file was written against';
  END IF;
END
$preflight$;

-- Grants of the re-emitted functions must come through unchanged.
CREATE TEMP TABLE quote_line_level_acl ON COMMIT DROP AS
  SELECT p.oid, p.proacl::text AS acl FROM pg_proc p
   WHERE p.oid IN ('public._booking_line_remaining(uuid)'::regprocedure, 'public._sync_planned_holds(uuid,uuid)'::regprocedure,
                   'public.get_purchasing_plan(integer)'::regprocedure,
                   'public._rollover_quote_to_season_replay_impl_20261015(uuid,integer,uuid,text)'::regprocedure,
                   'public._rollover_firm_qty_20270417(uuid)'::regprocedure, 'public.auto_expire_quotes(text)'::regprocedure);

-- 1. The line's own level.
ALTER TABLE public.quote_items ADD COLUMN confidence text NULL
  CONSTRAINT quote_items_confidence_check CHECK (confidence IN ('firm', 'maybe', 'none'));
COMMENT ON COLUMN public.quote_items.confidence IS
  'This line''s own booking level. NULL = its section''s level; firm / maybe = its own; none = Just quoting. '
  'Effective level: NULLIF(COALESCE(quote_items.confidence, quote_sections.confidence), ''none''). Written only by set_quote_line_levels; '
  'a save''s triggers carry it across the save and clear it when the booking''s customer changes.';
-- Column-carved table (20261022101000): screens read the level; only the RPC writes it (no UPDATE grant).
GRANT SELECT (confidence) ON public.quote_items TO authenticated;
GRANT REFERENCES (confidence) ON public.quote_items TO authenticated;

-- IF NOT EXISTS: the rollback keeps this column (and the history in it), so a re-apply after a rollback must not fail.
ALTER TABLE public.quote_section_confidence_changes ADD COLUMN IF NOT EXISTS item_id uuid NULL;
COMMENT ON COLUMN public.quote_section_confidence_changes.item_id IS
  'Set on a line''s own level change (source ''line''); NULL for a section change. No foreign key: the log outlives the line.';
ALTER TABLE public.quote_section_confidence_changes DROP CONSTRAINT quote_section_confidence_changes_source_check,
  ADD CONSTRAINT quote_section_confidence_changes_source_check CHECK (source IN ('save', 'switch_on', 'likely_to_maybe', 'rollover', 'line'));


-- 1b. A save keeps each line's own level. save_quote deletes a booking's sections (its lines go by cascade) and
--     re-inserts the lines it keeps under the same ids, without this column. The delete stashes a set level in a
--     transaction-local setting (an API caller runs one function per transaction and cannot set it first); the
--     re-insert of the same id, quote, section and product restores it (save keeps section ids; it can also reuse a
--     prior line's id for the same product in another section, such as a duplicate's copy). A line under a new id or
--     in another section (a duplicate's copy, a restored version, whose sections are new) starts at its section's level.
CREATE FUNCTION public._quote_line_level_stash() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM set_config('crx.quote_line_level_stash',
    (COALESCE(NULLIF(current_setting('crx.quote_line_level_stash', true), ''), '{}')::jsonb
      || jsonb_build_object(OLD.id::text, jsonb_build_object('q', OLD.quote_id, 's', OLD.section_id, 'p', OLD.product_id, 'c', OLD.confidence)))::text,
    true);
  RETURN OLD;
END;
$function$;
CREATE FUNCTION public._quote_line_level_restore() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_kept jsonb := COALESCE(NULLIF(current_setting('crx.quote_line_level_stash', true), ''), '{}')::jsonb -> NEW.id::text;
BEGIN
  IF v_kept IS NOT NULL AND (v_kept ->> 'q')::uuid = NEW.quote_id AND (v_kept ->> 's')::uuid = NEW.section_id
     AND (v_kept ->> 'p')::uuid IS NOT DISTINCT FROM NEW.product_id THEN
    NEW.confidence := v_kept ->> 'c';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._quote_line_level_stash(), public._quote_line_level_restore() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER quote_items_line_level_stash BEFORE DELETE ON public.quote_items
  FOR EACH ROW WHEN (OLD.confidence IS NOT NULL) EXECUTE FUNCTION public._quote_line_level_stash();
CREATE TRIGGER quote_items_line_level_restore BEFORE INSERT ON public.quote_items
  FOR EACH ROW WHEN (NEW.confidence IS NULL) EXECUTE FUNCTION public._quote_line_level_restore();

-- 1c. A save that changes the booking's customer leaves no line its own level (Taha, 24 Dec; Sol r6, r7 HIGH 3): a
--     level chosen for one grower would hold stock for the next, also on a line re-added under a removed line's id.
--     save_quote re-inserts the lines (1b restores their levels), then writes the customer, then rebuilds holds; this
--     runs at the customer write, so the holds follow the sections alone. Each line whose level moves is logged.
--     Not while a draw could move (Sol r8 HIGH 3; Taha, 24 Dec): putting a line back at its section's level can move
--     what an order or job already took onto another line and under-hold the new grower, which the chips refuse
--     (LINE_ALREADY_DRAWN, LINE_DRAW_WOULD_MOVE in set_quote_line_levels). _booking_line_remaining splits draws per
--     product, so a draw can move only among the lines of a product that has one. The test here is wider than the
--     chips': a line with its own level, of a product this booking has an order or job draw on, or named by an open
--     order. The whole save is then refused and nothing is reset. A level this same save already dropped counts as
--     well (the line moved to another section, or sent without its id): it is read from 1b's stash.
CREATE FUNCTION public._quote_line_level_customer_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM quote_items qi
              WHERE qi.quote_id = NEW.id AND qi.confidence IS NOT NULL
                AND (EXISTS (SELECT 1 FROM quote_product_draws d
                              WHERE d.quote_id = NEW.id AND d.product_id = qi.product_id AND COALESCE(d.quantity_drawn, 0) <> 0)
                     OR EXISTS (SELECT 1 FROM job_product_draws d
                                 WHERE d.quote_id = NEW.id AND d.product_id = qi.product_id AND COALESCE(d.quantity_drawn, 0) <> 0)
                     OR EXISTS (SELECT 1 FROM order_items oi JOIN orders o ON o.id = oi.order_id
                                 WHERE oi.quote_item_id = qi.id AND o.deleted_at IS NULL AND o.status NOT IN ('cancelled', 'voided'))))
     OR EXISTS (SELECT 1
                  FROM jsonb_each(COALESCE(NULLIF(current_setting('crx.quote_line_level_stash', true), ''), '{}')::jsonb) k
                 WHERE (k.value ->> 'q')::uuid = NEW.id AND (k.value ->> 'c') IS NOT NULL
                   AND (EXISTS (SELECT 1 FROM quote_product_draws d
                                 WHERE d.quote_id = NEW.id AND d.product_id = (k.value ->> 'p')::uuid AND COALESCE(d.quantity_drawn, 0) <> 0)
                        OR EXISTS (SELECT 1 FROM job_product_draws d
                                    WHERE d.quote_id = NEW.id AND d.product_id = (k.value ->> 'p')::uuid AND COALESCE(d.quantity_drawn, 0) <> 0)
                        OR EXISTS (SELECT 1 FROM order_items oi JOIN orders o ON o.id = oi.order_id
                                    WHERE oi.quote_item_id = k.key::uuid AND o.deleted_at IS NULL AND o.status NOT IN ('cancelled', 'voided')))) THEN
    RAISE EXCEPTION 'CUSTOMER_CHANGE_LINE_DRAWN: This booking already has an order or job for a product on a line with its own level, so its customer cannot change. Make a new booking for the other customer.'
      USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO quote_section_confidence_changes (quote_id, section_id, section_name, from_level, to_level, changed_by, source, item_id)
  SELECT qi.quote_id, qs.id, COALESCE(qs.section_name, ''), NULLIF(qi.confidence, 'none'), NULLIF(qs.confidence, 'none'), auth.uid(), 'line', qi.id
    FROM quote_items qi JOIN quote_sections qs ON qs.id = qi.section_id
   WHERE qi.quote_id = NEW.id AND NULLIF(qi.confidence, 'none') IS DISTINCT FROM NULLIF(qs.confidence, 'none')
     AND qi.confidence IS NOT NULL;
  UPDATE quote_items SET confidence = NULL WHERE quote_id = NEW.id AND confidence IS NOT NULL;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public._quote_line_level_customer_change() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER quotes_line_level_customer_change AFTER UPDATE OF customer_id ON public.quotes
  FOR EACH ROW WHEN (OLD.customer_id IS DISTINCT FROM NEW.customer_id) EXECUTE FUNCTION public._quote_line_level_customer_change();

-- 3. Readers follow the effective level.
CREATE OR REPLACE FUNCTION public._booking_line_remaining(p_quote_id uuid)
RETURNS TABLE (item_id uuid, section_id uuid, product_id uuid, needed_by_date date, booked numeric, remaining numeric)
LANGUAGE sql STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH li AS (
    SELECT qi.id AS item_id, qi.section_id, qi.product_id, qs.needed_by_date,
           COALESCE(qs.sort_order, 0) AS s_sort, COALESCE(qi.sort_order, 0) AS i_sort,
           qi.total_units_needed AS booked_qty,
           CASE WHEN _unit_matches_stock_unit(qi.unit_size, COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size))
                THEN qi.total_units_needed ELSE 0 END AS qty,
           CASE NULLIF(COALESCE(qi.confidence, qs.confidence), 'none') WHEN 'firm' THEN 0 WHEN 'maybe' THEN 1 ELSE 2 END AS draw_order
      FROM quote_items qi
      JOIN products p ON p.id = qi.product_id
      JOIN quote_sections qs ON qs.id = qi.section_id
     WHERE qi.quote_id = p_quote_id AND qi.product_id IS NOT NULL AND qi.total_units_needed > 0
  ),
  -- A price draw may contain a raw fallback from a job edit. Match Purchasing: an
  -- active job with an unconvertible line never releases a booking's stock. A blank
  -- unit is the stock unit; a completed job's draw counts, since its stock left the shed.
  stock_draws AS (
    SELECT d.* FROM job_product_draws d
     WHERE d.quote_id = p_quote_id AND NOT EXISTS (
       SELECT 1 FROM jobs j JOIN job_chemicals c ON c.job_id = j.id JOIN products p ON p.id = c.product_id
        WHERE j.id = d.job_id AND j.deleted_at IS NULL AND j.status IN ('scheduled', 'in_progress')
          AND c.product_id = d.product_id AND c.customer_supplied IS NOT TRUE
          AND c.quantity > 0
          AND (NOT abs(c.quantity) < 'Infinity'::numeric
               OR (field_app_priced_quantity(c.quantity, normalize_rate_unit(c.unit), p.inventory_unit, p.product_form) IS NULL
                   AND NOT _unit_matches_stock_unit(c.unit, coalesce(nullif(btrim(p.inventory_unit), ''), p.unit_size)))))
  ),
  jd AS (
    SELECT j.quote_section_id AS section_id, d.product_id, SUM(d.quantity_drawn) AS drawn
      FROM stock_draws d
      JOIN jobs j ON j.id = d.job_id
      -- T1.1: any section; only its Firm or Maybe lines take the draw (s1), the rest goes to the shared pool.
      JOIN quote_sections s ON s.id = j.quote_section_id AND s.quote_id = d.quote_id
     WHERE d.quote_id = p_quote_id
     GROUP BY 1, 2
  ),
  dt AS (
    SELECT x.product_id, SUM(x.q) AS total
      FROM (SELECT d.product_id, COALESCE(d.quantity_drawn, 0) AS q FROM quote_product_draws d WHERE d.quote_id = p_quote_id
            UNION ALL
            SELECT d.product_id, COALESCE(d.quantity_drawn, 0) FROM stock_draws d) x
     GROUP BY 1
  ),
  s1 AS (
    -- A job draw comes off its own section's Firm or Maybe lines only: a Just quoting line holds nothing to take.
    SELECT li.*,
           CASE WHEN li.draw_order < 2 THEN
             li.qty - LEAST(li.qty, GREATEST(0, COALESCE(jd.drawn, 0)
               - (SUM(CASE WHEN li.draw_order < 2 THEN li.qty ELSE 0 END)
                    OVER (PARTITION BY li.section_id, li.product_id ORDER BY li.i_sort, li.item_id
                          ROWS UNBOUNDED PRECEDING) - li.qty)))
           ELSE li.qty END AS rem1
      FROM li LEFT JOIN jd ON jd.section_id = li.section_id AND jd.product_id = li.product_id
  ),
  s2 AS (
    SELECT s1.*, GREATEST(COALESCE(dt.total, 0) - SUM(s1.qty - s1.rem1) OVER (PARTITION BY s1.product_id), 0) AS pool
      FROM s1 LEFT JOIN dt ON dt.product_id = s1.product_id
  )
  SELECT s2.item_id, s2.section_id, s2.product_id, s2.needed_by_date, s2.booked_qty,
         s2.booked_qty - s2.qty + s2.rem1 - LEAST(s2.rem1, GREATEST(0, s2.pool
           - (SUM(s2.rem1) OVER (PARTITION BY s2.product_id
                                 ORDER BY s2.draw_order, s2.needed_by_date DESC NULLS LAST, s2.s_sort DESC, s2.i_sort DESC, s2.item_id DESC
                                 ROWS UNBOUNDED PRECEDING) - s2.rem1)))
    FROM s2;
$function$;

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
  -- sent or revised booking hold stock. A line's own level (quote_items.confidence, T1.1) overrides its section's. A draft holds nothing until it is sent; Maybe and blank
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
      JOIN quote_items qi ON qi.id = r.item_id
     WHERE NULLIF(COALESCE(qi.confidence, qs.confidence), 'none') = 'firm' AND r.remaining > 0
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

CREATE OR REPLACE FUNCTION public.get_purchasing_plan(p_months_ahead integer DEFAULT 6)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM profiles
     WHERE id = auth.uid() AND is_active = true AND role IN ('admin', 'sales_rep')
  ) THEN
    RAISE EXCEPTION 'Access denied: admin or sales_rep role required' USING ERRCODE = '42501';
  END IF;
  -- #2388 Sol HIGH 2: Settings > Page Access is enforced here too; a rep with the Inventory page turned off is refused.
  PERFORM public._require_page_access('inventory');

  RETURN (
  WITH
  prm AS (
    SELECT t.today, t.months,
           -- Impossible stored values are skipped and flagged (Mason, 2026-11-22): a date outside 2000-2099, or a
           -- quantity that is not a finite number. The row (or only its date) leaves the math and is listed in check_data.
           '2000-01-01'::date AS d_lo, '2099-12-31'::date AS d_hi,
           (date_trunc('month', t.today) + make_interval(months => t.months) - interval '1 day')::date AS horizon_end,
           COALESCE((SELECT CASE WHEN btrim(a.setting_value) ~ '^[0-9]{1,3}$' AND btrim(a.setting_value)::int <= 120
                                 THEN btrim(a.setting_value)::int END
                       FROM app_settings a WHERE a.setting_key = 'purchasing_lead_days'
                      ORDER BY a.updated_at DESC NULLS LAST LIMIT 1), 14) AS lead_days
      FROM (SELECT (now() AT TIME ZONE 'America/Chicago')::date AS today,
                   LEAST(GREATEST(COALESCE(p_months_ahead, 6), 1), 12) AS months) t
  ),
  -- Timing windows: a missing, invalid or impossible month-day falls back to that timing's default.
  win_json AS (
    SELECT CASE WHEN pg_input_is_valid(a.setting_value, 'jsonb') THEN a.setting_value::jsonb END AS j
      FROM app_settings a WHERE a.setting_key = 'booking_timing_windows'
     ORDER BY a.updated_at DESC NULLS LAST LIMIT 1
  ),
  -- A window is taken from settings only when both its start and end are valid (as the Quote Builder's
  -- parseTimingWindows does); otherwise both fall back to that timing's default.
  win AS (
    SELECT d.timing, d.dflt_start, d.dflt_end,
           bool_and(CASE WHEN x.v ~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'
                         THEN substr(x.v, 4, 2)::int
                              <= extract(day from make_date(2001, substr(x.v, 1, 2)::int, 1) + interval '1 month - 1 day')::int
                         ELSE false END) AS ok,
           max(x.v) FILTER (WHERE x.k = 'start') AS start_md,
           max(x.v) FILTER (WHERE x.k = 'end') AS end_md
      FROM (VALUES ('pre_plant', '03-01', '05-15'), ('in_season', '05-16', '07-15'), ('late_summer', '07-16', '09-15'))
             d(timing, dflt_start, dflt_end)
      CROSS JOIN (VALUES ('start'), ('end')) k(k)
      LEFT JOIN win_json w ON true
      CROSS JOIN LATERAL (
        SELECT k.k, CASE WHEN jsonb_typeof(w.j) = 'object' AND jsonb_typeof(w.j -> d.timing) = 'object'
                              AND jsonb_typeof(w.j -> d.timing -> k.k) = 'string'
                         THEN w.j -> d.timing ->> k.k END AS v
      ) x
     GROUP BY d.timing, d.dflt_start, d.dflt_end
  ),
  win_end AS (
    SELECT timing,
           CASE WHEN COALESCE(ok, false) THEN start_md ELSE dflt_start END AS start_md,
           CASE WHEN COALESCE(ok, false) THEN end_md ELSE dflt_end END AS end_md
      FROM win
  ),
  -- Bookings that still promise product: their lines are the reservation.
  eq AS (
    SELECT q.id, q.quote_number, q.customer_id
      FROM quotes q
     WHERE q.deleted_at IS NULL
       AND (q.status IN ('sent', 'revised')
            -- A draft Planned booking counts exactly like a sent one (Mason, 2026-11-21, decision 2).
            OR (q.status = 'draft' AND q.is_planned IS TRUE)
            -- #1990 Sol: a soft-deleted order no longer stands for the booking (as 20270128140000 counts it), unless
            -- product was drawn from the booking (a voided whole conversion keeps its draw: the booking stays converted).
            OR (q.status = 'accepted' AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.quote_id = q.id
                  AND (o.deleted_at IS NULL OR EXISTS (SELECT 1 FROM quote_product_draws d WHERE d.quote_id = q.id AND d.quantity_drawn > 0
                                     AND d.quantity_drawn < 'Infinity'::numeric)))))
  ),
  bla AS (
    SELECT qi.id AS item_id, eq.id AS quote_id, qi.product_id, s.id AS section_id,
           -- An impossible date ('infinity', or outside 2000-2099) counts as no date (listed in check_data).
           CASE WHEN s.needed_by_date BETWEEN (SELECT d_lo FROM prm) AND (SELECT d_hi FROM prm) THEN s.needed_by_date END AS needed_by_date,
           s.timing, NULLIF(COALESCE(qi.confidence, s.confidence), 'none') AS confidence, COALESCE(s.sort_order, 0) AS s_sort, COALESCE(qi.sort_order, 0) AS i_sort,
           GREATEST(COALESCE(qi.total_units_needed, 0), 0) AS qty,
           -- A line saved in a unit that no longer matches the stock unit is set aside (Mason, 2026-11-18):
           -- listed under Check units only; it absorbs no draw and covers no hold.
           NOT _unit_matches_stock_unit(qi.unit_size, COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size)) AS unit_problem
      FROM eq
      JOIN quote_items qi ON qi.quote_id = eq.id
      JOIN products p ON p.id = qi.product_id
      LEFT JOIN quote_sections s ON s.id = qi.section_id
     WHERE qi.product_id IS NOT NULL AND abs(COALESCE(qi.total_units_needed, 0)) < 'Infinity'::numeric
  ),
  bl AS (
    SELECT * FROM bla WHERE NOT bla.unit_problem
  ),
  -- Active job lines, with the reservation engine's own quantity (20261107070000).
  jcl AS (
    SELECT jc.id AS line_id, jc.job_id, jc.product_id,
           -- An impossible job date counts as today, so the line is never bought late (listed in check_data).
           CASE WHEN j.job_date BETWEEN (SELECT d_lo FROM prm) AND (SELECT d_hi FROM prm) THEN j.job_date ELSE (SELECT today FROM prm) END AS job_date,
           j.quote_id, j.quote_section_id, j.customer_id,
           COALESCE(field_app_priced_quantity(jc.quantity, normalize_rate_unit(jc.unit), p.inventory_unit, p.product_form), jc.quantity) AS qty,
           (field_app_priced_quantity(jc.quantity, normalize_rate_unit(jc.unit), p.inventory_unit, p.product_form) IS NULL
            AND NOT _unit_matches_stock_unit(jc.unit, COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size))) AS unit_problem
      FROM jobs j
      JOIN job_chemicals jc ON jc.job_id = j.id
      JOIN products p ON p.id = jc.product_id
     WHERE j.deleted_at IS NULL AND j.status IN ('scheduled', 'in_progress')
       AND jc.customer_supplied IS NOT TRUE AND COALESCE(jc.quantity, 0) > 0 AND abs(jc.quantity) < 'Infinity'::numeric
  ),
  -- The shed holds max(actual, rounded draw) once per job/product. Attribute
  -- only a rounding difference to the first line. Never inflate demand to a stale draw.
  job_need AS (
    SELECT x.*, x.qty + CASE WHEN x.line_no = 1 AND NOT x.has_problem AND d.quantity_drawn > x.total_qty
                                  AND d.quantity_drawn <= ceil(x.total_qty * 100) / 100
                             THEN d.quantity_drawn - x.total_qty ELSE 0 END AS need
      FROM (SELECT jcl.*, SUM(qty) OVER w AS total_qty, bool_or(unit_problem) OVER w AS has_problem,
                   ROW_NUMBER() OVER (w ORDER BY line_id) AS line_no
              FROM jcl
              WINDOW w AS (PARTITION BY job_id, product_id)) x
      LEFT JOIN job_product_draws d ON d.job_id = x.job_id AND d.product_id = x.product_id AND d.quote_id = x.quote_id
  ),
  -- Draws. A job draw belongs to the job's section when that section is on the same booking;
  -- an order draw (quote_product_draws) never records a section. An active job whose line for
  -- the product cannot be converted (Check units, not counted) draws nothing here, so the
  -- booking's demand stays counted instead of vanishing into an uncounted job.
  -- An active job with a line of the product holding an impossible quantity (skipped, flagged): its draw counts
  -- only up to its valid lines of the product, so the booking never loses demand the job no longer carries.
  jd AS (
    SELECT x.quote_id, x.product_id, x.section_id,
           CASE WHEN x.cap IS NULL THEN x.q
                ELSE LEAST(x.q, GREATEST(0, x.cap - (SUM(x.q) OVER (PARTITION BY x.job_id, x.product_id
                                                                   ORDER BY x.id ROWS UNBOUNDED PRECEDING) - x.q))) END AS qty
      FROM (SELECT jpd.id, jpd.job_id, jpd.quote_id, jpd.product_id, s.id AS section_id,
                   COALESCE(jpd.quantity_drawn, 0) AS q,
                   CASE WHEN j.deleted_at IS NULL AND j.status IN ('scheduled', 'in_progress')
                         AND EXISTS (SELECT 1 FROM job_chemicals jc WHERE jc.job_id = jpd.job_id AND jc.product_id = jpd.product_id
                                        AND jc.customer_supplied IS NOT TRUE
                                        AND NOT abs(COALESCE(jc.quantity, 0)) < 'Infinity'::numeric)
                        THEN COALESCE((SELECT SUM(jcl.qty) FROM jcl
                                        WHERE jcl.job_id = jpd.job_id AND jcl.product_id = jpd.product_id), 0) END AS cap
              FROM job_product_draws jpd
              JOIN eq ON eq.id = jpd.quote_id
              JOIN jobs j ON j.id = jpd.job_id
              -- T1.1: any section; only its Firm or Maybe lines take the draw (s1).
              LEFT JOIN quote_sections s ON s.id = j.quote_section_id AND s.quote_id = jpd.quote_id
             WHERE NOT EXISTS (SELECT 1 FROM jcl WHERE jcl.job_id = jpd.job_id AND jcl.product_id = jpd.product_id AND jcl.unit_problem)
               AND abs(COALESCE(jpd.quantity_drawn, 0)) < 'Infinity'::numeric) x
  ),
  alld AS (
    SELECT qpd.quote_id, qpd.product_id, NULL::uuid AS section_id, COALESCE(qpd.quantity_drawn, 0) AS qty
      FROM quote_product_draws qpd JOIN eq ON eq.id = qpd.quote_id
     WHERE abs(COALESCE(qpd.quantity_drawn, 0)) < 'Infinity'::numeric
    UNION ALL
    SELECT quote_id, product_id, section_id, qty FROM jd
  ),
  dt AS (
    SELECT quote_id, product_id, SUM(qty) AS total,
           COALESCE(SUM(qty) FILTER (WHERE section_id IS NULL), 0) AS unknown
      FROM alld GROUP BY quote_id, product_id
  ),
  kd AS (
    SELECT quote_id, product_id, section_id, SUM(qty) AS drawn
      FROM jd WHERE section_id IS NOT NULL GROUP BY quote_id, product_id, section_id
  ),
  -- Step 1: a job draw comes off its own Firm or Maybe section first.
  s1 AS (
    SELECT bl.*,
           CASE WHEN bl.confidence IN ('firm', 'maybe') THEN
             bl.qty - LEAST(bl.qty, GREATEST(0, COALESCE(kd.drawn, 0)
               - (SUM(CASE WHEN bl.confidence IN ('firm', 'maybe') THEN bl.qty ELSE 0 END)
                    OVER (PARTITION BY bl.quote_id, bl.product_id, bl.section_id
                          ORDER BY bl.i_sort, bl.item_id ROWS UNBOUNDED PRECEDING) - bl.qty)))
           ELSE bl.qty END AS rem1
      FROM bl
      LEFT JOIN kd ON kd.quote_id = bl.quote_id AND kd.product_id = bl.product_id AND kd.section_id = bl.section_id
  ),
  ap1 AS (
    SELECT quote_id, product_id, SUM(qty - rem1) AS applied, SUM(qty) AS booked FROM s1 GROUP BY quote_id, product_id
  ),
  -- Step 2: every other draw (order draws, and job draws beyond their section) comes off the
  -- LATEST-needed lines first. Totals stay exact and needs can only move earlier, so the plan
  -- never buys short or late while the real section of an order draw is unknown (Phase B records it).
  -- Undated lines come off last, so a Firm line with no date stays on the needs-a-date list.
  -- A price-only section cannot absorb a draw against another pass.
  -- Shared draws still come off Maybe before Firm in this conservative buying estimate.
  s2a AS (
    SELECT s1.*, GREATEST(COALESCE(dt.total, 0) - COALESCE(ap1.applied, 0), 0) AS pool
      FROM s1
      LEFT JOIN dt ON dt.quote_id = s1.quote_id AND dt.product_id = s1.product_id
      LEFT JOIN ap1 ON ap1.quote_id = s1.quote_id AND ap1.product_id = s1.product_id
     WHERE s1.confidence IN ('firm', 'maybe')
  ),
  s2 AS (
    SELECT s2a.*,
           s2a.rem1 - LEAST(s2a.rem1, GREATEST(0, s2a.pool
             - (SUM(s2a.rem1) OVER (PARTITION BY s2a.quote_id, s2a.product_id
                                    ORDER BY CASE s2a.confidence WHEN 'maybe' THEN 0 ELSE 1 END,
                                             s2a.needed_by_date DESC NULLS LAST, s2a.s_sort DESC, s2a.i_sort DESC, s2a.item_id DESC
                                    ROWS UNBOUNDED PRECEDING) - s2a.rem1))) AS rem
      FROM s2a
  ),
  -- Over-drawn: drawn beyond every line of the product, set-aside lines included (a draw against a line
  -- set aside for its unit is not over-drawn: that line is listed under Check units until it is fixed).
  bkall AS (SELECT quote_id, product_id, SUM(qty) AS booked FROM bla GROUP BY quote_id, product_id),
  overdrawn AS (
    SELECT dt.quote_id, dt.product_id, dt.total - COALESCE(bk.booked, 0) AS qty
      FROM dt LEFT JOIN bkall bk ON bk.quote_id = dt.quote_id AND bk.product_id = dt.product_id
     WHERE dt.total > COALESCE(bk.booked, 0)
  ),
  onhand AS (
    SELECT i.product_id, SUM(COALESCE(i.quantity_available, 0)) AS qty
      FROM inventory i WHERE i.location = 'Main Warehouse'
       AND abs(COALESCE(i.quantity_available, 0)) < 'Infinity'::numeric  -- not real stock: NaN or +/- infinity
     GROUP BY i.product_id
  ),
  -- Live holds. An expired hold reserves nothing (as in the inventory position, 20261204100000).
  -- 'manual': committed, today. 'ignored': a crop-program hold whose booking is counted and has a line of the
  -- product (any line: zero, set aside or drawn), or a job hold whose active job has a line of the product;
  -- the booking or job line is the reservation, so its hold rows are never read. 'shelf': every other hold
  -- (booking or job gone, closed, converted, or without a line of the product): shelf stock only.
  hraw AS (
    SELECT ih.id AS hold_id, ih.product_id, ih.quantity, ih.customer_id, ih.hold_type,
           CASE WHEN ih.hold_type = 'manual' THEN 'manual'
                WHEN ih.hold_type = 'crop_program'
                 AND EXISTS (SELECT 1 FROM eq WHERE eq.id = ih.source_id)
                  THEN 'ignored'  -- a counted booking's own holds, with no exception: its lines are the reservation
                WHEN ih.hold_type = 'job'
                 AND EXISTS (SELECT 1 FROM jobs j
                              WHERE j.id = ih.source_id AND j.deleted_at IS NULL AND j.status IN ('scheduled', 'in_progress'))
                  THEN 'ignored'  -- an active job's own holds: its lines are the reservation
                ELSE 'shelf'
           END AS hold_use
      FROM inventory_holds ih
     WHERE ih.is_active = true AND ih.quantity > 0 AND ih.quantity < 'Infinity'::numeric  -- (also excludes NaN)
       -- An impossible expiry (outside 2000-2099) counts as no expiry, so the hold is never dropped (flagged).
       AND (ih.expires_at IS NULL OR ih.expires_at >= (SELECT today FROM prm)
            OR NOT ih.expires_at BETWEEN (SELECT d_lo FROM prm) AND (SELECT d_hi FROM prm))
       AND ih.hold_type IN ('manual', 'crop_program', 'job')
  ),
  po AS (
    SELECT poi.product_id, poi.id AS line_id, p.id AS po_id, p.po_number, p.status, p.expected_delivery_date AS raw_date,
           poi.quantity_ordered - COALESCE(poi.quantity_received, 0) AS qty,
           CASE WHEN p.status = 'draft' THEN 'draft'
                WHEN p.expected_delivery_date IS NULL THEN 'undated'
                WHEN p.expected_delivery_date < prm.today THEN 'late'
                ELSE 'counted' END AS flag,
           GREATEST(p.expected_delivery_date, prm.today) AS eff_date
      FROM purchase_order_items poi
      JOIN purchase_orders p ON p.id = poi.purchase_order_id
      CROSS JOIN prm
     WHERE p.status IN ('draft', 'submitted', 'partially_received') AND poi.product_id IS NOT NULL
       AND poi.quantity_ordered - COALESCE(poi.quantity_received, 0) > 0
       AND poi.quantity_ordered - COALESCE(poi.quantity_received, 0) < 'Infinity'::numeric  -- (also excludes NaN)
       -- An impossible date (+/- infinity, or outside 2000-2099): the PO is not counted (listed in check_data).
       AND (p.expected_delivery_date IS NULL OR p.expected_delivery_date BETWEEN prm.d_lo AND prm.d_hi)
  ),
  -- Records holding an impossible value (see prm), skipped above and listed in check_data.
  bad AS (
    SELECT qi.product_id, 'booking_line'::text AS kind, qi.id
      FROM eq JOIN quote_items qi ON qi.quote_id = eq.id LEFT JOIN quote_sections s ON s.id = qi.section_id CROSS JOIN prm
     WHERE qi.product_id IS NOT NULL AND NULLIF(COALESCE(qi.confidence, s.confidence), 'none') IN ('firm', 'maybe')
       AND (NOT abs(COALESCE(qi.total_units_needed, 0)) < 'Infinity'::numeric OR NOT s.needed_by_date BETWEEN prm.d_lo AND prm.d_hi)
    UNION ALL
    SELECT jc.product_id, 'job_line', jc.id
      FROM jobs j JOIN job_chemicals jc ON jc.job_id = j.id CROSS JOIN prm
     WHERE j.deleted_at IS NULL AND j.status IN ('scheduled', 'in_progress') AND jc.customer_supplied IS NOT TRUE
       AND jc.product_id IS NOT NULL
       AND (NOT abs(COALESCE(jc.quantity, 0)) < 'Infinity'::numeric OR NOT j.job_date BETWEEN prm.d_lo AND prm.d_hi)
    UNION ALL
    SELECT qpd.product_id, 'draw', qpd.id FROM quote_product_draws qpd JOIN eq ON eq.id = qpd.quote_id
     WHERE NOT abs(COALESCE(qpd.quantity_drawn, 0)) < 'Infinity'::numeric
    UNION ALL
    SELECT jpd.product_id, 'draw', jpd.id FROM job_product_draws jpd JOIN eq ON eq.id = jpd.quote_id
     WHERE NOT abs(COALESCE(jpd.quantity_drawn, 0)) < 'Infinity'::numeric
    UNION ALL
    SELECT i.product_id, 'stock', i.id FROM inventory i
     WHERE i.location = 'Main Warehouse' AND NOT abs(COALESCE(i.quantity_available, 0)) < 'Infinity'::numeric
    UNION ALL
    SELECT ih.product_id, 'hold', ih.id FROM inventory_holds ih
     WHERE ih.is_active = true AND ih.hold_type IN ('manual', 'crop_program', 'job')
       AND (NOT ih.expires_at BETWEEN (SELECT d_lo FROM prm) AND (SELECT d_hi FROM prm)
            OR NOT abs(COALESCE(ih.quantity, 0)) < 'Infinity'::numeric)
    UNION ALL
    SELECT poi.product_id, 'po_line', poi.id
      FROM purchase_order_items poi JOIN purchase_orders p ON p.id = poi.purchase_order_id CROSS JOIN prm
     WHERE p.status IN ('draft', 'submitted', 'partially_received') AND poi.product_id IS NOT NULL
       AND (NOT abs(poi.quantity_ordered - COALESCE(poi.quantity_received, 0)) < 'Infinity'::numeric
            OR NOT p.expected_delivery_date BETWEEN prm.d_lo AND prm.d_hi)
    UNION ALL
    SELECT oi.product_id, 'order_line', oi.id FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE o.deleted_at IS NULL AND o.status IN ('confirmed', 'partially_fulfilled') AND oi.product_id IS NOT NULL
       AND NOT abs(COALESCE(oi.quantity_remaining, 0)) < 'Infinity'::numeric
    UNION ALL
    SELECT oi.product_id, 'delivery', d.id
      FROM delivery_items di JOIN deliveries d ON d.id = di.delivery_id
      JOIN order_items oi ON oi.id = di.order_item_id JOIN orders o ON o.id = oi.order_id CROSS JOIN prm
     WHERE o.deleted_at IS NULL AND o.status IN ('confirmed', 'partially_fulfilled') AND oi.product_id IS NOT NULL
       AND d.deleted_at IS NULL AND d.status IN ('scheduled', 'in_progress')
       AND (NOT d.scheduled_date BETWEEN prm.d_lo AND prm.d_hi OR NOT abs(COALESCE(di.quantity, 0)) < 'Infinity'::numeric)
  ),
  -- Every demand row, in stock units. A counted booking line (after draws) is its own reservation.
  dem AS (
    SELECT s2.product_id, 'booking'::text AS kind,
           CASE s2.confidence WHEN 'firm' THEN 'committed' ELSE 'shown' END AS cls,
           s2.needed_by_date AS raw_date, s2.rem AS qty, s2.quote_id, NULL::uuid AS order_id, NULL::uuid AS job_id,
           s2.section_id, s2.confidence, (s2.rem < s2.rem1) AS estimated, false AS unit_problem,
           (SELECT eq.customer_id FROM eq WHERE eq.id = s2.quote_id) AS customer_id,
           (s2.needed_by_date IS NOT NULL AND (SELECT today FROM prm) - 14 >= s2.needed_by_date) AS followup,
           s2.item_id AS src_id  -- the source row's id: the last tie-breaker wherever rows are listed
      FROM s2 WHERE s2.rem > 0
    UNION ALL
    -- Set-aside lines (unit does not match stock): Check units, in full; they reserve nothing.
    SELECT bla.product_id, 'booking',
           CASE bla.confidence WHEN 'firm' THEN 'committed' ELSE 'shown' END,
           bla.needed_by_date, bla.qty, bla.quote_id, NULL::uuid, NULL::uuid,
           bla.section_id, bla.confidence, false, true,
           (SELECT eq.customer_id FROM eq WHERE eq.id = bla.quote_id),
           (bla.needed_by_date IS NOT NULL AND (SELECT today FROM prm) - 14 >= bla.needed_by_date), bla.item_id
      FROM bla WHERE bla.confidence IN ('firm', 'maybe') AND bla.unit_problem AND bla.qty > 0
    UNION ALL
    -- Open orders: dated by the earliest scheduled, undelivered delivery of the line only when the
    -- scheduled deliveries cover all of what remains; otherwise today, so the plan never buys late.
    SELECT oi.product_id, 'order', 'committed',
           COALESCE((SELECT MIN(d.scheduled_date)
                       FROM delivery_items di JOIN deliveries d ON d.id = di.delivery_id
                      WHERE di.order_item_id = oi.id AND d.deleted_at IS NULL
                        AND d.status IN ('scheduled', 'in_progress')
                        -- a delivery with an impossible date or quantity is left out (flagged); the rest still date the order
                        AND d.scheduled_date BETWEEN (SELECT d_lo FROM prm) AND (SELECT d_hi FROM prm)
                        AND abs(COALESCE(di.quantity, 0)) < 'Infinity'::numeric
                     HAVING SUM(COALESCE(di.quantity, 0)) >= oi.quantity_remaining),
                    (SELECT today FROM prm)),
           oi.quantity_remaining, o.quote_id, o.id, NULL::uuid, NULL::uuid, NULL::text, false, false, o.customer_id, false, oi.id
      FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE o.deleted_at IS NULL AND o.status IN ('confirmed', 'partially_fulfilled')
       AND oi.product_id IS NOT NULL AND oi.quantity_remaining > 0 AND oi.quantity_remaining < 'Infinity'::numeric
    UNION ALL
    -- Active jobs (a line that cannot be converted goes to Check units and reserves nothing).
    SELECT x.product_id, 'job', 'committed', x.job_date, x.need, x.quote_id, NULL::uuid, x.job_id,
           x.quote_section_id, NULL::text, false, x.unit_problem, x.customer_id, false, x.line_id
      FROM job_need x WHERE x.need > 0 AND x.need < 'Infinity'::numeric
    UNION ALL
    -- Manual holds: committed today. Shelf-only holds: shelf stock only (class shelf_hold), never bought for.
    SELECT h.product_id, 'hold', CASE h.hold_use WHEN 'manual' THEN 'committed' ELSE 'shelf_hold' END,
           (SELECT today FROM prm), h.quantity, NULL::uuid, NULL::uuid, NULL::uuid,
           NULL::uuid, NULL::text, false, false, h.customer_id, false, h.hold_id
      FROM hraw h WHERE h.hold_use IN ('manual', 'shelf')
    UNION ALL
    -- Negative on hand: a committed stock deficit today (the shelf counts as 0).
    SELECT oh.product_id, 'deficit', 'committed', (SELECT today FROM prm), -oh.qty, NULL::uuid, NULL::uuid, NULL::uuid,
           NULL::uuid, NULL::text, false, false, NULL::uuid, false, NULL::uuid
      FROM onhand oh WHERE oh.qty < 0
  ),
  demb AS (
    SELECT dem.*,
           CASE WHEN dem.unit_problem THEN 'check_units'
                WHEN dem.raw_date IS NULL THEN 'needs_date'
                WHEN dem.raw_date > prm.horizon_end THEN 'later'
                ELSE 'dated' END AS bucket,
           GREATEST(dem.raw_date, prm.today) AS need_date,
           (dem.raw_date < prm.today) AS overdue,
           CASE WHEN dem.cls = 'shelf_hold' THEN 1 WHEN dem.kind = 'deficit' THEN 2 WHEN dem.cls = 'committed' THEN 3
                ELSE 5 END AS rnk
      FROM dem CROSS JOIN prm
  ),
  prod AS (
    SELECT p.id AS product_id, p.product_name, p.sku, p.container_size, p.unit_size,
           COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size) AS stock_unit,
           COALESCE(oh.qty, 0) AS on_hand
      FROM products p LEFT JOIN onhand oh ON oh.product_id = p.id
     WHERE EXISTS (SELECT 1 FROM demb WHERE demb.product_id = p.id)
        OR EXISTS (SELECT 1 FROM po WHERE po.product_id = p.id)
        OR EXISTS (SELECT 1 FROM overdrawn WHERE overdrawn.product_id = p.id)
        OR EXISTS (SELECT 1 FROM bad WHERE bad.product_id = p.id)
        OR COALESCE(oh.qty, 0) < 0
  ),
  -- Supply in order: shelf (today), then PO lines by date, PO number, line; undated POs last.
  sup AS (
    SELECT x.product_id,
           jsonb_agg(jsonb_build_object('d', x.d, 'q', x.qty, 'shelf', x.shelf, 'po_id', x.po_id, 'po_number', x.po_number,
                                        'expected_date', x.raw_date, 'po_overdue', x.po_overdue, 'po_undated', x.po_undated)
                     ORDER BY x.d NULLS LAST, x.shelf DESC, x.po_number, x.po_id, x.line_id) AS s
      FROM (
        SELECT oh.product_id, (SELECT today FROM prm) AS d, oh.qty, true AS shelf, NULL::uuid AS po_id, NULL::text AS po_number,
               NULL::uuid AS line_id, NULL::date AS raw_date, false AS po_overdue, false AS po_undated
          FROM onhand oh WHERE oh.qty > 0
        UNION ALL
        SELECT po.product_id, CASE WHEN po.raw_date IS NOT NULL THEN po.eff_date END, po.qty, false, po.po_id, po.po_number,
               po.line_id, po.raw_date, po.flag = 'late', po.flag = 'undated'
          FROM po WHERE po.flag <> 'draft'
      ) x
     GROUP BY x.product_id
  ),
  -- Demand in rank order, then need date (one entry per rank and date). Undated and Check-units rows reserve
  -- nothing. Rows past the horizon still take their supply: the horizon only filters what is shown.
  dbk AS (
    SELECT g.product_id, jsonb_agg(jsonb_build_object('r', g.rnk, 'd', g.need_date, 'q', g.qty) ORDER BY g.rnk, g.need_date) AS b
      FROM (SELECT product_id, rnk, need_date, SUM(qty) AS qty FROM demb
             WHERE bucket IN ('dated', 'later') AND qty > 0 GROUP BY product_id, rnk, need_date) g
     GROUP BY g.product_id
  ),
  alloc AS (
    SELECT prod.product_id, COALESCE(sup.s, '[]'::jsonb) AS s,
           _purchasing_allocate(COALESCE(sup.s, '[]'::jsonb), COALESCE(dbk.b, '[]'::jsonb)) AS a
      FROM prod LEFT JOIN sup ON sup.product_id = prod.product_id LEFT JOIN dbk ON dbk.product_id = prod.product_id
  ),
  -- Allocation results inside the horizon.
  ab AS (
    SELECT al.product_id, (e->>'r')::int AS rnk, (e->>'d')::date AS d, (e->>'q')::numeric AS q,
           (e->>'on_time')::numeric AS on_time, (e->>'late')::numeric AS late, (e->>'nc')::numeric AS nc, e->'aw' AS aw, al.s
      FROM alloc al CROSS JOIN LATERAL jsonb_array_elements(al.a) e CROSS JOIN prm
     WHERE (e->>'d')::date <= prm.horizon_end
  ),
  awd AS (
    SELECT ab.product_id, ab.rnk, (w->>'q')::numeric AS q, (w->>'late')::boolean AS late, ab.s->((w->>'k')::int - 1) AS src
      FROM ab CROSS JOIN LATERAL jsonb_array_elements(ab.aw) w
  ),
  grp AS (
    SELECT ab.product_id, ab.rnk,
           (ARRAY['shelf_hold', 'deficit', 'committed', 'could_add', 'shown'])[ab.rnk] AS name,
           SUM(ab.q) AS booked, SUM(ab.on_time) AS on_time, SUM(ab.late) AS late, SUM(ab.nc) AS not_covered
      FROM ab GROUP BY ab.product_id, ab.rnk
  ),
  -- Buying: the deficit's and committed group's not-covered parts, at their need dates (late cover never buys).
  sugg AS (
    SELECT product_id, d, SUM(nc) AS qty FROM ab WHERE rnk IN (2, 3) AND nc > 0 GROUP BY product_id, d
  ),
  totals AS (
    SELECT product_id,
           COALESCE(SUM(nc) FILTER (WHERE rnk IN (2, 3)), 0) AS suggested,
           COALESCE(SUM(nc) FILTER (WHERE rnk = 1), 0) AS hold_unbacked,
           COALESCE(bool_or(late > 0) FILTER (WHERE rnk > 1), false) AS has_late_cover
      FROM ab GROUP BY product_id
  ),
  reasons AS (
    SELECT prod.product_id, array_remove(ARRAY[
             -- A Firm line with no date (as the Firm-needs-a-date list).
             CASE WHEN EXISTS (SELECT 1 FROM s2 WHERE s2.product_id = prod.product_id AND s2.rem > 0 AND s2.confidence = 'firm' AND s2.needed_by_date IS NULL) THEN 'needs_date' END,
             CASE WHEN EXISTS (SELECT 1 FROM demb WHERE demb.product_id = prod.product_id AND demb.cls = 'committed' AND demb.bucket = 'check_units') THEN 'check_units' END,
             CASE WHEN EXISTS (SELECT 1 FROM demb WHERE demb.product_id = prod.product_id AND demb.cls = 'committed' AND demb.bucket = 'later') THEN 'later' END,
             CASE WHEN EXISTS (SELECT 1 FROM overdrawn WHERE overdrawn.product_id = prod.product_id) THEN 'over_drawn' END,
             CASE WHEN EXISTS (SELECT 1 FROM po WHERE po.product_id = prod.product_id AND po.flag = 'late') THEN 'late_po' END,
             CASE WHEN EXISTS (SELECT 1 FROM po WHERE po.product_id = prod.product_id AND po.flag = 'undated') THEN 'undated_po' END,
             CASE WHEN EXISTS (SELECT 1 FROM bad WHERE bad.product_id = prod.product_id) THEN 'check_data' END
           ], NULL) AS list
      FROM prod
  ),
  months AS (
    SELECT prod.product_id, gs.m::date AS m FROM prod
     CROSS JOIN prm
     CROSS JOIN LATERAL generate_series(date_trunc('month', prm.today), date_trunc('month', prm.horizon_end), interval '1 month') gs(m)
  ),
  -- Review list: a section with a needed-by date (A-R2) and something still to deliver, from 14 days
  -- before the end of its timing window (in the needed-by date's year; the next year when the window crosses
  -- New Year and the date is on or after its start), or of its needed-by date when untimed.
  rev AS (
    SELECT s2.quote_id, s2.section_id, s2.timing, s2.confidence, s2.needed_by_date,
           CASE WHEN we.end_md IS NOT NULL
                THEN make_date(extract(year FROM s2.needed_by_date)::int
                                 -- (date parts, not to_char, so any finite date works; no year 0 or past the date range)
                                 + CASE WHEN we.end_md COLLATE "C" < we.start_md COLLATE "C"
                                         AND extract(month FROM s2.needed_by_date) * 100 + extract(day FROM s2.needed_by_date)
                                             >= substr(we.start_md, 1, 2)::int * 100 + substr(we.start_md, 4, 2)::int
                                         AND extract(year FROM s2.needed_by_date) BETWEEN 1 AND 5874896
                                        THEN 1 ELSE 0 END,
                               substr(we.end_md, 1, 2)::int, substr(we.end_md, 4, 2)::int)
                ELSE s2.needed_by_date END AS window_end,
           jsonb_agg(jsonb_build_object('product_id', s2.product_id, 'product_name', p.product_name, 'quantity', s2.rem)
                     ORDER BY p.product_name, s2.product_id, s2.item_id) AS products
      FROM s2
      JOIN products p ON p.id = s2.product_id
      LEFT JOIN win_end we ON we.timing = s2.timing
     WHERE s2.rem > 0 AND s2.needed_by_date IS NOT NULL AND s2.section_id IS NOT NULL
     GROUP BY s2.quote_id, s2.section_id, s2.timing, s2.confidence, s2.needed_by_date, we.end_md, we.start_md
  )
  SELECT jsonb_build_object(
    'today', prm.today,
    'horizon_end', prm.horizon_end,
    'months_ahead', prm.months,
    'lead_days', prm.lead_days,
    -- Every undated Firm booking line, a set-aside (Check units) one included.
    'firm_needs_date', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'quote_id', demb.quote_id, 'quote_number', eq.quote_number, 'customer_name', c.farm_name,
               'section_name', qs.section_name, 'product_id', demb.product_id, 'product_name', p.product_name,
               'quantity', demb.qty) ORDER BY c.farm_name, eq.quote_number, qs.section_name, p.product_name, demb.qty, demb.src_id)
        FROM demb
        JOIN eq ON eq.id = demb.quote_id
        LEFT JOIN customers c ON c.id = eq.customer_id
        LEFT JOIN quote_sections qs ON qs.id = demb.section_id
        JOIN products p ON p.id = demb.product_id
       WHERE demb.kind = 'booking' AND demb.confidence = 'firm' AND demb.raw_date IS NULL AND demb.qty > 0), '[]'::jsonb),
    -- Records holding an impossible value, left out of the math until someone fixes them.
    'check_data', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('kind', b.kind, 'id', b.id, 'product_id', b.product_id, 'product_name', p.product_name)
                       ORDER BY p.product_name, b.product_id, b.kind, b.id)
        FROM (SELECT DISTINCT product_id, kind, id FROM bad) b LEFT JOIN products p ON p.id = b.product_id), '[]'::jsonb),
    'drawn_section_unknown', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'quote_id', dt.quote_id, 'quote_number', eq.quote_number, 'customer_name', c.farm_name,
               'product_id', dt.product_id, 'product_name', p.product_name, 'quantity', dt.total - COALESCE(ap1.applied, 0))
               ORDER BY eq.quote_number, p.product_name, dt.quote_id, dt.product_id)
        FROM dt JOIN eq ON eq.id = dt.quote_id
        -- Every draw not taken off its own job's section: an order's, and a job's beyond its section (Sol on #1989).
        LEFT JOIN ap1 ON ap1.quote_id = dt.quote_id AND ap1.product_id = dt.product_id
        LEFT JOIN customers c ON c.id = eq.customer_id
        JOIN products p ON p.id = dt.product_id
       WHERE dt.total - COALESCE(ap1.applied, 0) > 0), '[]'::jsonb),
    'review', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'quote_id', rev.quote_id, 'quote_number', eq.quote_number, 'customer_name', c.farm_name,
               'section_id', rev.section_id, 'section_name', qs.section_name, 'timing', rev.timing,
               'confidence', rev.confidence, 'needed_by_date', rev.needed_by_date, 'window_end', rev.window_end,
               'products', rev.products) ORDER BY rev.window_end, eq.quote_number, qs.section_name, rev.quote_id, rev.section_id)
        FROM rev JOIN eq ON eq.id = rev.quote_id
        LEFT JOIN customers c ON c.id = eq.customer_id
        LEFT JOIN quote_sections qs ON qs.id = rev.section_id
       WHERE prm.today >= rev.window_end - 14), '[]'::jsonb),
    'products', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'product_id', prod.product_id, 'product_name', prod.product_name, 'sku', prod.sku,
               'stock_unit', prod.stock_unit, 'container_size', prod.container_size, 'unit_size', prod.unit_size,
               'on_hand', prod.on_hand,
               'incoming', COALESCE((SELECT SUM(po.qty) FROM po WHERE po.product_id = prod.product_id AND po.flag <> 'draft'), 0),
               'drafted', COALESCE((SELECT SUM(po.qty) FROM po WHERE po.product_id = prod.product_id AND po.flag = 'draft'), 0),
               'committed', COALESCE((SELECT SUM(demb.qty) FROM demb WHERE demb.product_id = prod.product_id AND demb.cls = 'committed' AND demb.bucket = 'dated'), 0),
               'suggested', COALESCE(t.suggested, 0),
               'could_add', 0,  -- retained for older clients
               'hold_unbacked', COALESCE(t.hold_unbacked, 0),
               'over_drawn', COALESCE((SELECT SUM(od.qty) FROM overdrawn od WHERE od.product_id = prod.product_id), 0),
               'not_complete', cardinality(r.list) > 0,
               'reasons', to_jsonb(r.list),
               'has_late_cover', COALESCE(t.has_late_cover, false),
               'has_followup', EXISTS (SELECT 1 FROM demb WHERE demb.product_id = prod.product_id AND demb.followup),
               'estimated', EXISTS (SELECT 1 FROM s2 WHERE s2.product_id = prod.product_id AND s2.rem < s2.rem1),  -- from s2: a line the guess used up has no row left
               -- Coverage per demand group (horizon only): on time + late + not covered = booked.
               'coverage', COALESCE((
                 SELECT jsonb_agg(jsonb_build_object(
                          'group', g.name, 'booked', g.booked, 'on_time', g.on_time, 'late', g.late, 'not_covered', g.not_covered,
                          'from_shelf', COALESCE((SELECT SUM(w.q) FROM awd w WHERE w.product_id = g.product_id AND w.rnk = g.rnk
                                                     AND (w.src->>'shelf')::boolean), 0),
                          'pos', COALESCE((
                            SELECT jsonb_agg(jsonb_build_object(
                                     'po_id', x.po_id, 'po_number', x.po_number, 'qty', x.q, 'expected_date', x.expected_date,
                                     'late', x.late, 'po_overdue', x.po_overdue, 'po_undated', x.po_undated)
                                     ORDER BY x.expected_date NULLS LAST, x.po_number, x.po_id, x.late)
                              FROM (SELECT (w.src->>'po_id')::uuid AS po_id, w.src->>'po_number' AS po_number,
                                           (w.src->>'expected_date')::date AS expected_date, w.late,
                                           (w.src->>'po_overdue')::boolean AS po_overdue, (w.src->>'po_undated')::boolean AS po_undated,
                                           SUM(w.q) AS q
                                      FROM awd w
                                     WHERE w.product_id = g.product_id AND w.rnk = g.rnk AND NOT (w.src->>'shelf')::boolean
                                     GROUP BY 1, 2, 3, 4, 5, 6) x), '[]'::jsonb))
                          ORDER BY g.rnk)
                   FROM grp g WHERE g.product_id = prod.product_id), '[]'::jsonb),
               'suggestions', COALESCE((
                 SELECT jsonb_agg(jsonb_build_object(
                          'need_date', sg.d,
                          'order_by', GREATEST(sg.d - prm.lead_days, prm.today),
                          'order_now', sg.d - prm.lead_days <= prm.today,
                          'quantity', sg.qty)
                          ORDER BY sg.d)
                   FROM sugg sg WHERE sg.product_id = prod.product_id), '[]'::jsonb),
               'months', (
                 SELECT jsonb_agg(jsonb_build_object(
                          'month', mo.m,
                          'committed', COALESCE((SELECT SUM(qty) FROM demb WHERE demb.product_id = mo.product_id AND demb.bucket = 'dated' AND demb.cls = 'committed' AND date_trunc('month', demb.need_date) = mo.m), 0),
                          'could_add', 0,
                          'maybe', COALESCE((SELECT SUM(qty) FROM demb WHERE demb.product_id = mo.product_id AND demb.bucket = 'dated' AND demb.cls = 'shown' AND date_trunc('month', demb.need_date) = mo.m), 0),
                          'incoming', COALESCE((SELECT SUM(qty) FROM po WHERE po.product_id = mo.product_id AND po.flag IN ('counted', 'late')
                                             AND po.eff_date >= mo.m AND po.eff_date < (mo.m + interval '1 month')::date), 0))  -- date-only: a year-300000 PO is valid but past the timestamp range
                          ORDER BY mo.m)
                   FROM months mo WHERE mo.product_id = prod.product_id),
               'rows', COALESCE((
                 SELECT jsonb_agg(jsonb_build_object(
                          'kind', demb.kind, 'class', demb.cls, 'bucket', demb.bucket,
                          'need_date', CASE WHEN demb.bucket = 'needs_date' OR (demb.kind = 'booking' AND demb.raw_date IS NULL)
                                            THEN NULL ELSE demb.need_date END,
                          'raw_date', demb.raw_date, 'overdue', COALESCE(demb.overdue, false),
                          'overdue_followup', demb.followup,
                          'quantity', demb.qty, 'confidence', demb.confidence, 'estimated', demb.estimated,
                          'quote_id', demb.quote_id, 'quote_number', q.quote_number,
                          'order_id', demb.order_id, 'order_number', o.order_number,
                          'job_id', demb.job_id, 'job_number', j.job_number,
                          'customer_name', c.farm_name, 'section_name', qs.section_name)
                          ORDER BY demb.raw_date NULLS FIRST, demb.kind, c.farm_name, demb.qty, demb.quote_id, demb.order_id, demb.job_id, demb.section_id, demb.src_id)
                   FROM demb
                   LEFT JOIN quotes q ON q.id = demb.quote_id
                   LEFT JOIN orders o ON o.id = demb.order_id
                   LEFT JOIN jobs j ON j.id = demb.job_id
                   LEFT JOIN customers c ON c.id = demb.customer_id
                   LEFT JOIN quote_sections qs ON qs.id = demb.section_id
                  WHERE demb.product_id = prod.product_id), '[]'::jsonb),
               'purchase_orders', COALESCE((
                 SELECT jsonb_agg(jsonb_build_object(
                          'po_id', po.po_id, 'po_number', po.po_number, 'status', po.status,
                          'expected_date', po.raw_date, 'flag', po.flag, 'quantity', po.qty)
                          ORDER BY po.raw_date NULLS LAST, po.po_number, po.po_id, po.line_id)
                   FROM po WHERE po.product_id = prod.product_id), '[]'::jsonb))
             ORDER BY (cardinality(r.list) > 0 OR COALESCE(t.suggested, 0) > 0) DESC, prod.product_name, prod.product_id)
        FROM prod
        LEFT JOIN totals t ON t.product_id = prod.product_id
        LEFT JOIN reasons r ON r.product_id = prod.product_id), '[]'::jsonb)
  )
  FROM prm
  );
END;
$function$;

-- 3b. Rollover's draw split and turned-off-product note read the old booking's line levels. The new season's lines
--     start at their section's level, which rollover keeps (Mason, 2026-11-20 rule 9); the rep sets lines again after
--     its first Send (Taha, 23 Dec: that Send checks section levels). Nothing else in it changed.
CREATE OR REPLACE FUNCTION public._rollover_quote_to_season_replay_impl_20261015(p_quote_id uuid, p_new_season integer, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $rollover$
DECLARE
  v_actor uuid;
  v_old_quote quotes%ROWTYPE;
  v_off_section RECORD;
  v_new_quote_id uuid;
  v_new_quote_number text;
  v_section RECORD;
  v_new_section_id uuid;
  v_item RECORD;
  v_tier_price numeric;
  v_current_cost numeric;
  v_has_draws boolean := false;
  v_total_remainder numeric;
  v_drawn numeric;
  v_cum_before numeric;
  v_item_tun numeric;
  v_new_tun numeric;
  v_new_acres numeric;
  v_per_acre numeric;
  v_year_shift integer;
  v_carry boolean;
  v_turned_off text;
  v_left_qty jsonb := '{}';
  v_qty numeric;
  v_successor text;
  v_active boolean;
  v_name text;
  v_left_out text[] := '{}';
  v_left_ids uuid[] := '{}';
  v_kept integer := 0;
  v_sec_kept integer;
  v_sec_off integer;
  v_sec_pos integer := 0;
  v_line_pos integer;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  IF p_new_season IS NULL THEN
    RAISE EXCEPTION 'ROLLOVER_SEASON_REQUIRED: choose the season to roll this booking over to' USING ERRCODE = '22023';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM idempotency_keys
      WHERE idempotency_key = p_idempotency_key AND operation = 'rollover_quote_to_season' AND created_at > now() - interval '24 hours'
    ) THEN
      RETURN jsonb_build_object('status', 'duplicate', 'message', 'Already processed');
    END IF;
    INSERT INTO idempotency_keys (idempotency_key, operation, result)
    VALUES (p_idempotency_key, 'rollover_quote_to_season', to_jsonb(p_quote_id));
  END IF;

  SELECT * INTO v_old_quote FROM quotes WHERE id = p_quote_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quote not found: %', p_quote_id; END IF;

  -- T1.1 (Taha, 23 Dec, after Sol r4): a booking rolls over only while every line follows its section's level, so
  -- the new booking's sections carry what was held, and its first Send and the Close prompt check them as before.
  SELECT pr.product_name, COALESCE(NULLIF(btrim(qs.section_name), ''), 'its section') AS section_name INTO v_off_section
    FROM quote_items qi
    JOIN quote_sections qs ON qs.id = qi.section_id
    JOIN products pr ON pr.id = qi.product_id
   WHERE qi.quote_id = p_quote_id
     -- Only an open booking carries its levels over; a finished one starts blank (v_carry below; Sol r5 MED 4).
     AND v_old_quote.status IN ('draft', 'sent', 'revised')
     AND NULLIF(COALESCE(qi.confidence, qs.confidence), 'none') IS DISTINCT FROM NULLIF(qs.confidence, 'none')
   ORDER BY qs.sort_order, qs.id, qi.sort_order, qi.id
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'ROLLOVER_LINES_OFF_SECTION: % in % is set apart from its section''s Firm / Maybe / Just quoting. Move it to its own section, or set it to match its section, then roll over.',
      v_off_section.product_name, v_off_section.section_name USING ERRCODE = 'P0001';
  END IF;

  -- ONCE, EVER (Taha 2026-12-08, after Sol B7 r2): a booking is rolled over once. Any booking ever rolled over
  -- from it, deleted or not, sent or not, stops a new rollover; a mistaken draft is edited, not deleted and redone.
  -- The source row lock above serializes two rollovers of one booking.
  SELECT COALESCE(q.quote_number, 'a booking that was removed')
         || CASE WHEN q.id IS NULL OR q.deleted_at IS NOT NULL THEN ' (since deleted)' ELSE '' END
    INTO v_successor
    FROM quote_rollover_sources r
    LEFT JOIN quotes q ON q.id = r.quote_id
   WHERE r.source_quote_id = p_quote_id
   ORDER BY q.deleted_at IS NOT NULL, q.quote_number NULLS FIRST
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'ROLLOVER_ALREADY_ROLLED: This booking was already rolled over to %. A booking can be rolled over only once; change the new booking instead.', v_successor
      USING ERRCODE = 'P0001';
  END IF;

  -- A5 draw-awareness, GATED to OPEN bookings. LAYER2: "draws" now means BOTH order
  -- draws (quote_product_draws) AND job draws (job_product_draws) — a booking consumed
  -- by a job rolls over only its truly-undrawn remainder (§6.5). The gate includes
  -- 'draft' because a job can be scheduled from a DRAFT planned quote (A4 gates the
  -- reserve on is_planned + non-terminal, which includes draft), so a draft with a live
  -- job draw must NOT clone the job-consumed units into the next season (Codex round-3
  -- P2). Order draws only ever exist on sent/revised, so adding 'draft' only affects
  -- job-draw detection.
  IF v_old_quote.status IN ('draft', 'sent', 'revised') THEN
    SELECT
      EXISTS (SELECT 1 FROM quote_product_draws WHERE quote_id = p_quote_id AND quantity_drawn > 0)
      -- LAYER2<<< job draws also count as "drawn"
      OR EXISTS (SELECT 1 FROM job_product_draws WHERE quote_id = p_quote_id AND quantity_drawn > 0)
      -- >>>LAYER2
    INTO v_has_draws;
    IF v_has_draws THEN
      -- LAYER2<<< remainder subtracts order + job draws per product
      SELECT COALESCE(SUM(GREATEST(TRUNC(b.booked - COALESCE(d.quantity_drawn, 0) - COALESCE(jd.qty, 0), 2), 0)), 0)
      INTO v_total_remainder
      FROM (
        SELECT product_id, SUM(COALESCE(total_units_needed, 0)) AS booked
        FROM quote_items WHERE quote_id = p_quote_id
        GROUP BY product_id
      ) b
      LEFT JOIN quote_product_draws d
        ON d.quote_id = p_quote_id AND d.product_id = b.product_id
      LEFT JOIN (
        SELECT product_id, SUM(quantity_drawn) AS qty
        FROM job_product_draws WHERE quote_id = p_quote_id
        GROUP BY product_id
      ) jd ON jd.product_id = b.product_id;
      -- >>>LAYER2
      IF v_total_remainder <= 0 THEN
        RAISE EXCEPTION 'BOOKING_FULLY_DRAWN: quote % has no undrawn balance to roll over — every booked quantity is already on orders or jobs', v_old_quote.quote_number;
      END IF;
    END IF;
  END IF;

  -- OFF-SEASON (Taha 2026-12-11, option 2): on an open booking a turned-off product with anything left refuses the
  -- whole rollover, naming what is left per level, so nothing is added back by hand past the first-Send check (B7)
  -- or into the wrong level (Sol on 5dff4260d and 25a01fc9d). The booking's one rollover is not used up. Before any
  -- insert, so another line's insert error can't hide it (Sol on 59297d23f, MED 8). What is left per line is what
  -- stock holds count (_booking_line_remaining: a job's draw off its own section first, then Maybe and Just quoting
  -- before Firm; MED 2); a line with no quantity yet counts too (MED 5). The quote's products are locked first, in id
  -- order, so none is turned off before the copy. A finished booking (renewed in full, no levels) still leaves the
  -- product out with the note below.
  IF v_old_quote.status IN ('draft', 'sent', 'revised') THEN
    PERFORM 1 FROM products WHERE id IN (SELECT product_id FROM quote_items WHERE quote_id = p_quote_id) ORDER BY id FOR SHARE;
    SELECT string_agg('turn ' || p.product_name || ' back on first: ' || concat_ws(' and ',
             NULLIF(concat_ws(' and ',
               CASE WHEN r.firm > 0 THEN trim_scale(r.firm) || COALESCE(' ' || NULLIF(p.inventory_unit, ''), '') || ' Firm' END,
               CASE WHEN r.maybe > 0 THEN trim_scale(r.maybe) || COALESCE(' ' || NULLIF(p.inventory_unit, ''), '') || ' Maybe' END,
               CASE WHEN r.jq > 0 THEN trim_scale(r.jq) || COALESCE(' ' || NULLIF(p.inventory_unit, ''), '') || ' Just quoting' END), '')
               || ' left',
             CASE WHEN l.unset THEN 'a line with no quantity yet' END), '; ' ORDER BY l.first_pos)
      INTO v_turned_off
      FROM (SELECT qi.product_id, MIN(ARRAY[COALESCE(qs.sort_order, 0), COALESCE(qi.sort_order, 0)]) AS first_pos,
                   bool_or(qi.total_units_needed IS NULL) AS unset
              FROM quote_items qi JOIN quote_sections qs ON qs.id = qi.section_id
             WHERE qi.quote_id = p_quote_id
             GROUP BY qi.product_id) l
      JOIN products p ON p.id = l.product_id AND NOT p.is_active
      LEFT JOIN (SELECT b.product_id,
                        SUM(b.remaining) FILTER (WHERE e.lv = 'firm') AS firm,
                        SUM(b.remaining) FILTER (WHERE e.lv = 'maybe') AS maybe,
                        SUM(b.remaining) FILTER (WHERE e.lv IS DISTINCT FROM 'firm' AND e.lv IS DISTINCT FROM 'maybe') AS jq
                   FROM _booking_line_remaining(p_quote_id) b JOIN quote_sections qs ON qs.id = b.section_id
                   JOIN quote_items lq ON lq.id = b.item_id
                   -- T1.1: each line's own level.
                   CROSS JOIN LATERAL (SELECT NULLIF(COALESCE(lq.confidence, qs.confidence), 'none') AS lv) e
                  GROUP BY b.product_id) r ON r.product_id = l.product_id
     WHERE l.unset OR COALESCE(r.firm, 0) + COALESCE(r.maybe, 0) + COALESCE(r.jq, 0) > 0;
    IF v_turned_off IS NOT NULL THEN
      RAISE EXCEPTION 'ROLLOVER_PRODUCT_TURNED_OFF: %', v_turned_off USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT generate_quote_number() INTO v_new_quote_number;

  -- Own name (Mason, 2026-10-15): the new season's quote keeps the original rep. The quote
  -- salesperson guard accepts another rep's name only while this transaction-local marker names
  -- the source quote, and only that quote's salesperson; it is cleared right after the insert.
  PERFORM set_config('crx.quote_rollover_source', p_quote_id::text, true);
  INSERT INTO quotes (
    quote_number, customer_id, created_by, tier, status, is_planned,
    commission_split, valid_days, header_notes, footer_notes, season, salesman_id
  ) VALUES (
    v_new_quote_number, v_old_quote.customer_id, v_actor, v_old_quote.tier,
    'draft', v_old_quote.is_planned, v_old_quote.commission_split,
    v_old_quote.valid_days, v_old_quote.header_notes, v_old_quote.footer_notes,
    p_new_season, v_old_quote.salesman_id
  ) RETURNING id INTO v_new_quote_id;
  PERFORM set_config('crx.quote_rollover_source', '', true);

  -- ROLLOVER KEEPS LEVELS (Mason's booking rules 2026-11-20, rule 9: "Roll over keeps the level"; Phase B
  -- B7: need dates move to the target season, Feb 29 becomes Feb 28). Each section keeps its level and
  -- its "set at switch-on" tag, and its need date moves by whole years: from the booking's season, or,
  -- when it has none (the screen sets none), from the season of its earliest need date. The new booking
  -- is a draft, so it holds nothing until it is sent (C2). Each kept level is logged (rule 6).
  -- Only an OPEN source (draft, sent, revised: rule 9's "the old booking stays open and counted until the new
  -- one is sent") carries levels and need dates. A finished booking is renewed in full (the 2026-06-10
  -- open-only draw rule) and starts blank, like Duplicate, so nothing it already delivered is held twice
  -- (Taha, 2026-12-04).
  v_carry := v_old_quote.status IN ('draft', 'sent', 'revised');
  v_year_shift := p_new_season - COALESCE(v_old_quote.season,
    (SELECT compute_season(MIN(qs.needed_by_date)) FROM quote_sections qs WHERE qs.quote_id = p_quote_id));

  -- OFF-SEASON: sections and lines are numbered 0, 1, 2... in their saved order (see the template body above).
  FOR v_section IN
    SELECT * FROM quote_sections WHERE quote_id = p_quote_id ORDER BY sort_order, id
  LOOP
    INSERT INTO quote_sections (quote_id, section_name, sort_order, section_notes, section_header_notes,
      needed_by_date, confidence, confidence_set_at_switch_on)
    VALUES (v_new_quote_id, v_section.section_name, v_sec_pos,
      v_section.section_notes, v_section.section_header_notes,
      CASE WHEN v_carry THEN (v_section.needed_by_date + make_interval(years => v_year_shift))::date END,
      CASE WHEN v_carry THEN v_section.confidence END,
      v_carry AND v_section.confidence_set_at_switch_on)
    RETURNING id INTO v_new_section_id;
    v_sec_kept := v_kept;
    v_sec_off := 0;
    IF v_carry AND v_section.confidence IS NOT NULL THEN
      INSERT INTO quote_section_confidence_changes (quote_id, section_id, section_name, from_level, to_level, changed_by, source)
      VALUES (v_new_quote_id, v_new_section_id, COALESCE(v_section.section_name, 'Section'), NULL, v_section.confidence, v_actor, 'rollover');
    END IF;

    v_line_pos := 0;
    FOR v_item IN
      SELECT * FROM quote_items WHERE section_id = v_section.id ORDER BY sort_order, id
    LOOP
      v_drawn := 0;
      v_new_tun := NULL;
      v_new_acres := NULL;
      IF v_has_draws THEN
        -- LAYER2<<< consumed quantity = order draws + job draws for this product
        SELECT
          COALESCE((SELECT quantity_drawn FROM quote_product_draws
                    WHERE quote_id = p_quote_id AND product_id = v_item.product_id), 0)
          + COALESCE((SELECT SUM(quantity_drawn) FROM job_product_draws
                      WHERE quote_id = p_quote_id AND product_id = v_item.product_id), 0)
        INTO v_drawn;
        v_drawn := COALESCE(v_drawn, 0);
        -- >>>LAYER2
        IF v_drawn > 0 THEN
          v_item_tun := COALESCE(v_item.total_units_needed, 0);
          SELECT COALESCE(SUM(COALESCE(qi2.total_units_needed, 0)), 0) INTO v_cum_before
          FROM quote_items qi2
          JOIN quote_sections qs2 ON qs2.id = qi2.section_id
          WHERE qi2.quote_id = p_quote_id
            AND qi2.product_id = v_item.product_id
            -- B7: draws come off Firm lines first, then document order, so a Firm remainder is never larger
            -- than what is left (draws are recorded per product, not per line).
            -- T1.1: the line's own level decides Firm.
            AND (CASE WHEN NULLIF(COALESCE(qi2.confidence, qs2.confidence), 'none') = 'firm' THEN 0 ELSE 1 END, qs2.sort_order, qs2.id, qi2.sort_order, qi2.id)
              < (CASE WHEN NULLIF(COALESCE(v_item.confidence, v_section.confidence), 'none') = 'firm' THEN 0 ELSE 1 END, v_section.sort_order, v_section.id, v_item.sort_order, v_item.id);
          v_new_tun := LEAST(v_item_tun, GREATEST(v_cum_before + v_item_tun - v_drawn, 0));
          -- KI-193: save_quote keeps quantities to 0.01, so a part of a line is copied to 0.01, rounded down: after a
          -- pint pickup 588.875 gal left copies 588.87, and no save can make it 588.88, more than is left.
          IF v_new_tun < v_item_tun THEN
            v_new_tun := TRUNC(v_new_tun, 2);
          END IF;
          IF v_new_tun <= 0 THEN
            CONTINUE;
          END IF;
          IF v_new_tun = v_item_tun THEN
            v_new_acres := v_item.acres;
          ELSIF v_item.acres IS NOT NULL AND v_item_tun > 0 THEN
            -- KI-193 (Sol HIGH): the acres that give back exactly the quantity that is left at this rate, by save_quote's
            -- own sum, to six decimals (588.77 gal at 10 gal/ac is 58.877 ac; 58.88 made the next save 588.80), or twelve
            -- at more units an acre than six can hold to 0.01. Scaling
            -- the old acres is not enough: the old quantity was rounded, and the next save could lose 0.01. The line
            -- stays a rate line. A line with a typed quantity keeps it on a save, so its acres are only scaled.
            SELECT CASE WHEN COALESCE(v_item.calc_mode, 'rate_acres') = 'rate_acres' AND v_item.acres > 0 THEN
                     v_item.actual_rate * COALESCE((SELECT max(u.factor_oz) FROM unit_conversions u WHERE lower(u.unit) = lower(v_item.rate_unit)), 1)
                     / NULLIF(COALESCE((SELECT max(u.factor_oz) FROM unit_conversions u
                                         WHERE lower(u.unit) = lower(COALESCE(p.inventory_unit, p.unit_size, 'Ea'))), 1), 0) END
              INTO v_per_acre FROM products p WHERE p.id = v_item.product_id;
            v_new_acres := ROUND(CASE WHEN v_per_acre > 0 THEN v_new_tun / v_per_acre
                                      ELSE v_item.acres * v_new_tun / v_item_tun END,
                                 CASE WHEN v_per_acre > 5000 THEN 12 ELSE 6 END);
          ELSE
            v_new_acres := v_item.acres;
          END IF;
        END IF;
      END IF;

      -- OFF-SEASON (Mason 2026-12-08): a turned-off product's line is left out and named in the answer, instead of
      -- guard_inactive_product_line refusing the whole rollover. After the draws, so a line with nothing left to roll
      -- over is never named. FOR SHARE: the product can't be turned off between this check and the insert.
      SELECT p.is_active, p.product_name INTO v_active, v_name FROM products p WHERE p.id = v_item.product_id FOR SHARE;
      IF FOUND AND NOT v_active THEN
        v_sec_off := v_sec_off + 1;
        -- What this line would have copied; the note gives it per product.
        v_qty := CASE WHEN v_has_draws AND v_drawn > 0 THEN v_new_tun ELSE v_item.total_units_needed END;
        IF v_qty IS NOT NULL THEN
          v_left_qty := jsonb_set(v_left_qty, ARRAY[v_item.product_id::text],
            to_jsonb(COALESCE((v_left_qty->>v_item.product_id::text)::numeric, 0) + v_qty));
        END IF;
        -- Once per product, not per name: turned-off products may share a name.
        IF NOT v_item.product_id = ANY(v_left_ids) THEN
          v_left_ids := array_append(v_left_ids, v_item.product_id);
          v_left_out := array_append(v_left_out, v_name);
        END IF;
        CONTINUE;
      END IF;
      v_kept := v_kept + 1;

      SELECT CASE v_old_quote.tier
        WHEN 1 THEN COALESCE(p.tier1_price, 0)
        WHEN 2 THEN COALESCE(p.tier2_price, p.tier1_price, 0)
        WHEN 3 THEN COALESCE(p.tier3_price, p.tier1_price, 0)
        ELSE COALESCE(p.tier1_price, 0)
      END, p.current_cost
      INTO v_tier_price, v_current_cost
      FROM products p WHERE p.id = v_item.product_id;

      IF v_has_draws AND v_drawn > 0 THEN
        INSERT INTO quote_items (
          quote_id, section_id, product_id, sort_order, notes,
          price_per_unit, current_cost, suggested_rate, actual_rate, rate_unit,
          acres, calc_mode, price_unit, total_units_needed
        ) VALUES (
          v_new_quote_id, v_new_section_id, v_item.product_id, v_line_pos,
          v_item.notes, v_tier_price, v_current_cost, v_item.suggested_rate,
          v_item.actual_rate, v_item.rate_unit, v_new_acres,
          v_item.calc_mode, v_item.price_unit, v_new_tun
        );
      ELSE
        INSERT INTO quote_items (
          quote_id, section_id, product_id, sort_order, notes,
          price_per_unit, current_cost, suggested_rate, actual_rate, rate_unit,
          acres, calc_mode, price_unit, total_units_needed
        ) VALUES (
          v_new_quote_id, v_new_section_id, v_item.product_id, v_line_pos,
          v_item.notes, v_tier_price, v_current_cost, v_item.suggested_rate,
          v_item.actual_rate, v_item.rate_unit, v_item.acres,
          -- ROLLOVER KEEPS LEVELS: an undrawn line keeps its quantity too (B7: "plus quantities"); without it a
          -- units_direct line (quantity typed, no rate) came over empty and a Firm section held nothing.
          v_item.calc_mode, v_item.price_unit, v_item.total_units_needed
        );
      END IF;
      v_line_pos := v_line_pos + 1;
    END LOOP;
    -- OFF-SEASON: a section left with no line because its products are turned off is not kept, with its level log
    -- (Save refuses a section with no products). A section emptied by draws alone stays, as before.
    IF v_kept = v_sec_kept AND v_sec_off > 0 THEN
      DELETE FROM quote_section_confidence_changes WHERE section_id = v_new_section_id;
      DELETE FROM quote_sections WHERE id = v_new_section_id;
    ELSE
      v_sec_pos := v_sec_pos + 1;
    END IF;
  END LOOP;

  -- OFF-SEASON: each left-out product with what was left to roll over, e.g. 'Seasonal B (5 Gal left)'; the name
  -- alone when no quantity was recorded.
  v_left_out := ARRAY(
    SELECT p.product_name || COALESCE(' (' || trim_scale((v_left_qty->>u.id::text)::numeric)
             || COALESCE(' ' || NULLIF(p.inventory_unit, ''), '') || ' left)', '')
      FROM unnest(v_left_ids) WITH ORDINALITY u(id, n)
      JOIN products p ON p.id = u.id
     ORDER BY u.n);

  -- OFF-SEASON: nothing left but turned-off products is refused as before, now naming them (an empty booking would
  -- still use up the booking's one rollover).
  IF v_kept = 0 AND cardinality(v_left_out) > 0 THEN
    RAISE EXCEPTION 'QUOTE_ALL_PRODUCTS_TURNED_OFF: every product left on % is turned off (%). Turn one back on first.',
      v_old_quote.quote_number, array_to_string(v_left_out, ', ') USING ERRCODE = 'P0001';
  END IF;

  -- B7 (Taha 2026-12-08): store each copied line's money and the booking's totals (2d).
  PERFORM public._rollover_store_totals_20270417(v_new_quote_id);

  -- B7 Send check: record what this copy put in Firm, per product, for an open source.
  IF v_carry THEN
    UPDATE quote_rollover_sources
       SET copied_firm = public._rollover_firm_qty_20270417(v_new_quote_id)
     WHERE quote_id = v_new_quote_id AND source_quote_id = p_quote_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'ROLLOVER_SOURCE_LINK_MISSING: the new booking was not linked to %', v_old_quote.quote_number;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'status', 'created',
    'quote_id', v_new_quote_id,
    'quote_number', v_new_quote_number,
    'season', p_new_season,
    'remainder_rollover', v_has_draws,
    'left_out_products', to_jsonb(v_left_out)
  );
END;
$rollover$;

-- 3c. Rollover's recorded Firm quantity (the first-send check compares against it) reads the line's level.
CREATE OR REPLACE FUNCTION public._rollover_firm_qty_20270417(p_quote_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(jsonb_object_agg(x.product_id::text, x.qty), '{}'::jsonb)
    FROM (SELECT qi.product_id, SUM(COALESCE(qi.total_units_needed, 0)) AS qty
            FROM quote_items qi
            JOIN quote_sections qs ON qs.id = qi.section_id
           -- T1.1: the line's own level.
           WHERE qi.quote_id = p_quote_id AND NULLIF(COALESCE(qi.confidence, qs.confidence), 'none') = 'firm' AND qi.product_id IS NOT NULL
           GROUP BY 1) x;
$function$;

-- 3d. Season-end expiry leaves a booking with a Firm line open (rule 9), as it already does a Planned one.
CREATE OR REPLACE FUNCTION public.auto_expire_quotes(p_idempotency_key text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_quote record;
  v_expired_count integer := 0;
  v_holds_released integer := 0;
  v_hold_count integer;
  v_actor uuid;
  v_cached jsonb;
  v_result jsonb;
BEGIN
  -- #1990 apply review: runs take turns (the nightly job and any manual or retried call), so a second run waits, then
  -- sees the first one's expiries and alerts and sends none twice; a repeated key returns the first result.
  -- A waiting REPEATABLE READ or SERIALIZABLE run would keep its first snapshot and miss those alerts (the cron runs
  -- READ COMMITTED).
  IF current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'AUTO_EXPIRE_NEEDS_READ_COMMITTED: run the quote expiry sweep in a READ COMMITTED transaction (this one is %).',
      current_setting('transaction_isolation') USING ERRCODE = 'serialization_failure';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('crx:auto_expire_quotes', 0));
  IF p_idempotency_key IS NOT NULL THEN
    v_cached := check_idempotency(p_idempotency_key, 'auto_expire_quotes');
    IF v_cached IS NOT NULL THEN
      RETURN v_cached;
    END IF;
  END IF;
  FOR v_quote IN
    SELECT q.* FROM public.quotes q
    WHERE q.expires_at < CURRENT_DATE
      AND q.status IN ('sent', 'revised')
      AND q.deleted_at IS NULL
      -- A5 (2026-06-10): a quote with partial draw-downs is an open season
      -- booking — being past its quote-expiry date is normal business, not an
      -- expired quote. Never auto-expire it (the undrawn balance would be
      -- destroyed: 'expired' is terminal and releases the booking's holds).
      AND NOT EXISTS (
        SELECT 1 FROM public.quote_product_draws d
        WHERE d.quote_id = q.id AND d.quantity_drawn > 0
      )
      -- #5 (2026-06-13, owner gate G-AE = Option 1): Planned Programs are
      -- deliberate season commitments that reserve inventory on purpose — never
      -- silently auto-expire them (that would release the booking's holds out
      -- from under the forecast). Staff close planned quotes by hand if needed.
      AND q.is_planned = false
      -- T1.1 (rule 9): a booking with a Firm line is the grower's commitment: season-end expiry is for bookings
      -- whose lines are all Maybe or Just quoting.
      AND NOT EXISTS (
        SELECT 1 FROM public.quote_items qi JOIN public.quote_sections qs ON qs.id = qi.section_id
        WHERE qi.quote_id = q.id AND NULLIF(COALESCE(qi.confidence, qs.confidence), 'none') = 'firm'
      )
      -- #1959 (Mason 2026-11-17): a booking with a live spray job cannot expire; the
      -- booking live-job trigger would refuse it and fail the whole batch.
      AND NOT EXISTS (
        SELECT 1 FROM public.jobs j
        WHERE (j.quote_id = q.id
               OR j.quote_section_id IN (SELECT qs.id FROM public.quote_sections qs WHERE qs.quote_id = q.id))
          AND j.deleted_at IS NULL AND j.status <> 'cancelled'
      )
    FOR UPDATE SKIP LOCKED
  LOOP
    -- #1959: a job committed after the loop's snapshot but before this row was locked is not in the
    -- filter above; re-check under the lock (fresh snapshot) and skip it rather than fail the night.
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM public.jobs j
      WHERE (j.quote_id = v_quote.id
             OR j.quote_section_id IN (SELECT qs.id FROM public.quote_sections qs WHERE qs.quote_id = v_quote.id))
        AND j.deleted_at IS NULL AND j.status <> 'cancelled'
    );
    -- #2097: the same for a draw. A draw committed after the loop's snapshot but before this row was locked is not
    -- in the A5 filter above (the lock re-checks only the quote row, not its draws); re-check under the lock and
    -- leave the part-drawn booking open with its holds. A draw locks this quote row first, so none can land now.
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM public.quote_product_draws d
      WHERE d.quote_id = v_quote.id AND d.quantity_drawn > 0
    );
    -- T1.1: a line made Firm after the loop's snapshot keeps the booking open too.
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM public.quote_items qi JOIN public.quote_sections qs ON qs.id = qi.section_id
      WHERE qi.quote_id = v_quote.id AND NULLIF(COALESCE(qi.confidence, qs.confidence), 'none') = 'firm'
    );
    -- M1 (2026-06-10): release holds BEFORE the status flip so the AFTER
    -- UPDATE trigger finds 0 active holds and its FK-fragile log insert does
    -- not run. End state identical.
    UPDATE public.inventory_holds SET is_active = false, updated_at = now()
      WHERE source_id = v_quote.id AND is_active = true;
    GET DIAGNOSTICS v_hold_count = ROW_COUNT;
    v_holds_released := v_holds_released + v_hold_count;

    UPDATE public.quotes SET status = 'expired', updated_at = now() WHERE id = v_quote.id;
    v_expired_count := v_expired_count + 1;

    INSERT INTO public.notifications (
      user_id, title, message, notification_type, related_entity_type, related_entity_id
    )
    SELECT
      v_quote.created_by,
      'Quote expired',
      'Quote ' || v_quote.quote_number || ' expired',
      'quote_expired',
      'quote',
      v_quote.id
    FROM public.profiles p
    WHERE v_quote.created_by IS NOT NULL
      AND p.id = v_quote.created_by
      AND p.is_active = true;
  END LOOP;

  -- SEASON END (20261029100000, Mason 2026-10-26): a part-drawn booking stays open past its date
  -- (A5 above), so its rep gets one alert per expiry date to re-check it with the grower. A
  -- re-send sets a new date, which can alert again once it passes. #1959: so does a booking kept
  -- open by a live spray job.
  INSERT INTO public.notifications (
    user_id, title, message, notification_type, related_entity_type, related_entity_id
  )
  SELECT
    q.created_by,
    'Booking past its date',
    'Booking ' || q.quote_number || ' passed its expiry date (' || to_char(q.expires_at, 'Mon DD, YYYY')
      || CASE WHEN EXISTS (
                SELECT 1 FROM public.quote_product_draws d
                WHERE d.quote_id = q.id AND d.quantity_drawn > 0)
              THEN ') with product still to draw. Re-check it with the grower.'
              ELSE ') with a spray job made from it, so it stays open. Re-check it with the grower.'
         END,
    'booking_past_expiry',
    'quote',
    q.id
  FROM public.quotes q
  JOIN public.profiles p ON p.id = q.created_by AND p.is_active = true
  WHERE q.expires_at < CURRENT_DATE
    AND q.status IN ('sent', 'revised')
    AND q.deleted_at IS NULL
    AND (
      (q.is_planned = false AND EXISTS (
        SELECT 1 FROM public.quote_product_draws d
        WHERE d.quote_id = q.id AND d.quantity_drawn > 0
      ))
      -- #1959 (Sol HIGH r4): the scheduler only makes jobs from planned bookings, so a job alerts planned or not.
      OR EXISTS (
        SELECT 1 FROM public.jobs j
        WHERE (j.quote_id = q.id
               OR j.quote_section_id IN (SELECT qs.id FROM public.quote_sections qs WHERE qs.quote_id = q.id))
          AND j.deleted_at IS NULL AND j.status <> 'cancelled'
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.notifications n
      WHERE n.related_entity_id = q.id
        AND n.notification_type = 'booking_past_expiry'
        AND n.created_at >= q.expires_at
    );

  IF v_expired_count > 0 THEN
    v_actor := (
      SELECT id
      FROM public.profiles
      WHERE role = 'admin' AND is_active = true
      ORDER BY created_at
      LIMIT 1
    );

    -- Best-effort summary row using a real active admin actor when one exists;
    -- logging must never cancel the expiry work it summarizes.
    IF v_actor IS NOT NULL THEN
      BEGIN
        INSERT INTO public.activity_feed (event_type, description, performed_by)
        VALUES (
          'quotes_auto_expired',
          'Auto-expired ' || v_expired_count || ' quotes, deactivated ' || v_holds_released || ' inventory hold(s)',
          v_actor
        );
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END IF;
  END IF;

  v_result := jsonb_build_object('expired_count', v_expired_count, 'holds_released', v_holds_released);
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'auto_expire_quotes', v_result);
  END IF;
  RETURN v_result;
END;
$function$;

-- 2. Set lines' levels without a re-send.
CREATE FUNCTION public.set_quote_line_levels(p_quote_id uuid, p_levels jsonb, p_performed_by uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL, p_expected_row_version bigint DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_role text;
  v_quote quotes%ROWTYPE;
  v_fingerprint text;
  v_replay jsonb;
  v_entry jsonb;
  v_item_id uuid;
  v_level text;
  v_item quote_items%ROWTYPE;
  v_section quote_sections%ROWTYPE;
  v_from text;
  v_to text;
  v_drawn boolean;
  v_changed integer := 0;
  v_firm_items uuid[] := '{}';
  v_seen uuid[] := '{}';
  v_drawn_before uuid[] := '{}';
  v_taken_before jsonb;
  v_moved_product text;
  v_unsent_successor text;
  v_warnings jsonb;
  v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'PERFORMED_BY_MISMATCH: p_performed_by must be the signed-in user' USING ERRCODE = '42501';
  END IF;
  SELECT role INTO v_role FROM profiles WHERE id = v_actor AND is_active = true;
  IF v_role IS NULL OR v_role NOT IN ('admin', 'sales_rep') THEN
    RAISE EXCEPTION 'Access denied: admin or sales_rep role required' USING ERRCODE = '42501';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: set_quote_line_levels requires p_idempotency_key';
  END IF;
  IF p_levels IS NULL OR jsonb_typeof(p_levels) <> 'array' OR jsonb_array_length(p_levels) > 500 THEN
    RAISE EXCEPTION 'CONFIDENCE_INVALID: p_levels must be a list of at most 500 {item_id, level}';
  END IF;
  -- One entry per line: a line named twice would log twice and could warn for a level it does not end at.
  IF (SELECT count(DISTINCT e ->> 'item_id') <> count(*) FROM jsonb_array_elements(p_levels) e) THEN
    RAISE EXCEPTION 'CONFIDENCE_INVALID: a line is listed more than once';
  END IF;

  v_fingerprint := encode(extensions.digest(convert_to(jsonb_build_object(
    'actor_id', v_actor, 'quote_id', p_quote_id, 'levels', p_levels, 'expected_row_version', p_expected_row_version
  )::text, 'UTF8'), 'sha256'), 'hex');
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'set_quote_line_levels', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF v_replay -> 'result' IS NULL OR jsonb_typeof(v_replay -> 'result') = 'null' THEN
      RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
    END IF;
    RETURN v_replay -> 'result';
  END IF;

  -- Same lock order as draw_down_quote and _sync_planned_holds: the quote row first.
  SELECT * INTO v_quote FROM quotes WHERE id = p_quote_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'QUOTE_NOT_FOUND';
  END IF;
  IF v_quote.status NOT IN ('draft', 'sent', 'revised') THEN
    RAISE EXCEPTION 'BOOKING_CLOSED: this quote is %; its lines'' levels can no longer change', v_quote.status;
  END IF;
  -- The actor's profile stays as checked until this write commits: a page or role change waits for it (Sol r3 MED 17),
  -- as Dispatch writes do.
  PERFORM 1 FROM profiles WHERE id = v_actor FOR SHARE;
  -- Another rep changes a level only by revising the booking (Mason, 2026-11-20 rule 6). The booking's rep is its
  -- saved rep (salesman_id), as for scheduling (#3866); its creator only while no rep is saved. Read again under the
  -- quote lock, so a deactivation or a rep change while this call waited is seen.
  IF NOT EXISTS (SELECT 1 FROM profiles pr WHERE pr.id = v_actor AND pr.is_active = true
                   AND (pr.role = 'admin'
                        -- A rep whose Quotes & Bookings page is switched off is refused, as job writes refuse 'jobs' (Sol r2 HIGH 1).
                        OR (pr.role = 'sales_rep' AND NOT COALESCE('quotes' = ANY (pr.denied_pages), false)
                            AND (pr.id = v_quote.salesman_id
                                                       OR (v_quote.salesman_id IS NULL AND pr.id = v_quote.created_by))))) THEN
    RAISE EXCEPTION 'CONFIDENCE_VIA_REVISE: another rep changes Firm / Maybe / Just quoting only by revising the booking'
      USING ERRCODE = 'P0001';
  END IF;
  IF p_expected_row_version IS NULL OR p_expected_row_version IS DISTINCT FROM v_quote.row_version THEN
    RAISE EXCEPTION 'QUOTE_STALE_WRITE: this quote changed since it was opened; reload it';
  END IF;

  -- Which lines the booking's draws come off, read once before any change: a batch is judged on the booking as it
  -- stands, whatever order its lines come in (Sol r1 HIGH 8).
  -- A rolled-over booking's first Send checks it against what is left on the old booking by section level, so its
  -- lines follow their sections until that Send (Taha, 23 Dec; Sol r1 HIGH 1, r2 HIGH 2/3, r3 HIGH 1).
  IF EXISTS (SELECT 1 FROM quote_rollover_sources r WHERE r.quote_id = p_quote_id AND r.send_checked_at IS NULL) THEN
    RAISE EXCEPTION 'ROLLOVER_LEVELS_AFTER_SEND: this booking was rolled over from last season. Send it first; then set Firm / Maybe / Just quoting per line.'
      USING ERRCODE = 'P0001';
  END IF;

  -- The mirror, on the booking it was rolled over from: until the new booking's first Send (only a live draft still
  -- waits for it) no line level changes here, up or down. That Send checks only what was Firm here when it was copied,
  -- so a line made Firm here would be missed and let go when this booking is closed (Sol r7 HIGH 4); a line lowered
  -- here would stop that Send with no chip to put it back, and this booking rolls over only once (Taha, 24 Dec).
  -- Before any write, so a call with several lines changes none. The ways out: send that booking, or delete it.
  SELECT COALESCE(nq.quote_number, 'the new booking') INTO v_unsent_successor
    FROM quote_rollover_sources r JOIN quotes nq ON nq.id = r.quote_id
   WHERE r.source_quote_id = p_quote_id AND r.send_checked_at IS NULL AND nq.deleted_at IS NULL AND nq.status = 'draft'
   ORDER BY nq.quote_number
   LIMIT 1;
  IF v_unsent_successor IS NOT NULL THEN
    RAISE EXCEPTION 'ROLLOVER_SOURCE_LEVELS_LOCKED: This booking was rolled over to %, which is not sent yet, so line levels here are locked. Send % first, or delete %. This booking cannot be rolled over a second time.',
      v_unsent_successor, v_unsent_successor, v_unsent_successor USING ERRCODE = 'P0001';
  END IF;
  -- A line asked to be Firm: hold its product row first, as Save does for each line it writes
  -- (guard_inactive_product_line), so a product being turned off right now (set_product_active locks the row) is
  -- waited for, never read as still on. After the quote row, as in Save; in product order, as set_product_active
  -- locks (Sol r7 MED 7).
  PERFORM 1 FROM products p
   WHERE p.id IN (SELECT qi.product_id
                    FROM jsonb_array_elements(p_levels) e
                    JOIN quote_items qi ON qi.quote_id = p_quote_id
                     AND qi.id = CASE WHEN pg_input_is_valid(e ->> 'item_id', 'uuid') THEN (e ->> 'item_id')::uuid END
                    JOIN quote_sections qs ON qs.id = qi.section_id
                   WHERE COALESCE(e ->> 'level', qs.confidence) = 'firm')
   ORDER BY p.id
     FOR SHARE;

  SELECT COALESCE(array_agg(r.item_id), '{}'),
         COALESCE(jsonb_object_agg(r.item_id::text, r.booked - r.remaining) FILTER (WHERE r.remaining < r.booked), '{}')
    INTO v_drawn_before, v_taken_before
    FROM _booking_line_remaining(p_quote_id) r WHERE r.remaining < r.booked;

  FOR v_entry IN SELECT e FROM jsonb_array_elements(p_levels) e LOOP
    IF jsonb_typeof(v_entry) <> 'object' OR NOT (v_entry ? 'item_id') OR NOT (v_entry ? 'level')
       OR (jsonb_typeof(v_entry -> 'level') <> 'null' AND (v_entry ->> 'level') NOT IN ('firm', 'maybe', 'none')) THEN
      RAISE EXCEPTION 'CONFIDENCE_INVALID: each entry is {item_id, level: firm | maybe | none | null}';
    END IF;
    BEGIN
      v_item_id := (v_entry ->> 'item_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'CONFIDENCE_INVALID: item_id is not a line id';
    END;
    -- The same line written two ways (letter case, braces) is still one line.
    IF v_item_id = ANY (v_seen) THEN
      RAISE EXCEPTION 'CONFIDENCE_INVALID: a line is listed more than once';
    END IF;
    v_seen := v_seen || v_item_id;
    v_level := v_entry ->> 'level';
    SELECT * INTO v_item FROM quote_items WHERE id = v_item_id AND quote_id = p_quote_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'QUOTE_LINE_NOT_ON_QUOTE: line % is not on this quote', v_item_id;
    END IF;
    CONTINUE WHEN v_item.confidence IS NOT DISTINCT FROM v_level;
    SELECT * INTO v_section FROM quote_sections WHERE id = v_item.section_id;
    v_from := NULLIF(COALESCE(v_item.confidence, v_section.confidence), 'none');
    v_to := NULLIF(COALESCE(v_level, v_section.confidence), 'none');
    -- Drawn = an open order names this line, or the booking's draws currently come off it. The first holds even
    -- when another line's change would move the pooled draw split off this one (attack run, MED).
    SELECT EXISTS (SELECT 1 FROM order_items oi JOIN orders o ON o.id = oi.order_id
                    WHERE oi.quote_item_id = v_item_id AND o.deleted_at IS NULL AND o.status NOT IN ('cancelled', 'voided'))
        OR v_item_id = ANY (v_drawn_before)
      INTO v_drawn;
    -- A drawn line keeps its own stored level even where the effective level would not change, so a later section
    -- change can never move it (Sol r1 MED 24; r3 MED 6: an order-named line too).
    CONTINUE WHEN v_from IS NOT DISTINCT FROM v_to AND COALESCE(v_drawn, false);
    IF v_from IS DISTINCT FROM v_to THEN
      IF COALESCE(v_drawn, false) THEN
        RAISE EXCEPTION 'LINE_ALREADY_DRAWN: % has already been ordered from this line; its level stays %',
          (SELECT product_name FROM products WHERE id = v_item.product_id),
          COALESCE(initcap(v_from), 'Just quoting');
      END IF;
      -- A turned-off (off-season) product takes no new Firm commitment (Sol r5 HIGH 2), as Save refuses adding it.
      IF v_to = 'firm' AND EXISTS (SELECT 1 FROM products p WHERE p.id = v_item.product_id AND p.is_active IS NOT TRUE) THEN
        RAISE EXCEPTION 'LINE_PRODUCT_INACTIVE: % is turned off, so it can''t be made Firm. Turn it on in Products first.',
          (SELECT product_name FROM products WHERE id = v_item.product_id) USING ERRCODE = 'P0001';
      END IF;
      -- A line quoted in a unit other than its product's stock unit holds nothing it can count: Save refuses it, so a
      -- line goes Firm only once it is revised into the stock unit (Sol r4 MED 4).
      IF v_to = 'firm' AND NOT EXISTS (SELECT 1 FROM products p WHERE p.id = v_item.product_id
                                         AND _unit_matches_stock_unit(v_item.unit_size, COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size))) THEN
        RAISE EXCEPTION 'LINE_UNIT_CHECK: % is quoted in % but stocked in another unit. Revise the line into its stock unit, then make it Firm.',
          (SELECT product_name FROM products WHERE id = v_item.product_id), COALESCE(NULLIF(btrim(v_item.unit_size), ''), 'no unit')
          USING ERRCODE = 'P0001';
      END IF;
      INSERT INTO quote_section_confidence_changes (quote_id, section_id, section_name, from_level, to_level, changed_by, source, item_id)
      VALUES (p_quote_id, v_item.section_id, COALESCE(v_section.section_name, ''), v_from, v_to, v_actor, 'line', v_item_id);
    END IF;
    UPDATE quote_items SET confidence = v_level WHERE id = v_item_id;
    v_changed := v_changed + 1;
    IF v_to = 'firm' AND v_from IS DISTINCT FROM 'firm' THEN
      v_firm_items := v_firm_items || v_item_id;
    END IF;
  END LOOP;

  -- What is already ordered or scheduled stays on the lines it came off: a change that would move it onto another
  -- line (and so free or re-hold stock) is refused (Taha, 23 Dec; Sol r1 HIGH 8, r2 HIGH 4).
  SELECT pr.product_name INTO v_moved_product
    FROM _booking_line_remaining(p_quote_id) r JOIN products pr ON pr.id = r.product_id
   WHERE (r.booked - r.remaining) IS DISTINCT FROM COALESCE((v_taken_before ->> r.item_id::text)::numeric, 0)
   ORDER BY pr.product_name LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'LINE_DRAW_WOULD_MOVE: this change would move % already ordered or scheduled onto another line. Revise the booking to change it.',
      v_moved_product USING ERRCODE = 'P0001';
  END IF;

  -- Nothing changed: no version bump and no hold rebuild, so another editor's page stays current (Sol r1 MED 23).
  IF v_changed = 0 THEN
    v_result := jsonb_build_object('row_version', v_quote.row_version, 'changed', 0, 'warnings', '[]'::jsonb);
    INSERT INTO idempotency_keys (idempotency_key, operation, result, request_actor_id, request_fingerprint)
    VALUES (p_idempotency_key, 'set_quote_line_levels', v_result, v_actor, v_fingerprint);
    RETURN v_result;
  END IF;
  -- Moves the row version once, so an open draw or edit window reloads instead of acting on old levels.
  UPDATE quotes SET updated_at = now() WHERE id = p_quote_id RETURNING row_version INTO v_quote.row_version;
  PERFORM _sync_planned_holds(p_quote_id, v_actor);

  -- Never blocks: a line moved to Firm whose product is short is saved, and the rep is told whose holds use the stock.
  SELECT COALESCE(jsonb_agg(w ORDER BY w ->> 'product_name'), '[]'::jsonb) INTO v_warnings
    FROM (SELECT jsonb_build_object('product_id', need.product_id, 'product_name', pr.product_name,
                   'short_by', trim_scale(need.qty - GREATEST(0, onhand.qty - others.qty)),
                   'other_customers', others.names) AS w
            -- Per product, what this booking now holds (every Firm line of it, not only the ones just moved), live
            -- holds only: a Firm line whose need date has passed reserves nothing (Sol r3 MED 7).
            -- A draft holds nothing yet, but Purchasing already counts its Firm lines: there the need is its Firm lines
            -- whose need date has not passed (Sol r4 MED 12).
            FROM (SELECT h.product_id, SUM(h.quantity) AS qty
                    FROM inventory_holds h
                   WHERE v_quote.status <> 'draft'
                     AND h.source_id = p_quote_id AND h.hold_type = 'crop_program' AND h.is_active
                     AND (h.expires_at IS NULL OR h.expires_at >= (now() AT TIME ZONE 'America/Chicago')::date)
                     AND h.product_id IN (SELECT m.product_id FROM quote_items m WHERE m.id = ANY (v_firm_items))
                   GROUP BY h.product_id
                  UNION ALL
                  SELECT r.product_id, SUM(r.remaining)
                    FROM _booking_line_remaining(p_quote_id) r
                    JOIN quote_items qi ON qi.id = r.item_id
                    JOIN quote_sections qs ON qs.id = r.section_id
                   WHERE v_quote.status = 'draft'
                     AND NULLIF(COALESCE(qi.confidence, qs.confidence), 'none') = 'firm' AND r.remaining > 0
                     AND (r.needed_by_date IS NULL OR r.needed_by_date >= (now() AT TIME ZONE 'America/Chicago')::date)
                     AND r.product_id IN (SELECT m.product_id FROM quote_items m WHERE m.id = ANY (v_firm_items))
                   GROUP BY r.product_id) need
            JOIN products pr ON pr.id = need.product_id
            -- The warehouse's own balance (get_inventory_overview): on hand less prebooked orders, less every other
            -- live hold (any grower, this one's other records too); an expired hold reserves nothing (Sol r1 HIGH 9).
            -- Main Warehouse, as Purchasing counts it (Sol r2 HIGH 6).
            CROSS JOIN LATERAL (SELECT COALESCE(SUM(i.quantity_available - COALESCE(i.quantity_prebooked, 0)), 0) AS qty
                                  FROM inventory i WHERE i.product_id = need.product_id AND i.location = 'Main Warehouse') onhand
            CROSS JOIN LATERAL (SELECT COALESCE(SUM(h.quantity), 0) AS qty,
                                       COALESCE(jsonb_agg(DISTINCT c.farm_name)
                                         FILTER (WHERE c.farm_name IS NOT NULL AND h.customer_id IS DISTINCT FROM v_quote.customer_id),
                                         '[]'::jsonb) AS names
                                  FROM inventory_holds h LEFT JOIN customers c ON c.id = h.customer_id
                                 WHERE h.product_id = need.product_id AND h.is_active
                                   AND (h.expires_at IS NULL OR h.expires_at >= (now() AT TIME ZONE 'America/Chicago')::date)
                                   AND h.source_id IS DISTINCT FROM p_quote_id) others
           WHERE need.qty > GREATEST(0, onhand.qty - others.qty)) x(w);

  v_result := jsonb_build_object('row_version', v_quote.row_version, 'changed', v_changed, 'warnings', v_warnings);
  INSERT INTO idempotency_keys (idempotency_key, operation, result, request_actor_id, request_fingerprint)
  VALUES (p_idempotency_key, 'set_quote_line_levels', v_result, v_actor, v_fingerprint);
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.set_quote_line_levels(uuid, jsonb, uuid, text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_quote_line_levels(uuid, jsonb, uuid, text, bigint) TO authenticated;
COMMENT ON FUNCTION public.set_quote_line_levels(uuid, jsonb, uuid, text, bigint) IS
  'T1.1: set Firm / Maybe / Just quoting (none) or back to the section level (null) on lines of a draft, sent or revised quote, '
  'without a re-send. Admin or the booking''s rep; drawn lines refused; holds re-sync; short stock warns, never blocks.';

DO $postflight$
BEGIN
  IF EXISTS (
    SELECT 1 FROM (VALUES
        ('public._booking_line_remaining(uuid)', 'f6956a56712ab08f680da5f6b9dde4b6'),
        ('public._sync_planned_holds(uuid,uuid)', 'ff34aa519c7c3dc5f5769079c9d8bf1b'),
        ('public.get_purchasing_plan(integer)', 'fc4416dfe078e0ca55b937a770a37a4b'),
        ('public._rollover_quote_to_season_replay_impl_20261015(uuid,integer,uuid,text)', '352133275328e64f17d74d4caaa87ea6'),
        ('public._rollover_firm_qty_20270417(uuid)', '042dedb419d089f693d027407e56de96'),
        ('public.auto_expire_quotes(text)', '39a3ef0f6444e56149feb42bfc66b680')) AS pin(sig, body_md5)
      LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
  ) OR EXISTS (SELECT 1 FROM pg_temp.quote_line_level_acl a JOIN pg_proc p ON p.oid = a.oid WHERE p.proacl::text IS DISTINCT FROM a.acl)
    OR NOT has_function_privilege('authenticated', 'public.set_quote_line_levels(uuid,jsonb,uuid,text,bigint)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.set_quote_line_levels(uuid,jsonb,uuid,text,bigint)', 'EXECUTE')
    OR EXISTS (SELECT 1 FROM public.quote_items WHERE confidence IS NOT NULL)
    OR (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.quote_items'::regclass
         AND tgname IN ('quote_items_line_level_stash', 'quote_items_line_level_restore') AND tgenabled = 'O') <> 2
    OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.quotes'::regclass
                    AND tgname = 'quotes_line_level_customer_change' AND tgenabled = 'O')
    OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public._quote_line_level_customer_change()')
                    AND p.proowner = 'postgres'::regrole AND p.prosecdef
                    AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[])
    OR has_function_privilege('anon', 'public._quote_line_level_customer_change()', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public._quote_line_level_customer_change()', 'EXECUTE') THEN
    RAISE EXCEPTION 'QUOTE_LINE_LEVEL_POSTFLIGHT: unexpected bodies, grants or line levels';
  END IF;
END
$postflight$;
