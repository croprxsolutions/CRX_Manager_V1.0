-- Issue #2931. Return every part of a field boundary to Fields & Maps and the job field picker.
-- The legacy single boundary remains the fallback for a field with no canonical shape.
-- Reverse: scripts/smoke/field-maps-read-full-boundary-reverse.sql

DO $preflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure('public.get_fields_with_geojson(uuid)')) IS DISTINCT FROM '46f5feeb3675925bc9978f79de5eb172' THEN
    RAISE EXCEPTION 'FIELD_MAPS_READ_FULL_BOUNDARY_PREFLIGHT: public.get_fields_with_geojson(uuid) body drifted';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.get_fields_with_geojson(p_customer_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, customer_id uuid, field_name text, legal_description text, county text, state text, total_acres numeric, fsa_farm_number text, fsa_tract_number text, fsa_field_number text, crop_type text, soil_type text, irrigation boolean, notes text, is_active boolean, centroid_geojson text, boundary_geojson text, customer_name text, created_at timestamp with time zone, updated_at timestamp with time zone, parent_field_id uuid, child_count bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
#variable_conflict use_column
BEGIN
  -- Office staff only (active admin or sales rep); every other account is refused (row 11.4).
  PERFORM public.require_admin_or_sales_rep();

  RETURN QUERY
  SELECT f.id, f.customer_id, f.field_name, f.legal_description,
      f.county, f.state, f.total_acres,
      f.fsa_farm_number, f.fsa_tract_number, f.fsa_field_number,
      f.crop_type, f.soil_type, f.irrigation, f.notes, f.is_active,
      extensions.ST_AsGeoJSON(f.centroid)::text AS centroid_geojson,
      extensions.ST_AsGeoJSON(COALESCE(f.boundary_geom, f.boundary::extensions.geometry))::text AS boundary_geojson,
      c.farm_name AS customer_name, f.created_at, f.updated_at,
      f.parent_field_id,
      (SELECT count(*) FROM fields ch WHERE ch.parent_field_id = f.id) AS child_count
    FROM fields f LEFT JOIN customers c ON c.id = f.customer_id
    WHERE (p_customer_id IS NULL OR f.customer_id = p_customer_id)
    ORDER BY f.field_name, f.id;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_fields_with_geojson(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_fields_with_geojson(uuid) TO authenticated, service_role;

DO $postflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure('public.get_fields_with_geojson(uuid)')) IS DISTINCT FROM '38a4d857f02b8d7935adb5a8b968fe06' THEN
    RAISE EXCEPTION 'FIELD_MAPS_READ_FULL_BOUNDARY_POSTFLIGHT: public.get_fields_with_geojson(uuid) body drifted';
  END IF;
  IF (SELECT p.proconfig FROM pg_catalog.pg_proc p
      WHERE p.oid = to_regprocedure('public.get_fields_with_geojson(uuid)'))
      IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[] THEN
    RAISE EXCEPTION 'FIELD_MAPS_READ_FULL_BOUNDARY_POSTFLIGHT: public.get_fields_with_geojson(uuid) search_path drifted';
  END IF;
END;
$postflight$;
