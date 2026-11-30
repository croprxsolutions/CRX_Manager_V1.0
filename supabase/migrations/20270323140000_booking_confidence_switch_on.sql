-- ============================================================================
-- 20270323140000_booking_confidence_switch_on
-- Booking confidence switch-on: Firm / Maybe / Just quoting (Mason's rules, 2026-11-20,
-- docs/plans/2026-11-20-booking-confidence-rules.md; plan approved by Taha 2026-11-30).
-- STATUS: NOT APPLIED. Main restamps at merge time.
--
-- WHAT
--   1. Levels: every 'likely' section becomes 'maybe' (logged); quote_sections.confidence
--      CHECK is now firm | maybe (NULL = Just quoting).
--   2. quote_sections.confidence_set_at_switch_on (the "set at switch-on" tag) and
--      quote_section_confidence_changes (the level log: section, from, to, who, when, source).
--   3. Switch-on (rule 7), once: a blank section of a sent or revised booking with something
--      still owed becomes Firm if the booking has the Planned switch on, else Maybe, and is
--      tagged. Drafts stay blank. A level someone chose is kept. A fully drawn section stays blank.
--   4. Holds follow Firm (D3, C2): _sync_planned_holds holds booked minus drawn for the Firm
--      sections of a sent or revised booking only, and no longer reads is_planned. A job draw
--      comes off its own section first; every other draw comes off Maybe and blank lines first,
--      latest-needed first (rule 9, same order as get_purchasing_plan). It re-syncs every open
--      booking here, on Send / Revise / back to draft (status trigger) and on every booking draw
--      (quote_product_draws trigger), so a level change or a draw takes effect at once.
--   5. Save writer: refuses any other level (CONFIDENCE_INVALID); logs each change; keeps the tag
--      until the level changes or confidence_reviewed is sent. save_quote: any rep may change a
--      level on a sent or revised booking via Revise (rule 6), like prices.
--   6. Signed-in users cannot write quote_sections directly (SELECT only, unchanged), so every level
--      change goes through the save writer: logged, holds synced.
--   7. run_data_integrity_sweep (f): a booking hold is an orphan unless its booking is sent or revised.
--   NOT CHANGED: get_purchasing_plan (Mason's PR 3), jobs (still need the Planned switch),
--   duplicate (already starts blank), roll over, restore, manual and job holds.
--
-- HOLD DROPS NEED MASON'S "I approve" (Sol 45): drafts lose their Planned holds, and a Planned
--   booking's Maybe sections stop holding. Before applying, run the read-only
--   scripts/smoke/booking-confidence-hold-drops.sql (per grower, booking and product, before,
--   after, why). If it lists nothing, apply as is. If it lists rows, this file refuses
--   (HOLD_DROPS_NEED_APPROVAL) unless public.booking_confidence_switch_on_approval holds a row for
--   that list's md5. The row comes from its own reviewed migration, made from
--   scripts/smoke/booking-confidence-drops-approval.template.sql and stamped just before this file,
--   added only after the owner's "I approve" on that exact list for that database (live: Mason).
--
-- ROLLBACK: scripts/smoke/booking-confidence-switch-on-reverse.sql (one transaction). It puts back
--   the levels this file set (a level changed since is kept), the old bodies, the old CHECK, drops
--   the tag, the log and the triggers, and re-syncs open bookings with the old hold rule.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE booking_confidence_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.booking_confidence_tx') IS NULL THEN
    RAISE EXCEPTION 'BOOKING_CONFIDENCE_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.booking_confidence_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'BOOKING_CONFIDENCE_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'quote_sections'
              AND column_name = 'confidence_set_at_switch_on')
     OR to_regclass('public.quote_section_confidence_changes') IS NOT NULL
     OR to_regprocedure('public._booking_line_remaining(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'BOOKING_CONFIDENCE_PREFLIGHT: the switch-on has already run here';
  END IF;
  IF pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conrelid = 'public.quote_sections'::regclass
                            AND conname = 'quote_sections_confidence_check'))
     IS DISTINCT FROM 'CHECK ((confidence = ANY (ARRAY[''firm''::text, ''likely''::text, ''maybe''::text])))' THEN
    RAISE EXCEPTION 'BOOKING_CONFIDENCE_PREFLIGHT: quote_sections_confidence_check is not the 20270127110000 CHECK';
  END IF;
  -- The four re-emitted bodies, pinned (one overload each, owner, mode, search_path, grants).
  IF EXISTS (
    SELECT 1 FROM (VALUES
        ('_sync_planned_holds', 'public._sync_planned_holds(uuid,uuid)', 'ba04c6179bf34fc89e8df12ba7cda9cf',
          ARRAY['postgres', 'service_role']),
        ('_save_quote_below_cost_impl_20260810', 'public._save_quote_below_cost_impl_20260810(uuid,jsonb,jsonb,uuid,text)',
          '5cda965f99ff0c584c7419b65eb58264', ARRAY['postgres']),
        ('save_quote', 'public.save_quote(uuid,jsonb,jsonb,uuid,text)', '0d3d7e3ed2da614079e054ff081de316',
          ARRAY['authenticated', 'postgres', 'service_role']),
        ('run_data_integrity_sweep', 'public.run_data_integrity_sweep()', '62a1cd5598d0bab5b41a03dea1c2a2c6',
          ARRAY['postgres', 'service_role'])
      ) AS pin(fn, sig, body_md5, execs)
      LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE p.oid IS NULL
        OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1
        OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
        OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
        OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
        OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                   FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1) IS DISTINCT FROM pin.execs
  ) THEN
    RAISE EXCEPTION 'BOOKING_CONFIDENCE_PREFLIGHT: a re-emitted function is not its reviewed body, owner, mode, search_path or grants';
  END IF;
END;
$preflight$;

-- No booking, line, draw, job or hold changes while this runs, so the drop check below sees every
-- change (taken in one place, in one order).
LOCK TABLE public.quotes, public.quote_sections, public.quote_items, public.quote_product_draws,
  public.jobs, public.job_product_draws, public.inventory_holds IN SHARE ROW EXCLUSIVE MODE;

-- Today's active booking holds of every open booking, per booking and product (the drop check below).
CREATE TEMP TABLE booking_confidence_holds_before ON COMMIT DROP AS
SELECT h.source_id AS quote_id, q.customer_id, h.product_id, SUM(h.quantity) AS qty
  FROM public.inventory_holds h
  JOIN public.quotes q ON q.id = h.source_id
 WHERE h.is_active AND h.hold_type = 'crop_program'
   AND q.deleted_at IS NULL AND q.status IN ('draft', 'sent', 'revised')
 GROUP BY 1, 2, 3;

-- 2. The tag and the level log.
ALTER TABLE public.quote_sections
  ADD COLUMN confidence_set_at_switch_on boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.quote_sections.confidence_set_at_switch_on IS
  'True when the one-time booking confidence switch-on set this level, until a rep changes it or marks it reviewed.';

CREATE TABLE public.quote_section_confidence_changes (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  quote_id    uuid        NOT NULL REFERENCES public.quotes(id) ON DELETE CASCADE,
  -- No foreign key: a save re-inserts a booking's sections under the same ids, and the log must survive it.
  section_id  uuid        NOT NULL,
  section_name text       NOT NULL,
  from_level  text        NULL CHECK (from_level IN ('firm', 'likely', 'maybe')),
  to_level    text        NULL CHECK (to_level IN ('firm', 'maybe')),
  changed_by  uuid        NULL,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  source      text        NOT NULL CHECK (source IN ('save', 'switch_on', 'likely_to_maybe'))
);
CREATE INDEX quote_section_confidence_changes_quote_idx ON public.quote_section_confidence_changes (quote_id, changed_at);
COMMENT ON TABLE public.quote_section_confidence_changes IS
  'Every change of a booking section''s level (Firm / Maybe / blank = Just quoting): who, when, from, to (Mason, 2026-11-20 rule 6). Written only by the save writer and the switch-on.';
ALTER TABLE public.quote_section_confidence_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.quote_section_confidence_changes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.quote_section_confidence_changes TO authenticated;
CREATE POLICY quote_section_confidence_changes_select ON public.quote_section_confidence_changes
  FOR SELECT TO authenticated USING ((SELECT public.is_admin()) OR (SELECT public.is_sales_rep()));

-- 1. Likely becomes Maybe (staging and local only: live had no sections on 2026-11-30).
WITH mapped AS (
  UPDATE public.quote_sections SET confidence = 'maybe' WHERE confidence = 'likely'
  RETURNING id, quote_id, section_name
)
INSERT INTO public.quote_section_confidence_changes (quote_id, section_id, section_name, from_level, to_level, changed_by, source)
SELECT quote_id, id, section_name, 'likely', 'maybe', NULL, 'likely_to_maybe' FROM mapped;

ALTER TABLE public.quote_sections DROP CONSTRAINT quote_sections_confidence_check,
  ADD CONSTRAINT quote_sections_confidence_check CHECK (confidence IN ('firm', 'maybe'));
COMMENT ON COLUMN public.quote_sections.confidence IS
  'Booking level: firm (buys and holds once sent), maybe (planning total only, never buys or holds). NULL = Just quoting (counts nothing).';

-- 4a. What is still owed on each line of one booking, after its draws. A job draw comes off its own
-- section's lines first (in line order). Every other draw (order draws, which record no section,
-- and job draws beyond their section) comes off the latest-needed lines first, undated last,
-- Maybe and blank lines before Firm ones (rule 9), as get_purchasing_plan orders them.
CREATE FUNCTION public._booking_line_remaining(p_quote_id uuid)
RETURNS TABLE (item_id uuid, section_id uuid, product_id uuid, needed_by_date date, booked numeric, remaining numeric)
LANGUAGE sql STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH li AS (
    SELECT qi.id AS item_id, qi.section_id, qi.product_id, qs.needed_by_date,
           COALESCE(qs.sort_order, 0) AS s_sort, COALESCE(qi.sort_order, 0) AS i_sort,
           qi.total_units_needed AS qty, (qs.confidence IS NOT DISTINCT FROM 'firm') AS firm
      FROM quote_items qi
      JOIN quote_sections qs ON qs.id = qi.section_id
     WHERE qi.quote_id = p_quote_id AND qi.product_id IS NOT NULL AND qi.total_units_needed > 0
  ),
  jd AS (
    SELECT j.quote_section_id AS section_id, d.product_id, SUM(d.quantity_drawn) AS drawn
      FROM job_product_draws d
      JOIN jobs j ON j.id = d.job_id
      JOIN quote_sections s ON s.id = j.quote_section_id AND s.quote_id = d.quote_id
     WHERE d.quote_id = p_quote_id
     GROUP BY 1, 2
  ),
  dt AS (
    SELECT x.product_id, SUM(x.q) AS total
      FROM (SELECT d.product_id, COALESCE(d.quantity_drawn, 0) AS q FROM quote_product_draws d WHERE d.quote_id = p_quote_id
            UNION ALL
            SELECT d.product_id, COALESCE(d.quantity_drawn, 0) FROM job_product_draws d WHERE d.quote_id = p_quote_id) x
     GROUP BY 1
  ),
  s1 AS (
    SELECT li.*,
           li.qty - LEAST(li.qty, GREATEST(0, COALESCE(jd.drawn, 0)
             - (SUM(li.qty) OVER (PARTITION BY li.section_id, li.product_id ORDER BY li.i_sort, li.item_id
                                  ROWS UNBOUNDED PRECEDING) - li.qty))) AS rem1
      FROM li LEFT JOIN jd ON jd.section_id = li.section_id AND jd.product_id = li.product_id
  ),
  s2 AS (
    SELECT s1.*, GREATEST(COALESCE(dt.total, 0) - SUM(s1.qty - s1.rem1) OVER (PARTITION BY s1.product_id), 0) AS pool
      FROM s1 LEFT JOIN dt ON dt.product_id = s1.product_id
  )
  SELECT s2.item_id, s2.section_id, s2.product_id, s2.needed_by_date, s2.qty,
         s2.rem1 - LEAST(s2.rem1, GREATEST(0, s2.pool
           - (SUM(s2.rem1) OVER (PARTITION BY s2.product_id
                                 ORDER BY s2.firm, s2.needed_by_date DESC NULLS LAST, s2.s_sort DESC, s2.i_sort DESC, s2.item_id DESC
                                 ROWS UNBOUNDED PRECEDING) - s2.rem1)))
    FROM s2;
$function$;
REVOKE ALL ON FUNCTION public._booking_line_remaining(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._booking_line_remaining(uuid) TO service_role;

-- 3. The one-time switch-on (rule 7), logged and tagged. What is still owed is judged in the holds'
-- own draw order (Maybe and blank lines before Firm ones), so a section the draws already covered
-- stays blank instead of being tagged with nothing owed.
WITH owed AS (
  SELECT DISTINCT r.section_id, q.is_planned
    FROM public.quotes q
    CROSS JOIN LATERAL public._booking_line_remaining(q.id) r
   WHERE q.deleted_at IS NULL AND q.status IN ('sent', 'revised') AND r.remaining > 0
), marked AS (
  UPDATE public.quote_sections s
     SET confidence = CASE WHEN o.is_planned THEN 'firm' ELSE 'maybe' END,
         confidence_set_at_switch_on = true
    FROM owed o
   WHERE s.id = o.section_id AND s.confidence IS NULL
  RETURNING s.id, s.quote_id, s.section_name, s.confidence
)
INSERT INTO public.quote_section_confidence_changes (quote_id, section_id, section_name, from_level, to_level, changed_by, source)
SELECT quote_id, id, section_name, NULL, confidence, NULL, 'switch_on' FROM marked;

-- A booking whose levels this file set moves its version, so a page opened before it is told to
-- reload instead of saving the old blank level back.
UPDATE public.quotes SET updated_at = now()
 WHERE id IN (SELECT quote_id FROM public.quote_section_confidence_changes);

-- 4b. Holds follow Firm.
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

-- Send, Revise, back to draft, delete and restore change what holds: re-sync on each.
CREATE FUNCTION public._sync_booking_holds_on_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM _sync_planned_holds(NEW.id, auth.uid());
  RETURN NULL;
END;
$function$;
CREATE TRIGGER trg_sync_booking_holds_on_status
  AFTER UPDATE OF status, deleted_at ON public.quotes
  FOR EACH ROW
  WHEN ((OLD.status IN ('sent', 'revised')) IS DISTINCT FROM (NEW.status IN ('sent', 'revised'))
        OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION public._sync_booking_holds_on_status();

-- A booking draw re-syncs its holds: draw_down_quote takes a draw off the holds in place, but an
-- order draw comes off Maybe and blank lines first (rule 9), so the Firm hold is rebuilt.
CREATE FUNCTION public._sync_booking_holds_on_draw() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM _sync_planned_holds(CASE WHEN TG_OP = 'DELETE' THEN OLD.quote_id ELSE NEW.quote_id END, auth.uid());
  IF TG_OP = 'UPDATE' AND OLD.quote_id IS DISTINCT FROM NEW.quote_id THEN
    PERFORM _sync_planned_holds(OLD.quote_id, auth.uid());
  END IF;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER trg_sync_booking_holds_on_draw
  AFTER INSERT OR UPDATE OR DELETE ON public.quote_product_draws
  FOR EACH ROW EXECUTE FUNCTION public._sync_booking_holds_on_draw();

REVOKE ALL ON FUNCTION public._sync_booking_holds_on_status(), public._sync_booking_holds_on_draw()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._sync_booking_holds_on_status(), public._sync_booking_holds_on_draw() TO service_role;

-- 5. Save writer and wrapper; 7. integrity sweep (bodies otherwise the pinned ones).

CREATE OR REPLACE FUNCTION public._save_quote_below_cost_impl_20260810(p_quote_id uuid, p_quote_payload jsonb, p_sections jsonb, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_quote_id uuid;
  v_section_id uuid;
  v_item jsonb;
  v_section jsonb;
  v_status text;
  v_old_status text;
  v_quote_owner uuid;
  v_old_commission_split jsonb;
  v_old_row_version bigint;
  v_expected_row_version bigint;
  v_tier int;
  v_server_totals record;
  v_drawn_guard record;
  v_allowed_transitions jsonb := '{
    "draft": ["sent"],
    "sent": ["revised","accepted","declined","expired"],
    "revised": ["sent","accepted","declined","expired"]
  }'::jsonb;
  v_cached_quote_id uuid;
  v_cached_row_version bigint;
  v_existing jsonb;
  v_result jsonb;
  v_request_fingerprint text;
  -- SNAPSHOT<<< prior-item cost map (id -> {p: product_id, c: cost}) captured
  -- before the delete+reinsert. Strictly id-keyed; no product_id fallback.
  v_prior_item_costs jsonb := '{}'::jsonb;
  -- Ids already claimed by an earlier payload row in THIS save. Each prior id
  -- may be consumed at most once (P1-B); a repeat is a hard domain error.
  v_consumed_item_ids jsonb := '{}'::jsonb;
  -- Per-row scratch for the reinsert loop.
  v_payload_item_id text;
  v_reuse_item_id uuid;
  v_preserved_cost bigint;
  v_consumed_prior_ids jsonb := '{}'::jsonb;
  v_fallback_prior_id text;
  v_fallback_distinct_costs int;
  v_idless_by_product jsonb := '{}'::jsonb;
  v_idless_count int;
  v_fallback_candidates int;
  -- The id actually written for this row, and the client-key -> id map returned
  -- to the caller. save_quote deletes and reinserts every line, so a browser
  -- that added new lines has no way to learn their ids; without this it keeps
  -- sending them id-less forever and the second save trips the ambiguity guard
  -- (two new lines of one product). client_key is an opaque caller-supplied
  -- string used only to address the response -- it is never an id and never
  -- influences which snapshot a row receives. (Codex round 28.)
  v_new_item_id uuid;
  v_client_key text;
  v_item_ids jsonb := '{}'::jsonb;
  -- PRICE OVERRIDE (20261029120000): saved line ids the rep ticked "grower agreed" on.
  v_confirmed_ids jsonb := '{}'::jsonb;
  v_pc record;
  -- >>>SNAPSHOT
  -- PRICE LOCK (20261027040000): a quote that has been sent (it has a quote_versions row) keeps
  -- each existing line's stored price on every save. Only a manual price (price_override) or the
  -- line's use_todays_price flag changes it; a new line takes today's tier price. A draft that was
  -- never sent follows the catalog as before (Mason, 2026-10-14).
  v_price_locked boolean := false;
  v_carry_prices jsonb := '{}'::jsonb;
  -- SECTION IDS (20270125110000, bookings Phase A PR 1a). A screen that sends
  -- section_ids_v1 = true names each saved section by its id, and the section is
  -- re-inserted under that same id, so a spray job scheduled from it keeps its link.
  v_section_ids_v1 boolean := COALESCE(p_quote_payload->'section_ids_v1' = 'true'::jsonb, false);
  v_prior_section_ids uuid[] := ARRAY[]::uuid[];
  v_reused_section_ids uuid[] := ARRAY[]::uuid[];
  v_payload_section_id text;
  v_section_client_key text;
  v_section_ids jsonb := '{}'::jsonb;
  v_section_job record;
  v_prior_planning jsonb := '{}'::jsonb;
  v_timing text;
  v_confidence text;
  v_locked_sections jsonb := '{}'::jsonb;
  v_locked_key text;
  -- BOOKING CONFIDENCE (switch-on): the section's level before this save, and its switch-on tag.
  v_prior_confidence text;
  v_switch_on_tag boolean;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM profiles
    WHERE id = v_actor AND role IN ('admin','sales_rep') AND is_active = true
  ) THEN
    RAISE EXCEPTION 'Not authorized to save quotes';
  END IF;

  v_request_fingerprint := md5(jsonb_build_object(
    'quote_id', p_quote_id,
    'quote_payload', p_quote_payload,
    'sections', p_sections,
    'performed_by', p_performed_by
  )::text);

  -- Quote ownership is checked before the idempotency lookup so a SECURITY
  -- DEFINER replay cannot expose another rep's result. The check is deliberately
  -- non-locking here: every idempotent Quote writer must take the advisory lock
  -- before any Quote row lock. Ownership is checked again under the later row
  -- lock before a replay return or direct mutation.
  IF p_quote_id IS NOT NULL
     AND NOT public.is_admin()
     AND NOT EXISTS (
       SELECT 1 FROM quotes
       WHERE id = p_quote_id
         AND (created_by = v_actor OR current_setting('crx.price_only_quote_save', true) = p_quote_id::text)
     ) THEN
    RAISE EXCEPTION 'NOT_QUOTE_OWNER';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'save_quote');
    IF v_existing IS NOT NULL THEN
      -- A create replay has no p_quote_id to authorize before the lookup, so
      -- bind the cached result to its real target before releasing it. Existing
      -- saves must also reject a key cached for a different quote.
      v_cached_quote_id := NULLIF(v_existing->>'quote_id', '')::uuid;
      IF v_cached_quote_id IS NULL THEN
        RAISE EXCEPTION 'SAVE_QUOTE_RESULT_INVALID';
      END IF;
      IF p_quote_id IS NOT NULL
         AND p_quote_id IS DISTINCT FROM v_cached_quote_id THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_CONFLICT';
      END IF;
      IF NOT public.is_admin()
         AND NOT EXISTS (
           SELECT 1 FROM quotes
           WHERE id = v_cached_quote_id
             AND (created_by = v_actor OR current_setting('crx.price_only_quote_save', true) = v_cached_quote_id::text)
      ) THEN
        RAISE EXCEPTION 'NOT_QUOTE_OWNER';
      END IF;
      IF v_existing->>'_request_fingerprint' IS DISTINCT FROM v_request_fingerprint THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_CONFLICT';
      END IF;
      IF jsonb_typeof(v_existing->'row_version') <> 'number'
         OR (v_existing->>'row_version') !~ '^(0|[1-9][0-9]*)$' THEN
        RAISE EXCEPTION 'SAVE_QUOTE_RESULT_INVALID';
      END IF;
      v_cached_row_version := (v_existing->>'row_version')::bigint;
      SELECT created_by, row_version
        INTO v_quote_owner, v_old_row_version
      FROM quotes
      WHERE id = v_cached_quote_id
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'QUOTE_STALE_WRITE: quote changed after the saved request completed — reload to review the current quote before continuing';
      END IF;
      IF NOT public.is_admin() AND v_quote_owner IS DISTINCT FROM v_actor AND current_setting('crx.price_only_quote_save', true) IS DISTINCT FROM v_cached_quote_id::text THEN
        RAISE EXCEPTION 'NOT_QUOTE_OWNER';
      END IF;
      IF v_old_row_version IS DISTINCT FROM v_cached_row_version THEN
        RAISE EXCEPTION 'QUOTE_STALE_WRITE: quote changed after the saved request completed — reload to review the current quote before continuing';
      END IF;
      RETURN v_existing;
    END IF;
  END IF;

  v_status := COALESCE(p_quote_payload->>'status', 'draft');
  v_tier := COALESCE((p_quote_payload->>'tier')::int, 1);

  IF p_quote_id IS NOT NULL THEN
    -- LAYER2-COORD (#5): lock the quote row up front (FOR UPDATE) so the unplan
    -- guard's job_product_draws check below can't be raced by a concurrent job
    -- schedule (_sync_quote_job_reservations locks the same row FOR UPDATE, so
    -- the two serialize). Was: SELECT status ... WHERE id = p_quote_id;
    SELECT created_by, status, commission_split, row_version
      INTO v_quote_owner, v_old_status, v_old_commission_split, v_old_row_version
    FROM quotes WHERE id = p_quote_id FOR UPDATE;
    IF v_old_status IS NULL THEN
      RAISE EXCEPTION 'Quote not found: %', p_quote_id;
    END IF;
    IF NOT public.is_admin() AND v_quote_owner IS DISTINCT FROM v_actor AND current_setting('crx.price_only_quote_save', true) IS DISTINCT FROM p_quote_id::text THEN
      RAISE EXCEPTION 'NOT_QUOTE_OWNER';
    END IF;

    -- Lost-update guard (2026-07-22): when the client passes the split it
    -- originally loaded (commission_split_expected), reject a split overwrite
    -- if a different value landed in between (stale-tab last-write-wins).
    -- Callers that omit commission_split_expected behave exactly as before.
    IF p_quote_payload ? 'commission_split_expected'
       AND p_quote_payload->'commission_split' IS NOT NULL
       AND COALESCE(v_old_commission_split, 'null'::jsonb) IS DISTINCT FROM COALESCE(p_quote_payload->'commission_split_expected', 'null'::jsonb)
       AND COALESCE(v_old_commission_split, 'null'::jsonb) IS DISTINCT FROM p_quote_payload->'commission_split' THEN
      RAISE EXCEPTION 'COMMISSION_SPLIT_CONFLICT: this quote''s commission split was changed elsewhere after you opened it — reload the quote and re-apply your change';
    END IF;

    IF NOT (p_quote_payload ? 'row_version_expected')
       OR jsonb_typeof(p_quote_payload->'row_version_expected') <> 'number'
       OR (p_quote_payload->>'row_version_expected') !~ '^(0|[1-9][0-9]*)$' THEN
      RAISE EXCEPTION 'QUOTE_STALE_WRITE: quote changed after this page opened — reload to review the current quote before saving';
    END IF;
    v_expected_row_version := (p_quote_payload->>'row_version_expected')::bigint;
    IF v_expected_row_version IS DISTINCT FROM v_old_row_version THEN
      RAISE EXCEPTION 'QUOTE_STALE_WRITE: quote changed after this page opened — reload to review the current quote before saving';
    END IF;

    IF v_status IS DISTINCT FROM v_old_status THEN
      IF NOT (
        v_allowed_transitions->v_old_status IS NOT NULL
        AND v_allowed_transitions->v_old_status ? v_status
      ) THEN
        RAISE EXCEPTION 'Invalid status transition: % -> %', v_old_status, v_status;
      END IF;
      -- (i) a booking with a live spray job cannot be accepted, declined or expired: the job
      -- must be cancelled first (Mason, 2026-11-17).
      IF v_status IN ('accepted', 'declined', 'expired') THEN
        SELECT j.job_number, j.status INTO v_section_job
        FROM jobs j
        WHERE (j.quote_id = p_quote_id
               OR j.quote_section_id IN (SELECT qs.id FROM quote_sections qs WHERE qs.quote_id = p_quote_id))
          AND j.deleted_at IS NULL AND j.status <> 'cancelled'
        ORDER BY j.job_number, j.id
        LIMIT 1;
        IF FOUND AND v_section_job.status IN ('scheduled', 'in_progress') THEN
          RAISE EXCEPTION 'BOOKING_HAS_JOB: spray job % was made from this booking, so the booking cannot be marked %. Cancel the job first.',
            v_section_job.job_number, v_status
            USING ERRCODE = 'P0001';
        ELSIF FOUND THEN
          RAISE EXCEPTION 'BOOKING_HAS_JOB: spray job % was made from this booking and is %, so the booking cannot be marked %. Ask an admin.',
            v_section_job.job_number, v_section_job.status, v_status
            USING ERRCODE = 'P0001';
        END IF;
      END IF;
    END IF;

    -- LAYER2<<< block unplanning a booking a scheduled job is still drawing from
    -- (Codex final push-gate P1 #1): if is_planned would become false while a live
    -- job_product_draws row exists for this quote, the UPDATE below + trailing
    -- _sync_planned_holds release the quote's crop_program holds, and the next job
    -- re-sync drops the draw (quote no longer planned-open) — reopening the full
    -- booking balance while the job still consumes the stock (double-count). Clear the
    -- job reservation via the job lifecycle (cancel/reschedule) before unplanning.
    IF COALESCE((p_quote_payload->>'is_planned')::boolean,
                (SELECT is_planned FROM quotes WHERE id = p_quote_id)) = false
       AND EXISTS (
         SELECT 1 FROM job_product_draws
         WHERE quote_id = p_quote_id AND quantity_drawn > 0
       ) THEN
      RAISE EXCEPTION 'BOOKING_HAS_JOB_RESERVATION: cannot unplan this booking — a scheduled job is still reserving product from it; cancel or reschedule the job first';
    END IF;
    -- >>>LAYER2

    v_quote_id := p_quote_id;
    v_price_locked := EXISTS (SELECT 1 FROM quote_versions WHERE quote_id = p_quote_id);

    -- SNAPSHOT<<< capture the existing lines' immutable quote-time costs BEFORE
    -- the delete+reinsert wipes them. One map, keyed strictly by quote_item id,
    -- each entry carrying the prior line's product_id so the reinsert can
    -- require id AND product to match (an echoed id cannot attach another
    -- line's snapshot to a different product). Deliberately NO product_id
    -- fallback: a genuinely new line for a product already on the quote must
    -- get today's cost from the trigger, not inherit an old snapshot.
    -- The map also drives ID REUSE (P1-A), so it deliberately includes rows
    -- whose cost_at_quote_cents is NULL: their id must stay stable too (their
    -- 'c' is JSON null, so the reinsert passes NULL and the trigger stamps).
    SELECT COALESCE(
             jsonb_object_agg(
               id::text,
               jsonb_build_object('p', product_id::text, 'c', cost_at_quote_cents, 'pp', price_per_unit)
             ),
             '{}'::jsonb)
      INTO v_prior_item_costs
    FROM quote_items
    WHERE quote_id = v_quote_id;

    -- RESERVATION PASS (Codex round 13). Every valid echoed id must be claimed
    -- BEFORE any id-less row is allowed to take a product fallback, because the
    -- payload order is not controlled by us. Changing a line from product A to
    -- product B on a quote that already contains B clears that line's id; if the
    -- changed row happens to be processed first, a single pass would let it
    -- claim the EXISTING B row's uuid and snapshot, and the real B row -- whose
    -- echoed id is now already consumed -- would fall through to a fresh stamp
    -- at today's catalog cost. With different quantities on the two lines that
    -- silently changes stored cost, profit, the converted order and commissions.
    -- Reserving first makes the outcome independent of payload order.
    FOR v_section IN SELECT * FROM jsonb_array_elements(p_sections)
    LOOP
      FOR v_item IN SELECT * FROM jsonb_array_elements(v_section->'items')
      LOOP
        v_payload_item_id := NULLIF(v_item->>'id', '');
        IF v_payload_item_id IS NOT NULL
           AND v_prior_item_costs ? v_payload_item_id
           AND v_prior_item_costs->v_payload_item_id->>'p' = v_item->>'product_id'
           AND NOT (v_consumed_prior_ids ? v_payload_item_id) THEN
          v_consumed_prior_ids := v_consumed_prior_ids || jsonb_build_object(v_payload_item_id, true);
        ELSIF (v_item->>'product_id') IS NOT NULL THEN
          -- Count the rows that will need a fallback, keyed by product. Two or
          -- more competing for the same product is unresolvable (below).
          v_idless_by_product := jsonb_set(
            v_idless_by_product,
            ARRAY[v_item->>'product_id'],
            to_jsonb(COALESCE((v_idless_by_product->>(v_item->>'product_id'))::int, 0) + 1),
            true);
        END IF;
      END LOOP;
    END LOOP;
    -- >>>SNAPSHOT

    -- SECTION IDS<<< (b) with the marker, each named section must be one of this
    -- quote's own sections, named once. Checked after the row lock and the
    -- row_version check, before anything is deleted.
    SELECT COALESCE(array_agg(id), ARRAY[]::uuid[]) INTO v_prior_section_ids
    FROM quote_sections WHERE quote_id = v_quote_id;
    -- PLANNING<<< (d) a screen without the marker cannot wipe a section's timing or
    -- confidence: it is told to reload. (e) below keeps an omitted key's saved value.
    SELECT COALESCE(jsonb_object_agg(id::text, jsonb_build_object('timing', timing, 'confidence', confidence, 'switch_on', confidence_set_at_switch_on, 'name', section_name)), '{}'::jsonb)
      INTO v_prior_planning
    FROM quote_sections WHERE quote_id = v_quote_id;
    IF NOT v_section_ids_v1 AND EXISTS (
      SELECT 1 FROM quote_sections
      WHERE quote_id = v_quote_id AND (timing IS NOT NULL OR confidence IS NOT NULL)
    ) THEN
      RAISE EXCEPTION 'PLANNING_RELOAD_REQUIRED: this booking has timing or confidence set and this page is out of date. Reload the page and save again.'
        USING ERRCODE = 'P0001';
    END IF;
    -- >>>PLANNING
    IF v_section_ids_v1 THEN
      FOR v_section IN SELECT * FROM jsonb_array_elements(p_sections)
      LOOP
        v_payload_section_id := NULLIF(v_section->>'id', '');
        IF v_payload_section_id IS NOT NULL THEN
          IF v_payload_section_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             -- compared as text, so a malformed id can never reach a uuid cast (Luna)
             OR NOT (lower(v_payload_section_id) = ANY (v_prior_section_ids::text[]))
             OR lower(v_payload_section_id) = ANY (v_reused_section_ids::text[]) THEN
            RAISE EXCEPTION 'SECTION_ID_INVALID: this save named a section that is not on this booking, or named one twice. Reload the booking and save again.'
              USING ERRCODE = 'P0001';
          END IF;
          v_reused_section_ids := v_reused_section_ids || v_payload_section_id::uuid;
        END IF;
      END LOOP;
    END IF;
    -- (c) always: a section a job was scheduled from (any job status, deleted
    -- jobs too) may not be dropped. An old screen names no section, so it gets
    -- this message instead of a raw foreign-key error.
    SELECT j.job_number, qs.section_name INTO v_section_job
    FROM jobs j
    JOIN quote_sections qs ON qs.id = j.quote_section_id
    WHERE qs.quote_id = v_quote_id
      AND NOT (qs.id = ANY (v_reused_section_ids))
    ORDER BY j.job_number, j.id
    LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'SECTION_HAS_JOB: job % was scheduled from section "%", so that section must stay on this booking. Reload the booking and save again; edit the job separately.',
        v_section_job.job_number, v_section_job.section_name
        USING ERRCODE = 'P0001';
    END IF;
    -- (g) a live job (not cancelled, not deleted) belongs to this booking's customer.
    SELECT j.job_number INTO v_section_job
    FROM jobs j
    WHERE (j.quote_id = v_quote_id OR j.quote_section_id = ANY (v_prior_section_ids))
      AND j.deleted_at IS NULL AND j.status <> 'cancelled'
      AND (p_quote_payload->>'customer_id')::uuid IS DISTINCT FROM (SELECT q.customer_id FROM quotes q WHERE q.id = v_quote_id)
    ORDER BY j.job_number, j.id
    LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'BOOKING_HAS_JOB: job % was scheduled from this booking, so its customer cannot change. Cancel the job first, or start a new booking.',
        v_section_job.job_number
        USING ERRCODE = 'P0001';
    END IF;
    -- (h) remember each section with a live job: its field and lines, as stored. Compared
    -- after the server has priced the new lines (below).
    SELECT COALESCE(jsonb_object_agg(s.id::text, jsonb_build_object('job', s.job_number, 'section', s.section_name, 'sig', s.sig, 'above', s.above)), '{}'::jsonb)
      INTO v_locked_sections
    FROM (
      SELECT qs.id, qs.section_name,
             (SELECT j.job_number FROM jobs j
               WHERE j.quote_section_id = qs.id AND j.deleted_at IS NULL AND j.status <> 'cancelled'
               ORDER BY j.job_number, j.id LIMIT 1) AS job_number,
             (SELECT COALESCE(jsonb_agg(o.id ORDER BY o.id), '[]'::jsonb) FROM quote_sections o
               WHERE o.quote_id = qs.quote_id AND (o.sort_order, o.id) < (qs.sort_order, qs.id)) AS above,
             jsonb_build_object('field', qs.field_id, 'needed_by', qs.needed_by_date, 'lines', COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                        'id', qi.id, 'sort', qi.sort_order, 'product', qi.product_id,
                        'qty', trim_scale(qi.total_units_needed), 'price', trim_scale(qi.price_per_unit),
                        'unit_size', qi.unit_size, 'price_unit', qi.price_unit, 'calc_mode', qi.calc_mode,
                        'rate', trim_scale(qi.actual_rate), 'rate_unit', qi.rate_unit, 'acres', trim_scale(qi.acres))
                      ORDER BY qi.sort_order, qi.id)
                 FROM quote_items qi WHERE qi.section_id = qs.id), '[]'::jsonb)) AS sig
        FROM quote_sections qs WHERE qs.quote_id = v_quote_id
    ) s
    WHERE s.job_number IS NOT NULL;
    -- >>>SECTION IDS

    DELETE FROM quote_sections WHERE quote_id = v_quote_id;
  ELSE
    IF v_status <> 'draft' THEN
      RAISE EXCEPTION 'New quotes must start with status draft';
    END IF;

    INSERT INTO quotes (
      id, quote_number, customer_id, created_by, tier, status,
      commission_split, total_price, total_cost, total_profit, total_margin_pct,
      valid_days, expires_at, chosen_expiry_date, header_notes, footer_notes, is_planned, created_at, updated_at
    ) VALUES (
      gen_random_uuid(),
      p_quote_payload->>'quote_number',
      (p_quote_payload->>'customer_id')::uuid,
      v_actor,
      v_tier,
      'draft',
      COALESCE(p_quote_payload->'commission_split', '{"splits":[]}'::jsonb),
      0, 0, 0, 0,
      COALESCE((p_quote_payload->>'valid_days')::int, 15),
      COALESCE((p_quote_payload->>'expires_at')::date, (now() AT TIME ZONE 'America/Chicago')::date + 15),
      -- SEASON END (20261029100000): the date the rep picked; NULL = season end.
      (p_quote_payload->>'chosen_expiry_date')::date,
      p_quote_payload->>'header_notes',
      p_quote_payload->>'footer_notes',
      COALESCE((p_quote_payload->>'is_planned')::boolean, false),
      now(), now()
    )
    RETURNING id INTO v_quote_id;
  END IF;

  -- SNAPSHOT<<< arm the trigger passthrough for THIS transaction only, right
  -- before the item reinsert loop. _snapshot_quote_item_cost otherwise stamps
  -- cost_at_quote_cents unconditionally from products (anti-forgery); this
  -- txn-local GUC (is_local => true, dies at COMMIT/ROLLBACK) is the trusted
  -- signal that the non-NULL values inserted below are the preserved
  -- quote-time snapshots. Direct PostgREST inserts cannot set it.
  PERFORM set_config('crx.quote_cost_snapshot_passthrough', '1', true);
  -- >>>SNAPSHOT

  FOR v_section IN SELECT * FROM jsonb_array_elements(p_sections)
  LOOP
    -- SECTION IDS: a named section keeps its id (validated above; a new quote has
    -- no sections, so any id there is refused); an unnamed one gets a new id.
    v_payload_section_id := CASE WHEN v_section_ids_v1 THEN NULLIF(v_section->>'id', '') END;
    IF v_payload_section_id IS NOT NULL
       AND NOT (v_payload_section_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                AND lower(v_payload_section_id) = ANY (v_reused_section_ids::text[])) THEN
      RAISE EXCEPTION 'SECTION_ID_INVALID: this save named a section that is not on this booking, or named one twice. Reload the booking and save again.'
        USING ERRCODE = 'P0001';
    END IF;
    -- PLANNING (e): timing and confidence come straight from the payload (the column
    -- CHECKs refuse other values); with the marker an omitted key keeps the saved value.
    v_timing := CASE WHEN v_section ? 'timing' THEN NULLIF(v_section->>'timing', '')
                     WHEN v_payload_section_id IS NOT NULL THEN v_prior_planning->(v_payload_section_id::uuid::text)->>'timing' END;
    v_confidence := CASE WHEN v_section ? 'confidence' THEN NULLIF(v_section->>'confidence', '')
                         WHEN v_payload_section_id IS NOT NULL THEN v_prior_planning->(v_payload_section_id::uuid::text)->>'confidence' END;
    -- BOOKING CONFIDENCE<<< (Mason, 2026-11-20) a level is Firm, Maybe or blank (Just quoting);
    -- Likely is gone. A changed level is logged (who, when, from, to) and clears the section's
    -- "set at switch-on" tag, as does confidence_reviewed (the rep looked at it). The holds
    -- follow at the end of this save (_sync_quote_job_reservations -> _sync_planned_holds).
    IF v_confidence IS NOT NULL AND v_confidence NOT IN ('firm', 'maybe') THEN
      RAISE EXCEPTION 'CONFIDENCE_INVALID: a section is Firm, Maybe or Just quoting (blank). Reload the page and save again.'
        USING ERRCODE = 'P0001';
    END IF;
    v_prior_confidence := CASE WHEN v_payload_section_id IS NOT NULL
                               THEN v_prior_planning->(v_payload_section_id::uuid::text)->>'confidence' END;
    v_switch_on_tag := v_payload_section_id IS NOT NULL
      AND COALESCE((v_prior_planning->(v_payload_section_id::uuid::text)->>'switch_on')::boolean, false)
      AND v_confidence IS NOT DISTINCT FROM v_prior_confidence
      AND v_section->'confidence_reviewed' IS DISTINCT FROM 'true'::jsonb;
    -- >>>BOOKING CONFIDENCE
    INSERT INTO quote_sections (
      id, quote_id, section_name, sort_order, section_notes,
      section_header_notes, needed_by_date, field_id, timing, confidence, confidence_set_at_switch_on
    ) VALUES (
      COALESCE(v_payload_section_id::uuid, gen_random_uuid()),
      v_quote_id,
      COALESCE(v_section->>'section_name', 'Section'),
      COALESCE((v_section->>'sort_order')::int, 0),
      v_section->>'section_notes',
      v_section->>'section_header_notes',
      NULLIF(v_section->>'needed_by_date', '')::date,
      NULLIF(v_section->>'field_id', '')::uuid,
      v_timing,
      v_confidence,
      v_switch_on_tag
    )
    RETURNING id INTO v_section_id;
    IF v_confidence IS DISTINCT FROM v_prior_confidence THEN
      INSERT INTO quote_section_confidence_changes (quote_id, section_id, section_name, from_level, to_level, changed_by, source)
      VALUES (v_quote_id, v_section_id, COALESCE(v_section->>'section_name', 'Section'), v_prior_confidence, v_confidence, v_actor, 'save');
    END IF;
    -- SECTION IDS (f): client_key -> section id, returned like item_ids.
    v_section_client_key := NULLIF(v_section->>'client_key', '');
    IF v_section_client_key IS NOT NULL THEN
      IF v_section_ids ? v_section_client_key THEN
        RAISE EXCEPTION 'SECTION_ID_INVALID: this save sent two sections with the same key. Reload the booking and save again.'
          USING ERRCODE = 'P0001';
      END IF;
      v_section_ids := v_section_ids || jsonb_build_object(v_section_client_key, v_section_id::text);
    END IF;

    FOR v_item IN SELECT * FROM jsonb_array_elements(v_section->'items')
    LOOP
      -- SNAPSHOT<<< resolve this payload row's identity BEFORE the INSERT.
      -- (a) consume-once (P1-B): any id repeated within one save is rejected
      --     here, so the caller sees a clear domain error instead of the
      --     primary-key violation that id reuse (below) would raise.
      -- (b) id reuse (P1-A): when the echoed id belongs to a prior line of
      --     THIS quote and that prior line's product matches, the reinserted
      --     row keeps the same uuid, so ids the still-open QuoteBuilder page
      --     holds remain valid across repeated saves without a refetch.
      v_payload_item_id := NULLIF(v_item->>'id', '');
      v_reuse_item_id := NULL;
      v_preserved_cost := NULL;
      IF v_payload_item_id IS NOT NULL THEN
        IF v_consumed_item_ids ? v_payload_item_id THEN
          RAISE EXCEPTION 'QUOTE_ITEM_ID_DUPLICATE: quote item ids must be unique within a save'
            USING ERRCODE = 'P0001';
        END IF;
        v_consumed_item_ids := v_consumed_item_ids || jsonb_build_object(v_payload_item_id, true);
        -- No not-consumed test here: the reservation pass above already claimed
        -- this id for this payload row, and the duplicate check immediately
        -- above guarantees no second row can present the same id.
        IF v_prior_item_costs ? v_payload_item_id
           AND v_prior_item_costs->v_payload_item_id->>'p' = v_item->>'product_id' THEN
          v_reuse_item_id := v_payload_item_id::uuid;
          -- A legacy NULL is not a monetary basis. Leave it NULL so the trusted
          -- INSERT trigger must establish a fresh, positive catalog basis (or
          -- reject the save) instead of manufacturing zero cost and profit.
          v_preserved_cost := (v_prior_item_costs->v_payload_item_id->>'c')::bigint;
        END IF;
      END IF;

      -- SNAPSHOT<<< product fallback when the id did not resolve.
      --
      -- A browser running the pre-snapshot bundle sends no ids at all, and even
      -- a current page clears the id of a line whose product changed. Earlier
      -- attempts to detect that (counting echoed ids, then a caller-declared
      -- capability flag) were both wrong: the count locked users out of a
      -- legitimate replace-every-line save, and the flag was caller-controlled,
      -- so a rep could set it, omit every id, and have unchanged lines
      -- re-stamped at today's catalog cost -- lowering the recorded basis and
      -- inflating profit and commission whenever a product got cheaper.
      --
      -- Match on the line's OWN quote and product instead, consuming each prior
      -- row at most once. This is not forgeable: the map is built only inside
      -- the owner-checked existing-quote branch and scoped to this quote, so the
      -- only cost a caller can inherit is one this very quote already recorded
      -- for that same product. Omitting an id can therefore no longer lower a
      -- cost basis -- at worst it preserves the honest historical value.
      IF v_reuse_item_id IS NULL AND (v_item->>'product_id') IS NOT NULL THEN
        -- AMBIGUITY CHECK. Both tests below apply ONLY when at least one
        -- unconsumed prior line of this product actually exists. With zero
        -- candidates there is no history to allocate and nothing to get wrong:
        -- every unresolved row is genuinely new and takes a fresh id and today's
        -- stamp. Gating on that matters -- an earlier revision refused whenever
        -- two id-less rows shared a product, which blocked the ordinary act of
        -- adding two new lines of a product the quote never carried, and no
        -- reload could clear it because new lines have no ids to supply.
        -- (Codex round 20.)
        SELECT COUNT(*), COUNT(DISTINCT COALESCE(val->>'c', '~'))
          INTO v_fallback_candidates, v_fallback_distinct_costs
        FROM jsonb_each(v_prior_item_costs) AS e(k, val)
        WHERE val->>'p' = v_item->>'product_id'
          AND NOT (v_consumed_prior_ids ? e.k);

        IF v_fallback_candidates > 0 THEN
          -- (a) Several unresolved payload rows competing for the same product's
          -- history: nothing says which is the pre-existing line and which was
          -- just swapped onto it, so iteration order would decide who keeps the
          -- recorded cost.
          v_idless_count := COALESCE((v_idless_by_product->>(v_item->>'product_id'))::int, 0);
          IF v_idless_count > 1 THEN
            RAISE EXCEPTION 'QUOTE_ITEM_AMBIGUOUS_COST: this save sent more than one line of the same product without identifying which existing line each one is. Reload the quote and re-apply your changes so every line keeps its own recorded cost.'
              USING ERRCODE = 'P0001';
          END IF;

          -- (b) Several prior lines of this product recorded at DIFFERENT costs.
          -- Same costs are interchangeable -- any pick is identical, so refusing
          -- there would be a lock-out for no gain.
          IF v_fallback_distinct_costs > 1 THEN
            RAISE EXCEPTION 'QUOTE_ITEM_AMBIGUOUS_COST: this quote has more than one line of the same product recorded at different costs, and this save did not identify which line is which. Reload the quote and re-apply your changes so each line keeps its own recorded cost.'
              USING ERRCODE = 'P0001';
          END IF;
        END IF;

        SELECT k INTO v_fallback_prior_id
        FROM jsonb_each(v_prior_item_costs) AS e(k, val)
        WHERE val->>'p' = v_item->>'product_id'
          AND NOT (v_consumed_prior_ids ? e.k)
        ORDER BY e.k
        LIMIT 1;

        IF v_fallback_prior_id IS NOT NULL THEN
          v_reuse_item_id := v_fallback_prior_id::uuid;
          v_preserved_cost := (v_prior_item_costs->v_fallback_prior_id->>'c')::bigint;
          v_consumed_prior_ids := v_consumed_prior_ids || jsonb_build_object(v_fallback_prior_id, true);
          v_fallback_prior_id := NULL;
        END IF;
      END IF;
      -- SNAPSHOT<<< settle this row's id once, so the same value can be both
      -- written and reported back to the caller under its client key.
      v_new_item_id := COALESCE(v_reuse_item_id, gen_random_uuid());
      -- PRICE LOCK: a line the caller names by its saved id (same product) keeps its stored
      -- price unless the caller asks for today's price on it. A line matched only by the
      -- one-per-product fallback keeps its cost but takes today's price, so the screen (which
      -- names every saved line) and the server agree; if that changes its price, the change is
      -- recorded below like any other (a raise needs the tick) and the sent-price check accepts it.
      -- SECTION IDS (h): a line of a section with a live job keeps its stored price on a draft
      -- too, so a catalog price change cannot block an unrelated save (Mason, 2026-11-18).
      IF (v_price_locked OR v_locked_sections ? v_section_id::text)
         AND v_reuse_item_id IS NOT NULL
         AND (v_reuse_item_id::text = v_payload_item_id OR v_locked_sections ? v_section_id::text)
         AND COALESCE((v_item->>'use_todays_price')::boolean, false) = false THEN
        v_carry_prices := v_carry_prices
          || jsonb_build_object(v_new_item_id::text, v_prior_item_costs->(v_reuse_item_id::text)->'pp');
      END IF;
      IF COALESCE((v_item->>'grower_confirmed')::boolean, false) THEN
        v_confirmed_ids := v_confirmed_ids || jsonb_build_object(v_new_item_id::text, true);
      END IF;
      v_client_key := NULLIF(v_item->>'client_key', '');
      IF v_client_key IS NOT NULL THEN
        v_item_ids := v_item_ids || jsonb_build_object(v_client_key, v_new_item_id::text);
      END IF;
      -- >>>SNAPSHOT
      INSERT INTO quote_items (
        id, quote_id, section_id, product_id, sort_order, notes,
        price_per_unit, price_override, current_cost, suggested_rate, actual_rate,
        rate_unit, oz_per_acre, price_per_acre, acres,
        total_units_needed, unit_size, profit, total_price, net_margin,
        calc_mode, price_unit,
        cost_at_quote_cents -- SNAPSHOT: preserved value or NULL (trigger snapshots)
      ) VALUES (
        -- SNAPSHOT: reuse the echoed id when it matched a prior line of this
        -- quote (same product); otherwise mint a fresh one as before.
        v_new_item_id,
        v_quote_id,
        v_section_id,
        (v_item->>'product_id')::uuid,
        COALESCE((v_item->>'sort_order')::int, 0),
        v_item->>'notes',
        COALESCE((v_item->>'price_per_unit')::numeric, 0),
        (v_item->>'price_override')::numeric,
        COALESCE((v_item->>'current_cost')::numeric, 0),
        v_item->>'suggested_rate',
        (v_item->>'actual_rate')::numeric,
        v_item->>'rate_unit',
        (v_item->>'oz_per_acre')::numeric,
        (v_item->>'price_per_acre')::numeric,
        (v_item->>'acres')::numeric,
        (v_item->>'total_units_needed')::numeric,
        v_item->>'unit_size',
        -- Preserve 20260810150500 DELTA-B2: normalize transient client money
        -- before the already-live whole-cent constraints inspect the row.
        ROUND(COALESCE((v_item->>'profit')::numeric, 0), 2),
        ROUND(COALESCE((v_item->>'total_price')::numeric, 0), 2),
        COALESCE((v_item->>'net_margin')::numeric, 0),
        COALESCE(v_item->>'calc_mode', 'rate_acres'),
        v_item->>'price_unit',
        -- SNAPSHOT<<< carry the quote-time cost across the reinsert ONLY when
        -- the payload echoes a prior item id AND that prior line's product_id
        -- equals this row's product_id (id-echo forgery cannot move a snapshot
        -- onto a different product), and only once per prior id. Resolved into
        -- v_preserved_cost above; NULL here means the BEFORE INSERT trigger
        -- stamps today's products.current_cost — correct for genuinely new or
        -- changed-product lines (and for a prior line that never snapshotted).
        v_preserved_cost
        -- >>>SNAPSHOT
      );
    END LOOP;
  END LOOP;


  -- Disarm the passthrough the moment the reinsert loop closes (defense in
  -- depth: txn-local anyway, but nothing after this point may pass a supplied
  -- snapshot through the anti-forgery trigger).
  PERFORM set_config('crx.quote_cost_snapshot_passthrough', '0', true);

  WITH base AS (
    SELECT
      qi.id AS item_id,
      COALESCE(qi.calc_mode, 'rate_acres') AS calc_mode,
      COALESCE(qi.actual_rate, 0) AS ar,
      COALESCE(qi.acres, 0) AS ac,
      COALESCE(qi.total_units_needed, 0) AS client_units,
      COALESCE(qi.price_override, (v_carry_prices->>(qi.id::text))::numeric, CASE v_tier
        WHEN 1 THEN COALESCE(p.tier1_price, 0)
        WHEN 2 THEN COALESCE(p.tier2_price, p.tier1_price, 0)
        ELSE COALESCE(p.tier3_price, p.tier1_price, 0)
      END) AS ppu,
      -- SNAPSHOT<<< was: COALESCE(p.current_cost, 0). Price cost from the
      -- immutable quote-time snapshot; live catalog cost only for a row the
      -- trigger could not snapshot (product missing a cost).
      (qi.cost_at_quote_cents / 100.0) AS cc,
      -- >>>SNAPSHOT
      COALESCE(rate_conv.factor_oz, 1) AS rate_oz,
      COALESCE(inv_conv.factor_oz, 1) AS inv_oz
    FROM quote_items qi
    JOIN products p ON p.id = qi.product_id
    LEFT JOIN unit_conversions rate_conv
      ON LOWER(rate_conv.unit) = LOWER(qi.rate_unit)
    LEFT JOIN unit_conversions inv_conv
      ON LOWER(inv_conv.unit) = LOWER(COALESCE(p.inventory_unit, p.unit_size, 'Ea'))
    WHERE qi.quote_id = v_quote_id
  ),
  calc AS (
    SELECT
      item_id,
      ppu,
      cc,
      calc_mode,
      CASE
        WHEN calc_mode = 'units_direct' AND ac > 0 AND inv_oz > 0
          THEN ROUND((client_units * inv_oz) / ac, 2)
        WHEN calc_mode = 'rate_acres'
          THEN ROUND(ar * rate_oz, 2)
        ELSE 0
      END AS oz_per_acre,
      CASE
        WHEN calc_mode = 'units_direct' THEN ROUND(client_units, 2)
        WHEN inv_oz > 0 THEN ROUND((ac * ar * rate_oz) / inv_oz, 2)
        ELSE 0
      END AS total_units,
      CASE
        WHEN calc_mode = 'units_direct' AND ac > 0
          THEN ROUND(ppu * client_units / ac, 2)
        WHEN calc_mode = 'rate_acres' AND inv_oz > 0
          THEN ROUND(ppu * (ar * rate_oz / inv_oz), 2)
        ELSE 0
      END AS price_per_acre
    FROM base
  ),
  final AS (
    SELECT
      item_id,
      ppu,
      cc,
      oz_per_acre,
      total_units,
      price_per_acre,
      ROUND(ppu * total_units, 2) AS total_price,
      -- SNAPSHOT<<< profit is settled revenue MINUS settled extended cost, not
      -- a rounding of the margin per unit. The reports compute it the first
      -- way; rounding (price - cost) * qty as one expression disagrees with
      -- them by a cent on fractional quantities whose extensions land on a
      -- half-cent, and that cent then rides into the converted order and the
      -- commission. One boundary, applied to each side. (Codex round 33.)
      ROUND(ppu * total_units, 2) - ROUND(cc * total_units, 2) AS profit,
      CASE
        WHEN ROUND(ppu * total_units, 2) > 0
          THEN ROUND((ROUND(ppu * total_units, 2) - ROUND(cc * total_units, 2))
                     / ROUND(ppu * total_units, 2) * 100, 2)
        ELSE 0
      END AS net_margin
      -- >>>SNAPSHOT
    FROM calc
  )
  UPDATE quote_items qi SET
    price_per_unit = f.ppu,
    current_cost = f.cc,
    oz_per_acre = f.oz_per_acre,
    total_units_needed = f.total_units,
    price_per_acre = f.price_per_acre,
    total_price = f.total_price,
    profit = f.profit,
    net_margin = f.net_margin
  FROM final f
  WHERE qi.id = f.item_id;

  -- PRICE OVERRIDE (20261029120000, Mason 2026-10-27): on a sent quote a saved line's price may
  -- change straight away, with no re-send. Each change is recorded (who, when, old and new price);
  -- a higher price needs the rep's "grower agreed" tick on this save, a lower one does not. Each
  -- row names the last send, and the price check (_assert_quote_prices_as_sent) trusts only rows
  -- since that send. Below-cost approval is unchanged.
  IF v_price_locked THEN
    FOR v_pc IN
      SELECT qi.id, qi.product_id, p.product_name,
             ROUND((v_prior_item_costs->(qi.id::text)->>'pp')::numeric * 100)::bigint AS old_cents,
             ROUND(qi.price_per_unit * 100)::bigint AS new_cents
        FROM quote_items qi
        JOIN products p ON p.id = qi.product_id
       WHERE qi.quote_id = v_quote_id
         AND v_prior_item_costs ? (qi.id::text)
         AND (v_prior_item_costs->(qi.id::text)->>'p') = qi.product_id::text
         AND ROUND((v_prior_item_costs->(qi.id::text)->>'pp')::numeric * 100)
             IS DISTINCT FROM ROUND(qi.price_per_unit * 100)
       ORDER BY qi.sort_order, qi.id
    LOOP
      IF v_pc.new_cents > v_pc.old_cents AND NOT (v_confirmed_ids ? (v_pc.id::text)) THEN
        RAISE EXCEPTION 'QUOTE_PRICE_RAISE_NEEDS_GROWER_CONFIRMATION: % goes up from $% to $%. Tick "Grower agreed" on that line, then save again.',
          v_pc.product_name, to_char(v_pc.old_cents / 100.0, 'FM999999990.00'), to_char(v_pc.new_cents / 100.0, 'FM999999990.00')
          USING ERRCODE = 'P0001';
      END IF;
      INSERT INTO quote_price_changes (quote_id, quote_item_id, product_id, old_price_cents, new_price_cents,
        changed_by, grower_confirmed_by, grower_confirmed_at, sent_version)
      VALUES (v_quote_id, v_pc.id, v_pc.product_id, v_pc.old_cents, v_pc.new_cents, v_actor,
        CASE WHEN v_pc.new_cents > v_pc.old_cents THEN v_actor END,
        CASE WHEN v_pc.new_cents > v_pc.old_cents THEN now() END,
        (SELECT max(version_number) FROM quote_versions WHERE quote_id = v_quote_id));
    END LOOP;
  END IF;

  -- LAYER2<<< drawn-product guard counts ORDER + JOB draws (§6.5 / Codex round-2 P1):
  -- a line can't be reduced below what an order OR a scheduled job already drew from it.
  SELECT
    COALESCE(p.product_name, d.product_id::text) AS product_name,
    d.quantity_drawn,
    COALESCE(b.booked, 0) AS new_booked
  INTO v_drawn_guard
  FROM (
    SELECT product_id, SUM(qty) AS quantity_drawn
    FROM (
      SELECT product_id, quantity_drawn AS qty FROM quote_product_draws WHERE quote_id = v_quote_id AND quantity_drawn > 0
      UNION ALL
      SELECT product_id, quantity_drawn AS qty FROM job_product_draws WHERE quote_id = v_quote_id AND quantity_drawn > 0
    ) x
    GROUP BY product_id
  ) d
  LEFT JOIN (
    SELECT product_id, SUM(COALESCE(total_units_needed, 0)) AS booked
    FROM quote_items
    WHERE quote_id = v_quote_id
    GROUP BY product_id
  ) b ON b.product_id = d.product_id
  LEFT JOIN products p ON p.id = d.product_id
  WHERE d.quantity_drawn > 0
    AND COALESCE(b.booked, 0) < d.quantity_drawn
  ORDER BY d.quantity_drawn - COALESCE(b.booked, 0) DESC, d.product_id
  LIMIT 1;
  -- >>>LAYER2
  IF FOUND THEN
    IF v_drawn_guard.new_booked <= 0 THEN
      RAISE EXCEPTION 'BOOKING_OVERDRAWN: cannot remove % — % already drawn',
        v_drawn_guard.product_name, v_drawn_guard.quantity_drawn;
    END IF;
    RAISE EXCEPTION 'BOOKING_OVERDRAWN: cannot reduce % below its already-drawn % (new total would be %)',
      v_drawn_guard.product_name, v_drawn_guard.quantity_drawn, v_drawn_guard.new_booked;
  END IF;

  -- SECTION IDS (h): a section with a live job kept its field and lines exactly (same
  -- expression as the snapshot above, on the lines as now stored and priced), and its place:
  -- the sections above it are the ones that were above it before, less any removed. Holds are
  -- allocated in section order, so a section moved or added above it is refused; removing one
  -- above it only renumbers (Taha's review on PR #1947).
  FOR v_locked_key IN SELECT jsonb_object_keys(v_locked_sections)
  LOOP
    IF (SELECT jsonb_build_object('field', qs.field_id, 'needed_by', qs.needed_by_date, 'lines', COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                        'id', qi.id, 'sort', qi.sort_order, 'product', qi.product_id,
                        'qty', trim_scale(qi.total_units_needed), 'price', trim_scale(qi.price_per_unit),
                        'unit_size', qi.unit_size, 'price_unit', qi.price_unit, 'calc_mode', qi.calc_mode,
                        'rate', trim_scale(qi.actual_rate), 'rate_unit', qi.rate_unit, 'acres', trim_scale(qi.acres))
                      ORDER BY qi.sort_order, qi.id)
                 FROM quote_items qi WHERE qi.section_id = qs.id), '[]'::jsonb))
          FROM quote_sections qs WHERE qs.id = v_locked_key::uuid)
       IS DISTINCT FROM v_locked_sections->v_locked_key->'sig'
       OR (SELECT COALESCE(jsonb_agg(o.id ORDER BY o.id), '[]'::jsonb)
             FROM quote_sections o JOIN quote_sections qs ON qs.id = v_locked_key::uuid
            WHERE o.quote_id = qs.quote_id AND (o.sort_order, o.id) < (qs.sort_order, qs.id))
          IS DISTINCT FROM
          (SELECT COALESCE(jsonb_agg(o.id ORDER BY o.id), '[]'::jsonb)
             FROM quote_sections o
            WHERE o.quote_id = v_quote_id
              AND o.id::text IN (SELECT jsonb_array_elements_text(v_locked_sections->v_locked_key->'above'))) THEN
      RAISE EXCEPTION 'SECTION_HAS_JOB_LOCKED: job % was scheduled from section "%", so its products, quantities, prices, line order, place, needed-by date and field cannot change. Change the job, or add a new section for new work.',
        v_locked_sections->v_locked_key->>'job', v_locked_sections->v_locked_key->>'section'
        USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  SELECT
    COALESCE(SUM(total_price), 0) AS total_price,
    -- Settle each line's extended cost to cents BEFORE summing, matching the
    -- per-line profit boundary above. Summing raw current_cost * quantity let
    -- sub-cent extended costs into quotes.total_cost, so the header identity
    -- (revenue - cost = profit) broke on fractional quantities and the fraction
    -- rode into versions and conversion. (Codex round 41.)
    COALESCE(SUM(ROUND(current_cost * total_units_needed, 2)), 0) AS total_cost,
    COALESCE(SUM(profit), 0) AS total_profit
  INTO v_server_totals
  FROM quote_items
  WHERE quote_id = v_quote_id;

  -- One logical save must produce exactly one quote UPDATE. The row was
  -- already locked and its expected version checked before any children were
  -- replaced; combining header/status fields with the calculated totals keeps
  -- that lock order while ensuring the row-version trigger advances once.
  UPDATE quotes SET
    customer_id = (p_quote_payload->>'customer_id')::uuid,
    tier = v_tier,
    status = v_status,
    commission_split = CASE
      WHEN p_quote_payload->'commission_split' IS NOT NULL
      THEN p_quote_payload->'commission_split'
      ELSE commission_split
    END,
    valid_days = COALESCE((p_quote_payload->>'valid_days')::int, valid_days),
    -- PRICE LOCK: editing a sent quote keeps its expiry; only a send sets a new one.
    expires_at = CASE WHEN v_price_locked THEN expires_at
      ELSE COALESCE((p_quote_payload->>'expires_at')::date, expires_at) END,
    -- SEASON END (20261029100000): a key sent as null clears the pick (back to season end);
    -- a missing key keeps it. It takes effect at the next send.
    chosen_expiry_date = CASE WHEN p_quote_payload ? 'chosen_expiry_date'
      THEN (p_quote_payload->>'chosen_expiry_date')::date ELSE chosen_expiry_date END,
    header_notes = p_quote_payload->>'header_notes',
    footer_notes = p_quote_payload->>'footer_notes',
    is_planned = COALESCE((p_quote_payload->>'is_planned')::boolean, is_planned),
    sent_at = CASE
      WHEN v_status = 'sent' AND sent_at IS NULL THEN now()
      WHEN v_status = 'sent' THEN sent_at
      ELSE sent_at
    END,
    total_price = v_server_totals.total_price,
    total_cost = v_server_totals.total_cost,
    total_profit = v_server_totals.total_profit,
    total_margin_pct = CASE
      WHEN v_server_totals.total_price > 0
      THEN ROUND(v_server_totals.total_profit / v_server_totals.total_price * 100, 2)
      ELSE 0
    END,
    updated_at = now()
  WHERE id = v_quote_id;

  -- PRICE LOCK: a quote becomes accepted only at the prices, lines and customer last sent.
  -- Only the transition is checked, so a quote accepted earlier (whose last version may predate
  -- line ids) can still be saved.
  IF v_status = 'accepted' AND v_old_status IS DISTINCT FROM 'accepted' THEN
    PERFORM public._assert_quote_prices_as_sent(v_quote_id);
  END IF;

  INSERT INTO activity_feed (id, event_type, description, performed_by, related_entity_type, related_entity_id, created_at)
  VALUES (
    gen_random_uuid(),
    CASE WHEN p_quote_id IS NOT NULL THEN 'quote_updated' ELSE 'quote_created' END,
    'Quote ' || COALESCE(p_quote_payload->>'quote_number', '') || ' saved',
    v_actor,
    'quote',
    v_quote_id,
    now()
  );

  -- LAYER2-COORD (#4): re-sync this quote's ACTIVE jobs to the edited booking,
  -- then resync crop_program holds. _sync_quote_job_reservations rebuilds every
  -- active job's draws+holds (so a grown line re-draws its job, a shrunk line
  -- reallocates siblings) and ends by calling _sync_planned_holds itself, so it
  -- is a strict superset of the prior trailing `_sync_planned_holds(v_quote_id)`
  -- (identical for a quote with no jobs). Was: PERFORM _sync_planned_holds(...).
  -- BOOKING CONFIDENCE: a section with a level that this save removed is logged as going to blank.
  INSERT INTO quote_section_confidence_changes (quote_id, section_id, section_name, from_level, to_level, changed_by, source)
  SELECT v_quote_id, p.key::uuid, COALESCE(p.value->>'name', 'Section'), p.value->>'confidence', NULL, v_actor, 'save'
    FROM jsonb_each(v_prior_planning) p
   WHERE p.value->>'confidence' IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM quote_sections s WHERE s.id = p.key::uuid);
  PERFORM _sync_quote_job_reservations(v_quote_id, v_actor);

  v_result := jsonb_build_object(
    'status', 'saved',
    'quote_id', v_quote_id,
    '_request_fingerprint', v_request_fingerprint,
    'commission_split', (SELECT commission_split FROM quotes WHERE id = v_quote_id),
    'row_version', (SELECT row_version FROM quotes WHERE id = v_quote_id),
    -- SNAPSHOT<<< client_key -> quote_items.id for every line written by this
    -- save, so the caller can install real ids without a refetch. Included in
    -- the idempotency-stored result, so a replayed save returns the same map
    -- rather than leaving a retrying client id-less. (Codex round 28.)
    'item_ids', v_item_ids,
    -- SECTION IDS (f): client_key -> quote_sections.id for every section written.
    'section_ids', v_section_ids,
    -- >>>SNAPSHOT
    -- PRICE LOCK (20261027040000): client_key -> the price_per_unit this save stored, so the
    -- quote screen keeps each saved line at the price the database holds. Prices only; no cost.
    'item_prices', (
      SELECT COALESCE(jsonb_object_agg(e.key, qi.price_per_unit), '{}'::jsonb)
      FROM jsonb_each_text(v_item_ids) AS e(key, value)
      JOIN quote_items qi ON qi.id = e.value::uuid
    ),
    'server_totals', jsonb_build_object(
      'total_price', (SELECT total_price FROM quotes WHERE id = v_quote_id),
      'total_cost', (SELECT total_cost FROM quotes WHERE id = v_quote_id),
      'total_profit', (SELECT total_profit FROM quotes WHERE id = v_quote_id),
      'total_margin_pct', (SELECT total_margin_pct FROM quotes WHERE id = v_quote_id)
    )
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'save_quote', v_result);
  END IF;

  RETURN v_result;
END;
$function$

;

CREATE OR REPLACE FUNCTION public.save_quote(p_quote_id uuid, p_quote_payload jsonb, p_sections jsonb, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb;
  v_price_only boolean := false;
  v_old_status text;
  v_new_status text;
  v_before jsonb;
  v_after jsonb;
  v_levels_before jsonb;
  v_levels_after jsonb;
  -- Each section's level and switch-on tag (Mason, 2026-11-20 rule 6: another rep changes them only via Revise).
  c_levels CONSTANT text := $lv$
    SELECT COALESCE(jsonb_object_agg(s.id::text, jsonb_build_array(s.confidence, s.confidence_set_at_switch_on)), '{}'::jsonb)
      FROM public.quote_sections s WHERE s.quote_id = $1
  $lv$;
  -- The quote, its sections and their lines, without the columns a price change moves.
  c_snapshot CONSTANT text := $snap$
    SELECT jsonb_build_object(
      'quote', to_jsonb(q) - ARRAY['status', 'total_price', 'total_cost', 'total_profit',
                                   'total_margin_pct', 'row_version', 'updated_at'],
      'sections', COALESCE((
        SELECT jsonb_agg(sec ORDER BY sec::text)
          FROM (SELECT (to_jsonb(s) - ARRAY['quote_id', 'confidence', 'confidence_set_at_switch_on']) || jsonb_build_object('items', COALESCE((
                         SELECT jsonb_agg(line ORDER BY line::text)
                           FROM (SELECT to_jsonb(i) - ARRAY['quote_id', 'section_id', 'price_per_unit',
                                          'price_override', 'price_per_acre', 'total_price', 'profit',
                                          'net_margin', 'current_cost', 'oz_per_acre'] AS line
                                   FROM public.quote_items i
                                  WHERE i.section_id = s.id) l), '[]'::jsonb)) AS sec
                  FROM public.quote_sections s
                 WHERE s.quote_id = q.id) x), '[]'::jsonb))
      FROM public.quotes q
     WHERE q.id = $1
  $snap$;
BEGIN
  PERFORM public._begin_below_cost_money_write('save_quote', p_performed_by, p_sections);
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM public.check_idempotency(p_idempotency_key, 'save_quote');
  END IF;

  -- Any rep may change booked prices on any booking (Mason, 2026-10-30), and a section's level
  -- (Firm / Maybe / Just quoting) via Revise, logged by the implementation (Mason, 2026-11-20 rule 6). The caller is an active
  -- admin or sales rep (checked above). For a sales rep who is not this quote's creator, on a sent
  -- or revised quote, the implementation's owner checks accept this mark, and everything the save
  -- changes outside prices is compared below. The mark is cleared first on every call, so only
  -- this function sets it.
  PERFORM set_config('crx.price_only_quote_save', '', true);
  IF p_quote_id IS NOT NULL
     AND NOT public.is_admin()
     AND EXISTS (SELECT 1 FROM quotes WHERE id = p_quote_id AND created_by IS DISTINCT FROM auth.uid()) THEN
    -- Same order as the implementation: the idempotency lock above, then the quote row.
    SELECT status INTO v_old_status FROM quotes WHERE id = p_quote_id FOR UPDATE;
    IF v_old_status IN ('sent', 'revised') THEN
      v_price_only := true;
      EXECUTE c_snapshot INTO v_before USING p_quote_id;
      EXECUTE c_levels INTO v_levels_before USING p_quote_id;
      PERFORM set_config('crx.price_only_quote_save', p_quote_id::text, true);
    END IF;
  END IF;

  v_result := public._save_quote_below_cost_impl_20260810(
    p_quote_id, p_quote_payload, p_sections, p_performed_by, p_idempotency_key
  );

  IF v_price_only THEN
    PERFORM set_config('crx.price_only_quote_save', '', true);
    SELECT status INTO v_new_status FROM quotes WHERE id = p_quote_id;
    EXECUTE c_snapshot INTO v_after USING p_quote_id;
    EXECUTE c_levels INTO v_levels_after USING p_quote_id;
    IF v_after IS DISTINCT FROM v_before
       OR NOT (v_new_status = v_old_status OR (v_old_status = 'sent' AND v_new_status = 'revised')) THEN
      RAISE EXCEPTION 'QUOTE_PRICE_ONLY_FOR_OTHER_REPS: only the booking''s rep or an admin can change anything other than prices and Firm / Maybe / Just quoting'
        USING ERRCODE = 'P0001';
    END IF;
    -- Another rep changes a level only by revising the booking (rule 6).
    IF v_new_status IS DISTINCT FROM 'revised' AND v_levels_after IS DISTINCT FROM v_levels_before THEN
      RAISE EXCEPTION 'CONFIDENCE_VIA_REVISE: another rep changes Firm / Maybe / Just quoting only by revising the booking'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Cost and margin are admin-only (Mason, 2026-10-15). The impl reports them
  -- inside server_totals, on a fresh save and on a replayed one; strip them
  -- there (and at the top level, in case a later impl moves them).
  IF NOT public.is_admin() AND jsonb_typeof(v_result) = 'object' THEN
    v_result := v_result - 'total_cost' - 'total_profit' - 'total_margin_pct';
    IF jsonb_typeof(v_result -> 'server_totals') = 'object' THEN
      v_result := jsonb_set(v_result, '{server_totals}',
        (v_result -> 'server_totals') - 'total_cost' - 'total_profit' - 'total_margin_pct');
    END IF;
  END IF;
  RETURN v_result;
END;
$function$

;

CREATE OR REPLACE FUNCTION public.run_data_integrity_sweep()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_negative_inventory integer := 0;
  v_negative_invoices  integer := 0;
  v_stale_holds        integer := 0;
  v_overdraws          integer := 0;
  v_stuck_job_holds    integer := 0;
  v_orphan_quote_holds integer := 0;
BEGIN
  -- admin-only when an authenticated user calls this; pg_cron / service_role
  -- (auth.uid() = NULL) bypass. Same pattern as check_unpriced_orders.
  IF auth.uid() IS NOT NULL AND NOT is_admin() THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  -- (a) NEW negative inventory: per-product net position across locations,
  --     skipping the pre-existing negatives in the baseline (H1).
  INSERT INTO integrity_alerts (alert_type, entity_table, entity_id, details)
  SELECT 'negative_inventory', 'products', neg.product_id,
         jsonb_build_object('net_quantity_available', neg.net_qty)
  FROM (
    SELECT product_id, SUM(quantity_available) AS net_qty
    FROM inventory
    GROUP BY product_id
    HAVING SUM(quantity_available) < 0
  ) neg
  WHERE NOT EXISTS (
    SELECT 1 FROM integrity_negative_baseline b WHERE b.product_id = neg.product_id
  )
  ON CONFLICT (alert_type, entity_table, entity_id) WHERE resolved_at IS NULL
  DO NOTHING;
  GET DIAGNOSTICS v_negative_inventory = ROW_COUNT;

  -- (b) Invoices with a negative balance. balance_cents is GENERATED ALWAYS
  --     ((total - paid - prepay_applied - write_off)) — SELECT-only here.
  --     Negative means we over-collected — anomalous EXCEPT for credit memos,
  --     which are legitimately negative (the live invoices_balance_non_negative
  --     CHECK exempts invoice_type='credit_memo' for exactly this reason).
  INSERT INTO integrity_alerts (alert_type, entity_table, entity_id, details)
  SELECT 'negative_invoice_balance', 'invoices', inv.id,
         jsonb_build_object(
           'invoice_number', inv.invoice_number,
           'status',         inv.status,
           'balance_cents',  inv.balance_cents)
  FROM invoices inv
  WHERE inv.balance_cents < 0
    AND inv.invoice_type <> 'credit_memo'  -- CHANGED (Codex 2026-07-05 P2): valid open credits are negative by design
    AND inv.deleted_at IS NULL
  ON CONFLICT (alert_type, entity_table, entity_id) WHERE resolved_at IS NULL
  DO NOTHING;
  GET DIAGNOSTICS v_negative_invoices = ROW_COUNT;

  -- (c) Active crop_program holds whose parent quote is terminal — those holds
  --     should have been released by the decline/expire/cancel/close paths;
  --     a survivor silently shrinks Net Free forever.
  --     U5<<< 'closed_short' is a terminal booking whose crop_program remainder
  --     is released on close — a survivor is stale, same as the others. (#1)
  INSERT INTO integrity_alerts (alert_type, entity_table, entity_id, details)
  SELECT 'stale_quote_hold', 'inventory_holds', h.id,
         jsonb_build_object(
           'quote_id',     q.id,
           'quote_status', q.status,
           'product_id',   h.product_id,
           'quantity',     h.quantity)
  FROM inventory_holds h
  JOIN quotes q ON q.id = h.source_id
  WHERE h.is_active = true
    AND h.hold_type = 'crop_program'
    AND q.status IN ('declined', 'expired', 'cancelled', 'closed_by_application', 'closed_short')
  ON CONFLICT (alert_type, entity_table, entity_id) WHERE resolved_at IS NULL
  DO NOTHING;
  GET DIAGNOSTICS v_stale_holds = ROW_COUNT;

  -- (d) Booking overdraw: drawn more than the booking cap. Cap = the same
  --     SUM(COALESCE(quote_items.total_units_needed, 0)) per (quote, product)
  --     that draw_down_quote's fully-drawn check uses (20260610145253).
  --     Also catches drawn > 0 rows whose quote_items lines were edited away
  --     (cap collapses to 0) — that IS drift worth flagging.
  INSERT INTO integrity_alerts (alert_type, entity_table, entity_id, details)
  SELECT 'booking_overdraw', 'quote_product_draws', d.id,
         jsonb_build_object(
           'quote_id',       d.quote_id,
           'product_id',     d.product_id,
           'quantity_drawn', d.quantity_drawn,
           'booking_cap',    cap.booked)
  FROM quote_product_draws d
  JOIN quotes q ON q.id = d.quote_id
  CROSS JOIN LATERAL (
    SELECT COALESCE(SUM(COALESCE(qi.total_units_needed, 0)), 0) AS booked
    FROM quote_items qi
    WHERE qi.quote_id = d.quote_id AND qi.product_id = d.product_id
  ) cap
  WHERE q.deleted_at IS NULL
    AND d.quantity_drawn > cap.booked
  ON CONFLICT (alert_type, entity_table, entity_id) WHERE resolved_at IS NULL
  DO NOTHING;
  GET DIAGNOSTICS v_overdraws = ROW_COUNT;

  -- (e) To-Do 0.14 (20261025090000): an active job hold whose job is gone,
  --     deleted, or no longer scheduled / in_progress. _sync_job_holds and
  --     _sync_quote_job_reservations hold stock only for live jobs and delete
  --     the rest, so a survivor is stuck.
  INSERT INTO integrity_alerts (alert_type, entity_table, entity_id, details)
  SELECT 'stuck_job_hold', 'inventory_holds', h.id,
         jsonb_build_object(
           'job_id',      h.source_id,
           'job_status',  j.status,
           'job_deleted', (j.id IS NOT NULL AND j.deleted_at IS NOT NULL),
           'job_missing', (j.id IS NULL),
           'product_id',  h.product_id,
           'quantity',    h.quantity)
  FROM inventory_holds h
  LEFT JOIN jobs j ON j.id = h.source_id
  WHERE h.is_active = true
    AND h.hold_type = 'job'
    AND (j.id IS NULL OR j.deleted_at IS NOT NULL OR j.status NOT IN ('scheduled', 'in_progress'))
  ON CONFLICT (alert_type, entity_table, entity_id) WHERE resolved_at IS NULL
  DO NOTHING;
  GET DIAGNOSTICS v_stuck_job_holds = ROW_COUNT;

  -- (f) To-Do 0.14 (20261025090000): an active crop_program hold with no live
  --     planned quote behind it: no source_id (made through the public hold
  --     path before it was limited to manual holds), or a quote that is missing,
  --     deleted, unplanned, or not draft / sent / revised. _sync_planned_holds
  --     keeps holds only for an open planned quote. A quote in a terminal status
  --     is left to (c) so one hold never raises two alerts.
  INSERT INTO integrity_alerts (alert_type, entity_table, entity_id, details)
  SELECT 'orphan_quote_hold', 'inventory_holds', h.id,
         jsonb_build_object(
           'quote_id',      h.source_id,
           'quote_status',  q.status,
           'quote_deleted', (q.id IS NOT NULL AND q.deleted_at IS NOT NULL),
           'quote_missing', (q.id IS NULL),
           'is_planned',    q.is_planned,
           'product_id',    h.product_id,
           'quantity',      h.quantity)
  FROM inventory_holds h
  LEFT JOIN quotes q ON q.id = h.source_id
  WHERE h.is_active = true
    AND h.hold_type = 'crop_program'
    AND (q.id IS NULL
         OR q.deleted_at IS NOT NULL
         -- BOOKING CONFIDENCE (switch-on): only a sent or revised booking holds
         -- (its Firm sections); the Planned switch no longer decides.
         OR q.status NOT IN ('sent', 'revised'))
    AND (q.id IS NULL
         OR q.status NOT IN ('declined', 'expired', 'cancelled', 'closed_by_application', 'closed_short'))
  ON CONFLICT (alert_type, entity_table, entity_id) WHERE resolved_at IS NULL
  DO NOTHING;
  GET DIAGNOSTICS v_orphan_quote_holds = ROW_COUNT;

  RETURN jsonb_build_object(
    'success', true,
    'new_negative_inventory', v_negative_inventory,
    'new_negative_invoice_balance', v_negative_invoices,
    'new_stale_quote_holds', v_stale_holds,
    'new_booking_overdraws', v_overdraws,
    'new_stuck_job_holds', v_stuck_job_holds,
    'new_orphan_quote_holds', v_orphan_quote_holds
  );
END;
$function$

;

-- 4c. Re-sync every open booking under the new rule, then check what dropped.
DO $resync$
DECLARE
  v_q uuid;
BEGIN
  FOR v_q IN SELECT id FROM public.quotes WHERE deleted_at IS NULL AND status IN ('draft', 'sent', 'revised') ORDER BY id LOOP
    PERFORM public._sync_planned_holds(v_q, NULL);
  END LOOP;
END;
$resync$;

DO $drops$
DECLARE
  v_count integer;
  v_md5 text;
  v_approved boolean := false;
BEGIN
  -- Same list, same md5, as scripts/smoke/booking-confidence-hold-drops.sql computes before the apply.
  SELECT count(*), md5(COALESCE(string_agg(d.quote_id::text || ':' || COALESCE(d.customer_id::text, '') || ':' || d.product_id::text
                                             || ':' || trim_scale(d.before_qty)::text
                                             || ':' || trim_scale(d.after_qty)::text, ',' ORDER BY d.quote_id, d.product_id), ''))
    INTO v_count, v_md5
    FROM (SELECT b.quote_id, b.customer_id, b.product_id, b.qty AS before_qty, COALESCE(a.qty, 0) AS after_qty
            FROM pg_temp.booking_confidence_holds_before b
            LEFT JOIN (SELECT h.source_id AS quote_id, h.product_id, SUM(h.quantity) AS qty
                         FROM public.inventory_holds h
                        WHERE h.is_active AND h.hold_type = 'crop_program'
                        GROUP BY 1, 2) a ON a.quote_id = b.quote_id AND a.product_id = b.product_id
           WHERE COALESCE(a.qty, 0) < b.qty) d;
  -- The owner's approval of this exact list on THIS database (its system identifier), recorded by its
  -- own migration (the table is made there). Only the newest approval for this database counts.
  IF v_count > 0 AND to_regclass('public.booking_confidence_switch_on_approval') IS NOT NULL THEN
    EXECUTE 'SELECT COALESCE((SELECT a.list_md5 = $1 FROM public.booking_confidence_switch_on_approval a
                               WHERE a.database_id = (SELECT system_identifier::text FROM pg_control_system())
                               ORDER BY a.recorded_at DESC, a.list_md5 DESC LIMIT 1), false)'
      INTO v_approved USING v_md5;
  END IF;
  IF v_count > 0 AND NOT v_approved THEN
    RAISE EXCEPTION 'HOLD_DROPS_NEED_APPROVAL: % booking hold(s) would drop (list md5 %). Run scripts/smoke/booking-confidence-hold-drops.sql (read only), get the owner''s "I approve" on that list, then add the approval migration from scripts/smoke/booking-confidence-drops-approval.template.sql with this md5 and database id %, stamped before this file.',
      v_count, v_md5, (SELECT system_identifier::text FROM pg_control_system());
  END IF;
  RAISE NOTICE 'BOOKING_CONFIDENCE: % booking hold(s) dropped (list md5 %)', v_count, v_md5;
END;
$drops$;

DO $postflight$
BEGIN
  IF EXISTS (SELECT 1 FROM public.quote_sections WHERE confidence IS NOT NULL AND confidence NOT IN ('firm', 'maybe')) THEN
    RAISE EXCEPTION 'POSTFLIGHT: a section still has a level other than firm or maybe';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (VALUES
        ('public._sync_planned_holds(uuid,uuid)', ARRAY['postgres', 'service_role'], '_booking_line_remaining(p_quote_id)'),
        ('public._save_quote_below_cost_impl_20260810(uuid,jsonb,jsonb,uuid,text)', ARRAY['postgres'], 'INSERT INTO quote_section_confidence_changes'),
        ('public.save_quote(uuid,jsonb,jsonb,uuid,text)', ARRAY['authenticated', 'postgres', 'service_role'], '''confidence'', ''confidence_set_at_switch_on'''),
        ('public.run_data_integrity_sweep()', ARRAY['postgres', 'service_role'], 'only a sent or revised booking holds'),
        ('public._sync_booking_holds_on_status()', ARRAY['postgres', 'service_role'], '_sync_planned_holds'),
        ('public._sync_booking_holds_on_draw()', ARRAY['postgres', 'service_role'], '_sync_planned_holds')
      ) AS pin(sig, execs, marker)
      LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE p.oid IS NULL OR position(pin.marker IN p.prosrc) = 0
        OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
        OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
        OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                   FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1) IS DISTINCT FROM pin.execs
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT: a function lost its change, owner, mode, search_path or grants';
  END IF;
  IF has_function_privilege('authenticated', 'public._booking_line_remaining(uuid)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'public.quote_sections', 'INSERT,UPDATE,DELETE')
     OR has_function_privilege('anon', 'public._booking_line_remaining(uuid)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'public.quote_section_confidence_changes', 'INSERT,UPDATE,DELETE')
     OR has_table_privilege('anon', 'public.quote_section_confidence_changes', 'SELECT') THEN
    RAISE EXCEPTION 'POSTFLIGHT: the helper, the sections or the level log is open to signed-in or anonymous writers';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname IN
        ('trg_sync_booking_holds_on_status', 'trg_sync_booking_holds_on_draw')) <> 2 THEN
    RAISE EXCEPTION 'POSTFLIGHT: a trigger is missing';
  END IF;
  -- No open booking keeps a hold its rule does not allow.
  IF EXISTS (SELECT 1 FROM public.inventory_holds h JOIN public.quotes q ON q.id = h.source_id
              WHERE h.is_active AND h.hold_type = 'crop_program' AND q.deleted_at IS NULL AND q.status = 'draft') THEN
    RAISE EXCEPTION 'POSTFLIGHT: a draft booking still holds stock';
  END IF;
END;
$postflight$;
