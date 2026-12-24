-- ============================================================================
-- 20270502190000_watchdog_label_rate_units
-- Watchdog's over-label flag compares different units of one kind, and adds up split lines.
-- ============================================================================
-- Contract: docs/plans/2026-12-23-watchdog-label-rate-units-CONTRACT.md.
--
-- WHAT:
--   refresh_watchdog_flags, flag 2 (rate_over_label) only: weight is converted to weight and volume to volume before the
--   rate is compared with the label maximum, and comparable lines of one product on one job are added together. Same
--   answer as the job and field invoice screens (src/lib/labelGuardrails.ts, compareMixToMaxRates).
--   The function also gains p_idempotency_key text DEFAULT NULL as its last argument, so it meets the retry-key rule.
--   Adding an argument needs a drop and a create. Every caller names its arguments and sends no key, so none changes.
--   _watchdog_rate_unit: private helper, a unit's kind and size, from _product_rate_max_unit and product_rate_units.
--
-- NOT CHANGED: normalize_rate_unit (billing uses it), the other flag types, who may run the sweep, the owner, SECURITY
--   DEFINER, search_path, EXECUTE grants, the answer's shape, and flags staying a warning. This file changes no row; the
--   next sweep rebuilds the flags.
--
-- caller-analysis: refresh_watchdog_flags :: WatchdogFlagBanner, OfficeCockpit and WatchdogExceptions call it as a signed-in user; EXECUTE for authenticated and service_role is granted again after the re-create, only PUBLIC and anon stay without it
--
-- APPLY: as ONE transaction (the migration runner, or psql -1 with ON_ERROR_STOP).
-- ROLLBACK: scripts/smoke/watchdog-label-rate-units-reverse.sql (one transaction).
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE watchdog_label_rate_units_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.watchdog_label_rate_units_tx') IS NULL THEN
    RAISE EXCEPTION 'WATCHDOG_LABEL_UNITS_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.watchdog_label_rate_units_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'WATCHDOG_LABEL_UNITS_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = 'refresh_watchdog_flags') <> 1
     OR to_regprocedure('public._watchdog_rate_unit(text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'WATCHDOG_LABEL_UNITS_PREFLIGHT: expected one refresh_watchdog_flags and no _watchdog_rate_unit';
  END IF;
  -- The bodies this file was written from, as read live on 2026-12-23.
  SELECT string_agg(s.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public.refresh_watchdog_flags(uuid,numeric,numeric)', '8b3bea70f6ab641efa40bc4ddce8a0ff'),
      ('public.normalize_rate_unit(text)', '6a13dd3c76a8537177389a9c2b7deda8'),
      ('public.unit_fold_invisible(text)', 'd6220e6aa2e2f0a172774398343b4c25'),
      ('public._product_rate_max_unit(text,text)', '9d6a4b9a94892662a5dccae15f5ae8f7'),
      ('public._product_rate_denominator(text)', '9586ee366cc9f8ef7a666f1c2b7e15ae'),
      ('public.check_idempotency_intent(text,text,uuid,text)', 'edc73be809069669e8441eba7acf443d'),
      ('public.save_idempotency(text,text,jsonb)', 'f600171c426e48c995f204c4dac3ff8b'),
      ('public._replay_fingerprint_20261015(jsonb)', '68d5c0c62579349ced47c89e6b65ccaf'),
      ('public._bind_replay_receipt_20261015(text,text,text)', '722ddd3b5d9174c598735cb321088f73')) AS s(sig, md5)
   WHERE (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = to_regprocedure(s.sig)) IS DISTINCT FROM s.md5;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'WATCHDOG_LABEL_UNITS_PREFLIGHT: not the reviewed body (missing, drifted or already replaced): %', v_bad;
  END IF;
  IF (SELECT string_agg(concat_ws(':', u.code, u.kind, trim_scale(u.factor)), ' ' ORDER BY u.code COLLATE "C") FROM public.product_rate_units u)
     IS DISTINCT FROM 'dry_oz:weight:28349.523125 each:each:1 fl_oz:volume:1 g:weight:1000 gal:volume:128 lb:weight:453592.37 mg:weight:1 pt:volume:16 qt:volume:32' THEN
    RAISE EXCEPTION 'WATCHDOG_LABEL_UNITS_PREFLIGHT: product_rate_units is not the reviewed list';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = 'public.refresh_watchdog_flags(uuid,numeric,numeric)'::regprocedure
       AND p.prosecdef AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND has_function_privilege('service_role', p.oid, 'EXECUTE')
       AND (SELECT count(*) FROM aclexplode(p.proacl)) = 3  -- those two and the owner, nobody else
       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'WATCHDOG_LABEL_UNITS_PREFLIGHT: refresh_watchdog_flags has another owner, setting or grant';
  END IF;
END;
$preflight$;

-- A per-acre unit's kind (volume or weight) and size, or no row when it cannot be converted. Only a bare ounce reads
-- under both kinds; the product's form settles it (fluid on a liquid, weight on a dry product, otherwise unknown).
CREATE FUNCTION public._watchdog_rate_unit(p_unit text, p_form text)
RETURNS TABLE (kind text, factor numeric)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  WITH spelled AS (
    -- Two spellings the screen reads and _product_rate_max_unit does not: "per ac" and "milligram".
    SELECT regexp_replace(regexp_replace(lower(btrim(public.unit_fold_invisible(p_unit))),
             '\s+per\s+(ac|acres?|a)$', '/acre'), '^milligrams?\M', 'mg') AS unit
  ), readings AS MATERIALIZED (
    SELECT public._product_rate_max_unit(s.unit, 'volume') AS as_volume,
           public._product_rate_max_unit(s.unit, 'weight') AS as_weight
      FROM spelled s
  )
  SELECT u.kind, u.factor
    FROM readings r
    JOIN public.product_rate_units u ON u.code = CASE
           WHEN r.as_weight ->> 'unit' IS NULL THEN r.as_volume ->> 'unit'
           WHEN r.as_volume ->> 'unit' IS NULL THEN r.as_weight ->> 'unit'
           WHEN p_form = 'liquid' THEN r.as_volume ->> 'unit'
           WHEN p_form = 'dry' THEN r.as_weight ->> 'unit'
         END
   WHERE r.as_volume ->> 'basis' = 'per_acre';
$function$;
REVOKE ALL ON FUNCTION public._watchdog_rate_unit(text, text) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION public._watchdog_rate_unit(text, text) IS
  'Private to refresh_watchdog_flags: the kind and size of a per-acre rate unit; no row when it cannot be converted.';

DROP FUNCTION public.refresh_watchdog_flags(uuid, numeric, numeric);

CREATE FUNCTION public.refresh_watchdog_flags(
  p_job_id                    uuid    DEFAULT NULL,
  p_acre_divergence_threshold numeric DEFAULT 10,
  p_rate_fallback_multiple    numeric DEFAULT 3,
  p_idempotency_key           text    DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor    uuid;
  v_inserted int := 0;
  v_deleted  int := 0;
  v_fingerprint text;
  v_replay   jsonb;
  v_result   jsonb;
BEGIN
  v_actor := auth.uid();

  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'WATCHDOG_ACCESS_DENIED: admin or sales_rep role required';
  END IF;

  IF p_acre_divergence_threshold IS NULL OR p_acre_divergence_threshold <= 0 THEN
    RAISE EXCEPTION 'INVALID_THRESHOLD: acre_divergence_threshold must be > 0';
  END IF;
  IF p_rate_fallback_multiple IS NULL OR p_rate_fallback_multiple <= 0 THEN
    RAISE EXCEPTION 'INVALID_THRESHOLD: rate_fallback_multiple must be > 0';
  END IF;

  -- ── Retry key (optional): the same request from the same person returns its first answer ──
  IF p_idempotency_key IS NOT NULL THEN
    v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
      'p_job_id', p_job_id,
      'p_acre_divergence_threshold', trim_scale(p_acre_divergence_threshold),
      'p_rate_fallback_multiple', trim_scale(p_rate_fallback_multiple)));
    v_replay := public.check_idempotency_intent(p_idempotency_key, 'refresh_watchdog_flags', v_actor, v_fingerprint);
    IF v_replay IS NOT NULL THEN
      RETURN v_replay -> 'result';
    END IF;
  END IF;

  -- ── Remove stale flags (non-dismissed) in scope ──────────────────────────
  IF p_job_id IS NOT NULL THEN
    DELETE FROM watchdog_flags wf
    WHERE wf.job_id = p_job_id
      AND NOT EXISTS (
        SELECT 1 FROM watchdog_flag_dismissals d WHERE d.flag_id = wf.id
      );
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
  ELSE
    DELETE FROM watchdog_flags wf
    WHERE NOT EXISTS (
      SELECT 1 FROM watchdog_flag_dismissals d WHERE d.flag_id = wf.id
    );
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
  END IF;

  -- ── FLAG 1: Acre Divergence (unchanged) ───────────────────────────────────
  INSERT INTO watchdog_flags (
    natural_key, flag_type, severity, entity_type, entity_id,
    job_id, customer_id, message, detail
  )
  SELECT
    'acre_divergence:job:' || j.id::text,
    'acre_divergence'::text,
    'warning'::text,
    'job'::text,
    j.id,
    j.id,
    j.customer_id,
    format(
      'Job %s applied acres (%s) diverge %s%% from total field boundary acres (%s)',
      j.job_number,
      j.applied_acres,
      ROUND(
        ABS(j.applied_acres - field_totals.boundary_acres)
          / NULLIF(field_totals.boundary_acres, 0) * 100,
        1
      ),
      ROUND(field_totals.boundary_acres, 2)
    ),
    jsonb_build_object(
      'applied_acres',    j.applied_acres,
      'boundary_acres',   ROUND(field_totals.boundary_acres, 2),
      'divergence_pct',
        ROUND(
          ABS(j.applied_acres - field_totals.boundary_acres)
          / NULLIF(field_totals.boundary_acres, 0) * 100,
          1
        ),
      'threshold_pct',    p_acre_divergence_threshold,
      'field_count',      field_totals.field_count
    )
  FROM jobs j
  JOIN LATERAL (
    SELECT
      SUM(COALESCE(f.override_acres, f.measured_acres, f.total_acres)) AS boundary_acres,
      COUNT(*)                                                          AS field_count,
      COUNT(*) FILTER (
        WHERE COALESCE(f.override_acres, f.measured_acres, f.total_acres) > 0
      )                                                                 AS fields_with_acres
    FROM job_fields jf
    JOIN fields f ON f.id = jf.field_id
    WHERE jf.job_id = j.id
  ) field_totals ON field_totals.boundary_acres IS NOT NULL
                 AND field_totals.boundary_acres > 0
                 AND field_totals.field_count = field_totals.fields_with_acres
  WHERE j.deleted_at IS NULL
    AND j.status IN ('completed','invoiced')
    AND j.applied_acres IS NOT NULL
    AND j.applied_acres > 0
    AND ABS(j.applied_acres - field_totals.boundary_acres)
        / field_totals.boundary_acres * 100
        >= p_acre_divergence_threshold
    AND (p_job_id IS NULL OR j.id = p_job_id)
  ON CONFLICT (natural_key) WHERE natural_key IS NOT NULL DO UPDATE
    SET message    = EXCLUDED.message,
        detail     = EXCLUDED.detail,
        created_at = now()
    WHERE watchdog_flags.natural_key IS NOT NULL;

  -- ── FLAG 2: Rate Over Label Max ───────────────────────────────────────────
  -- line_factor: what the line's rate is multiplied by to meet the maximum times max_factor; NULL when the two units do
  -- not compare. Both sides are multiplied, never divided, so a rate exactly at the maximum is not over.
  -- product_amount: every line's rate goes on every acre, so comparable lines of one product on one job add up. A rate
  -- on another basis (per cwt, per 100 gal) is compared on its own only.
  WITH job_lines AS (
    SELECT
      j.job_number, j.customer_id,
      jc.id, jc.job_id, jc.product_id, jc.rate_per_acre, jc.rate_unit,
      p.product_name, p.max_label_rate, p.max_label_rate_unit,
      p.rate_per_acre AS suggested_rate, p.rate_unit AS suggested_rate_unit,
      COALESCE(max_size.factor, 1) AS max_factor,
      CASE
        -- Zero is "none on file", as on the screen.
        WHEN p.max_label_rate IS NULL OR p.max_label_rate <= 0 THEN NULL
        WHEN line_size.kind IS NOT NULL AND max_size.kind IS NOT NULL
          THEN CASE WHEN line_size.kind = max_size.kind THEN line_size.factor END
        WHEN normalize_rate_unit(jc.rate_unit) = normalize_rate_unit(p.max_label_rate_unit)
          THEN COALESCE(max_size.factor, 1)
      END AS line_factor,
      normalize_rate_unit(p.max_label_rate_unit) !~ '/|\mper\M(?!\s+(a|ac|acres?)\M)' AS lines_add_up
    FROM jobs j
    JOIN job_chemicals jc ON jc.job_id = j.id
    JOIN products p ON p.id = jc.product_id
    LEFT JOIN LATERAL public._watchdog_rate_unit(jc.rate_unit, p.product_form) line_size ON true
    LEFT JOIN LATERAL public._watchdog_rate_unit(p.max_label_rate_unit, p.product_form) max_size ON true
    WHERE j.deleted_at IS NULL
      AND j.status IN ('completed','invoiced')
      AND jc.rate_per_acre IS NOT NULL
      AND jc.rate_per_acre > 0
      AND (p_job_id IS NULL OR j.id = p_job_id)
  ), compared AS (
    SELECT
      l.*,
      l.rate_per_acre * l.line_factor AS line_amount,
      l.max_label_rate * l.max_factor AS max_amount,
      CASE WHEN l.lines_add_up
        THEN SUM(l.rate_per_acre * l.line_factor) OVER (PARTITION BY l.job_id, l.product_id)
        ELSE l.rate_per_acre * l.line_factor
      END AS product_amount
    FROM job_lines l
  ), judged AS (
    SELECT
      c.*,
      c.line_factor IS NOT NULL AS comparable,
      -- Set only when the line is within the maximum on its own and over it with the product's other lines.
      CASE WHEN c.line_amount <= c.max_amount AND c.product_amount > c.max_amount
        THEN c.product_amount / c.max_factor
      END AS combined_rate
    FROM compared c
  )
  INSERT INTO watchdog_flags (
    natural_key, flag_type, severity, entity_type, entity_id,
    job_id, product_id, customer_id, message, detail
  )
  SELECT
    'rate_over_label:jc:' || r.id::text,
    'rate_over_label'::text,
    'warning'::text,
    'job_chemical'::text,
    r.id,
    r.job_id,
    r.product_id,
    r.customer_id,
    CASE
      WHEN r.combined_rate IS NOT NULL
      THEN format(
        'Job %s: %s applied at %s %s, together %s %s with this product''s other lines, exceeds label max of %s %s',
        r.job_number, r.product_name,
        r.rate_per_acre, shown.line_unit,
        -- Four decimals, unless that rounds the total down to the maximum it is over.
        trim_scale(CASE WHEN round(r.combined_rate, 4) > r.max_label_rate THEN round(r.combined_rate, 4) ELSE r.combined_rate END),
        shown.max_unit,
        r.max_label_rate, shown.max_unit
      )
      WHEN r.comparable
      THEN format(
        'Job %s: %s applied at %s %s exceeds label max of %s %s',
        r.job_number, r.product_name,
        r.rate_per_acre, shown.line_unit,
        r.max_label_rate, shown.max_unit
      )
      ELSE format(
        'Job %s: %s applied at %s %s/acre exceeds %s× suggested rate (%s %s/acre)',
        r.job_number, r.product_name,
        r.rate_per_acre, COALESCE(r.rate_unit,''),
        p_rate_fallback_multiple,
        r.suggested_rate, COALESCE(r.suggested_rate_unit,'')
      )
    END,
    jsonb_build_object(
      'rate_per_acre',          r.rate_per_acre,
      'rate_unit',              NULLIF(btrim(COALESCE(r.rate_unit,'')), ''),
      'max_label_rate',         r.max_label_rate,
      'max_label_rate_unit',    NULLIF(btrim(COALESCE(r.max_label_rate_unit,'')), ''),
      'combined_rate',          trim_scale(r.combined_rate),
      'suggested_rate',         r.suggested_rate,
      'suggested_rate_unit',    NULLIF(btrim(COALESCE(r.suggested_rate_unit,'')), ''),
      'fallback_multiple',      p_rate_fallback_multiple,
      'product_name',           r.product_name,
      'flag_reason',            CASE WHEN r.comparable THEN 'label_max' ELSE 'fallback_multiple' END
    )
  FROM judged r
  -- A unit is shown per acre once: "lb/A" and "fl oz/cwt" already name what they are per.
  CROSS JOIN LATERAL (
    SELECT r.rate_unit || CASE WHEN r.rate_unit ~* '/|\mper\M' THEN '' ELSE '/acre' END AS line_unit,
           r.max_label_rate_unit || CASE WHEN r.max_label_rate_unit ~* '/|\mper\M' THEN '' ELSE '/acre' END AS max_unit
  ) shown
  WHERE (r.comparable AND r.product_amount > r.max_amount)
     OR (
       NOT r.comparable
       AND r.suggested_rate IS NOT NULL
       AND r.suggested_rate > 0
       AND r.rate_per_acre > (p_rate_fallback_multiple * r.suggested_rate)
       AND NULLIF(btrim(COALESCE(r.rate_unit,'')), '') IS NOT NULL
       AND NULLIF(btrim(COALESCE(r.suggested_rate_unit,'')), '') IS NOT NULL
       AND normalize_rate_unit(r.rate_unit)
           = normalize_rate_unit(r.suggested_rate_unit)
     )
  ON CONFLICT (natural_key) WHERE natural_key IS NOT NULL DO UPDATE
    SET message    = EXCLUDED.message,
        detail     = EXCLUDED.detail,
        created_at = now()
    WHERE watchdog_flags.natural_key IS NOT NULL;

  -- ── FLAG 3: Double-Bill (job-level, unchanged) ────────────────────────────
  INSERT INTO watchdog_flags (
    natural_key, flag_type, severity, entity_type, entity_id,
    job_id, invoice_id, customer_id, message, detail
  )
  SELECT DISTINCT ON (i.id)
    'double_bill:job_invoice:' || i.id::text,
    'double_bill'::text,
    'warning'::text,
    'invoice'::text,
    i.id,
    i.job_id,
    i.id,
    i.customer_id,
    format(
      'Invoice %s may duplicate job %s — %s active invoices exist for this job',
      i.invoice_number,
      j.job_number,
      dup.cnt
    ),
    jsonb_build_object(
      'invoice_id',      i.id,
      'invoice_number',  i.invoice_number,
      'job_id',          i.job_id,
      'job_number',      j.job_number,
      'active_count',    dup.cnt
    )
  FROM invoices i
  JOIN jobs j ON j.id = i.job_id
  JOIN (
    SELECT job_id, COUNT(*) AS cnt
    FROM invoices
    WHERE job_id IS NOT NULL
      AND status NOT IN ('voided','cancelled')
      AND deleted_at IS NULL
    GROUP BY job_id
    HAVING COUNT(*) > 1
  ) dup ON dup.job_id = i.job_id
  WHERE i.status NOT IN ('voided','cancelled')
    AND i.deleted_at IS NULL
    AND j.deleted_at IS NULL
    AND (p_job_id IS NULL OR i.job_id = p_job_id)
  ON CONFLICT (natural_key) WHERE natural_key IS NOT NULL DO UPDATE
    SET message    = EXCLUDED.message,
        detail     = EXCLUDED.detail,
        created_at = now()
    WHERE watchdog_flags.natural_key IS NOT NULL;

  -- ── FLAG 3b: Double-Bill (blend-ticket level, unchanged) ──────────────────
  INSERT INTO watchdog_flags (
    natural_key, flag_type, severity, entity_type, entity_id,
    invoice_id, customer_id, message, detail
  )
  SELECT DISTINCT ON (i.id)
    'double_bill:bt_invoice:' || i.id::text,
    'double_bill'::text,
    'warning'::text,
    'invoice'::text,
    i.id,
    i.id,
    i.customer_id,
    format(
      'Invoice %s may duplicate blend ticket — %s distinct invoice groups exist for this blend ticket',
      i.invoice_number,
      dup.group_count
    ),
    jsonb_build_object(
      'invoice_id',        i.id,
      'invoice_number',    i.invoice_number,
      'blend_ticket_id',   i.blend_ticket_id,
      'group_count',       dup.group_count
    )
  FROM invoices i
  JOIN (
    SELECT
      blend_ticket_id,
      COUNT(DISTINCT COALESCE(invoice_group_id::text, id::text)) AS group_count
    FROM invoices
    WHERE blend_ticket_id IS NOT NULL
      AND status NOT IN ('voided','cancelled')
      AND deleted_at IS NULL
    GROUP BY blend_ticket_id
    HAVING COUNT(DISTINCT COALESCE(invoice_group_id::text, id::text)) > 1
  ) dup ON dup.blend_ticket_id = i.blend_ticket_id
  WHERE i.status NOT IN ('voided','cancelled')
    AND i.deleted_at IS NULL
    AND i.job_id IS NULL
    AND p_job_id IS NULL
  ON CONFLICT (natural_key) WHERE natural_key IS NOT NULL DO UPDATE
    SET message    = EXCLUDED.message,
        detail     = EXCLUDED.detail,
        created_at = now()
    WHERE watchdog_flags.natural_key IS NOT NULL;

  -- ── FLAG 4: REI Not Cleared — based on ACTUAL applied records (GAP 3) ──────
  -- The window is now measured between ACTUAL application timestamps, resolved per
  -- (job, field) with this precedence, degrading gracefully:
  --   1. field-specific applied record:
  --        job_applied_records.application_date (+ start_weather_time)
  --        for a record linked to THIS field via job_applied_record_fields
  --   2. job-level applied record: the latest applied record for that job (any field)
  --   3. fallback: job_date + scheduled_time (when no applied record exists)
  -- "Actual entry" of the CURRENT job is resolved the same way; the prior product's
  -- rei_hours decides whether the window had cleared.
  INSERT INTO watchdog_flags (
    natural_key, flag_type, severity, entity_type, entity_id,
    job_id, product_id, field_id, customer_id, message, detail
  )
  SELECT DISTINCT ON (j.id, jf.field_id)
    'rei_not_cleared:job:' || j.id::text || ':field:' || jf.field_id::text,
    'rei_not_cleared'::text,
    'warning'::text,
    'job'::text,
    j.id,
    j.id,
    prior_j.prior_product_id,
    jf.field_id,
    j.customer_id,
    format(
      'Job %s entered field "%s" but the REI from job %s (%s, %s hours) may not have cleared',
      j.job_number,
      f.field_name,
      prior_j.job_number,
      prior_j.prior_product_name,
      prior_j.prior_rei_hours
    ),
    jsonb_build_object(
      'field_name',        f.field_name,
      'prior_product',     prior_j.prior_product_name,
      'prior_rei_hours',   prior_j.prior_rei_hours,
      'prior_job_number',  prior_j.job_number,
      'prior_applied_ts',  prior_j.prior_ts,
      'prior_ts_source',   prior_j.prior_ts_source,
      'this_applied_ts',   cur.this_ts,
      'this_ts_source',    cur.this_ts_source,
      'hours_since_prior',
        ROUND((EXTRACT(EPOCH FROM (cur.this_ts - prior_j.prior_ts)) / 3600)::numeric, 1)
    )
  FROM jobs j
  JOIN job_fields jf ON jf.job_id = j.id
  JOIN fields f ON f.id = jf.field_id
  -- Actual entry time of the CURRENT job onto THIS field (precedence 1→2→3).
  -- Use the EARLIEST (MIN) pass: re-entry risk is the FIRST time someone re-entered
  -- the field, so a later pass that happened after the REI cleared must NOT mask an
  -- earlier pass that occurred while the prior product's REI was still open.
  JOIN LATERAL (
    SELECT
      COALESCE(jarf_ts.ts, jrec_ts.ts,
               (j.job_date + COALESCE(j.scheduled_time, '00:00:00'::time))::timestamptz) AS this_ts,
      CASE WHEN jarf_ts.ts IS NOT NULL THEN 'applied_record_field'
           WHEN jrec_ts.ts IS NOT NULL THEN 'applied_record_job'
           ELSE 'scheduled' END AS this_ts_source
    FROM (
      -- field-specific record for the current job + this field (earliest real pass);
      -- only count a row that actually treated this field (applied_acres > 0).
      -- Time-of-day precedence: the record's start_weather_time, else the job's
      -- scheduled_time, else midnight — so a date-only record keeps a real time and
      -- doesn't collapse to 00:00 (which would hide same-day re-entry).
      SELECT MIN((r.application_date + COALESCE(r.start_weather_time, j.scheduled_time, '00:00:00'::time))::timestamptz) AS ts
      FROM job_applied_records r
      JOIN job_applied_record_fields rf ON rf.application_record_id = r.id AND rf.field_id = jf.field_id
      WHERE r.job_id = j.id AND rf.applied_acres > 0
    ) jarf_ts
    CROSS JOIN (
      -- job-level record for the current job (any field, earliest real pass).
      -- ONLY a legacy fallback: when the job records per-field child rows, an absent
      -- child for THIS field means the field wasn't covered — so don't borrow another
      -- field's time. Gate the fallback to jobs that have NO per-field child data at all.
      SELECT MIN((r.application_date + COALESCE(r.start_weather_time, j.scheduled_time, '00:00:00'::time))::timestamptz) AS ts
      FROM job_applied_records r
      WHERE r.job_id = j.id AND COALESCE(r.applied_acres, 0) > 0
        AND NOT EXISTS (
          SELECT 1 FROM job_applied_records r2
          JOIN job_applied_record_fields rf2 ON rf2.application_record_id = r2.id
          WHERE r2.job_id = j.id
        )
    ) jrec_ts
  ) cur ON true
  -- Most-recent PRIOR application on this same field (ANY product) whose REI hasn't
  -- cleared, judged by the PRIOR product's rei_hours and the PRIOR actual applied time.
  JOIN LATERAL (
    SELECT pj.id, pj.job_number, pj.job_date,
           prior_ts.ts          AS prior_ts,
           prior_ts.ts_source   AS prior_ts_source,
           pp.id AS prior_product_id, pp.product_name AS prior_product_name, pp.rei_hours AS prior_rei_hours
    FROM jobs pj
    JOIN job_fields pjf ON pjf.job_id = pj.id AND pjf.field_id = jf.field_id
    JOIN job_chemicals pjc ON pjc.job_id = pj.id
    JOIN products pp ON pp.id = pjc.product_id
    -- prior job's ACTUAL applied time onto this field (precedence 1→2→3)
    JOIN LATERAL (
      SELECT
        COALESCE(
          pjarf_ts.ts,
          pjrec_ts.ts,
          -- Scheduled fallback ONLY when the prior job has NO applied records at all.
          -- If it HAS records but none usable here (e.g. all AFTER the current entry —
          -- the prior job was actually sprayed later — or all 0-acre), we must NOT fall
          -- back to its scheduled time, or a job sprayed after this entry would be
          -- mistaken for a prior application. NULL ts → the outer predicate drops it.
          CASE WHEN NOT EXISTS (
                 SELECT 1 FROM job_applied_records r WHERE r.job_id = pj.id
               )
               THEN (pj.job_date + COALESCE(pj.scheduled_time, '00:00:00'::time))::timestamptz
          END
        ) AS ts,
        CASE WHEN pjarf_ts.ts IS NOT NULL THEN 'applied_record_field'
             WHEN pjrec_ts.ts IS NOT NULL THEN 'applied_record_job'
             ELSE 'scheduled' END AS ts_source
      FROM (
        -- field-specific PRIOR record; only count a row that actually treated this
        -- field (applied_acres > 0) — a 0-acre location row is not a real application.
        -- Bound to passes BEFORE the current entry: a prior job with a later pass that
        -- post-dates this entry must not have that after-current pass picked by MAX
        -- (which the outer prior_ts < cur.this_ts predicate would then reject wholesale,
        -- masking an earlier pass that IS within the REI window).
        -- Time-of-day precedence: record start time, else the prior job's scheduled
        -- time, else midnight (same rationale as the current-job block above).
        SELECT MAX((r.application_date + COALESCE(r.start_weather_time, pj.scheduled_time, '00:00:00'::time))::timestamptz) AS ts
        FROM job_applied_records r
        JOIN job_applied_record_fields rf ON rf.application_record_id = r.id AND rf.field_id = jf.field_id
        WHERE r.job_id = pj.id AND rf.applied_acres > 0
          AND (r.application_date + COALESCE(r.start_weather_time, pj.scheduled_time, '00:00:00'::time))::timestamptz < cur.this_ts
      ) pjarf_ts
      CROSS JOIN (
        -- job-level PRIOR record; only count a record with positive applied acres,
        -- and only the latest one BEFORE the current entry (same reason as above).
        -- Legacy fallback only: gate to prior jobs with NO per-field child data at all,
        -- so a prior job that DID record per-field rows but not for this field (i.e. it
        -- didn't treat this field) doesn't manufacture a window from another field's time.
        SELECT MAX((r.application_date + COALESCE(r.start_weather_time, pj.scheduled_time, '00:00:00'::time))::timestamptz) AS ts
        FROM job_applied_records r
        WHERE r.job_id = pj.id AND COALESCE(r.applied_acres, 0) > 0
          AND (r.application_date + COALESCE(r.start_weather_time, pj.scheduled_time, '00:00:00'::time))::timestamptz < cur.this_ts
          AND NOT EXISTS (
            SELECT 1 FROM job_applied_records r2
            JOIN job_applied_record_fields rf2 ON rf2.application_record_id = r2.id
            WHERE r2.job_id = pj.id
          )
      ) pjrec_ts
    ) prior_ts ON true
    WHERE pj.id <> j.id
      AND pj.deleted_at IS NULL
      AND pj.status IN ('completed','invoiced')
      AND pp.rei_hours IS NOT NULL
      AND pp.rei_hours > 0
      -- Exclude a prior job that AFFIRMATIVELY recorded NO real application on this
      -- field. Once a job records per-field child rows (job_applied_record_fields),
      -- those rows ARE the authoritative coverage list — a field absent from them, or
      -- present only at 0 acres, was NOT treated. In that case the scheduled fallback
      -- must NOT manufacture an REI window for this field. (A prior job with NO child
      -- rows at all is a legacy record → scheduled fallback still applies; absence of
      -- ALL child data ≠ a recorded "not this field".)
      AND NOT (
        EXISTS (
          SELECT 1 FROM job_applied_records r
          JOIN job_applied_record_fields rf ON rf.application_record_id = r.id
          WHERE r.job_id = pj.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM job_applied_records r
          JOIN job_applied_record_fields rf
            ON rf.application_record_id = r.id AND rf.field_id = jf.field_id
          WHERE r.job_id = pj.id AND rf.applied_acres > 0
        )
      )
      -- prior application must be strictly before the current entry, by ACTUAL time
      AND prior_ts.ts < cur.this_ts
      -- and the REI window must not yet have cleared at the current entry time
      AND EXTRACT(EPOCH FROM (cur.this_ts - prior_ts.ts)) / 3600 < pp.rei_hours
    ORDER BY prior_ts.ts DESC, pp.rei_hours DESC
    LIMIT 1
  ) prior_j ON true
  WHERE j.deleted_at IS NULL
    AND j.status IN ('completed','invoiced')
    AND (p_job_id IS NULL OR j.id = p_job_id)
    -- Symmetric to the prior-job guard: once the CURRENT job records per-field child
    -- rows, those rows are the authoritative coverage list. If THIS field is absent
    -- from them (or present only at 0 acres), the job never entered this field — so
    -- don't flag REI for it. (cur.this_ts may have borrowed another field's pass via
    -- the job-level path; this stops that borrowed time manufacturing a warning. A job
    -- with NO child rows at all stays on the legacy scheduled path.)
    AND NOT (
      EXISTS (
        SELECT 1 FROM job_applied_records r
        JOIN job_applied_record_fields rf ON rf.application_record_id = r.id
        WHERE r.job_id = j.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM job_applied_records r
        JOIN job_applied_record_fields rf
          ON rf.application_record_id = r.id AND rf.field_id = jf.field_id
        WHERE r.job_id = j.id AND rf.applied_acres > 0
      )
    )
  ON CONFLICT (natural_key) WHERE natural_key IS NOT NULL DO UPDATE
    SET message    = EXCLUDED.message,
        detail     = EXCLUDED.detail,
        created_at = now()
    WHERE watchdog_flags.natural_key IS NOT NULL;

  -- ── Return summary (count only active non-dismissed flags in scope) ────────
  SELECT COUNT(*) INTO v_inserted
  FROM watchdog_flags wf
  WHERE NOT EXISTS (
    SELECT 1 FROM watchdog_flag_dismissals d WHERE d.flag_id = wf.id
  )
  AND (p_job_id IS NULL OR wf.job_id = p_job_id);

  v_result := jsonb_build_object(
    'flags_total',   v_inserted,
    'flags_deleted', v_deleted,
    'scope',         CASE WHEN p_job_id IS NOT NULL THEN 'job:' || p_job_id::text ELSE 'all' END
  );
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM public.save_idempotency(p_idempotency_key, 'refresh_watchdog_flags', v_result);
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'refresh_watchdog_flags', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_watchdog_flags(uuid, numeric, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_watchdog_flags(uuid, numeric, numeric, text) TO authenticated, service_role;

COMMENT ON FUNCTION public.refresh_watchdog_flags(uuid, numeric, numeric, text) IS
  'Recomputes all 4 watchdog flag types. Flag 2 (rate over label) converts weight to weight and volume to volume and '
  'adds up one product''s lines on a job. Flag 4 (REI) measures the re-entry window '
  'between ACTUAL applied-record timestamps (job_applied_records ± field link), falling '
  'back to job_date+scheduled_time only when no applied record exists. Uses natural_key '
  'upsert — dismissed flags survive re-sweeps if the underlying condition persists. '
  'p_idempotency_key is optional: a repeat of the same request returns its first answer without a new sweep.';

DO $postflight$
BEGIN
  IF to_regclass('pg_temp.watchdog_label_rate_units_tx') IS NULL
     OR (SELECT transaction_id FROM pg_temp.watchdog_label_rate_units_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'WATCHDOG_LABEL_UNITS_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = 'refresh_watchdog_flags') <> 1
     OR (SELECT count(*) FROM pg_proc p
          WHERE p.oid IN (to_regprocedure('public.refresh_watchdog_flags(uuid,numeric,numeric,text)'),
                          to_regprocedure('public._watchdog_rate_unit(text,text)'))
            AND p.prosecdef AND p.proowner = 'postgres'::regrole
            AND p.proconfig = ARRAY['search_path=public, pg_temp']
            AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
            AND has_function_privilege('authenticated', p.oid, 'EXECUTE') = (p.proname = 'refresh_watchdog_flags')
            AND has_function_privilege('service_role', p.oid, 'EXECUTE') = (p.proname = 'refresh_watchdog_flags')) <> 2 THEN
    RAISE EXCEPTION 'WATCHDOG_LABEL_UNITS_POSTFLIGHT: a function is missing, doubled, or has another owner, setting or grant';
  END IF;
  IF (SELECT string_agg(concat_ws(' ', t.unit, t.form, z.kind, trim_scale(z.factor)), ', ' ORDER BY t.n)
        FROM (VALUES (1, 'oz', 'dry'), (2, 'oz', 'liquid'), (3, 'oz', 'each'), (4, 'Dry oz', 'liquid'), (5, 'lb/A', 'dry'),
                     (6, 'fl oz/cwt', 'liquid'), (7, 'qt per ac', 'liquid')) t(n, unit, form)
        LEFT JOIN LATERAL public._watchdog_rate_unit(t.unit, t.form) z ON true)
     IS DISTINCT FROM 'oz dry weight 28349.523125, oz liquid volume 1, oz each, Dry oz liquid weight 28349.523125, lb/A dry weight 453592.37, fl oz/cwt liquid, qt per ac liquid volume 32' THEN
    RAISE EXCEPTION 'WATCHDOG_LABEL_UNITS_POSTFLIGHT: a unit reads differently from the contract';
  END IF;
END;
$postflight$;

NOTIFY pgrst, 'reload schema';
