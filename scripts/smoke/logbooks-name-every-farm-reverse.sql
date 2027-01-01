-- Undo of 20270506100000_logbooks_name_every_farm.sql. One transaction. Newest first: it refuses while any later migration is in the ledger.
--
-- Puts back 20270503140000's bodies of the four logbooks: a record is again in its own customer's logbook only, names that farm only,
-- its fields without acres, and one invoice. Changes no spray record. Takes its own row out of the migration ledger. It refuses when a
-- logbook's mode, setting or grants changed since. To undo 20270503140000 too (logbook-multi-field-reverse.sql), run this file first.
-- caller-analysis: get_logbook_by_applicator :: LogbookReport.tsx calls it signed in; same arguments and columns, grants untouched
-- caller-analysis: get_logbook_by_customer :: same as above
-- caller-analysis: get_logbook_by_field :: same as above
-- caller-analysis: get_logbook_faa :: same as above
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

DO $reverse_preflight$
DECLARE v_names text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = '20270506100000_logbooks_name_every_farm') THEN
    RAISE EXCEPTION 'LOGBOOK_FARMS_REVERSE: 20270506100000 is not in the ledger, so what came later is unknown';
  END IF;
  -- Anything later may count on what this file takes back. A row's version is its stamp, or on production the time it was applied.
  SELECT string_agg(COALESCE(l.name, 'version ' || l.version), ', ' ORDER BY l.version) INTO v_names
    FROM supabase_migrations.schema_migrations l, supabase_migrations.schema_migrations me
   WHERE me.name = '20270506100000_logbooks_name_every_farm' AND (l.version > me.version OR (l.name ~ '^[0-9]{14}_' AND l.name > me.name));
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'LOGBOOK_FARMS_REVERSE: later migrations are applied: %. Undo them first, newest first.', v_names;
  END IF;
  IF (SELECT count(*) FROM (VALUES
        ('public.get_logbook_by_applicator(uuid,date,date)', '6074433eace8c1af866954d7fb858bdd'),
        ('public.get_logbook_by_customer(uuid,date,date)', 'dc24492e7f351e00b18c7e7cf7b31269'),
        ('public.get_logbook_by_field(uuid,date,date)', 'ff4eb766d07d33bf3fd686def52df854'),
        ('public.get_logbook_faa(date,date)', 'e69a3ca7b468fc3c171b429b5ead6977')) AS pin(sig, body_md5)
      JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE md5(replace(p.prosrc, chr(13), '')) = pin.body_md5 AND NOT p.prosecdef AND p.provolatile = 's' AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres') <> 4 THEN
    RAISE EXCEPTION 'LOGBOOK_FARMS_REVERSE: a logbook is not the body, mode, setting or grants 20270506100000 left. Find out what changed it first.';
  END IF;
END
$reverse_preflight$;

CREATE OR REPLACE FUNCTION public.get_logbook_by_applicator(p_applicator_id uuid, p_start_date date, p_end_date date)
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
    c.farm_name, COALESCE(ar.applicator_name, p.full_name), -- D1: prefer the completion-time snapshot (N2-7 #106b); profiles is the legacy fallback.
    CASE WHEN sprayed.field_count > 0 THEN sprayed.names ELSE f.field_name END,
    CASE WHEN sprayed.field_count > 0 THEN sprayed.legal_descriptions ELSE f.legal_description END,
    ar.total_acres, ar.total_volume, ar.total_volume_unit,
    v.vehicle_name, v.vehicle_type, registration.registration,
    ar.weather_conditions, ar.product_data, inv.invoice_number,
    ar.season, ar.source_type, ar.created_at, ar.being_corrected
  FROM public.application_records ar
  LEFT JOIN public.customers c ON c.id = ar.customer_id
  LEFT JOIN public.profiles p ON p.id = ar.applicator_id
  LEFT JOIN public.fields f ON f.id = ar.field_id
  -- #3807: every field on the record; field_id is the answer only for an older record with no field rows.
  LEFT JOIN LATERAL (
    SELECT count(*) AS field_count,
           CASE WHEN count(*) = 1 THEN min(sf.field_name)
                ELSE string_agg(sf.field_name || CASE WHEN arf.acres = 0 THEN ' (0 acres)' ELSE '' END, ', ' ORDER BY arf.sort_order, sf.field_name, arf.id)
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
  WHERE ar.applicator_id = p_applicator_id
    AND ar.application_date >= p_start_date
    AND ar.application_date <= p_end_date
  ORDER BY ar.application_date DESC, ar.application_time DESC NULLS LAST;
END;
$function$;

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
    c.farm_name, COALESCE(ar.applicator_name, p.full_name), -- D1: prefer the completion-time snapshot (N2-7 #106b); profiles is the legacy fallback.
    CASE WHEN sprayed.field_count > 0 THEN sprayed.names ELSE f.field_name END,
    CASE WHEN sprayed.field_count > 0 THEN sprayed.legal_descriptions ELSE f.legal_description END,
    ar.total_acres, ar.total_volume, ar.total_volume_unit,
    v.vehicle_name, v.vehicle_type, registration.registration,
    ar.weather_conditions, ar.product_data, inv.invoice_number,
    ar.season, ar.source_type, ar.created_at, ar.being_corrected
  FROM public.application_records ar
  LEFT JOIN public.customers c ON c.id = ar.customer_id
  LEFT JOIN public.profiles p ON p.id = ar.applicator_id
  LEFT JOIN public.fields f ON f.id = ar.field_id
  -- #3807: every field on the record; field_id is the answer only for an older record with no field rows.
  LEFT JOIN LATERAL (
    SELECT count(*) AS field_count,
           CASE WHEN count(*) = 1 THEN min(sf.field_name)
                ELSE string_agg(sf.field_name || CASE WHEN arf.acres = 0 THEN ' (0 acres)' ELSE '' END, ', ' ORDER BY arf.sort_order, sf.field_name, arf.id)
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
  WHERE ar.customer_id = p_customer_id
    AND ar.application_date >= p_start_date
    AND ar.application_date <= p_end_date
  ORDER BY ar.application_date DESC, ar.application_time DESC NULLS LAST;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_logbook_by_field(p_field_id uuid, p_start_date date, p_end_date date)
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
    c.farm_name, COALESCE(ar.applicator_name, p.full_name), f.field_name, f.legal_description, -- D1: prefer the completion-time snapshot (N2-7 #106b); profiles is the legacy fallback.
    CASE WHEN NOT filed.several_fields THEN COALESCE(ar.total_acres, filed.acres)
         -- No acres were entered for this field on the ticket: its whole size was filed, so show the acres as not known.
         WHEN filed.acres > 0 AND ar.source_type = 'blend_ticket' AND EXISTS (SELECT 1 FROM public.blend_ticket_fields btf
              WHERE btf.blend_ticket_id = ar.source_id AND btf.field_id = p_field_id
                AND btf.actual_acres IS NULL AND btf.planned_acres IS NULL) THEN NULL
         ELSE filed.acres END,
    ar.total_volume, ar.total_volume_unit,
    v.vehicle_name, v.vehicle_type, registration.registration,
    ar.weather_conditions, ar.product_data, inv.invoice_number,
    ar.season, ar.source_type, ar.created_at, ar.being_corrected
  -- #3807: this field's records, one row each. Keep in step with get_field_dashboard.
  FROM (
    SELECT arf.application_record_id, arf.acres,
           EXISTS (SELECT 1 FROM public.application_record_fields other
                    WHERE other.application_record_id = arf.application_record_id AND other.field_id <> arf.field_id) AS several_fields
      FROM public.application_record_fields arf
     WHERE arf.field_id = p_field_id
    UNION ALL
    -- An older record with no field rows.
    SELECT old.id, old.total_acres, false
      FROM public.application_records old
     WHERE old.field_id = p_field_id
       AND NOT EXISTS (SELECT 1 FROM public.application_record_fields arf WHERE arf.application_record_id = old.id)
  ) filed
  JOIN public.application_records ar ON ar.id = filed.application_record_id
  LEFT JOIN public.customers c ON c.id = ar.customer_id
  LEFT JOIN public.profiles p ON p.id = ar.applicator_id
  LEFT JOIN public.fields f ON f.id = p_field_id
  LEFT JOIN public.vehicles v ON v.id = ar.vehicle_id
  LEFT JOIN public._logbook_vehicle_registrations() registration ON registration.vehicle_id = v.id
  LEFT JOIN public.invoices inv ON inv.id = ar.invoice_id
  WHERE ar.application_date >= p_start_date
    AND ar.application_date <= p_end_date
  ORDER BY ar.application_date DESC, ar.application_time DESC NULLS LAST;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_logbook_faa(p_start_date date, p_end_date date)
 RETURNS TABLE(record_id uuid, record_number text, application_date date, application_time time without time zone, customer_name text, applicator_name text, applicator_license text, faa_certificate text, field_name text, field_legal_description text, field_county text, field_state text, total_acres numeric, total_volume numeric, total_volume_unit text, vehicle_name text, vehicle_registration text, vehicle_category text, weather_conditions jsonb, product_data jsonb, invoice_number text, season integer, created_at timestamp with time zone, being_corrected boolean)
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
    c.farm_name, COALESCE(ar.applicator_name, p.full_name), COALESCE(ar.applicator_license_number, p.applicator_license_number), p.faa_certificate_number, -- D1: prefer the completion-time snapshot (N2-7 #106b); profiles is the legacy fallback.
    CASE WHEN sprayed.field_count > 0 THEN sprayed.names ELSE f.field_name END,
    CASE WHEN sprayed.field_count > 0 THEN sprayed.legal_descriptions ELSE f.legal_description END,
    CASE WHEN sprayed.field_count > 0 THEN sprayed.counties ELSE f.county END,
    CASE WHEN sprayed.field_count > 0 THEN sprayed.states ELSE f.state END,
    ar.total_acres, ar.total_volume, ar.total_volume_unit,
    v.vehicle_name, registration.registration, v.category,
    ar.weather_conditions, ar.product_data, inv.invoice_number,
    ar.season, ar.created_at, ar.being_corrected
  FROM public.application_records ar
  INNER JOIN public.vehicles v ON v.id = ar.vehicle_id AND v.vehicle_type = 'air'
  LEFT JOIN public._logbook_vehicle_registrations() registration ON registration.vehicle_id = v.id
  LEFT JOIN public.customers c ON c.id = ar.customer_id
  LEFT JOIN public.profiles p ON p.id = ar.applicator_id
  LEFT JOIN public.fields f ON f.id = ar.field_id
  -- #3807: every field on the record; field_id is the answer only for an older record with no field rows.
  LEFT JOIN LATERAL (
    SELECT count(*) AS field_count,
           CASE WHEN count(*) = 1 THEN min(sf.field_name)
                ELSE string_agg(sf.field_name || CASE WHEN arf.acres = 0 THEN ' (0 acres)' ELSE '' END, ', ' ORDER BY arf.sort_order, sf.field_name, arf.id)
           END AS names,
           CASE WHEN count(*) = 1 THEN min(sf.legal_description)
                ELSE string_agg(sf.field_name || ': ' || NULLIF(btrim(sf.legal_description), ''), '; ' ORDER BY arf.sort_order, sf.field_name, arf.id)
           END AS legal_descriptions,
           -- One county and state: as filed on the field. Fields in different places, or with no county: county lists each
           -- place as "county state" with whichever is on file, and state stays blank because the list already carries it.
           CASE WHEN count(*) = 1 OR (count(DISTINCT place.label) = 1 AND min(place.county) IS NOT NULL) THEN min(place.county)
                ELSE string_agg(DISTINCT place.label, ', ') END AS counties,
           CASE WHEN count(*) = 1 OR (count(DISTINCT place.label) = 1 AND min(place.county) IS NOT NULL) THEN min(place.state)
           END AS states
      FROM public.application_record_fields arf
      JOIN public.fields sf ON sf.id = arf.field_id
      CROSS JOIN LATERAL (
        SELECT NULLIF(btrim(sf.county), '') AS county, NULLIF(btrim(sf.state), '') AS state,
               NULLIF(btrim(concat_ws(' ', btrim(sf.county), btrim(sf.state))), '') AS label
      ) place
     WHERE arf.application_record_id = ar.id
  ) sprayed ON true
  LEFT JOIN public.invoices inv ON inv.id = ar.invoice_id
  WHERE ar.application_date >= p_start_date
    AND ar.application_date <= p_end_date
  ORDER BY ar.application_date DESC, ar.application_time DESC NULLS LAST;
END;
$function$;

DO $reverse_postflight$
BEGIN
  IF (SELECT count(*) FROM (VALUES
        ('public.get_logbook_by_applicator(uuid,date,date)', 'cf9f0bcb67cedd8e7b8bf7392d996919'),
        ('public.get_logbook_by_customer(uuid,date,date)', '7d578b364515c0a0b935de363e96ee99'),
        ('public.get_logbook_by_field(uuid,date,date)', 'dc54ff2b61f55572b2cc8a0a426a8886'),
        ('public.get_logbook_faa(date,date)', '1e09297d77c99dde2151765883819fcb')) AS pin(sig, body_md5)
      JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE md5(replace(p.prosrc, chr(13), '')) = pin.body_md5 AND NOT p.prosecdef AND p.provolatile = 's' AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres') <> 4 THEN
    RAISE EXCEPTION 'LOGBOOK_FARMS_REVERSE: a logbook is not as 20270503140000 left it';
  END IF;
END
$reverse_postflight$;

DELETE FROM supabase_migrations.schema_migrations WHERE name = '20270506100000_logbooks_name_every_farm';
COMMIT;
