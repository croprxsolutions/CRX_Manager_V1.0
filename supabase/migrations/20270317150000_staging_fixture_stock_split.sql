-- Synthetic Product Setup stock split; the verified staging Database runner owns the marker.
-- In every other environment this migration performs no DDL.
DO $install$
BEGIN
  IF current_setting('crx.apply_tx', true) IS DISTINCT FROM txid_current()::text THEN
    RETURN;
  END IF;
  -- The current staging apply wrapper sets apply_tx even when it lacks split-marker support.
  IF current_setting('crx.product_setup_split_staging_project', true) IS DISTINCT FROM 'fsnjredpmakbmhwowjjt' THEN
    RAISE EXCEPTION 'STAGING_SPLIT_RUNNER_CONTEXT_REQUIRED';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY[
      'public.reverse_receiving_record(uuid,text,uuid,text)',
      'public.cancel_purchase_order(uuid,text,uuid,text)',
      'public.save_purchase_order(uuid,jsonb,jsonb,uuid,text)',
      'public.submit_purchase_order(uuid,uuid,text)',
      'public.receive_po_items_with_excess_notice(jsonb,uuid,text,boolean)',
      'public.get_admin_cost_fields(text,uuid[])'
    ]) AS rpc(signature) WHERE to_regprocedure(signature) IS NULL) THEN
    RAISE EXCEPTION 'STAGING_SPLIT_PREREQUISITE_MISSING';
  END IF;

CREATE FUNCTION public.preview_staging_fixture_stock_split(p_source_product_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $preview$
DECLARE
  fixture_tag text;
  target record;
  receipt record;
  completion jsonb;
  source_qty numeric;
  target_qty numeric;
BEGIN
  -- The API has verified the signed claims before either RPC reads business rows.
  IF (auth.jwt()->>'iss') IS DISTINCT FROM 'https://fsnjredpmakbmhwowjjt.supabase.co/auth/v1' THEN
    RAISE EXCEPTION 'STAGING_SPLIT_WRONG_ISSUER';
  END IF;
  IF public.is_admin() IS DISTINCT FROM true THEN RAISE EXCEPTION 'STAGING_SPLIT_ADMIN_REQUIRED'; END IF;
  SELECT substring(product_name FROM '^Fake Gen Blazer Shared ([0-9a-f]{8}) 5 gal$')
    INTO fixture_tag FROM public.products WHERE id = p_source_product_id AND is_active;
  IF fixture_tag IS NULL THEN RETURN '{"state":"unavailable"}'::jsonb; END IF;

  SELECT id, product_name INTO target FROM public.products
    WHERE product_name = 'Fake Gen Blazer Player ' || fixture_tag || ' 5 gal' AND is_active;
  IF NOT FOUND OR (SELECT count(*) FROM public.products WHERE is_active AND
      product_name = 'Fake Gen Blazer Player ' || fixture_tag || ' 5 gal') <> 1 THEN
    RETURN '{"state":"unavailable"}'::jsonb;
  END IF;
  SELECT jsonb_build_object('state', 'completed', 'receipt_id', r.id, 'po_id', p.id,
    'po_number', p.po_number, 'lot', r.lot_number, 'quantity', r.quantity_received)
  INTO completion
  FROM public.financial_audit_log a
  JOIN public.receiving_records r ON r.notes = a.new_values->>'reason'
  JOIN public.purchase_orders p ON p.id = r.purchase_order_id
  WHERE a.operation_type = 'receiving_reversed'
    AND (a.new_values->>'reason') LIKE 'Staging fixture split ' || a.entity_id || ' / %'
    AND a.old_values->'receiving_record'->>'product_id' = p_source_product_id::text
    AND r.product_id = target.id AND r.lot_number = 'FAKE-PLAYER-' || fixture_tag
    AND r.quantity_received = (a.old_values->'receiving_record'->>'quantity_received')::numeric
    AND p.status = 'fully_received';
  IF FOUND THEN RETURN completion; END IF;

  IF EXISTS (SELECT 1 FROM public.products p WHERE p.id IN (p_source_product_id, target.id)
      AND (p.product_form IS DISTINCT FROM 'liquid' OR p.inventory_unit IS DISTINCT FROM 'Gal'
        OR p.container_size IS DISTINCT FROM 5 OR p.container_unit IS DISTINCT FROM 'Gal'
        OR p.container_type IS DISTINCT FROM 'Jug'
        OR p.sku IS DISTINCT FROM CASE WHEN p.id = p_source_product_id
          THEN 'MIXED-Shared-' || fixture_tag ELSE 'MIXED-Player-' || fixture_tag END)) THEN
    RETURN '{"state":"unavailable"}'::jsonb;
  END IF;

  IF (SELECT count(*) FROM public.receiving_records WHERE product_id = p_source_product_id
      AND lot_number = 'FAKE-PLAYER-' || fixture_tag AND storage_location = 'Main Warehouse') <> 1 THEN
    RETURN '{"state":"unavailable"}'::jsonb;
  END IF;
  SELECT r.id, r.lot_number, r.quantity_received INTO receipt
  FROM public.receiving_records r
  JOIN public.purchase_orders po ON po.id = r.purchase_order_id
  JOIN public.purchase_order_items line ON line.id = r.po_item_id
  WHERE r.product_id = p_source_product_id AND r.lot_number = 'FAKE-PLAYER-' || fixture_tag
    AND r.storage_location = 'Main Warehouse' AND r.condition = 'good'
    AND po.status = 'fully_received' AND po.vendor_id IS NULL
    AND po.vendor = 'Invented Atomic Split Vendor ' || fixture_tag
    AND line.purchase_order_id = po.id AND line.product_id = p_source_product_id
    AND line.quantity_ordered = r.quantity_received AND line.quantity_received = r.quantity_received
    AND line.unit_size = 'Gal'
    AND line.cost_needs_review IS FALSE
    AND NOT EXISTS (SELECT 1 FROM public.application_record_lots lot WHERE lot.source_receiving_record_id = r.id)
    AND NOT EXISTS (SELECT 1 FROM public.vendor_bills bill WHERE bill.purchase_order_id = po.id
      AND bill.deleted_at IS NULL AND bill.status <> 'voided')
    AND NOT EXISTS (SELECT 1 FROM public.accounting_periods period WHERE period.status = 'closed'
      AND (r.received_at AT TIME ZONE 'America/Chicago')::date BETWEEN period.period_start AND period.period_end)
    AND (SELECT count(*) FROM public.purchase_order_items WHERE purchase_order_id = po.id) = 1
    AND (SELECT count(*) FROM public.receiving_records WHERE purchase_order_id = po.id) = 1;
  IF NOT FOUND THEN RETURN '{"state":"unavailable"}'::jsonb; END IF;
  IF (SELECT array_agg(b.brand_name ORDER BY b.brand_name) FROM public.product_parent_members m
      JOIN public.product_parent_brands b ON b.parent_id = m.parent_id AND b.status = 'active'
      WHERE m.product_id = p_source_product_id) IS DISTINCT FROM ARRAY['Derecho','Player']
     OR (SELECT array_agg(b.brand_name ORDER BY b.brand_name) FROM public.product_parent_members m
         JOIN public.product_parent_brands b ON b.parent_id = m.parent_id AND b.status = 'active'
         WHERE m.product_id = target.id) IS DISTINCT FROM ARRAY['Player'] THEN
    RETURN '{"state":"unavailable"}'::jsonb;
  END IF;
  SELECT quantity_available INTO source_qty FROM public.inventory
    WHERE product_id = p_source_product_id AND location = 'Main Warehouse';
  SELECT coalesce((SELECT quantity_available FROM public.inventory
    WHERE product_id = target.id AND location = 'Main Warehouse'), 0) INTO target_qty;
  IF target_qty IS DISTINCT FROM 0 OR source_qty IS NULL OR source_qty NOT BETWEEN 1 AND 1000000
     OR receipt.quantity_received <= 0
     OR NOT EXISTS (
       SELECT 1 FROM public.receiving_records r JOIN public.purchase_orders po ON po.id = r.purchase_order_id
       JOIN public.purchase_order_items line ON line.id = r.po_item_id
       WHERE r.product_id = p_source_product_id AND r.lot_number = 'FAKE-DERECHO-' || fixture_tag
         AND r.storage_location = 'Main Warehouse' AND r.condition = 'good'
         AND r.quantity_received > 0 AND r.quantity_received + receipt.quantity_received = source_qty
         AND po.status = 'fully_received' AND po.vendor_id IS NULL
         AND po.vendor = 'Invented Atomic Split Vendor ' || fixture_tag
         AND line.purchase_order_id = po.id AND line.product_id = r.product_id
         AND line.quantity_ordered = r.quantity_received AND line.quantity_received = r.quantity_received
         AND line.unit_size = 'Gal'
         AND (SELECT count(*) FROM public.purchase_order_items WHERE purchase_order_id = po.id) = 1
         AND (SELECT count(*) FROM public.receiving_records WHERE purchase_order_id = po.id) = 1)
     OR (SELECT count(*) FROM public.receiving_records WHERE product_id IN (p_source_product_id, target.id)) <> 2
     OR EXISTS (SELECT 1 FROM public.inventory WHERE product_id IN (p_source_product_id, target.id)
       AND (location IS DISTINCT FROM 'Main Warehouse' OR quantity_prebooked <> 0 OR quantity_on_order <> 0))
     OR EXISTS (SELECT 1 FROM public.inventory_holds WHERE product_id IN (p_source_product_id, target.id) AND is_active)
     OR EXISTS (SELECT 1 FROM public.inventory_transactions
       WHERE product_id = target.id OR (product_id = p_source_product_id AND transaction_type IS DISTINCT FROM 'received'))
     THEN RETURN '{"state":"unavailable"}'::jsonb; END IF;

  RETURN jsonb_build_object('state', 'ready', 'receipt_id', receipt.id, 'target_id', target.id,
    'target_name', target.product_name, 'lot', receipt.lot_number, 'quantity', receipt.quantity_received,
    'shared_before', source_qty, 'shared_after', source_qty - receipt.quantity_received, 'total', source_qty);
END
$preview$;

CREATE FUNCTION public.split_staging_fixture_stock(
  p_source_product_id uuid, p_receipt_id uuid, p_target_id uuid, p_expected_shared_qty numeric,
  p_idempotency_key text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $split$
DECLARE
  actor_id uuid := auth.uid();
  source_receipt_id uuid := p_receipt_id;
  target_id uuid := p_target_id;
  request_key text := p_idempotency_key;
  child_key constant text := 'STAGING-FIXTURE-SPLIT';
  replacement_marker text := 'Staging fixture split source receipt ' || source_receipt_id;
  audit_link text := 'Staging fixture split ' || source_receipt_id || ' / ' || request_key || ' / ' || trim_scale(p_expected_shared_qty);
  result jsonb;
  receipt public.receiving_records%ROWTYPE;
  old_po record;
  old_line record;
  source_product record;
  target_product record;
  unit_cost_cents bigint;
  locked_rows integer;
  fixture_tag text;
  source_qty numeric;
  target_qty numeric;
  derecho_qty numeric;
  replacement_id uuid;
  replacement_line uuid;
BEGIN
  -- The API has verified the signed claims before either RPC reads business rows.
  IF (auth.jwt()->>'iss') IS DISTINCT FROM 'https://fsnjredpmakbmhwowjjt.supabase.co/auth/v1' THEN
    RAISE EXCEPTION 'STAGING_SPLIT_WRONG_ISSUER';
  END IF;
  IF public.is_admin() IS DISTINCT FROM true THEN RAISE EXCEPTION 'STAGING_SPLIT_ADMIN_REQUIRED'; END IF;
  IF coalesce(request_key, '') !~ '^[A-Za-z0-9:_-]{1,160}$' THEN RAISE EXCEPTION 'STAGING_SPLIT_REQUEST_KEY_REQUIRED'; END IF;
  IF p_source_product_id IS NULL OR source_receipt_id IS NULL OR target_id IS NULL
      OR coalesce(p_expected_shared_qty BETWEEN 1 AND 1000000, false) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'STAGING_SPLIT_PREVIEW_REQUIRED';
  END IF;

  -- Serialize with the existing PO writers before acquiring stock row locks.
  PERFORM pg_advisory_xact_lock(73492009);
  IF EXISTS (SELECT 1 FROM public.financial_audit_log WHERE entity_id = source_receipt_id AND operation_type = 'receiving_reversed') THEN
    SELECT jsonb_build_object('state','completed','receipt_id',r.id,'po_id',p.id,
      'po_number',p.po_number,'lot',r.lot_number,'quantity',r.quantity_received)
      INTO result FROM public.financial_audit_log a
      JOIN public.receiving_records r ON r.notes = a.new_values->>'reason'
      JOIN public.purchase_orders p ON p.id = r.purchase_order_id
      WHERE a.entity_id = source_receipt_id AND a.operation_type = 'receiving_reversed'
        AND p.status = 'fully_received' AND a.actor_user_id = actor_id
        AND r.product_id = target_id AND r.notes = audit_link
        AND a.old_values->'receiving_record'->>'product_id' = p_source_product_id::text
        AND r.lot_number = a.old_values->'receiving_record'->>'lot_number'
        AND r.quantity_received = (a.old_values->'receiving_record'->>'quantity_received')::numeric;
    IF result IS NULL THEN RAISE EXCEPTION 'STAGING_SPLIT_CONFLICTING_RETRY'; END IF;
    RETURN result;
  END IF;

  SELECT * INTO receipt FROM public.receiving_records WHERE id = source_receipt_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'STAGING_SPLIT_UNSUPPORTED_FIXTURE'; END IF;
  SELECT id, purchase_order_id, product_id, quantity_ordered, quantity_received, unit_size INTO STRICT old_line
  FROM public.purchase_order_items WHERE id = receipt.po_item_id;
  SELECT id, vendor, vendor_id, status INTO STRICT old_po
  FROM public.purchase_orders WHERE id = receipt.purchase_order_id;
  SELECT id, product_name, sku INTO STRICT source_product FROM public.products WHERE id = receipt.product_id;
  SELECT id, product_name, sku INTO STRICT target_product FROM public.products WHERE id = target_id;
  fixture_tag := substring(receipt.lot_number FROM '^FAKE-PLAYER-([0-9a-f]{8})$');
  IF fixture_tag IS NULL OR receipt.product_id IS DISTINCT FROM p_source_product_id
     OR source_product.product_name IS DISTINCT FROM 'Fake Gen Blazer Shared ' || fixture_tag || ' 5 gal'
     OR target_product.product_name IS DISTINCT FROM 'Fake Gen Blazer Player ' || fixture_tag || ' 5 gal'
     OR source_product.sku IS DISTINCT FROM 'MIXED-Shared-' || fixture_tag
     OR target_product.sku IS DISTINCT FROM 'MIXED-Player-' || fixture_tag
     OR old_po.vendor IS DISTINCT FROM 'Invented Atomic Split Vendor ' || fixture_tag
     OR old_po.vendor_id IS NOT NULL OR old_po.status IS DISTINCT FROM 'fully_received'
     OR receipt.storage_location IS DISTINCT FROM 'Main Warehouse'
     OR receipt.condition IS DISTINCT FROM 'good'
     OR receipt.quantity_received IS NULL OR receipt.quantity_received <= 0
     OR old_line.purchase_order_id IS DISTINCT FROM old_po.id OR old_line.product_id IS DISTINCT FROM source_product.id
     OR old_line.quantity_ordered IS DISTINCT FROM receipt.quantity_received
     OR old_line.quantity_received IS DISTINCT FROM receipt.quantity_received
     OR old_line.unit_size IS DISTINCT FROM 'Gal'
     OR (SELECT count(*) FROM public.purchase_order_items WHERE purchase_order_id = old_po.id) <> 1
     OR (SELECT count(*) FROM public.receiving_records WHERE purchase_order_id = old_po.id) <> 1 THEN
    RAISE EXCEPTION 'STAGING_SPLIT_UNSUPPORTED_FIXTURE';
  END IF;

  -- Brand writes lock their products in this order before changing the list seen below.
  PERFORM 1 FROM public.products p
    WHERE (p.id, p.product_name, p.sku) IN ((source_product.id, source_product.product_name, source_product.sku),
      (target_product.id, target_product.product_name, target_product.sku))
      AND p.is_active AND p.product_form = 'liquid' AND p.inventory_unit = 'Gal'
      AND p.container_size = 5 AND p.container_unit = 'Gal' AND p.container_type = 'Jug'
    ORDER BY p.id FOR NO KEY UPDATE;
  GET DIAGNOSTICS locked_rows = ROW_COUNT;
  IF locked_rows <> 2 THEN RAISE EXCEPTION 'STAGING_SPLIT_UNSUPPORTED_FIXTURE'; END IF;

  IF (SELECT array_agg(b.brand_name ORDER BY b.brand_name) FROM public.product_parent_members m
      JOIN public.product_parent_brands b ON b.parent_id = m.parent_id AND b.status = 'active'
      WHERE m.product_id = source_product.id) IS DISTINCT FROM ARRAY['Derecho','Player']
     OR (SELECT array_agg(b.brand_name ORDER BY b.brand_name) FROM public.product_parent_members m
         JOIN public.product_parent_brands b ON b.parent_id = m.parent_id AND b.status = 'active'
         WHERE m.product_id = target_product.id) IS DISTINCT FROM ARRAY['Player'] THEN
    RAISE EXCEPTION 'STAGING_SPLIT_BRAND_MISMATCH';
  END IF;

  PERFORM 1 FROM public.inventory WHERE product_id IN (source_product.id, target_product.id)
  ORDER BY product_id, id FOR UPDATE;
  GET DIAGNOSTICS locked_rows = ROW_COUNT;
  IF locked_rows NOT BETWEEN 1 AND 2 THEN RAISE EXCEPTION 'STAGING_SPLIT_UNSUPPORTED_STOCK_ROWS'; END IF;
  SELECT quantity_available INTO STRICT source_qty FROM public.inventory
  WHERE product_id = source_product.id AND location = receipt.storage_location;
  -- A new SKU has no inventory row until its first receipt.
  SELECT coalesce((SELECT quantity_available FROM public.inventory
    WHERE product_id = target_product.id AND location = receipt.storage_location), 0) INTO target_qty;
  IF source_qty IS DISTINCT FROM p_expected_shared_qty THEN RAISE EXCEPTION 'STAGING_SPLIT_PREVIEW_STALE'; END IF;
  SELECT r.quantity_received INTO derecho_qty
  FROM public.receiving_records r JOIN public.purchase_orders p ON p.id = r.purchase_order_id
  JOIN public.purchase_order_items line ON line.id = r.po_item_id
  WHERE r.product_id = source_product.id AND r.storage_location = receipt.storage_location
    AND r.lot_number = 'FAKE-DERECHO-' || fixture_tag AND r.condition = 'good'
    AND p.status = 'fully_received' AND p.vendor_id IS NULL AND p.vendor = old_po.vendor
    AND line.purchase_order_id = p.id AND line.product_id = r.product_id
    AND line.quantity_ordered = r.quantity_received AND line.quantity_received = r.quantity_received
    AND line.unit_size = 'Gal'
    AND (SELECT count(*) FROM public.purchase_order_items WHERE purchase_order_id = p.id) = 1
    AND (SELECT count(*) FROM public.receiving_records WHERE purchase_order_id = p.id) = 1;
  IF target_qty <> 0 OR derecho_qty IS NULL OR derecho_qty <= 0
     OR source_qty IS DISTINCT FROM receipt.quantity_received + derecho_qty
     OR EXISTS (SELECT 1 FROM public.inventory WHERE product_id IN (source_product.id, target_product.id)
       AND (location IS DISTINCT FROM receipt.storage_location OR quantity_prebooked <> 0 OR quantity_on_order <> 0))
     OR (SELECT count(*) FROM public.receiving_records
       WHERE product_id IN (source_product.id, target_product.id)) <> 2
     OR EXISTS (SELECT 1 FROM public.inventory_holds WHERE product_id IN (source_product.id, target_product.id) AND is_active)
     OR EXISTS (SELECT 1 FROM public.inventory_transactions
       WHERE product_id = target_product.id OR (product_id = source_product.id AND transaction_type IS DISTINCT FROM 'received')) THEN
    RAISE EXCEPTION 'STAGING_SPLIT_STOCK_NOT_UNCOMMITTED';
  END IF;

  IF (SELECT cost_needs_review FROM public.purchase_order_items WHERE id = old_line.id) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'STAGING_SPLIT_COST_NEEDS_REVIEW';
  END IF;
  -- Refuse to erase saved lot provenance, including a link saved during this split.
  LOCK TABLE public.application_record_lots IN SHARE MODE NOWAIT;
  IF EXISTS (SELECT 1 FROM public.application_record_lots WHERE source_receiving_record_id = receipt.id) THEN
    RAISE EXCEPTION 'STAGING_SPLIT_SAVED_LOT_LINK';
  END IF;
  PERFORM public.reverse_receiving_record(receipt.id, audit_link, actor_id, child_key || ':reverse:' || p_idempotency_key);
  -- The canonical reversal now holds the PO line lock shared with supplier-cost corrections.
  IF (SELECT cost_needs_review FROM public.purchase_order_items WHERE id = old_line.id) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'STAGING_SPLIT_COST_NEEDS_REVIEW';
  END IF;
  unit_cost_cents := (public.get_admin_cost_fields('purchase_order_items', ARRAY[old_line.id])
    ->old_line.id::text->>'unit_cost_cents')::bigint;
  IF unit_cost_cents IS NULL THEN RAISE EXCEPTION 'STAGING_SPLIT_COST_MISSING'; END IF;
  PERFORM public.cancel_purchase_order(old_po.id, audit_link, actor_id, child_key || ':cancel:' || p_idempotency_key);
  replacement_id := (public.save_purchase_order(NULL, jsonb_build_object(
    'notes', replacement_marker, 'vendor', old_po.vendor, 'status', 'draft'),
    jsonb_build_array(jsonb_build_object('product_id', target_product.id, 'product_name', target_product.product_name,
      'quantity_ordered', receipt.quantity_received, 'unit_cost_cents', unit_cost_cents, 'unit_size', old_line.unit_size)),
    actor_id, child_key || ':create:' || p_idempotency_key)->>'po_id')::uuid;
  PERFORM public.submit_purchase_order(replacement_id, actor_id, child_key || ':submit:' || p_idempotency_key);
  SELECT id INTO STRICT replacement_line FROM public.purchase_order_items WHERE purchase_order_id = replacement_id;
  PERFORM public.receive_po_items_with_excess_notice(jsonb_build_array(jsonb_build_object(
    'po_item_id', replacement_line, 'quantity', receipt.quantity_received, 'storage_location', receipt.storage_location,
    'condition', receipt.condition, 'lot_number', receipt.lot_number, 'notes', audit_link)),
    actor_id, child_key || ':receive:' || p_idempotency_key, false);

  IF (SELECT quantity_available FROM public.inventory WHERE product_id = source_product.id AND location = receipt.storage_location)
       IS DISTINCT FROM source_qty - receipt.quantity_received
     OR (SELECT quantity_available FROM public.inventory WHERE product_id = target_product.id AND location = receipt.storage_location)
       IS DISTINCT FROM target_qty + receipt.quantity_received
     OR EXISTS (SELECT 1 FROM public.inventory WHERE product_id IN (source_product.id, target_product.id)
       AND (quantity_prebooked <> 0 OR quantity_on_order <> 0))
     OR EXISTS (SELECT 1 FROM public.receiving_records WHERE id = receipt.id)
     OR (SELECT status FROM public.purchase_orders WHERE id = old_po.id) IS DISTINCT FROM 'cancelled'
     OR (SELECT status FROM public.purchase_orders WHERE id = replacement_id) IS DISTINCT FROM 'fully_received'
     OR (SELECT count(*) FROM public.receiving_records WHERE purchase_order_id = replacement_id
         AND product_id = target_product.id AND lot_number = receipt.lot_number
         AND quantity_received = receipt.quantity_received) <> 1 THEN
    RAISE EXCEPTION 'STAGING_SPLIT_RECONCILIATION_FAILED';
  END IF;
  SELECT jsonb_build_object('state','completed','receipt_id',r.id,'po_id',p.id,
    'po_number',p.po_number,'lot',r.lot_number,'quantity',r.quantity_received)
    INTO STRICT result FROM public.purchase_orders p
    JOIN public.receiving_records r ON r.purchase_order_id=p.id WHERE p.id=replacement_id;
  RETURN result;
END
$split$;

REVOKE ALL ON FUNCTION public.preview_staging_fixture_stock_split(uuid) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.split_staging_fixture_stock(uuid,uuid,uuid,numeric,text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.preview_staging_fixture_stock_split(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.split_staging_fixture_stock(uuid,uuid,uuid,numeric,text) TO authenticated;
NOTIFY pgrst, 'reload schema';
END;
$install$;
