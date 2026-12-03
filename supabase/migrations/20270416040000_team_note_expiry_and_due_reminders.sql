-- #2715 Team Board (Mason, 2026-12-02): announcements expire, dated or assigned notes are tracked work,
-- and due-date reminders go out 3 days before, on the day and 2 days after (Central date).
-- Contract: docs/plans/2026-12-02-team-board-expiry-tracking-reminders-CONTRACT.md.
--   * New: team_note_due_reminders ledger (RLS, admin read only) + send_team_note_due_reminders() hourly
--     sweep writing in-app notifications to the active assignee, else the active creator. Announcements get
--     no after-reminder.
--   * get_team_workload: open work leaves out announcements past their last day; overdue leaves out
--     announcements (they expire instead).
--   * operational_dashboard_summary: team_action_items leaves out announcements past their last day.
--   Re-emitted from their newest bodies (get_team_workload: 20261204110000; operational_dashboard_summary:
--   20270416010000, keeping its rebate-hide activity filter) with only those predicates added; signatures,
--   SECURITY DEFINER, search_path, owner and grants unchanged. The preflight pins the pre-image md5s.
-- No existing row is written. Re-runnable: preflight accepts the pre-image or this file's body; the table,
-- index and policy are created only if missing; the cron job is re-pointed by name.
-- Rollback (stop sends first): SELECT cron.unschedule('team-note-due-reminders'); then a forward migration
-- re-emitting the two pre-images (20261204110000 and 20270416010000). Keep the ledger so a later re-enable sends nothing twice.
DO $preflight$
DECLARE
  v_row record;
  v_fn pg_proc;
BEGIN
  FOR v_row IN SELECT * FROM (VALUES
    ('operational_dashboard_summary()', '691280bf76ba27004f6e239ca895a262', '799ad260aed43d8b9a4a12905d57fd66'),
    ('get_team_workload()', '2915daf61d2444f8a2d065590ac20fdb', '41cef289d7d81bb1bc3f2074792ec7cf')
  ) AS t(sig, pre_md5, post_md5)
  LOOP
    SELECT * INTO v_fn FROM pg_proc WHERE oid = to_regprocedure('public.' || v_row.sig);
    IF v_fn.oid IS NULL THEN
      RAISE EXCEPTION 'PREFLIGHT_FAIL: % is missing', v_row.sig;
    END IF;
    IF md5(replace(v_fn.prosrc, chr(13), '')) NOT IN (v_row.pre_md5, v_row.post_md5)
       OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
       OR NOT v_fn.prosecdef
       OR coalesce((SELECT array_agg(g::text ORDER BY g::text COLLATE "C") FROM unnest(v_fn.proacl) g)::text, 'NULL') IS DISTINCT FROM '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}'
       OR pg_get_userbyid(v_fn.proowner) <> 'postgres' THEN
      RAISE EXCEPTION 'PREFLIGHT_FAIL: % body, settings, SECURITY DEFINER, owner or grants drifted; re-review the current definition', v_row.sig;
    END IF;
  END LOOP;
END;
$preflight$;

-- ─── Reminder ledger: one row per reminder sent; its key makes a repeat impossible ───
CREATE TABLE IF NOT EXISTS public.team_note_due_reminders (
  note_id       uuid NOT NULL REFERENCES public.team_notes(id) ON DELETE CASCADE,
  due_date      date NOT NULL,
  reminder_kind text NOT NULL CHECK (reminder_kind IN ('before_3', 'due_day', 'after_2')),
  recipient_id  uuid REFERENCES public.profiles(id) ON DELETE SET NULL, -- a deleted profile keeps the sent record
  sent_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (note_id, due_date, reminder_kind)
);
CREATE INDEX IF NOT EXISTS team_note_due_reminders_recipient_id_idx ON public.team_note_due_reminders (recipient_id);

COMMENT ON TABLE public.team_note_due_reminders IS
  'Append-only ledger of Team Board due-date reminders (#2715). The key (note, due date, kind) stops a second reminder for the same day; a moved due date gets fresh reminders. Written only by send_team_note_due_reminders(); no updated_at because rows are never updated.';

ALTER TABLE public.team_note_due_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.team_note_due_reminders FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.team_note_due_reminders TO authenticated;
GRANT ALL ON TABLE public.team_note_due_reminders TO service_role;

-- Admins may read the ledger to answer "was I reminded?"; nobody writes it from the app.
DROP POLICY IF EXISTS team_note_due_reminders_admin_select ON public.team_note_due_reminders;
CREATE POLICY team_note_due_reminders_admin_select ON public.team_note_due_reminders
  FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));

-- ─── Daily sweep ───
CREATE OR REPLACE FUNCTION public.send_team_note_due_reminders(p_idempotency_key text DEFAULT NULL)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- Mason 2026-12-02: Central time decides the day.
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_sent  integer := 0;
  r       record;
BEGIN
  -- Cron only. p_idempotency_key is accepted for the RPC contract; the ledger key
  -- (note, due date, kind) is the natural idempotency key, so a re-run sends nothing twice.
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: team note reminders run from the scheduler only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Rows a user is editing right now are skipped (SKIP LOCKED) and picked up by the next hourly run,
  -- so a reminder never goes out for a change that commits mid-sweep.
  FOR r IN
    SELECT
      tn.id,
      tn.title,
      tn.note_type,
      tn.due_date,
      -- Mason 2026-12-02: the assignee, else the creator (also when the assignee's account is inactive).
      COALESCE(assignee.id, creator.id) AS recipient_id,
      CASE
        WHEN tn.due_date = v_today + 3 THEN 'before_3'
        WHEN tn.due_date = v_today THEN 'due_day'
        -- Announcements leave the board after their date, so no after-reminder.
        WHEN tn.due_date = v_today - 2 AND tn.note_type <> 'announcement' THEN 'after_2'
      END AS reminder_kind
    FROM public.team_notes tn
    LEFT JOIN public.profiles assignee ON assignee.id = tn.assigned_to AND assignee.is_active = true
    LEFT JOIN public.profiles creator ON creator.id = tn.created_by AND creator.is_active = true
    WHERE tn.deleted_at IS NULL
      AND tn.is_completed = false
      AND tn.due_date IN (v_today + 3, v_today, v_today - 2)
      AND NOT (tn.due_date = v_today - 2 AND tn.note_type = 'announcement')
      AND COALESCE(assignee.id, creator.id) IS NOT NULL
    ORDER BY tn.id
    FOR UPDATE OF tn SKIP LOCKED
  LOOP
    -- One bad row must not stop everyone else's reminders: each send is its own subtransaction.
    BEGIN
      INSERT INTO public.team_note_due_reminders (note_id, due_date, reminder_kind, recipient_id)
      VALUES (r.id, r.due_date, r.reminder_kind, r.recipient_id)
      ON CONFLICT DO NOTHING;
      CONTINUE WHEN NOT FOUND;

      INSERT INTO public.notifications (
        user_id, notification_type, title, message, related_entity_type, related_entity_id
      ) VALUES (
        r.recipient_id,
        'task_due_reminder',
        CASE
          WHEN r.note_type = 'announcement' AND r.reminder_kind = 'before_3' THEN 'Announcement ends in 3 days'
          WHEN r.note_type = 'announcement' THEN 'Announcement ends today'
          WHEN r.reminder_kind = 'before_3' THEN 'Due in 3 days'
          WHEN r.reminder_kind = 'due_day' THEN 'Due today'
          ELSE 'Overdue by 2 days'
        END,
        '"' || left(r.title, 120) || '" ' ||
        CASE
          WHEN r.note_type = 'announcement' THEN 'is on the board through ' || to_char(r.due_date, 'Mon FMDD') || '.'
          WHEN r.reminder_kind = 'after_2' THEN 'was due ' || to_char(r.due_date, 'Mon FMDD') || ' and is still open.'
          ELSE 'is due ' || to_char(r.due_date, 'Mon FMDD') || '.'
        END,
        'team_note',
        r.id
      );
      v_sent := v_sent + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'team note reminder % for note % failed: %', r.reminder_kind, r.id, SQLERRM;
    END;
  END LOOP;

  RETURN v_sent;
END;
$function$;

REVOKE ALL ON FUNCTION public.send_team_note_due_reminders(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.send_team_note_due_reminders(text) TO service_role;

COMMENT ON FUNCTION public.send_team_note_due_reminders(text) IS
  'Cron sweep (#2715, Mason 2026-12-02): in-app reminder 3 days before, on, and 2 days after a Team Board due date (Central). Announcements get only the first two. Open, non-deleted notes only; recipient is the active assignee, else the active creator. Idempotent through team_note_due_reminders.';

-- caller-analysis: send_team_note_due_reminders :: new cron fn; no UI caller; EXECUTE revoked from PUBLIC/anon/authenticated, and the body refuses any JWT caller; pg_cron runs as the owner.

-- Every hour at :15, all day: an item dated, assigned or reopened any time that Central day still gets
-- that day's reminder, and a failed run is retried an hour later. The ledger stops repeats.
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'team-note-due-reminders') THEN
    PERFORM cron.unschedule('team-note-due-reminders');
  END IF;
  PERFORM cron.schedule('team-note-due-reminders', '15 * * * *', 'SELECT public.send_team_note_due_reminders()');
END;
$cron$;

-- ─── Workload: expired announcements are not open work; announcements are never overdue ───
CREATE OR REPLACE FUNCTION public.get_team_workload()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
  SELECT jsonb_agg(row_to_json(t) ORDER BY t.full_name)
  INTO v_result
  FROM (
    SELECT
      p.id,
      p.full_name,
      p.role,
      (SELECT count(*)
       FROM team_notes tn
       WHERE tn.assigned_to = p.id
         AND tn.is_completed = false
         AND tn.deleted_at IS NULL
         -- #2715: an announcement past its last day is history, not open work.
         AND NOT (tn.note_type = 'announcement' AND tn.due_date IS NOT NULL AND tn.due_date < v_today)
      )::int AS open_tasks,
      (SELECT count(*)
       FROM team_notes tn
       WHERE tn.assigned_to = p.id
         AND tn.is_completed = false
         AND tn.deleted_at IS NULL
         AND tn.due_date < v_today
         -- #2715: announcements expire instead of going overdue.
         AND tn.note_type <> 'announcement'
      )::int AS overdue_tasks,
      (SELECT count(*)
       FROM deliveries d
       WHERE d.assigned_driver = p.id
         AND d.scheduled_date = v_today
         AND d.status IN ('scheduled', 'in_progress')
      )::int AS today_deliveries,
      (SELECT count(*)
       FROM deliveries d
       WHERE d.assigned_driver = p.id
         AND d.scheduled_date >= date_trunc('week', v_today)
         AND d.scheduled_date < date_trunc('week', v_today) + interval '7 days'
         AND d.status IN ('scheduled', 'in_progress', 'completed')
      )::int AS week_deliveries
    FROM profiles p
    WHERE p.is_active = true
  ) t;

  RETURN COALESCE(v_result, '[]'::jsonb);
END;
$function$;

-- ─── Dashboard action items: expired announcements are history ───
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
        -- #2715 (Mason, 2026-12-02): an announcement's date is its last day; once past, it is history, not an action item.
        AND NOT (tn.note_type = 'announcement' AND tn.due_date IS NOT NULL AND tn.due_date < (now() AT TIME ZONE 'America/Chicago')::date)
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

DO $postflight$
DECLARE
  v_row record;
  v_fn pg_proc;
BEGIN
  FOR v_row IN SELECT * FROM (VALUES
    ('operational_dashboard_summary()', '799ad260aed43d8b9a4a12905d57fd66'),
    ('get_team_workload()', '41cef289d7d81bb1bc3f2074792ec7cf')
  ) AS t(sig, post_md5)
  LOOP
    SELECT * INTO v_fn FROM pg_proc WHERE oid = to_regprocedure('public.' || v_row.sig);
    IF v_fn.oid IS NULL
       OR md5(replace(v_fn.prosrc, chr(13), '')) <> v_row.post_md5
       OR coalesce((SELECT array_agg(g::text ORDER BY g::text COLLATE "C") FROM unnest(v_fn.proacl) g)::text, 'NULL') IS DISTINCT FROM '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}' THEN
      RAISE EXCEPTION 'POSTFLIGHT_FAIL: % did not take the new body or its grants changed', v_row.sig;
    END IF;
  END LOOP;
  IF has_function_privilege('authenticated', 'public.send_team_note_due_reminders(text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.send_team_note_due_reminders(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: send_team_note_due_reminders is callable from the app';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.team_note_due_reminders'::regclass) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: team_note_due_reminders has RLS off';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'team-note-due-reminders') THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: team-note-due-reminders is not scheduled';
  END IF;
END;
$postflight$;
