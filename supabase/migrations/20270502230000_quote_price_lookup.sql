-- ============================================================================
-- 20270502230000_quote_price_lookup
-- T1.4 option 2, database part: the read-only lookup behind the on-screen "Quoted $X on Q-..." note.
-- STATUS: NOT APPLIED. Main restamps at merge time.
-- ============================================================================
-- WHY (Mason, December close plan T1.4, 20 Dec "CRX should flag it"): a line priced differently from the quote the
--   customer was sent shows an amber note with "Use $X". Advisory only: nothing is recorded, nothing blocks a save.
--   The log, its trigger, the reasons and the report do NOT ship here (Sol r4: they need Mason's rules for an
--   invoiced line and a split-bill payer; kept on taha/t1-4-price-mismatch for after the release).
--
-- WHAT (four functions, read-only; the lookup and its gate grew out of the never-applied 20270502210000 at 1a766b533):
--   1. _quote_unit_text_20270502(text): THE unit normalisation, the only one the lookup uses. Every whitespace
--      character (ASCII, no-break, ideographic, the U+2000 spaces, zero-width and BOM) becomes one space and the ends
--      are trimmed; a unit that is then empty is NULL (blank). Case is kept for display.
--   2. _quote_units_same_20270502(a, b): two units are the same when both are non-blank after (1) and equal ignoring
--      case, or _unit_matches_stock_unit says so (e.g. Unit and Ea). A blank unit never matches anything here: each
--      caller first replaces a blank unit with the product's stock unit (also through (1)).
--   3. _quote_price_for_line_20270502(customer, product, unit_size text, quote_item_id uuid DEFAULT NULL): the helper.
--      a. A quote line of one of THIS customer's quotes (any status or expiry), found as a live row or in that quote's
--         latest sent snapshot, whatever its live product (M-1): that quote is the only baseline (R36: a line made
--         from a quote line compares to it; convert marks its quote 'accepted'). The answer is that line as sent when
--         it was sent as the product asked, else NULL (the quote is deleted, never sent, last sent to another
--         customer, its snapshot does not carry that line id, e.g. frozen before 20261027, or carries it as another
--         product). Never another quote of the customer.
--      b. No quote line, an unknown one, or one of another customer's quote (ignored, never an error):
--         the newest presented quote of this customer for this product (status sent or revised, expires_at on or
--         after today in Chicago, not deleted), newest by its latest sent version's sent_at (quote_versions, which no
--         client can update; not the header's writable quotes.sent_at), then created_at, then id. So a customer id
--         that is not the quote line's customer, sent with that quote line (a split-bill payer), answers from that
--         customer's own newest open quote, or NULL; never from the other customer's line (R71: the screens never ask
--         in that shape).
--      Both paths read the price and unit the customer was SENT: the quote's latest quote_versions snapshot (R50),
--      priced as the sent-price lock (_assert_quote_prices_as_sent) prices it: the line's current price when the lock
--      would accept it (a lower price, or a raise the grower confirmed, recorded in quote_price_changes since that
--      send) and the live line's unit is the snapshot line's unit under (2), else the snapshot's price (R59, Sol r3).
--      Only a price THIS customer was sent: the snapshot's customer must be the customer asked for (R63/R64).
--      Returns NULL or {quote_id, quote_number, quote_item_id, price_cents, unit_size, comparable,
--      not_comparable_reason}. unit_size is the unit the quoted price is per (price_unit, else unit_size, else the
--      product's stock unit, each through (1)). The sale's unit is p_unit_size through (1), else the stock unit.
--      comparable is true when (2) says the two are the same and, on path b, the quote's same-unit lines for the
--      product carry one price. not_comparable_reason: NULL when comparable, else 'different_unit' (the units differ)
--      or 'conflicting_prices' (path b only: same unit, more than one price). price_cents = round(price_per_unit * 100).
--   4. get_quote_price_for_line(same arguments): the screens' call. Active admin or sales rep only (Office reads no
--      quote: Taha 10 Dec, R44); AUTH_REQUIRED signed out, NOT_AUTHORIZED (42501) otherwise.
--
-- KNOWN LIMITS (the note is advisory; nothing is saved or blocked by it):
--   - A quote version is frozen and marked sent before its email goes out, so a version whose email then failed is
--     still the compare price (Sol r4 MED): email_log has no quote or version column (only the send-email function's
--     send_lock_key text names the quote, since 20261110), and a "Mark as presented" version has no email at all.
--   - The note shows the last answer. "Use $X" asks again before it applies (R74), but a quote revised between that
--     check and the save is not caught: nothing on the server checks a saved price against the quote.
--
-- NOT CHANGED: every existing function, table, column, policy and grant. No rows change.
-- INDEXES: the existing idx_quotes_customer and idx_qversions_quote; nothing added.
--
-- caller-analysis: get_quote_price_for_line :: NEW; called by New Order, Order Detail (Edit Order) and Invoice Detail
--   (chemical-sale invoice), all through fetchQuotePriceForLine in src/lib/quotePriceScreens.ts.
--
-- GRANTS: get_quote_price_for_line EXECUTE to authenticated only; the three helpers to no role but their owner. Every
--   other grantee, including any role that default privileges give new functions to, loses EXECUTE on all four.
-- APPLY: as ONE transaction (the migration runner, or psql -1 with ON_ERROR_STOP). Takes no table lock beyond the catalog.
-- ROLLBACK: scripts/smoke/quote-price-lookup-reverse.sql (one transaction) drops the four functions.
--   Proof: node scripts/smoke/prove-quote-price-lookup-real-schema.mjs.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE quote_price_lookup_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.quote_price_lookup_tx') IS NULL THEN
    RAISE EXCEPTION 'QUOTE_PRICE_LOOKUP_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.quote_price_lookup_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'QUOTE_PRICE_LOOKUP_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
              AND proname IN ('get_quote_price_for_line', '_quote_price_for_line_20270502', '_quote_unit_text_20270502',
                              '_quote_units_same_20270502')) THEN
    RAISE EXCEPTION 'QUOTE_PRICE_LOOKUP_PREFLIGHT: already applied, or a name is taken';
  END IF;
  -- The columns the lookup reads, with the types it converts from.
  IF (SELECT count(*) FROM pg_attribute a
       WHERE NOT a.attisdropped AND (a.attrelid::regclass::text, a.attname, format_type(a.atttypid, a.atttypmod)) IN (
         ('quotes', 'status', 'text'), ('quotes', 'expires_at', 'date'), ('quotes', 'deleted_at', 'timestamp with time zone'),
         ('quotes', 'sent_at', 'timestamp with time zone'), ('quotes', 'customer_id', 'uuid'), ('quotes', 'quote_number', 'text'),
         ('quote_items', 'price_per_unit', 'numeric'), ('quote_items', 'unit_size', 'text'), ('quote_items', 'product_id', 'uuid'),
         ('quote_items', 'price_unit', 'text'), ('quote_items', 'quote_id', 'uuid'),
         ('products', 'unit_size', 'text'), ('products', 'inventory_unit', 'text'),
         ('quote_versions', 'quote_id', 'uuid'), ('quote_versions', 'version_number', 'integer'),
         ('quote_versions', 'snapshot_data', 'jsonb'), ('quote_versions', 'restore_trusted_at', 'timestamp with time zone'),
         ('quote_price_changes', 'quote_id', 'uuid'), ('quote_price_changes', 'quote_item_id', 'uuid'),
         ('quote_price_changes', 'product_id', 'uuid'), ('quote_price_changes', 'new_price_cents', 'bigint'),
         ('quote_price_changes', 'sent_version', 'integer'), ('quote_price_changes', 'grower_confirmed_by', 'uuid'),
         ('quote_price_changes', 'id', 'bigint'), ('quotes', 'created_at', 'timestamp with time zone'),
         ('profiles', 'id', 'uuid'), ('profiles', 'is_active', 'boolean'), ('profiles', 'role', 'text'),
         ('quote_versions', 'sent_at', 'timestamp with time zone'))) <> 29 THEN
    RAISE EXCEPTION 'QUOTE_PRICE_LOOKUP_PREFLIGHT: a quote, product, quote-version or profile column is missing or changed type';
  END IF;
  IF to_regprocedure('public._unit_matches_stock_unit(text,text)') IS NULL THEN
    RAISE EXCEPTION 'QUOTE_PRICE_LOOKUP_PREFLIGHT: the stock-unit rule _unit_matches_stock_unit is missing';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- The one unit rule (Sol r1 MED :118, :127).
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._quote_unit_text_20270502(p_unit text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $function$
  SELECT NULLIF(btrim(regexp_replace(COALESCE(p_unit, ''),
    '[\s\u0085\u00a0\u1680\u180e\u2000-\u200d\u2028\u2029\u202f\u205f\u2060\u3000\ufeff]+', ' ', 'g'), ' '), '');
$function$;
ALTER FUNCTION public._quote_unit_text_20270502(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._quote_unit_text_20270502(text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._quote_units_same_20270502(p_a text, p_b text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $function$
  SELECT k.a IS NOT NULL AND k.b IS NOT NULL AND (lower(k.a) = lower(k.b) OR public._unit_matches_stock_unit(k.a, k.b))
    FROM (SELECT public._quote_unit_text_20270502(p_a) AS a, public._quote_unit_text_20270502(p_b) AS b) k;
$function$;
ALTER FUNCTION public._quote_units_same_20270502(text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._quote_units_same_20270502(text, text) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The lookup. One read: the customer's quotes (idx_quotes_customer) and their versions (idx_qversions_quote).
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._quote_price_for_line_20270502(p_customer_id uuid, p_product_id uuid, p_unit_size text,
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
  ), sent AS (
    -- This customer's quotes (not deleted), each as its latest sent version's lines for this product.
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
     WHERE q.customer_id = p_customer_id AND q.deleted_at IS NULL
       -- R63/R64: only a price THIS customer was sent (a quote moved to another customer and not re-sent is no baseline).
       AND (v.snapshot_data -> 'quote' ->> 'customer_id') = p_customer_id::text
       -- Read only what can be a baseline: the anchored quote (path a), else the open (sent/revised, unexpired) ones.
       AND (CASE WHEN EXISTS (SELECT 1 FROM anchor) THEN q.id IN (SELECT quote_id FROM anchor)
                 ELSE q.status IN ('sent', 'revised') AND q.expires_at >= (now() AT TIME ZONE 'America/Chicago')::date END)
       AND i.item ->> 'product_id' = p_product_id::text
       AND NULLIF(i.item ->> 'quote_item_id', '') IS NOT NULL AND NULLIF(i.item ->> 'price_per_unit', '') IS NOT NULL
  ), judged AS (
    -- Deliberate: a price_unit label unlike the sale's unit ("$8.50/qt" sold per gal) is NOT comparable (T1.4 R3 #7).
    SELECT l.*, public._quote_units_same_20270502(l.price_unit, (SELECT unit FROM sale)) AS same_unit
      FROM sent l
  ), own AS (
    -- Path a: the anchored line as sent, or nothing. If hand-edited data puts its id in two quotes' sent copies, the later-sent wins (1b-1).
    SELECT j.* FROM judged j WHERE j.id = p_quote_item_id AND j.quote_id IN (SELECT quote_id FROM anchor)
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
  SELECT CASE WHEN EXISTS (SELECT 1 FROM anchor) THEN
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
ALTER FUNCTION public._quote_price_for_line_20270502(uuid, uuid, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._quote_price_for_line_20270502(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The screen's line note. Admin and sales reps only: reps already read every quote; Office reads no quote (Taha,
-- 10 Dec 2026; R44), so Office is refused here and sees no note.
CREATE FUNCTION public.get_quote_price_for_line(p_customer_id uuid, p_product_id uuid, p_unit_size text,
  p_quote_item_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor AND is_active AND role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: only an active admin or sales rep account can check a quote price' USING ERRCODE = '42501';
  END IF;
  RETURN public._quote_price_for_line_20270502(p_customer_id, p_product_id, p_unit_size, p_quote_item_id);
END;
$function$;
ALTER FUNCTION public.get_quote_price_for_line(uuid, uuid, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_quote_price_for_line(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
-- O-1: default privileges can also give new functions to other roles (a reporting login on production): every grantee
-- but the owner loses EXECUTE on all four, then the one intended grant.
DO $strip_grants$
DECLARE v_grant record;
BEGIN
  FOR v_grant IN SELECT DISTINCT p.oid::regprocedure AS fn, a.grantee::regrole AS role
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.oid IN ('public._quote_price_for_line_20270502(uuid,uuid,text,uuid)'::regprocedure,
                     'public.get_quote_price_for_line(uuid,uuid,text,uuid)'::regprocedure,
                     'public._quote_unit_text_20270502(text)'::regprocedure,
                     'public._quote_units_same_20270502(text,text)'::regprocedure)
       AND a.grantee <> p.proowner AND a.grantee <> 0
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s', v_grant.fn, v_grant.role);
  END LOOP;
END
$strip_grants$;
GRANT EXECUTE ON FUNCTION public.get_quote_price_for_line(uuid, uuid, text, uuid) TO authenticated;
