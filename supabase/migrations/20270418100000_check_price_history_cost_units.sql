-- #2598: Plot a selected cost only when its unit is supported by historical evidence.
-- Reporting only. CREATE OR REPLACE preserves the function's owner and EXECUTE ACL,
-- including the authenticated entry point and the in-body admin check.

DO $preflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), ''))
        FROM pg_proc p
       WHERE p.oid = to_regprocedure('public.get_product_price_history(uuid)'))
       IS DISTINCT FROM 'cfd92b8c3775efca7e0fff91a32d58f7' THEN
    RAISE EXCEPTION 'PRICE_HISTORY_COST_UNITS_PREFLIGHT: get_product_price_history is not the reviewed body';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.get_product_price_history(p_product_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = p_product_id) THEN
    RAISE EXCEPTION 'PRODUCT_NOT_FOUND';
  END IF;

  WITH selected_product AS (
    SELECT lower(COALESCE(NULLIF(btrim(p.inventory_unit), ''), NULLIF(btrim(p.unit_size), ''))) AS inventory_unit
      FROM public.products p
     WHERE p.id = p_product_id
  ), unit_factors AS (
    SELECT lower(u.unit) AS unit, min(u.unit_type) AS unit_type,
           public._unit_factor_oz(lower(u.unit), min(u.unit_type)) AS factor
      FROM public.unit_conversions u
     GROUP BY lower(u.unit)
    HAVING count(DISTINCT u.unit_type) = 1
  ), history_points AS (
    SELECT
      'supplier_observation'::text AS stream,
      o.id::text AS source_id,
      o.vendor_id,
      v.name AS supplier_name,
      o.cost_cents,
      CASE WHEN l.comparison_status = 'comparable'
             AND l.inventory_units_per_supplier_unit > 0
             AND lower(btrim(l.conversion_unit)) = lower(COALESCE(
               NULLIF(btrim(supplier_product.inventory_unit), ''),
               NULLIF(btrim(supplier_product.unit_size), '')
             ))
        THEN round(o.cost_cents::numeric / o.package_quantity
          / l.inventory_units_per_supplier_unit)::bigint
        ELSE NULL END AS normalized_cost_cents,
      o.effective_from::timestamptz AS occurred_at,
      o.price_kind AS detail,
      jsonb_build_object(
        'import_id', o.import_id,
        'import_row_id', o.import_row_id,
        'product_supplier_link_id', o.product_supplier_link_id,
        'price_unit', o.price_unit,
        'package_quantity', o.package_quantity
      ) AS provenance
    FROM public.supplier_price_observations o
    JOIN public.product_supplier_links l ON l.id = o.product_supplier_link_id
    JOIN public.products supplier_product ON supplier_product.id = o.product_id
    JOIN public.vendors v ON v.id = o.vendor_id
    WHERE o.product_id = p_product_id

    UNION ALL

    SELECT
      'selected_cost_basis'::text,
      b.id::text,
      COALESCE(o.vendor_id, basis_resolved.vendor_id),
      COALESCE(v.name, basis_purchase_vendor.name),
      b.cost_cents,
      CASE
        WHEN basis_unit.recorded_unit = selected_product.inventory_unit
          THEN CASE WHEN b.cost_cents <= 9007199254740991 THEN b.cost_cents ELSE NULL END
        -- Leave a converted value out if it cannot reach the browser as exact JSON integer cents.
        WHEN converted.cents <= 9007199254740991::numeric THEN converted.cents::bigint
        ELSE NULL
      END,
      b.effective_from,
      b.basis_type,
      jsonb_build_object(
        'pricing_change_set_id', b.pricing_change_set_id,
        'supplier_price_observation_id', b.supplier_price_observation_id,
        'purchase_order_item_id', b.purchase_order_item_id,
        'selection_source', b.selection_source,
        'reason', b.reason,
        'selected_by', b.selected_by,
        'effective_to', b.effective_to
      )
    FROM public.product_cost_basis b
    LEFT JOIN public.supplier_price_observations o
      ON o.id = b.supplier_price_observation_id
    LEFT JOIN public.vendors v ON v.id = o.vendor_id
    LEFT JOIN public.purchase_order_items basis_poi
      ON basis_poi.id = b.purchase_order_item_id
    LEFT JOIN public.purchase_orders basis_po
      ON basis_po.id = basis_poi.purchase_order_id
    LEFT JOIN public.legacy_vendor_resolution basis_resolved
      ON basis_resolved.normalized_text = public.normalize_vendor_alias(basis_po.vendor)
     AND basis_resolved.review_status = 'approved'
    LEFT JOIN public.vendors basis_purchase_vendor
      ON basis_purchase_vendor.id = basis_resolved.vendor_id
    CROSS JOIN selected_product
    CROSS JOIN LATERAL (
      SELECT CASE
        -- A received PO freezes the inventory unit used by the cost-basis resolver.
        -- A snapshot refreshed after selection cannot establish the historical unit.
        WHEN b.basis_type = 'actual_purchase'
          AND basis_poi.product_id = b.product_id
          AND basis_poi.cost_snapshot_at <= b.selected_at
          AND NULLIF(btrim(basis_poi.inventory_unit_snapshot), '') IS NOT NULL
          AND basis_poi.inventory_units_per_supplier_unit_snapshot > 0
          AND basis_poi.inventory_units_per_supplier_unit_snapshot < 'Infinity'::numeric
          AND round(basis_poi.unit_cost_cents::numeric
            / NULLIF(basis_poi.inventory_units_per_supplier_unit_snapshot, 0)) = b.cost_cents
          THEN lower(btrim(basis_poi.inventory_unit_snapshot))
        -- The product's cost-basis unit guard closes the open row on a unit change.
        WHEN b.effective_to IS NULL THEN selected_product.inventory_unit
        ELSE NULL
      END AS recorded_unit
    ) basis_unit
    LEFT JOIN unit_factors old_unit ON old_unit.unit = basis_unit.recorded_unit
    LEFT JOIN unit_factors current_unit ON current_unit.unit = selected_product.inventory_unit
    CROSS JOIN LATERAL (
      -- Same rounding as the cost-basis resolver: nearest cent, half away from zero.
      -- Basis cents are nonnegative. Add half the divisor before taking the integer
      -- quotient so there is no rounded intermediate division.
      SELECT CASE WHEN old_unit.unit_type = current_unit.unit_type
                    AND old_unit.unit_type <> 'both'
        THEN div(b.cost_cents::numeric * current_unit.factor + old_unit.factor * 0.5, old_unit.factor)
        ELSE NULL END AS cents
    ) converted
    WHERE b.product_id = p_product_id

    UNION ALL

    SELECT
      'selected_cost_basis'::text,
      ch.id::text,
      NULL::uuid,
      NULL::text,
      round(ch.new_cost * 100)::bigint,
      NULL::bigint, -- Legacy cost_history has no recorded unit.
      ch.changed_at,
      COALESCE(ch.change_note, ch.change_source, 'Product pricing history'),
      jsonb_build_object(
        'legacy_cost_history', true,
        'change_set_id', ch.change_set_id,
        'changed_by', ch.changed_by
      )
    FROM public.cost_history ch
    WHERE ch.product_id = p_product_id
      AND ch.new_cost IS NOT NULL
      AND ch.changed_at < COALESCE((
        SELECT min(b.created_at) FROM public.product_cost_basis b
        WHERE b.product_id = p_product_id
      ), 'infinity'::timestamptz)

    UNION ALL

    SELECT
      'actual_purchase'::text,
      poi.id::text,
      resolved.vendor_id,
      COALESCE(v.name, 'supplier unknown'),
      poi.unit_cost_cents,
      CASE WHEN poi.inventory_units_per_supplier_unit_snapshot > 0
          AND lower(btrim(poi.inventory_unit_snapshot)) = lower(COALESCE(
            NULLIF(btrim(p.inventory_unit), ''), NULLIF(btrim(p.unit_size), '')
          ))
        THEN round(poi.unit_cost_cents::numeric
          / poi.inventory_units_per_supplier_unit_snapshot)::bigint
        ELSE NULL END,
      COALESCE(po.submitted_date::timestamptz, po.created_at),
      'actual_purchase',
      jsonb_build_object(
        'purchase_order_id', po.id,
        'purchase_order_item_id', poi.id,
        'po_number', po.po_number,
        'legacy_vendor_text', po.vendor,
        'resolution_status', CASE WHEN resolved.vendor_id IS NULL
          THEN 'supplier unknown' ELSE 'reviewed' END,
        'cost_provenance', poi.cost_provenance
      )
    FROM public.purchase_order_items poi
    JOIN public.purchase_orders po ON po.id = poi.purchase_order_id
    JOIN public.products p ON p.id = poi.product_id
    LEFT JOIN public.legacy_vendor_resolution resolved
      ON resolved.normalized_text = public.normalize_vendor_alias(po.vendor)
     AND resolved.review_status = 'approved'
    LEFT JOIN public.vendors v ON v.id = resolved.vendor_id
    WHERE poi.product_id = p_product_id
      AND poi.quantity_received > 0
      AND poi.unit_cost_cents IS NOT NULL
      AND po.status <> 'cancelled'
  )
  SELECT jsonb_build_object(
    'product_id', p_product_id,
    'summary', COALESCE(
      public.get_supplier_market_evidence(ARRAY[p_product_id])->0,
      jsonb_build_object(
        'product_id', p_product_id,
        'supplier_quote_count', 0,
        'comparable_quote_count', 0,
        'replacement_cost_cents', NULL,
        'replacement_cost_as_of', NULL,
        'best_supplier', NULL,
        'last_paid_cents', NULL,
        'last_paid_as_of', NULL,
        'recent_po_weighted_average_cents', NULL,
        'recent_po_window', 'trailing_12_months',
        'comparison_status', 'no_evidence',
        'suppliers', '[]'::jsonb
      )
    ),
    'suppliers', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', s.vendor_id, 'name', s.supplier_name
      ) ORDER BY s.supplier_name)
      FROM (
        SELECT DISTINCT vendor_id, supplier_name FROM history_points
        WHERE vendor_id IS NOT NULL
      ) s
    ), '[]'::jsonb),
    'points', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stream', h.stream,
        'source_id', h.source_id,
        'vendor_id', h.vendor_id,
        'supplier_name', h.supplier_name,
        'cost_cents', h.cost_cents,
        'normalized_cost_cents', h.normalized_cost_cents,
        'occurred_at', h.occurred_at,
        'detail', h.detail,
        'provenance', h.provenance
      ) ORDER BY h.occurred_at, h.stream, h.source_id)
      FROM history_points h
    ), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$function$;
