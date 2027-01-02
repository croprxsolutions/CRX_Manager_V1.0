-- Written 2026-12-23. STATUS: NOT APPLIED (local candidate, T1.2). Re-read the live ledger before applying.
--
-- SCOPE (registered invariant): the after-expiry rule below (after the expiry date, a line whose price has
--   moved, or whose saved price is not the price last sent, must be updated and re-sent before an order is
--   made) binds every signed-in path: the public functions, and the internal version writer when it is
--   reached with a signed-in identity (the insert trigger on quote_versions adds that). Direct table writes with the server key are
--   outside it by the repo's registered invariant scripts/db-invariant-sweeps/predicates/quote-versions-rpc-owned.sql:
--   "SCOPE: this is a BROWSER-role boundary. service_role keeps full write access, as it does on every table".
--   Its service-role-write-lost branch requires service_role to keep INSERT, UPDATE and DELETE on
--   quote_versions; this migration leaves those grants unchanged, and browser roles hold no write on the table
--   (20260813080000). Every INSERT into quote_versions meets the send check, whoever makes it; an UPDATE or
--   DELETE of a version by the server key or the owner is outside this rule.
--
-- WHAT (Mason 2026-10-14: "a price change must be re-sent before it is billed"; "an expired quote must be
--   updated to today's prices and re-sent"; Taha 2026-12-23): a booked line keeps its quoted price until the
--   quote's expiry date, that day included (Chicago date). After it, while a booked line still to order
--   - has a catalog price for the quote's tier that differs from its quoted price, or
--   - carries a price that is not the price in the version last sent (saved, not sent: Sol r2 HIGH 1),
--   any order made from the quote (Convert, Create order, a direct insert) is refused with
--   QUOTE_RESEND_REQUIRED, by a BEFORE INSERT trigger on orders, so every route gets the same rule.
--   The trigger also fires on an UPDATE of orders.quote_id, and refuses the same way when the row is moved
--   onto another quote; an update that leaves the row on its quote passes.
--   The rule is for sent and revised quotes (round 4). Convert accepts the quote before it inserts the
--   order, so Convert is checked by the same function as a BEFORE UPDATE OF status trigger on quotes, at the
--   step sent or revised -> accepted.
--   Sending an expired quote again while a line still to order differs from today's catalog price is refused with
--   QUOTE_UPDATE_PRICES_REQUIRED (create_quote_version re-emitted with that one check), so a re-send at the
--   old prices cannot clear the rule. "Use today's prices", save and send clears it.
--   A product with no stated catalog price for the tier is not a moved price.
-- ROUND 3 (Sol r2): one per-line answer for "which line does this order use".
--   - _booking_draw_tiers(quote): per booked line, the units a draw can still bill, the units and cents
--     already billed at its current price, in draw order. It is the draw's own tier loop as a query, so the
--     draw, the after-expiry check and the screen agree after a void and to the cent.
--   - The draw takes Firm lines first, then Maybe, then Just quoting, then page order (it took page order).
--     This changes which line is billed only when one product is on a Maybe line above a Firm line.
--   - The after-expiry check reads "lines still to order" from _booking_draw_tiers, not from the stock walk
--     (_booking_line_remaining), so it never blames a line that is billed in full or misses one that is not.
--   - get_booking_draw_lines(quote): the Create order screen's read of those rows (active admin or sales rep).
--   - The trigger function is SECURITY DEFINER, so a direct insert gets the real refusal (Sol r2 MED 15).
-- ALSO (Sol r1 HIGH 4): a drawn line keeps its quote line's pass name, rate and notes, as Convert does.
--   _draw_down_quote_below_cost_impl_20260810 is re-emitted from 20270501100000 with those two changes only.
--
-- ROUND 3b (independent review):
--   - Extra quantity at "the booked price" takes the price of the line the draw finished on (the last line,
--     in draw order, that had units left), not the last line on the page: that one can be billed in full
--     already, and its price is then one the after-expiry check never read.
--   - A spray job's reserved units come first off the lines of the job's own pass (jobs.quote_section_id,
--     as the stock rule ties them), then off the front as before. A job on the Maybe pass no longer uses
--     up the grower's Firm line. Same rule in the draw and in _booking_draw_tiers.
--   - The order refusal asks for what fixes it: a moved catalog price says "Use today's prices", save and
--     send again; a price saved after the last send says only send again.
--
-- ROUND 4 (Sol r3):
--   - MED 5: extra quantity at today's price. The screen sends the price the rep saw with the choice
--     (extra_price = {"choice": "today", "price": "12.00"}); if today's price is no longer that price at
--     commit the draw is refused with DRAW_EXTRA_PRICE_CHANGED and nothing is ordered. The plain 'today' of
--     an older screen bills today's price as before. The receipt check comes first, so a replay of a key
--     returns its stored order whatever the catalog says now.
--   - MED 10: an accepted quote is not checked. A legacy accepted quote with no order, past its expiry
--     with a moved price, converts as before this change (it can be neither edited nor sent).
--   - MED 14: a last sent version with no line ids that cannot tell its lines apart is not a match.
--   - MED 8: a refusal on a quote whose picked expiry date has passed says to pick a later date, and where.
--   - MED 13: the postflight and the rollback script pin the four new bodies and both triggers.
--
-- ROUND 5 (Sol r4):
--   - MED 1: the order check's refusal names the product, its prices and the expiry date only for a login
--     that may read the quote (an active admin or sales rep) and for a caller with no login. Any other login
--     gets the same code with one plain sentence. Convert, Create order and Send read as before.
--
-- ROUND 6 (pre-staging security review):
--   - H1: the order check holds the quote row (FOR KEY SHARE) before it reads the quote, so it reads the
--     prices that stand when the order is written; a quote save in progress is waited for.
--   - H2: the send check (an expired quote with a moved catalog price) also runs where a version is inserted
--     (a BEFORE INSERT trigger on quote_versions), so every version insert meets it, whoever makes it.
--   - The order check decides its refusal once: each question is asked once and the message is picked at the end.
--
-- ROUND 7 (second pre-staging security review):
--   - D: the accept check judges the quote as it will be saved (its new tier and expiry dates), not as stored.
--
-- ROUND 9 (third pre-staging review):
--   - After the expiry date a version is stored only when its own record (snapshot_data) carries the price saved on
--     every line still to order. The send check read the saved lines only, so a record with older prices went in.
--     It asks the order check's second question of the record being stored, and holds the quote row first.
--
-- ROUND 10 (Mason, 2026-12-25: after expiry "Only the Firm line keeps its price"; a pass with a scheduled spray
--   job "keeps its price, no re-send"):
--   - _quote_lines_keeping_price names the lines that keep the price last sent. Every check skips the catalog
--     question for them, and get_booking_draw_lines tells the screen (keeps_price).
--   - The check is made for the lines an order takes. Create order's booking order (booking_draw) is checked line by
--     line, by a BEFORE INSERT trigger on order_items; Convert and any other order from the quote are still checked
--     for every line still to order. The draw now writes booking_draw with the order row, not just after it.
--   - After the expiry date, extra quantity over the booking is not sold at a booked price that is no longer today's:
--     it was never booked, so nothing keeps its price (DRAW_EXTRA_PRICE_CHANGED; today's price is offered).
-- ROUND 11 (separate review of round 10):
--   - The nightly job (auto_expire_quotes) closes a sent booking past its date with nothing drawn, no live job and
--     not planned. It now leaves one with a line that keeps its price open, with its stock holds, and sends its rep
--     the existing "Booking past its date" alert once per expiry date, as for a part-drawn booking.
--   - Each version stored records the pass each line is on (snapshot_data line_passes), so a line moved onto a Firm
--     pass after the send is not taken for one that was sent on it, whatever the pass is called.
-- ROUND 12 (separate review of round 11): a line keeps its price only for the customer it was sent to. With another
--   customer on the quote, today's price is asked before a send, as before round 10.
-- ROUND 13 (pre-staging review of round 12):
--   - What an order was made from, and for whom, is set when the order is made.
--     The same goes for the id of an order and of a quote.
--     Create order and Convert write these columns, as their owner.
--   - The order check also reads the order's own customer:
--     a price kept for the customer it was sent to is not kept for another.
--   - The server key keeps its table grants, as in SCOPE.
-- ROUND 14 (pre-staging review of round 13):
--   - A Firm line whose booked quantity is zero keeps no price, so it no longer keeps an expired
--     booking and its stock holds open.
--   - Only Create order writes the booking mark,
--     as its owner.
--
--
-- ROUND 15 (Mason, 2026-12-29: a line keeps its price after expiry for the quantity that was sent; more takes today's):
--   - A line that keeps its price and now books more than the version last sent, while today's price is another,
--     stops an order that takes it, Convert, and the next send (_expired_quote_raised_line). The refusal names the
--     quantity to set the line back to: the quantity sent, or what is already ordered or on a job when that is more.
--     The rest is then ordered as extra at today's price, as any extra after expiry (round 10).
--   - Such a line still counts as one that keeps its price, so the nightly job leaves the booking open and "Use
--     today's prices" does not touch the quantity that was sent.
-- ROUND 16 (Mason, 2026-12-28: a job scheduled after the expiry date does not keep the price): Schedule job asks the
--   same of the lines on its pass (_jobs_refuse_expired_quote_price, BEFORE INSERT on jobs). A job takes whole lines, so
--   what is already ordered from a line counts too. A job made by the expiry date stays as it is.
--
-- NOT CHANGED: the price rule leaves quotes not yet expired and never-sent quotes alone. How much an
--   over-draw may take, cost, acres, each line's rounding, below-cost approval, the send itself and the other
--   existing grants are as they were. No rows change.
--
-- ROLLBACK: scripts/smoke/booking-draw-after-expiry-reverse.sql (refuses unless these bodies and triggers are
--   in place). Roll the app back first: this change's Create order screen reads get_booking_draw_lines.
-- ORDERING: apply after every older pending migration.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE booking_draw_after_expiry_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.booking_draw_after_expiry_tx') IS NULL
     OR (SELECT transaction_id FROM pg_temp.booking_draw_after_expiry_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'BOOKING_DRAW_AFTER_EXPIRY_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('_expired_quote_moved_price', '_orders_refuse_expired_quote_moved_price',
                                '_booking_draw_tiers', 'get_booking_draw_lines', '_quote_lines_keeping_price',
                                '_quote_versions_refuse_expired_moved_price', '_expired_quote_raised_line', '_jobs_refuse_expired_quote_price')) THEN
    RAISE EXCEPTION 'BOOKING_DRAW_AFTER_EXPIRY_PREFLIGHT: already applied, or one of its function names is taken';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (SELECT to_regprocedure('public._draw_down_quote_below_cost_impl_20260810(uuid,jsonb,uuid,text)') AS oid) x
      LEFT JOIN pg_proc p ON p.oid = x.oid
     WHERE p.oid IS NULL
        OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = '_draw_down_quote_below_cost_impl_20260810') <> 1
        OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM '637cbf1a3cd46ad3251dbf5289eaeca7'
        OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
        OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
        OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                   FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1) IS DISTINCT FROM ARRAY['postgres']
  ) THEN
    RAISE EXCEPTION 'BOOKING_DRAW_AFTER_EXPIRY_PREFLIGHT: _draw_down_quote_below_cost_impl_20260810 differs from its pinned body, owner, mode, search_path or grants';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (SELECT to_regprocedure('public.create_quote_version(uuid,uuid,text,text,bigint)') AS oid) x
      LEFT JOIN pg_proc p ON p.oid = x.oid
     WHERE p.oid IS NULL
        OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = 'create_quote_version') <> 1
        OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM '8fbcf91c63dbc4b49a9e11dd9d99e363'
        OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
        OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
        OR pg_get_function_arguments(p.oid) IS DISTINCT FROM
           'p_quote_id uuid, p_performed_by uuid, p_method text DEFAULT ''presented''::text, p_idempotency_key text DEFAULT NULL::text, p_expected_row_version bigint DEFAULT NULL::bigint'
        OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                   FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1) IS DISTINCT FROM ARRAY['authenticated', 'postgres', 'service_role']
  ) THEN
    RAISE EXCEPTION 'BOOKING_DRAW_AFTER_EXPIRY_PREFLIGHT: create_quote_version differs from its pinned body, owner, mode, search_path or grants';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (SELECT to_regprocedure('public.auto_expire_quotes(text)') AS oid) x
      LEFT JOIN pg_proc p ON p.oid = x.oid
     WHERE p.oid IS NULL
        OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = 'auto_expire_quotes') <> 1
        OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM '3e90e26e3b86d442f1fa1274c684efef'
        OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
        OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
        OR pg_get_function_arguments(p.oid) IS DISTINCT FROM 'p_idempotency_key text DEFAULT NULL::text'
        OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                   FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1) IS DISTINCT FROM ARRAY['postgres', 'service_role']
  ) THEN
    RAISE EXCEPTION 'BOOKING_DRAW_AFTER_EXPIRY_PREFLIGHT: auto_expire_quotes differs from its pinned body, owner, mode, search_path or grants';
  END IF;
END
$preflight$;

-- One per-line answer for the draw, the after-expiry check and the screen (round 3). One row per booked line
-- (units > 0), in the order a draw takes lines: Firm, Maybe, Just quoting, then page order.
--   units_left  = units a draw can still bill on the line;
--   prior_units = units already billed at the line's current price (the rounding basis);
--   prior_money = dollars, to the cent, already billed at that price.
-- A draw taking q units from a line bills GREATEST(ROUND(price * (prior_units + q), 2) - prior_money, 0).
-- This is the tier loop of _draw_down_quote_below_cost_impl_20260810 written as one query: booking-draw orders
-- only, voided orders out, a cancelled order keeps its delivered units, units billed at another price use up
-- the line without entering the basis, each line clamped at zero, a spray job's reserved units taken off the
-- lines of the job's own pass first (round 3b), and the units that name no current line (plus the job draws
-- their pass could not take) taken off the front of each product's lines. If that loop changes, change this
-- with it.
-- It does not repeat the draw's refusals (BOOKING_OVERDRAWN, DRAW_MIXED_TIER_UNMATCHED_LINE,
-- DRAW_TIER_OVERCONSUMED): the draw itself still decides whether an order is made.
CREATE FUNCTION public._booking_draw_tiers(p_quote_id uuid)
RETURNS TABLE (quote_item_id uuid, product_id uuid, level text, price numeric,
               units_left numeric, prior_units numeric, prior_money numeric, draw_position integer)
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $tiers$
  WITH tiers AS (
    SELECT qi.id AS quote_item_id, qi.product_id, qi.section_id, qi.price_per_unit AS price,
           NULLIF(qs.confidence, 'none') AS level,
           COALESCE(qi.total_units_needed, 0) AS units,
           (row_number() OVER (ORDER BY CASE NULLIF(qs.confidence, 'none')
                                          WHEN 'firm' THEN 0 WHEN 'maybe' THEN 1 ELSE 2 END,
                                        qs.sort_order, qi.sort_order, qi.id))::integer AS draw_position
      FROM quote_items qi
      JOIN quote_sections qs ON qs.id = qi.section_id
     WHERE qi.quote_id = p_quote_id
       AND qi.product_id IS NOT NULL
       AND COALESCE(qi.total_units_needed, 0) > 0
  ),
  -- Order lines still billing the customer from this booking.
  live AS (
    SELECT oi.product_id, oi.quote_item_id, oi.price_per_unit,
           CASE WHEN o.status = 'cancelled' THEN COALESCE(oi.quantity_delivered, 0)
                ELSE COALESCE(oi.total_units_needed, 0) END AS units,
           CASE WHEN o.status = 'cancelled'
                THEN ROUND(COALESCE(oi.price_per_unit, 0) * COALESCE(oi.quantity_delivered, 0), 2)
                ELSE COALESCE(oi.total_price, 0) END AS money
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
     WHERE o.quote_id = p_quote_id
       AND o.booking_draw IS TRUE
       AND o.status <> 'voided'
  ),
  -- Billed lines that name a current line of the same product.
  billed AS (
    SELECT t.quote_item_id,
           COALESCE(SUM(l.units) FILTER (WHERE l.price_per_unit IS NOT DISTINCT FROM t.price), 0) AS units_current,
           COALESCE(SUM(l.units) FILTER (WHERE l.price_per_unit IS DISTINCT FROM t.price), 0) AS units_settled,
           COALESCE(SUM(l.money) FILTER (WHERE l.price_per_unit IS NOT DISTINCT FROM t.price), 0) AS money
      FROM live l
      JOIN tiers t ON t.quote_item_id = l.quote_item_id AND t.product_id = l.product_id
     GROUP BY t.quote_item_id
  ),
  free AS (
    SELECT t.*,
           GREATEST(t.units - COALESCE(b.units_current, 0) - COALESCE(b.units_settled, 0), 0) AS free,
           LEAST(COALESCE(b.units_current, 0), GREATEST(t.units - COALESCE(b.units_settled, 0), 0)) AS prior_units,
           COALESCE(b.money, 0) AS prior_money
      FROM tiers t
      LEFT JOIN billed b ON b.quote_item_id = t.quote_item_id
  ),
  -- What spray jobs reserved, by the job's own pass. A job is tied to its pass by jobs.quote_section_id, only
  -- when that pass belongs to this quote: the tie the stock rule uses for a Firm or Maybe pass
  -- (_booking_line_remaining, 20270429060000).
  job_pass AS (
    SELECT j.quote_section_id AS section_id, d.product_id, SUM(COALESCE(d.quantity_drawn, 0)) AS units
      FROM job_product_draws d
      JOIN jobs j ON j.id = d.job_id
      JOIN quote_sections s ON s.id = j.quote_section_id AND s.quote_id = d.quote_id
     WHERE d.quote_id = p_quote_id
     GROUP BY j.quote_section_id, d.product_id
  ),
  -- A job's units come first off the lines of its own pass, in draw order inside it, each up to what orders left.
  own AS (
    SELECT f.*,
           LEAST(f.free, GREATEST(COALESCE(jp.units, 0)
             - (SUM(f.free) OVER (PARTITION BY f.section_id, f.product_id ORDER BY f.draw_position
                                  ROWS UNBOUNDED PRECEDING) - f.free), 0)) AS job_own
      FROM free f
      LEFT JOIN job_pass jp ON jp.section_id = f.section_id AND jp.product_id = f.product_id
  ),
  -- The rest comes off the front, per product: billed lines naming no current line (no line id, or a line no
  -- longer booked), and the job draws their own pass could not take (or that have no pass on this quote).
  front AS (
    SELECT x.product_id, GREATEST(SUM(x.units), 0) AS units
      FROM (SELECT l.product_id, l.units FROM live l
             WHERE NOT EXISTS (SELECT 1 FROM tiers t
                                WHERE t.quote_item_id = l.quote_item_id AND t.product_id = l.product_id)
            UNION ALL
            SELECT d.product_id, COALESCE(d.quantity_drawn, 0) FROM job_product_draws d WHERE d.quote_id = p_quote_id
            UNION ALL
            SELECT w.product_id, -w.job_own FROM own w) x
     GROUP BY x.product_id
  ),
  rest AS (
    SELECT w.*, w.free - w.job_own AS avail FROM own w
  )
  SELECT o.quote_item_id, o.product_id, o.level, o.price,
         o.avail - LEAST(o.avail, GREATEST(COALESCE(fr.units, 0)
           - (SUM(o.avail) OVER (PARTITION BY o.product_id ORDER BY o.draw_position ROWS UNBOUNDED PRECEDING) - o.avail), 0))
           AS units_left,
         o.prior_units, o.prior_money, o.draw_position
    FROM rest o
    LEFT JOIN front fr ON fr.product_id = o.product_id
   ORDER BY o.draw_position;
$tiers$;
REVOKE ALL ON FUNCTION public._booking_draw_tiers(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Round 10 (Mason, 2026-12-25): the booked lines that keep the price last sent after the expiry date p_expires_at.
-- A line keeps it while
--   - its pass is Firm, and was Firm at the end of that date (Chicago), by the level log
--     (quote_section_confidence_changes: every change is logged, so with no change since, today's level is the
--     level it had; else it is the level the first change since moved it from); or its pass has a spray job made by
--     that date that is not deleted or cancelled, the jobs that lock a pass's prices in save_quote (a completed job
--     counts); and
--   - it is a line the version last sent carries at this price, on this pass. So a line moved onto such a pass, or
--     saved at another price, does not keep it. The pass is known by its id (line_passes, which the version trigger
--     below records from round 11 on), so a renamed or moved pass is still the same pass. A version sent before that
--     has no pass ids: the pass must have the name and the place on the page it was sent with. A version sent before
--     versions recorded line ids names no line, so nothing sent by it is kept; and
--   - that version was sent to the customer the quote has now (round 12); and
--   - it still books a quantity above zero, as a draw reads it (round 14).
-- sent_units is the quantity that version carries for the line: the price is kept for that much (round 15).
CREATE FUNCTION public._quote_lines_keeping_price(p_quote_id uuid, p_expires_at date)
RETURNS TABLE (quote_item_id uuid, sent_units numeric)
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $keeps$
  SELECT qi.id, sent.units
    FROM quote_items qi
    JOIN quote_sections qs ON qs.id = qi.section_id
   CROSS JOIN LATERAL (
       SELECT ROUND(MIN((i.item->>'total_units_needed')::numeric), 2) AS units
         FROM (SELECT v.snapshot_data FROM quote_versions v
                WHERE v.quote_id = p_quote_id ORDER BY v.version_number DESC LIMIT 1) AS last_sent
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(last_sent.snapshot_data->'sections', '[]'::jsonb)) AS s(section)
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.section->'items', '[]'::jsonb)) AS i(item)
        WHERE last_sent.snapshot_data->'quote'->>'customer_id'
              = (SELECT q.customer_id::text FROM quotes q WHERE q.id = p_quote_id)
          AND i.item->>'quote_item_id' = qi.id::text
          AND i.item->>'product_id' = qi.product_id::text
          AND (i.item->>'price_per_unit')::numeric = qi.price_per_unit
          AND CASE WHEN last_sent.snapshot_data ? 'line_passes'
                   THEN last_sent.snapshot_data->'line_passes'->>qi.id::text = qi.section_id::text
                   ELSE s.section->>'section_name' = qs.section_name AND s.section->>'sort_order' = qs.sort_order::text END
       HAVING ROUND(MIN((i.item->>'total_units_needed')::numeric), 2) > 0) AS sent
   WHERE qi.quote_id = p_quote_id
     AND p_expires_at IS NOT NULL
     AND COALESCE(qi.total_units_needed, 0) > 0
     AND ((qs.confidence = 'firm'
           AND COALESCE((SELECT c.from_level IS NOT DISTINCT FROM 'firm'
                           FROM quote_section_confidence_changes c
                          WHERE c.quote_id = p_quote_id AND c.section_id = qs.id
                            AND (c.changed_at AT TIME ZONE 'America/Chicago')::date > p_expires_at
                          ORDER BY c.changed_at, c.id LIMIT 1), true))
          OR EXISTS (SELECT 1 FROM jobs j
                      WHERE j.quote_section_id = qs.id AND j.deleted_at IS NULL AND j.status <> 'cancelled'
                        AND (j.created_at AT TIME ZONE 'America/Chicago')::date <= p_expires_at));
$keeps$;
REVOKE ALL ON FUNCTION public._quote_lines_keeping_price(uuid, date) FROM PUBLIC, anon, authenticated, service_role;

-- After a sent quote's expiry date, the first line still to order (units_left > 0 in _booking_draw_tiers) that
-- stops an order, as a sentence; NULL when the quote has not expired, was never sent, or nothing stops it.
-- One of two questions, by p_as_sent:
--   false: its catalog price for the quote's tier differs from its quoted price. A catalog with no stated price
--          for the tier is not a moved price (nothing to update to). The send check asks only this, or the
--          updated quote could never be sent.
--   true:  its price is not the price in the version last sent. A price saved after the send, even today's
--          price, has not been sent to the grower yet. The order check asks both, this one second, so each
--          refusal names its own fix: update and re-send, or only re-send (round 3b).
-- Each booked product's catalog row is held FOR SHARE first, so a price change waits for the caller's transaction.
-- Round 4 (Sol r3):
--   - MED 14: a version sent before versions recorded line ids can match a line only by product. When it cannot
--     say which line was sent at which price (a product on two lines, then or now, or lines added or removed
--     since), that is not a match, the rule _assert_quote_prices_as_sent uses (20261101100000).
--   - MED 8: when the quote carries an expiry date the rep picked and that date has passed, the sentence says
--     so and where to change it, because the send that follows refuses it (QUOTE_EXPIRY_IN_PAST).
-- It asks nothing about the quote's status: its callers decide which quotes are checked.
-- Round 7 (D): p_quote, when given, is the quote row as it will be saved (the quotes trigger's NEW row): its
-- tier, customer and expiry dates are read from it, not from the table, which still holds the row before the update.
-- The lines are read from the table: a save writes them before it updates the quote row.
-- Round 9: p_sent, when given, is the record of a version being stored: the second question is then asked of it
-- instead of the version last sent. A line matches only when every entry the record has for it is this product at
-- this price (a record holding the line twice, once at another price, does not match).
-- Round 10: the first question is not asked of a line that keeps its price (_quote_lines_keeping_price). p_item, when
-- given, is the one booked line being ordered: only that line is asked about, whatever it has left (the order line is
-- about to be written).
CREATE FUNCTION public._expired_quote_moved_price(p_quote_id uuid, p_as_sent boolean DEFAULT false,
                                                  p_quote public.quotes DEFAULT NULL, p_sent jsonb DEFAULT NULL,
                                                  p_item uuid DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $helper$
DECLARE
  v_quote record;
  v_line record;
  v_sent jsonb;
  v_sent_has_ids boolean;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_pick text := '';
BEGIN
  IF p_quote.id IS NOT NULL THEN
    SELECT p_quote.tier, p_quote.expires_at, p_quote.chosen_expiry_date, p_quote.customer_id INTO v_quote;
  ELSE
    SELECT q.tier, q.expires_at, q.chosen_expiry_date, q.customer_id INTO v_quote FROM quotes q WHERE q.id = p_quote_id;
  END IF;
  IF NOT FOUND OR v_quote.expires_at IS NULL
     OR v_quote.expires_at >= v_today
     OR NOT EXISTS (SELECT 1 FROM quote_versions v WHERE v.quote_id = p_quote_id) THEN
    RETURN NULL;
  END IF;
  IF v_quote.chosen_expiry_date < v_today THEN
    v_pick := format(' The expiry date picked for this quote (%s) has passed: under "Expires", pick a later date or the season end before sending it.',
      to_char(v_quote.chosen_expiry_date, 'Mon DD, YYYY'));
  END IF;
  PERFORM 1 FROM products p
   WHERE p.id IN (SELECT qi.product_id FROM quote_items qi WHERE qi.quote_id = p_quote_id)
   ORDER BY p.id FOR SHARE;
  IF NOT COALESCE(p_as_sent, false) THEN
  SELECT p.product_name, t.price AS quoted,
         CASE v_quote.tier WHEN 1 THEN p.tier1_price
                           WHEN 2 THEN COALESCE(p.tier2_price, p.tier1_price)
                           ELSE COALESCE(p.tier3_price, p.tier1_price) END AS today
    INTO v_line
    FROM public._booking_draw_tiers(p_quote_id) t
    JOIN products p ON p.id = t.product_id
   WHERE CASE WHEN p_item IS NULL THEN t.units_left > 0 ELSE t.quote_item_id = p_item END
     -- Round 12: the kept lines are read for the customer in the table; a save that changes the customer keeps none.
     AND (t.quote_item_id NOT IN (SELECT k.quote_item_id FROM public._quote_lines_keeping_price(p_quote_id, v_quote.expires_at) AS k)
          OR v_quote.customer_id IS DISTINCT FROM (SELECT q.customer_id FROM quotes q WHERE q.id = p_quote_id))
     AND CASE v_quote.tier WHEN 1 THEN p.tier1_price
                           WHEN 2 THEN COALESCE(p.tier2_price, p.tier1_price)
                           ELSE COALESCE(p.tier3_price, p.tier1_price) END IS DISTINCT FROM t.price
     AND CASE v_quote.tier WHEN 1 THEN p.tier1_price
                           WHEN 2 THEN COALESCE(p.tier2_price, p.tier1_price)
                           ELSE COALESCE(p.tier3_price, p.tier1_price) END IS NOT NULL
   ORDER BY p.product_name, t.quote_item_id
   LIMIT 1;
  IF FOUND THEN
    RETURN format('This quote''s prices ended %s and %s is now $%s (quoted $%s).%s',
      to_char(v_quote.expires_at, 'Mon DD, YYYY'), v_line.product_name, trim_scale(v_line.today), trim_scale(v_line.quoted), v_pick);
  END IF;
  RETURN NULL;
  END IF;

  -- The lines of the version last sent, read the way _assert_quote_prices_as_sent reads them: matched by line id
  -- when that version recorded ids, else by product and price.
  IF p_sent IS NULL THEN
    SELECT v.snapshot_data INTO p_sent FROM quote_versions v
     WHERE v.quote_id = p_quote_id ORDER BY v.version_number DESC LIMIT 1;
  END IF;
  SELECT COALESCE(jsonb_agg(i.item), '[]'::jsonb)
    INTO v_sent
    FROM jsonb_array_elements(COALESCE(p_sent->'sections', '[]'::jsonb)) AS s(section)
   CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.section->'items', '[]'::jsonb)) AS i(item);
  v_sent_has_ids := jsonb_array_length(v_sent) > 0
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_sent) AS i(item) WHERE NULLIF(i.item->>'quote_item_id', '') IS NULL);
  -- No line ids, and the lines cannot be told apart: not a match (Sol r3 MED 14). Only while a line is still to order.
  IF NOT v_sent_has_ids
     AND EXISTS (SELECT 1 FROM public._booking_draw_tiers(p_quote_id) t WHERE CASE WHEN p_item IS NULL THEN t.units_left > 0 ELSE t.quote_item_id = p_item END)
     AND ((SELECT count(*) FROM quote_items qi WHERE qi.quote_id = p_quote_id) <> jsonb_array_length(v_sent)
          OR EXISTS (SELECT 1 FROM quote_items qi WHERE qi.quote_id = p_quote_id GROUP BY qi.product_id HAVING count(*) > 1)
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_sent) AS i(item) GROUP BY i.item->>'product_id' HAVING count(*) > 1)) THEN
    RETURN format('This quote''s prices ended %s and the version last sent cannot tell its lines apart, so their prices cannot be checked.%s',
      to_char(v_quote.expires_at, 'Mon DD, YYYY'), v_pick);
  END IF;
  SELECT p.product_name
    INTO v_line
    FROM public._booking_draw_tiers(p_quote_id) t
    JOIN products p ON p.id = t.product_id
   WHERE CASE WHEN p_item IS NULL THEN t.units_left > 0 ELSE t.quote_item_id = p_item END
     AND NOT COALESCE((
       SELECT bool_and(i.item->>'product_id' = t.product_id::text
                       AND (i.item->>'price_per_unit')::numeric IS NOT DISTINCT FROM t.price)
         FROM jsonb_array_elements(v_sent) AS i(item)
        WHERE CASE WHEN v_sent_has_ids THEN i.item->>'quote_item_id' = t.quote_item_id::text
                   ELSE i.item->>'product_id' = t.product_id::text END), false)
   ORDER BY p.product_name, t.quote_item_id
   LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN format('This quote''s prices ended %s and %s''s price was changed after it was last sent.%s',
    to_char(v_quote.expires_at, 'Mon DD, YYYY'), v_line.product_name, v_pick);
END;
$helper$;
REVOKE ALL ON FUNCTION public._expired_quote_moved_price(uuid, boolean, public.quotes, jsonb, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Round 15 (Mason, 2026-12-29): after the expiry date, the first line still to order that keeps its price
-- (_quote_lines_keeping_price), books more than the version last sent, and has another catalog price today, as a
-- sentence; NULL when there is none. It says what to set the line back to: the quantity sent, or what orders and jobs
-- have already taken from it when that is more (a line is never set below that). A line with nothing left then takes no
-- extra quantity, so the rest goes on a new line; a pass with a live job is locked (SECTION_HAS_JOB_LOCKED). Its callers ask it after
-- _expired_quote_moved_price, which holds the booked products. p_for: 'order', 'send', or 'job' (round 16): a
-- job takes the whole line whatever is left of it, so for a job what is already taken counts on top of the line.
-- p_quote and p_item as there.
CREATE FUNCTION public._expired_quote_raised_line(p_quote_id uuid, p_for text DEFAULT 'order',
                                                  p_quote public.quotes DEFAULT NULL, p_item uuid DEFAULT NULL)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $raised$
  WITH quote AS (
    SELECT CASE WHEN (p_quote).id IS NOT NULL THEN (p_quote).tier ELSE q.tier END AS tier,
           CASE WHEN (p_quote).id IS NOT NULL THEN (p_quote).expires_at ELSE q.expires_at END AS expires_at,
           CASE WHEN (p_quote).id IS NOT NULL THEN (p_quote).chosen_expiry_date ELSE q.chosen_expiry_date END AS picked
      FROM quotes q WHERE q.id = p_quote_id
  ), raised AS (
    SELECT p.product_name, qs.section_name, t.quote_item_id, t.price, k.sent_units, qi.total_units_needed AS units, quote.expires_at, quote.picked,
           qi.total_units_needed - t.units_left AS taken,
           FLOOR((k.sent_units - (qi.total_units_needed - t.units_left)) * 100) / 100 AS room,
           EXISTS (SELECT 1 FROM jobs j WHERE j.quote_section_id = qs.id AND j.deleted_at IS NULL AND j.status <> 'cancelled') AS locked,
           CASE quote.tier WHEN 1 THEN p.tier1_price
                           WHEN 2 THEN COALESCE(p.tier2_price, p.tier1_price)
                           ELSE COALESCE(p.tier3_price, p.tier1_price) END AS today
      FROM quote
     CROSS JOIN LATERAL public._quote_lines_keeping_price(p_quote_id, quote.expires_at) AS k
      JOIN quote_items qi ON qi.id = k.quote_item_id
      JOIN quote_sections qs ON qs.id = qi.section_id
      JOIN public._booking_draw_tiers(p_quote_id) AS t ON t.quote_item_id = qi.id
      JOIN products p ON p.id = qi.product_id
     WHERE quote.expires_at < (now() AT TIME ZONE 'America/Chicago')::date
       AND ROUND(qi.total_units_needed + CASE WHEN p_for = 'job' THEN qi.total_units_needed - t.units_left ELSE 0 END, 2) > k.sent_units
       AND CASE WHEN p_item IS NULL THEN t.units_left >= 0.01 ELSE t.quote_item_id = p_item END
  )
  SELECT format('%s (%s) was sent for %s at $%s%s. This quote''s prices ended %s, so only what was sent keeps that price. ',
                r.product_name, r.section_name, trim_scale(r.sent_units), trim_scale(r.price),
                CASE WHEN ROUND(r.units, 2) > r.sent_units THEN ' and now says ' || trim_scale(r.units) ELSE '' END,
                to_char(r.expires_at, 'Mon DD, YYYY'))
         || CASE WHEN r.locked
                 THEN format('Its pass has a job, so the line can''t change: put the rest on a new quote at today''s price ($%s), or cancel that job first. Canceling it also ends the $%s price, unless the pass was Firm by that date.',
                             trim_scale(r.today), trim_scale(r.price))
                 -- The line can be the job's own when what is left of the quantity sent is no less than what is taken from it.
                 WHEN p_for = 'job' AND r.taken > 0 AND r.room >= r.taken
                 THEN format('A job takes the whole line and %s are already ordered or on a job: set that line to %s and save, then schedule the job. For more, put the rest on a new pass at today''s price ($%s) and send the quote.',
                             trim_scale(r.taken), trim_scale(r.room), trim_scale(r.today))
                 ELSE CASE WHEN ROUND(r.units, 2) > r.sent_units
                           THEN format('Set that line back to %s%s and save. ', trim_scale(GREATEST(r.sent_units, CEIL(r.taken * 100) / 100)),
                                       CASE WHEN r.taken > r.sent_units THEN ' (already ordered or on a job)' ELSE '' END)
                           ELSE '' END
                      || CASE WHEN p_for = 'job' AND r.taken > 0
                              THEN format('A job takes the whole line and %s are already ordered or on a job, so put the job''s quantity on a new pass at today''s price ($%s), send the quote, and schedule the job from that pass.%s',
                                          trim_scale(r.taken), trim_scale(r.today),
                                          CASE WHEN LEAST(r.room, r.units - r.taken) >= 0.01
                                               THEN format(' Create order can still take the %s left at $%s.', trim_scale(FLOOR(LEAST(r.room, r.units - r.taken) * 100) / 100), trim_scale(r.price)) ELSE '' END)
                         ELSE format(CASE WHEN p_for <> 'order' OR r.taken >= r.sent_units
                                     THEN 'Put the rest on a new line at today''s price ($%s), then send the quote.'
                                     ELSE 'Then order the rest at today''s price ($%s).' END, trim_scale(r.today)) END END
         -- As the moved-price sentence says it: the send that follows refuses a picked date that has passed.
         || CASE WHEN r.picked < (now() AT TIME ZONE 'America/Chicago')::date AND NOT r.locked AND (p_for <> 'order' OR r.taken >= r.sent_units)
                 THEN format(' The expiry date picked for this quote (%s) has passed: under "Expires", pick a later date or the season end before sending it.', to_char(r.picked, 'Mon DD, YYYY'))
                 ELSE '' END
    FROM raised r
   WHERE r.today IS NOT NULL AND r.today <> r.price
   ORDER BY r.product_name, r.quote_item_id
   LIMIT 1;
$raised$;
REVOKE ALL ON FUNCTION public._expired_quote_raised_line(uuid, text, public.quotes, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Every order made from a sent or revised quote (Convert, Create order, a direct insert) is checked: one rule for
-- every route, which refuses only after the quote's expiry date.
-- So does an order row moved onto a quote afterwards (an UPDATE that changes quote_id to another quote). An
-- UPDATE that leaves the row on its quote (a status change, notes, the same quote_id written back) is not a
-- new order from the quote and passes, as does taking the row off its quote.
-- SECURITY DEFINER so the check runs for whoever inserts the row: with invoker rights a signed-in user's direct
-- insert stopped at "permission denied" on the private helper instead of the real answer (Sol r2 MED 15).
-- It reads only; no API role may call it.
-- Round 4 (Sol r3 MED 10): the rule is for sent and revised quotes. An accepted quote is one the grower took at
-- its prices, so an order for it is made as before this change (a legacy accepted quote with no order can still
-- be converted). Convert accepts the quote before it inserts the order, so the order row alone would see every
-- converted quote as accepted: the same function is also the trigger on quotes for the step sent or revised ->
-- accepted, where it reads the quote as it was sent. So:
--   on orders: checked when the quote is sent or revised (Create order, a direct insert, a row moved onto it);
--   on quotes: checked when a sent or revised quote becomes accepted (Convert; the last draw, when nothing is
--              left to order, so it passes).
-- Round 10: Create order's booking order (booking_draw) takes some lines, so it is checked for those:
--   on orders: a booking order's row passes at its insert, holding the quote and the booked products as before; taking
--              the booking mark off it later is checked as an ordinary order;
--   on order_items: each line put on a booking order is checked for the booked line it names. One that names no line
--              of this quote is checked as a whole order.
CREATE FUNCTION public._orders_refuse_expired_quote_moved_price()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $trigger$
DECLARE
  v_quote_id uuid;
  v_moved text;
  v_fix text;
  v_row public.quotes;
  v_item uuid;
  v_customer uuid;
BEGIN
  IF TG_TABLE_NAME = 'order_items' THEN
    SELECT o.quote_id, o.customer_id INTO v_quote_id, v_customer FROM orders o WHERE o.id = NEW.order_id AND o.booking_draw IS TRUE;
    IF v_quote_id IS NULL THEN
      RETURN NEW;
    END IF;
    PERFORM 1 FROM quotes q WHERE q.id = v_quote_id FOR KEY SHARE;
    IF NOT EXISTS (SELECT 1 FROM quotes q WHERE q.id = v_quote_id AND q.status IN ('sent', 'revised')) THEN
      RETURN NEW;
    END IF;
    SELECT qi.id INTO v_item FROM quote_items qi
     WHERE qi.id = NEW.quote_item_id AND qi.quote_id = v_quote_id AND qi.product_id = NEW.product_id;
  ELSIF TG_TABLE_NAME = 'quotes' THEN
    -- The trigger's WHEN lets through only sent or revised -> accepted. The row is already held by its update.
    -- Round 7 (D): the quote is judged as it will be saved (a save can change its tier as it accepts it).
    v_quote_id := NEW.id;
    v_row := NEW;
  ELSE
    IF TG_OP = 'UPDATE' AND NEW.quote_id IS NOT DISTINCT FROM OLD.quote_id
       AND NOT (OLD.booking_draw IS TRUE AND NEW.booking_draw IS NOT TRUE) THEN
      RETURN NEW;
    END IF;
    v_quote_id := NEW.quote_id;
    v_customer := NEW.customer_id;
    -- Round 6 (H1): hold the quote row before reading its status and prices, so the check reads the prices
    -- that stand when the order is written. FOR KEY SHARE is the lock the order's quote_id reference takes
    -- anyway, taken earlier: it waits for a quote save (save_quote holds the quote FOR UPDATE) and makes a
    -- later save wait for this order. Draw and Convert already hold the quote FOR UPDATE, so for them it is
    -- no new lock. Lock order: the quote, then (in _expired_quote_moved_price) the booked products FOR SHARE,
    -- as save_quote, draw and Convert take them.
    PERFORM 1 FROM quotes q WHERE q.id = v_quote_id FOR KEY SHARE;
    IF NOT EXISTS (SELECT 1 FROM quotes q WHERE q.id = v_quote_id AND q.status IN ('sent', 'revised')) THEN
      RETURN NEW;
    END IF;
    IF TG_OP = 'INSERT' AND NEW.booking_draw IS TRUE THEN
      -- Checked line by line. The answer is not used: the call holds the booked products here, before any stock row.
      PERFORM public._expired_quote_moved_price(v_quote_id);
      RETURN NEW;
    END IF;
  END IF;
  -- Round 13: an order is judged for its own customer. A line keeps its price for the customer it was sent to, so an
  -- order for anyone else is asked today's price. The quote row is held above, so this reads it as it stands.
  IF TG_TABLE_NAME <> 'quotes' THEN
    SELECT q.* INTO v_row FROM quotes q WHERE q.id = v_quote_id;
    v_row.customer_id := v_customer;
  END IF;
  -- A catalog price moved: the quote is updated and sent again. Else a price saved after the last send: it
  -- only needs sending.
  -- Round 15: between the two, a line that keeps its price but books more than was sent (its sentence says what to do).
  v_moved := public._expired_quote_moved_price(v_quote_id, false, v_row, NULL, v_item);
  IF v_moved IS NOT NULL THEN
    v_fix := ' Choose "Use today''s prices", save and send the quote again, then try again.';
  ELSE
    v_moved := public._expired_quote_raised_line(v_quote_id, 'order', v_row, v_item);
    IF v_moved IS NULL THEN
      v_moved := public._expired_quote_moved_price(v_quote_id, true, v_row, NULL, v_item);
      v_fix := ' Send the quote again, then try again.';
    END IF;
  END IF;
  IF v_moved IS NULL THEN
    RETURN NEW;
  END IF;
  -- Round 5 (Sol r4 MED 1): the sentences name a product, its prices and the expiry date. They are for whoever
  -- may read the quote and its lines (quotes_select and qitems_select: an active admin or sales rep) and for a
  -- caller with no login (a server job). Any other login gets the code and one plain sentence.
  IF auth.uid() IS NULL OR public.is_admin() OR public.is_sales_rep() THEN
    RAISE EXCEPTION 'QUOTE_RESEND_REQUIRED: %', v_moved || COALESCE(v_fix, '')
      USING ERRCODE = 'P0001';
  END IF;
  RAISE EXCEPTION 'QUOTE_RESEND_REQUIRED: This quote has expired and its prices must be re-sent. Ask the office.'
    USING ERRCODE = 'P0001';
END;
$trigger$;
REVOKE ALL ON FUNCTION public._orders_refuse_expired_quote_moved_price() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_orders_refuse_expired_quote_moved_price
  BEFORE INSERT OR UPDATE OF quote_id, booking_draw ON public.orders
  FOR EACH ROW WHEN (NEW.quote_id IS NOT NULL)
  EXECUTE FUNCTION public._orders_refuse_expired_quote_moved_price();

CREATE TRIGGER trg_order_items_refuse_expired_quote_moved_price
  BEFORE INSERT ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public._orders_refuse_expired_quote_moved_price();

-- Rounds 13 and 14: these columns are set when the row is made
-- (see above).
REVOKE UPDATE (id, booking_draw, quote_id, customer_id) ON public.orders FROM PUBLIC, anon, authenticated;
REVOKE INSERT (booking_draw) ON public.orders FROM PUBLIC, anon, authenticated;
REVOKE UPDATE (id) ON public.quotes FROM PUBLIC, anon, authenticated;

-- Convert accepts the quote first and inserts the order second: this is where it is checked (see above).
CREATE TRIGGER trg_quotes_refuse_accept_expired_moved_price
  BEFORE UPDATE OF status ON public.quotes
  FOR EACH ROW WHEN (OLD.status IN ('sent', 'revised') AND NEW.status = 'accepted')
  EXECUTE FUNCTION public._orders_refuse_expired_quote_moved_price();

-- Round 16 (Mason, 2026-12-28: a job scheduled after the expiry date does not keep the price): a job made from a pass
-- copies its lines' prices and whole quantities and bills them, so its lines are asked what an order's are. Schedule job
-- (create_job_from_quote_section) is the only writer of a job on a pass; it holds the quote FOR UPDATE, admits only an
-- admin or the booking's rep, and answers a repeated request before it inserts, so a job already made stays as it is.
-- The first call holds the booked products FOR SHARE, after the quote, as an order does.
CREATE FUNCTION public._jobs_refuse_expired_quote_price()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $trigger$
DECLARE
  v_item uuid;
  v_moved text;
BEGIN
  PERFORM public._expired_quote_moved_price(NEW.quote_id);
  FOR v_item IN SELECT qi.id FROM quote_items qi WHERE qi.section_id = NEW.quote_section_id AND qi.quote_id = NEW.quote_id ORDER BY qi.sort_order, qi.id LOOP
    v_moved := COALESCE(
      public._expired_quote_moved_price(NEW.quote_id, false, NULL, NULL, v_item) || ' Choose "Use today''s prices", save and send the quote again, then schedule the job.',
      public._expired_quote_raised_line(NEW.quote_id, 'job', NULL, v_item),
      public._expired_quote_moved_price(NEW.quote_id, true, NULL, NULL, v_item) || ' Send the quote again, then schedule the job.');
    IF v_moved IS NOT NULL THEN
      RAISE EXCEPTION 'QUOTE_RESEND_REQUIRED: %', v_moved USING ERRCODE = 'P0001';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$trigger$;
REVOKE ALL ON FUNCTION public._jobs_refuse_expired_quote_price() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_jobs_refuse_expired_quote_price
  BEFORE INSERT ON public.jobs
  FOR EACH ROW WHEN (NEW.quote_section_id IS NOT NULL AND NEW.quote_id IS NOT NULL)
  EXECUTE FUNCTION public._jobs_refuse_expired_quote_price();

-- Round 6 (H2): the send check (after the expiry date, today's price only: the one create_quote_version makes first) also where a
-- version is inserted, so every INSERT into quote_versions meets it, whoever makes it (the internal version
-- writer reached with a signed-in identity included). Updates and deletes of a version are not checked here:
-- see SCOPE (registered invariant) at the top of this file (quote-versions-rpc-owned, service-role-write-lost).
-- The version writer inserts the version
-- before it renews the quote's expiry, so the row read here still carries the expiry the quote was sent with.
-- create_quote_version keeps its own check and message, which it raises first.
-- Round 9: the record itself is checked too. The version writer builds it from the saved lines, so its own record
-- always matches; one built before a save that has since committed, or handed in by the server key, may not.
CREATE FUNCTION public._quote_versions_refuse_expired_moved_price()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $sendcheck$
DECLARE
  v_moved text;
BEGIN
  -- Round 9: hold the quote before reading it, as the order check does: a quote save in progress is waited for.
  PERFORM 1 FROM quotes q WHERE q.id = NEW.quote_id FOR KEY SHARE;
  v_moved := public._expired_quote_moved_price(NEW.quote_id);
  IF v_moved IS NOT NULL THEN
    RAISE EXCEPTION 'QUOTE_UPDATE_PRICES_REQUIRED: % Choose "Use today''s prices", save, then send the quote.', v_moved
      USING ERRCODE = 'P0001';
  END IF;
  -- Round 15: nor is a line sent at its kept price for more than was sent before: that would become the quantity sent.
  v_moved := public._expired_quote_raised_line(NEW.quote_id, 'send');
  IF v_moved IS NOT NULL THEN
    RAISE EXCEPTION 'QUOTE_UPDATE_PRICES_REQUIRED: %', v_moved USING ERRCODE = 'P0001';
  END IF;
  -- Round 9: and the record being stored must carry the price saved on every line still to order.
  IF public._expired_quote_moved_price(NEW.quote_id, true, NULL, NEW.snapshot_data) IS NOT NULL THEN
    RAISE EXCEPTION 'QUOTE_UPDATE_PRICES_REQUIRED: The version being sent does not carry the prices saved on this quote. Save the quote, then send it again.'
      USING ERRCODE = 'P0001';
  END IF;
  -- Round 11: record which pass each line is on as it is sent (_quote_lines_keeping_price reads it).
  NEW.snapshot_data := NEW.snapshot_data || jsonb_build_object('line_passes',
    (SELECT COALESCE(jsonb_object_agg(qi.id, qi.section_id), '{}'::jsonb) FROM quote_items qi WHERE qi.quote_id = NEW.quote_id));
  RETURN NEW;
END;
$sendcheck$;
REVOKE ALL ON FUNCTION public._quote_versions_refuse_expired_moved_price() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER b_quote_versions_refuse_expired_moved_price
  BEFORE INSERT ON public.quote_versions
  FOR EACH ROW
  EXECUTE FUNCTION public._quote_versions_refuse_expired_moved_price();

-- The Create order screen's read of _booking_draw_tiers: what each line has left and what a draw of it bills.
-- Read-only. Open to whoever may draw the booking today (draw_down_quote's own rule): an active admin or sales
-- rep, any rep's booking, a quote that is not deleted. Prices only; no cost.
CREATE FUNCTION public.get_booking_draw_lines(p_quote_id uuid)
RETURNS TABLE (quote_item_id uuid, product_id uuid, level text, price numeric,
               units_left numeric, prior_units numeric, prior_money numeric, draw_position integer,
               keeps_price boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $lines$
DECLARE
  v_actor uuid := auth.uid();
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles pr
                  WHERE pr.id = v_actor AND pr.is_active = true AND pr.role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.quotes q WHERE q.id = p_quote_id AND q.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'Quote not found';
  END IF;
  RETURN QUERY SELECT t.quote_item_id, t.product_id, t.level, t.price, t.units_left, t.prior_units, t.prior_money, t.draw_position,
                      EXISTS (SELECT 1 FROM public.quotes q
                               WHERE q.id = p_quote_id AND q.expires_at < (now() AT TIME ZONE 'America/Chicago')::date
                                 AND t.quote_item_id IN (SELECT k.quote_item_id FROM public._quote_lines_keeping_price(q.id, q.expires_at) AS k))
                 FROM public._booking_draw_tiers(p_quote_id) t
                ORDER BY t.draw_position;
END;
$lines$;
COMMENT ON FUNCTION public.get_booking_draw_lines(uuid) IS
  'Read-only, for the Create order screen: one row per booked line in the order a draw takes them (Firm, Maybe, Just quoting, then page order). '
  'units_left = still free to bill; a draw of q units from a line bills GREATEST(ROUND(price * (prior_units + q), 2) - prior_money, 0). '
  'keeps_price = the quote''s expiry date has passed and this line still orders the quantity last sent at its quoted price. '
  'Active admin or sales rep only.';
REVOKE ALL ON FUNCTION public.get_booking_draw_lines(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_booking_draw_lines(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public._draw_down_quote_below_cost_impl_20260810(p_quote_id uuid, p_draws jsonb, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_actor_role text;
  v_quote record;
  v_customer record;
  v_draw jsonb;
  v_product_id uuid;
  v_product_name text;
  v_qty numeric;
  v_booked numeric;
  v_drawn numeric;
  v_remaining numeric;
  v_total_acres numeric;
  v_unit_size text;
  v_inv record;
  v_net_position numeric;
  v_order_id uuid;
  v_order_number text;
  v_total_price numeric := 0;
  v_total_cost numeric := 0;
  v_total_profit numeric;
  v_total_margin_pct numeric;
  v_line_total numeric;
  -- T1.2: the quote line's pass name, rate and notes, copied onto each drawn line.
  v_item_section text;
  v_item_rate numeric;
  v_item_rate_unit text;
  v_item_notes text;
  -- T1.2 round 3b: the price of the last line this product's draw took units from.
  v_extra_line_price numeric;
  -- T1.2 round 4: today's price for extra quantity as the screen showed it, when the request carries it.
  v_extra_seen numeric;
  v_line_cost numeric;
  v_shortfalls text[] := '{}';
  v_lines jsonb := '[]'::jsonb;
  v_hold record;
  v_to_consume numeric;
  v_fully_drawn boolean;
  v_line_count integer := 0;
  v_result jsonb;
  v_existing jsonb;
  -- LAYER2<<< job reservations consumed against this quote (§6.5)
  v_job_drawn numeric;
  -- >>>LAYER2
  -- TIERSPLIT<<< one order line per booked price tier (replaces the weighted
  -- average that could not be expressed in whole cents)
  v_tier record;
  v_tier_units numeric;
  v_tier_cost_unit numeric;
  v_tier_acres numeric;
  v_unmatched numeric;
  v_over numeric := 0;
  v_tier_count integer;
  v_skip numeric;
  v_take numeric;
  v_alloc_left numeric;
  -- OVER-DRAW (20261029110000)
  v_extra numeric;
  v_extra_choice text;
  v_extra_price numeric;
  v_extra_cost numeric;
  v_extra_net numeric;
  v_extra_order_id uuid;
  v_extra_order_number text;
  v_extra_total_price numeric := 0;
  v_extra_total_cost numeric := 0;
  v_extra_profit numeric;
  v_extra_lines jsonb := '[]'::jsonb;
  -- >>>TIERSPLIT
BEGIN
  PERFORM set_config('crx.chicago_date_cutover', '20260905200400', true);
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  SELECT role INTO v_actor_role
  FROM profiles WHERE id = v_actor AND is_active = true;
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  -- Lock the quote: serializes concurrent draws on the same booking.
  --
  -- deleted_at IS NULL is REQUIRED here (adversarial review 2026-08-16,
  -- CRX-RLS-001). Quotes are soft-deleted by stamping deleted_at only --
  -- src/pages/Quotes.tsx leaves status untouched -- so a deleted booking still
  -- reads as 'sent' and would sail past the BOOKING_CLOSED guard below. Without
  -- this predicate a deleted booking stays drawable by anyone holding its id,
  -- minting order lines, commissions, inventory reservations and ledger rows
  -- against a booking the business considers gone. The pre-existing body
  -- (20260702172000) omitted it; this migration closes that hole.
  --
  -- Cross-representative access is DELIBERATE, not an oversight: any active
  -- admin or sales_rep may draw any booking (owner decision, re-confirmed
  -- 2026-08-16), so reps can cover for one another. Do not add a created_by or
  -- customer-assignment predicate here without a fresh owner decision.
  SELECT * INTO v_quote
  FROM quotes
  WHERE id = p_quote_id AND deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quote not found'; END IF;

  -- Idempotency check AFTER the lock (2026-06-10 HIGH fix): the row lock
  -- serializes same-key duplicates so the non-atomic check/save pair cannot
  -- both pass. Kept BEFORE the status guard so a retry of the final draw
  -- (which flips status to 'accepted') returns the cached result rather than
  -- BOOKING_CLOSED.
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'draw_down_quote');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  IF v_quote.status NOT IN ('sent', 'revised') THEN
    RAISE EXCEPTION 'BOOKING_CLOSED: quote % is % — only sent or revised quotes can be drawn down', v_quote.quote_number, v_quote.status;
  END IF;

  IF p_draws IS NULL OR jsonb_typeof(p_draws) <> 'array' OR jsonb_array_length(p_draws) = 0 THEN
    RAISE EXCEPTION 'EMPTY_DRAW: no draw lines supplied';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_draws) d
    WHERE (d->>'product_id') IS NOT NULL AND COALESCE((d->>'quantity')::numeric, 0) > 0
  ) THEN
    RAISE EXCEPTION 'EMPTY_DRAW: no draw lines supplied';
  END IF;

  SELECT * INTO v_customer FROM customers WHERE id = v_quote.customer_id;

  v_order_number := generate_order_number();
  INSERT INTO orders (booking_draw, order_number, quote_id, customer_id, status, commission_split,
    total_price, total_cost, total_profit, total_margin_pct, order_date, program_notes)
  VALUES (true, v_order_number, p_quote_id, v_quote.customer_id, 'confirmed',
    v_quote.commission_split, 0, 0, 0, 0, (now() AT TIME ZONE 'America/Chicago')::date,
    (SELECT string_agg(qs.section_name || ': ' || qs.section_header_notes, E'\n')
     FROM quote_sections qs WHERE qs.quote_id = p_quote_id
       AND qs.section_header_notes IS NOT NULL AND qs.section_header_notes <> ''))
  RETURNING id INTO v_order_id;
  -- A3: booking_draw marks this order as a booking draw so void_order/cancel_order know to reverse the
  -- quote_product_draws ledger (20260610190000). T1.2 round 10: written with the row, so the after-expiry check
  -- (_orders_refuse_expired_quote_moved_price) checks the lines this draw takes instead of the whole quote.

  FOR v_draw IN SELECT * FROM jsonb_array_elements(p_draws) LOOP
    v_product_id := (v_draw->>'product_id')::uuid;
    v_qty := COALESCE((v_draw->>'quantity')::numeric, 0);
    IF v_product_id IS NULL OR v_qty <= 0 THEN CONTINUE; END IF;

    IF EXISTS (
      SELECT 1
      FROM quote_items qi
      WHERE qi.quote_id = p_quote_id
        AND qi.product_id = v_product_id
        AND COALESCE(qi.total_units_needed, 0) > 0
        AND (qi.cost_at_quote_cents IS NULL OR (qi.cost_at_quote_cents < 0 OR (qi.cost_at_quote_cents = 0 AND NOT public._is_no_cost_item(qi.product_id))))
    ) THEN
      RAISE EXCEPTION 'COST_BASIS_REQUIRED:%', v_product_id;
    END IF;

    -- TIERSPLIT / CRX-MONEY-002: refuse a draw whose booking carries a negative
    -- or non-finite quantity for this product.
    --
    -- v_booked below sums EVERY quote line for the product, negatives included,
    -- while the tier pool further down takes only lines with
    -- total_units_needed > 0. The averaging code this replaces read one
    -- weighted price over the same negative-inclusive set, so a negative line
    -- pulled the billed price DOWN. The split cannot do that, because a
    -- negative line has no tier to be billed at. A booking of 100 units at
    -- 2.00 and -50 units at 4.00 is worth nothing and still reports 50 units
    -- drawable: the old code billed those 50 at the 0.00 average, while the
    -- split would take all 50 from the 2.00 tier and invoice 100.00 against a
    -- booking worth 0.00. The conservation assertion cannot catch it -- the
    -- excluded negative line makes the tier pool LARGER than the balance, never
    -- smaller, and that assertion only fires when the pool is too small.
    --
    -- Nothing legitimate writes a negative: every quantity is either entered as
    -- a count or computed as acres x rate. Verified read-only against
    -- production on 2026-08-16 that no quote line holds a negative or
    -- non-finite quantity, and the CHECK added at the end of this migration
    -- makes that permanent. This body still refuses rather than trusting the
    -- constraint, because a constraint can be dropped and this path prices
    -- customer money.
    --
    -- NaN is caught by the finiteness half rather than the sign half:
    -- PostgreSQL orders NaN above every number, so NaN >= 0 is TRUE and only
    -- NaN < 'Infinity' rejects it. (Codex adversarial review 2026-08-16.)
    IF EXISTS (
      SELECT 1
      FROM quote_items qi
      WHERE qi.quote_id = p_quote_id
        AND qi.product_id = v_product_id
        AND qi.total_units_needed IS NOT NULL
        AND NOT (qi.total_units_needed >= 0 AND qi.total_units_needed < 'Infinity'::numeric)
    ) THEN
      RAISE EXCEPTION
        'BOOKING_QUANTITY_INVALID: % is booked on this quote with a negative or non-finite quantity, so the booking has no honest value to draw against; correct the quote first',
        COALESCE((SELECT product_name FROM products WHERE id = v_product_id), v_product_id::text);
    END IF;

    -- Per-product booking balance (locked quote => stable within this txn).
    -- TIERSPLIT: the weighted-average price and cost that used to be computed
    -- here are gone. They were the whole defect: an average of whole-cent tier
    -- prices is generally NOT a whole-cent price, and neither rounding it nor
    -- carrying it forward is safe. Per-tier figures are read below instead.
    SELECT
      SUM(COALESCE(qi.total_units_needed, 0)),
      SUM(COALESCE(qi.acres, 0)),
      MIN(qi.unit_size)
    INTO v_booked, v_total_acres, v_unit_size
    FROM quote_items qi
    WHERE qi.quote_id = p_quote_id AND qi.product_id = v_product_id;

    SELECT product_name INTO v_product_name FROM products WHERE id = v_product_id;

    IF v_booked IS NULL OR v_booked <= 0 THEN
      RAISE EXCEPTION 'BOOKING_OVERDRAWN: % is not booked on this quote', COALESCE(v_product_name, v_product_id::text);
    END IF;

    -- TIERSPLIT: a booked line with no price has no tier to be drawn at. The
    -- old averaging code silently skipped such a line inside SUM() and spread
    -- its quantity across the other tiers' prices; the split would instead
    -- write an order line with a NULL unit price, whose total_price and profit
    -- both come out NULL and quietly poison the order header. Refuse the draw
    -- with a specific error naming the product so the quote can be corrected.
    -- A zero price is deliberately still allowed: free goods are a real thing
    -- and the below-cost approval gate is the control for that, not this check.
    --
    -- UNREACHABLE TODAY, kept deliberately (drift review 2026-08-16, L1 /
    -- RLS review N1): quote_items.price_per_unit is NOT NULL live, so this
    -- cannot fire against the current schema. Read the paragraph above as the
    -- reason this guard exists, not as a description of a live failure mode.
    -- It is a cheap fail-closed backstop if that NOT NULL is ever relaxed --
    -- unlike the cost half of the tier key, which IS nullable today and does
    -- get a live guard (COST_BASIS_REQUIRED, just below).
    IF EXISTS (
      SELECT 1
      FROM quote_items qi
      WHERE qi.quote_id = p_quote_id
        AND qi.product_id = v_product_id
        AND COALESCE(qi.total_units_needed, 0) > 0
        AND qi.price_per_unit IS NULL
    ) THEN
      RAISE EXCEPTION
        'BOOKED_PRICE_REQUIRED: % has a booked line with no unit price; set a price on the quote before drawing it down',
        COALESCE(v_product_name, v_product_id::text);
    END IF;

    SELECT quantity_drawn INTO v_drawn
    FROM quote_product_draws
    WHERE quote_id = p_quote_id AND product_id = v_product_id;
    v_drawn := COALESCE(v_drawn, 0);
    -- LAYER2<<< job reservations also consume the booking (§6.5): subtract live
    -- job draws so demand a job already reserved can't be re-drawn to an order
    -- (no double-fulfilment via transfer_job_to_invoice + a later order draw).
    SELECT COALESCE(SUM(quantity_drawn), 0) INTO v_job_drawn
    FROM job_product_draws
    WHERE quote_id = p_quote_id AND product_id = v_product_id;
    v_remaining := GREATEST(v_booked - v_drawn - v_job_drawn, 0);
    -- OVER-DRAW (20261029110000, Mason 2026-10-26/27): a customer may take more than is left on
    -- the booking once the rep has chosen the price for the extra: 'today' (the screen's default)
    -- or 'booked'. Everything below draws only what is left, exactly as before; the extra is
    -- written after it as an ordinary order (not a booking draw), so the booking ledger, tier
    -- attribution, voids, cancels and settlement never see more than was booked. With no choice
    -- the request is refused as before. A booking with nothing left is still refused.
    v_extra := 0;
    v_extra_choice := v_draw ->> 'extra_price';
    -- T1.2 round 4 (Sol r3 MED 5): the screen sends today's price as the rep saw it, in the same field:
    -- {"choice": "today", "price": "12.00"}. draw_down_quote fingerprints extra_price as text, so the price
    -- seen is part of the request its receipt is bound to; a replay of the key returns the stored order before
    -- this line is reached. The plain 'today' of an older screen bills today's price unchecked, as before.
    v_extra_seen := NULL;
    IF jsonb_typeof(v_draw -> 'extra_price') = 'object' THEN
      v_extra_choice := v_draw -> 'extra_price' ->> 'choice';
      IF v_extra_choice IS DISTINCT FROM 'today'
         OR NOT COALESCE(pg_input_is_valid(v_draw -> 'extra_price' ->> 'price', 'numeric'), false) THEN
        RAISE EXCEPTION 'DRAW_EXTRA_PRICE_INVALID: extra_price as an object must be choice today with the price shown';
      END IF;
      v_extra_seen := (v_draw -> 'extra_price' ->> 'price')::numeric;
      -- NaN sorts above every number, so only the upper bound refuses it.
      IF NOT (v_extra_seen >= 0 AND v_extra_seen < 'Infinity'::numeric) THEN
        RAISE EXCEPTION 'DRAW_EXTRA_PRICE_INVALID: extra_price as an object must be choice today with the price shown';
      END IF;
    END IF;
    IF v_extra_choice IS NOT NULL AND v_extra_choice NOT IN ('today', 'booked') THEN
      RAISE EXCEPTION 'DRAW_EXTRA_PRICE_INVALID: extra_price must be today or booked';
    END IF;
    IF v_qty > v_remaining AND v_remaining > 0 AND v_extra_choice IS NOT NULL THEN
      v_extra := v_qty - v_remaining;
      v_qty := v_remaining;
    END IF;
    IF v_qty > v_remaining THEN
      RAISE EXCEPTION 'BOOKING_OVERDRAWN: %: requested %, only % remaining (booked %, already drawn %)',
        COALESCE(v_product_name, v_product_id::text), v_qty, v_remaining, v_booked, (v_drawn + v_job_drawn);
    END IF;
    -- >>>LAYER2  (baseline: v_remaining := GREATEST(v_booked - v_drawn, 0); and
    -- the message's last arg was v_drawn — text is unchanged, only the value.)

    -- TIERSPLIT<<< emit one order line per booked price tier.
    -- Acres are NOT prorated from a whole-draw figure any more. Each emitted
    -- line takes the share of its OWN booked line's acreage that the draw takes
    -- of that line's OWN units -- see the long note at the write site (Codex
    -- review 2026-08-16, P2 3793063419). v_total_acres is still read above for
    -- the booking-level checks; it no longer feeds the per-line figure.

    -- WHICH TIERS ARE ALREADY USED UP.
    --
    -- An earlier draft of this migration answered that by counting how many
    -- units had been drawn in total (quote_product_draws.quantity_drawn plus
    -- live job reservations) and walking that many units down the tier list.
    -- That is unsound, and the reason is worth stating plainly because it is
    -- the defect this block exists to avoid:
    --
    --   Those totals go DOWN as well as up. void_order/cancel_order subtract
    --   from quantity_drawn (20260610185806), and job_product_draws rows are
    --   deleted outright when a job is cancelled or re-reserved. A running
    --   total that moves backwards is not a position in an ordered list. Draw
    --   tier A, draw tier B, then void the FIRST order, and the total falls
    --   back to one tier's worth -- so the next draw is priced from tier B a
    --   second time. Tier A is never sold, tier B is sold twice, and 200 units
    --   quoted at 100 x $1.00 + 100 x $2.00 bill $400 instead of $300.
    --
    -- So attribution is derived instead from the order lines that ACTUALLY
    -- still bill the customer, keyed on WHICH QUOTE LINE each was drawn from.
    -- Every line this body writes stamps order_items.quote_item_id, so a tier
    -- is consumed exactly to the extent that live lines name it.
    --
    -- WHY AN IDENTITY AND NOT THE TIER KEY (Codex review 2026-08-16, P1
    -- 3792521137 / 3792687211). The previous version keyed attribution on the
    -- pair (price_per_unit, cost_at_time_cents) carried by each order line.
    -- That key is neither unique nor immutable, and both failures cost money.
    --
    -- NOT UNIQUE: two quote lines at the same price and cost collapsed into one
    -- tier, so a booking reading 100 @ A, 100 @ B, 100 @ A billed the two A
    -- lines as a single 200-unit block sitting at the FRONT of the list. The
    -- customer's own document order was not what got drawn.
    --
    -- NOT IMMUTABLE (drift review 2026-08-16, H2 and M1). The cost half of the
    -- key moves in three distinct ways, and the earlier version of this comment
    -- named only the first:
    --
    --   1. _enforce_below_cost_line fires BEFORE INSERT OR UPDATE OF
    --      product_id, price_per_unit, total_units_needed on order_items
    --      (20260812115237:561-564) and, when the declared operation is one of
    --      create_direct_order / bulk_import_order / update_order_items /
    --      price_order, overwrites cost_at_time_cents with TODAY's catalog cost
    --      (:484-490). That rewrite is gated on the declared OPERATION, not on
    --      which column changed, so an edit to ANY of those three watched
    --      columns triggers it -- and an edit to the price rewrites BOTH halves
    --      of the tier key at once, not just the cost half.
    --   2. trg_resnapshot_order_item_cost (20260812115235:97-104) fires BEFORE
    --      UPDATE ON order_items WHEN (NEW.product_id IS DISTINCT FROM
    --      OLD.product_id) and re-snapshots cost_at_time_cents to today's
    --      catalog cost. Unlike vector 1 it is NOT gated by the four-operation
    --      list -- but it IS narrower than the trigger definition alone
    --      suggests (drift review 2026-08-16, L2): its body
    --      (20260812115235:71-92) only rewrites the snapshot when the caller
    --      left it alone (NEW.cost_at_time_cents IS NOT DISTINCT FROM OLD) and
    --      NEW.product_id IS NOT NULL, and it COALESCEs back to the old
    --      snapshot when the new product's current_cost is NULL. So it cannot
    --      clobber a cost the caller set deliberately, and it never erases one.
    --      A product swap also moves the line out of the original product's
    --      attribution set entirely, since both queries below filter on
    --      oi.product_id = v_product_id.
    --   3. A direct UPDATE order_items SET cost_at_time_cents = ... fires no
    --      trigger at all. order_items carries five triggers in the migration
    --      tree and NONE of them watches cost_at_time_cents (drift review
    --      2026-08-16, L3 -- an earlier draft of this list named only three and
    --      read as exhaustive): the below-cost trigger watches product_id /
    --      price_per_unit / total_units_needed, guard_order_item_delivery_
    --      lineage watches order_id / product_id (20260721014858:734-737), the
    --      money-rounding trigger watches total_price / profit / cost_per_unit
    --      / total_units_needed (20260809230500:263-267), the resnapshot
    --      trigger in vector 2 watches product_id, and the INSERT-time snapshot
    --      trigger is INSERT-only. Repair migrations do exactly this.
    --
    -- Under the OLD key any of these orphaned a billed line from its tier. That
    -- failure was fail-CLOSED -- the tiers stopped summing to the drawn
    -- quantity, so the conservation assert refused the whole draw with
    -- DRAW_ALLOCATION_MISMATCH rather than mis-pricing or double-selling --
    -- but it refused LEGITIMATE draws until an admin intervened.
    --
    -- Keying on quote_items.id retires all three. It is a primary key: no
    -- trigger writes it, no repair migration re-snapshots it, and it does not
    -- collapse two lines into one. The vectors above are recorded because they
    -- are still true of the COLUMNS -- an admin edit still moves a line's cost
    -- snapshot, and anything else that reasons off that pair inherits the
    -- problem -- but they no longer reach tier attribution.
    --
    -- WHAT THE STAMP SURVIVES, and what still gets past it:
    -- save_quote DELETEs quote_sections on every revision, cascading to
    -- quote_items, and reinserts them. The deferred FK installed near the end
    -- of this file moves the referential check to COMMIT, and save_quote reuses
    -- the same quote_items id on both of its paths, so an ordinary revision
    -- leaves every stamp intact. A stamp can no longer be ORPHANED at all: the
    -- FK is still NO ACTION, so a save that failed to bring an id back would
    -- abort the whole transaction rather than commit a dangling reference.
    --
    -- What still lands unattributed is narrower, and both cases are covered the
    -- same way: lines written before this migration, which carry no stamp; and
    -- lines whose quote line survives but is no longer a TIER, because its
    -- total_units_needed was edited to 0. Those fall into v_unmatched below,
    -- walk off the FRONT of the list, and are REFUSED outright by
    -- DRAW_MIXED_TIER_UNMATCHED_LINE the moment the product carries more than
    -- one distinct (price, cost). So the front-walk only ever runs where every
    -- tier row shares one price and one cost, and at a single price which
    -- identically-priced line a unit came off cannot change the bill.
    --
    -- Cancelled/voided are the two reversal states in orders_status_check
    -- ('confirmed','partially_fulfilled','fulfilled','cancelled','voided'),
    -- and they reverse DIFFERENT amounts, so they are treated differently:
    --
    --   void_order   subtracts the FULL quantity from quantity_drawn
    --                (20260610185806:493-505). A voided order therefore holds
    --                no booking balance at all, so its lines drop out entirely
    --                and the whole tier returns to the pool.
    --   cancel_order subtracts only the UNDELIVERED portion
    --                (20260610185806:807-820). Delivered units stay drawn and
    --                stay billed, so they must keep holding their tier -- only
    --                the undelivered remainder returns to the pool.
    --
    -- In practice a cancel of a partially delivered order does not land in
    -- 'cancelled' at all: cancel_order routes 'partially_fulfilled' orders to
    -- _close_undelivered_order_remainder_20260718 (20260721014858:1358), which
    -- shrinks total_units_needed to quantity_delivered (:1139) and ends at
    -- 'fulfilled' (:1151) -- so those orders stay in this set at exactly their
    -- surviving quantity via the ELSE branch. The 'cancelled' CASE below is
    -- therefore a no-op on current data (verified read-only against live
    -- 2026-08-16: zero cancelled, confirmed, or voided orders carry delivered
    -- units, and zero quote/product pairs bill more units than are drawn). It
    -- is written anyway because no CHECK constraint enforces that invariant,
    -- and if it ever slipped, excluding cancelled lines outright would free a
    -- tier that is still being billed and re-sell it.
    --
    -- Soft-deleted ORDERS (orders.deleted_at -- order_items has no such column)
    -- are deliberately NOT excluded: a soft delete does not reverse
    -- quantity_drawn, so dropping those lines here would desync attribution from
    -- the balance guard above.
    --
    -- Job reservations DO consume a tier, and are taken off the front with the
    -- legacy lines below. They hold booking balance (already subtracted from
    -- v_remaining above) but they write no order_items row, so nothing in the
    -- `billed` set can see them. Leaving them out would hand the tier they are
    -- holding back to the next order -- the same unit sold twice, once on the
    -- job and once on the order.
    --
    -- Which tier a job should consume is a business choice, not a technical
    -- one. Job chemicals are billed at their own price
    -- (job_chemicals.price_per_unit_cents, 20260713060000:312,547), so the job
    -- document's total does not change either way; what changes is which tiers
    -- are left for the customer's later orders. Front-of-list is chosen here
    -- because it is the same convention the legacy averaged code implicitly
    -- used, it conserves quantity, and it is the only option that cannot
    -- re-sell a tier. If Mason wants job draws to consume the LAST tier
    -- instead (leaving the cheaper tiers for orders), that is a one-line change
    -- to the ORDER BY this skip walks -- it is not a correctness fix.
    --
    -- No live data depends on this today: verified read-only 2026-08-16 that
    -- job_product_draws is empty and no quote has more than one price tier for
    -- the same product.
    --
    -- Legacy lines drawn under the old weighted-average code carry an averaged
    -- price that matches no tier key. They are counted here and taken off the
    -- FRONT of the tier list, which is the position the averaged code
    -- implicitly assumed. It conserves quantity and degrades to a no-op once
    -- there are none. (Verified read-only against live 2026-08-15: no quote
    -- has more than one price tier for the same product, so no such line
    -- exists today -- this is a defensive path, not a live migration concern.)
    SELECT COALESCE(SUM(
             CASE WHEN o.status = 'cancelled'
                  THEN COALESCE(oi.quantity_delivered, 0)
                  ELSE COALESCE(oi.total_units_needed, 0)
             END), 0)
    INTO v_unmatched
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE o.quote_id = p_quote_id
      AND o.booking_draw IS TRUE
      AND o.status <> 'voided'
      AND oi.product_id = v_product_id
      -- "This billed line names no tier row that still exists." The mirror
      -- half of the LEFT JOIN further down, which is now keyed on the same
      -- identity (Codex review 2026-08-16, P1 3792521137 / 3792687211).
      --
      -- Two populations fall in here, and both want the same treatment:
      --
      --   1. quote_item_id IS NULL -- written by the pre-cutover body, which
      --      stamped nothing. `qi.id = NULL` is never true, so these are caught
      --      with no special case.
      --   2. quote_item_id names a line that survives but is no longer a tier
      --      (its total_units_needed was edited to 0 or below).
      --
      -- A third population -- "quote_item_id names a quote line that no longer
      -- exists" -- was listed here while the FK was ON DELETE SET NULL, and is
      -- now unreachable. The FK is NO ACTION DEFERRABLE INITIALLY DEFERRED, so
      -- a revision that failed to bring an id back aborts at COMMIT instead of
      -- committing an orphan. Nothing can leave a stamp pointing at a deleted
      -- quote line. This test still tolerates it (the NOT EXISTS simply
      -- matches), so the code stays correct if that ever changes -- but no live
      -- route produces it.
      --
      -- All three are counted into v_unmatched, walked off the FRONT of the
      -- document-ordered tier list by v_skip, and -- crucially -- refused
      -- outright by DRAW_MIXED_TIER_UNMATCHED_LINE below whenever the product
      -- carries more than one distinct (price, cost). That refusal is what
      -- makes the front-walk sound rather than a guess: it only ever runs on a
      -- product whose every tier row carries ONE price and ONE cost, and at a
      -- single price it cannot matter which identically-priced line a unit came
      -- off. Where the stamp is missing the fallback is therefore "match on
      -- today's price and cost", and where even that is ambiguous the draw
      -- stops instead of guessing.
      --
      -- The old form of this test compared (price_per_unit, cost_at_time_cents)
      -- with IS NOT DISTINCT FROM on both halves, mirroring the old join. That
      -- discipline is retired with the key it protected: quote_items.id is a
      -- NOT NULL primary key, so `=` is total here and the NULL-vs-NULL hazard
      -- is gone. What must still be mirrored is the PARTITION -- a billed line
      -- has to be counted by exactly one of this test and that join, or the
      -- same units are billed twice or freed while still billed. If either side
      -- is edited, edit both.
      --
      -- One asymmetry with the tiers CTE is deliberate and worth naming (drift
      -- review 2026-08-16, L6): tiers additionally INNER JOINs quote_sections
      -- for its ordering columns, and this NOT EXISTS does not. That cannot
      -- drop a row, because quote_items.section_id is NOT NULL and REFERENCES
      -- quote_sections(id) ON DELETE CASCADE (20260206172436:176), so the join
      -- is total. The partition is exact -- but it leans on that foreign key,
      -- so if it is ever dropped this test must join quote_sections too.
      AND NOT EXISTS (
        SELECT 1
        FROM quote_items qi
        WHERE qi.id = oi.quote_item_id
          AND qi.quote_id = p_quote_id
          AND qi.product_id = v_product_id
          AND COALESCE(qi.total_units_needed, 0) > 0
      );

    -- Fail closed on a mixed-tier booking whose billed lines no longer name a
    -- tier that exists. Consuming those units off the FRONT of the list, as the
    -- block above does, is only sound when they really did come off the front.
    -- That holds for the legacy averaged body, which priced a whole product at
    -- one figure, and it holds for any product whose tier rows all share one
    -- price and one cost. It does NOT hold on a genuinely mixed booking.
    --
    -- The stamp makes this rarer than it was but does not remove it, and the
    -- guard is deliberately kept exactly as fail-closed as before (this is the
    -- "keep every existing refusal" half of the 2026-08-16 provenance rework).
    -- Two live routes still land here:
    --
    --   1. Lines drawn before this migration, which carry no stamp at all.
    --   2. A quote line that survives a revision but is edited down to zero
    --      units, so it stops being a tier while lines billed against it are
    --      still standing.
    --
    -- A revision ORPHANING a stamp is no longer one of them: the deferred FK
    -- keeps the id alive across save_quote's delete-and-reinsert, and refuses
    -- to commit if it ever did not.
    --
    -- Worked example (Codex review 2026-08-16, CRX-MONEY-TIER-001, restated for
    -- the stamp): book 100 units at $1.00 and 100 at $2.00; draw the $1.00 tier
    -- in full and 50 of the $2.00 tier; void the $1.00 order, which returns
    -- that tier to the pool; revise the quote so the surviving line's stamp
    -- names a quote line that no longer exists; draw the remaining 150. Without
    -- this refusal the orphaned 50 units come off the front and the booking
    -- bills $350.00 against a $300.00 order. DRAW_ALLOCATION_MISMATCH below
    -- cannot see it: that assertion fires only when the pool is too SMALL to
    -- absorb the draw, never when it is too large.
    --
    -- This same refusal is the net under the cutover race described at the top
    -- of this file. A legacy averaged draw that commits just after the preflight
    -- scan leaves precisely this trace -- billed units naming no live tier --
    -- so the next draw on that booking stops loudly instead of quietly
    -- misbilling the remainder.
    --
    -- Still counted on (price, cost), NOT on the number of tier ROWS, and that
    -- is the point rather than a leftover: two quote lines at the SAME price
    -- and cost are now two separate tier rows, but which of them an unstamped
    -- unit came off cannot change what the customer is billed. Counting rows
    -- here would refuse a perfectly determinate draw -- e.g. the same product
    -- booked into two fields at one price, drawn once before this migration.
    -- Distinct (price, cost) is exactly the condition under which the
    -- front-walk stops being money-exact.
    SELECT count(DISTINCT (qi.price_per_unit, qi.cost_at_quote_cents))
    INTO v_tier_count
    FROM quote_items qi
    WHERE qi.quote_id = p_quote_id
      AND qi.product_id = v_product_id
      AND COALESCE(qi.total_units_needed, 0) > 0;

    IF COALESCE(v_tier_count, 0) > 1 AND COALESCE(v_unmatched, 0) > 0 THEN
      RAISE EXCEPTION
        'DRAW_MIXED_TIER_UNMATCHED_LINE: % unit(s) already billed against this booking for % do not name any of its % booked price tiers, so which tiers those units consumed is not known. Drawing more could bill the same units twice. Void and re-book the order(s) holding those units, or undo the quote revision that changed those lines, then re-try.',
        v_unmatched, COALESCE(v_product_name, v_product_id::text), v_tier_count;
    END IF;

    -- Job reservations consume from the front alongside the legacy lines.
    -- T1.2 round 3b: less what the jobs' own passes took, so it is set from the first tier row below.
    v_skip := NULL;
    v_over := 0;
    v_extra_line_price := NULL;

    v_alloc_left := v_qty;

    FOR v_tier IN
      WITH tiers AS (
        SELECT
          -- IMMUTABLE TIER PROVENANCE (Codex review 2026-08-16, P1 x2 --
          -- 3792521137 and 3792687211). A "tier" is now ONE QUOTE LINE, not a
          -- (price, cost) bucket aggregated across lines.
          --
          -- The old GROUP BY (price, cost) merged every quote line sharing a
          -- key into a single tier, and that merge caused two distinct money
          -- defects that no amount of downstream patching could reach:
          --
          --   1. INTERLEAVING. A booking reading 100 @ A, 100 @ B, 100 @ A
          --      collapsed to A=200, B=100, and the merged A sorted to A's
          --      FIRST document position. A 150-unit draw then billed all 150
          --      at A, where consuming the document top-down owes 100 A and
          --      50 B. The customer was billed the wrong tier's price.
          --   2. ROUNDING BOUNDARY. Merging two lines moved the cumulative
          --      rounding basis off the boundary save_quote booked them at.
          --      Two 0.5-unit lines at $1.01 book 0.51 + 0.51 = $1.02; merged
          --      into one 1.0-unit tier they extend to $1.01, underbilling a
          --      cent per merged pair.
          --
          -- Keying on qi.id fixes both at the source: lines never merge, each
          -- keeps its own document position, and each rounds against its own
          -- booked extension. It also gives every line written below a real
          -- quote_item_id to stamp, which is what lets the next draw match
          -- billed lines back EXACTLY instead of guessing by (price, cost).
          qi.id                  AS quote_item_id,
          qi.price_per_unit      AS price,
          qi.cost_at_quote_cents AS cost_cents,
          COALESCE(qi.total_units_needed, 0) AS units,
          -- Per-LINE now, not per-(price,cost)-bucket. The write site below
          -- still takes COALESCE(v_tier.unit_size, v_unit_size), so a line
          -- with no pack size falls back to the product-level value exactly as
          -- before (RLS review 2026-08-16, M1).
          qi.unit_size           AS unit_size,
          -- Per-LINE booked acreage, replacing the by-quantity proration the
          -- write site used to do (Codex review 2026-08-16, P2 3793063419).
          -- Splitting one draw's acres in proportion to units is wrong the
          -- moment two lines carry different rates: 100u/100ac + 100u/10ac
          -- drew two 55-acre lines, a figure neither line was booked at, and
          -- complete_delivery copies acres into invoice_items. With the line's
          -- own identity in hand its own booked acreage is simply available.
          qi.acres               AS line_acres,
          COALESCE(qi.total_units_needed, 0) AS line_units,
          -- Document order is (section position, then line position within the
          -- section). quote_items.sort_order restarts per section, so ordering
          -- on it alone ties two lines that sit in different sections and falls
          -- through to price -- which is not the order the customer sees.
          -- Both columns are NOT NULL live, so no COALESCE is needed.
          --
          -- No longer an aggregate at all. The earlier version had to take
          -- element 1 of an array_agg to keep (section, line) an atomic pair
          -- while collapsing many lines into one tier; one row per line makes
          -- the genuine document position directly available, so the class of
          -- bug that fix defended against cannot arise here.
          qs.sort_order          AS section_ord,
          qi.sort_order          AS ord,
          qi.section_id          AS section_id,
          -- T1.2 round 3: Firm lines are billed first, then Maybe, then Just quoting (the level of the
          -- line's section), then page order. _booking_draw_tiers orders the same way: edit both.
          CASE NULLIF(qs.confidence, 'none')
            WHEN 'firm' THEN 0 WHEN 'maybe' THEN 1 ELSE 2 END AS level_ord
        FROM quote_items qi
        JOIN quote_sections qs ON qs.id = qi.section_id
        WHERE qi.quote_id = p_quote_id
          AND qi.product_id = v_product_id
          -- > 0, whereas v_booked above sums over ALL of the product's quote
          -- lines with no such filter (drift review 2026-08-16, L5). A
          -- zero-unit line is harmless either way. A NEGATIVE one -- which no
          -- CHECK currently forbids on quote_items.total_units_needed -- makes
          -- the two disagree, and it is worth being precise about WHICH guard
          -- covers that, because the first version of this comment named the
          -- wrong one (RLS review 2026-08-16, M2).
          --
          -- The negative line SUBTRACTS from v_booked and is excluded from the
          -- tiers, so the tier pool comes out LARGER than the balance, never
          -- smaller: sum(tiers) >= v_booked >= v_remaining >= v_qty. The
          -- allocation assertion below fires only when the pool is too SMALL to
          -- absorb the draw, so it cannot fire on this case at all. What
          -- actually holds the line is the v_remaining balance guard further
          -- up, which caps the draw at booked-minus-drawn using the reduced
          -- v_booked -- so the customer is never billed for more units than the
          -- (negative-inclusive) booking supports, and every unit billed still
          -- comes from a real positive tier at that tier's own price.
          AND COALESCE(qi.total_units_needed, 0) > 0
      ),
      -- Units still billed to the customer. Voided orders drop out entirely;
      -- cancelled orders keep only their delivered units. Same rule as v_skip
      -- above -- see the long comment there for why the two reversal states
      -- differ.
      --
      -- KEYED BY PROVENANCE (Codex review 2026-08-16, P1 3792521137 /
      -- 3792687211). Every line this body writes carries the id of the quote
      -- line it was drawn from, so it can be matched back EXACTLY. Lines
      -- written by the OLD body carry NULL there and are handled separately
      -- below, by the same front-walk v_skip has always used.
      --
      -- SPLIT AGAIN BY PRICE (Mason's rule, 2026-08-19). Changing the price on
      -- a partly-drawn booking must not rewrite what the customer was already
      -- billed: already-drawn units KEEP the price they were billed at, and
      -- only the units still owing use the new price. A genuine early-price
      -- error is corrected with a credit memo, not by silently rebilling
      -- delivered product.
      --
      -- So each tier's history divides in two, on whether the order line was
      -- billed at the price the quote line carries TODAY:
      --
      --   * units_current / money -- billed at the current price. These are
      --     still "live" against this price, so they remain the telescoping
      --     rounding basis: the next draw bills the running total of the whole
      --     price band minus the cents already standing in it, which is what
      --     stops four 0.25-unit draws on a $1.01 tier from billing $1.00.
      --   * units_settled -- billed at some other price. These are FINISHED.
      --     They still consume the tier's capacity (the customer has had that
      --     product and been billed for it, so it is no longer available to
      --     draw), but they are never re-based and their money never enters
      --     the basis. Re-basing them is exactly the rebilling Mason ruled out.
      --
      -- The comparison is against ti.price -- the quote line's price_per_unit
      -- as it stands now -- not against a remembered figure, so it re-partitions
      -- correctly if the price is changed again, or changed back.
      --
      -- IS NOT DISTINCT FROM, not =, so a NULL price on a billed line lands in
      -- units_settled rather than vanishing from both halves. ti.price itself
      -- cannot be NULL here: BOOKED_PRICE_REQUIRED above refuses the draw on a
      -- booked line with units > 0 and no price, and tiers only carries lines
      -- with units > 0. Numeric equality is exact-decimal in PostgreSQL and
      -- ignores trailing-zero scale, so 1.00 and 1.0000 match as they should.
      --
      -- The JOIN to tiers is what makes ti.price reachable. It cannot change
      -- which rows are counted: the outer LEFT JOIN below already keeps only
      -- billed rows whose quote_item_id names a live tier, and every billed row
      -- that does NOT is counted by the v_unmatched front-walk instead. The
      -- partition against v_unmatched is therefore unchanged -- still exactly
      -- one side per billed line.
      billed_stamped AS (
        SELECT
          oi.quote_item_id       AS quote_item_id,
          -- Units billed at the tier's CURRENT price -- the live rounding basis.
          SUM(
            CASE WHEN oi.price_per_unit IS NOT DISTINCT FROM ti.price
                 THEN CASE WHEN o.status = 'cancelled'
                           THEN COALESCE(oi.quantity_delivered, 0)
                           ELSE COALESCE(oi.total_units_needed, 0)
                      END
                 ELSE 0
            END) AS units_current,
          -- Units billed at some OTHER price -- settled. Capacity only.
          SUM(
            CASE WHEN oi.price_per_unit IS DISTINCT FROM ti.price
                 THEN CASE WHEN o.status = 'cancelled'
                           THEN COALESCE(oi.quantity_delivered, 0)
                           ELSE COALESCE(oi.total_units_needed, 0)
                      END
                 ELSE 0
            END) AS units_settled,
          -- MONEY actually standing against this tier key AT THE CURRENT PRICE,
          -- in dollars, on the same surviving quantity units_current counts
          -- (Codex push-proof 2026-08-16, CRX-MONEY-LIFECYCLE-001, High).
          --
          -- The money and the units MUST describe the same surviving rows, so
          -- the cancelled branch is mirrored here: a cancelled order keeps only
          -- its delivered units, so it may keep only the value of those units,
          -- not the whole line's total_price. Valuing them at the line's own
          -- price_per_unit is exact -- that is the price they were billed at.
          --
          -- Settled money is deliberately absent. It is not zero and it is not
          -- forgotten: it stands on the invoice exactly as billed. It simply
          -- takes no part in the arithmetic for the units still owing, because
          -- those units are priced from a fresh basis at the new price.
          --
          -- Why this column has to exist at all: the previous version re-based
          -- the running total on surviving UNITS and assumed the surviving
          -- lines held ROUND(price * units, 2) cents. A void breaks that
          -- assumption. Two 0.25-unit draws at $0.50 write $0.13 and $0.12;
          -- void the FIRST and 0.25 surviving units carry $0.12, not $0.13, so
          -- a units-only basis re-billed $0.12 and left the customer charged
          -- $0.24 for half a unit that costs $0.25. Which of two identical
          -- draws was voided must not change the bill.
          SUM(
            CASE WHEN oi.price_per_unit IS NOT DISTINCT FROM ti.price
                 THEN CASE WHEN o.status = 'cancelled'
                           THEN ROUND(COALESCE(oi.price_per_unit, 0)
                                      * COALESCE(oi.quantity_delivered, 0), 2)
                           ELSE COALESCE(oi.total_price, 0)
                      END
                 ELSE 0
            END) AS money
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        JOIN tiers ti ON ti.quote_item_id = oi.quote_item_id
        WHERE o.quote_id = p_quote_id
          AND o.booking_draw IS TRUE
          AND o.status <> 'voided'
          AND oi.product_id = v_product_id
          AND oi.quote_item_id IS NOT NULL
        GROUP BY oi.quote_item_id
      ),
      -- T1.2 round 3b: what spray jobs reserved of this product, by the job's own pass. A job is tied to
      -- its pass by jobs.quote_section_id, and only when that pass belongs to this quote: the tie the stock
      -- rule uses for a Firm or Maybe pass (_booking_line_remaining, 20270429060000). A draw with no such
      -- pass stays in the front-walk.
      job_pass AS (
        SELECT j.quote_section_id AS section_id, SUM(COALESCE(d.quantity_drawn, 0)) AS units
        FROM job_product_draws d
        JOIN jobs j ON j.id = d.job_id
        JOIN quote_sections s ON s.id = j.quote_section_id AND s.quote_id = d.quote_id
        WHERE d.quote_id = p_quote_id
          AND d.product_id = v_product_id
        GROUP BY j.quote_section_id
      ),
      free AS (
      SELECT
        t.section_id,
        t.level_ord,
        t.section_ord,
        t.ord,
        t.quote_item_id,
        t.price,
        t.cost_cents,
        t.unit_size,
        t.line_acres,
        t.line_units,
        -- What this tier still has available to draw. BOTH halves of the
        -- billed history are subtracted: units already billed at the current
        -- price, and units settled at an earlier price. A settled unit has been
        -- delivered and charged, so it is gone from the booking whatever price
        -- it went out at -- treating it as still available would sell the same
        -- product twice.
        --
        -- GREATEST(..., 0) clamps PER TIER (drift review 2026-08-16, L7) so a
        -- negative tier cannot silently eat a neighbour's units.
        --
        -- The clamp alone is NOT sufficient, and an earlier version of this
        -- comment wrongly said it was ("bounded on both sides regardless by the
        -- v_remaining balance guard and DRAW_ALLOCATION_MISMATCH"). Neither
        -- bound sees an over-billed tier. v_remaining works on PER-PRODUCT
        -- aggregates, and DRAW_ALLOCATION_MISMATCH fires only when the pool is
        -- too SMALL. So the excess this clamp discards was invisible. It is
        -- carried out as the "over" column below and refused after the loop
        -- (DRAW_TIER_OVERCONSUMED). See that guard for the worked example.
        GREATEST(
          t.units
            - COALESCE(b.units_current, 0)
            - COALESCE(b.units_settled, 0), 0) AS units,
        -- Units billed against this tier BEYOND what the tier now holds --
        -- exactly the quantity the clamp above throws away. Counted across both
        -- halves, for the same reason: an over-draw is an over-draw whether the
        -- excess was billed at today's price or an earlier one.
        GREATEST(
          COALESCE(b.units_current, 0)
            + COALESCE(b.units_settled, 0)
            - t.units, 0) AS over,
        -- Units already billed at this tier's CURRENT price by earlier draws.
        -- This is the rounding BASIS for the money below, not a quantity the
        -- loop spends. See the telescoping comment at v_line_total.
        --
        -- Settled units are excluded on purpose. That is the whole of Mason's
        -- rule in one expression: a unit billed at a price the quote no longer
        -- carries is finished, so it must not appear in a running total that
        -- the next draw subtracts money from. If it did, the new units would be
        -- billed the difference between the old and new price on quantity the
        -- customer has already paid for -- a silent rebill.
        --
        -- Clamped to the current-price budget the line still has, which is its
        -- booked units less what is settled. (The over-billed excess is refused
        -- separately by DRAW_TIER_OVERCONSUMED, and that guard aborts the whole
        -- transaction, so the clamp cannot ship a wrong number -- it only keeps
        -- this column from going out of range on a run that is about to roll
        -- back anyway.)
        LEAST(
          COALESCE(b.units_current, 0),
          GREATEST(t.units - COALESCE(b.units_settled, 0), 0)) AS prior,
        -- Cents already standing against this tier key AT THE CURRENT PRICE.
        -- Deliberately NOT clamped the way "prior" is: this is a statement of
        -- fact about money that has been billed, and shrinking it would
        -- re-invent the very assumption CRX-MONEY-LIFECYCLE-001 was about --
        -- that the surviving lines hold whatever the arithmetic says they
        -- should. The one case where it can exceed the tier's own extension is
        -- an over-billed tier, which DRAW_TIER_OVERCONSUMED refuses outright
        -- after the loop; the GREATEST at v_line_total keeps the interim value
        -- in range until that guard aborts the transaction.
        COALESCE(b.money, 0) AS money
      FROM tiers t
      LEFT JOIN billed_stamped b
        -- EXACT provenance, replacing the (price, cost) key this join used to
        -- carry (Codex review 2026-08-16, P1 3792521137 / 3792687211).
        --
        -- quote_items.id is a NOT NULL primary key and order_items.quote_item_id
        -- REFERENCES it, so plain `=` is total here and there is no NULL-vs-NULL
        -- question to get wrong -- billed_stamped already filters
        -- quote_item_id IS NOT NULL, and the tiers side is a primary key. The
        -- long-standing IS NOT DISTINCT FROM discipline that used to live in
        -- this comment existed only because the old key included a NULLABLE
        -- cost column; keying on an identity retires that hazard rather than
        -- managing it.
        --
        -- What DOES still have to be mirrored token for token is the partition
        -- rule: a billed line must be counted by EXACTLY ONE of this join and
        -- the v_unmatched front-walk above, or the same units are counted twice
        -- (double-charging) or zero times (re-selling a tier that is still
        -- billed). The mirror above is now the same test in the negative --
        -- "no tier row carries this line's quote_item_id" -- so the two split
        -- the set exactly. If either side is edited, edit both.
        ON b.quote_item_id = t.quote_item_id
      ),
      -- T1.2 round 3b: a spray job's reserved units come first off the lines of the job's own pass, in draw
      -- order inside that pass, each up to what orders left on the line. job_own_all is what the product's
      -- job draws placed that way; only the rest walks the front (v_skip, set in the loop).
      -- _booking_draw_tiers does the same: edit both.
      own AS (
        SELECT f.*,
               LEAST(f.units, GREATEST(COALESCE(jp.units, 0)
                 - (SUM(f.units) OVER (PARTITION BY f.section_id
                                       ORDER BY f.level_ord, f.section_ord, f.ord, f.quote_item_id
                                       ROWS UNBOUNDED PRECEDING) - f.units), 0)) AS job_own
        FROM free f
        LEFT JOIN job_pass jp ON jp.section_id = f.section_id
      )
      SELECT w.*, SUM(w.job_own) OVER () AS job_own_all
      FROM own w
      -- Firm, Maybe, Just quoting (T1.2 round 3), then document order, with the
      -- line's own id as a deterministic tiebreak.
      -- (section_ord, ord) is not unique-by-constraint, and an unstable order
      -- here would make WHICH tier a partial draw lands in vary between calls.
      ORDER BY w.level_ord, w.section_ord, w.ord, w.quote_item_id
    LOOP
      -- Over-consumption is accumulated across EVERY tier, so this loop no
      -- longer EXITs at the allocation boundary -- it CONTINUEs, leaving the
      -- tiers past that point still inspected. Tier counts per product are in
      -- the single digits, so walking the tail costs nothing.
      v_over := v_over + COALESCE(v_tier.over, 0);
      -- T1.2 round 3b: units no line names, plus the job draws their own passes could not take.
      IF v_skip IS NULL THEN
        v_skip := GREATEST(COALESCE(v_unmatched, 0) + COALESCE(v_job_drawn, 0) - v_tier.job_own_all, 0);
      END IF;
      IF v_alloc_left <= 0 THEN CONTINUE; END IF;

      v_tier_units := v_tier.units - v_tier.job_own;

      -- Only legacy averaged units walk the list; everything else was already
      -- subtracted per tier by the LEFT JOIN above.
      IF v_skip > 0 THEN
        IF v_skip >= v_tier_units THEN
          v_skip := v_skip - v_tier_units;
          CONTINUE;
        END IF;
        v_tier_units := v_tier_units - v_skip;
        v_skip := 0;
      END IF;

      v_take := LEAST(v_tier_units, v_alloc_left);
      IF v_take <= 0 THEN CONTINUE; END IF;
      v_alloc_left := v_alloc_left - v_take;
      v_extra_line_price := v_tier.price;  -- T1.2 round 3b: the line this draw finishes on

      -- Exact whole-cent unit cost straight from the quote-time snapshot; no
      -- average, so nothing to round at the unit level. The division of integer
      -- cents by 100 is already exact -- ROUND here only pins the numeric SCALE
      -- to two places so the stored value looks like every other order path's,
      -- rather than carrying a long trailing-zero tail. It changes no value.
      -- Verified live 2026-08-15: _enforce_below_cost_line overwrites
      -- cost_per_unit/cost_at_time_cents only when the declared operation is one
      -- of create_direct_order, bulk_import_order, update_order_items or
      -- price_order. This path declares draw_down_quote, so the per-tier
      -- snapshot cost written here survives the trigger.
      v_tier_cost_unit := ROUND(v_tier.cost_cents::numeric / 100, 2);

      -- Money is rounded only AFTER extension by quantity, never before -- and,
      -- since the 2026-08-16 push-proof (CRX-MONEY-TIER-ROUND-001, High), the
      -- extension is CUMULATIVE per tier rather than per draw.
      --
      -- The earlier form was ROUND(price * take, 2) on each draw in isolation.
      -- That is exact for whole-unit draws, but draw quantities are genuinely
      -- fractional -- the draw box in QuoteBuilder is step="any", and so are the
      -- quote-line quantity boxes it draws against -- and on a fractional draw
      -- the per-draw rounding residual does not cancel. It ACCUMULATES across
      -- partial draws, so the tier ends up billed for more (or less) than its
      -- own authoritative extension. Worked case from the proof: 0.50 units at
      -- $0.50 plus 0.50 units at $1.50 books $1.00; drawn as four 0.25-unit
      -- draws the old form billed 2 x $0.13 + 2 x $0.38 = $1.02. Two cents
      -- invented out of rounding, and it grows with the number of partial draws.
      --
      -- The fix is to round the RUNNING TOTAL and subtract what is already
      -- charged. After this draw the tier has been billed for (prior + take)
      -- units, whose authoritative value is ROUND(price * (prior + take), 2).
      -- Subtract the money already standing against the tier and the remainder
      -- is what this line owes. Successive draws therefore telescope: whatever
      -- sequence of partial draws consumes a tier, the surviving lines sum to
      -- EXACTLY ROUND(price * units_billed_at_that_tier, 2), with no
      -- path-dependence and no accumulating residual. On a whole-unit draw this
      -- is identical to the old expression, so nothing changes for the ordinary
      -- case.
      --
      -- The subtrahend is v_tier.money -- the cents ACTUALLY standing on the
      -- surviving lines -- and NOT the computed ROUND(price * prior, 2). Those
      -- two agree in the ordinary case but diverge after a void, and using the
      -- computed figure made the final bill depend on WHICH of two identical
      -- draws had been reversed (Codex push-proof 2026-08-16,
      -- CRX-MONEY-LIFECYCLE-001, High). Reading the real money instead makes
      -- every path self-correcting, and it also repairs, on the next draw
      -- against that tier, a tier that legacy per-draw rounding had already
      -- over- or under-billed.
      --
      -- prior and money are keyed on the tier each line was WRITTEN at, not on
      -- units-drawn-from-the-product. Legacy averaged lines carry a DIFFERENT
      -- price and so land under a different key; they are handled by v_skip and
      -- correctly contribute 0 here, because this tier has genuinely not been
      -- billed for them.
      --
      -- GREATEST(..., 0): on an already over-billed tier the remainder can come
      -- out negative -- a credit. This path does not issue one. Refunding a
      -- historical over-charge belongs in a credit memo against the order that
      -- carries it, not silently inside an unrelated draw line, and a negative
      -- total_price would be refused by the whole-cent money CHECKs anyway. The
      -- clamp writes 0 and the over-charge stands, visible, on the line that
      -- created it. It hides nothing that is not already surfaced: the quantity
      -- form of the same condition is carried out as "over" and refused after
      -- the loop by DRAW_TIER_OVERCONSUMED.
      v_line_total := GREATEST(
                        ROUND(v_tier.price * (v_tier.prior + v_take), 2)
                        - v_tier.money, 0);

      -- COST is deliberately NOT telescoped. This asymmetry is load-bearing
      -- (Codex push-proof 2026-08-16, CRX-MONEY-PROFIT-001, High).
      --
      -- order_items.profit is not the caller's to choose. The canonical trigger
      -- from 20260809230500 overwrites any supplied profit with total_price -
      -- ROUND(cost_per_unit * total_units_needed, 2) -- a PER-LINE, explicitly
      -- non-cumulative cost. A cumulative v_line_cost therefore never reaches
      -- the stored line profit at all; it only desynchronises the order header
      -- and the commission basis from the lines they are meant to summarise.
      -- Measured shape: a $1.50 sale at $0.50 cost drawn as two 0.25-unit draws
      -- stores line profits of $0.25 + $0.24 = $0.49 under a header claiming
      -- $0.50.
      --
      -- So the cost basis is computed with the SAME expression the trigger
      -- uses, and the header below accumulates exactly the per-line figures the
      -- trigger will go on to store. Header, lines, and commission basis then
      -- agree by construction -- the invariant the 2026-08-09 decision exists
      -- to hold. The cost side keeps the per-draw rounding residual that the
      -- revenue side now sheds: a sub-cent artefact on internal margin, and the
      -- same one every other order path already carries. Shedding it there too
      -- means changing the shared canonical trigger for ALL order lines, which
      -- is a wider, separate change and is deliberately not made here.
      v_line_cost  := ROUND(v_tier_cost_unit * v_take, 2);

      -- ACRES COME FROM THE LINE'S OWN BOOKED RATE (Codex review 2026-08-16,
      -- P2 3793063419), not from prorating one whole-draw figure by units.
      --
      -- The previous form computed a single v_draw_acres for the product --
      -- ROUND(total_acres * qty / booked, 2) -- and handed it out in proportion
      -- to each tier's units. That is only right when every booked line for the
      -- product carries the same acres-per-unit. The moment two lines differ it
      -- invents a rate neither line was booked at: 100 units over 100 acres
      -- plus 100 units over 10 acres, drawn in full, wrote 55 acres on each of
      -- the two lines. Nothing on the booking says 55, and the figure does not
      -- stay internal -- complete_delivery copies order_items.acres straight
      -- into invoice_items, so it reaches the customer's paperwork.
      --
      -- With the quote line's own identity in hand its own booked acreage and
      -- its own booked quantity are directly available, so the line simply gets
      -- the share of ITS OWN acres that this draw takes of ITS OWN units. The
      -- two lines above now correctly read 100 and 10.
      --
      -- line_units is guaranteed > 0 by the tiers CTE filter, so the division
      -- is safe; the guard is written anyway because the filter and this
      -- division live 300 lines apart. A line booked with no acreage stays
      -- NULL rather than becoming a zero -- 0 acres and "not recorded" are
      -- different statements on a customer's order line.
      --
      -- No residual-absorbing last line any more, because there is no longer a
      -- whole-draw total the parts have to add back up to: each line's acreage
      -- is now an independent statement about its own booked line, and the only
      -- rounding is the single ROUND on that line's own figure. On a one-tier
      -- draw this is arithmetically identical to what the single-line version
      -- wrote (v_booked and v_total_acres collapse to that line's own values,
      -- and v_take = v_qty), so nothing changes for the ordinary case.
      v_tier_acres := CASE
        WHEN v_tier.line_acres IS NULL OR COALESCE(v_tier.line_units, 0) <= 0
          THEN NULL
        ELSE ROUND(v_tier.line_acres * v_take / v_tier.line_units, 2)
      END;

      -- Disclosed behaviour change (drift review 2026-08-16, NIT2): this is a
      -- single counter across the WHOLE draw, so the sort_order written below
      -- runs 1..M over every line of every product, where the single-line
      -- version wrote 1..N with one line per product. On a one-tier draw the
      -- numbering is unchanged; on a multi-tier draw the customer's order shows
      -- more lines and therefore higher line numbers. Deliberate -- lines are
      -- emitted product by product and tier by tier in document order, so a
      -- single ascending counter preserves that order exactly, whereas a
      -- per-product counter would repeat numbers across products.
      v_line_count := v_line_count + 1;

      -- T1.2 (Sol r1 HIGH 4): a drawn line keeps its quote line's pass name, rate and notes, as
      -- Convert does, so the order groups and reads the same however it was created.
      SELECT qs.section_name, qi.actual_rate, qi.rate_unit, NULLIF(btrim(qi.notes), '')
        INTO v_item_section, v_item_rate, v_item_rate_unit, v_item_notes
        FROM quote_items qi JOIN quote_sections qs ON qs.id = qi.section_id
       WHERE qi.id = v_tier.quote_item_id;

      INSERT INTO order_items (order_id, product_id, product_name, section_name, actual_rate, rate_unit,
        price_per_unit, cost_per_unit, acres,
        total_units_needed, unit_size, total_price, profit, net_margin,
        quantity_delivered, quantity_remaining, sort_order, notes,
        cost_at_time_cents, -- SNAPSHOT
        quote_item_id       -- PROVENANCE
        )
      VALUES (v_order_id, v_product_id, COALESCE(v_product_name, ''), v_item_section, v_item_rate, v_item_rate_unit,
        v_tier.price, v_tier_cost_unit, v_tier_acres,
        v_take, COALESCE(v_tier.unit_size, v_unit_size), v_line_total,
        v_line_total - v_line_cost,
        CASE WHEN v_tier.price > 0
          THEN ROUND(((v_tier.price - v_tier_cost_unit) / v_tier.price) * 100, 2)
          ELSE 0 END,
        0, v_take, v_line_count,
        COALESCE(v_item_notes, 'Drawn from booking ' || v_quote.quote_number),
        -- SNAPSHOT: a partial draw is a conversion too. This tier's own
        -- quote-time cost, already integer cents, is stamped here so the line
        -- profit, the order header, the commission basis and the reports all
        -- share ONE value. Without the stamp the row inserts with a NULL
        -- cost_at_time_cents and trg_snapshot_order_item_cost writes TODAY's
        -- catalog cost, splitting the reports from the order totals. Unknown
        -- historical cost is rejected above; it must never be converted into a
        -- real zero-cost order line.
        v_tier.cost_cents,
        -- PROVENANCE: which booked quote line this order line was drawn from
        -- (Codex review 2026-08-16, P1 3792521137 / 3792687211). This is the
        -- root fix the rest of this body is built on -- the tier attribution
        -- above reads exactly this column back on the NEXT draw, so a line that
        -- fails to stamp here would be re-attributed by the front-walk and
        -- could re-sell its tier.
        --
        -- The column already existed on order_items and is already written by
        -- the FULL-conversion path (convert_quote_to_order); only this partial
        -- path left it NULL. Nothing downstream has to change to accept it:
        -- src/types/index.ts already declares quote_item_id as string | null,
        -- and every existing consumer already handles the NULL that legacy rows
        -- carry. Filling it strictly ADDS information.
        --
        -- The postflight assertion at the end of this migration re-reads the
        -- installed source and refuses the whole apply if this stamp is not
        -- present, so the body cannot ship with the attribution reading a
        -- column the writes never populate.
        v_tier.quote_item_id);

      v_total_price := v_total_price + v_line_total;
      v_total_cost := v_total_cost + v_line_cost;
    END LOOP;

    -- Fail closed when a tier is billed for more units than it now holds. That
    -- means the units already drawn can no longer be attributed to the tiers as
    -- they stand, so any further split is a guess.
    --
    -- This is reachable through a SUPPORTED workflow, not just a hand-edit
    -- (Codex review 2026-08-16, second HIGH). Revising a booking is allowed by
    -- save_quote's drawn-product guard on the PER-PRODUCT aggregate alone --
    -- 20260812115236:844 groups by product_id and compares total booked against
    -- total drawn, with no tier attribution preserved. So: book 200 units at
    -- one price, draw 150 of them, then revise the booking to 100 units at a
    -- lower price plus 100 at the original one. Booked (200) still covers drawn
    -- (150), so the revision saves. The 150 billed units still match the
    -- original tier, which now holds only 100 -- the clamp above silently
    -- discarded that 50-unit overhang, the remaining 50 units were drawn from
    -- the cheaper tier, and the booking billed more than its revised total.
    -- v_remaining could not catch it (per-product aggregate) and
    -- DRAW_ALLOCATION_MISMATCH could not catch it (the pool was large enough).
    --
    -- This guard is also the net under the coincidental-average case of the
    -- cutover race described at the top of this file: a late legacy averaged
    -- draw whose average happens to equal a real tier key escapes the unmatched
    -- -line guard, but it is attributed wholly to that one tier while it
    -- actually consumed several, so it over-bills that tier and stops here.
    --
    -- This migration now carries the provenance an earlier draft of this
    -- comment described as out of scope: every line written below stamps
    -- order_items.quote_item_id, so both scenarios are normally caught EARLIER
    -- and more precisely than here. In the revision case the stamps SURVIVE:
    -- the deferred FK installed further down lets save_quote delete and
    -- reinsert the same quote_items ids inside one transaction, so the next
    -- draw resolves attribution by identity and never reaches this net at
    -- all; in the cutover-race case a late legacy line carries no stamp and
    -- is caught the same way.
    --
    -- This refusal stays as the net beneath both, for the residue the stamp
    -- cannot reach: a product whose tiers all share ONE (price, cost) -- which
    -- the unmatched-line guard deliberately lets through as unbillable-either
    -- -way -- can still be resized below what it has already billed. It is
    -- deliberately stricter than strictly necessary rather than looser.
    IF v_over > 0 THEN
      RAISE EXCEPTION
        'DRAW_TIER_OVERCONSUMED: % unit(s) already billed against this booking for % exceed what its price tiers now hold, so which tiers the earlier draws consumed can no longer be determined. This usually follows a booking revision that repriced or resized a tier after part of it was drawn. Restore the tier quantities that were in place when those units were drawn, or void and re-book the affected orders, then re-try.',
        v_over, COALESCE(v_product_name, v_product_id::text);
    END IF;

    -- Fail closed: the split must conserve quantity exactly. If the booked tiers
    -- could not absorb the requested quantity, refuse the entire draw rather
    -- than book an order that under-bills the customer.
    IF v_alloc_left <> 0 THEN
      RAISE EXCEPTION
        'DRAW_ALLOCATION_MISMATCH: % of % units for % could not be matched to a booked price tier. This usually means an existing order for this product was edited after it was drawn, which rewrites the cost snapshot the tier is recognised by. Check recent edits to orders for this quote before re-trying.',
        v_alloc_left, v_qty, COALESCE(v_product_name, v_product_id::text);
    END IF;
    -- >>>TIERSPLIT

    -- Inventory: warn (never block) on net position, then prebook the draw.
    -- Deliberately PER PRODUCT and outside the tier loop: the full drawn
    -- quantity moves exactly once no matter how many price tiers it spans.
    SELECT * INTO v_inv FROM inventory
    WHERE product_id = v_product_id AND location = 'Main Warehouse' FOR UPDATE;
    IF NOT FOUND THEN
      v_shortfalls := array_append(v_shortfalls,
        COALESCE(v_product_name, 'Unknown product') || ': need ' || v_qty || ', net position is 0 (no inventory record)');
      INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order, unit_size)
      VALUES (v_product_id, 'Main Warehouse', 0, v_qty, 0, v_unit_size);
    ELSE
      v_net_position := v_inv.quantity_available - v_inv.quantity_prebooked + COALESCE(v_inv.quantity_on_order, 0);
      IF v_net_position < v_qty THEN
        v_shortfalls := array_append(v_shortfalls,
          COALESCE(v_product_name, 'Unknown product') || ': need ' || v_qty ||
          ', net position is ' || GREATEST(v_net_position, 0) ||
          ' (on floor: ' || (v_inv.quantity_available - v_inv.quantity_prebooked) ||
          ', on order: ' || COALESCE(v_inv.quantity_on_order, 0) || ')');
      END IF;
      UPDATE inventory SET quantity_prebooked = quantity_prebooked + v_qty, updated_at = now()
      WHERE product_id = v_product_id AND location = 'Main Warehouse';
    END IF;

    INSERT INTO inventory_transactions (product_id, transaction_type, quantity, to_location,
      order_id, performed_by, notes)
    VALUES (v_product_id, 'booked', v_qty, 'Main Warehouse',
      v_order_id, v_actor, 'Pre-booked for order ' || v_order_number || ' (draw from quote ' || v_quote.quote_number || ')');

    -- Move the drawn quantity out of this quote's active holds (FIFO).
    -- Net Free = available − holds − prebooked stays constant: the quantity
    -- leaves the hold bucket and enters the prebooked bucket.
    v_to_consume := v_qty;
    FOR v_hold IN
      SELECT id, quantity FROM inventory_holds
      WHERE source_id = p_quote_id AND product_id = v_product_id AND is_active = true
      ORDER BY created_at
      FOR UPDATE
    LOOP
      EXIT WHEN v_to_consume <= 0;
      IF v_hold.quantity <= v_to_consume THEN
        UPDATE inventory_holds SET quantity = 0, is_active = false, updated_at = now()
        WHERE id = v_hold.id;
        v_to_consume := v_to_consume - v_hold.quantity;
      ELSE
        UPDATE inventory_holds SET quantity = quantity - v_to_consume, updated_at = now()
        WHERE id = v_hold.id;
        v_to_consume := 0;
      END IF;
    END LOOP;

    -- Ledger: record the draw
    INSERT INTO quote_product_draws (quote_id, product_id, quantity_drawn)
    VALUES (p_quote_id, v_product_id, v_qty)
    ON CONFLICT (quote_id, product_id)
    DO UPDATE SET quantity_drawn = quote_product_draws.quantity_drawn + EXCLUDED.quantity_drawn,
                  updated_at = now();

    -- Per-product summary for the caller. Shape unchanged on purpose: the app
    -- reads this and must not have to learn about the tier split.
    v_lines := v_lines || jsonb_build_object(
      'product_id', v_product_id,
      'product_name', v_product_name,
      'drawn', v_qty,
      'remaining', v_remaining - v_qty);

    -- OVER-DRAW (20261029110000): the extra, on its own ordinary order (one per draw).
    IF v_extra > 0 THEN
      IF v_extra_choice = 'booked' THEN
        -- T1.2 round 3b: the booked price of the line this draw finished on: the last line, in draw order,
        -- that had units left. Never a line already billed in full (it took the last line on the page, which
        -- Firm-first billing can leave billed while another line is being drawn). So after expiry it is a
        -- line the order check (_expired_quote_moved_price) has read. Extra is only taken with a draw of
        -- everything left (v_qty = v_remaining > 0), and that draw either took from a line or stopped at
        -- DRAW_ALLOCATION_MISMATCH above, so the price is always set here.
        v_extra_price := v_extra_line_price;
        -- T1.2 round 10: after the expiry date that price holds for what was booked, never for extra.
        IF v_quote.expires_at < (now() AT TIME ZONE 'America/Chicago')::date AND EXISTS (
          SELECT 1 FROM products p
           WHERE p.id = v_product_id
             AND CASE v_quote.tier WHEN 1 THEN p.tier1_price
                                   WHEN 2 THEN COALESCE(p.tier2_price, p.tier1_price)
                                   ELSE COALESCE(p.tier3_price, p.tier1_price) END <> v_extra_price) THEN
          RAISE EXCEPTION 'DRAW_EXTRA_PRICE_CHANGED: The booked price for % ended with the quote. Choose today''s price for the extra quantity and create the order again.',
            COALESCE(v_product_name, 'this product');
        END IF;
      ELSE
        -- Today's price for the quote's tier, the same rule save_quote uses for a new line.
        SELECT CASE v_quote.tier
                 WHEN 1 THEN COALESCE(p.tier1_price, 0)
                 WHEN 2 THEN COALESCE(p.tier2_price, p.tier1_price, 0)
                 ELSE COALESCE(p.tier3_price, p.tier1_price, 0)
               END
          INTO v_extra_price
          FROM products p WHERE p.id = v_product_id;
      END IF;
      -- T1.2 round 4 (Sol r3 MED 5): the rep confirmed the extra at the price the screen showed. When
      -- today's price is no longer that price, nothing is ordered; the screen reads the prices again.
      IF v_extra_seen IS NOT NULL AND v_extra_price IS DISTINCT FROM v_extra_seen THEN
        RAISE EXCEPTION 'DRAW_EXTRA_PRICE_CHANGED: Today''s price for % changed to $% since you opened this. Review and create the order again.',
          COALESCE(v_product_name, 'this product'),
          CASE WHEN scale(trim_scale(v_extra_price)) > 2 THEN trim_scale(v_extra_price)::text
               ELSE to_char(v_extra_price, 'FM999999990.00') END;
      END IF;
      SELECT current_cost INTO v_extra_cost FROM products WHERE id = v_product_id;
      IF v_extra_cost IS NULL THEN
        RAISE EXCEPTION 'COST_BASIS_REQUIRED:%', v_product_id;
      END IF;
      v_extra_cost := ROUND(v_extra_cost, 2);

      IF v_extra_order_id IS NULL THEN
        v_extra_order_number := generate_order_number();
        INSERT INTO orders (order_number, quote_id, customer_id, status, commission_split,
          total_price, total_cost, total_profit, total_margin_pct, order_date, program_notes)
        VALUES (v_extra_order_number, NULL, v_quote.customer_id, 'confirmed',
          v_quote.commission_split, 0, 0, 0, 0, (now() AT TIME ZONE 'America/Chicago')::date,
          'Taken over booking ' || v_quote.quote_number || ' (booking order ' || v_order_number || ')')
        RETURNING id INTO v_extra_order_id;
      END IF;

      v_line_total := ROUND(v_extra_price * v_extra, 2);
      v_line_cost := ROUND(v_extra_cost * v_extra, 2);
      INSERT INTO order_items (order_id, product_id, product_name,
        price_per_unit, cost_per_unit, acres,
        total_units_needed, unit_size, total_price, profit, net_margin,
        quantity_delivered, quantity_remaining, sort_order, notes,
        cost_at_time_cents, quote_item_id)
      VALUES (v_extra_order_id, v_product_id, COALESCE(v_product_name, ''),
        v_extra_price, v_extra_cost, NULL,
        v_extra, v_unit_size, v_line_total, v_line_total - v_line_cost,
        CASE WHEN v_extra_price > 0
          THEN ROUND(((v_extra_price - v_extra_cost) / v_extra_price) * 100, 2)
          ELSE 0 END,
        0, v_extra, jsonb_array_length(v_extra_lines) + 1,
        'Taken over booking ' || v_quote.quote_number || ' at '
          || CASE v_extra_choice WHEN 'booked' THEN 'the booked' ELSE 'today''s' END || ' price',
        ROUND(v_extra_cost * 100)::bigint, NULL);
      v_extra_total_price := v_extra_total_price + v_line_total;
      v_extra_total_cost := v_extra_total_cost + v_line_cost;

      -- Stock as for any order: pre-book it and warn on a shortfall (never block). No booking
      -- hold to consume and no booking ledger row: these units were never booked. The booking
      -- part above already locked or created this inventory row.
      SELECT quantity_available - quantity_prebooked + COALESCE(quantity_on_order, 0)
        INTO v_extra_net
        FROM inventory
       WHERE product_id = v_product_id AND location = 'Main Warehouse'
       FOR UPDATE;
      IF COALESCE(v_extra_net, 0) < v_extra THEN
        v_shortfalls := array_append(v_shortfalls,
          COALESCE(v_product_name, 'Unknown product') || ': need ' || v_extra ||
          ' more over the booking, net position is ' || GREATEST(COALESCE(v_extra_net, 0), 0));
      END IF;
      UPDATE inventory SET quantity_prebooked = quantity_prebooked + v_extra, updated_at = now()
       WHERE product_id = v_product_id AND location = 'Main Warehouse';
      INSERT INTO inventory_transactions (product_id, transaction_type, quantity, to_location,
        order_id, performed_by, notes)
      VALUES (v_product_id, 'booked', v_extra, 'Main Warehouse',
        v_extra_order_id, v_actor, 'Pre-booked for order ' || v_extra_order_number ||
          ' (taken over booking ' || v_quote.quote_number || ')');

      v_extra_lines := v_extra_lines || jsonb_build_object(
        'product_id', v_product_id,
        'product_name', v_product_name,
        'quantity', v_extra,
        'price_per_unit', v_extra_price,
        'price_choice', v_extra_choice);
    END IF;
  END LOOP;

  IF v_line_count = 0 THEN
    RAISE EXCEPTION 'EMPTY_DRAW: no draw lines supplied';
  END IF;

  -- OVER-DRAW (20261029110000): close out the extra order like the booking order below.
  IF v_extra_order_id IS NOT NULL THEN
    v_extra_profit := v_extra_total_price - v_extra_total_cost;
    UPDATE orders SET total_price = v_extra_total_price, total_cost = v_extra_total_cost,
      total_profit = v_extra_profit,
      total_margin_pct = CASE WHEN v_extra_total_price > 0
        THEN ROUND((v_extra_profit / v_extra_total_price) * 100, 2) ELSE 0 END
    WHERE id = v_extra_order_id;
    PERFORM _insert_commissions_for_order(
      v_extra_order_id, v_quote.customer_id, v_extra_profit,
      v_quote.commission_split, (now() AT TIME ZONE 'America/Chicago')::date
    );
    INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_role, new_values, total_impact_cents, description)
    VALUES (
      'quote_converted', 'order', v_extra_order_id, v_actor_role,
      jsonb_build_object(
        'quote_id', p_quote_id,
        'quote_number', v_quote.quote_number,
        'order_number', v_extra_order_number,
        'booking_order_number', v_order_number,
        'customer_id', v_quote.customer_id,
        'total_price_dollars', v_extra_total_price,
        'booking_draw', false,
        'over_booking', true,
        'lines', v_extra_lines
      ),
      ROUND(v_extra_total_price * 100)::bigint,
      'Order ' || v_extra_order_number || ' for the amount taken over booking ' || v_quote.quote_number
    );
    INSERT INTO activity_feed (event_type, description, performed_by,
      related_entity_type, related_entity_id, customer_id)
    VALUES ('order_created',
      'Order ' || v_extra_order_number || ' created for the amount taken over booking ' || v_quote.quote_number,
      v_actor, 'order', v_extra_order_id, v_quote.customer_id);
  END IF;

  v_total_profit := v_total_price - v_total_cost;
  v_total_margin_pct := CASE WHEN v_total_price > 0 THEN ROUND((v_total_profit / v_total_price) * 100, 2) ELSE 0 END;
  UPDATE orders SET total_price = v_total_price, total_cost = v_total_cost,
    total_profit = v_total_profit, total_margin_pct = v_total_margin_pct
  WHERE id = v_order_id;

  PERFORM _insert_commissions_for_order(
    v_order_id, v_quote.customer_id, v_total_profit,
    v_quote.commission_split, (now() AT TIME ZONE 'America/Chicago')::date
  );

  -- Fully drawn? Then the booking closes as 'accepted' (enforcer-legal from
  -- sent/revised) and the hold-release trigger clears any leftover holds.
  -- LAYER2 NOTE: this stays on ORDER draws only (quote_product_draws) by design
  -- — job draws are reversible, so letting them flip status to 'accepted' would
  -- require un-accepting on job cancel (a quote-lifecycle change out of scope).
  SELECT COALESCE(bool_and(COALESCE(d.quantity_drawn, 0) >= b.booked), true) INTO v_fully_drawn
  FROM (
    SELECT product_id, SUM(COALESCE(total_units_needed, 0)) AS booked
    FROM quote_items WHERE quote_id = p_quote_id
    GROUP BY product_id
  ) b
  LEFT JOIN quote_product_draws d
    ON d.quote_id = p_quote_id AND d.product_id = b.product_id
  WHERE b.booked > 0;

  IF v_fully_drawn THEN
    UPDATE quotes SET status = 'accepted', updated_at = now() WHERE id = p_quote_id;
  ELSE
    UPDATE quotes SET updated_at = now() WHERE id = p_quote_id;
  END IF;

  INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_role, new_values, total_impact_cents, description)
  VALUES (
    'quote_converted', 'order', v_order_id, v_actor_role,
    jsonb_build_object(
      'quote_id', p_quote_id,
      'quote_number', v_quote.quote_number,
      'order_number', v_order_number,
      'customer_id', v_quote.customer_id,
      'customer_name', COALESCE(v_customer.farm_name, 'unknown'),
      'total_price_dollars', v_total_price,
      'booking_draw', true,
      'fully_drawn', v_fully_drawn,
      'lines', v_lines,
      'inventory_warnings', to_jsonb(v_shortfalls)
    ),
    ROUND(v_total_price * 100)::bigint,
    'Drew down quote ' || v_quote.quote_number || ' to order ' || v_order_number ||
      ' for ' || COALESCE(v_customer.farm_name, 'customer') ||
      CASE WHEN v_fully_drawn THEN ' (booking now fully drawn)' ELSE ' (partial draw — booking stays open)' END ||
      CASE WHEN array_length(v_shortfalls, 1) > 0
        THEN ' (inventory shortfalls: ' || array_to_string(v_shortfalls, '; ') || ')'
        ELSE '' END
  );

  INSERT INTO activity_feed (event_type, description, performed_by,
    related_entity_type, related_entity_id, customer_id)
  VALUES ('order_created',
    'Order ' || v_order_number || ' created from booking ' || v_quote.quote_number ||
    ' for ' || COALESCE(v_customer.farm_name, 'customer') ||
    CASE WHEN v_fully_drawn THEN ' — booking fully drawn' ELSE ' — partial draw' END,
    v_actor, 'order', v_order_id, v_quote.customer_id);

  v_result := jsonb_build_object(
    'success', true, 'status', 'created',
    'order_id', v_order_id, 'order_number', v_order_number,
    'warnings', to_jsonb(v_shortfalls),
    'fully_drawn', v_fully_drawn,
    'lines', v_lines)
    -- OVER-DRAW (20261029110000): present only when an extra order was written.
    || CASE WHEN v_extra_order_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
         'extra_order_id', v_extra_order_id,
         'extra_order_number', v_extra_order_number,
         'extra_lines', v_extra_lines) END;

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'draw_down_quote', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_quote_version(
  p_quote_id uuid,
  p_performed_by uuid,
  p_method text DEFAULT 'presented',
  p_idempotency_key text DEFAULT NULL,
  p_expected_row_version bigint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_moved text;
  v_actor uuid;
  v_actor_role text;
  v_quote_owner uuid;
  v_current_row_version bigint;
  v_post_row_version bigint;
  v_existing jsonb;
  v_result jsonb;
  v_version_id uuid;
  v_cache_rows integer;
  v_trust_rows integer;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  SELECT role INTO v_actor_role FROM public.profiles
  WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep');
  IF v_actor_role IS NULL THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;

  SELECT created_by INTO v_quote_owner FROM public.quotes
  WHERE id = p_quote_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quote not found: %', p_quote_id; END IF;
  IF v_actor_role <> 'admin' AND v_quote_owner IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'NOT_QUOTE_OWNER';
  END IF;
  IF p_expected_row_version IS NULL OR p_expected_row_version < 1 THEN
    RAISE EXCEPTION 'QUOTE_STALE_WRITE';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := public.check_idempotency(p_idempotency_key, 'create_quote_version');
  END IF;

  SELECT created_by, row_version INTO v_quote_owner, v_current_row_version
  FROM public.quotes WHERE id = p_quote_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quote not found: %', p_quote_id; END IF;
  -- The quote lock can wait: read the caller's access again, with the profile row held to commit.
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  SELECT role INTO v_actor_role FROM public.profiles
  WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep');
  IF v_actor_role IS NULL THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  IF v_actor_role <> 'admin' AND v_quote_owner IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'NOT_QUOTE_OWNER';
  END IF;

  IF v_existing IS NOT NULL THEN
    IF jsonb_typeof(v_existing) IS DISTINCT FROM 'object'
       OR v_existing->>'_quote_id' IS DISTINCT FROM p_quote_id::text
       OR v_existing->>'_actor_id' IS DISTINCT FROM v_actor::text
       OR v_existing->>'_method' IS DISTINCT FROM p_method
       OR COALESCE(v_existing->>'_expected_row_version', '') !~ '^[1-9][0-9]*$'
       OR (v_existing->>'_expected_row_version')::bigint IS DISTINCT FROM p_expected_row_version
       OR COALESCE(v_existing->>'_post_row_version', '') !~ '^[1-9][0-9]*$'
       OR (v_existing->>'_post_row_version')::bigint IS DISTINCT FROM v_current_row_version THEN
      RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_CONFLICT';
    END IF;
    v_version_id := NULLIF(v_existing->>'version_id', '')::uuid;
    IF v_version_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.quote_versions WHERE id = v_version_id AND quote_id = p_quote_id
    ) THEN RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_CONFLICT'; END IF;
    RETURN (v_existing - '_quote_id' - '_actor_id' - '_method'
      - '_expected_row_version' - '_post_row_version')
      || jsonb_build_object('status', 'duplicate', 'message', 'Already processed');
  END IF;

  IF v_current_row_version IS DISTINCT FROM p_expected_row_version THEN
    RAISE EXCEPTION 'QUOTE_STALE_WRITE';
  END IF;

  -- T1.2 (Mason, 2026-10-14): an expired quote is updated to today's prices before it is sent again,
  -- never re-sent at the old ones.
  v_moved := public._expired_quote_moved_price(p_quote_id);
  IF v_moved IS NOT NULL THEN
    RAISE EXCEPTION 'QUOTE_UPDATE_PRICES_REQUIRED: % Choose "Use today''s prices", save, then send the quote.', v_moved
      USING ERRCODE = 'P0001';
  END IF;

  v_result := public._create_quote_version_owner_impl(
    p_quote_id, p_performed_by, p_method, p_idempotency_key
  );
  v_version_id := NULLIF(v_result->>'version_id', '')::uuid;
  IF v_result->>'status' IS DISTINCT FROM 'created' OR v_version_id IS NULL THEN
    RAISE EXCEPTION 'QUOTE_VERSION_TRUST_MARK_FAILED';
  END IF;
  UPDATE public.quote_versions
     SET restore_trusted_at = clock_timestamp()
   WHERE id = v_version_id AND quote_id = p_quote_id AND restore_trusted_at IS NULL;
  GET DIAGNOSTICS v_trust_rows = ROW_COUNT;
  IF v_trust_rows <> 1 THEN RAISE EXCEPTION 'QUOTE_VERSION_TRUST_MARK_FAILED'; END IF;

  SELECT row_version INTO v_post_row_version FROM public.quotes WHERE id = p_quote_id;
  v_result := v_result || jsonb_build_object('row_version', v_post_row_version);
  IF p_idempotency_key IS NOT NULL THEN
    UPDATE public.idempotency_keys
    SET result = v_result || jsonb_build_object(
      '_quote_id', p_quote_id, '_actor_id', v_actor, '_method', p_method,
      '_expected_row_version', p_expected_row_version, '_post_row_version', v_post_row_version
    )
    WHERE idempotency_key = p_idempotency_key AND operation = 'create_quote_version';
    GET DIAGNOSTICS v_cache_rows = ROW_COUNT;
    IF v_cache_rows <> 1 THEN RAISE EXCEPTION 'IDEMPOTENCY_CACHE_WRITE_FAILED'; END IF;
  END IF;
  RETURN v_result;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.create_quote_version(uuid, uuid, text, text, bigint)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_quote_version(uuid, uuid, text, text, bigint)
  TO authenticated, service_role;

-- Round 11: the nightly expiry job, re-emitted from 20270308130000 with the two T1.2 round 11 skips and the alert.
CREATE OR REPLACE FUNCTION public.auto_expire_quotes(p_idempotency_key text DEFAULT NULL::text)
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
      -- #1959 (Mason 2026-11-17): a booking with a live spray job cannot expire; the
      -- booking live-job trigger would refuse it and fail the whole batch.
      AND NOT EXISTS (
        SELECT 1 FROM public.jobs j
        WHERE (j.quote_id = q.id
               OR j.quote_section_id IN (SELECT qs.id FROM public.quote_sections qs WHERE qs.quote_id = q.id))
          AND j.deleted_at IS NULL AND j.status <> 'cancelled'
      )
      -- T1.2 round 11 (Mason 2026-12-25: after expiry the Firm line keeps its price): a booking with such a line stays
      -- open with its holds, or that line could not be ordered from the next morning on.
      AND NOT EXISTS (SELECT 1 FROM public._quote_lines_keeping_price(q.id, q.expires_at))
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
    -- T1.2 round 11: the same for a pass set or sent as Firm while this run waited for the row.
    CONTINUE WHEN EXISTS (SELECT 1 FROM public._quote_lines_keeping_price(v_quote.id, v_quote.expires_at));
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
              WHEN EXISTS (
                SELECT 1 FROM public.jobs j
                WHERE (j.quote_id = q.id
                       OR j.quote_section_id IN (SELECT qs.id FROM public.quote_sections qs WHERE qs.quote_id = q.id))
                  AND j.deleted_at IS NULL AND j.status <> 'cancelled')
              THEN ') with a spray job made from it, so it stays open. Re-check it with the grower.'
              ELSE ') with a Firm line that keeps its price, so it stays open. Re-check it with the grower.'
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
      -- T1.2 round 11: and a booking kept open by a Firm line that keeps its price.
      OR (q.is_planned = false AND EXISTS (SELECT 1 FROM public._quote_lines_keeping_price(q.id, q.expires_at)))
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

REVOKE ALL ON FUNCTION public.auto_expire_quotes(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auto_expire_quotes(text) TO service_role;

DO $postflight$
BEGIN
  IF EXISTS (
    SELECT 1 FROM (SELECT to_regprocedure('public._draw_down_quote_below_cost_impl_20260810(uuid,jsonb,uuid,text)') AS oid) x
      LEFT JOIN pg_proc p ON p.oid = x.oid
     WHERE p.oid IS NULL
        OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = '_draw_down_quote_below_cost_impl_20260810') <> 1
        OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM '47587488f44faa63f8b9556ab82be6cd'
        OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
        OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
        OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                   FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1) IS DISTINCT FROM ARRAY['postgres']
  ) THEN
    RAISE EXCEPTION 'BOOKING_DRAW_AFTER_EXPIRY_POSTFLIGHT: _draw_down_quote_below_cost_impl_20260810 differs from its pinned body, owner, mode, search_path or grants';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (SELECT to_regprocedure('public.create_quote_version(uuid,uuid,text,text,bigint)') AS oid) x
      LEFT JOIN pg_proc p ON p.oid = x.oid
     WHERE p.oid IS NULL
        OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = 'create_quote_version') <> 1
        OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM '2d5cabfbc51ec2dbae8dffc05ef7fc20'
        OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
        OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
        OR pg_get_function_arguments(p.oid) IS DISTINCT FROM
           'p_quote_id uuid, p_performed_by uuid, p_method text DEFAULT ''presented''::text, p_idempotency_key text DEFAULT NULL::text, p_expected_row_version bigint DEFAULT NULL::bigint'
        OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                   FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1) IS DISTINCT FROM ARRAY['authenticated', 'postgres', 'service_role']
  ) THEN
    RAISE EXCEPTION 'BOOKING_DRAW_AFTER_EXPIRY_POSTFLIGHT: create_quote_version differs from its pinned body, owner, mode, search_path or grants';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (SELECT to_regprocedure('public.auto_expire_quotes(text)') AS oid) x
      LEFT JOIN pg_proc p ON p.oid = x.oid
     WHERE p.oid IS NULL
        OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = 'auto_expire_quotes') <> 1
        OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM 'e112cfe09298230ffc7bf49eb844e7f2'
        OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
        OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
        OR pg_get_function_arguments(p.oid) IS DISTINCT FROM 'p_idempotency_key text DEFAULT NULL::text'
        OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                   FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1) IS DISTINCT FROM ARRAY['postgres', 'service_role']
  ) THEN
    RAISE EXCEPTION 'BOOKING_DRAW_AFTER_EXPIRY_POSTFLIGHT: auto_expire_quotes differs from its pinned body, owner, mode, search_path or grants';
  END IF;
  -- The eight new functions: one of each, owned by postgres, search path pinned, mode and EXECUTE as written.
  IF EXISTS (
    SELECT 1 FROM (VALUES
        ('public._booking_draw_tiers(uuid)', '_booking_draw_tiers', false, ARRAY['postgres']),
        ('public._expired_quote_moved_price(uuid,boolean,public.quotes,jsonb,uuid)', '_expired_quote_moved_price', false, ARRAY['postgres']),
        ('public._quote_lines_keeping_price(uuid,date)', '_quote_lines_keeping_price', false, ARRAY['postgres']),
        ('public._expired_quote_raised_line(uuid,text,public.quotes,uuid)', '_expired_quote_raised_line', false, ARRAY['postgres']),
        ('public._orders_refuse_expired_quote_moved_price()', '_orders_refuse_expired_quote_moved_price', true, ARRAY['postgres']),
        ('public.get_booking_draw_lines(uuid)', 'get_booking_draw_lines', true, ARRAY['authenticated', 'postgres']),
        ('public._quote_versions_refuse_expired_moved_price()', '_quote_versions_refuse_expired_moved_price', true, ARRAY['postgres']),
        ('public._jobs_refuse_expired_quote_price()', '_jobs_refuse_expired_quote_price', true, ARRAY['postgres'])
      ) AS want(sig, name, definer, execs)
      LEFT JOIN pg_proc p ON p.oid = to_regprocedure(want.sig)
     WHERE p.oid IS NULL
        OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = want.name) <> 1
        OR p.proowner <> 'postgres'::regrole OR p.prosecdef IS DISTINCT FROM want.definer
        OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
        OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                   FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1) IS DISTINCT FROM want.execs
  )
     -- The eight bodies and the five triggers exactly as written here: the rollback script pins the same.
     OR md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public._booking_draw_tiers(uuid)')), chr(13), '')) IS DISTINCT FROM '8b52737e110b1ea0ab59a19e92fa3226' OR md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public._expired_quote_moved_price(uuid,boolean,public.quotes,jsonb,uuid)')), chr(13), '')) IS DISTINCT FROM '024df60d858cdb8b37a27ccaede46068' OR md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public._quote_lines_keeping_price(uuid,date)')), chr(13), '')) IS DISTINCT FROM 'e27223fe585abd1a49bd919327aca783' OR md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public._expired_quote_raised_line(uuid,text,public.quotes,uuid)')), chr(13), '')) IS DISTINCT FROM '50ae86806b69df2d723250b659acdf43' OR md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public._orders_refuse_expired_quote_moved_price()')), chr(13), '')) IS DISTINCT FROM 'f1674910018e877296766cb22660a582' OR md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.get_booking_draw_lines(uuid)')), chr(13), '')) IS DISTINCT FROM 'dd372840656b59b592cd97f1b307cf09' OR md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public._quote_versions_refuse_expired_moved_price()')), chr(13), '')) IS DISTINCT FROM '4be14ff4c5cf0626a1ba750af622f1ee' OR md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public._jobs_refuse_expired_quote_price()')), chr(13), '')) IS DISTINCT FROM '497b4c0b233109e90502e2f7c4422506'
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.orders'::regclass AND t.tgname = 'trg_orders_refuse_expired_quote_moved_price'
                    AND NOT t.tgisinternal AND t.tgenabled = 'O'
                    AND t.tgfoid = to_regprocedure('public._orders_refuse_expired_quote_moved_price()')
                    AND pg_get_triggerdef(t.oid) LIKE '%BEFORE INSERT OR UPDATE OF quote_id, booking_draw ON public.orders FOR EACH ROW WHEN ((new.quote_id IS NOT NULL)) EXECUTE FUNCTION %_orders_refuse_expired_quote_moved_price()') OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.quotes'::regclass AND t.tgname = 'trg_quotes_refuse_accept_expired_moved_price'
                    AND NOT t.tgisinternal AND t.tgenabled = 'O'
                    AND t.tgfoid = to_regprocedure('public._orders_refuse_expired_quote_moved_price()')
                    AND pg_get_triggerdef(t.oid) LIKE '%BEFORE UPDATE OF status ON public.quotes FOR EACH ROW WHEN (((old.status = ANY (ARRAY[''sent''::text, ''revised''::text])) AND (new.status = ''accepted''::text))) EXECUTE FUNCTION %_orders_refuse_expired_quote_moved_price()') OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.order_items'::regclass AND t.tgname = 'trg_order_items_refuse_expired_quote_moved_price'
                    AND NOT t.tgisinternal AND t.tgenabled = 'O'
                    AND t.tgfoid = to_regprocedure('public._orders_refuse_expired_quote_moved_price()')
                    AND pg_get_triggerdef(t.oid) LIKE '%BEFORE INSERT ON public.order_items FOR EACH ROW EXECUTE FUNCTION %_orders_refuse_expired_quote_moved_price()') OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.quote_versions'::regclass AND t.tgname = 'b_quote_versions_refuse_expired_moved_price'
                    AND NOT t.tgisinternal AND t.tgenabled = 'O'
                    AND t.tgfoid = to_regprocedure('public._quote_versions_refuse_expired_moved_price()')
                    AND pg_get_triggerdef(t.oid) LIKE '%BEFORE INSERT ON public.quote_versions FOR EACH ROW EXECUTE FUNCTION %_quote_versions_refuse_expired_moved_price()') OR NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.jobs'::regclass AND t.tgname = 'trg_jobs_refuse_expired_quote_price'
                    AND NOT t.tgisinternal AND t.tgenabled = 'O'
                    AND t.tgfoid = to_regprocedure('public._jobs_refuse_expired_quote_price()')
                    AND pg_get_triggerdef(t.oid) LIKE '%BEFORE INSERT ON public.jobs FOR EACH ROW WHEN (((new.quote_section_id IS NOT NULL) AND (new.quote_id IS NOT NULL))) EXECUTE FUNCTION %_jobs_refuse_expired_quote_price()') THEN
    RAISE EXCEPTION 'BOOKING_DRAW_AFTER_EXPIRY_POSTFLIGHT: the price check, the per-line read or a trigger is not as written';
  END IF;
  -- Rounds 13 and 14: the column grants after this file; what the screens write is still open.
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) AS who(role)
              WHERE has_column_privilege(who.role, 'public.orders', 'booking_draw', 'UPDATE')
                 OR has_column_privilege(who.role, 'public.orders', 'booking_draw', 'INSERT')
                 OR has_column_privilege(who.role, 'public.orders', 'quote_id', 'UPDATE')
                 OR has_column_privilege(who.role, 'public.orders', 'customer_id', 'UPDATE')
                 OR has_column_privilege(who.role, 'public.orders', 'id', 'UPDATE')
                 OR has_column_privilege(who.role, 'public.quotes', 'id', 'UPDATE'))
     OR NOT has_column_privilege('authenticated', 'public.quotes', 'header_notes', 'UPDATE')
     OR NOT has_column_privilege('authenticated', 'public.orders', 'quote_id', 'INSERT')
     OR NOT has_column_privilege('service_role', 'public.orders', 'booking_draw', 'INSERT')
     OR NOT has_column_privilege('authenticated', 'public.orders', 'is_planned', 'UPDATE')
     OR NOT has_column_privilege('authenticated', 'public.orders', 'deleted_at', 'UPDATE')
     OR NOT has_column_privilege('service_role', 'public.orders', 'booking_draw', 'UPDATE') THEN
    RAISE EXCEPTION 'BOOKING_DRAW_AFTER_EXPIRY_POSTFLIGHT: the column grants on orders or quotes are not as written';
  END IF;
END
$postflight$;
