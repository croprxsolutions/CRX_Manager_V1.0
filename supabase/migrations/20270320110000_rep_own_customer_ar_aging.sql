-- 20270320110000_rep_own_customer_ar_aging.sql
-- Written 2026-11-28. STATUS: NOT APPLIED (local candidate).
-- Record: docs/reference/migrations.d/20270320110000_rep_own_customer_ar_aging.md
--
-- WHAT: a sales rep sees the balance and aging of their OWN customers on the customer's Financials
--   tab (Mason, Slack 27 Nov: "Reps should see the balance and prepay for their own customers only").
--   Today the tab fails for every rep ("Financials could not be loaded"), because get_ar_aging is
--   admin-only (require_admin, #1313).
--   "Own customer" is Mason's commission rule (Slack 28 Nov: "commission is paid strictly off what
--   commission split is set on the customer in customer setup"): the signed-in rep is a recipient
--   (recipient_user_id) in customers.default_commission_split. A customer with no split, or an empty
--   one, belongs to no rep.
--   1. get_ar_aging's body moves verbatim into public._get_ar_aging_impl_20270316(date, uuid), which
--      takes an optional customer (NULL = every customer, exactly today's report). Executable by no
--      API role.
--   2. get_ar_aging(date) keeps its signature, default, grants, owner and admin gate; its body is
--      now the gate, the same NULL-date refusal, and the impl with NULL. Same rows for an admin.
--   3. New public.get_customer_ar_aging(p_customer_id uuid): one customer's aging row as of the
--      Chicago date, the same columns as get_ar_aging (no cost, margin or profit). An active admin
--      reads any customer; an active sales rep only a customer whose commission split names them,
--      otherwise CUSTOMER_SCOPE_DENIED; anyone else INSUFFICIENT_ROLE.
-- NOT CHANGED: get_ar_aging's results and access; the statement (get_customer_statement) and the
--   prepay_credits reads, which reps already have for every customer (Mason, 13 Oct,
--   20261013220000) and which this file leaves exactly as they are; no table, row, policy or
--   column grant changes.
-- caller-analysis: get_ar_aging :: AR Aging, Accounts Receivable, Office Cockpit, customer card and the admin Financials tab; body delegates, results and grants unchanged
-- caller-analysis: get_customer_ar_aging :: new; CustomerDetail.tsx Financials tab for sales reps
-- ROLLBACK (new reviewed migration): CREATE OR REPLACE get_ar_aging(date) from
--   20261208100000_ki18_batch3_aging_ranges_and_chicago_default.sql (body md5
--   d8cee7b2fd320100a86d74880d81ef4c; grants carry over), then DROP FUNCTION
--   public.get_customer_ar_aging(uuid) and public._get_ar_aging_impl_20270316(date, uuid), and revert
--   the app change in the same step (without the function a rep's Financials tab fails again).
--   Deploy order: apply this before the app change ships.
-- ORDERING: independent; any order after 20261208100000_ki18_batch3_aging_ranges_and_chicago_default.
SET LOCAL lock_timeout = '5s';

DO $preflight$
DECLARE
  v_fn pg_proc;
BEGIN
  SELECT * INTO v_fn FROM pg_proc WHERE oid = to_regprocedure('public.get_ar_aging(date)');
  IF v_fn.oid IS NULL
     OR md5(replace(v_fn.prosrc, chr(13), '')) <> 'd8cee7b2fd320100a86d74880d81ef4c'
     OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
     OR v_fn.prosecdef IS DISTINCT FROM true
     OR v_fn.provolatile <> 's'
     OR coalesce((SELECT array_agg(g::text ORDER BY g::text COLLATE "C") FROM unnest(v_fn.proacl) g)::text, 'NULL')
        IS DISTINCT FROM '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}'
     OR pg_get_userbyid(v_fn.proowner) <> 'postgres'
     OR pg_get_function_arguments(v_fn.oid) IS DISTINCT FROM 'p_as_of_date date DEFAULT ((now() AT TIME ZONE ''America/Chicago''::text))::date' THEN
    RAISE EXCEPTION 'PREFLIGHT_REP_AR_AGING_DRIFT: get_ar_aging(date) body, default, settings, owner or grants drifted; re-review the current definition';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
             AND proname IN ('_get_ar_aging_impl_20270316', 'get_customer_ar_aging')) THEN
    RAISE EXCEPTION 'PREFLIGHT_REP_AR_AGING_DRIFT: already applied';
  END IF;
END;
$preflight$;

-- 1. The report body, verbatim from 20261208100000 except: no admin gate (the callers gate), and an
--    optional customer filter on the three invoice reads.
CREATE FUNCTION public._get_ar_aging_impl_20270316(p_as_of_date date, p_customer_id uuid)
 RETURNS TABLE(customer_id uuid, farm_name text, current_amount numeric, days_30 numeric, days_60 numeric, days_90 numeric, over_90 numeric, total_outstanding numeric, prepay_balance_cents bigint, open_credit_cents bigint, unavailable_reason text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_customer_id uuid;
  v_code text;
  v_posted bigint;
  v_unavailable_ids uuid[] := ARRAY[]::uuid[];
  v_unavailable_codes text[] := ARRAY[]::text[];
BEGIN
  IF p_as_of_date IS NULL THEN
    RAISE EXCEPTION 'INVALID_HISTORICAL_REPORT_INPUT';
  END IF;

  FOR v_customer_id IN
    SELECT DISTINCT i.customer_id
      FROM public.invoices i
     WHERE i.invoice_date <= p_as_of_date
       AND (p_customer_id IS NULL OR i.customer_id = p_customer_id)
  LOOP
    BEGIN
      -- Reads the posting state of every invoice the report reads for this customer, here, so an
      -- unreadable posting history flags only this customer instead of failing the report.
      SELECT count(*) FILTER (WHERE public.statement_invoice_was_posted_as_of(i.id, i.posted_at, p_as_of_date))
        INTO v_posted
        FROM public.invoices i
       WHERE i.customer_id = v_customer_id
         AND i.invoice_date <= p_as_of_date;
      IF v_posted > 0 THEN
        PERFORM public.assert_customer_balance_reconstructable_as_of(v_customer_id, p_as_of_date);
      END IF;
    EXCEPTION WHEN raise_exception THEN
      v_code := split_part(SQLERRM, ':', 1);
      -- Only the four reconstruction refusals become a flag; any other error still fails the report.
      IF v_code NOT IN ('HISTORICAL_VOID_RECONSTRUCTION_UNAVAILABLE',
                        'HISTORICAL_UNPOST_RECONSTRUCTION_UNAVAILABLE',
                        'HISTORICAL_BALANCE_RECONSTRUCTION_UNAVAILABLE',
                        'HISTORICAL_POSTING_RECONSTRUCTION_UNAVAILABLE') THEN
        RAISE;
      END IF;
      v_unavailable_ids := v_unavailable_ids || v_customer_id;
      v_unavailable_codes := v_unavailable_codes || v_code;
    END;
  END LOOP;

  RETURN QUERY
  WITH eligible_invoices AS (
    SELECT
      i.id,
      i.customer_id,
      COALESCE(i.due_date, i.invoice_date)::date AS aging_date,
      (
        i.balance_cents
        + i.credit_applied_cents
        - credit_at_cutoff.applied_cents
      )::bigint AS statement_balance_cents
    FROM public.invoices i
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(cma.amount_cents), 0)::bigint AS applied_cents
        FROM public.credit_memo_applications cma
       WHERE cma.target_invoice_id = i.id
         AND (cma.applied_at AT TIME ZONE 'America/Chicago')::date <= p_as_of_date
         AND (
           cma.reversed_at IS NULL
           OR (cma.reversed_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date
         )
    ) credit_at_cutoff
    WHERE i.invoice_type <> 'credit_memo'
      AND i.invoice_date <= p_as_of_date
      -- CASE fixes the order (a plain AND has none): the helper reads only invoices the loop
      -- already read, never one dated after the cutoff or a flagged customer's.
      AND CASE WHEN i.invoice_date > p_as_of_date OR i.customer_id = ANY (v_unavailable_ids)
                 OR (p_customer_id IS NOT NULL AND i.customer_id IS DISTINCT FROM p_customer_id) THEN false
               ELSE public.statement_invoice_was_posted_as_of(i.id, i.posted_at, p_as_of_date) END
      AND (i.voided_at IS NULL OR (i.voided_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      AND (i.deleted_at IS NULL OR (i.deleted_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      AND i.customer_id <> ALL (v_unavailable_ids)
      AND (p_customer_id IS NULL OR i.customer_id = p_customer_id)
  ),
  open_credits AS (
    SELECT
      ci.customer_id,
      COALESCE(sum(
        greatest(
          -ci.total_amount_cents - COALESCE((
            SELECT sum(cma.amount_cents)
              FROM public.credit_memo_applications cma
             WHERE cma.credit_memo_id = ci.id
               AND (cma.applied_at AT TIME ZONE 'America/Chicago')::date <= p_as_of_date
               AND (
                 cma.reversed_at IS NULL
                 OR (cma.reversed_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date
               )
          ), 0),
          0::bigint
        )
      ), 0)::bigint AS credit_cents
    FROM public.invoices ci
    WHERE ci.invoice_type = 'credit_memo'
      AND ci.invoice_date <= p_as_of_date
      AND CASE WHEN ci.invoice_date > p_as_of_date OR ci.customer_id = ANY (v_unavailable_ids)
                 OR (p_customer_id IS NOT NULL AND ci.customer_id IS DISTINCT FROM p_customer_id) THEN false
               ELSE public.statement_invoice_was_posted_as_of(ci.id, ci.posted_at, p_as_of_date) END
      AND (ci.voided_at IS NULL OR (ci.voided_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      AND (ci.deleted_at IS NULL OR (ci.deleted_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      AND (p_customer_id IS NULL OR ci.customer_id = p_customer_id)
    GROUP BY ci.customer_id
  )
  SELECT
    c.id,
    c.farm_name,
    (COALESCE(sum(CASE WHEN p_as_of_date - ei.aging_date <= 29 THEN ei.statement_balance_cents ELSE 0 END), 0)::numeric / 100.0),
    (COALESCE(sum(CASE WHEN p_as_of_date - ei.aging_date BETWEEN 30 AND 59 THEN ei.statement_balance_cents ELSE 0 END), 0)::numeric / 100.0),
    (COALESCE(sum(CASE WHEN p_as_of_date - ei.aging_date BETWEEN 60 AND 89 THEN ei.statement_balance_cents ELSE 0 END), 0)::numeric / 100.0),
    (COALESCE(sum(CASE WHEN p_as_of_date - ei.aging_date BETWEEN 90 AND 119 THEN ei.statement_balance_cents ELSE 0 END), 0)::numeric / 100.0),
    (COALESCE(sum(CASE WHEN p_as_of_date - ei.aging_date >= 120 THEN ei.statement_balance_cents ELSE 0 END), 0)::numeric / 100.0),
    (COALESCE(sum(ei.statement_balance_cents), 0)::numeric / 100.0),
    c.prepay_balance_cents,
    COALESCE(oc.credit_cents, 0)::bigint,
    NULL::text
  FROM public.customers c
  JOIN eligible_invoices ei
    ON ei.customer_id = c.id
   AND ei.statement_balance_cents > 0
  LEFT JOIN open_credits oc ON oc.customer_id = c.id
  GROUP BY c.id, c.farm_name, c.prepay_balance_cents, oc.credit_cents
  HAVING sum(ei.statement_balance_cents) > 0
  ORDER BY sum(ei.statement_balance_cents) DESC;

  -- Customers whose balance cannot be rebuilt as of this date: listed, with no amounts.
  RETURN QUERY
  SELECT
    c.id, c.farm_name,
    NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric,
    NULL::bigint, NULL::bigint,
    u.code
  FROM unnest(v_unavailable_ids, v_unavailable_codes) AS u(id, code)
  JOIN public.customers c ON c.id = u.id
  ORDER BY c.farm_name, c.id;
END;
$function$;

-- 2. The admin report: the same gate, the same refusal, the same rows.
CREATE OR REPLACE FUNCTION public.get_ar_aging(p_as_of_date date DEFAULT ((now() AT TIME ZONE 'America/Chicago'))::date)
 RETURNS TABLE(customer_id uuid, farm_name text, current_amount numeric, days_30 numeric, days_60 numeric, days_90 numeric, over_90 numeric, total_outstanding numeric, prepay_balance_cents bigint, open_credit_cents bigint, unavailable_reason text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM public.require_admin();
  IF p_as_of_date IS NULL THEN
    RAISE EXCEPTION 'INVALID_HISTORICAL_REPORT_INPUT';
  END IF;
  RETURN QUERY SELECT * FROM public._get_ar_aging_impl_20270316(p_as_of_date, NULL::uuid);
END;
$function$;

-- 3. One customer's aging: any customer for an admin, a rep's own (commission split) customers only.
CREATE FUNCTION public.get_customer_ar_aging(p_customer_id uuid)
 RETURNS TABLE(customer_id uuid, farm_name text, current_amount numeric, days_30 numeric, days_60 numeric, days_90 numeric, over_90 numeric, total_outstanding numeric, prepay_balance_cents bigint, open_credit_cents bigint, unavailable_reason text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_role text;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;
  SELECT p.role INTO v_role FROM public.profiles p WHERE p.id = v_actor AND p.is_active = true;
  IF v_role IS DISTINCT FROM 'admin' AND v_role IS DISTINCT FROM 'sales_rep' THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  IF p_customer_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_HISTORICAL_REPORT_INPUT';
  END IF;
  -- A rep's own customer: the rep is a recipient in the customer's commission split (Mason, 28 Nov).
  -- Every stored split element carries recipient_user_id (20260722174029 backfilled and stamps it).
  IF v_role = 'sales_rep' AND NOT EXISTS (
    SELECT 1
      FROM public.customers c
     CROSS JOIN LATERAL jsonb_array_elements(
             CASE WHEN jsonb_typeof(c.default_commission_split -> 'splits') = 'array'
                  THEN c.default_commission_split -> 'splits' ELSE '[]'::jsonb END) AS s(elem)
     WHERE c.id = p_customer_id
       AND jsonb_typeof(s.elem) = 'object'
       AND lower(btrim(s.elem ->> 'recipient_user_id')) = v_actor::text
  ) THEN
    RAISE EXCEPTION 'CUSTOMER_SCOPE_DENIED';
  END IF;
  RETURN QUERY SELECT * FROM public._get_ar_aging_impl_20270316(
    (now() AT TIME ZONE 'America/Chicago')::date, p_customer_id);
END;
$function$;

REVOKE ALL ON FUNCTION public._get_ar_aging_impl_20270316(date, uuid) FROM PUBLIC, anon, authenticated, service_role, metabase_ro;
REVOKE ALL ON FUNCTION public.get_customer_ar_aging(uuid) FROM PUBLIC, anon, metabase_ro;
GRANT EXECUTE ON FUNCTION public.get_customer_ar_aging(uuid) TO authenticated, service_role;

DO $postflight$
DECLARE
  v_fn pg_proc;
BEGIN
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role', 'metabase_ro']) AS r(role)
             WHERE has_function_privilege(r.role, 'public._get_ar_aging_impl_20270316(date, uuid)', 'EXECUTE'))
     OR has_function_privilege('anon', 'public.get_customer_ar_aging(uuid)', 'EXECUTE')
     OR has_function_privilege('metabase_ro', 'public.get_customer_ar_aging(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_customer_ar_aging(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.get_customer_ar_aging(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'REP_AR_AGING_POSTFLIGHT: grants';
  END IF;
  IF (SELECT coalesce((SELECT array_agg(g::text ORDER BY g::text COLLATE "C") FROM unnest(proacl) g)::text, 'NULL')
        FROM pg_proc WHERE oid = 'public._get_ar_aging_impl_20270316(date, uuid)'::regprocedure) IS DISTINCT FROM '{postgres=X/postgres}'
     OR (SELECT coalesce((SELECT array_agg(g::text ORDER BY g::text COLLATE "C") FROM unnest(proacl) g)::text, 'NULL')
        FROM pg_proc WHERE oid = 'public.get_customer_ar_aging(uuid)'::regprocedure)
        IS DISTINCT FROM '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}' THEN
    RAISE EXCEPTION 'REP_AR_AGING_POSTFLIGHT: ACL not exact';
  END IF;
  SELECT * INTO v_fn FROM pg_proc WHERE oid = 'public.get_ar_aging(date)'::regprocedure;
  IF position('PERFORM public.require_admin();' IN v_fn.prosrc) = 0
     OR v_fn.prosecdef IS DISTINCT FROM true
     OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
     OR coalesce((SELECT array_agg(g::text ORDER BY g::text COLLATE "C") FROM unnest(v_fn.proacl) g)::text, 'NULL')
        IS DISTINCT FROM '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}'
     OR pg_get_function_arguments(v_fn.oid) IS DISTINCT FROM 'p_as_of_date date DEFAULT ((now() AT TIME ZONE ''America/Chicago''::text))::date' THEN
    RAISE EXCEPTION 'REP_AR_AGING_POSTFLIGHT: get_ar_aging gate, settings, grants or default changed';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE oid IN ('public.get_ar_aging(date)'::regprocedure,
               'public.get_customer_ar_aging(uuid)'::regprocedure,
               'public._get_ar_aging_impl_20270316(date, uuid)'::regprocedure)
             AND (proowner <> 'postgres'::regrole OR proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']))
     OR (SELECT prosecdef FROM pg_proc WHERE oid = 'public.get_customer_ar_aging(uuid)'::regprocedure) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'REP_AR_AGING_POSTFLIGHT: owner, search_path or SECURITY DEFINER';
  END IF;
  RAISE NOTICE 'POSTFLIGHT_OK rep_own_customer_ar_aging';
END;
$postflight$;
