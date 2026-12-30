-- ============================================================================
-- 20270502310000_price_mismatch_report
-- T1.4, the report: posted chemical-sale invoice lines billed at a price other than the customer's quoted price.
-- STATUS: NOT APPLIED. Main restamps at merge time.
-- ============================================================================
-- WHY (Mason, 25 Dec): "report only what was finally invoiced"; on split bills "compare only the order's customer".
--   So the invoice is the sale and is read live: nothing is logged, and un-posting or voiding takes a line off.
--
-- WHAT:
--   1. order_item_quote_prices: one row per order line with the quoted price (or the possible prices, 5 below), its quote, who set the price, and an id for
--      that pricing (new at every change of price, product, unit or quote line; a reason belongs to one pricing). Its own
--      table, not order_items columns, because Office reads order lines and may not read a quote's price (R44). No API
--      role can read or write it: the trigger below writes it, the two functions below read it. The quoted price must be
--      kept at the order save: at billing time the quote may have expired or been re-sent at another price.
--   2. Trigger zzzzz_keep_quote_price_20270502 (AFTER each row, so the unit is already the stock unit):
--        new line              the price _quote_price_for_line_20270502 answers now, or nothing; priced_by = the caller.
--        same price, product, unit and quote line (quantity, notes, delivery)   nothing changes.
--        price changed, typed line       looked up again; when no quote answers, or the lookup failed, the kept price stays. Two
--                              prices in the newest quote, or another unit, drop it.
--        price changed, line from a quote or booking   the kept price stays: it is the version the line was made from. When
--                              none is kept (saved before this file, or its lookup failed or found nothing), looked up as a new line.
--        product, unit or quote line changed   looked up again; when no quote answers, nothing is kept.
--        rush line whose price is still to come (pricing_pending)   nothing is kept; the save that sets its price counts as a
--                              new line, at $0 too.
--      Any change of price, product, unit or quote line makes the caller the line's priced_by, and sets reason_not_asked:
--      true when the caller is then neither an admin nor the order's own rep, or the price does not come from New Order or
--      order edit, the two screens that ask (Finalize Pricing, Quick Delivery, a draw, a converted quote, an import do not).
--      NEVER BLOCKS A SALE: a failed lookup or write is a WARNING. Its table locks are taken NOWAIT, so a migration's lock is
--      such a failure and not a wait.
--   3. set_price_mismatch_reasons(entries [{line_id, reason, charged_cents, quoted_cents, order_version?}], performed_by, key): the
--      optional reason for an ORDER line, written to financial_audit_log (admin reads only; kind quote_price_reason) with
--      the pricing it explains. The first reason for a pricing stays; nobody replaces it. It may come only from an admin or
--      the order's current rep, while the line is still at the price sent, its kept quoted price is the one the screen
--      showed, and the two differ; other entries count 0. The order must also still be as the save it was typed for left it:
--      at order_version when sent (order edit), else with no change since it was created that sets updated_at (New Order;
--      every line change does). READ COMMITTED only. Office is refused: the count would tell Office that a price is
--      off its quote. The report says "Not asked" for a line with reason_not_asked and no reason, and for every "can't
--      tell" line without one, else "No reason given".
--   4. get_price_mismatch_report(from, to, rep): invoice date in the range, rep = the invoice's. Who and reason: when the
--      invoice price differs from the order line's, save_invoice's own price_change record (20270416180000); otherwise
--      the order line's priced_by and its pricing's reason. The difference on the line is the invoice line's own amount less
--      the quoted price for its quantity, in whole cents. When that amount fits the order's price better than the line's unit
--      price (a partial delivery after a price change), the order's price is the one billed. Admin only: Office reads no quote (R44).
--   5. _quote_price_for_line_20270502, the lookup behind the screens' note and the trigger, gives a number only when the
--      customer can have had only one price. Otherwise it answers 'cant_tell' with every possible price (Mason, 29 Dec).
--      The quote screen saves a version before its email goes, and email_log names the quote, not the version, so a
--      failed, unanswered or other person's email leaves a doubt that no rule can settle afterwards.
--        certain    a version not made by Email to grower (Mark as presented), or one whose quote emails, from its save
--                   until the next version's, are all logged as sent by the person who saved it, with at least one.
--        possible   per open quote with the product: the price in its last certain version, in every version since, every
--                   price saved on the line since (and the one it replaced), and its price now. With no certain version, all its versions.
--        a number   every quote is certain at its latest version (the newest answers, as before), or all possible prices are
--                   the same and a certain version and every later one have it.
--      A line made from a quote reads only that quote. _quote_version_proof_20270502 (new) says how each version went out;
--      _quote_possible_prices_20270502 (new) makes the list. A version saved in an older copy format (no line ids, or the
--      customer at its top level) counts in the list by product; a quote with nothing in doubt and only such
--      copies still gives no answer until it is sent again.
--      The kept row then holds the list instead of a price, and the report lists the line with no quoted price or
--      difference, unless every possible price is the one on the bill. No reason is taken for such a line.
--
-- KNOWN LIMITS: orders saved before this file have no kept price and are not listed until a line is re-priced; the quoted
--   price is then the one in force at that re-price. email_log names the quote, not the version, so in rare cases an
--   email can still count for the wrong one, for example when one person saves two versions within the same seconds.
--   'sent' means the email service took it; nothing records a bounce today. The PDF is made in the browser, so nothing here
--   proves which prices were printed in it. A line saved in doubt keeps its list until its price, product or unit changes.
--   Any other change to the order between the save and its reason (a delivery, a new rep) drops the reason too; the screen says so.
--   A return after billing does not reduce the quantity. On a very small part delivery the whole cents can fit both the unit
--   price and the order's price: the unit price counts. When only the order was re-priced after the bill was drafted and the
--   delivery was then completed in full, the bill keeps its price; if that is off the quote, the line is listed without a person or reason. An invoice line with no order line, or for another product than
--   its order line, is not compared. If keeping the price fails (a WARNING), the line's earlier row, if any, stays until the
--   line is priced again. Deleting an order line waits like any delete with a foreign key while another session holds a
--   strong lock on the new table.
--
--   reason_not_asked says who could be asked, not what the screen did. When the quote lookup on New Order or order edit
--   failed or had not answered yet at the save, or the quote had changed since, nobody was asked, but the line still says
--   "No reason given". A "Not asked" line that an admin or the rep saves again at the same price
--   stays "Not asked".
--
-- NOT CHANGED: every other function, and every existing trigger, policy and grant. No rows change; nothing is backfilled.
--
-- caller-analysis: set_price_mismatch_reasons :: NEW; New Order and order edit, same change
-- caller-analysis: get_price_mismatch_report :: NEW; Reports > Operational > Price Mismatches, same change
-- caller-analysis: _quote_price_for_line_20270502 :: same arguments, one new answer ('cant_tell'); get_quote_price_for_line (New Order, order edit,
--   chemical-sale invoice) and the new trigger
--
-- APPLY: as ONE transaction. The foreign key and CREATE TRIGGER take a short lock on order_items (waits up to 5 seconds).
-- ROLLBACK: scripts/smoke/price-mismatch-report-reverse.sql. Proof: node scripts/smoke/prove-price-mismatch-report-real-schema.mjs.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION 'PRICE_MISMATCH_REPORT_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF to_regclass('public.order_item_quote_prices') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
                  AND proname IN ('_quote_version_proof_20270502', '_quote_possible_prices_20270502', '_keep_quote_price_20270502', 'set_price_mismatch_reasons', 'get_price_mismatch_report')) THEN
    RAISE EXCEPTION 'PRICE_MISMATCH_REPORT_PREFLIGHT: already applied, or a name is taken';
  END IF;
  IF to_regprocedure('public._quote_price_for_line_20270502(uuid,uuid,text,uuid)') IS NULL
     OR to_regprocedure('public._quote_units_same_20270502(text,text)') IS NULL
     OR to_regprocedure('public.check_idempotency_intent(text,text,uuid,text)') IS NULL
     OR to_regprocedure('public.save_idempotency(text,text,jsonb)') IS NULL
     OR to_regprocedure('public._bind_replay_receipt_20261015(text,text,text)') IS NULL
     OR to_regprocedure('public._replay_fingerprint_20261015(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'PRICE_MISMATCH_REPORT_PREFLIGHT: the quote price lookup (20270502230000) or the retry-key helpers are missing';
  END IF;
  -- Section 1 replaces the lookup whole: only over the version it was written from.
  IF (SELECT md5(replace(p.prosrc, E'\r', '')) FROM pg_proc p WHERE p.oid = 'public._quote_price_for_line_20270502(uuid,uuid,text,uuid)'::regprocedure)
     IS DISTINCT FROM 'e6f84a372014e6680a182589ad6c615d' THEN
    RAISE EXCEPTION 'PRICE_MISMATCH_REPORT_PREFLIGHT: the quote price lookup is not the version this file replaces';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. The quoted price: one number, or "can't tell" with every price the customer could have.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._quote_version_proof_20270502(p_quote_id uuid)
RETURNS TABLE (version_number integer, sent_at timestamptz, snapshot_data jsonb, words text)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $function$
  -- 'presented' and 'sent' are certain; the other words are not.
  SELECT v.version_number, v.sent_at, v.snapshot_data,
         CASE WHEN v.sent_method IS DISTINCT FROM 'emailed' THEN 'presented'
              WHEN m.all_sent THEN 'sent'
              WHEN m.last_status IN ('failed', 'bounced') THEN 'email_failed'
              WHEN m.last_sent AND m.any_failed THEN 'email_failed_then_sent'
              ELSE 'email_not_confirmed' END
    FROM public.quotes q
    JOIN public.quote_versions v ON v.quote_id = q.id
   CROSS JOIN LATERAL (
     -- Every quote email logged from this version's save until the next one's; "sent" only from the person who saved it.
     SELECT bool_and(e.own_sent) AS all_sent, bool_or(e.status IN ('failed', 'bounced')) AS any_failed,
            (array_agg(e.own_sent ORDER BY e.created_at DESC, e.id DESC))[1] AS last_sent,
            (array_agg(e.status ORDER BY e.created_at DESC, e.id DESC))[1] AS last_status
       FROM (SELECT l.id, l.created_at, l.status, COALESCE(l.status = 'sent' AND l.created_by = v.sent_by, false) AS own_sent
               FROM public.email_log l
              WHERE l.customer_id = (v.snapshot_data -> 'quote' ->> 'customer_id')::uuid AND l.email_type = 'quote'
                -- send-email's name for this quote's email; rows from before 20261110110000 have none and name its PDF.
                AND (l.send_lock_key = format('quote:quote:%s:%s', q.id, l.customer_id)
                     OR (l.send_lock_key IS NULL AND l.attachment_name = format('Quote-%s.pdf', q.quote_number)))
                AND l.created_at >= v.sent_at
                AND NOT EXISTS (SELECT 1 FROM public.quote_versions n
                                 WHERE n.quote_id = v.quote_id AND n.version_number > v.version_number AND n.sent_at <= l.created_at)) e) m
   WHERE q.id = p_quote_id;
$function$;
ALTER FUNCTION public._quote_version_proof_20270502(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._quote_version_proof_20270502(uuid) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

-- What the customer could have been quoted for this product: `possible_prices` when it is not certain ("can't tell"), else NULL
-- and the quotes the number may come from. `anchored`: the line was made from one of this customer's quotes (path a).
CREATE FUNCTION public._quote_possible_prices_20270502(p_customer_id uuid, p_product_id uuid, p_unit_size text, p_quote_item_id uuid)
RETURNS TABLE (anchored boolean, quote_ids uuid[], possible_prices jsonb)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $function$
  -- One number only when the customer can have had only one: when every quote read here was certainly sent at its latest
  -- version, or every price the customer could have is the same and a certain version carried it. In any other case every
  -- price it could be: per quote, its last certain version and every version since (all of them when none is certain), every
  -- price saved on the line since, and its price now.
  WITH product AS (
    SELECT COALESCE(public._quote_unit_text_20270502(p.inventory_unit), public._quote_unit_text_20270502(p.unit_size)) AS stock
      FROM public.products p WHERE p.id = p_product_id
  ), sale AS (
    SELECT COALESCE(public._quote_unit_text_20270502(p_unit_size), (SELECT stock FROM product)) AS unit
  ), anchor AS (
    -- Path a (Sol r1 MED :182, M-1): a quote line of one of THIS customer's quotes makes that quote the only baseline,
    -- whatever the line's live product: found as a live row, or in the quote's latest sent snapshot. The answer then
    -- comes only from that snapshot's line, so only for the product the line was sent as.
    SELECT oq.quote_id FROM public.quote_items oq JOIN public.quotes aq ON aq.id = oq.quote_id
     WHERE oq.id = p_quote_item_id AND aq.customer_id = p_customer_id
    UNION
    SELECT sq.id FROM public.quotes sq
     CROSS JOIN LATERAL (SELECT sv.snapshot_data FROM public.quote_versions sv WHERE sv.quote_id = sq.id
                          ORDER BY sv.version_number DESC LIMIT 1) sv
     CROSS JOIN LATERAL jsonb_array_elements(COALESCE(sv.snapshot_data -> 'sections', '[]'::jsonb)) ss(section)
     CROSS JOIN LATERAL jsonb_array_elements(COALESCE(ss.section -> 'items', '[]'::jsonb)) si(item)
     WHERE p_quote_item_id IS NOT NULL AND sq.customer_id = p_customer_id
       AND si.item ->> 'quote_item_id' = p_quote_item_id::text
  ), scope AS (
    -- This customer's quotes (not deleted) that can be a baseline, each at its latest sent version.
    SELECT q.id, q.updated_at, v.version_number
      FROM public.quotes q
     CROSS JOIN LATERAL (SELECT v.snapshot_data, v.version_number FROM public.quote_versions v
                          WHERE v.quote_id = q.id ORDER BY v.version_number DESC LIMIT 1) v
     WHERE q.customer_id = p_customer_id AND q.deleted_at IS NULL
       -- R63/R64: only a price THIS customer was sent (a quote moved to another customer and not re-sent is no baseline).
       -- A copy from before 20260316200000 names the customer at its top level.
       AND COALESCE(v.snapshot_data -> 'quote' ->> 'customer_id', v.snapshot_data ->> 'customer_id') = p_customer_id::text
       -- Read only what can be a baseline: the anchored quote (path a), else the open (sent/revised, unexpired) ones.
       AND (CASE WHEN EXISTS (SELECT 1 FROM anchor) THEN q.id IN (SELECT quote_id FROM anchor)
                 ELSE q.status IN ('sent', 'revised') AND q.expires_at >= (now() AT TIME ZONE 'America/Chicago')::date END)
  ), proof AS (
    -- Every version this customer was meant to get, from the quote's last certain one on (from the first when none is).
    SELECT x.* FROM (
      SELECT s.id AS quote_id, s.updated_at, s.version_number AS latest, v.version_number, v.sent_at, v.snapshot_data, v.words,
             v.words IN ('sent', 'presented') AS certain,
             max(v.version_number) FILTER (WHERE v.words IN ('sent', 'presented')) OVER (PARTITION BY s.id) AS last_certain
        FROM scope s CROSS JOIN LATERAL public._quote_version_proof_20270502(s.id) v
       WHERE COALESCE(v.snapshot_data -> 'quote' ->> 'customer_id', v.snapshot_data ->> 'customer_id') = p_customer_id::text) x
     WHERE x.version_number >= COALESCE(x.last_certain, 0)
  ), offered AS (
    -- Each price of the product (path a: of that quote line) in those versions. A copy from before 20261027040000 has no line
    -- ids: its lines count by product, on path a too, because nothing says which of them the line was.
    SELECT v.quote_id, v.version_number, round((i.item ->> 'price_per_unit')::numeric * 100)::bigint AS cents,
           COALESCE(public._quote_unit_text_20270502(i.item ->> 'price_unit'), public._quote_unit_text_20270502(i.item ->> 'unit_size'),
                    (SELECT stock FROM product)) AS unit,
           v.sent_at AS at, v.words, v.certain, NULLIF(i.item ->> 'quote_item_id', '') IS NOT NULL AS has_id
      FROM proof v
     CROSS JOIN LATERAL jsonb_array_elements(COALESCE(v.snapshot_data -> 'sections', '[]'::jsonb)) sec(section)
     CROSS JOIN LATERAL jsonb_array_elements(COALESCE(sec.section -> 'items', '[]'::jsonb)) i(item)
     WHERE i.item ->> 'product_id' = p_product_id::text
       AND NULLIF(i.item ->> 'price_per_unit', '') IS NOT NULL
       AND (NOT EXISTS (SELECT 1 FROM anchor) OR NULLIF(i.item ->> 'quote_item_id', '') IS NULL OR i.item ->> 'quote_item_id' = p_quote_item_id::text)
  ), quoted AS (
    -- The quotes that hold the product: `latest_certain`, and `always` = a certain version has it, so has every later one, and
    -- the latest has it with a line id, without which the lookup gives no number.
    SELECT v.quote_id, bool_or(v.version_number = v.latest AND v.certain) AS latest_certain,
           bool_or(v.certain) AND bool_and(EXISTS (SELECT 1 FROM offered o WHERE o.quote_id = v.quote_id AND o.version_number = v.version_number
                                                      AND (o.has_id OR v.version_number < v.latest))) AS always
      FROM proof v
     WHERE v.quote_id IN (SELECT o.quote_id FROM offered o)
     GROUP BY v.quote_id
  ), since AS (
    SELECT p.quote_id, min(p.sent_at) AS first_at, max(p.updated_at) AS updated_at FROM proof p GROUP BY p.quote_id
  ), possible AS (
    -- Each price once per quote: as certain when it is, else at its latest date. A price in another unit is another price.
    SELECT DISTINCT ON (y.quote_id, y.cents, y.other_unit) y.*
      FROM (SELECT x.*, CASE WHEN public._quote_units_same_20270502(x.unit, (SELECT unit FROM sale)) THEN NULL ELSE COALESCE(x.unit, '') END AS other_unit
              FROM (SELECT o.quote_id, o.cents, o.unit, o.at, o.words, CASE WHEN o.certain THEN 0 ELSE 1 END AS rank FROM offered o
                    UNION ALL
                    -- Saved on the line since, and what that replaced: a rewind can have put a price there that no version since has.
                    SELECT c.quote_id, k.cents, COALESCE(public._quote_unit_text_20270502(qi.price_unit),
                             public._quote_unit_text_20270502(qi.unit_size), (SELECT stock FROM product)), c.changed_at, 'saved_not_sent', k.rank
                      FROM since s JOIN public.quote_price_changes c ON c.quote_id = s.quote_id AND c.changed_at >= s.first_at
                     CROSS JOIN LATERAL (VALUES (c.new_price_cents, 1), (c.old_price_cents, 2)) k(cents, rank)
                      LEFT JOIN public.quote_items qi ON qi.id = c.quote_item_id AND qi.quote_id = c.quote_id
                     WHERE c.product_id = p_product_id AND (NOT EXISTS (SELECT 1 FROM anchor) OR c.quote_item_id = p_quote_item_id)
                    UNION ALL
                    -- The line's price now: a rewind changes it and records no price change.
                    SELECT qi.quote_id, round(qi.price_per_unit * 100)::bigint, COALESCE(public._quote_unit_text_20270502(qi.price_unit),
                             public._quote_unit_text_20270502(qi.unit_size), (SELECT stock FROM product)), s.updated_at, 'saved_not_sent', 2
                      FROM since s JOIN public.quote_items qi ON qi.quote_id = s.quote_id
                     WHERE qi.product_id = p_product_id AND (NOT EXISTS (SELECT 1 FROM anchor) OR qi.id = p_quote_item_id)) x
             WHERE x.quote_id IN (SELECT h.quote_id FROM quoted h)) y
     ORDER BY y.quote_id, y.cents, y.other_unit, y.rank, y.at DESC
  ), verdict AS (
    SELECT EXISTS (SELECT 1 FROM quoted h WHERE NOT h.latest_certain)
       AND NOT (EXISTS (SELECT 1 FROM quoted h WHERE h.always)
                AND (SELECT count(*) FROM (SELECT DISTINCT p.cents, p.other_unit FROM possible p) one) = 1) AS cant_tell
  )
  SELECT EXISTS (SELECT 1 FROM anchor), (SELECT array_agg(h.quote_id) FROM quoted h WHERE h.always),
         CASE WHEN (SELECT cant_tell FROM verdict) THEN
           (SELECT jsonb_agg(jsonb_build_object('quote_id', p.quote_id, 'quote_number', p.quote_number, 'price_cents', p.cents,
                     'unit_size', p.unit, 'same_unit', p.other_unit IS NULL, 'on_date', (p.at AT TIME ZONE 'America/Chicago')::date, 'words', p.words)
                     ORDER BY p.quote_from, p.quote_number, p.at, p.cents)
              FROM (SELECT x.*, q.quote_number, min(x.at) OVER (PARTITION BY x.quote_id) AS quote_from
                      FROM possible x JOIN public.quotes q ON q.id = x.quote_id) p) END;
$function$;
ALTER FUNCTION public._quote_possible_prices_20270502(uuid, uuid, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._quote_possible_prices_20270502(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

-- 20270502230000's text; which quotes to read and the 'cant_tell' answer now come from the function above. Owner and grants stay (no API role can execute it).
CREATE OR REPLACE FUNCTION public._quote_price_for_line_20270502(p_customer_id uuid, p_product_id uuid, p_unit_size text,
  p_quote_item_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  -- Every unit goes through _quote_unit_text_20270502 and every unit comparison through _quote_units_same_20270502;
  -- a blank unit is the product's stock unit (inventory_unit, else unit_size), as 20270121110000 fills order lines.
  -- R50/R59: every quote line read here is the one in the quote's latest sent version (quote_versions.snapshot_data),
  -- priced as the sent-price lock (_assert_quote_prices_as_sent, latest 20261101100000) prices it: the line's current
  -- price when the lock would accept it (equal to the sent price, or the latest quote_price_changes row since that send,
  -- not above the sent price unless the grower confirmed a raise to at least it), else the sent price.
  -- When it is not certain which price the customer got, there is no number: 'cant_tell' and every price it could be.
  WITH product AS (
    SELECT COALESCE(public._quote_unit_text_20270502(p.inventory_unit), public._quote_unit_text_20270502(p.unit_size)) AS stock
      FROM public.products p WHERE p.id = p_product_id
  ), sale AS (
    SELECT COALESCE(public._quote_unit_text_20270502(p_unit_size), (SELECT stock FROM product)) AS unit
  ), quoted AS (
    SELECT * FROM public._quote_possible_prices_20270502(p_customer_id, p_product_id, p_unit_size, p_quote_item_id)
  ), sent AS (
    -- Those quotes, each as its latest sent version's lines for this product.
    SELECT q.id AS quote_id, q.quote_number, q.status, q.expires_at, v.sent_at AS version_sent_at, q.created_at,
           (i.item ->> 'quote_item_id')::uuid AS id, COALESCE((i.item ->> 'sort_order')::integer, 0) AS sort_order,
           CASE WHEN v.restore_trusted_at IS NOT NULL
                 AND (v.snapshot_data -> 'quote' ->> 'customer_id') = q.customer_id::text
                 AND qi.product_id::text = i.item ->> 'product_id'
                 -- Sol r3 MED, Sol r1 MED :127: the live price only in the unit it was sent in, under the one unit rule.
                 AND public._quote_units_same_20270502(
                       COALESCE(public._quote_unit_text_20270502(qi.price_unit), public._quote_unit_text_20270502(qi.unit_size),
                                (SELECT stock FROM product)),
                       COALESCE(public._quote_unit_text_20270502(i.item ->> 'price_unit'),
                                public._quote_unit_text_20270502(i.item ->> 'unit_size'), (SELECT stock FROM product)))
                 AND ((i.item ->> 'price_per_unit')::numeric = qi.price_per_unit
                      OR (round(qi.price_per_unit * 100) = (
                            SELECT c.new_price_cents FROM public.quote_price_changes c
                             WHERE c.quote_id = q.id AND c.quote_item_id = qi.id AND c.product_id = qi.product_id
                               AND c.sent_version = v.version_number
                             ORDER BY c.id DESC LIMIT 1)
                          AND (round(qi.price_per_unit * 100) <= round((i.item ->> 'price_per_unit')::numeric * 100)
                               OR EXISTS (SELECT 1 FROM public.quote_price_changes c
                                           WHERE c.quote_id = q.id AND c.quote_item_id = qi.id AND c.product_id = qi.product_id
                                             AND c.sent_version = v.version_number AND c.grower_confirmed_by IS NOT NULL
                                             AND c.new_price_cents >= round(qi.price_per_unit * 100)))))
                THEN round(qi.price_per_unit * 100)::bigint
                ELSE round((i.item ->> 'price_per_unit')::numeric * 100)::bigint END AS cents,
           COALESCE(public._quote_unit_text_20270502(i.item ->> 'price_unit'), public._quote_unit_text_20270502(i.item ->> 'unit_size'),
                    (SELECT stock FROM product)) AS price_unit
      FROM public.quotes q
     CROSS JOIN LATERAL (SELECT v.snapshot_data, v.version_number, v.restore_trusted_at, v.sent_at FROM public.quote_versions v
                          WHERE v.quote_id = q.id ORDER BY v.version_number DESC LIMIT 1) v
     CROSS JOIN LATERAL jsonb_array_elements(COALESCE(v.snapshot_data -> 'sections', '[]'::jsonb)) sec(section)
     CROSS JOIN LATERAL jsonb_array_elements(COALESCE(sec.section -> 'items', '[]'::jsonb)) i(item)
      LEFT JOIN public.quote_items qi ON qi.id = (i.item ->> 'quote_item_id')::uuid AND qi.quote_id = q.id
     WHERE q.id = ANY ((SELECT quote_ids FROM quoted)::uuid[])
       AND i.item ->> 'product_id' = p_product_id::text
       AND NULLIF(i.item ->> 'quote_item_id', '') IS NOT NULL AND NULLIF(i.item ->> 'price_per_unit', '') IS NOT NULL
  ), judged AS (
    -- Deliberate: a price_unit label unlike the sale's unit ("$8.50/qt" sold per gal) is NOT comparable (T1.4 R3 #7).
    SELECT l.*, public._quote_units_same_20270502(l.price_unit, (SELECT unit FROM sale)) AS same_unit
      FROM sent l
  ), own AS (
    -- Path a: the anchored line as sent, or nothing. If hand-edited data puts its id in two quotes' sent copies, the later-sent wins (1b-1).
    SELECT j.* FROM judged j WHERE j.id = p_quote_item_id
  ), quote AS (
    -- Path b, Sol r1 MED :172: newest by the latest sent version's time, not the header's writable sent_at.
    SELECT j.quote_id AS id, j.quote_number
      FROM judged j
     WHERE j.status IN ('sent', 'revised')
       AND j.expires_at >= (now() AT TIME ZONE 'America/Chicago')::date
     ORDER BY j.version_sent_at DESC, j.created_at DESC, j.quote_id DESC
     LIMIT 1
  ), pick AS (
    SELECT l.*, (SELECT count(DISTINCT s.cents) FROM judged s WHERE s.quote_id = l.quote_id AND s.same_unit) AS same_unit_prices
      FROM judged l
     WHERE l.quote_id = (SELECT id FROM quote)
     ORDER BY l.same_unit DESC, l.sort_order DESC, l.id DESC
     LIMIT 1
  )
  -- unit_size in the answer is the unit the quoted price is per.
  SELECT CASE WHEN (SELECT possible_prices FROM quoted) IS NOT NULL THEN
    jsonb_build_object('quote_id', NULL, 'quote_number', NULL, 'quote_item_id', NULL, 'price_cents', NULL, 'unit_size', NULL,
      'comparable', false, 'not_comparable_reason', 'cant_tell', 'possible_prices', (SELECT possible_prices FROM quoted))
  WHEN (SELECT anchored FROM quoted) THEN
    (SELECT jsonb_build_object('quote_id', o.quote_id, 'quote_number', o.quote_number, 'quote_item_id', o.id,
              'price_cents', o.cents, 'unit_size', o.price_unit, 'comparable', o.same_unit,
              'not_comparable_reason', CASE WHEN o.same_unit THEN NULL ELSE 'different_unit' END)
       FROM own o ORDER BY o.version_sent_at DESC, o.quote_id DESC LIMIT 1)
  ELSE
    (SELECT jsonb_build_object(
           'quote_id', q.id,
           'quote_number', q.quote_number,
           'quote_item_id', p.id,
           'price_cents', p.cents,
           'unit_size', p.price_unit,
           'comparable', p.same_unit AND p.same_unit_prices = 1,
           'not_comparable_reason', CASE WHEN NOT p.same_unit THEN 'different_unit'
                                         WHEN p.same_unit_prices <> 1 THEN 'conflicting_prices' END)
       FROM quote q CROSS JOIN pick p)
  END;
$function$;

-- ---------------------------------------------------------------------------
-- 2. The kept quote price.
-- ---------------------------------------------------------------------------
CREATE TABLE public.order_item_quote_prices (
  order_item_id uuid PRIMARY KEY REFERENCES public.order_items(id) ON DELETE CASCADE,
  quoted_price_cents bigint,
  quoted_quote_id uuid,  -- no foreign key: it must never stop a quote from being removed
  possible_prices jsonb,
  priced_by uuid,
  pricing_id uuid NOT NULL DEFAULT gen_random_uuid(),
  reason_not_asked boolean NOT NULL DEFAULT false
);
COMMENT ON TABLE public.order_item_quote_prices IS
  'T1.4: the quoted price in force when an order line was priced. Written only by zzzzz_keep_quote_price_20270502; read through get_price_mismatch_report (admin). No row: a line not priced since the table exists.';
COMMENT ON COLUMN public.order_item_quote_prices.quoted_price_cents IS 'Whole cents, per the order line''s unit. NULL: no comparable quote, or possible_prices is set.';
COMMENT ON COLUMN public.order_item_quote_prices.possible_prices IS 'Set only when nobody can tell which price the customer got: every price it could be, with its quote, date and how it went out. quoted_price_cents is then NULL.';
COMMENT ON COLUMN public.order_item_quote_prices.priced_by IS 'Who last set the line''s price, product or unit.';
COMMENT ON COLUMN public.order_item_quote_prices.reason_not_asked IS 'True when nobody was asked why this pricing is off the quote: set by someone who was neither an admin nor the order''s own rep then, or anywhere but New Order and order edit. Not changed until the next pricing.';
COMMENT ON COLUMN public.order_item_quote_prices.pricing_id IS 'This pricing of the line: new at every change of price, product, unit or quote line. A reason names it.';
ALTER TABLE public.order_item_quote_prices OWNER TO postgres;
ALTER TABLE public.order_item_quote_prices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_item_quote_prices FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
-- No role is granted a read. The policy keeps it to an admin if a later file grants one.
CREATE POLICY order_item_quote_prices_select_admin ON public.order_item_quote_prices FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));

CREATE FUNCTION public._keep_quote_price_20270502()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_same_line boolean := false;
  v_quote jsonb;
  v_price bigint;
  v_quote_id uuid;
  v_possible jsonb;
  v_not_asked boolean;
BEGIN
  -- A rush line has no price yet: Finalize Pricing sets it, and that counts as a new line.
  IF NEW.pricing_pending THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' THEN
    v_same_line := NOT COALESCE(OLD.pricing_pending, false) AND NEW.product_id = OLD.product_id AND NEW.quote_item_id IS NOT DISTINCT FROM OLD.quote_item_id;
    IF v_same_line AND NEW.unit_size IS DISTINCT FROM OLD.unit_size THEN
      BEGIN
        LOCK TABLE public.unit_conversions IN ACCESS SHARE MODE NOWAIT;
        v_same_line := public._quote_units_same_20270502(NEW.unit_size, OLD.unit_size);
      EXCEPTION WHEN OTHERS THEN
        v_same_line := false;  -- cannot tell: a changed line, so no quoted price of the other unit stays
        RAISE WARNING 'QUOTE_PRICE_NOT_KEPT: order line %: %', NEW.id, SQLERRM;
      END;
    END IF;
    IF v_same_line AND NEW.price_per_unit IS NOT DISTINCT FROM OLD.price_per_unit THEN RETURN NULL; END IF;
  END IF;
  BEGIN
    -- ponytail: one lookup per new or re-priced line; a set-based statement trigger if very long orders get slow.
    LOCK TABLE public.quotes, public.quote_items, public.quote_versions, public.quote_price_changes, public.products,
      public.unit_conversions, public.email_log, public.order_item_quote_prices IN ACCESS SHARE MODE NOWAIT;
    -- A re-priced line made from a quote or booking keeps the version it was made from: no lookup, unless none is kept yet.
    IF NOT v_same_line OR NEW.quote_item_id IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.order_item_quote_prices k WHERE k.order_item_id = NEW.id AND k.quoted_price_cents IS NOT NULL) THEN
      SELECT public._quote_price_for_line_20270502(o.customer_id, NEW.product_id, NEW.unit_size, NEW.quote_item_id)
        INTO v_quote FROM public.orders o WHERE o.id = NEW.order_id;
      IF (v_quote ->> 'comparable')::boolean THEN
        v_price := (v_quote ->> 'price_cents')::bigint;
        v_quote_id := (v_quote ->> 'quote_id')::uuid;
      END IF;
      v_possible := v_quote -> 'possible_prices';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_quote := NULL;
    v_price := NULL;
    v_quote_id := NULL;
    v_possible := NULL;
    RAISE WARNING 'QUOTE_PRICE_NOT_KEPT: order line %: %', NEW.id, SQLERRM;
  END;
  BEGIN
    LOCK TABLE public.order_item_quote_prices IN ROW EXCLUSIVE MODE NOWAIT;
    LOCK TABLE public.profiles, public.orders IN ACCESS SHARE MODE NOWAIT;
    -- Only New Order and order edit ask for a reason, and only an admin or the order's own rep (Taha, 30 Dec). Both name
    -- their operation before they write a line (_begin_below_cost_money_write); every other path asks nobody.
    v_not_asked := COALESCE(current_setting('app.crx_below_cost_operation', true), '') NOT IN ('create_direct_order', 'update_order_items') OR NOT EXISTS (
      SELECT 1 FROM public.profiles pr
       WHERE pr.id = auth.uid() AND (pr.role = 'admin' OR (pr.role = 'sales_rep'
         AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = NEW.order_id AND o.salesman_id = pr.id))));
    INSERT INTO public.order_item_quote_prices AS k (order_item_id, quoted_price_cents, quoted_quote_id, possible_prices, priced_by, reason_not_asked)
    VALUES (NEW.id, v_price, v_quote_id, v_possible, auth.uid(), v_not_asked)
    -- The same line keeps what it has when no quote answers or the lookup failed; any answer ("can't tell", two prices or
    -- another unit too) replaces it, and so does a changed line.
    ON CONFLICT (order_item_id) DO UPDATE SET priced_by = EXCLUDED.priced_by, pricing_id = EXCLUDED.pricing_id,
      reason_not_asked = EXCLUDED.reason_not_asked,
      (quoted_price_cents, quoted_quote_id, possible_prices) = (
        SELECT CASE WHEN x.stays THEN k.quoted_price_cents ELSE EXCLUDED.quoted_price_cents END,
               CASE WHEN x.stays THEN k.quoted_quote_id ELSE EXCLUDED.quoted_quote_id END,
               CASE WHEN x.stays THEN k.possible_prices ELSE EXCLUDED.possible_prices END
          FROM (SELECT v_same_line AND v_quote IS NULL AS stays) x);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'QUOTE_PRICE_NOT_KEPT: order line %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
ALTER FUNCTION public._keep_quote_price_20270502() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._keep_quote_price_20270502() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER zzzzz_keep_quote_price_20270502 AFTER INSERT OR UPDATE ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public._keep_quote_price_20270502();

-- ---------------------------------------------------------------------------
-- 3. The order line's reason.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.set_price_mismatch_reasons(p_entries jsonb, p_performed_by uuid DEFAULT NULL, p_idempotency_key text DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_role text;
  v_fp text;
  v_replay jsonb;
  v_count integer;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: set_price_mismatch_reasons requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The lock below lets one caller at a time see whether a first reason exists; an older snapshot could miss it.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PRICE_MISMATCH_REASONS_READ_COMMITTED_REQUIRED: reasons are saved only in READ COMMITTED transactions' USING ERRCODE = '55000';
  END IF;
  -- A visible character is needed: spaces of every kind and zero-width marks do not count.
  IF jsonb_typeof(p_entries) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'PRICE_MISMATCH_REASONS_INVALID: send a list of {line_id, reason, charged_cents, quoted_cents}' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_entries) > 500 OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_entries) e
        WHERE jsonb_typeof(e) <> 'object'
           OR COALESCE(e ->> 'line_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           OR jsonb_typeof(e -> 'charged_cents') IS DISTINCT FROM 'number' OR (e ->> 'charged_cents') !~ '^[0-9]{1,18}$'
           OR jsonb_typeof(e -> 'quoted_cents') IS DISTINCT FROM 'number' OR (e ->> 'quoted_cents') !~ '^[0-9]{1,18}$'
           OR (e ? 'order_version' AND (jsonb_typeof(e -> 'order_version') <> 'number' OR (e ->> 'order_version') !~ '^[1-9][0-9]{0,17}$'))
           OR jsonb_typeof(e -> 'reason') IS DISTINCT FROM 'string' OR length(btrim(e ->> 'reason')) > 500
           OR (e ->> 'reason') !~ '[^[:space:]\u00a0\u00ad\u034f\u180e\u200b-\u200f\u2060-\u2064\u3164\ufeff]') THEN
    RAISE EXCEPTION 'PRICE_MISMATCH_REASONS_INVALID: up to 500 entries {line_id, reason, charged_cents, quoted_cents}, each reason 1-500 characters, order_version a whole number if sent'
      USING ERRCODE = '22023';
  END IF;

  v_fp := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'entries', p_entries));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'set_price_mismatch_reasons', v_actor, v_fp);
  -- FOR SHARE holds the caller's role until the reasons are saved, so nobody is deactivated or moved in between. Locks here:
  -- the key, the profile, this function's own, then the orders; as in create_direct_order, the profile comes before an order.
  SELECT role INTO v_role FROM public.profiles WHERE id = v_actor AND is_active AND role IN ('admin', 'sales_rep') FOR SHARE;
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: only an active admin or sales rep can give a reason' USING ERRCODE = '42501';
  END IF;
  IF v_replay IS NOT NULL THEN RETURN (v_replay -> 'result' ->> 'updated')::integer; END IF;

  -- One at a time, so two people cannot both give the first reason. Only this function waits here, never a sale.
  -- ponytail: one lock for all reasons; per line if they ever queue.
  PERFORM pg_advisory_xact_lock(hashtextextended('set_price_mismatch_reasons', 0));
  -- Holds each order's version, rep and prices as read below. A save of the same order waits for this short
  -- call; a delivery action that takes the order NOWAIT asks to try again instead.
  PERFORM 1 FROM public.orders o
   WHERE o.id IN (SELECT oi.order_id FROM public.order_items oi JOIN jsonb_array_elements(p_entries) e ON oi.id = (e ->> 'line_id')::uuid)
   ORDER BY o.id FOR SHARE;
  INSERT INTO public.financial_audit_log (operation_type, entity_type, entity_id, actor_user_id, actor_role, new_values, description)
  SELECT 'order_updated', 'order', oi.order_id, v_actor, v_role,
         jsonb_build_object('kind', 'quote_price_reason', 'order_item_id', oi.id, 'pricing_id', k.pricing_id, 'charged_cents', t.charged,
           'quoted_price_cents', k.quoted_price_cents, 'reason', t.reason),
         format('Price off the quote on %s. Reason: %s', oi.product_name, t.reason)
    FROM (SELECT DISTINCT ON ((e ->> 'line_id')::uuid) (e ->> 'line_id')::uuid AS line_id, btrim(e ->> 'reason') AS reason,
                 (e ->> 'charged_cents')::bigint AS charged, (e ->> 'quoted_cents')::bigint AS quoted, (e ->> 'order_version')::bigint AS order_version
            FROM jsonb_array_elements(p_entries) e) t
    JOIN public.order_items oi ON oi.id = t.line_id
    JOIN public.orders o ON o.id = oi.order_id
    JOIN public.order_item_quote_prices k ON k.order_item_id = oi.id
   WHERE (v_role = 'admin' OR o.salesman_id = v_actor)  -- only an admin or the order's own rep (Taha, 30 Dec)
     -- Only for the pricing it was typed for: the order is still as that save left it. Order edit sends the version its save
     -- answered; New Order's save answers none, so there the order's updated_at may not have moved since it was created
     -- (every change to a line moves it: after_order_items_change).
     AND CASE WHEN t.order_version IS NULL THEN o.updated_at = o.created_at ELSE o.row_version = t.order_version END
     AND round(oi.price_per_unit * 100)::bigint = t.charged AND k.quoted_price_cents = t.quoted AND t.quoted <> t.charged
     AND NOT EXISTS (SELECT 1 FROM public.financial_audit_log a
                      WHERE a.entity_type = 'order' AND a.entity_id = o.id AND a.new_values ->> 'kind' = 'quote_price_reason'
                        AND a.new_values ->> 'pricing_id' = k.pricing_id::text);
  GET DIAGNOSTICS v_count = ROW_COUNT;

  PERFORM public.save_idempotency(p_idempotency_key, 'set_price_mismatch_reasons', jsonb_build_object('updated', v_count));
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'set_price_mismatch_reasons', v_fp);
  RETURN v_count;
END;
$function$;
ALTER FUNCTION public.set_price_mismatch_reasons(jsonb, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_price_mismatch_reasons(jsonb, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_price_mismatch_reasons(jsonb, uuid, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 4. The report (and its CSV).
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.get_price_mismatch_report(p_from date, p_to date, p_rep_id uuid DEFAULT NULL)
RETURNS TABLE (
  line_id uuid, invoice_id uuid, invoice_number text, invoice_date date, customer_id uuid, customer_name text,
  product_id uuid, product_name text, quote_id uuid, quote_number text, quote_price_cents bigint, charged_price_cents bigint,
  difference_cents bigint, quantity numeric, line_difference_cents bigint, unit_size text,
  sales_rep_id uuid, sales_rep_name text, actor_user_id uuid, actor_name text, reason text, possible_prices jsonb,
  reason_not_asked boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = v_actor AND pr.is_active AND pr.role = 'admin') THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: only an active admin can read the price mismatch report' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
    RAISE EXCEPTION 'PRICE_MISMATCH_REPORT_DATES: give a from date on or before the to date' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT ii.id, i.id, i.invoice_number::text, i.invoice_date, i.customer_id, c.farm_name::text,
         ii.product_id, p.product_name::text, k.quoted_quote_id, q.quote_number::text, k.quoted_price_cents, billed.price_cents,
         billed.price_cents - k.quoted_price_cents, ii.quantity,
         ii.extended_cents - round(k.quoted_price_cents * ii.quantity)::bigint, ii.unit_size::text,
         i.salesman_id, rep.full_name::text, who.id, who.full_name::text, why.reason, k.possible_prices,
         k.reason_not_asked AND NOT set_at.on_invoice
    FROM public.invoices i
    JOIN public.invoice_items ii ON ii.invoice_id = i.id
    JOIN public.order_items oi ON oi.id = ii.order_item_id AND oi.product_id = ii.product_id
    JOIN public.order_item_quote_prices k ON k.order_item_id = oi.id
    -- Split bills: only the order's customer is compared (Mason).
    JOIN public.orders o ON o.id = oi.order_id AND o.customer_id = i.customer_id
    LEFT JOIN public.customers c ON c.id = i.customer_id
    LEFT JOIN public.products p ON p.id = ii.product_id
    LEFT JOIN public.quotes q ON q.id = k.quoted_quote_id
    LEFT JOIN public.profiles rep ON rep.id = i.salesman_id
    -- The price billed: the line's unit price, or the order's price when the amount isn't the unit price's own whole cents and
    -- fits the order's price better. A partial delivery
    -- takes the amount from the order line but leaves the draft's unit price as it was, also when either was changed since.
    -- Not the amount per unit: a split bill rounds its share's units and cents apart.
    CROSS JOIN LATERAL (SELECT CASE WHEN ii.extended_cents <> round(ii.unit_price_cents * ii.quantity)
                                     AND ABS(ii.extended_cents - oi.price_per_unit * 100 * ii.quantity) < ABS(ii.extended_cents - ii.unit_price_cents * ii.quantity)
                                    THEN round(oi.price_per_unit * 100)::bigint ELSE ii.unit_price_cents END AS price_cents) billed
    CROSS JOIN LATERAL (SELECT billed.price_cents <> round(oi.price_per_unit * 100)::bigint AS on_invoice) set_at
    LEFT JOIN LATERAL (
      SELECT a.actor_user_id, a.new_values ->> 'reason' AS reason
        FROM public.financial_audit_log a
       WHERE a.entity_type = CASE WHEN set_at.on_invoice THEN 'invoice' ELSE 'order' END  -- idx_financial_audit_entity
         AND a.entity_id = CASE WHEN set_at.on_invoice THEN i.id ELSE o.id END
         AND CASE WHEN set_at.on_invoice
               -- save_invoice names the line in old_values and the new price in new_values.
               THEN a.new_values ->> 'kind' = 'price_change'
                AND a.old_values ->> 'invoice_item_id' = ii.id::text AND a.new_values ->> 'unit_price_cents' = billed.price_cents::text
               ELSE a.new_values ->> 'kind' = 'quote_price_reason'
                AND a.new_values ->> 'pricing_id' = k.pricing_id::text AND a.new_values ->> 'charged_cents' = billed.price_cents::text END
       ORDER BY a.created_at DESC, a.id DESC LIMIT 1) why ON true
    LEFT JOIN public.profiles who ON who.id = CASE WHEN set_at.on_invoice THEN why.actor_user_id ELSE k.priced_by END
   WHERE i.invoice_type = 'chemical_sale' AND i.status IN ('posted', 'paid', 'overdue') AND i.deleted_at IS NULL
     AND i.invoice_date BETWEEN p_from AND p_to
     AND (p_rep_id IS NULL OR i.salesman_id = p_rep_id)
     AND ii.charge_type IS NULL AND NOT COALESCE(ii.is_application_fee, false) AND ii.return_credit_source_item_id IS NULL
     AND ii.quantity <> 0  -- a line that bills nothing
     -- "Can't tell" is listed too, unless every price the customer could have is the one billed.
     AND CASE WHEN k.possible_prices IS NULL THEN billed.price_cents <> k.quoted_price_cents
              ELSE EXISTS (SELECT 1 FROM jsonb_array_elements(k.possible_prices) e
                            WHERE NOT (e ->> 'same_unit')::boolean OR (e ->> 'price_cents')::bigint <> billed.price_cents) END
   ORDER BY i.invoice_date DESC, i.invoice_number DESC, ii.sort_order, ii.id;
END;
$function$;
ALTER FUNCTION public.get_price_mismatch_report(date, date, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_price_mismatch_report(date, date, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_price_mismatch_report(date, date, uuid) TO authenticated;
