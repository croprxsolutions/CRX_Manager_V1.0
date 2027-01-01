-- 20270507140000_watchdog_reads_the_spray_record
-- refresh_watchdog_flags, flags 1 and 4, for a job finished with Complete Job. Its acres and the day it was sprayed are on the spray
-- record that Complete Job files. As-applied entries may be there too, and may cover only part of the job, or none of it.
-- Both queries stay as they were, and so does every line they give. Each is followed by one that reads the record, only for a job (and
-- field) without such a line. Nobody may have typed what the record says, so it takes no warning away. Its line has a key of its own,
-- the earlier one with ":record" at the end, so dismissing it never hides a real one that comes later.
--   Flag 1 ("Acre Divergence") never looked at such a job without entries. The record gives the acres the stock and the bill use.
--   Flag 4 ("REI Not Cleared") compares entries, or the scheduled day without them. The record gives the day, which can be the one the
--   job was started or recorded. A field filed at 0 acres counts too, since the 0 can mean skipped or left blank, but not when the job has
--   any as-applied entry, also one with only the weather. Two jobs on one record day keep the order they were scheduled in, because the
--   record holds no time.
-- Contract: docs/plans/2027-01-01-watchdog-spray-record-CONTRACT.md.
--
-- A tank job reads as before: its passes are its record. So does every other flag. Flags stay a warning.
--
-- One function body, the private one 20270507090000 keeps under refresh_watchdog_flags. Its arguments, answer, owner and
-- grants stay, and so does the public function every screen calls. The apply changes no row; the next check does, but a
-- dismissed warning stays dismissed.
--
-- NEEDS FIRST: 20270507130000. Without it this refuses and changes nothing.
-- caller-analysis: _refresh_watchdog_flags_impl_20270503 :: called only by refresh_watchdog_flags; EXECUTE stays with the owner
-- ROLLBACK: scripts/smoke/watchdog-reads-the-spray-record-reverse.sql (one transaction).
-- actor-binding-check: exempt (no actor argument; the caller is read from auth.uid())

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE _watchdog_record_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
BEGIN
  IF (SELECT transaction_id FROM _watchdog_record_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'WATCHDOG_RECORD_PREFLIGHT: run this file as one transaction';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public._refresh_watchdog_flags_impl_20270503(uuid,numeric,numeric,text)')
       AND md5(replace(p.prosrc, chr(13), '')) = 'b89ee8c2d641689b5c2d04d1447c008e' AND p.prosecdef AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp'] AND p.provolatile = 'v' AND NOT p.proisstrict
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'postgres=X/postgres') THEN
    RAISE EXCEPTION 'WATCHDOG_RECORD_PREFLIGHT: the check is not the body, setting or grants 20270507130000 left. Apply that first, or find out what changed it.';
  END IF;
  -- Called below: it finds the record whose acres the bill uses.
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public._job_sprayed_record_20270418(uuid)')
       AND md5(replace(p.prosrc, chr(13), '')) = 'b1576877acbff5e2de4d9d14843f0a43' AND NOT p.prosecdef AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp'] AND p.provolatile = 's' AND NOT p.proisstrict
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'postgres=X/postgres') THEN
    RAISE EXCEPTION 'WATCHDOG_RECORD_PREFLIGHT: _job_sprayed_record_20270418, which the check will call, is not the body, setting or grants that were reviewed. Find out what changed it first.';
  END IF;
END
$preflight$;

-- 20270507130000's body, every line of it; only the two queries on the spray record are added, after FLAG 1's and FLAG 4's.
CREATE OR REPLACE FUNCTION public._refresh_watchdog_flags_impl_20270503(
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
  WITH shown AS (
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
    WHERE watchdog_flags.natural_key IS NOT NULL
  RETURNING natural_key
  )
  -- A job without a line above: the acres on the record Complete Job filed, the ones the bill uses, against the same limit. Its line has a
  -- key of its own, so dismissing it never hides one the entries give later.
  INSERT INTO watchdog_flags (
    natural_key, flag_type, severity, entity_type, entity_id,
    job_id, customer_id, message, detail
  )
  SELECT
    'acre_divergence:job:' || j.id::text || ':record', 'acre_divergence', 'warning', 'job', j.id,
    j.id, j.customer_id,
    format('Job %s: acres on the spray record (%s) diverge %s%% from field acres (%s)',
           j.job_number, filed.acres, apart.pct, ROUND(total.acres, 2)),
    jsonb_build_object(
      'applied_acres',  filed.acres,
      'acres_source',   'spray_record',
      'boundary_acres', ROUND(total.acres, 2),
      'divergence_pct', apart.pct,
      'threshold_pct',  p_acre_divergence_threshold,
      'field_count',    total.field_count
    )
  FROM jobs j
  CROSS JOIN LATERAL (
    SELECT trim_scale(SUM(arf.acres)) AS acres
    FROM application_record_fields arf
    WHERE arf.application_record_id = public._job_sprayed_record_20270418(j.id)
  ) filed
  CROSS JOIN LATERAL (
    SELECT SUM(b.acres) AS acres, COUNT(*) AS field_count, COUNT(*) FILTER (WHERE b.acres > 0) AS fields_with_acres
    FROM (SELECT COALESCE(f.override_acres, f.measured_acres, f.total_acres) AS acres
          FROM job_fields jf JOIN fields f ON f.id = jf.field_id WHERE jf.job_id = j.id) b
  ) total
  CROSS JOIN LATERAL (
    SELECT ROUND(ABS(filed.acres - total.acres) / NULLIF(total.acres, 0) * 100, 1) AS pct
  ) apart
  WHERE j.deleted_at IS NULL
    AND j.status IN ('completed','invoiced')
    AND (p_job_id IS NULL OR j.id = p_job_id)
    AND filed.acres > 0
    AND total.field_count = total.fields_with_acres
    AND ABS(filed.acres - total.acres) / NULLIF(total.acres, 0) * 100 >= p_acre_divergence_threshold
    AND NOT EXISTS (SELECT 1 FROM shown s WHERE s.natural_key = 'acre_divergence:job:' || j.id::text)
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

  -- ── FLAG 3: Double-Bill (job-level) ───────────────────────────────────────
  -- The invoices one tank-stock billing made, one for each payer, count once: they are parts of one bill. So do the invoices of
  -- one split, which share an invoice_group_id. Any other
  -- invoice counts by itself, so a second set, or an ordinary invoice beside a set, is still flagged. A blend ticket's
  -- invoice names its ticket and not the job: beside a set with a live invoice, that ticket's bill counts too.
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
    SELECT one.job_id, COUNT(*) AS cnt
    FROM (
      SELECT inv.job_id, COALESCE('billing ' || b.id, 'group ' || inv.invoice_group_id, 'invoice ' || inv.id) AS bill
      FROM invoices inv
      LEFT JOIN field_job_billings b ON b.job_id = inv.job_id AND inv.id = ANY (b.invoice_ids)
      WHERE inv.job_id IS NOT NULL
        AND inv.status NOT IN ('voided','cancelled')
        AND inv.deleted_at IS NULL
      UNION ALL
      SELECT t.job_id, 'ticket ' || t.id
      FROM invoices inv
      JOIN blend_tickets t ON t.id = inv.blend_ticket_id
      WHERE inv.job_id IS NULL
        AND inv.status NOT IN ('voided','cancelled')
        AND inv.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM field_job_billings b JOIN invoices s ON s.id = ANY (b.invoice_ids) AND s.job_id = b.job_id
                     WHERE b.job_id = t.job_id AND s.status NOT IN ('voided','cancelled') AND s.deleted_at IS NULL)
    ) one
    GROUP BY one.job_id
    HAVING COUNT(DISTINCT one.bill) > 1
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
  WITH shown AS (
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
    WHERE watchdog_flags.natural_key IS NOT NULL
  RETURNING natural_key
  ),
  -- A job and field without a line above: two jobs compared by the day on the spray record Complete Job filed, of one or both. That day is the
  -- one the job was started or recorded when nobody typed it, so it only adds a line. The line has a key of its own, so dismissing it never
  -- hides one the entries or the schedule give later.
  done AS MATERIALIZED (
    SELECT j.id AS job_id, j.job_number, j.customer_id, jf.field_id,
           COALESCE(j.scheduled_time, '00:00:00'::time) AS at, j.job_date + COALESCE(j.scheduled_time, '00:00:00'::time) AS scheduled,
           filed.day, filed.sprayed, EXISTS (SELECT 1 FROM job_applied_records r WHERE r.job_id = j.id) AS has_entries,
           wait.product_id, wait.product_name, wait.rei_hours
    FROM jobs j
    JOIN job_fields jf ON jf.job_id = j.id
    -- The record: its day, unless it cannot be right, and whether it says THIS field was sprayed (only one with sprayed_revision, the one the
    -- bill uses, can). 0 acres may mean skipped or left blank, so it counts below for a job without any entry.
    LEFT JOIN LATERAL (
      SELECT CASE WHEN ar.application_date BETWEEN '2020-01-01'::date AND (now() AT TIME ZONE 'America/Chicago')::date + 1 THEN ar.application_date END AS day,
             ar.sprayed_revision IS NOT NULL
               AND EXISTS (SELECT 1 FROM application_record_fields z WHERE z.application_record_id = ar.id AND z.field_id = jf.field_id AND z.acres > 0) AS sprayed
      FROM application_records ar
      WHERE ar.source_type = 'job' AND ar.source_id = j.id AND ar.job_applied_record_id IS NULL
      ORDER BY (ar.sprayed_revision IS NULL), ar.created_at, ar.id
      LIMIT 1
    ) filed ON true
    -- its product with the longest re-entry time: when that one has cleared, so have the others
    LEFT JOIN LATERAL (
      SELECT p.id AS product_id, p.product_name, p.rei_hours
      FROM job_chemicals jc
      JOIN products p ON p.id = jc.product_id
      WHERE jc.job_id = j.id AND p.rei_hours > 0
      ORDER BY p.rei_hours DESC, p.product_name, p.id
      LIMIT 1
    ) wait ON true
    WHERE j.deleted_at IS NULL
      AND j.status IN ('completed','invoiced')
      AND (p_job_id IS NULL OR jf.field_id IN (SELECT own.field_id FROM job_fields own WHERE own.job_id = p_job_id))
  ),
  -- every pass that shows spraying of the field, by the same rules as above. A date outside the years a job may have is left out: one far out
  -- cannot be added to a time, and would stop the check of a job beside it.
  passes AS (
    SELECT d.*, r.application_date + COALESCE(r.start_weather_time, d.at) AS ts,
           CASE WHEN rf.id IS NOT NULL THEN 'applied_record_field' ELSE 'applied_record_job' END AS source,
           MIN(r.application_date + COALESCE(r.start_weather_time, d.at)) OVER (PARTITION BY d.job_id, d.field_id) AS first_pass
    FROM done d
    JOIN job_applied_records r ON r.job_id = d.job_id AND r.application_date BETWEEN '2000-01-01'::date AND '2099-12-31'::date
    LEFT JOIN job_applied_record_fields rf ON rf.application_record_id = r.id AND rf.field_id = d.field_id AND rf.applied_acres > 0
    WHERE rf.id IS NOT NULL
       OR (r.applied_acres > 0
           AND NOT EXISTS (SELECT 1 FROM job_applied_records r2 JOIN job_applied_record_fields rf2 ON rf2.application_record_id = r2.id WHERE r2.job_id = d.job_id))
  ),
  -- when each job was on the field: its passes; the record's day, unless a pass is on that day; the schedule only when it has neither
  times AS (
    SELECT * FROM passes
    UNION ALL
    SELECT d.*, d.day + d.at, 'spray_record', p.first_pass
    FROM done d
    LEFT JOIN (SELECT job_id, field_id, MIN(ts) AS first_pass, array_agg(ts::date) AS days FROM passes GROUP BY job_id, field_id) p USING (job_id, field_id)
    WHERE d.day IS NOT NULL AND (d.sprayed OR NOT d.has_entries) AND (p.days IS NULL OR d.day <> ALL (p.days))
    UNION ALL
    SELECT d.*, d.scheduled, 'scheduled', NULL FROM done d WHERE d.day IS NULL AND NOT d.has_entries
  )
  INSERT INTO watchdog_flags (
    natural_key, flag_type, severity, entity_type, entity_id,
    job_id, product_id, field_id, customer_id, message, detail
  )
  SELECT DISTINCT ON (cur.job_id, cur.field_id)
    'rei_not_cleared:job:' || cur.job_id::text || ':field:' || cur.field_id::text || ':record', 'rei_not_cleared', 'warning', 'job', cur.job_id,
    cur.job_id, prior.product_id, cur.field_id, cur.customer_id,
    format('Job %s, field "%s": REI from job %s (%s, %s hours) may be open by the day on the spray record',
           cur.job_number, f.field_name, prior.job_number, prior.product_name, prior.rei_hours),
    jsonb_build_object(
      'field_name',        f.field_name,
      'prior_product',     prior.product_name,
      'prior_rei_hours',   prior.rei_hours,
      'prior_job_number',  prior.job_number,
      'prior_applied_ts',  prior.ts::timestamptz,
      'prior_ts_source',   prior.source,
      'this_applied_ts',   cur.ts::timestamptz,
      'this_ts_source',    cur.source,
      -- below 0 only on one day, where the record's time of day is not when it was sprayed
      'hours_since_prior', GREATEST(ROUND((EXTRACT(EPOCH FROM (cur.ts - prior.ts)) / 3600)::numeric, 1), 0.0)
    )
  FROM times cur
  JOIN times prior ON prior.field_id = cur.field_id AND prior.job_id <> cur.job_id
  JOIN fields f ON f.id = cur.field_id
  WHERE (p_job_id IS NULL OR cur.job_id = p_job_id)
    AND 'spray_record' IN (cur.source, prior.source)
    -- the first time the current job was there, as above
    AND (cur.source NOT IN ('applied_record_field', 'applied_record_job') OR cur.ts = cur.first_pass)
    -- the prior job first: a record has a day and no time, so on one day the two are in the order they were scheduled
    AND CASE WHEN prior.ts::date = cur.ts::date THEN prior.scheduled < cur.scheduled ELSE prior.ts < cur.ts END
    AND EXTRACT(EPOCH FROM (cur.ts - prior.ts)) / 3600 < prior.rei_hours
    -- a prior job whose passes are all after the current one was sprayed later, whatever its record's day
    AND (prior.source <> 'spray_record' OR prior.first_pass IS NULL
         OR CASE WHEN cur.source = 'spray_record' AND prior.first_pass::date = cur.ts::date THEN prior.scheduled < cur.scheduled ELSE prior.first_pass < cur.ts END)
    AND NOT EXISTS (SELECT 1 FROM shown s WHERE s.natural_key = 'rei_not_cleared:job:' || cur.job_id::text || ':field:' || cur.field_id::text)
  -- the fewest hours between, as shown; of several at 0, the longest re-entry time
  ORDER BY cur.job_id, cur.field_id, GREATEST(cur.ts - prior.ts, interval '0'), prior.rei_hours DESC, prior.product_name, prior.product_id,
           prior.job_number, prior.source, cur.source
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

DO $postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public._refresh_watchdog_flags_impl_20270503(uuid,numeric,numeric,text)')
       AND md5(replace(p.prosrc, chr(13), '')) = 'f72da2d107e2d778eb0902fe8ebc5812' AND p.prosecdef AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp'] AND p.provolatile = 'v' AND NOT p.proisstrict
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'postgres=X/postgres') THEN
    RAISE EXCEPTION 'WATCHDOG_RECORD_POSTFLIGHT: the check has another body, owner, setting or grant';
  END IF;
END
$postflight$;
