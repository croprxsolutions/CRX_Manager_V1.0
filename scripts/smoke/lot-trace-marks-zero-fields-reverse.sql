-- Undo of 20270505230000_lot_trace_marks_zero_fields.sql. One transaction. Newest first: it refuses while any later migration is in
-- the ledger.
--
-- Puts back 20270505070000's body of Lot Trace. Changes no row but its own in the migration ledger.
-- caller-analysis: get_lot_application_trace :: LotTrace.tsx calls it signed in through lotRpc.traceLot; same argument and columns, grants untouched
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

DO $reverse_preflight$
DECLARE v_names text;
BEGIN
  -- No apply can come in between this check and the end.
  LOCK TABLE supabase_migrations.schema_migrations IN SHARE ROW EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = '20270505230000_lot_trace_marks_zero_fields') THEN
    RAISE EXCEPTION 'LOT_TRACE_FIELDS_REVERSE: 20270505230000 is not in the ledger, so what came later is unknown';
  END IF;
  -- Anything later may count on what this file takes back. A row's version is its stamp, or on production the time it was applied.
  SELECT string_agg(COALESCE(l.name, 'version ' || l.version), ', ' ORDER BY l.version) INTO v_names
    FROM supabase_migrations.schema_migrations l, supabase_migrations.schema_migrations me
   WHERE me.name = '20270505230000_lot_trace_marks_zero_fields' AND (l.version > me.version OR (l.name ~ '^[0-9]{14}_' AND l.name > me.name));
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'LOT_TRACE_FIELDS_REVERSE: later migrations are applied: %. Undo them first, newest first.', v_names;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_lot_application_trace(text)')
       AND md5(replace(p.prosrc, chr(13), '')) = '7d5bdae5b28d14126983e4cb1b017e38' AND p.prosecdef AND NOT p.proisstrict AND p.proparallel = 'u' AND p.provolatile = 's' AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres') THEN
    RAISE EXCEPTION 'LOT_TRACE_FIELDS_REVERSE: Lot Trace is not the body, mode, owner, setting or grants 20270505230000 left. Find out what changed it first.';
  END IF;
END
$reverse_preflight$;

CREATE OR REPLACE FUNCTION public.get_lot_application_trace(p_lot_number text)
 RETURNS TABLE(application_record_id uuid, record_number text, product_id uuid, product_name text, lot_number text, quantity_from_lot numeric, unit text, application_date date, customer_id uuid, customer_name text, applicator_id uuid, applicator_name text, field_names text, invoice_id uuid, source_receiving_record_id uuid, being_corrected boolean, lot_cleared boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role required';
  END IF;
  -- 2.5 (Mason, 2026-12-21): the search obeys the Lot Trace page switch, for live and archived records alike.
  IF NOT is_admin() AND EXISTS (SELECT 1 FROM profiles me WHERE me.id = auth.uid() AND 'lot-trace' = ANY (COALESCE(me.denied_pages, ARRAY[]::text[]))) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: lot-trace' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    ar.id,
    ar.record_number,
    arl.product_id,
    p.product_name,
    arl.lot_number,
    arl.quantity_from_lot,
    arl.unit,
    ar.application_date,
    ar.customer_id,
    c.farm_name AS customer_name,
    ar.applicator_id,
    COALESCE(ar.applicator_name, pr.full_name) AS applicator_name, -- D1: prefer the completion-time snapshot (N2-7 #106b); profiles is the legacy fallback.
    -- prefer the per-field acres rows; fall back to the legacy single application_records.field_id
    -- so single-field / legacy records (and blend records with no blend_ticket_fields) still answer
    -- "which field received this lot" (Codex P2).
    -- A cleared lot shows the field its record was filed with then, from the archived copy, by the name it had
    -- when that copy was archived (a record keeps no name when it is filed). A batch job's record (job_applied_record_id) also tells
    -- same-named fields of one customer apart; other records read as before.
    COALESCE(
      CASE WHEN arl.lot_cleared THEN (SELECT string_agg(public._field_trace_name(o.field_id, o.field_name, ar.customer_id), ', ' ORDER BY o.sort_order)
         FROM jsonb_to_recordset(arl.old_fields) AS o(field_id uuid, field_name text, sort_order integer)) END,
      (SELECT string_agg(CASE WHEN ar.job_applied_record_id IS NULL THEN f.field_name ELSE public._field_trace_name(f.id, NULL, ar.customer_id) END, ', ' ORDER BY arf.sort_order)
         FROM application_record_fields arf
         JOIN fields f ON f.id = arf.field_id
        WHERE NOT arl.lot_cleared AND arf.application_record_id = ar.id),
      (SELECT f2.field_name FROM fields f2 WHERE f2.id = ar.field_id)
    ) AS field_names,
    -- Invoiced status — report "invoiced" ONLY when an ACTIVE invoice still exists.
    --   * Job-sourced records stamp application_records.invoice_id (transfer_job_to_invoice),
    --     but void_invoice flips invoices.status WITHOUT clearing ar.invoice_id — so returning
    --     ar.invoice_id raw would show Invoiced=Yes for a voided/cancelled/soft-deleted invoice
    --     on a recall trace. Filter it through invoices with the active predicate (Codex P2).
    --   * Blend-sourced records never stamp ar.invoice_id (create_invoice_from_blend_ticket
    --     links via invoices.blend_ticket_id), so fall back to the most recent ACTIVE blend
    --     invoice so a billed blend ticket isn't misreported as not-invoiced (Codex P2).
    COALESCE(
      (SELECT i.id FROM invoices i
         WHERE i.id = CASE WHEN cur.id IS NULL THEN ar.invoice_id ELSE cur.invoice_id END
           AND i.status NOT IN ('voided', 'cancelled')
           AND i.deleted_at IS NULL),
      CASE WHEN ar.source_type = 'blend_ticket' THEN (
        SELECT i.id FROM invoices i
        WHERE i.blend_ticket_id = ar.source_id
          AND i.status NOT IN ('voided', 'cancelled')
          AND i.deleted_at IS NULL
        ORDER BY i.created_at DESC
        LIMIT 1
      ) END
    ) AS invoice_id,
    arl.source_receiving_record_id,
    COALESCE(CASE WHEN arl.lot_cleared THEN cur.being_corrected ELSE ar.being_corrected END, false),
    arl.lot_cleared
  FROM (
    SELECT l.application_record_id, l.product_id, l.lot_number, l.quantity_from_lot, l.unit, l.source_receiving_record_id,
           false AS lot_cleared, NULL::jsonb AS old_record, NULL::jsonb AS old_fields
      FROM application_record_lots l
    UNION ALL
    -- Field 2.5: a lot a correction cleared from a pass's record, or that went with a removed pass. A recall search finds
    -- every field and customer the lot was ever filed with (the latest copy of each), marked, unless that pass's record
    -- carries the same lot of the product again for the same field and customer.
    (SELECT DISTINCT ON (h.record->>'job_applied_record_id', x.product_id, h.record->>'field_id', h.record->>'customer_id')
           h.application_record_id, x.product_id, x.lot_number, x.quantity_from_lot, x.unit,
           (SELECT rr.id FROM receiving_records rr WHERE rr.id = x.source_receiving_record_id), true, h.record, h.fields
      FROM application_record_history h
      CROSS JOIN LATERAL jsonb_to_recordset(h.lots) AS x(product_id uuid, lot_number text, quantity_from_lot numeric,
                                                         unit text, source_receiving_record_id uuid)
     WHERE lower(btrim(x.lot_number)) = lower(btrim(p_lot_number))
       AND NOT EXISTS (SELECT 1 FROM application_record_lots l2 JOIN application_records r2 ON r2.id = l2.application_record_id
                        WHERE r2.job_applied_record_id = (h.record->>'job_applied_record_id')::uuid
                          AND r2.field_id IS NOT DISTINCT FROM (h.record->>'field_id')::uuid
                          AND r2.customer_id IS NOT DISTINCT FROM (h.record->>'customer_id')::uuid
                          AND l2.product_id = x.product_id AND lower(btrim(l2.lot_number)) = lower(btrim(x.lot_number)))
     ORDER BY h.record->>'job_applied_record_id', x.product_id, h.record->>'field_id', h.record->>'customer_id',
              h.archived_at DESC, h.id DESC)
  ) arl
  -- A live lot shows its record; a cleared lot shows the record as it was filed with that lot, never the corrected one
  -- (Sol r7 HIGH 1).
  CROSS JOIN LATERAL (
    SELECT r.* FROM application_records r WHERE NOT arl.lot_cleared AND r.id = arl.application_record_id
    UNION ALL
    SELECT (jsonb_populate_record(NULL::application_records, arl.old_record)).* WHERE arl.lot_cleared
  ) ar
  -- For a cleared lot, the pass's record now: only its correction mark and its invoice are read from it.
  LEFT JOIN LATERAL (
    SELECT r.id, r.being_corrected, r.invoice_id FROM application_records r
     WHERE arl.lot_cleared AND r.job_applied_record_id = (arl.old_record->>'job_applied_record_id')::uuid LIMIT 1
  ) cur ON true
  LEFT JOIN products p ON p.id = arl.product_id
  LEFT JOIN customers c ON c.id = ar.customer_id
  LEFT JOIN profiles pr ON pr.id = ar.applicator_id
  WHERE lower(btrim(arl.lot_number)) = lower(btrim(p_lot_number))
  ORDER BY ar.application_date DESC, ar.record_number, p.product_name;
END;
$function$;

DO $reverse_postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_lot_application_trace(text)')
       AND md5(replace(p.prosrc, chr(13), '')) = '14030617fd0a454b4ea520e74c49df3d' AND p.prosecdef AND NOT p.proisstrict AND p.proparallel = 'u' AND p.provolatile = 's' AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres') THEN
    RAISE EXCEPTION 'LOT_TRACE_FIELDS_REVERSE: Lot Trace is not as 20270505070000 left it';
  END IF;
END
$reverse_postflight$;

DELETE FROM supabase_migrations.schema_migrations WHERE name = '20270505230000_lot_trace_marks_zero_fields';
COMMIT;
