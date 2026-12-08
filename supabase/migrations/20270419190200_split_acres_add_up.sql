-- #2917 / #1933 (Mason, 2026-12-06, Sol round 4 on the unit gaps branch): a split field's payer acres were each
-- rounded to two places on their own, so a 100.01-acre field split 50/50 billed 50.01 + 50.01 acres. Each field's
-- payer acres now add up to its applied acres: shares round down to the hundredth and the leftover hundredths go to the
-- largest remainders. derive_customer_shares_from_fields is re-emitted from 20261023090000 with only that change;
-- CREATE OR REPLACE keeps its owner and grants, and the postflight checks them. No rows are written.
-- Recovery: re-emit the 20261023090000 body (md5 de9703b6a4bd4d02d32308a53ee89f54) in a reviewed migration.

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname = 'derive_customer_shares_from_fields') <> 1
     OR COALESCE((SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
          WHERE oid = to_regprocedure('public.derive_customer_shares_from_fields(uuid[],jsonb)')), '') <> 'de9703b6a4bd4d02d32308a53ee89f54' THEN
    RAISE EXCEPTION 'SPLIT_ACRES_ADD_UP_PREFLIGHT: derive_customer_shares_from_fields has drifted from 20261023090000';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.derive_customer_shares_from_fields(p_field_ids uuid[], p_applied_acres_map jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb;
BEGIN
  -- Office staff only (active admin or sales rep); every other account is refused (row 11.4).
  PERFORM public.require_admin_or_sales_rep();
  WITH field_data AS (
    SELECT
      f.id           AS field_id,
      f.field_name,
      f.customer_id  AS field_owner_id,
      f.total_acres,
      f.crop_type,
      COALESCE(
        (p_applied_acres_map ->> f.id::text)::numeric,
        f.total_acres
      ) AS applied_acres
    FROM fields f
    WHERE f.id = ANY(p_field_ids)
  ),
  billing_split AS (
    SELECT
      fd.field_id, fd.field_name, fd.applied_acres, fd.total_acres,
      fbd.customer_id, c.farm_name AS customer_name, c.assigned_tier AS tier,
      fbd.split_pct, fbd.is_primary,
      fbd.price_override_cents, fbd.pricing_note,
      false AS used_fallback
    FROM field_data fd
    JOIN field_billing_defaults fbd ON fbd.field_id = fd.field_id
    JOIN customers c               ON c.id        = fbd.customer_id
  ),
  billing_fallback AS (
    SELECT
      fd.field_id, fd.field_name, fd.applied_acres, fd.total_acres,
      fd.field_owner_id AS customer_id, c.farm_name AS customer_name, c.assigned_tier AS tier,
      100.0 AS split_pct, true AS is_primary,
      NULL::bigint AS price_override_cents, NULL::text AS pricing_note,
      true AS used_fallback
    FROM field_data fd
    JOIN customers c ON c.id = fd.field_owner_id
    WHERE NOT EXISTS (SELECT 1 FROM field_billing_defaults fbd WHERE fbd.field_id = fd.field_id)
  ),
  combined_raw AS (
    SELECT * FROM billing_split UNION ALL SELECT * FROM billing_fallback
  ),
  -- #2917 / #1933 (Mason, 2026-12-06): each field's payer acres add up to the field's applied acres at two places.
  -- Every payer gets its share rounded down to the hundredth; the leftover hundredths go one each to the largest
  -- remainders (primary payer first, then customer id, on a tie), so a split never bills more acres than were treated.
  -- A split whose percentages total 99.99 to 100.01 (the allowed tolerance, e.g. three 33.33% shares) bills the whole
  -- field: each share is scaled by the field's percentage total instead of 100.
  pct AS (
    SELECT cr.*,
      CASE WHEN SUM(cr.split_pct) OVER (PARTITION BY cr.field_id) BETWEEN 99.99 AND 100.01
           THEN SUM(cr.split_pct) OVER (PARTITION BY cr.field_id) ELSE 100.0 END AS pct_total
    FROM combined_raw cr
  ),
  shares AS (
    SELECT p.*,
      p.applied_acres * p.split_pct / p.pct_total AS raw_acres,
      floor(p.applied_acres * p.split_pct * 100 / p.pct_total) / 100.0 AS floor_acres,
      p.applied_acres * p.split_pct * 100 / p.pct_total - floor(p.applied_acres * p.split_pct * 100 / p.pct_total) AS remainder
    FROM pct p
  ),
  ranked AS (
    SELECT s.*,
      round((ROUND(SUM(s.raw_acres) OVER (PARTITION BY s.field_id), 2)
             - SUM(s.floor_acres) OVER (PARTITION BY s.field_id)) * 100) AS hundredths_left,
      row_number() OVER (PARTITION BY s.field_id
                         ORDER BY s.remainder DESC, s.is_primary DESC, s.customer_id) AS remainder_rank
    FROM shares s
  ),
  combined AS (
    SELECT r.field_id, r.field_name, r.applied_acres, r.total_acres, r.customer_id, r.customer_name, r.tier,
      r.split_pct, r.is_primary, r.price_override_cents, r.pricing_note, r.used_fallback,
      ROUND(r.floor_acres + CASE WHEN r.remainder_rank <= r.hundredths_left THEN 0.01 ELSE 0 END, 2) AS share_acres
    FROM ranked r
  ),
  agg AS (
    SELECT
      cb.customer_id, cb.customer_name,
      bool_or(cb.is_primary) AS is_primary,
      SUM(cb.share_acres) AS total_share_acres,
      CASE WHEN SUM(SUM(cb.applied_acres * cb.split_pct / 100.0)) OVER () > 0
        THEN ROUND(SUM(cb.applied_acres * cb.split_pct / 100.0)
                   / SUM(SUM(cb.applied_acres * cb.split_pct / 100.0)) OVER () * 100, 4)
        ELSE 0
      END AS overall_split_pct,
      MAX(cb.tier) AS tier,
      bool_or(cb.price_override_cents IS NOT NULL) AS has_override
    FROM combined cb
    GROUP BY cb.customer_id, cb.customer_name
  )
  SELECT jsonb_build_object(
    'rows', COALESCE(jsonb_agg(
      jsonb_build_object(
        'field_id', cb.field_id, 'field_name', cb.field_name,
        'customer_id', cb.customer_id, 'customer_name', cb.customer_name,
        'is_primary', cb.is_primary, 'split_pct', cb.split_pct,
        'share_acres', cb.share_acres,
        'price_override_cents', cb.price_override_cents,
        'pricing_note', cb.pricing_note,
        'tier', cb.tier,
        'field_total_acres', cb.total_acres,
        'field_applied_acres', cb.applied_acres,
        'used_fallback', cb.used_fallback
      ) ORDER BY cb.is_primary DESC, cb.customer_name, cb.field_name
    ) FILTER (WHERE cb.field_id IS NOT NULL), '[]'::jsonb),
    'customers', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'customer_id', a.customer_id, 'customer_name', a.customer_name,
        'is_primary', a.is_primary,
        'total_share_acres', a.total_share_acres,
        'overall_split_pct', a.overall_split_pct,
        'tier', a.tier, 'has_override', a.has_override
      ) ORDER BY a.is_primary DESC, a.total_share_acres DESC) FROM agg a
    ), '[]'::jsonb),
    'total_applied_acres', (SELECT COALESCE(SUM(fd.applied_acres), 0) FROM field_data fd),
    'field_count', array_length(p_field_ids, 1),
    'fallback_used_field_ids', COALESCE((
      SELECT jsonb_agg(DISTINCT bf.field_id) FROM billing_fallback bf
    ), '[]'::jsonb)
  ) INTO v_result
  FROM combined cb;

  RETURN v_result;
END;
$function$;

DO $postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p
                  WHERE p.oid = to_regprocedure('public.derive_customer_shares_from_fields(uuid[],jsonb)')
                    AND md5(replace(p.prosrc, chr(13), '')) = '8f495102fc081a1d423910035ecac1cc'
                    AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.provolatile = 's'
                    AND p.proconfig = ARRAY['search_path=public, pg_temp']
                    AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
                    AND has_function_privilege('authenticated', p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'SPLIT_ACRES_ADD_UP_POSTFLIGHT: derive_customer_shares_from_fields does not match the reviewed body, or its attributes changed';
  END IF;
END;
$postflight$;
