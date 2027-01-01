-- Undo of 20270507060000_logbook_one_farm.sql. One transaction. Newest first: it refuses while any later migration is in the ledger.
--
-- Puts back 20270506100000's body of the By Customer logbook, so a shared record again names every farm, field and invoice on it beside
-- the whole record's acres and amounts. Changes no spray record. Takes its own row out of the migration ledger. It refuses when the
-- logbook's body, mode, owner, setting or grants changed since.
-- GOES WITH IT: the screen from before this migration, src/components/reports/LogbookReport.tsx, goes back first. Over this body the
-- note and the "(part, if shared)" headings of the By Customer tab, its CSV and its PDF are not true.
-- caller-analysis: get_logbook_by_customer :: LogbookReport.tsx calls it signed in; same arguments and columns, grants untouched
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

DO $reverse_preflight$
DECLARE v_names text;
BEGIN
  -- No apply can come in between this check and the end.
  LOCK TABLE supabase_migrations.schema_migrations IN SHARE ROW EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = '20270507060000_logbook_one_farm') THEN
    RAISE EXCEPTION 'LOGBOOK_ONE_FARM_REVERSE: 20270507060000 is not in the ledger, so what came later is unknown';
  END IF;
  -- Anything later may count on what this file takes back. A row's version is its stamp, or on production the time it was applied.
  SELECT string_agg(COALESCE(l.name, 'version ' || l.version), ', ' ORDER BY l.version) INTO v_names
    FROM supabase_migrations.schema_migrations l, supabase_migrations.schema_migrations me
   WHERE me.name = '20270507060000_logbook_one_farm' AND (l.version > me.version OR (l.name ~ '^[0-9]{14}_' AND l.name > me.name));
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'LOGBOOK_ONE_FARM_REVERSE: later migrations are applied: %. Undo them first, newest first.', v_names;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_logbook_by_customer(uuid,date,date)')
       AND md5(replace(p.prosrc, chr(13), '')) = '36c0b36a9c721ea16ad1d6c6eb9e1631'
       AND NOT p.prosecdef AND NOT p.proisstrict AND p.proparallel = 'u' AND p.provolatile = 's' AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres') THEN
    RAISE EXCEPTION 'LOGBOOK_ONE_FARM_REVERSE: the logbook is not the body, mode, owner, setting or grants 20270507060000 left. Find out what changed it first.';
  END IF;
END
$reverse_preflight$;

CREATE OR REPLACE FUNCTION public.get_logbook_by_customer(p_customer_id uuid, p_start_date date, p_end_date date)
 RETURNS TABLE(record_id uuid, record_number text, application_date date, application_time time without time zone, customer_name text, applicator_name text, field_name text, field_legal_description text, total_acres numeric, total_volume numeric, total_volume_unit text, vehicle_name text, vehicle_type text, vehicle_registration text, weather_conditions jsonb, product_data jsonb, invoice_number text, season integer, source_type text, created_at timestamp with time zone, being_corrected boolean)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
BEGIN
  -- KI-119 (Mason, 2026-11-19): admins, and sales reps without Reports hidden, only.
  PERFORM public._require_page_access('reports');
  RETURN QUERY
  SELECT
    ar.id, ar.record_number, ar.application_date, ar.application_time,
    NULLIF(concat_ws(', ', c.farm_name, other_farms.names), ''), COALESCE(ar.applicator_name, p.full_name), -- D1: prefer the completion-time snapshot (N2-7 #106b); profiles is the legacy fallback.
    CASE WHEN sprayed.field_count > 0 THEN sprayed.names ELSE f.field_name END,
    CASE WHEN sprayed.field_count > 0 THEN sprayed.legal_descriptions ELSE f.legal_description END,
    ar.total_acres, ar.total_volume, ar.total_volume_unit,
    v.vehicle_name, v.vehicle_type, registration.registration,
    ar.weather_conditions, ar.product_data, COALESCE(billed.numbers, inv.invoice_number),
    ar.season, ar.source_type, ar.created_at, ar.being_corrected
  FROM public.application_records ar
  LEFT JOIN public.customers c ON c.id = ar.customer_id
  LEFT JOIN public.profiles p ON p.id = ar.applicator_id
  LEFT JOIN public.fields f ON f.id = ar.field_id
  -- Every other farm that owns one of the record's fields, in the record's order.
  LEFT JOIN LATERAL (
    SELECT string_agg(d.farm_name, ', ' ORDER BY d.place, d.first_field, d.farm_name) AS names
      FROM (SELECT owner.farm_name, min(arf.sort_order) AS place, min(sf.field_name) AS first_field
              FROM public.application_record_fields arf
              JOIN public.fields sf ON sf.id = arf.field_id
              JOIN public.customers owner ON owner.id = sf.customer_id
             WHERE arf.application_record_id = ar.id AND sf.customer_id IS DISTINCT FROM ar.customer_id
             GROUP BY owner.id, owner.farm_name) d
  ) other_farms ON true
  -- #3807: every field on the record; field_id is the answer only for an older record with no field rows.
  LEFT JOIN LATERAL (
    SELECT count(*) AS field_count,
           CASE WHEN count(*) = 1 THEN min(sf.field_name)
                ELSE string_agg(sf.field_name || CASE
                  -- No acres were entered for this field on the ticket: its whole size was filed, so name it without acres.
                  WHEN arf.acres > 0 AND ar.source_type = 'blend_ticket' AND EXISTS (SELECT 1 FROM public.blend_ticket_fields btf
                       WHERE btf.blend_ticket_id = ar.source_id AND btf.field_id = arf.field_id
                         AND btf.actual_acres IS NULL AND btf.planned_acres IS NULL) THEN ''
                  ELSE ' (' || trim_scale(round(arf.acres, 4)) || ' ac)' END, ', ' ORDER BY arf.sort_order, sf.field_name, arf.id)
           END AS names,
           CASE WHEN count(*) = 1 THEN min(sf.legal_description)
                ELSE string_agg(sf.field_name || ': ' || NULLIF(btrim(sf.legal_description), ''), '; ' ORDER BY arf.sort_order, sf.field_name, arf.id)
           END AS legal_descriptions
      FROM public.application_record_fields arf
      JOIN public.fields sf ON sf.id = arf.field_id
     WHERE arf.application_record_id = ar.id
  ) sprayed ON true
  LEFT JOIN public.vehicles v ON v.id = ar.vehicle_id
  LEFT JOIN public._logbook_vehicle_registrations() registration ON registration.vehicle_id = v.id
  LEFT JOIN public.invoices inv ON inv.id = ar.invoice_id
  -- Every invoice of the same bill that still counts.
  LEFT JOIN LATERAL (
    SELECT string_agg(i.invoice_number, ', ' ORDER BY i.invoice_number) AS numbers
      FROM public.invoices i
     WHERE i.invoice_group_id = inv.invoice_group_id AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled')
  ) billed ON true
  WHERE (ar.customer_id = p_customer_id
         OR EXISTS (SELECT 1 FROM public.application_record_fields arf JOIN public.fields owned ON owned.id = arf.field_id
                     WHERE arf.application_record_id = ar.id AND owned.customer_id = p_customer_id))
    AND ar.application_date >= p_start_date
    AND ar.application_date <= p_end_date
  ORDER BY ar.application_date DESC, ar.application_time DESC NULLS LAST;
END;
$function$;

DO $reverse_postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_logbook_by_customer(uuid,date,date)')
       AND md5(replace(p.prosrc, chr(13), '')) = 'dc24492e7f351e00b18c7e7cf7b31269'
       AND NOT p.prosecdef AND NOT p.proisstrict AND p.proparallel = 'u' AND p.provolatile = 's' AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres') THEN
    RAISE EXCEPTION 'LOGBOOK_ONE_FARM_REVERSE: the logbook is not as 20270506100000 left it';
  END IF;
END
$reverse_postflight$;

DELETE FROM supabase_migrations.schema_migrations WHERE name = '20270507060000_logbook_one_farm';
COMMIT;
