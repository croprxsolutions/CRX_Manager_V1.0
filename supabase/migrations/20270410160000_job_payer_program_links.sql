-- STATUS: NOT APPLIED (local candidate).
-- Explicit report-only attribution for a saved job field's paying farm.
DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid = to_regprocedure('public.get_program_completion(integer)')
      AND md5(replace(prosrc, chr(13), '')) = 'a4bf0250cdd5ae2dd48589370b2afeec'
  ) THEN
    RAISE EXCEPTION 'PAYER_PROGRAM_REPORT_BASE_MISMATCH';
  END IF;
END;
$preflight$;

CREATE TABLE public.job_payer_program_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
  field_id uuid NOT NULL REFERENCES public.fields(id) ON DELETE CASCADE,
  payer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  quote_id uuid NOT NULL REFERENCES public.quotes(id) ON DELETE CASCADE,
  -- Quote save replaces sections inside one transaction. Keep the exact ID,
  -- and check that it still belongs to the same quote before counting acres.
  section_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, field_id, payer_id),
  -- save_job replaces split rows within one transaction, so check the final saved split.
  CONSTRAINT job_payer_program_links_saved_split_fk
    FOREIGN KEY (job_id, field_id, payer_id)
    REFERENCES public.job_field_shares (job_id, field_id, customer_id)
    DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX job_payer_program_links_section_idx
  ON public.job_payer_program_links (section_id, quote_id);

CREATE TRIGGER job_payer_program_links_updated_at
BEFORE UPDATE ON public.job_payer_program_links
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

ALTER TABLE public.job_payer_program_links ENABLE ROW LEVEL SECURITY;
CREATE POLICY job_payer_program_links_rpc_only ON public.job_payer_program_links
  FOR ALL TO authenticated USING (false) WITH CHECK (false);
REVOKE ALL ON TABLE public.job_payer_program_links FROM PUBLIC, anon, authenticated;

-- Keep attribution detail out of the activity feed and its elevated dashboard readers.
CREATE TABLE public.job_payer_program_link_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL,
  field_id uuid NOT NULL,
  payer_id uuid NOT NULL,
  previous_section_id uuid,
  section_id uuid,
  description text NOT NULL,
  performed_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX job_payer_program_link_events_job_idx ON public.job_payer_program_link_events (job_id, created_at);
ALTER TABLE public.job_payer_program_link_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY payer_program_link_events_internal ON public.job_payer_program_link_events
  AS RESTRICTIVE FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);
REVOKE ALL ON TABLE public.job_payer_program_link_events FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._can_read_job_payer_programs(p_required_pages text[])
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid() AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep'
      AND NOT (COALESCE(p.denied_pages, ARRAY[]::text[]) && p_required_pages)))
  )
$function$;

CREATE FUNCTION public._require_job_payer_program_access()
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF NOT public._can_read_job_payer_programs(ARRAY['jobs', 'program-tracker']) THEN
    RAISE EXCEPTION 'PAYER_PROGRAM_ACCESS_DENIED' USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$function$;

CREATE FUNCTION public._can_edit_job_payer_program_links(p_booking_id uuid, p_booking_section_id uuid, p_job_creator uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $function$
  SELECT public.is_admin() OR CASE
  WHEN p_booking_id IS NULL AND p_booking_section_id IS NULL THEN COALESCE(p_job_creator = auth.uid(), false)
  ELSE NOT EXISTS (
    SELECT 1 FROM public.quotes q
    WHERE q.id IN (p_booking_id, (SELECT qs.quote_id FROM public.quote_sections qs WHERE qs.id = p_booking_section_id))
      AND q.created_by IS DISTINCT FROM auth.uid()
  ) END
$function$;

CREATE FUNCTION public._job_payer_program_options(p_job_id uuid)
RETURNS TABLE (field_id uuid, payer_id uuid, quote_id uuid, section_id uuid, label text)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $function$
  SELECT s.field_id, s.customer_id, q.id, qs.id, format('%s · %s (section %s)',
    q.quote_number, COALESCE(NULLIF(btrim(qs.section_name), ''), 'Unnamed plan'),
    (SELECT count(*) FROM public.quote_sections prior
      WHERE prior.quote_id = qs.quote_id AND (prior.sort_order, prior.id) <= (qs.sort_order, qs.id)))
  FROM public.jobs j
  LEFT JOIN public.quotes source ON source.id = j.quote_id
  JOIN public.job_field_shares s ON s.job_id = j.id

  JOIN public.quotes q ON q.customer_id = s.customer_id AND q.season = COALESCE(source.season, j.season)
  JOIN public.quote_sections qs ON qs.quote_id = q.id
  WHERE j.id = p_job_id AND j.deleted_at IS NULL AND j.status <> 'cancelled'
    AND s.customer_id <> j.customer_id AND s.split_pct > 0
    AND EXISTS (SELECT 1 FROM public.job_fields jf WHERE jf.job_id = j.id AND jf.field_id = s.field_id)
    AND q.is_planned AND q.deleted_at IS NULL AND q.status NOT IN ('declined', 'expired', 'cancelled')
    AND qs.id IS DISTINCT FROM j.quote_section_id
    AND (qs.field_id IS NULL OR qs.field_id = s.field_id)
$function$;

REVOKE ALL ON FUNCTION public._can_read_job_payer_programs(text[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._require_job_payer_program_access() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._can_edit_job_payer_program_links(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._job_payer_program_options(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.get_job_payer_program_links(p_job_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_rows jsonb;
BEGIN
  PERFORM public._require_job_payer_program_access();

  WITH options AS MATERIALIZED (
    SELECT * FROM public._job_payer_program_options(p_job_id)
  ), keys AS (
    SELECT options.field_id, options.payer_id FROM options
    UNION
    SELECT l.field_id, l.payer_id FROM public.job_payer_program_links l
    JOIN public.jobs j ON j.id = l.job_id AND j.deleted_at IS NULL AND j.status <> 'cancelled'
    WHERE l.job_id = p_job_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'field_id', k.field_id, 'field_name', f.field_name, 'payer_id', k.payer_id, 'payer_name', c.farm_name,
    'section_id', l.section_id, 'can_edit', public._can_edit_job_payer_program_links(j.quote_id, j.quote_section_id, j.created_by),
    'options', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', o.section_id, 'label', o.label) ORDER BY o.label, o.section_id)
      FROM options o WHERE o.field_id = k.field_id AND o.payer_id = k.payer_id
        AND (o.section_id IS DISTINCT FROM l.section_id OR o.quote_id = l.quote_id)), '[]'::jsonb)
  ) ORDER BY f.field_name, c.farm_name, k.field_id, k.payer_id), '[]'::jsonb)
  INTO v_rows
  FROM keys k
  JOIN public.jobs j ON j.id = p_job_id
  JOIN public.fields f ON f.id = k.field_id
  JOIN public.customers c ON c.id = k.payer_id
  LEFT JOIN public.job_payer_program_links l
    ON l.job_id = p_job_id AND l.field_id = k.field_id AND l.payer_id = k.payer_id;

  RETURN v_rows;
END;
$function$;

CREATE FUNCTION public.set_job_payer_program_link(
  p_job_id uuid, p_field_id uuid, p_payer_id uuid, p_section_id uuid,
  p_expected_section_id uuid, p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_operation text := 'set_job_payer_program_link';
  v_existing uuid;
  v_existing_quote_id uuid;
  v_quote_id uuid;
  v_booking_id uuid;
  v_booking_section_id uuid;
  v_job_creator uuid;
  v_section_booking_id uuid;
  v_locked_section_booking_id uuid;
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF NOT (public.is_admin() OR public.is_sales_rep()) THEN
    RAISE EXCEPTION 'PAYER_PROGRAM_ACCESS_DENIED' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public._require_job_payer_program_access();
  IF p_field_id IS NULL OR p_payer_id IS NULL THEN
    RAISE EXCEPTION 'PAYER_PROGRAM_PLAN_UNAVAILABLE';
  END IF;
  IF p_idempotency_key IS NULL
     OR p_idempotency_key !~ '[^[:space:]]'
     OR p_idempotency_key COLLATE "C" ~ '[^!-~]' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED';
  END IF;

  v_fingerprint := encode(extensions.digest(convert_to(jsonb_build_array(
    p_job_id, p_field_id, p_payer_id, p_section_id, p_expected_section_id
  )::text, 'UTF8'), 'sha256'), 'hex');
  -- Claim the replay key before taking the job lock, matching the save wrappers.
  v_replay := public.check_idempotency_intent(p_idempotency_key, v_operation, v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay->'result') IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
    END IF;
    RETURN v_replay->'result';
  END IF;

  SELECT j.quote_id, j.quote_section_id, j.created_by INTO v_booking_id, v_booking_section_id, v_job_creator FROM public.jobs j
    WHERE j.id = p_job_id AND j.deleted_at IS NULL AND j.status <> 'cancelled'
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYER_PROGRAM_JOB_UNAVAILABLE';
  END IF;
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  PERFORM public._require_job_payer_program_access();
  SELECT l.section_id, l.quote_id INTO v_existing, v_existing_quote_id FROM public.job_payer_program_links l
    WHERE l.job_id = p_job_id AND l.field_id = p_field_id AND l.payer_id = p_payer_id;
  IF v_existing IS DISTINCT FROM p_expected_section_id THEN
    RAISE EXCEPTION 'PAYER_PROGRAM_LINK_CHANGED';
  END IF;

  IF p_section_id IS NOT NULL THEN
    SELECT o.quote_id INTO v_quote_id
    FROM public._job_payer_program_options(p_job_id) o
    WHERE o.field_id = p_field_id AND o.payer_id = p_payer_id AND o.section_id = p_section_id;
    IF NOT FOUND OR (p_section_id = v_existing AND v_quote_id IS DISTINCT FROM v_existing_quote_id) THEN
      RAISE EXCEPTION 'PAYER_PROGRAM_PLAN_UNAVAILABLE';
    END IF;
  END IF;

  SELECT qs.quote_id INTO v_section_booking_id FROM public.quote_sections qs WHERE qs.id = v_booking_section_id;
  -- Invoicing takes the quote before the job. Retry instead of waiting here with the job locked.
  PERFORM 1 FROM public.quotes q WHERE q.id IN (v_booking_id, v_section_booking_id, v_quote_id)
    ORDER BY q.id FOR SHARE NOWAIT;
  SELECT qs.quote_id INTO v_locked_section_booking_id FROM public.quote_sections qs
    WHERE qs.id = v_booking_section_id FOR SHARE NOWAIT;
  IF v_locked_section_booking_id IS DISTINCT FROM v_section_booking_id THEN
    RAISE EXCEPTION 'PAYER_PROGRAM_JOB_UNAVAILABLE';
  END IF;
  IF NOT public._can_edit_job_payer_program_links(v_booking_id, v_booking_section_id, v_job_creator) THEN
    RAISE EXCEPTION 'PAYER_PROGRAM_NOT_OWNER';
  END IF;
  IF p_section_id IS NOT NULL THEN
    PERFORM 1 FROM public.quote_sections qs WHERE qs.id = p_section_id AND qs.quote_id = v_quote_id FOR SHARE NOWAIT;
    IF NOT FOUND OR NOT EXISTS (
      SELECT 1 FROM public._job_payer_program_options(p_job_id) o
      WHERE o.field_id = p_field_id AND o.payer_id = p_payer_id AND o.section_id = p_section_id AND o.quote_id = v_quote_id
    ) THEN
      RAISE EXCEPTION 'PAYER_PROGRAM_PLAN_UNAVAILABLE';
    END IF;
  END IF;

  IF v_existing IS DISTINCT FROM p_section_id THEN
    IF p_section_id IS NULL THEN
      DELETE FROM public.job_payer_program_links l
      WHERE l.job_id = p_job_id AND l.field_id = p_field_id AND l.payer_id = p_payer_id;
    ELSE
      INSERT INTO public.job_payer_program_links (job_id, field_id, payer_id, quote_id, section_id)
      VALUES (p_job_id, p_field_id, p_payer_id, v_quote_id, p_section_id)
      ON CONFLICT (job_id, field_id, payer_id) DO UPDATE
        SET quote_id = EXCLUDED.quote_id, section_id = EXCLUDED.section_id;
    END IF;

    INSERT INTO public.job_payer_program_link_events
      (job_id, field_id, payer_id, previous_section_id, section_id, description, performed_by)
    SELECT p_job_id, p_field_id, p_payer_id, v_existing, p_section_id,
      format('Paying farm program for %s changed from %s to %s', f.field_name,
      CASE WHEN v_existing IS NULL THEN 'no plan' ELSE concat_ws(' · ', old_quote.quote_number,
        CASE WHEN old_plan.id IS NULL THEN format('section %s', v_existing)
          ELSE format('%s (section %s)', COALESCE(NULLIF(btrim(old_plan.section_name), ''), 'Unnamed plan'),
            (SELECT count(*) FROM public.quote_sections prior WHERE prior.quote_id = old_plan.quote_id
              AND (prior.sort_order, prior.id) <= (old_plan.sort_order, old_plan.id))) END) END,
      CASE WHEN p_section_id IS NULL THEN 'no plan' ELSE concat_ws(' · ', new_quote.quote_number,
        format('%s (section %s)', COALESCE(NULLIF(btrim(new_plan.section_name), ''), 'Unnamed plan'),
          (SELECT count(*) FROM public.quote_sections prior WHERE prior.quote_id = new_plan.quote_id
            AND (prior.sort_order, prior.id) <= (new_plan.sort_order, new_plan.id)))) END),
      v_actor
    FROM public.fields f
    LEFT JOIN public.quotes old_quote ON old_quote.id = v_existing_quote_id
    LEFT JOIN public.quote_sections old_plan ON old_plan.quote_id = old_quote.id AND old_plan.id = v_existing
    LEFT JOIN public.quotes new_quote ON new_quote.id = v_quote_id
    LEFT JOIN public.quote_sections new_plan ON new_plan.quote_id = new_quote.id AND new_plan.id = p_section_id
    WHERE f.id = p_field_id;
  END IF;

  v_result := jsonb_build_object('success', true, 'section_id', p_section_id);
  PERFORM public.save_idempotency(p_idempotency_key, v_operation, v_result);
  UPDATE public.idempotency_keys
    SET request_actor_id = v_actor, request_fingerprint = v_fingerprint
    WHERE idempotency_key = p_idempotency_key AND operation = v_operation;
  IF NOT FOUND THEN RAISE EXCEPTION 'IDEMPOTENCY_RECEIPT_MISSING'; END IF;
  RETURN v_result;
EXCEPTION WHEN lock_not_available THEN
  RAISE EXCEPTION 'PAYER_PROGRAM_BUSY' USING ERRCODE = '55P03';
END;
$function$;

REVOKE ALL ON FUNCTION public.get_job_payer_program_links(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_job_payer_program_links(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.set_job_payer_program_link(uuid, uuid, uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_job_payer_program_link(uuid, uuid, uuid, uuid, uuid, text) TO authenticated;


CREATE FUNCTION public._program_completion_rows(p_season integer, p_include_payers boolean)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_season integer;
  v_result jsonb;
BEGIN
  v_season := COALESCE(p_season, public.current_season());

  WITH planned AS (
    SELECT q.customer_id, c.farm_name AS customer_name, q.id AS quote_id, q.quote_number,
      qs.id AS section_id, qs.section_name AS program_name, qs.needed_by_date, qs.field_id,
      COALESCE(MAX(qi.acres) FILTER (WHERE qi.acres >= 0 AND qi.acres < 'Infinity'::numeric), 0) AS planned_acres
    FROM public.quotes q
    JOIN public.customers c ON c.id = q.customer_id
    JOIN public.quote_sections qs ON qs.quote_id = q.id
    LEFT JOIN public.quote_items qi ON qi.section_id = qs.id
    WHERE q.is_planned = true AND q.season = v_season AND q.deleted_at IS NULL
      AND q.status NOT IN ('declined', 'expired', 'cancelled')
    GROUP BY q.id, c.farm_name, qs.id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'customer_id', result.customer_id, 'customer_name', result.customer_name,
    'quote_id', result.quote_id, 'quote_number', result.quote_number, 'section_id', result.section_id,
    'program_name', result.program_name, 'needed_by_date', result.needed_by_date,
    'planned_acres', result.planned_acres, 'completed_acres', result.completed_acres,
    'completion_pct', result.completion_pct, 'status', result.status, 'job_count', result.job_count,
    'blend_ticket_count', result.blend_ticket_count, 'invoiced_amount_cents', result.invoiced_amount_cents
  ) ORDER BY result.customer_name, result.program_name), '[]'::jsonb)
  INTO v_result
  FROM (
    SELECT p.customer_id, p.customer_name, p.quote_id, p.quote_number, p.section_id,
      p.program_name, p.needed_by_date, p.planned_acres, progress.completed_acres,
      CASE WHEN p.planned_acres > 0
        THEN ROUND(progress.completed_acres / p.planned_acres * 100, 1)
        ELSE 0 END AS completion_pct,
      CASE
        WHEN progress.job_count = 0 THEN 'not_started'
        WHEN p.planned_acres > 0 AND progress.completed_acres >= p.planned_acres THEN 'completed'
        ELSE 'in_progress'
      END AS status,
      progress.job_count,
      (SELECT COUNT(*) FROM public.jobs j JOIN public.blend_tickets bt ON bt.job_id = j.id
        WHERE j.quote_section_id = p.section_id AND j.deleted_at IS NULL)::integer AS blend_ticket_count,
      COALESCE((SELECT SUM(inv.total_amount_cents)
        FROM public.jobs j JOIN public.blend_tickets bt ON bt.job_id = j.id
        JOIN public.invoices inv ON inv.blend_ticket_id = bt.id
        WHERE j.quote_section_id = p.section_id AND j.deleted_at IS NULL
          AND inv.status NOT IN ('voided', 'cancelled')), 0)::bigint AS invoiced_amount_cents
    FROM planned p
    CROSS JOIN LATERAL (
      SELECT COUNT(*)::integer AS job_count,
        COALESCE(SUM(applied.acres), 0) AS completed_acres
      FROM public.jobs j
      LEFT JOIN LATERAL (
        SELECT SUM(COALESCE(applied_fields.acres,
          CASE WHEN p.field_id IS NULL AND r.applied_acres >= 0
            AND r.applied_acres < 'Infinity'::numeric THEN r.applied_acres END)) AS acres
        FROM public.job_applied_records r
        CROSS JOIN LATERAL (
          -- A pass with field details uses those details. Only a fieldless
          -- section can use a manual acreage total from a pass with no details.
          SELECT SUM(CASE WHEN (p.field_id IS NULL OR f.field_id = p.field_id)
            AND (field.customer_id = p.customer_id OR EXISTS (
              SELECT 1 FROM public._job_transfer_shares_20270207(j.id) payer
              WHERE payer.field_id = f.field_id AND payer.customer_id = p.customer_id AND payer.split_pct > 0
            ))
            AND f.applied_acres >= 0 AND f.applied_acres < 'Infinity'::numeric
            THEN f.applied_acres ELSE 0 END) AS acres
          FROM public.job_applied_record_fields f
          JOIN public.fields field ON field.id = f.field_id
          WHERE f.application_record_id = r.id
        ) applied_fields
        WHERE r.job_id = j.id
      ) applied ON true
      WHERE j.quote_section_id = p.section_id AND j.quote_id = p.quote_id
        AND j.customer_id = p.customer_id AND j.deleted_at IS NULL AND j.status <> 'cancelled'
    ) direct_progress
    LEFT JOIN LATERAL (
      SELECT COUNT(DISTINCT l.job_id)::integer AS job_count, COALESCE(SUM(f.applied_acres), 0) AS completed_acres
      FROM public.job_payer_program_links l
      JOIN public.jobs j ON j.id = l.job_id
      LEFT JOIN public.quotes source ON source.id = j.quote_id

      JOIN public.job_applied_records r ON r.job_id = l.job_id
      JOIN public.job_applied_record_fields f ON f.application_record_id = r.id AND f.field_id = l.field_id
      WHERE p_include_payers AND l.quote_id = p.quote_id AND l.section_id = p.section_id AND l.payer_id = p.customer_id
        AND j.deleted_at IS NULL AND j.status <> 'cancelled' AND j.customer_id <> l.payer_id
        AND j.quote_section_id IS DISTINCT FROM l.section_id
        AND COALESCE(source.season, j.season) = v_season
        AND (p.field_id IS NULL OR p.field_id = l.field_id)
        AND EXISTS (SELECT 1 FROM public.job_fields jf WHERE jf.job_id = l.job_id AND jf.field_id = l.field_id)
        AND f.applied_acres > 0 AND f.applied_acres < 'Infinity'::numeric
        AND EXISTS (
          SELECT 1 FROM public.job_field_shares s
          WHERE s.job_id = l.job_id AND s.field_id = l.field_id
            AND s.customer_id = l.payer_id AND s.split_pct > 0
        )
    ) payer_progress ON true
    CROSS JOIN LATERAL (
      SELECT direct_progress.job_count + payer_progress.job_count AS job_count,
             direct_progress.completed_acres + payer_progress.completed_acres AS completed_acres
    ) progress
  ) result;

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public._program_completion_rows(integer, boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_program_completion(p_season integer DEFAULT NULL::integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (public.is_admin() OR public.is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only admins or sales reps can read program completion'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN public._program_completion_rows(p_season, public._can_read_job_payer_programs(ARRAY['program-tracker']));
END;
$function$;

CREATE FUNCTION public.get_program_progress_summary()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF NOT public._can_read_job_payer_programs(ARRAY['office-cockpit']) THEN
    RAISE EXCEPTION 'PROGRAM_SUMMARY_ACCESS_DENIED' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN (
    SELECT jsonb_build_object('completion_pct', COALESCE(ROUND(AVG(LEAST((item->>'completion_pct')::numeric, 100))), 0))
    FROM jsonb_array_elements(public._program_completion_rows(NULL, true)) AS rows(item)
  );
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_program_completion(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_program_completion(integer) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_program_progress_summary() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_program_progress_summary() TO authenticated;
