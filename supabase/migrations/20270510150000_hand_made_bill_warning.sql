-- Two read-only lookups for a warning: a field invoice typed by hand and a spray job that look like the same work.
-- STATUS: NOT APPLIED. Apply status is tracked only in
-- docs/reference/migrations.d/20270510150000_hand_made_bill_warning.md. Re-read the live ledger first.
-- Contract: docs/plans/2027-01-02-hand-made-field-invoice-warning-CONTRACT.md (issue #4525)
--
-- WHAT: a hand-made field invoice stores no job, so nothing links it to the job it may already have billed.
--   get_hand_made_bills_for_job(p_job_id): the live hand-made invoices that look like this job's work.
--   get_jobs_like_hand_made_invoice(p_field_ids, p_product_ids, p_invoice_date): the jobs that look like a typed invoice, saved or
--     not, and whether each is already billed.
--   _jobs_like_field_bill is the one rule both use: a job in progress, completed or invoiced, not ended unsprayed, that shares a
--     field with the bill (planned, or added by the crew while spraying, which a tank-stock job bills too), when the bill is dated from 14 days before the work to 60 days after it, or 180 when they share a product.
--   It changes no row, table, policy, trigger or existing function, and refuses no save.
-- ACCESS: an active admin or sales rep with Job Schedule or Field Invoices; signed in only. For an invoice the rep may not open
--   (invoices_select) the answer says only that there is one: no id, number, date, state or how many, as Split Billing already does.
--   It is matched by field and season, never by its date or products, so moving a job's date cannot work them out.
-- caller-analysis: get_hand_made_bills_for_job :: new; JobDetail.tsx and UnbilledApplicationsPanel.tsx (the screen change that follows)
-- caller-analysis: get_jobs_like_hand_made_invoice :: new; FieldApplicationInvoice.tsx (the screen change that follows)
-- ROLLBACK (its own reviewed migration, after the screens are reverted): scripts/smoke/hand-made-bill-warning-reverse.sql
-- ORDERING: after 20270506200000_page_off_locks_job_extras. No app version depends on it until the screens ship.

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
              AND proname IN ('_jobs_like_field_bill', 'get_hand_made_bills_for_job', 'get_jobs_like_hand_made_invoice')) THEN
    RAISE EXCEPTION 'HAND_MADE_BILL_PREFLIGHT: already applied';
  END IF;
  IF to_regprocedure('public.require_my_page(text[])') IS NULL OR to_regprocedure('public.require_admin_or_sales_rep()') IS NULL THEN
    RAISE EXCEPTION 'HAND_MADE_BILL_PREFLIGHT: needs 20270506200000_page_off_locks_job_extras';
  END IF;
END
$preflight$;

CREATE FUNCTION public._jobs_like_field_bill(p_field_ids uuid[], p_product_ids uuid[], p_invoice_date date, p_job_id uuid DEFAULT NULL)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT j.id
    FROM public.jobs j
    -- The work's days: the planned day and the day it was finished, whichever way round they are. In progress means today, even
    -- when the field work is already marked done and waits for review.
    CROSS JOIN LATERAL (SELECT (CASE WHEN j.status = 'in_progress' THEN now() ELSE COALESCE(j.field_work_done_at, j.completed_at) END
                                AT TIME ZONE 'America/Chicago')::date AS done_on) d
   WHERE (p_job_id IS NULL OR j.id = p_job_id)
     AND j.deleted_at IS NULL
     AND j.status IN ('in_progress', 'completed', 'invoiced')
     AND j.field_ended_unsprayed_at IS NULL
     AND (EXISTS (SELECT 1 FROM public.job_fields jf WHERE jf.job_id = j.id AND jf.field_id = ANY (p_field_ids))
       OR EXISTS (SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
                   WHERE r.job_id = j.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0 AND f.field_id = ANY (p_field_ids)))
     -- No date: an invoice the caller may not open. Its season decides, in get_hand_made_bills_for_job.
     AND (p_invoice_date IS NULL OR p_invoice_date BETWEEN LEAST(j.job_date, d.done_on) - 14
         AND GREATEST(j.job_date, d.done_on) + CASE WHEN EXISTS (
               SELECT 1 FROM public.job_chemicals c WHERE c.job_id = j.id AND c.product_id = ANY (p_product_ids)
                  AND c.customer_supplied IS NOT TRUE) THEN 180 ELSE 60 END);
$function$;
COMMENT ON FUNCTION public._jobs_like_field_bill(uuid[], uuid[], date, uuid) IS
  'Private: the jobs that look like the work a field bill covers (shared field, dates close, longer when a product is shared). The one rule of both hand-made bill lookups.';

CREATE FUNCTION public.get_hand_made_bills_for_job(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_all boolean;
  v_fields uuid[];
BEGIN
  PERFORM public.require_admin_or_sales_rep();
  PERFORM public.require_my_page(ARRAY['jobs', 'field-invoices']);
  v_all := public.is_admin();
  -- The planned fields and those the crew recorded, as _jobs_like_field_bill reads them.
  v_fields := ARRAY(SELECT jf.field_id FROM public.job_fields jf WHERE jf.job_id = p_job_id
    UNION SELECT f.field_id FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0 AND f.field_id IS NOT NULL);
  RETURN COALESCE((
    WITH touched AS (
      -- Several payers' invoices hang on one group: each counts only for a field that payer has a share of. Split Billing saves no
      -- shares but names each payer's own fields on its invoice; a name that is no longer one of the group's fields cannot say.
      -- Where nothing can say, every invoice of the group counts.
      SELECT i.id FROM public.field_app_locations l
        JOIN public.invoices i ON i.id = l.invoice_id
       WHERE l.field_id = ANY (v_fields)
      UNION
      SELECT i.id FROM public.field_app_locations l
        JOIN public.invoices i ON i.invoice_group_id = l.invoice_group_id
       WHERE l.field_id = ANY (v_fields)
         AND CASE
           WHEN EXISTS (SELECT 1 FROM public.field_app_location_shares s WHERE s.location_id = l.id) THEN
             EXISTS (SELECT 1 FROM public.field_app_location_shares s WHERE s.location_id = l.id AND s.customer_id = i.customer_id
                        AND s.acres IS DISTINCT FROM 0)
           WHEN i.field_app_billing_set_id IS NOT NULL THEN
             (SELECT f.field_name = ANY (i.field_names) FROM public.fields f WHERE f.id = l.field_id) IS TRUE
             OR (NULLIF(i.field_names, '{}') <@ ARRAY(SELECT f.field_name FROM public.field_app_locations g
                   JOIN public.fields f ON f.id = g.field_id WHERE g.invoice_group_id = l.invoice_group_id)) IS NOT TRUE
           ELSE true END
    )
    -- Those the caller may open, then one empty entry for all the others together.
    SELECT COALESCE(jsonb_agg(jsonb_build_object('invoice_id', i.id, 'invoice_number', i.invoice_number, 'invoice_date', i.invoice_date, 'status', i.status)
                              ORDER BY i.invoice_date, i.invoice_number) FILTER (WHERE o.may_open), '[]'::jsonb)
           || CASE WHEN bool_or(NOT o.may_open)
                THEN '[{"invoice_id": null, "invoice_number": null, "invoice_date": null, "status": null}]'::jsonb ELSE '[]'::jsonb END
      FROM touched t JOIN public.invoices i ON i.id = t.id
      CROSS JOIN LATERAL (SELECT (v_all OR i.created_by = v_actor OR i.salesman_id = v_actor) IS TRUE AS may_open) o
     WHERE i.invoice_type = 'field_application' AND i.job_id IS NULL AND i.blend_ticket_id IS NULL
       AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled')
       AND EXISTS (SELECT 1 FROM public.invoice_items ii WHERE ii.invoice_id = i.id)
       -- An old job with no stored season is in the season of its date.
       AND (o.may_open OR i.season = (SELECT COALESCE(j.season, public.compute_season(COALESCE(j.job_date, j.created_at::date)))
                                        FROM public.jobs j WHERE j.id = p_job_id))
       AND EXISTS (SELECT 1 FROM public._jobs_like_field_bill(
             v_fields,
             ARRAY(SELECT ii.product_id FROM public.invoice_items ii WHERE ii.invoice_id = i.id AND ii.product_id IS NOT NULL),
             CASE WHEN o.may_open THEN i.invoice_date END, p_job_id))
  ), '[]'::jsonb);
END;
$function$;
COMMENT ON FUNCTION public.get_hand_made_bills_for_job(uuid) IS
  'Read-only, active admin or sales rep: live field invoices typed by hand that look like this job''s work. One entry with every value null stands for all those the caller may not open. Advice only.';

CREATE FUNCTION public.get_jobs_like_hand_made_invoice(p_field_ids uuid[], p_product_ids uuid[], p_invoice_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  PERFORM public.require_admin_or_sales_rep();
  PERFORM public.require_my_page(ARRAY['jobs', 'field-invoices']);
  IF cardinality(p_field_ids) > 5000 OR cardinality(p_product_ids) > 5000 THEN
    RAISE EXCEPTION 'HAND_MADE_BILL_TOO_MANY: at most 5000 fields and 5000 products at a time' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('job_id', j.id, 'job_number', j.job_number, 'job_date', j.job_date, 'status', j.status,
             -- Billed: a live bill of this job, or of a blend ticket of this job. Not the job's status, which a voided bill can leave behind.
             'billed', EXISTS (SELECT 1 FROM public.invoices i WHERE i.job_id = j.id AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled') AND i.invoice_type <> 'credit_memo')
               OR EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = j.invoice_id AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled') AND i.invoice_type <> 'credit_memo')
               OR EXISTS (SELECT 1 FROM public.blend_tickets b JOIN public.invoices i ON i.blend_ticket_id = b.id
                           WHERE b.job_id = j.id AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled') AND i.invoice_type <> 'credit_memo'))
             ORDER BY j.job_date, j.job_number)
      FROM public._jobs_like_field_bill(p_field_ids, p_product_ids,
             COALESCE(p_invoice_date, (now() AT TIME ZONE 'America/Chicago')::date)) AS m(id)
      JOIN public.jobs j ON j.id = m.id
  ), '[]'::jsonb);
END;
$function$;
COMMENT ON FUNCTION public.get_jobs_like_hand_made_invoice(uuid[], uuid[], date) IS
  'Read-only, active admin or sales rep: jobs that look like the work of a field invoice being typed by hand, and whether each already has a live bill. Advice only.';

ALTER FUNCTION public._jobs_like_field_bill(uuid[], uuid[], date, uuid) OWNER TO postgres;
ALTER FUNCTION public.get_hand_made_bills_for_job(uuid) OWNER TO postgres;
ALTER FUNCTION public.get_jobs_like_hand_made_invoice(uuid[], uuid[], date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._jobs_like_field_bill(uuid[], uuid[], date, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_hand_made_bills_for_job(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_jobs_like_hand_made_invoice(uuid[], uuid[], date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_hand_made_bills_for_job(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_jobs_like_hand_made_invoice(uuid[], uuid[], date) TO authenticated;

DO $postflight$
BEGIN
  IF (SELECT count(*) FROM (VALUES
        ('public._jobs_like_field_bill(uuid[],uuid[],date,uuid)', NULL),
        ('public.get_hand_made_bills_for_job(uuid)', 'authenticated=EXECUTE'),
        ('public.get_jobs_like_hand_made_invoice(uuid[],uuid[],date)', 'authenticated=EXECUTE')) AS want(sig, grants)
      JOIN pg_proc p ON p.oid = to_regprocedure(want.sig)
     WHERE p.proowner = 'postgres'::regrole AND p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND (SELECT string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || '=' || a.privilege_type, ',')
              FROM aclexplode(p.proacl) a WHERE a.grantee <> p.proowner) IS NOT DISTINCT FROM want.grants) <> 3 THEN
    RAISE EXCEPTION 'HAND_MADE_BILL_POSTFLIGHT: owner, security, volatility, search_path or grants are not as written';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';
