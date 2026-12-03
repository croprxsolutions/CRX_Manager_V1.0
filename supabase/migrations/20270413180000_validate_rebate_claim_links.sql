-- Local candidate. Validates linked payers and products for both office roles.
-- It also hides rebate activity-feed rows, in the table and in every definer reader, from Office staff and from a
-- sales rep whose Rebates page is hidden (Mason, 2026-12-03).
-- Existing claim history, optional links, program eligibility and status transitions stay under the existing rules.
-- Restore the pinned wrapper in a reviewed forward migration if rollback is needed.
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE rebate_claim_link_check_tx ON COMMIT DROP AS
  SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.rebate_claim_link_check_tx') IS NULL
    OR (SELECT transaction_id FROM pg_temp.rebate_claim_link_check_tx) IS DISTINCT FROM pg_current_xact_id()
  THEN
    RAISE EXCEPTION 'REBATE_CLAIM_LINKS_REQUIRES_TRANSACTION';
  END IF;
  -- Held to commit, so no policy can change between these checks and the ALTER POLICY statements.
  LOCK TABLE public.rebate_claims, public.rebate_programs, public.activity_feed IN ACCESS EXCLUSIVE MODE;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid = to_regprocedure('public.create_rebate_claim(uuid,numeric,bigint,uuid,uuid,uuid,text,text)')
      AND md5(replace(prosrc, chr(13), '')) = 'ce3bd13b9751569baff813a0a4dc1968'
      AND prosecdef AND proowner = 'postgres'::regrole
      AND proconfig = ARRAY['search_path=public, pg_temp']
  ) THEN RAISE EXCEPTION 'REBATE_CLAIM_LINKS_WRAPPER_CHANGED'; END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_class
      WHERE oid IN ('public.rebate_claims'::regclass, 'public.rebate_programs'::regclass) AND relrowsecurity) <> 2
  THEN RAISE EXCEPTION 'REBATE_CLAIM_ROW_SECURITY_DISABLED'; END IF;
  IF (SELECT count(*) FROM pg_policy
      WHERE polrelid IN ('public.rebate_claims'::regclass, 'public.rebate_programs'::regclass)
        AND polcmd IN ('r', '*')) <> 2 OR (
    SELECT count(*) FROM pg_policy AS p
    WHERE (p.polrelid, p.polname) IN (
      ('public.rebate_claims'::regclass, 'rebate_claims_select'),
      ('public.rebate_programs'::regclass, 'rebate_programs_select'))
      AND p.polcmd = 'r' AND p.polpermissive
      AND p.polroles IN (ARRAY[0::oid], ARRAY['authenticated'::regrole::oid])
      AND regexp_replace(lower(replace(pg_get_expr(p.polqual, p.polrelid), 'public.', '')), '[()[:space:]]', '', 'g')
          IN ('is_adminoris_sales_rep', 'selectis_adminasis_adminorselectis_sales_repasis_sales_rep')
  ) <> 2 THEN RAISE EXCEPTION 'REBATE_CLAIM_READ_POLICIES_CHANGED'; END IF;
  -- Exactly the feed read policy 20270413160000 left, and no other policy that grants SELECT.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid = 'public.activity_feed'::regclass AND relrowsecurity)
    OR (SELECT count(*) FROM pg_catalog.pg_policies
        WHERE schemaname = 'public' AND tablename = 'activity_feed' AND cmd IN ('SELECT', 'ALL')) <> 1
    OR NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_policies
      WHERE schemaname = 'public' AND tablename = 'activity_feed' AND policyname = 'activity_select'
        AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['authenticated']::name[]
        AND md5(regexp_replace(replace(qual, 'public.', ''), '\s+', '', 'g')) = '340e7db3496bb3fe1ef8e1ccda2c7a7c')
  THEN RAISE EXCEPTION 'REBATE_ACTIVITY_FEED_POLICY_CHANGED'; END IF;
  -- The feed readers below are replaced from these exact bodies.
  IF (SELECT count(*) FROM pg_catalog.pg_proc
      WHERE (oid, md5(replace(prosrc, chr(13), ''))) IN (
        ('public.operational_dashboard_summary()'::regprocedure, '5eb8dec7f9f3b630fa9b81f7d83e0f26'),
        ('public._dashboard_summary_cost_impl_20261019()'::regprocedure, 'fd47d9a4e3ab48e8356efc13c7cd7ca2'),
        ('public.get_customer_summary(uuid)'::regprocedure, '5c876a7903a789013cd13b1d03406061'),
        ('public.get_field_dashboard(uuid,integer)'::regprocedure, 'f7da583a4e6edc44d042f5784df3e77f'))
        AND prosecdef AND proowner = 'postgres'::regrole) <> 4
    OR to_regprocedure('public._activity_row_hidden_from_caller(text,text)') IS NOT NULL
  THEN RAISE EXCEPTION 'REBATE_ACTIVITY_FEED_READERS_CHANGED'; END IF;
END
$preflight$;

ALTER POLICY rebate_claims_select ON public.rebate_claims TO authenticated
  USING (is_admin() OR (is_sales_rep() AND NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND 'rebates' = ANY(p.denied_pages))));

ALTER POLICY rebate_programs_select ON public.rebate_programs TO authenticated
  USING (is_admin() OR (is_sales_rep() AND NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND 'rebates' = ANY(p.denied_pages))));

-- One rule for every activity-feed reader (Mason, 2026-12-03, "Yes, hide them" and "Yes to both"): a caller who
-- cannot open Rebates gets no row whose event or related entity type starts with 'rebate_' (program names, claim
-- numbers). Only admins and sales reps without the hidden key can open it, as in the two read policies above, so
-- Office staff never see these rows.
-- SECURITY INVOKER and plain SQL so the read policy can inline it; inside the definer readers it runs as their owner.
CREATE FUNCTION public._activity_row_hidden_from_caller(p_event_type text, p_related_entity_type text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $hidden$
  SELECT (COALESCE(p_event_type, '') LIKE 'rebate\_%' OR COALESCE(p_related_entity_type, '') LIKE 'rebate\_%')
    AND EXISTS (
      SELECT 1 FROM public.profiles p
       WHERE p.id = (SELECT auth.uid()) AND p.role <> 'admin'
         AND (p.role <> 'sales_rep' OR 'rebates' = ANY(p.denied_pages)));
$hidden$;
REVOKE ALL ON FUNCTION public._activity_row_hidden_from_caller(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._activity_row_hidden_from_caller(text, text) TO authenticated, service_role;

-- Office roles keep today's feed; the rule above removes only rebate rows for a caller who cannot open Rebates.
ALTER POLICY activity_select ON public.activity_feed
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
       WHERE p.id = (SELECT auth.uid())
         AND p.is_active = true
         AND p.role IN ('admin', 'sales_rep', 'office')
    )
    AND NOT public._activity_row_hidden_from_caller(event_type, related_entity_type)
  );

-- The definer readers bypass the read policy, so each applies the same rule. Bodies are the latest
-- definitions with only that filter added; owners, settings and grants are kept by CREATE OR REPLACE.
CREATE OR REPLACE FUNCTION public.operational_dashboard_summary()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  result       jsonb;
  _season_start date;
  _season_end   date;
BEGIN
  -- Role check (ROLE-8)
  IF NOT EXISTS (
    SELECT 1 FROM profiles
    WHERE id = auth.uid() AND is_active = true AND role IN ('admin', 'sales_rep')
  ) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  -- Calculate season boundaries (Oct 1 – Sep 30)
  IF EXTRACT(MONTH FROM (now() AT TIME ZONE 'America/Chicago')::date) >= 10 THEN
    _season_start := MAKE_DATE(EXTRACT(YEAR FROM (now() AT TIME ZONE 'America/Chicago')::date)::int, 10, 1);
    _season_end   := MAKE_DATE(EXTRACT(YEAR FROM (now() AT TIME ZONE 'America/Chicago')::date)::int + 1, 9, 30);
  ELSE
    _season_start := MAKE_DATE(EXTRACT(YEAR FROM (now() AT TIME ZONE 'America/Chicago')::date)::int - 1, 10, 1);
    _season_end   := MAKE_DATE(EXTRACT(YEAR FROM (now() AT TIME ZONE 'America/Chicago')::date)::int, 9, 30);
  END IF;

  WITH
  active_orders AS (
    SELECT COUNT(*) AS cnt
    FROM orders
    WHERE status IN ('confirmed', 'partially_fulfilled')
      AND deleted_at IS NULL
  ),
  open_quotes AS (
    SELECT
      COUNT(*) FILTER (WHERE status = 'draft') AS draft_cnt,
      COUNT(*) FILTER (WHERE status = 'sent')  AS sent_cnt
    FROM quotes
  ),
  pending_deliveries AS (
    SELECT COUNT(*) AS cnt
    FROM deliveries
    WHERE status IN ('scheduled', 'in_progress')
  ),
  open_pos AS (
    SELECT COUNT(*) AS cnt
    FROM purchase_orders
    WHERE status IN ('submitted', 'partially_received')
  ),
  inv_agg AS (
    SELECT
      COALESCE(SUM(quantity_available), 0) AS total_available,
      COALESCE(SUM(quantity_prebooked), 0) AS total_prebooked
    FROM inventory
  ),
  on_order_units AS (
    SELECT
      COALESCE(SUM(poi.quantity_ordered - COALESCE(poi.quantity_received, 0)), 0) AS units,
      COUNT(DISTINCT po.id) AS po_count
    FROM purchase_order_items poi
    JOIN purchase_orders po ON po.id = poi.purchase_order_id
    WHERE po.status IN ('submitted', 'partially_received')
  ),
  committed_units AS (
    SELECT
      COALESCE(SUM(oi.quantity_remaining), 0) AS units,
      COUNT(DISTINCT o.id) AS order_count
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE o.status IN ('confirmed', 'partially_fulfilled')
      AND o.deleted_at IS NULL
      AND oi.quantity_remaining > 0
  ),
  upcoming AS (
    SELECT jsonb_agg(row_to_json(ud)::jsonb ORDER BY ud.scheduled_date ASC) AS arr
    FROM (
      SELECT
        d.id,
        d.delivery_number,
        d.scheduled_date::text AS scheduled_date,
        d.status,
        cust.farm_name AS customer_name,
        drv.full_name  AS driver_name,
        d.assigned_driver
      FROM deliveries d
      LEFT JOIN customers cust ON cust.id = d.customer_id
      LEFT JOIN profiles  drv  ON drv.id  = d.assigned_driver
      WHERE d.status IN ('scheduled', 'in_progress')
      ORDER BY d.scheduled_date ASC
      LIMIT 10
    ) ud
  ),
  delivery_stats AS (
    SELECT
      COUNT(*) FILTER (WHERE d.scheduled_date = (now() AT TIME ZONE 'America/Chicago')::date)                                AS today_count,
      COUNT(*) FILTER (WHERE d.scheduled_date BETWEEN (now() AT TIME ZONE 'America/Chicago')::date AND (now() AT TIME ZONE 'America/Chicago')::date + 6)     AS this_week_count,
      COUNT(*) FILTER (WHERE d.assigned_driver IS NULL)                                       AS unassigned_count
    FROM deliveries d
    WHERE d.status IN ('scheduled', 'in_progress')
  ),
  remainder_count AS (
    SELECT COUNT(*) AS cnt
    FROM delivery_remainders
    WHERE status = 'pending'
  ),
  quote_pipeline AS (
    SELECT
      COUNT(*) FILTER (WHERE status = 'draft')    AS draft_cnt,
      COUNT(*) FILTER (WHERE status = 'sent')     AS sent_cnt,
      COUNT(*) FILTER (WHERE status = 'accepted') AS accepted_cnt
    FROM quotes
  ),
  orders_ytd AS (
    SELECT
      COUNT(*) AS season_total,
      COUNT(*) FILTER (
        WHERE DATE_TRUNC('month', COALESCE(order_date, (created_at AT TIME ZONE 'America/Chicago')::date)) = DATE_TRUNC('month', (now() AT TIME ZONE 'America/Chicago')::date)
      ) AS this_month
    FROM orders
    WHERE COALESCE(order_date, (created_at AT TIME ZONE 'America/Chicago')::date) >= _season_start
      AND deleted_at IS NULL
  ),
  deliveries_completed AS (
    SELECT
      COUNT(*) AS season_total,
      COUNT(*) FILTER (
        WHERE DATE_TRUNC('month', (completed_at AT TIME ZONE 'America/Chicago')) = DATE_TRUNC('month', (now() AT TIME ZONE 'America/Chicago')::date)
      ) AS this_month
    FROM deliveries
    WHERE status = 'completed'
      AND (completed_at AT TIME ZONE 'America/Chicago')::date >= _season_start
  ),
  low_stock AS (
    SELECT COUNT(*) AS cnt
    FROM inventory
    WHERE reorder_point > 0
      AND quantity_available <= reorder_point
  ),
  driver_issues AS (
    SELECT COUNT(*) AS cnt
    FROM deliveries
    WHERE issue_type IS NOT NULL
      AND status = 'completed'
  ),
  expired_holds AS (
    SELECT COUNT(DISTINCT q.id) AS cnt
    FROM quotes q
    JOIN inventory_holds ih ON ih.source_id = q.id AND ih.is_active = true
    WHERE q.status IN ('expired', 'declined')
  ),
  cancelled_posted AS (
    SELECT COUNT(DISTINCT d.id) AS cnt
    FROM deliveries d
    JOIN orders o ON o.id = d.order_id
    JOIN invoices i ON i.order_id = o.id
    WHERE d.status = 'cancelled'
      AND i.status = 'posted'
  ),
  expiring_quotes AS (
    SELECT COUNT(*) AS cnt
    FROM quotes
    WHERE status IN ('draft', 'sent')
      AND expires_at IS NOT NULL
      AND expires_at BETWEEN (now() AT TIME ZONE 'America/Chicago')::date AND (now() AT TIME ZONE 'America/Chicago')::date + 3
  ),
  overdue_deliveries AS (
    SELECT COUNT(*) AS cnt
    FROM deliveries
    WHERE scheduled_date < (now() AT TIME ZONE 'America/Chicago')::date
      AND status IN ('scheduled', 'in_progress')
  ),
  pos_expected_today AS (
    SELECT COUNT(*) AS cnt
    FROM purchase_orders
    WHERE expected_delivery_date = (now() AT TIME ZONE 'America/Chicago')::date
      AND status IN ('submitted', 'partially_received')
  ),
  expiring_licenses AS (
    SELECT COUNT(*) AS cnt
    FROM applicator_licenses
    WHERE is_active = true
      AND expiry_date BETWEEN (now() AT TIME ZONE 'America/Chicago')::date AND (now() AT TIME ZONE 'America/Chicago')::date + 30
  ),
  monthly_activity AS (
    SELECT jsonb_agg(row_to_json(ma)::jsonb ORDER BY ma.month) AS arr
    FROM (
      SELECT
        m.month,
        COALESCE(oc.cnt, 0) AS orders_created,
        COALESCE(dc.cnt, 0) AS deliveries_completed,
        COALESCE(pr.cnt, 0) AS pos_received
      FROM (
        SELECT TO_CHAR(d, 'YYYY-MM') AS month
        FROM generate_series(
          DATE_TRUNC('month', (now() AT TIME ZONE 'America/Chicago')::date) - INTERVAL '11 months',
          DATE_TRUNC('month', (now() AT TIME ZONE 'America/Chicago')::date),
          '1 month'::interval
        ) d
      ) m
      LEFT JOIN (
        SELECT TO_CHAR(COALESCE(order_date, (created_at AT TIME ZONE 'America/Chicago')::date), 'YYYY-MM') AS month, COUNT(*) AS cnt
        FROM orders WHERE deleted_at IS NULL GROUP BY 1
      ) oc ON oc.month = m.month
      LEFT JOIN (
        SELECT TO_CHAR(completed_at AT TIME ZONE 'America/Chicago', 'YYYY-MM') AS month, COUNT(*) AS cnt
        FROM deliveries WHERE status = 'completed' AND completed_at IS NOT NULL GROUP BY 1
      ) dc ON dc.month = m.month
      LEFT JOIN (
        SELECT TO_CHAR(received_at AT TIME ZONE 'America/Chicago', 'YYYY-MM') AS month, COUNT(*) AS cnt
        FROM receiving_records GROUP BY 1
      ) pr ON pr.month = m.month
      ORDER BY m.month
    ) ma
  ),
  period_info AS (
    SELECT
      COALESCE(TO_CHAR(period_start, 'Mon YYYY'), TO_CHAR((now() AT TIME ZONE 'America/Chicago'), 'Mon YYYY')) AS name,
      COALESCE(status, 'open') AS status,
      CASE
        WHEN period_end IS NOT NULL
          THEN GREATEST(EXTRACT(DAY FROM period_end - (now() AT TIME ZONE 'America/Chicago'))::int, 0)
        ELSE EXTRACT(DAY FROM (DATE_TRUNC('month', (now() AT TIME ZONE 'America/Chicago')) + INTERVAL '1 month' - INTERVAL '1 day') - (now() AT TIME ZONE 'America/Chicago'))::int
      END AS days_remaining
    FROM accounting_periods
    WHERE status = 'open'
    ORDER BY period_start DESC
    LIMIT 1
  ),
  activity AS (
    SELECT jsonb_agg(row_to_json(af)::jsonb ORDER BY af.created_at DESC) AS arr
    FROM (
      SELECT id, event_type, description, created_at
      FROM activity_feed
      WHERE NOT public._activity_row_hidden_from_caller(event_type, related_entity_type)
      ORDER BY created_at DESC
      LIMIT 15
    ) af
  ),
  team_action_items AS (
    SELECT jsonb_agg(row_to_json(ti)::jsonb) AS arr
    FROM (
      SELECT
        tn.id,
        tn.title,
        tn.priority,
        tn.due_date::text AS due_date,
        tn.note_type,
        tn.is_pinned,
        tn.assigned_to,
        p.full_name AS assignee_name
      FROM team_notes tn
      LEFT JOIN profiles p ON p.id = tn.assigned_to
      WHERE tn.is_completed = false
        AND tn.deleted_at IS NULL
        AND (
          tn.is_pinned = true
          OR tn.priority IN ('urgent', 'high')
          OR (tn.due_date IS NOT NULL AND tn.due_date < (now() AT TIME ZONE 'America/Chicago')::date)
          OR tn.assigned_to = auth.uid()
        )
      ORDER BY
        CASE WHEN tn.is_pinned THEN 0 ELSE 1 END,
        CASE tn.priority
          WHEN 'urgent' THEN 0
          WHEN 'high'   THEN 1
          WHEN 'medium' THEN 2
          ELSE 3
        END,
        tn.due_date NULLS LAST
      LIMIT 10
    ) ti
  )

  SELECT jsonb_build_object(
    'active_orders_count',        ao.cnt,
    'open_quotes_draft',          oq.draft_cnt,
    'open_quotes_sent',           oq.sent_cnt,
    'pending_deliveries_count',   pd.cnt,
    'open_pos_count',             op.cnt,
    'team_action_items',          COALESCE(tai.arr, '[]'::jsonb),
    'inventory_available',        ia.total_available,
    'inventory_prebooked',        ia.total_prebooked,
    'on_order_units',             oou.units,
    'on_order_po_count',          oou.po_count,
    'committed_units',            cu.units,
    'committed_order_count',      cu.order_count,
    'upcoming_deliveries',        COALESCE(ud.arr, '[]'::jsonb),
    'delivery_today',             ds.today_count,
    'delivery_this_week',         ds.this_week_count,
    'delivery_unassigned',        ds.unassigned_count,
    'delivery_remainders_count',  rc.cnt,
    'quote_pipeline_draft',       qp.draft_cnt,
    'quote_pipeline_sent',        qp.sent_cnt,
    'quote_pipeline_accepted',    qp.accepted_cnt,
    'orders_ytd_total',           oytd.season_total,
    'orders_this_month',          oytd.this_month,
    'deliveries_completed_total', dcomp.season_total,
    'deliveries_completed_this_month', dcomp.this_month,
    'low_stock_count',            ls.cnt,
    'driver_issues_count',        di.cnt,
    'expired_holds_count',        eh.cnt,
    'cancelled_posted_count',     cp.cnt,
    'expiring_quotes_count',      eq.cnt,
    'overdue_deliveries_count',   od.cnt,
    'pos_expected_today_count',   pet.cnt,
    'expiring_licenses_count',    el.cnt,
    'monthly_activity',           COALESCE(mact.arr, '[]'::jsonb),
    'season_label',               CASE WHEN EXTRACT(MONTH FROM (now() AT TIME ZONE 'America/Chicago')::date) >= 10
                                    THEN EXTRACT(YEAR FROM (now() AT TIME ZONE 'America/Chicago')::date)::int || '-' || (EXTRACT(YEAR FROM (now() AT TIME ZONE 'America/Chicago')::date)::int + 1)
                                    ELSE (EXTRACT(YEAR FROM (now() AT TIME ZONE 'America/Chicago')::date)::int - 1) || '-' || EXTRACT(YEAR FROM (now() AT TIME ZONE 'America/Chicago')::date)::int
                                  END,
    'season_days_remaining',      (_season_end - (now() AT TIME ZONE 'America/Chicago')::date),
    'season_days_elapsed',        ((now() AT TIME ZONE 'America/Chicago')::date - _season_start),
    'period_name',                COALESCE(pi.name, TO_CHAR((now() AT TIME ZONE 'America/Chicago'), 'Mon YYYY')),
    'period_status',              COALESCE(pi.status, 'open'),
    'period_days_remaining',      COALESCE(pi.days_remaining, 0),
    'recent_activity',            COALESCE(act.arr, '[]'::jsonb)
  ) INTO result
  FROM active_orders       ao
  CROSS JOIN open_quotes        oq
  CROSS JOIN pending_deliveries pd
  CROSS JOIN open_pos           op
  CROSS JOIN inv_agg            ia
  CROSS JOIN on_order_units     oou
  CROSS JOIN committed_units    cu
  CROSS JOIN upcoming           ud
  CROSS JOIN delivery_stats     ds
  CROSS JOIN remainder_count    rc
  CROSS JOIN quote_pipeline     qp
  CROSS JOIN orders_ytd         oytd
  CROSS JOIN deliveries_completed dcomp
  CROSS JOIN low_stock          ls
  CROSS JOIN driver_issues      di
  CROSS JOIN expired_holds      eh
  CROSS JOIN cancelled_posted   cp
  CROSS JOIN expiring_quotes    eq
  CROSS JOIN overdue_deliveries od
  CROSS JOIN pos_expected_today pet
  CROSS JOIN expiring_licenses  el
  CROSS JOIN monthly_activity   mact
  CROSS JOIN activity           act
  CROSS JOIN team_action_items  tai
  LEFT JOIN  period_info        pi ON true;

  RETURN result;
END;
$function$;

CREATE OR REPLACE FUNCTION public._dashboard_summary_cost_impl_20261019()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  result jsonb;
BEGIN
  WITH
  -- 1. Inventory totals
  inv_agg AS (
    SELECT
      COALESCE(SUM(quantity_available), 0)  AS total_available,
      COALESCE(SUM(quantity_prebooked), 0)  AS total_prebooked
    FROM inventory
  ),

  -- 2. Low stock count
  low_stock AS (
    SELECT COUNT(*) AS cnt
    FROM inventory
    WHERE reorder_point > 0
      AND quantity_available <= reorder_point
  ),

  -- 3. Next 5 upcoming deliveries
  upcoming AS (
    SELECT jsonb_agg(row_to_json(ud)::jsonb ORDER BY ud.scheduled_date ASC) AS arr
    FROM (
      SELECT
        d.id,
        d.delivery_number,
        d.scheduled_date,
        d.status,
        jsonb_build_object('farm_name', cust.farm_name) AS customer,
        jsonb_build_object('full_name', drv.full_name)  AS driver
      FROM deliveries d
      LEFT JOIN customers cust ON cust.id = d.customer_id
      LEFT JOIN profiles  drv  ON drv.id  = d.assigned_driver
      WHERE d.status IN ('scheduled', 'in_progress')
      ORDER BY d.scheduled_date ASC
      LIMIT 5
    ) ud
  ),

  -- 4. Last 10 activity feed items
  activity AS (
    SELECT jsonb_agg(row_to_json(af)::jsonb ORDER BY af.created_at DESC) AS arr
    FROM (
      SELECT
        id,
        event_type,
        description,
        created_at
      FROM activity_feed
      WHERE NOT public._activity_row_hidden_from_caller(event_type, related_entity_type)
      ORDER BY created_at DESC
      LIMIT 10
    ) af
  ),

  -- 5. Driver issues count
  driver_issues AS (
    SELECT COUNT(*) AS cnt
    FROM deliveries
    WHERE issue_type IS NOT NULL
      AND status = 'completed'
  ),

  -- 6. Expired quote holds
  expired_holds AS (
    SELECT COUNT(DISTINCT q.id) AS cnt
    FROM quotes q
    JOIN inventory_holds ih ON ih.source_id = q.id AND ih.is_active = true
    WHERE q.status IN ('expired', 'declined')
  ),

  -- 7. Cancelled deliveries with posted invoices
  cancelled_posted AS (
    SELECT COUNT(DISTINCT d.id) AS cnt
    FROM deliveries d
    JOIN orders o ON o.id = d.order_id
    JOIN invoices i ON i.order_id = o.id
    WHERE d.status = 'cancelled'
      AND i.status = 'posted'
  )

  SELECT jsonb_build_object(
    'inventory_available',  ia.total_available,
    'inventory_prebooked',  ia.total_prebooked,
    'low_stock_count',      ls.cnt,
    'upcoming_deliveries',  COALESCE(ud.arr, '[]'::jsonb),
    'recent_activity',      COALESCE(ra.arr, '[]'::jsonb),
    'driver_issues_count',          di.cnt,
    'expired_holds_count',          eh.cnt,
    'cancelled_posted_count',       cp.cnt
  ) INTO result
  FROM inv_agg     ia
  CROSS JOIN low_stock   ls
  CROSS JOIN upcoming    ud
  CROSS JOIN activity    ra
  CROSS JOIN driver_issues   di
  CROSS JOIN expired_holds   eh
  CROSS JOIN cancelled_posted cp;

  RETURN result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_customer_summary(p_customer_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb;
  v_ar_balance bigint;
  v_order_count int;
  v_delivery_count int;
  v_credit_tier int;
  v_last_activity timestamptz;
  v_season_start date;
  v_season_end date;
BEGIN
  -- Office staff only (active admin or sales rep); every other account is refused (row 11.4).
  PERFORM public.require_admin_sales_rep_or_office();
  IF extract(month FROM (now() AT TIME ZONE 'America/Chicago')::date) >= 10 THEN
    v_season_start := make_date(extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::int, 10, 1);
    v_season_end := make_date(extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::int + 1, 9, 30);
  ELSE
    v_season_start := make_date(extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::int - 1, 10, 1);
    v_season_end := make_date(extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::int, 9, 30);
  END IF;

  SELECT COALESCE(sum(balance_cents), 0)
  INTO v_ar_balance
  FROM invoices
  WHERE customer_id = p_customer_id
    AND status IN ('posted', 'overdue');

  SELECT count(*)
  INTO v_order_count
  FROM orders
  WHERE customer_id = p_customer_id
    AND order_date >= v_season_start
    AND order_date <= v_season_end
    AND status NOT IN ('cancelled', 'voided');

  SELECT count(*)
  INTO v_delivery_count
  FROM deliveries
  WHERE customer_id = p_customer_id
    AND status = 'completed'
    AND (completed_at AT TIME ZONE 'America/Chicago')::date >= v_season_start
    AND (completed_at AT TIME ZONE 'America/Chicago')::date <= v_season_end;

  SELECT assigned_tier
  INTO v_credit_tier
  FROM customers
  WHERE id = p_customer_id;

  SELECT max(created_at)
  INTO v_last_activity
  FROM activity_feed
  WHERE customer_id = p_customer_id AND NOT public._activity_row_hidden_from_caller(event_type, related_entity_type);

  v_result := jsonb_build_object(
    'ar_balance_cents', v_ar_balance,
    'order_count', v_order_count,
    'delivery_count', v_delivery_count,
    'credit_tier', v_credit_tier,
    'last_activity', v_last_activity
  );

  RETURN v_result;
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

  SELECT jsonb_build_object(
    'total_applications', count(*)::integer,
    'total_acres_treated', COALESCE(sum(ar.total_acres), 0),
    'distinct_products', COALESCE((
      SELECT count(DISTINCT elem->>'product_name')::integer
      FROM application_records ar2,
           jsonb_array_elements(ar2.product_data) elem
      WHERE ar2.field_id = p_field_id AND ar2.season = v_season
    ), 0),
    'season', v_season
  ) INTO v_summary
  FROM application_records ar
  WHERE ar.field_id = p_field_id AND ar.season = v_season;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', ar.id,
    'record_number', ar.record_number,
    'application_date', ar.application_date,
    'application_time', ar.application_time,
    'total_acres', ar.total_acres,
    'total_volume', ar.total_volume,
    'total_volume_unit', ar.total_volume_unit,
    'product_data', ar.product_data,
    'weather_conditions', ar.weather_conditions,
    'notes', ar.notes,
    'source_type', ar.source_type,
    'source_id', ar.source_id,
    'applicator_name', COALESCE(ar.applicator_name, p.full_name, 'Unknown'), -- D1: prefer the completion-time snapshot (N2-7 #106b); profiles is the legacy fallback.
    'vehicle_name', v.vehicle_name
  ) ORDER BY ar.application_date DESC, ar.application_time DESC), '[]'::jsonb)
  INTO v_records
  FROM application_records ar
  LEFT JOIN profiles p ON p.id = ar.applicator_id
  LEFT JOIN vehicles v ON v.id = ar.vehicle_id
  WHERE ar.field_id = p_field_id AND ar.season = v_season;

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


CREATE OR REPLACE FUNCTION public.create_rebate_claim(
  p_program_id uuid,
  p_quantity numeric,
  p_claim_amount_cents bigint,
  p_order_id uuid DEFAULT NULL::uuid,
  p_customer_id uuid DEFAULT NULL::uuid,
  p_product_id uuid DEFAULT NULL::uuid,
  p_notes text DEFAULT NULL::text,
  p_idempotency_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
  v_order_customer uuid;
  v_is_payer boolean;
  v_program_product uuid;
  v_order_deleted boolean;
  v_links_checked boolean := false;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: create_rebate_claim requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF is_sales_rep() AND EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND 'rebates' = ANY(p.denied_pages)
  ) THEN RAISE EXCEPTION 'PAGE_ACCESS_DENIED' USING ERRCODE = '42501'; END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'program_id', p_program_id, 'quantity', p_quantity,
    'claim_amount_cents', p_claim_amount_cents, 'order_id', p_order_id,
    'customer_id', p_customer_id, 'product_id', p_product_id, 'notes', p_notes));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'create_rebate_claim', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  -- Both roles use the same link rules. Bound retries keep their saved receipt.
  -- Any missing reference skips both checks so its foreign-key error is reported first.
  IF v_replay IS NULL
    AND EXISTS (SELECT 1 FROM public.rebate_programs WHERE id = p_program_id)
    AND (p_order_id IS NULL OR EXISTS (SELECT 1 FROM public.orders WHERE id = p_order_id))
    AND (p_customer_id IS NULL OR EXISTS (SELECT 1 FROM public.customers WHERE id = p_customer_id))
    AND (p_product_id IS NULL OR EXISTS (SELECT 1 FROM public.products WHERE id = p_product_id))
  THEN
    v_links_checked := true;
    -- A deleted order is refused before any payer check, so payer status cannot be inferred from it.
    IF p_order_id IS NOT NULL THEN
      SELECT deleted_at IS NOT NULL INTO v_order_deleted FROM public.orders
      WHERE id = p_order_id FOR SHARE;
      -- A row gone since the existence check leaves the late-reference refusal below to decide.
      IF NOT FOUND THEN v_links_checked := false; END IF;
      IF v_order_deleted THEN
        RAISE EXCEPTION 'REBATE_CLAIM_ORDER_DELETED' USING ERRCODE = '22023';
      END IF;
    END IF;

    IF p_product_id IS NOT NULL THEN
      SELECT product_id INTO v_program_product FROM public.rebate_programs
      WHERE id = p_program_id FOR SHARE;
      IF NOT FOUND THEN v_links_checked := false; END IF;
      IF v_program_product IS NOT NULL AND v_program_product IS DISTINCT FROM p_product_id THEN
        RAISE EXCEPTION 'REBATE_CLAIM_PROGRAM_PRODUCT_MISMATCH' USING ERRCODE = '22023';
      END IF;
    END IF;

    IF p_order_id IS NOT NULL AND p_customer_id IS NOT NULL THEN
      SELECT customer_id INTO v_order_customer FROM public.orders
      WHERE id = p_order_id FOR SHARE;
      IF FOUND THEN
        v_is_payer := v_order_customer = p_customer_id;
        IF public._order_has_bill_split(p_order_id) THEN
          IF EXISTS (SELECT 1 FROM public.order_items oi WHERE oi.order_id = p_order_id) THEN
            SELECT EXISTS (
              SELECT 1 FROM public.order_items oi
              CROSS JOIN LATERAL public._bill_split_line_shares(oi.id, 0, 0) payer
              WHERE oi.order_id = p_order_id AND payer.customer_id = p_customer_id
            ) INTO v_is_payer;
          ELSE
            SELECT COALESCE(bool_or(s.customer_id = p_customer_id), false)
              OR (v_order_customer = p_customer_id AND COALESCE(sum(s.split_percentage), 0) < 100)
              INTO v_is_payer
              FROM public.order_shares s WHERE s.order_id = p_order_id;
          END IF;
        END IF;
        IF v_is_payer IS DISTINCT FROM true THEN
          RAISE EXCEPTION 'REBATE_CLAIM_ORDER_CUSTOMER_MISMATCH' USING ERRCODE = '22023';
        END IF;
      ELSE
        v_links_checked := false;
      END IF;
    END IF;
  END IF;
  v_result := public._create_rebate_claim_replay_impl_20261015(
    p_program_id, p_quantity, p_claim_amount_cents, p_order_id, p_customer_id, p_product_id,
    p_notes, p_idempotency_key);
  -- A skipped check expects a foreign-key error. A save here means a reference appeared mid-call; refuse it.
  IF v_replay IS NULL AND NOT v_links_checked THEN
    RAISE EXCEPTION 'REBATE_CLAIM_LINKS_CHANGED_RETRY' USING ERRCODE = '40001';
  END IF;
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'create_rebate_claim', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

DO $postflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid = 'public.create_rebate_claim(uuid,numeric,bigint,uuid,uuid,uuid,text,text)'::regprocedure
      AND md5(replace(prosrc, chr(13), '')) = 'de7210c639e68ca4eb05e729e9f861f5'
      AND prosecdef AND proowner = 'postgres'::regrole
      AND proconfig = ARRAY['search_path=public, pg_temp']
  ) OR has_function_privilege('anon', 'public.create_rebate_claim(uuid,numeric,bigint,uuid,uuid,uuid,text,text)', 'EXECUTE')
    OR NOT has_function_privilege('authenticated', 'public.create_rebate_claim(uuid,numeric,bigint,uuid,uuid,uuid,text,text)', 'EXECUTE')
    OR NOT has_function_privilege('service_role', 'public.create_rebate_claim(uuid,numeric,bigint,uuid,uuid,uuid,text,text)', 'EXECUTE')
    OR (SELECT count(*) FROM pg_policy
        WHERE polrelid IN ('public.rebate_claims'::regclass, 'public.rebate_programs'::regclass)
          AND polcmd IN ('r', '*') AND pg_get_expr(polqual, polrelid) LIKE '%denied_pages%') <> 2
    OR (SELECT count(*) FROM pg_policy
        WHERE polrelid IN ('public.rebate_claims'::regclass, 'public.rebate_programs'::regclass) AND polcmd IN ('r', '*')) <> 2
    OR (SELECT count(*) FROM pg_catalog.pg_policies
        WHERE schemaname = 'public' AND tablename = 'activity_feed' AND cmd IN ('SELECT', 'ALL')) <> 1
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies
        WHERE schemaname = 'public' AND tablename = 'activity_feed' AND policyname = 'activity_select'
          AND qual LIKE '%office%' AND qual LIKE '%_activity_row_hidden_from_caller%')
    OR (SELECT count(*) FROM pg_catalog.pg_proc
        WHERE (oid, md5(replace(prosrc, chr(13), ''))) IN (
          ('public.operational_dashboard_summary()'::regprocedure, '691280bf76ba27004f6e239ca895a262'),
          ('public._dashboard_summary_cost_impl_20261019()'::regprocedure, '398119121f2fc882542dbd3ebd6b0ad1'),
          ('public.get_customer_summary(uuid)'::regprocedure, '2fbdbc205dc2fa04df5f804c0c8ef6b2'),
          ('public.get_field_dashboard(uuid,integer)'::regprocedure, 'd23f7db79cea23d77983d3459e802264'))
          AND prosecdef AND proowner = 'postgres'::regrole) <> 4
    OR has_function_privilege('anon', 'public._activity_row_hidden_from_caller(text,text)', 'EXECUTE')
    OR NOT has_function_privilege('authenticated', 'public._activity_row_hidden_from_caller(text,text)', 'EXECUTE')
  THEN RAISE EXCEPTION 'REBATE_CLAIM_LINKS_POSTFLIGHT_MISMATCH'; END IF;
END
$postflight$;
