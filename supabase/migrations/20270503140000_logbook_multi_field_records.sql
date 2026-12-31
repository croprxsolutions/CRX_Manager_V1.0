-- One application on several fields shows on every one of them, with that field's own acres (#3807).
-- Contract: docs/plans/2026-12-25-logbook-multi-field-CONTRACT.md. Apply status: docs/reference/migrations.d/.
--
-- WHY: application_records.field_id holds only the first field; application_record_fields holds them all. The By Field
--   logbook and the Field Dashboard looked at field_id alone, so a job on three fields showed under the first one only,
--   with the whole job's acres. The other three logbooks named only the first field.
-- WHAT (five reads re-created from 20270502010000; nothing is stored, and inputs, columns, security mode, search_path,
--   owner, grants and access checks are unchanged):
--   * get_logbook_by_field, get_field_dashboard: found through the field rows. Two or more field rows: the field's own
--     acres. One, or none (an older record, found through field_id): the record's total, as before.
--   * A field recorded with 0 acres stays listed, showing 0, and is named "(0 acres)" beside the others. The stored 0 can
--     mean "not sprayed" or "acres left blank", so no field is hidden on a guess.
--   * A blend ticket on several fields files a field's whole size when nobody entered its acres. That field shows no acres
--     instead. The ticket's fields are locked once it is filed (enforce_blend_ticket_fields_downstream_lock), so the answer
--     cannot change later.
--   * get_logbook_by_customer, _by_applicator, _faa: still one row per record with its total acres; every field is named.
--   Volume, products, weather and notes stay as filed for the whole record.
-- rls: no table or policy changes. The logbooks still run as the caller; admins and sales reps read every field row.
-- caller-analysis: LogbookReport.tsx and FieldDashboard.tsx are the only callers; both read the same columns and keys.
-- UNDO: scripts/smoke/logbook-multi-field-reverse.sql (puts the five earlier bodies back).
-- PROOF: scripts/smoke/prove-logbook-multi-field-real-schema.mjs

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE logbook_multi_field_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $tx$
BEGIN
  -- Statement by statement (autocommit) the marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.logbook_multi_field_tx') IS NULL THEN
    RAISE EXCEPTION 'LOGBOOK_MULTI_FIELD_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  -- Keep this a second IF: joined with OR it fails on the missing table instead.
  IF (SELECT transaction_id FROM pg_temp.logbook_multi_field_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'LOGBOOK_MULTI_FIELD_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
END
$tx$;

-- Everything about the five functions except their bodies, to compare at the end.
CREATE TEMP TABLE logbook_multi_field_before ON COMMIT DROP AS
SELECT x.sig, x.md5, p.oid, p.prosrc, p.prosecdef, p.provolatile, p.proconfig, p.proowner, p.proacl,
       ROW(p.procost, p.prorows, p.proparallel, p.proisstrict, p.proleakproof)::text AS options,
       pg_get_function_arguments(p.oid) AS args, pg_get_function_result(p.oid) AS result
  FROM (VALUES
    ('public.get_logbook_by_applicator(uuid,date,date)', '13e0e462dd85d507b5c6de2cdca927dd'),
    ('public.get_logbook_by_customer(uuid,date,date)', '92a1adad6538d6009d72e08a23e5ac3c'),
    ('public.get_logbook_by_field(uuid,date,date)', '1bcb25f9dd1594ef47f3ea708a900613'),
    ('public.get_logbook_faa(date,date)', '4b9212597603be34e3d5d3951d62a19f'),
    ('public.get_field_dashboard(uuid,integer)', 'c032b6392f2a90d64ac97cd06b4ba8fa')
  ) AS x(sig, md5)
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure(x.sig);

DO $preflight$
DECLARE
  v_fn record;
BEGIN
  FOR v_fn IN SELECT * FROM pg_temp.logbook_multi_field_before LOOP
    IF v_fn.oid IS NULL OR md5(replace(v_fn.prosrc, chr(13), '')) IS DISTINCT FROM v_fn.md5 THEN
      RAISE EXCEPTION 'LOGBOOK_MULTI_FIELD_PREFLIGHT: % is not the reviewed 20270502010000 body (or this file is already applied)', v_fn.sig;
    END IF;
  END LOOP;
END
$preflight$;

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

CREATE OR REPLACE FUNCTION public.get_field_dashboard(p_field_id uuid, p_season integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_season integer;
  v_field jsonb;
  v_summary jsonb;
  v_records jsonb;
  v_activity jsonb;
BEGIN
  -- Office staff only (active admin or sales rep); every other account is refused (row 11.4).
  PERFORM public.require_admin_or_sales_rep();
  v_season := COALESCE(p_season, current_season());

  SELECT jsonb_build_object(
    'id', f.id,
    'customer_id', f.customer_id,
    'field_name', f.field_name,
    'legal_description', f.legal_description,
    'county', f.county,
    'state', f.state,
    'total_acres', f.total_acres,
    'crop_type', f.crop_type,
    'soil_type', f.soil_type,
    'irrigation', f.irrigation,
    'fsa_farm_number', f.fsa_farm_number,
    'fsa_tract_number', f.fsa_tract_number,
    'fsa_field_number', f.fsa_field_number,
    'notes', f.notes,
    'is_active', f.is_active,
    'centroid_geojson', ST_AsGeoJSON(f.centroid)::text,
    'boundary_geojson', ST_AsGeoJSON(f.boundary)::text,
    'created_at', f.created_at,
    'updated_at', f.updated_at,
    'customer_name', c.farm_name,
    'billing_defaults', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', bd.id,
        'customer_id', bd.customer_id,
        'split_pct', bd.split_pct,
        'is_primary', bd.is_primary,
        'notes', bd.notes,
        'price_override_cents', bd.price_override_cents,
        'pricing_note', bd.pricing_note,
        'customer_name', bc.farm_name
      ) ORDER BY bd.is_primary DESC, bc.farm_name)
      FROM field_billing_defaults bd
      JOIN customers bc ON bc.id = bd.customer_id
      WHERE bd.field_id = f.id
    ), '[]'::jsonb)
  ) INTO v_field
  FROM fields f
  LEFT JOIN customers c ON c.id = f.customer_id
  WHERE f.id = p_field_id;

  IF v_field IS NULL THEN
    RAISE EXCEPTION 'Field not found: %', p_field_id;
  END IF;

  -- #3807: this field's records, one row each, with this field's acres. The season figures and the list below both come
  -- from these rows. Keep in step with get_logbook_by_field.
  WITH filed AS (
    SELECT arf.application_record_id, arf.acres,
           EXISTS (SELECT 1 FROM application_record_fields other
                    WHERE other.application_record_id = arf.application_record_id AND other.field_id <> arf.field_id) AS several_fields
      FROM application_record_fields arf
     WHERE arf.field_id = p_field_id
    UNION ALL
    -- An older record with no field rows.
    SELECT old.id, old.total_acres, false
      FROM application_records old
     WHERE old.field_id = p_field_id
       AND NOT EXISTS (SELECT 1 FROM application_record_fields arf WHERE arf.application_record_id = old.id)
  ), treated AS (
    SELECT ar.*,
           CASE WHEN NOT filed.several_fields THEN COALESCE(ar.total_acres, filed.acres)
                -- No acres were entered for this field on the ticket: its whole size was filed, so show the acres as not known.
                WHEN filed.acres > 0 AND ar.source_type = 'blend_ticket' AND EXISTS (SELECT 1 FROM blend_ticket_fields btf
                     WHERE btf.blend_ticket_id = ar.source_id AND btf.field_id = p_field_id
                       AND btf.actual_acres IS NULL AND btf.planned_acres IS NULL) THEN NULL
                ELSE filed.acres END AS field_acres
      FROM filed
      JOIN application_records ar ON ar.id = filed.application_record_id
     WHERE ar.season = v_season
  )
  SELECT jsonb_build_object(
    'total_applications', count(*)::integer,
    'total_acres_treated', COALESCE(sum(ar.field_acres), 0),
    'distinct_products', COALESCE((
      SELECT count(DISTINCT elem->>'product_name')::integer
      FROM treated ar2,
           jsonb_array_elements(ar2.product_data) elem
    ), 0),
    'season', v_season
  ), COALESCE(jsonb_agg(jsonb_build_object(
    'id', ar.id,
    'record_number', ar.record_number,
    'application_date', ar.application_date,
    'application_time', ar.application_time,
    'total_acres', ar.field_acres,
    'total_volume', ar.total_volume,
    'total_volume_unit', ar.total_volume_unit,
    'product_data', ar.product_data,
    'weather_conditions', ar.weather_conditions,
    'notes', ar.notes,
    'source_type', ar.source_type,
    'source_id', ar.source_id,
    'applicator_name', COALESCE(ar.applicator_name, p.full_name, 'Unknown'), -- D1: prefer the completion-time snapshot (N2-7 #106b); profiles is the legacy fallback.
    'vehicle_name', v.vehicle_name,
    'being_corrected', ar.being_corrected
  ) ORDER BY ar.application_date DESC, ar.application_time DESC), '[]'::jsonb)
  INTO v_summary, v_records
  FROM treated ar
  LEFT JOIN profiles p ON p.id = ar.applicator_id
  LEFT JOIN vehicles v ON v.id = ar.vehicle_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', af.id,
    'event_type', af.event_type,
    'description', af.description,
    'performed_by_name', COALESCE(p.full_name, 'System'),
    'created_at', af.created_at
  ) ORDER BY af.created_at DESC), '[]'::jsonb)
  INTO v_activity
  FROM (
    SELECT * FROM activity_feed
    WHERE related_entity_type = 'field' AND related_entity_id = p_field_id
      AND NOT public._activity_row_hidden_from_caller(event_type, related_entity_type)
    ORDER BY created_at DESC
    LIMIT 10
  ) af
  LEFT JOIN profiles p ON p.id = af.performed_by;

  RETURN jsonb_build_object(
    'field', v_field,
    'season_summary', v_summary,
    'application_records', v_records,
    'recent_activity', v_activity
  );
END;
$function$;

DO $postflight$
DECLARE
  v_fn record;
BEGIN
  FOR v_fn IN SELECT * FROM pg_temp.logbook_multi_field_before LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p
        WHERE p.oid = v_fn.oid AND p.prosrc <> v_fn.prosrc AND p.prosecdef = v_fn.prosecdef AND p.provolatile = v_fn.provolatile
          AND p.proconfig = v_fn.proconfig AND p.proowner = v_fn.proowner AND p.proacl IS NOT DISTINCT FROM v_fn.proacl
          AND ROW(p.procost, p.prorows, p.proparallel, p.proisstrict, p.proleakproof)::text = v_fn.options
          AND pg_get_function_arguments(p.oid) = v_fn.args AND pg_get_function_result(p.oid) = v_fn.result) THEN
      RAISE EXCEPTION 'LOGBOOK_MULTI_FIELD_POSTFLIGHT: % changed more than its body', v_fn.sig;
    END IF;
    IF has_function_privilege('anon', v_fn.oid, 'EXECUTE') OR NOT has_function_privilege('authenticated', v_fn.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'LOGBOOK_MULTI_FIELD_POSTFLIGHT: % has the wrong grants', v_fn.sig;
    END IF;
  END LOOP;
END
$postflight$;
