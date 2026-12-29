-- Rollback for 20270502310000_price_mismatch_report. Run as ONE transaction (psql -1).
-- Drops exactly what the migration created: the trigger, five functions and order_item_quote_prices WITH ITS
-- ROWS (the kept quote prices are lost; they cannot be worked out again later) and the reasons' retry receipts.
-- The quote price lookup goes back to 20270502230000's text (the latest version saved, its email sent or not).
-- Reasons already written stay in financial_audit_log (kind quote_price_reason). Take the screens back first.
SET LOCAL lock_timeout = '5s';

DO $pre$
BEGIN
  IF current_setting('lock_timeout') <> '5s' THEN
    RAISE EXCEPTION 'PRICE_MISMATCH_REPORT_REVERSE: run this file as one transaction (psql -1)';
  END IF;
  IF to_regprocedure('public._keep_quote_price_20270502()') IS NULL THEN
    RAISE EXCEPTION 'PRICE_MISMATCH_REPORT_REVERSE: not applied, or already rolled back';
  END IF;
  IF (SELECT md5(replace(p.prosrc, E'\r', '')) FROM pg_proc p WHERE p.oid = to_regprocedure('public._quote_price_for_line_20270502(uuid,uuid,text,uuid)'))
     IS DISTINCT FROM '69715a1f485cb78aa86386d4900b964e' THEN
    RAISE EXCEPTION 'PRICE_MISMATCH_REPORT_REVERSE: the quote price lookup changed after this migration; restore it by hand';
  END IF;
END
$pre$;

DROP TRIGGER zzzzz_keep_quote_price_20270502 ON public.order_items;
DROP FUNCTION public._keep_quote_price_20270502();
DROP FUNCTION public.get_price_mismatch_report(date, date, uuid);
DROP FUNCTION public.set_price_mismatch_reasons(jsonb, uuid, text);
DROP TABLE public.order_item_quote_prices;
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
DROP FUNCTION public._quote_possible_prices_20270502(uuid, uuid, text, uuid);
DROP FUNCTION public._quote_version_proof_20270502(uuid);
DELETE FROM public.idempotency_keys WHERE operation = 'set_price_mismatch_reasons';
