-- 20270507080000_field_billing_list_and_double_bill
-- Two things the walk through the billing screens found.
-- Contract: docs/plans/field-application/CONTRACT-field-billing.md, "After PR 2: the list and the double-bill check".
--
-- 1. refresh_watchdog_flags, flag 3 only ("Possible Double-Bill"): the invoices one tank-stock billing made, one for each payer,
--    count once. Everything else it flags stays: a second set, an ordinary invoice beside a set, an ordinary job billed twice.
--    A blend ticket's invoice names only its ticket, so it is counted here when its job has a set
--    with a live invoice. A false flag already there goes at the next sweep, as every flag that no longer applies does. Flags stay a warning.
-- 2. get_field_jobs_on_hold(): which jobs on the Unbilled list are not to be offered for billing, and why: first sprayed before the
--    field billing start date, or nothing sprayed. Read only, for the people who may read a job's invoices. It names no job the
--    list does not show, and no customer or money.
--
-- NEEDS FIRST: 20270504070000 (Watchdog label units), whose body and four arguments of refresh_watchdog_flags this file starts from,
-- and 20270507023000 (field job invoices). Without either it refuses and changes nothing.
--
-- caller-analysis: refresh_watchdog_flags :: WatchdogFlagBanner, OfficeCockpit and WatchdogExceptions call it as a signed-in user; same arguments, answer, owner and grants, replaced in place.
-- ROLLBACK: scripts/smoke/field-billing-list-and-double-bill-reverse.sql (one transaction).
-- actor-binding-check: exempt (no public RPC takes an actor; callers are read from auth.uid())

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE _field_billing_list_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
BEGIN
  IF (SELECT transaction_id FROM _field_billing_list_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'FIELD_BILLING_LIST_PREFLIGHT: run this file as one transaction';
  END IF;
  IF to_regprocedure('public.get_field_jobs_on_hold()') IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_LIST_PREFLIGHT: this migration was already applied';
  END IF;
  IF to_regclass('public.field_job_billings') IS NULL OR to_regprocedure('public._field_job_billing_gate(uuid)') IS NULL
     OR to_regprocedure('public._field_billing_start_date()') IS NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_LIST_PREFLIGHT: apply 20270507023000 (field job invoices) first';
  END IF;
  -- Not used here, but the last look: a file applied after 20270507023000 may have written the activity feed's insert rule over.
  IF (SELECT string_agg(polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text || ' ' || COALESCE(pg_get_expr(polwithcheck, polrelid), 'no check'), ';') FROM pg_policy
       WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a','*'))
     IS DISTINCT FROM 'activity_insert a {authenticated} ((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) '
       || 'AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text) '
       || 'AND (event_type <> ALL (ARRAY[''job_assigned''::text, ''job_location_dispatched''::text, ''job_location_undispatched''::text])) '
       || 'AND (regexp_replace(lower(event_type), ''[^a-z]''::text, ''''::text, ''g''::text) <> ALL (ARRAY[''fieldappsplitdraftcancelled''::text, ''fieldbillingstartdateset''::text, ''jobinvoicessentback''::text])))' THEN
    RAISE EXCEPTION 'FIELD_BILLING_LIST_PREFLIGHT: the activity feed''s insert rule is not the one 20270507023000 wrote. Find out what changed it first.';
  END IF;
  IF to_regprocedure('public.refresh_watchdog_flags(uuid,numeric,numeric,text)') IS NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_LIST_PREFLIGHT: apply 20270504070000 (Watchdog label units) first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.refresh_watchdog_flags(uuid,numeric,numeric,text)'::regprocedure
       AND md5(replace(p.prosrc, chr(13), '')) = '28cb36c17f3107a153ebd13febda8d8b' AND p.prosecdef AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       -- Exactly the owner and these two may run it, and nobody else.
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres')
     OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = 'refresh_watchdog_flags') <> 1 THEN
    RAISE EXCEPTION 'FIELD_BILLING_LIST_PREFLIGHT: refresh_watchdog_flags is not the body, setting or grants 20270504070000 wrote';
  END IF;
END
$preflight$;

-- 20270504070000's body; only the count under FLAG 3 changed.
CREATE OR REPLACE FUNCTION public.refresh_watchdog_flags(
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

  -- ── FLAG 3: Double-Bill (job-level) ───────────────────────────────────────
  -- The invoices one tank-stock billing made, one for each payer, count once: they are parts of one bill. Any other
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
      SELECT inv.job_id, COALESCE('billing ' || b.id, 'invoice ' || inv.id) AS bill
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

-- The jobs of the Unbilled list (completed, not invoiced) that field billing would not take, and why.
CREATE FUNCTION public.get_field_jobs_on_hold()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid := auth.uid();
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in to view field jobs.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can view this.'; END IF;
  RETURN jsonb_build_object('start_date', public._field_billing_start_date(), 'jobs', COALESCE((
    SELECT jsonb_agg(jsonb_build_object('job_id', x.id, 'first_spray_day', x.day, 'hold', h.hold) ORDER BY x.id)
      FROM (SELECT j.id, public._field_job_first_spray_day(j.id) AS day FROM public.jobs j
             WHERE j.stock_path = 'batch' AND j.status = 'completed' AND j.invoice_id IS NULL AND j.deleted_at IS NULL) x
      CROSS JOIN LATERAL (SELECT CASE WHEN x.day IS NULL THEN 'NOTHING_SPRAYED'
                                      WHEN public._field_job_billing_gate(x.id) = 'BEFORE_START_DATE' THEN 'BEFORE_START_DATE' END AS hold) h
     WHERE h.hold IS NOT NULL), '[]'::jsonb));
END;
$function$;
COMMENT ON FUNCTION public.get_field_jobs_on_hold() IS
  'Completed, unbilled tank-stock jobs that field billing does not take: BEFORE_START_DATE or NOTHING_SPRAYED. Office only; read only.';
REVOKE ALL ON FUNCTION public.get_field_jobs_on_hold() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_field_jobs_on_hold() TO authenticated;

DO $postflight$
BEGIN
  IF (SELECT transaction_id FROM _field_billing_list_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'FIELD_BILLING_LIST_POSTFLIGHT: run this file as one transaction';
  END IF;
  IF (SELECT count(*) FROM (VALUES
        ('public.refresh_watchdog_flags(uuid,numeric,numeric,text)', '06c932d609b35787671628365e7ea8b5', true),
        ('public.get_field_jobs_on_hold()', 'cb7dd4e788995dca564d7d69d657b3c2', false)) AS pin(sig, body_md5, for_service)
      JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE md5(replace(p.prosrc, chr(13), '')) = pin.body_md5 AND p.prosecdef AND p.proowner = 'postgres'::regrole AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
       AND has_function_privilege('service_role', p.oid, 'EXECUTE') = pin.for_service) <> 2 THEN
    RAISE EXCEPTION 'FIELD_BILLING_LIST_POSTFLIGHT: a function has another body, owner, setting or grant';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';
