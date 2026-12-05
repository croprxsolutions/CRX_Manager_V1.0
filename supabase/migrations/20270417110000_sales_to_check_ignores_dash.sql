-- #3033 (PR #2842 follow-up): Sales to check no longer lists a posted job-invoice dash line as "Restricted use not
-- reviewed". Since #2842 a product its job kept with no EPA number saves a dash (U+2014) on the invoice line; the queue
-- read the dash as a number with no registration, and no registration can ever be a dash, so the line never cleared.
-- Read-only queue: re-emitted from 20270109100000 (md5 pinned) with only that condition changed. No stored row, capture,
-- sales record or money changes. A captured real number still not reviewed, any restricted-use reason and every brand
-- reason list as before.

DO $preflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public.get_epa_sales_to_check()'::regprocedure)
       IS DISTINCT FROM 'aa118a21e249b33d53912ed258a6eb92' THEN
    RAISE EXCEPTION 'SALES_TO_CHECK_DASH_PREFLIGHT: get_epa_sales_to_check is not the reviewed body';
  END IF;
  PERFORM set_config('crx.stc_dash_meta', (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.get_epa_sales_to_check()'::regprocedure), true);
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.get_epa_sales_to_check() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  v_out jsonb;
BEGIN
  PERFORM public._product_parent_require_admin();
  IF NOT public._epa_registrations_seeded() THEN
    RAISE EXCEPTION 'EPA_REGISTRATION_NOT_SEEDED: registrations are not switched on yet';
  END IF;
  WITH posted AS (
    SELECT ii.id AS line_id, ii.invoice_id, i.invoice_number, i.invoice_date, ii.product_id, p.product_name,
           public._normalize_epa_registration(ii.epa_registration) AS saved_number, ii.quantity, ii.brand_lines,
           COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(ii.brand_lines) = 'array' THEN ii.brand_lines END), 0) > 0 AS branded,
           p.is_rup AS product_is_rup, public._normalize_epa_registration(p.epa_registration) AS product_number,
           ii.order_item_id
      FROM invoice_items ii
      JOIN invoices i ON i.id = ii.invoice_id
      JOIN products p ON p.id = ii.product_id
     -- a return credit is never a sale to record (Mason, 2026-11-10); neither is a zero or negative line
     WHERE i.status IN ('posted', 'paid', 'overdue') AND i.deleted_at IS NULL AND i.invoice_type <> 'credit_memo'
       AND ii.quantity > 0
  ), lines AS (
    -- #1746's per-line rows, for lines with NULL or [] brands.
    SELECT l.line_id, l.invoice_id, l.invoice_number, l.invoice_date, l.product_id, l.product_name,
           c.epa_registration, l.saved_number, l.quantity, c.rup_status, c.source AS capture_source,
           -- any Yes now: the product's tick, or the registration of the captured number, the number saved on the
           -- line, or the product's number today (Mason, 2026-11-10, Sol r10)
           COALESCE(l.product_is_rup, false) OR r.rup_status = 'yes' OR lr.rup_status = 'yes' OR pr.rup_status = 'yes' AS yes_now,
           r.rup_status AS registration_rup_status_now, lr.rup_status AS saved_registration_rup_status_now,
           EXISTS (SELECT 1 FROM rup_sales_records s WHERE s.invoice_item_id = l.line_id AND s.voided_at IS NULL) AS has_record
      FROM posted l
      LEFT JOIN invoice_line_rup_captures c ON c.invoice_item_id = l.line_id
      LEFT JOIN epa_registrations r ON r.epa_registration = c.epa_registration
      LEFT JOIN epa_registrations lr ON lr.epa_registration = l.saved_number
      LEFT JOIN epa_registrations pr ON pr.epa_registration = l.product_number
     WHERE NOT l.branded
  ), judged AS (
    SELECT l.*,
           CASE WHEN rup_status IS NULL THEN 'not_captured'
                WHEN rup_status = 'yes' AND NOT has_record THEN 'restricted_use_to_record'
                WHEN rup_status = 'yes' AND epa_registration IS NULL THEN 'no_epa_number'
                WHEN rup_status = 'yes' OR has_record THEN NULL
                WHEN yes_now THEN 'now_restricted_use'
                WHEN rup_status = 'unknown'
                 AND ((epa_registration IS NOT NULL AND COALESCE(registration_rup_status_now, 'unknown') = 'unknown')
                      -- #3033: a saved dash (U+2014, a job kept the product with no number) is no number to review.
                      OR (saved_number IS NOT NULL AND saved_number <> chr(8212)
                          AND COALESCE(saved_registration_rup_status_now, 'unknown') = 'unknown'))
                  THEN 'not_reviewed'
                ELSE NULL END AS reason
      FROM lines l
  ), alloc AS (
    SELECT l.*, public._invoice_line_brand_allocation(l.line_id) AS a FROM posted l WHERE l.branded
  ), brands AS (
    -- One row per brand with a positive share on a branded line without a problem.
    SELECT al.line_id, al.invoice_id, al.invoice_number, al.invoice_date, al.product_id, al.product_name,
           c.epa_registration, al.saved_number, al.quantity, c.rup_status, c.source AS capture_source,
           COALESCE(al.product_is_rup, false) OR r.rup_status = 'yes' OR pr.rup_status = 'yes'
             OR EXISTS (SELECT 1 FROM public._invoice_line_brand_keys(al.brand_lines) k
                         WHERE k.brand_key = b.value ->> 'brand_key' AND k.ticked) AS yes_now,
           r.rup_status AS registration_rup_status_now, pr.rup_status AS product_registration_rup_status_now,
           al.product_number,
           EXISTS (SELECT 1 FROM rup_sales_records s WHERE s.invoice_item_id = al.line_id AND s.voided_at IS NULL
                      AND s.brand_key = b.value ->> 'brand_key') AS has_record,
           b.value ->> 'brand_key' AS brand_key, b.value ->> 'brand_name' AS brand_name,
           (b.value ->> 'quantity')::numeric AS allocated_quantity,
           b.value ->> 'brand_key' LIKE 'b:%' AND public._normalize_epa_registration(b.value ->> 'epa_registration') IS NULL AS brand_has_no_number
      FROM alloc al
     CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN al.a ->> 'problem' IS NULL THEN al.a -> 'brands' ELSE '[]'::jsonb END) b
      LEFT JOIN invoice_line_brand_rup_captures c ON c.invoice_item_id = al.line_id AND c.brand_key = b.value ->> 'brand_key'
      LEFT JOIN epa_registrations r ON r.epa_registration = c.epa_registration
      LEFT JOIN epa_registrations pr ON pr.epa_registration = al.product_number
     WHERE (b.value ->> 'quantity')::numeric > 0
  ), all_rows AS (
    SELECT line_id, invoice_id, invoice_number, invoice_date, product_id, product_name, epa_registration, saved_number,
           quantity, rup_status, capture_source, registration_rup_status_now, has_record,
           NULL::text AS brand_key, NULL::text AS brand_name, NULL::numeric AS allocated_quantity, reason
      FROM judged WHERE reason IS NOT NULL
    UNION ALL
    SELECT line_id, invoice_id, invoice_number, invoice_date, product_id, product_name, epa_registration, saved_number,
           quantity, rup_status, capture_source, registration_rup_status_now, has_record, brand_key, brand_name,
           allocated_quantity,
           CASE WHEN rup_status IS NULL THEN 'not_captured'
                WHEN rup_status = 'yes' AND NOT has_record THEN 'restricted_use_to_record'
                WHEN rup_status = 'yes' AND epa_registration IS NULL THEN 'no_epa_number'
                WHEN rup_status = 'yes' OR has_record THEN NULL
                WHEN yes_now THEN 'now_restricted_use'
                WHEN rup_status = 'unknown' AND epa_registration IS NOT NULL
                 AND (COALESCE(registration_rup_status_now, 'unknown') = 'unknown'
                      -- #1833: the product's registration counts only when the product has a number
                      -- (as _invoice_brand_rup_facts reads it); a numberless product never keeps a brand listed.
                      OR (product_number IS NOT NULL
                          AND COALESCE(product_registration_rup_status_now, 'unknown') = 'unknown')) THEN 'not_reviewed'
                ELSE NULL END
      FROM brands
    UNION ALL
    SELECT line_id, invoice_id, invoice_number, invoice_date, product_id, product_name, epa_registration, saved_number,
           quantity, rup_status, capture_source, registration_rup_status_now, has_record, brand_key, brand_name,
           allocated_quantity, 'brand_no_epa_number'
      FROM brands WHERE brand_has_no_number
    UNION ALL
    -- Line-level brand reasons: a brand problem, a snapshot that no longer matches the picks, no brand recorded, or a
    -- sibling payer changed after this line posted so its records no longer match its allocation.
    SELECT l.line_id, l.invoice_id, l.invoice_number, l.invoice_date, l.product_id, l.product_name,
           NULL::text, l.saved_number, l.quantity, NULL::text, NULL::text, NULL::text,
           EXISTS (SELECT 1 FROM rup_sales_records s WHERE s.invoice_item_id = l.line_id AND s.voided_at IS NULL),
           NULL::text, NULL::text, NULL::numeric, f.reason
      FROM posted l
      LEFT JOIN alloc al ON al.line_id = l.line_id
     CROSS JOIN LATERAL (VALUES
       (al.a ->> 'problem'),
       (CASE WHEN l.order_item_id IS NOT NULL
                  AND l.brand_lines IS DISTINCT FROM public._invoice_line_brand_lines(l.invoice_id, l.order_item_id, l.product_id)
             THEN 'brand_lines_stale' END),
       (CASE WHEN jsonb_typeof(l.brand_lines) = 'array'
                  AND (jsonb_array_length(l.brand_lines) = 0 OR l.brand_lines @> '[{"brand_key": "n:"}]'::jsonb)
             THEN 'brand_not_recorded' END),
       (CASE WHEN al.a ->> 'problem' IS NULL AND EXISTS (
               SELECT 1 FROM rup_sales_records s
                WHERE s.invoice_item_id = l.line_id AND s.voided_at IS NULL AND s.brand_key IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(al.a -> 'brands') b
                                   WHERE b.value ->> 'brand_key' = s.brand_key
                                     AND (b.value ->> 'quantity')::numeric = s.quantity))
             THEN 'payer_split_changed' END)) f(reason)
     -- Every brand problem is listed, restricted or not (Mason, 2026-11-11): brands never block, so a
     -- few extra lines to check beat a restricted sale hidden by a filter.
     WHERE f.reason IS NOT NULL
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'line_id', line_id, 'invoice_id', invoice_id, 'invoice_number', invoice_number, 'invoice_date', invoice_date,
           'product_id', product_id, 'product_name', product_name, 'epa_registration', epa_registration,
           'saved_number', saved_number, 'quantity', quantity, 'captured_rup_status', rup_status,
           'capture_source', capture_source, 'registration_rup_status', registration_rup_status_now,
           'has_record', has_record, 'reason', reason,
           'brand_key', brand_key, 'brand_name', brand_name, 'allocated_quantity', allocated_quantity)
           ORDER BY invoice_date, invoice_number, line_id, brand_key NULLS FIRST, reason), '[]'::jsonb)
    INTO v_out
    FROM all_rows
   WHERE reason IS NOT NULL;
  RETURN v_out;
END;
$function$;

DO $postflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public.get_epa_sales_to_check()'::regprocedure)
       IS DISTINCT FROM '1910fae273a372fe00b53a75426e1ec5'
     OR (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
           FROM pg_proc p WHERE p.oid = 'public.get_epa_sales_to_check()'::regprocedure) IS DISTINCT FROM current_setting('crx.stc_dash_meta', true)
     OR has_function_privilege('anon', 'public.get_epa_sales_to_check()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_epa_sales_to_check()', 'EXECUTE') THEN
    RAISE EXCEPTION 'SALES_TO_CHECK_DASH_POSTFLIGHT: the body, owner, settings or grants are not as reviewed';
  END IF;
END;
$postflight$;
