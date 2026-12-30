-- T2.2 (December close, Track 2), database half: finance charges on the right balance, day-counted APR (KI-132).
-- RULE (Mason, 23 Dec 2026): 15 grace days from the due date; paid inside them, no charge; after that interest counts from
--   the first day late (due Nov 15, unpaid Dec 1: from Nov 16). Rates are always APR (yearly), per customer.
--   Mason, 25 Dec 2026: unused prepay stops interest while it sits there, even if it is used on something else before the
--   run; and a skipped month's days are charged by the next run, each day once.
-- WHAT:
--   1. app_settings 'finance_charge_default_grace_days' = '15' (text, like 'finance_charge_min_balance_cents'). A
--      customer's grace is GREATEST(its own grace days, that default).
--   2. public.finance_charge_coverage: one row per uncovered stretch a charge billed on an invoice (counted_from ..
--      charged_through, the net cents and days). Only the run writes it; admins can read it. Coverage is RECORDED,
--      never guessed.
--   3. _finance_charge_lines_20261224 (one row per qualifying invoice and net amount) and _finance_charge_base_20261224 (one row per
--      customer): the ONLY place the charge is worked out, so the run and its preview cannot drift. Qualifying: posted or
--      overdue, not misc_charge / opening_balance, balance > 0, as-of after due date + grace (grace decides only
--      whether an invoice qualifies today; it never moves a start day). Open credit memos plus free prepay (sum of
--      prepay_credits.balance_cents) are applied oldest due date first; net_i is what is left. A day on which prepay
--      sat unused that was used or refunded later is worked out with that prepay still there (from the prepay's own
--      dates), so an invoice can have a lower net_i on those days. That only ever lowers a charge.
--      days_i = every day in [due_date_i + 1, as_of] that no standing charge covers (standing: its charge invoice is
--      not voided, cancelled or deleted), from the invoice's own coverage rows;
--      a voided charge's days come back. Old charges written before this migration have no coverage rows: they count
--      as covering every day up to their period_end for each invoice of that customer due before it (under-charge
--      only). A line with no day left is dropped (after the credits are allocated). interest =
--      ROUND(sum(net_i * days_i) * APR / 36500), numeric throughout (no bigint product), one rounding per customer.
--      The base and lines helpers have no service_role grant (only the postgres-owned run and preview call them);
--      service_role holds nothing on finance_charge_coverage.
--   4. _generate_finance_charges_idem_impl_20260721 charges that interest; finance_charges.base_amount_cents = sum net_i,
--      period_start = first day counted, period_end = as-of, and one coverage row per uncovered stretch per invoice the
--      charge assessed, the ones credits or prepay took to $0 included (Sol r4 HIGH: assessed days are assessed; a
--      customer with no charge in a run gets no rows, so a later run picks those days up, at what was uncovered then). Text "8% APR on
--      $800.00 overdue (after $200.00 credits and prepayment), 46 days", or "8% APR on 3 overdue invoices" with one
--      line per invoice in header_notes (an invoice with two amounts: "$600.00, 46 days; $1,000.00, 31 days"). The minimum balance compares with the netted base. Each customer is locked
--      (advisory, customer id order, all before any invoice is numbered) and worked out from ONE read. Result JSON
--      adds already_charged (counted before the interest filter; skipped_already_charged keeps the same number) and
--      total_charged_cents. It takes any date: only the public run below and the prover reach it.
--   5. _finance_charge_preview_20261224 (internal, any date) and preview_finance_charges (public, today only): same
--      columns in the same order (overdue_balance_cents stays gross; grace_days is the grace that applies; days_overdue
--      is the most days charged on one invoice; charge_amount_cents is the new charge) plus prepay_available_cents and
--      base_amount_cents at the end. A new RETURNS TABLE needs DROP + CREATE: owner, SECURITY DEFINER, STABLE,
--      search_path and grants are re-stated and checked below.
--   6. generate_finance_charges (public, re-emitted from 20260721145936): the same key and actor checks, then today
--      only. TODAY ONLY (Sol r3): the public preview and run refuse any date but today in
--      America/Chicago (FINANCE_CHARGE_TODAY_ONLY). Balances cannot be rebuilt for a past date, so a back-dated run is
--      not offered; days not charged yet are picked up by the next run. The date-parametric internals stay for the
--      prover; no API role (anon, authenticated, service_role) can run them. Generate carries each customer's
--      previewed amount (p_expected_charges, Sol r4): any customer whose amount differs today creates nothing.
--   7. Trigger invoices_finance_charge_bill_to_lock_20261224 (BEFORE UPDATE OF customer_id, when it changes): an
--      invoice a finance_charges row points at cannot be moved to another customer (FINANCE_CHARGE_BILL_TO_LOCKED).
--      Its notes name this customer's invoices and its coverage is this customer's. The only writer of
--      invoices.customer_id is save_invoice (no customer merge exists).
-- NOT CHANGED: admin only, the month advisory lock, once per month (NOT EXISTS on a non-void charge in the month),
--   check_period_open, idempotency (contract generate_finance_charges_v2), no reverse function (voiding the charge
--   invoice frees the month).
-- BASE BODIES: md5(prosrc) _generate_finance_charges_idem_impl_20260721 2622a1c0ba8e85cdf1b835c88f9dd691 and
--   preview_finance_charges 9496901b2964bccdf214a5375f5157ea (20270420180000 m14), generate_finance_charges
--   (20260721145936); the preflight pins body + settings + owner + grants of all three.
-- ROLLBACK: roll forward with a corrected migration; never drop the preview while screens call it.
SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF to_regprocedure('public._finance_charge_base_20261224(uuid,date)') IS NOT NULL
     OR to_regclass('public.finance_charge_coverage') IS NOT NULL
     OR to_regprocedure('public._finance_charge_lines_20261224(uuid,date,integer,bigint)') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
                 AND proname IN ('_finance_charge_base_20261224', '_finance_charge_lines_20261224',
                                 '_finance_charge_preview_20261224', '_finance_charge_bill_to_lock_20261224')) THEN
    RAISE EXCEPTION 'FINANCE_CHARGE_DAY_INTEREST_PREFLIGHT: already applied';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
       AND proname IN ('_generate_finance_charges_idem_impl_20260721', 'generate_finance_charges', 'preview_finance_charges')) <> 3 THEN
    RAISE EXCEPTION 'FINANCE_CHARGE_DAY_INTEREST_PREFLIGHT: a finance-charge function is missing or has an overload';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_depend d WHERE d.refclassid = 'pg_proc'::regclass
              AND d.refobjid IN (to_regprocedure('public.preview_finance_charges(date)'),
                                 to_regprocedure('public.generate_finance_charges(date,uuid,uuid[],text)'),
                                 to_regprocedure('public._generate_finance_charges_idem_impl_20260721(date,uuid,uuid[],text)'))
              AND d.deptype = 'n') THEN
    RAISE EXCEPTION 'FINANCE_CHARGE_DAY_INTEREST_PREFLIGHT: an object depends on a finance-charge function this replaces';
  END IF;
  IF (SELECT string_agg(md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.provolatile::text || '|' || p.proowner::regrole::text || '|' || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)), '<none>') || '|' || pg_get_function_arguments(p.oid) || '|' || pg_get_function_result(p.oid) || '|' || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g, chr(31) ORDER BY g) FROM (SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':' || a.is_grantable::text AS g FROM aclexplode(p.proacl) a) x), '<empty>') END), ',' ORDER BY p.proname) FROM pg_proc p WHERE p.oid IN (to_regprocedure('public._generate_finance_charges_idem_impl_20260721(date,uuid,uuid[],text)'), to_regprocedure('public.generate_finance_charges(date,uuid,uuid[],text)'), to_regprocedure('public.preview_finance_charges(date)')))
       IS DISTINCT FROM 'b2959e88db26a2c9c97acc9e57951deb,ec73497bfbffe9a7235efe9b02b32345,8af99da3086c65a42167a6cd66e110c8' THEN
    RAISE EXCEPTION 'FINANCE_CHARGE_DAY_INTEREST_PREFLIGHT: a finance-charge function drifted from its reviewed definition (20270420180000, 20260721145936)';
  END IF;
END;
$preflight$;

-- 1. The default grace (Mason, 23 Dec: 15 days). Stored as text, like finance_charge_min_balance_cents.
INSERT INTO public.app_settings (setting_key, setting_value)
VALUES ('finance_charge_default_grace_days', '15')
ON CONFLICT (setting_key) DO NOTHING;

-- 2. What each charge covered, per invoice. Written only by the SECURITY DEFINER run (no insert, update or delete
--    policy); never updated, so no updated_at. A void or cancel of the charge invoice frees its days (the readers
--    below ignore coverage of a voided, cancelled or deleted charge invoice).
CREATE TABLE public.finance_charge_coverage (
  finance_charge_id uuid NOT NULL REFERENCES public.finance_charges(id),
  invoice_id        uuid NOT NULL REFERENCES public.invoices(id),
  counted_from      date NOT NULL,
  charged_through   date NOT NULL,
  net_cents         bigint NOT NULL,
  days              integer NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  -- one row per uncovered stretch of days a charge billed on an invoice (a charge can fill several gaps)
  PRIMARY KEY (finance_charge_id, invoice_id, counted_from),
  CHECK (charged_through >= counted_from)
);
-- ponytail: no exclusion constraint against overlapping coverage, because a voided charge keeps its rows (its days
-- are free again); the calculation below, which counts only days no standing charge covers, is the guard.
CREATE INDEX idx_finance_charge_coverage_invoice ON public.finance_charge_coverage(invoice_id);
ALTER TABLE public.finance_charge_coverage ENABLE ROW LEVEL SECURITY;
CREATE POLICY "finance_charge_coverage_select_admin" ON public.finance_charge_coverage
  AS PERMISSIVE
  FOR SELECT
  TO authenticated
  USING (
    (SELECT profiles.role FROM profiles
      WHERE profiles.id = (SELECT auth.uid())
        AND profiles.is_active = true) = 'admin'::text
  );
REVOKE ALL ON TABLE public.finance_charge_coverage FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.finance_charge_coverage TO authenticated;

-- 3. The one calculation. Internal helpers: no API role runs them; the SECURITY DEFINER callers run them as postgres.
CREATE FUNCTION public._finance_charge_lines_20261224(p_customer_id uuid, p_as_of date, p_grace_days integer, p_credit_cents bigint)
 RETURNS TABLE(invoice_id uuid, invoice_number text, due_date date, balance_cents bigint, net_cents bigint, days integer, counted_from date, charged_through date, gaps datemultirange)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- One row per invoice and net amount. ponytail: each invoice's balance on the run date is used for every counted day;
  -- a partial payment inside the period is not split by date. Upgrade path: a per-day balance from the payment ledger.
  WITH standing AS (
    -- this customer's charges whose charge invoice still stands; a voided, cancelled or deleted charge invoice frees
    -- its days (a charge invoice cannot be moved to another customer: the bill-to lock trigger below)
    SELECT fc.id, fc.period_end,
           NOT EXISTS (SELECT 1 FROM public.finance_charge_coverage cov WHERE cov.finance_charge_id = fc.id) AS legacy
      FROM public.finance_charges fc
      JOIN public.invoices charge_invoice ON charge_invoice.id = fc.invoice_id
     WHERE fc.customer_id = p_customer_id
       AND charge_invoice.deleted_at IS NULL
       AND charge_invoice.status NOT IN ('voided', 'cancelled')
  ), qualifying AS (
    SELECT i.id, i.invoice_number, i.due_date, i.invoice_date, i.balance_cents::bigint AS bal,
           COALESCE(sum(i.balance_cents) OVER (ORDER BY i.due_date, i.invoice_date, i.id
                                               ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS older
      FROM public.invoices i
     WHERE i.customer_id = p_customer_id
       AND i.status IN ('posted', 'overdue')
       AND i.balance_cents > 0
       AND i.deleted_at IS NULL
       AND i.invoice_type NOT IN ('misc_charge', 'opening_balance')
       AND i.due_date IS NOT NULL
       -- grace decides only whether the invoice qualifies today; it never moves a counted day
       -- clamped (Sol r4): a grace of 2,147,483,647 days must not overflow the date and abort the batch
       AND p_as_of > i.due_date + LEAST(GREATEST(p_grace_days, 0), 36500)
  ), gapped AS (
    -- the days charged are every day from the day after the due date through the as-of date that no standing charge
    -- covers: a voided charge's days come back, a back-dated run fills only what is still open, no day counts twice
    SELECT q.*,
           datemultirange(daterange(q.due_date + 1, p_as_of, '[]'))
           - COALESCE((SELECT range_agg(c.r) FROM (
                SELECT daterange(cov.counted_from, cov.charged_through, '[]') AS r
                  FROM public.finance_charge_coverage cov
                  JOIN standing st ON st.id = cov.finance_charge_id
                 WHERE cov.invoice_id = q.id
                UNION ALL
                -- ponytail: a charge written before coverage was recorded (no coverage rows) counts as covering
                -- every day up to its period_end for each invoice due before it. That can only under-charge, never
                -- charge a day twice; it fades out once every invoice open before this migration is settled.
                SELECT daterange(NULL, st.period_end, '[]')
                  FROM standing st
                 WHERE st.legacy AND q.due_date < st.period_end) c), '{}'::datemultirange) AS gaps
      FROM qualifying q
  ), sat AS (
    -- Unused prepay stops interest while it sits there (Mason, 25 Dec 2026): prepay used or refunded since, with the days
    -- it sat unused (from_day up to, not including, used_day) and the invoice it went to (none for a refund). Prepay
    -- still free today is in p_credit_cents. An application a returned check took back is not counted: that money never
    -- arrived. The day it came in is the payment's own date when that is earlier than the day it was entered.
    SELECT LEAST((pc.created_at AT TIME ZONE 'America/Chicago')::date, paid.payment_date) AS from_day,
           u.used_day, u.cents, t.due_date, t.invoice_date, t.id, (t.posted_at AT TIME ZONE 'America/Chicago')::date AS posted_day
      FROM public.prepay_credits pc
      LEFT JOIN public.allocation_sets paid ON paid.id = pc.allocation_set_id
      CROSS JOIN LATERAL (
        SELECT (pa.applied_at AT TIME ZONE 'America/Chicago')::date AS used_day, pa.applied_amount_cents AS cents, pa.invoice_id
          FROM public.prepay_applications pa
         WHERE pa.prepay_credit_id = pc.id
           AND NOT EXISTS (SELECT 1 FROM public.money_reversal_lines back WHERE back.prepay_application_id = pa.id)
        UNION ALL
        SELECT COALESCE(mr.occurred_on, mr.entry_date), ml.amount_cents, NULL::uuid
          FROM public.money_reversal_lines ml
          JOIN public.money_reversals mr ON mr.id = ml.reversal_id
         WHERE ml.prepay_credit_id = pc.id AND ml.line_kind = 'prepay_credit' AND mr.kind = 'outside_refund') u
      LEFT JOIN public.invoices t ON t.id = u.invoice_id AND t.customer_id = p_customer_id
                                 AND t.invoice_type NOT IN ('misc_charge', 'opening_balance')
     WHERE pc.customer_id = p_customer_id
  ), spans AS (
    -- the stretches between those days; with no such prepay, one stretch without ends
    SELECT x.d, daterange(x.d, lead(x.d) OVER (ORDER BY x.d NULLS FIRST)) AS span
      FROM (SELECT NULL::date AS d UNION SELECT from_day FROM sat UNION SELECT used_day FROM sat
             UNION SELECT posted_day FROM sat) x
  ), split AS (
    SELECT g.id, g.invoice_number, g.due_date, g.invoice_date, g.bal, g.gaps * datemultirange(sp.span) AS part,
           -- credits and prepay cover the oldest due date first (over every qualifying invoice, before any with no
           -- day left is dropped); what is left of each invoice, never below 0. Prepay that sat there on these days
           -- counts too, unless it later went to this invoice (already off its balance) or to an older one that was
           -- already posted that day (the one it was covering).
           GREATEST(0, LEAST(g.bal, g.older + g.bal - GREATEST(p_credit_cents, 0) - COALESCE((
             SELECT sum(s.cents) FROM sat s
              WHERE s.from_day <= sp.d AND sp.d < s.used_day
                AND NOT COALESCE(s.id = g.id OR (s.posted_day <= sp.d
                                         AND (s.due_date, s.invoice_date, s.id) < (g.due_date, g.invoice_date, g.id)), false)), 0)))::bigint AS net
      FROM gapped g
     CROSS JOIN spans sp
  ), merged AS (
    SELECT sl.id, sl.invoice_number, sl.due_date, sl.invoice_date, sl.bal, sl.net, range_agg(sl.part) AS gaps
      FROM split sl
     WHERE NOT isempty(sl.part)
     GROUP BY sl.id, sl.invoice_number, sl.due_date, sl.invoice_date, sl.bal, sl.net
  )
  SELECT m.id, m.invoice_number::text, m.due_date, m.bal, m.net,
         (SELECT sum(upper(r) - lower(r)) FROM unnest(m.gaps) AS r)::integer,
         lower(m.gaps),
         upper(m.gaps) - 1,
         m.gaps
    FROM merged m
   ORDER BY m.due_date, m.invoice_date, m.id, lower(m.gaps);
$function$;
ALTER FUNCTION public._finance_charge_lines_20261224(uuid, date, integer, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._finance_charge_lines_20261224(uuid, date, integer, bigint) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._finance_charge_base_20261224(p_customer_id uuid, p_as_of date)
 RETURNS TABLE(overdue_cents bigint, open_credit_cents bigint, prepay_cents bigint, base_cents bigint, grace_days integer, interest_cents bigint, invoice_count integer, max_days integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH ctx AS (
    SELECT c.finance_charge_rate AS rate,
           GREATEST(COALESCE(c.finance_charge_grace_days, 0),
                    COALESCE((SELECT CASE WHEN s.setting_value ~ '^[0-9]{1,4}$' THEN s.setting_value::integer END
                                FROM public.app_settings s
                               WHERE s.setting_key = 'finance_charge_default_grace_days'), 15)) AS grace,
           COALESCE((SELECT -sum(ci.balance_cents)
                       FROM public.invoices ci
                      WHERE ci.customer_id = c.id
                        AND ci.invoice_type = 'credit_memo'
                        AND ci.status = 'posted'
                        AND ci.balance_cents < 0
                        AND ci.deleted_at IS NULL), 0)::bigint AS credit,
           COALESCE((SELECT sum(pc.balance_cents) FROM public.prepay_credits pc WHERE pc.customer_id = c.id), 0)::bigint AS prepay
      FROM public.customers c
     WHERE c.id = p_customer_id
  )
  SELECT COALESCE(sum(l.balance_cents), 0)::bigint,
         ctx.credit,
         ctx.prepay,
         COALESCE(sum(l.net_cents), 0)::bigint,
         ctx.grace,
         -- APR over a 365-day year, numeric throughout, one half-up rounding per customer
         COALESCE(ROUND(sum(l.cent_days) * ctx.rate / 36500), 0)::bigint,
         (count(*) FILTER (WHERE l.net_cents > 0))::integer,
         COALESCE(max(l.days), 0)::integer
    FROM ctx
    -- one row per invoice: its net today is its highest (prepay used since can only lower an earlier day's)
    LEFT JOIN LATERAL (
      SELECT max(x.balance_cents) AS balance_cents, max(x.net_cents) AS net_cents,
             sum(x.net_cents::numeric * x.days) AS cent_days, sum(x.days) FILTER (WHERE x.net_cents > 0) AS days
        FROM public._finance_charge_lines_20261224(
          p_customer_id, p_as_of, ctx.grace, GREATEST(ctx.credit, 0) + GREATEST(ctx.prepay, 0)) x
       GROUP BY x.invoice_id) l ON true
   GROUP BY ctx.credit, ctx.prepay, ctx.grace, ctx.rate;
$function$;
ALTER FUNCTION public._finance_charge_base_20261224(uuid, date) OWNER TO postgres;
-- only the postgres-owned SECURITY DEFINER run and preview call it
REVOKE ALL ON FUNCTION public._finance_charge_base_20261224(uuid, date) FROM PUBLIC, anon, authenticated, service_role;

-- 4. The run. Only the customer loop (locks, one read), the amount, the text, the coverage rows, the result keys and
--    the previewed-amount check change from the m14 body. New arguments (p_expected_charges, p_today_only) need DROP + CREATE;
--    only the public generate_finance_charges calls it (re-created below), so nothing else depends on it.
DROP FUNCTION public.generate_finance_charges(date, uuid, uuid[], text);
DROP FUNCTION public._generate_finance_charges_idem_impl_20260721(date, uuid, uuid[], text);
CREATE FUNCTION public._generate_finance_charges_idem_impl_20260721(p_as_of_date date, p_performed_by uuid, p_customer_ids uuid[] DEFAULT NULL::uuid[], p_idempotency_key text DEFAULT NULL::text, p_expected_charges jsonb DEFAULT NULL::jsonb, p_today_only boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_customer record;
  v_charge_amount bigint;
  v_invoice_id uuid;
  v_inv_num text;
  v_charges jsonb := '[]'::jsonb;
  v_count integer := 0;
  v_skipped integer := 0;
  v_min_balance bigint;
  v_existing jsonb;
  v_result jsonb;
  v_contract CONSTANT text := 'generate_finance_charges_v2';
  v_request jsonb;
  v_fingerprint text;
  v_customer_ids uuid[];
  v_apr text;
  v_summary text;
  v_notes text;
  v_applied bigint;
  v_period_start date;
  v_stretches integer;
  v_fc_id uuid;
  v_candidates uuid[];
  v_id uuid;
  v_total bigint := 0;
  v_reads jsonb := '[]'::jsonb;
  v_read jsonb;
  v_planned jsonb := '{}'::jsonb;
  v_expected jsonb;
  v_skipped_ids uuid[] := '{}'::uuid[];
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT is_admin() THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;

  -- Any date: only the public generate_finance_charges (today only) and the prover reach this function.
  IF p_as_of_date IS NULL THEN
    RAISE EXCEPTION 'FINANCE_CHARGE_DATE_REQUIRED';
  END IF;

  IF p_customer_ids IS NOT NULL THEN
    SELECT COALESCE(array_agg(DISTINCT customer_id ORDER BY customer_id), '{}'::uuid[])
      INTO v_customer_ids
      FROM unnest(p_customer_ids) AS selected(customer_id);
  END IF;
  -- The previewed amounts, one per customer: {"<customer id>": "<cents>"}, in one canonical form for the fingerprint.
  IF p_expected_charges IS NOT NULL THEN
    -- Sol r4 re-review B3: anything but {"<customer uuid>": "<whole cents>"} (a string or a whole JSON number, 0 or
    -- more) is refused with the named code before any claim or lock, never as a raw cast error.
    IF jsonb_typeof(p_expected_charges) IS DISTINCT FROM 'object' OR EXISTS (
         SELECT 1 FROM jsonb_each(p_expected_charges) AS e(key, value)
          WHERE e.key !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
             OR jsonb_typeof(e.value) NOT IN ('string', 'number')
             OR (e.value #>> '{}') !~ '^[0-9]{1,18}$') THEN
      RAISE EXCEPTION 'FINANCE_CHARGE_PREVIEW_REQUIRED: Reload the page and preview finance charges again.'
        USING ERRCODE = '22023';
    END IF;
    SELECT COALESCE(jsonb_object_agg(e.key::uuid::text, ((e.value #>> '{}')::bigint)::text), '{}'::jsonb)
      INTO v_expected
      FROM jsonb_each(p_expected_charges) AS e(key, value);
  END IF;
  v_request := jsonb_build_object(
    'contract_version', v_contract,
    'actor_id', v_actor,
    'as_of_date', p_as_of_date,
    'customer_ids', to_jsonb(v_customer_ids),
    'expected_charges', v_expected
  );
  v_fingerprint := md5(v_request::text);
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := public._claim_bound_lifecycle_idempotency(
      p_idempotency_key,
      'generate_finance_charges',
      v_contract,
      v_fingerprint,
      v_request
    );
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  -- A NEW request from the public run (Sol r3 polish B2): a completed one replayed above returns its stored result
  -- whatever today is; only a new one must be for today and carry the previewed amounts.
  IF p_today_only THEN
    -- Today only (America/Chicago): balances cannot be rebuilt for a past date, and a future date has nothing to charge.
    IF p_as_of_date IS DISTINCT FROM (now() AT TIME ZONE 'America/Chicago')::date THEN
      RAISE EXCEPTION 'FINANCE_CHARGE_TODAY_ONLY: Finance charges run as of today. Reload the page and preview again.';
    END IF;
    -- A screen from before this release sends no previewed amounts: it must preview again.
    IF v_expected IS NULL THEN
      RAISE EXCEPTION 'FINANCE_CHARGE_PREVIEW_REQUIRED: Reload the page and preview finance charges again.';
    END IF;
  END IF;

  -- H2 fix: key the serialization lock on the MONTH, not the exact as-of date,
  -- so two concurrent runs in the same month (different as-of dates) serialize
  -- and the second sees the first's committed charge — matching the month-level
  -- dedup below.
  PERFORM pg_advisory_xact_lock(hashtext('generate_finance_charges:' || to_char(p_as_of_date, 'YYYY-MM')));
  PERFORM public.check_period_open(p_as_of_date);

  SELECT COALESCE(s.setting_value::bigint, 500)
    INTO v_min_balance
    FROM public.app_settings s
   WHERE s.setting_key = 'finance_charge_min_balance_cents';

  IF v_min_balance IS NULL THEN
    v_min_balance := 500;
  END IF;

  -- Customers with something to charge, or a charge already this month.
  SELECT COALESCE(array_agg(c.id ORDER BY c.id), '{}'::uuid[])
    INTO v_candidates
    FROM public.customers c
    CROSS JOIN LATERAL public._finance_charge_base_20261224(c.id, p_as_of_date) b
   WHERE c.finance_charge_rate > 0
     AND c.is_active = true
     AND COALESCE(c.finance_charge_enabled, true) = true
     AND (v_customer_ids IS NULL OR c.id = ANY(v_customer_ids))
     -- a customer already charged this month is counted as already_charged even when nothing is left to charge
     AND ((b.base_cents >= v_min_balance AND b.interest_cents > 0)
          OR EXISTS (SELECT 1 FROM public.finance_charges fc
                       JOIN public.invoices charge_invoice ON charge_invoice.id = fc.invoice_id
                      WHERE fc.customer_id = c.id
                        AND date_trunc('month', fc.period_end) = date_trunc('month', p_as_of_date)
                        AND charge_invoice.deleted_at IS NULL
                        AND charge_invoice.status NOT IN ('voided', 'cancelled')));

  -- Lock each customer, in customer id order, before working it out: a run for another month (another month lock)
  -- waits here and then sees this run's charges and coverage. All locks are taken before any invoice is numbered,
  -- because next_invoice_number holds its own lock to the end of the transaction; locking customer by customer
  -- between invoices could deadlock two runs.
  -- ponytail: one advisory lock per candidate customer; batch them if a run ever nears max_locks_per_transaction.
  FOREACH v_id IN ARRAY v_candidates LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('finance_charge_customer:' || v_id::text, 0));
  END LOOP;

  FOREACH v_id IN ARRAY v_candidates LOOP
    -- H2 fix: dedup on the CALENDAR MONTH, not the exact as-of date. A voided
    -- or cancelled charge invoice frees the month.
    IF EXISTS (
      SELECT 1
        FROM public.finance_charges fc
        INNER JOIN public.invoices charge_invoice
          ON charge_invoice.id = fc.invoice_id
       WHERE fc.customer_id = v_id
         AND date_trunc('month', fc.period_end) = date_trunc('month', p_as_of_date)
         AND charge_invoice.deleted_at IS NULL
         AND charge_invoice.status NOT IN ('voided', 'cancelled')
    ) THEN
      v_skipped := v_skipped + 1;
      v_skipped_ids := v_skipped_ids || v_id;
      CONTINUE;
    END IF;

    -- ONE read (one snapshot) gives the amount, the lines, the period, the text and the coverage rows.
    SELECT c.id AS customer_id, c.farm_name, c.finance_charge_rate, b.*,
           (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.due_date, l.invoice_number, l.counted_from)
              FROM public._finance_charge_lines_20261224(c.id, p_as_of_date, b.grace_days,
                     GREATEST(b.open_credit_cents, 0) + GREATEST(b.prepay_cents, 0)) l) AS lines
      INTO v_customer
      FROM public.customers c
      CROSS JOIN LATERAL public._finance_charge_base_20261224(c.id, p_as_of_date) b
     WHERE c.id = v_id
       AND c.finance_charge_rate > 0
       AND c.is_active = true
       AND COALESCE(c.finance_charge_enabled, true) = true;
    IF NOT FOUND THEN CONTINUE; END IF;
    -- nothing left to charge once locked (paid or covered meanwhile): skip, never a half-built charge
    IF v_customer.lines IS NULL OR v_customer.base_cents < v_min_balance OR v_customer.interest_cents <= 0 THEN
      CONTINUE;
    END IF;
    v_reads := v_reads || to_jsonb(v_customer);
    v_planned := v_planned || jsonb_build_object(v_id, v_customer.interest_cents::text);
  END LOOP;

  -- Bill exactly what was previewed (Sol r3, per customer since Sol r4): the screen sends the amount it showed for each
  -- customer; any customer not already charged this month whose amount now differs (missing = 0, on either side)
  -- creates nothing. Checked before any invoice is numbered (Sol r3 polish B1: a sequence number is never given
  -- back). Customers already charged this month are left out on both sides, so a run that finds every selected
  -- customer already charged answers "already generated". NULL: the internal callers only.
  IF v_expected IS NOT NULL AND EXISTS (
       SELECT 1
         FROM (SELECT jsonb_object_keys(v_expected) UNION SELECT jsonb_object_keys(v_planned)) AS k(id)
        WHERE NOT (k.id::uuid = ANY(v_skipped_ids))
          AND COALESCE((v_expected ->> k.id)::bigint, 0) IS DISTINCT FROM COALESCE((v_planned ->> k.id)::bigint, 0)) THEN
    RAISE EXCEPTION 'FINANCE_CHARGE_PREVIEW_CHANGED: Balances changed since the preview. Preview again.'
      USING ERRCODE = '40001';
  END IF;

  -- Build each charge from the one read above (no second read).
  FOR v_read IN SELECT e.value FROM jsonb_array_elements(v_reads) WITH ORDINALITY AS e(value, n) ORDER BY e.n LOOP
    SELECT * INTO v_customer
      FROM jsonb_to_record(v_read) AS x(customer_id uuid, farm_name text, finance_charge_rate numeric,
             overdue_cents bigint, open_credit_cents bigint, prepay_cents bigint, base_cents bigint, grace_days integer,
             interest_cents bigint, invoice_count integer, max_days integer, lines jsonb);
    v_charge_amount := v_customer.interest_cents;
    SELECT min(l.counted_from), count(*) INTO v_period_start, v_stretches
      FROM jsonb_to_recordset(v_customer.lines) AS l(counted_from date, net_cents bigint)
     WHERE l.net_cents > 0;
    v_apr := trim_scale(v_customer.finance_charge_rate)::text;
    v_applied := v_customer.overdue_cents - v_customer.base_cents;
    -- one invoice at one amount fits one sentence; more invoices, or an invoice whose unused prepay changed, are listed
    IF v_stretches = 1 THEN
      v_summary := 'Finance charge: ' || v_apr || '% APR on $' ||
        to_char(v_customer.base_cents / 100.0, 'FM99,999,999,999,999,999,990.00') || ' overdue' ||
        CASE WHEN v_applied > 0
             THEN ' (after $' || to_char(v_applied / 100.0, 'FM99,999,999,999,999,999,990.00') || ' credits and prepayment)'
             ELSE '' END ||
        ', ' || v_customer.max_days || CASE WHEN v_customer.max_days = 1 THEN ' day' ELSE ' days' END;
      v_notes := v_summary;
    ELSE
      v_summary := 'Finance charge: ' || v_apr || '% APR on ' || v_customer.invoice_count ||
        CASE WHEN v_customer.invoice_count = 1 THEN ' overdue invoice' ELSE ' overdue invoices' END;
      -- at most 20 invoice lines on the printed invoice (Sol r3 MED 9), then one "...and N more invoices" line; every
      -- invoice's days are in finance_charge_coverage
      SELECT v_summary || chr(10) || string_agg(x.line, chr(10) ORDER BY x.n) ||
             CASE WHEN max(x.total) > 20
                  THEN chr(10) || '...and ' || (max(x.total) - 20) || CASE WHEN max(x.total) = 21 THEN ' more invoice' ELSE ' more invoices' END
                  ELSE '' END
        INTO v_notes
        FROM (SELECT l.invoice_number || ': ' ||
                     string_agg('$' || to_char(l.net_cents / 100.0, 'FM99,999,999,999,999,999,990.00') || ', ' ||
                                l.days || CASE WHEN l.days = 1 THEN ' day' ELSE ' days' END, '; ' ORDER BY l.counted_from) AS line,
                     row_number() OVER (ORDER BY l.due_date, l.invoice_number) AS n,
                     count(*) OVER () AS total
                FROM jsonb_to_recordset(v_customer.lines)
                       AS l(invoice_id uuid, invoice_number text, due_date date, net_cents bigint, days integer, counted_from date)
               WHERE l.net_cents > 0
               GROUP BY l.invoice_id, l.invoice_number, l.due_date) x
       WHERE x.n <= 20;
    END IF;

    v_inv_num := next_invoice_number('misc_charge');

    INSERT INTO public.invoices (
      invoice_number, customer_id, invoice_type, status, invoice_date, due_date,
      total_amount_cents, total_cost_cents,
      header_notes, season, created_by
    ) VALUES (
      -- Inserted as 'draft' (the BEFORE INSERT trigger rejects any other status);
      -- flipped to 'unposted' below once its item / finance_charges / audit rows exist.
      v_inv_num, v_customer.customer_id, 'misc_charge', 'draft', p_as_of_date,
      (p_as_of_date + interval '30 days')::date,
      v_charge_amount, 0,
      v_notes,
      CASE WHEN extract(month FROM p_as_of_date) >= 10
           THEN extract(year FROM p_as_of_date)::integer + 1
           ELSE extract(year FROM p_as_of_date)::integer END,
      v_actor
    ) RETURNING id INTO v_invoice_id;

    INSERT INTO public.invoice_items (
      invoice_id, description, quantity, unit_price_cents, extended_cents,
      cost_cents, is_application_fee, sort_order
    ) VALUES (
      v_invoice_id, v_summary,
      1, v_charge_amount, v_charge_amount,
      0, false, 1
    );

    INSERT INTO public.finance_charges (
      customer_id, invoice_id, amount_cents, charge_rate,
      base_amount_cents, period_start, period_end, created_by
    ) VALUES (
      v_customer.customer_id, v_invoice_id, v_charge_amount,
      v_customer.finance_charge_rate, v_customer.base_cents,
      v_period_start, p_as_of_date,
      v_actor
    ) RETURNING id INTO v_fc_id;

    -- what this charge covered, per invoice: its own end day, not the as-of date when a later charge clipped it
    -- one coverage row per uncovered stretch the charge assessed on each invoice, $0 ones included (Sol r4 HIGH): days
    -- credits or prepay covered on this run date are assessed, so moving that prepay later never re-opens them
    INSERT INTO public.finance_charge_coverage (finance_charge_id, invoice_id, counted_from, charged_through, net_cents, days)
    SELECT v_fc_id, l.invoice_id, lower(g.r), upper(g.r) - 1, l.net_cents, upper(g.r) - lower(g.r)
      FROM jsonb_to_recordset(v_customer.lines) AS l(invoice_id uuid, net_cents bigint, gaps datemultirange)
     CROSS JOIN LATERAL unnest(l.gaps) AS g(r);

    INSERT INTO public.financial_audit_log (
      operation_type,
      entity_type,
      entity_id,
      actor_user_id, total_impact_cents, description
    ) VALUES (
      'finance_charge', 'invoice', v_invoice_id,
      v_actor, v_charge_amount,
      'Finance charge generated for ' || v_customer.farm_name ||
      ': $' || to_char(v_charge_amount / 100.0, 'FM99,999,999,999,999,999,990.00') ||
      ' at ' || v_apr || '% APR on $' ||
      to_char(v_customer.base_cents / 100.0, 'FM99,999,999,999,999,999,990.00') || ' overdue after credits and prepayment'
    );

    -- Now that the invoice and its child rows are built, draft -> unposted.
    UPDATE public.invoices SET status = 'unposted' WHERE id = v_invoice_id;

    v_count := v_count + 1;
    v_total := v_total + v_charge_amount;
    v_charges := v_charges || jsonb_build_object(
      'customer', v_customer.farm_name,
      'base_balance_cents', v_customer.base_cents,
      'charge_cents', v_charge_amount,
      'rate', v_customer.finance_charge_rate,
      'invoice_number', v_inv_num,
      'grace_days', v_customer.grace_days
    );
  END LOOP;

  v_result := jsonb_build_object(
    'charges_generated', v_count,
    'total_charged_cents', v_total,
    'skipped_already_charged', v_skipped,
    'already_charged', v_skipped,
    'details', v_charges
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM public._bind_completed_lifecycle_idempotency(
      p_idempotency_key,
      'generate_finance_charges',
      v_contract,
      v_fingerprint,
      v_request,
      v_result
    );
  END IF;

  RETURN v_result;
END;
$function$;
ALTER FUNCTION public._generate_finance_charges_idem_impl_20260721(date, uuid, uuid[], text, jsonb, boolean) OWNER TO postgres;
-- internal (any date): only the postgres-owned public run below calls it, as before
REVOKE ALL ON FUNCTION public._generate_finance_charges_idem_impl_20260721(date, uuid, uuid[], text, jsonb, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- 5. The preview: the same helper, so its figure is the run's figure. The body takes any date and is internal (the
--    prover's dated cases); the public preview_finance_charges takes today only and returns it.
CREATE FUNCTION public._finance_charge_preview_20261224(p_as_of_date date)
 RETURNS TABLE(customer_id uuid, customer_name text, account_number text, overdue_balance_cents bigint, charge_rate numeric, grace_days integer, days_overdue integer, charge_amount_cents bigint, finance_charge_enabled boolean, open_credit_cents bigint, prepay_available_cents bigint, base_amount_cents bigint)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_min_balance bigint;
BEGIN
  PERFORM require_admin();
  IF p_as_of_date IS NULL THEN
    RAISE EXCEPTION 'FINANCE_CHARGE_DATE_REQUIRED';
  END IF;
  PERFORM public.check_period_open(p_as_of_date);

  SELECT COALESCE(s.setting_value::bigint, 500)
    INTO v_min_balance
    FROM public.app_settings s
   WHERE s.setting_key = 'finance_charge_min_balance_cents';
  IF v_min_balance IS NULL THEN v_min_balance := 500; END IF;

  RETURN QUERY
  SELECT
    c.id,
    c.farm_name::text,
    c.account_number::text,
    b.overdue_cents,
    c.finance_charge_rate,
    b.grace_days,
    -- the most days charged on one invoice that is charged (net > 0), so the row reconciles with its charge
    b.max_days,
    b.interest_cents,
    COALESCE(c.finance_charge_enabled, true),
    b.open_credit_cents,
    b.prepay_cents,
    b.base_cents
  FROM public.customers c
  CROSS JOIN LATERAL public._finance_charge_base_20261224(c.id, p_as_of_date) b
  WHERE c.finance_charge_rate > 0
    AND c.is_active = true
    AND COALESCE(c.finance_charge_enabled, true) = true
    AND b.base_cents >= v_min_balance AND b.interest_cents > 0
    AND NOT EXISTS (
      SELECT 1
        FROM public.finance_charges fc
        INNER JOIN public.invoices charge_invoice
          ON charge_invoice.id = fc.invoice_id
       WHERE fc.customer_id = c.id
         AND date_trunc('month', fc.period_end) = date_trunc('month', p_as_of_date)
         AND charge_invoice.deleted_at IS NULL
         AND charge_invoice.status NOT IN ('voided', 'cancelled')
    )
  ORDER BY c.farm_name;
END;
$function$;
ALTER FUNCTION public._finance_charge_preview_20261224(date) OWNER TO postgres;
-- only the postgres-owned SECURITY DEFINER preview below calls it
REVOKE ALL ON FUNCTION public._finance_charge_preview_20261224(date) FROM PUBLIC, anon, authenticated, service_role;

DROP FUNCTION public.preview_finance_charges(date);
CREATE FUNCTION public.preview_finance_charges(p_as_of_date date)
 RETURNS TABLE(customer_id uuid, customer_name text, account_number text, overdue_balance_cents bigint, charge_rate numeric, grace_days integer, days_overdue integer, charge_amount_cents bigint, finance_charge_enabled boolean, open_credit_cents bigint, prepay_available_cents bigint, base_amount_cents bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM require_admin();
  -- Today only (America/Chicago): balances cannot be rebuilt for a past date, and a future date has nothing to charge.
  IF p_as_of_date IS DISTINCT FROM (now() AT TIME ZONE 'America/Chicago')::date THEN
    RAISE EXCEPTION 'FINANCE_CHARGE_TODAY_ONLY: Finance charges run as of today. Reload the page and preview again.';
  END IF;
  RETURN QUERY SELECT * FROM public._finance_charge_preview_20261224(p_as_of_date);
END;
$function$;
ALTER FUNCTION public.preview_finance_charges(date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.preview_finance_charges(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_finance_charges(date) TO authenticated, service_role;

-- 6. The public run (re-emitted from 20260721145936, dropped above with the internal run): the same key and actor
--    checks, plus today only and the previewed amounts; it hands every accepted request to the date-parametric internal
--    run above. One signature only (the old four-argument one is gone), so PostgREST sees no overload.
CREATE FUNCTION public.generate_finance_charges(p_as_of_date date, p_performed_by uuid, p_customer_ids uuid[] DEFAULT NULL::uuid[], p_idempotency_key text DEFAULT NULL::text, p_expected_charges jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
BEGIN
  IF p_idempotency_key IS NULL OR p_idempotency_key !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: generate_finance_charges'
      USING ERRCODE = '22023';
  END IF;
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  -- p_today_only: the internal run checks the role first, replays a completed request, and only then refuses a new
  -- one that is not for today or carries no previewed amounts.
  RETURN public._generate_finance_charges_idem_impl_20260721(
    p_as_of_date, p_performed_by, p_customer_ids, p_idempotency_key, p_expected_charges, true
  );
END;
$function$;
ALTER FUNCTION public.generate_finance_charges(date, uuid, uuid[], text, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.generate_finance_charges(date, uuid, uuid[], text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_finance_charges(date, uuid, uuid[], text, jsonb) TO authenticated, service_role;

-- 7. Bill-to lock (Sol r3 HIGH 2): a generated finance charge invoice carries the customer's own invoice numbers,
--    balances and days in its notes, and its coverage belongs to that customer, so it can never be moved to another
--    customer (on any path: the invoice editor's Bill to, a direct update). Void it (post it first if unposted) and run finance charges again.
CREATE FUNCTION public._finance_charge_bill_to_lock_20261224()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.finance_charges fc WHERE fc.invoice_id = OLD.id) THEN
    RAISE EXCEPTION 'FINANCE_CHARGE_BILL_TO_LOCKED: A finance charge can''t be moved to another customer. Void it (post it first if it is still unposted) and run finance charges again.'
      USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._finance_charge_bill_to_lock_20261224() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._finance_charge_bill_to_lock_20261224() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER invoices_finance_charge_bill_to_lock_20261224
  BEFORE UPDATE OF customer_id ON public.invoices
  FOR EACH ROW
  WHEN (OLD.customer_id IS DISTINCT FROM NEW.customer_id)
  EXECUTE FUNCTION public._finance_charge_bill_to_lock_20261224();

DO $postflight$
DECLARE v_bad text;
BEGIN
  SELECT string_agg(f.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public._generate_finance_charges_idem_impl_20260721(date,uuid,uuid[],text,jsonb,boolean)', '8e49c7c92ccf1fa5a0e21b434a797be3'),
      ('public.preview_finance_charges(date)', '89fe547fb9416763f9fd75f0919407c6'),
      ('public._finance_charge_base_20261224(uuid,date)', 'b6c61982fd4a4a33513e87be6a169fdc'),
      ('public._finance_charge_lines_20261224(uuid,date,integer,bigint)', 'bfc2410dd152057c086d65c7997e0ee8'),
      ('public._finance_charge_preview_20261224(date)', '82a8988f85c3fa403f97742194985024'),
      ('public.generate_finance_charges(date,uuid,uuid[],text,jsonb)', '49ed0ebfb8d1a3a78fa2f8e2758fd65c'),
      ('public._finance_charge_bill_to_lock_20261224()', '59c761adb4f6c88caee5b68313409177')) AS f(sig, md5)
   WHERE to_regprocedure(f.sig) IS NULL
      OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure(f.sig)) IS DISTINCT FROM f.md5
      OR (SELECT proowner::regrole::text FROM pg_proc WHERE oid = to_regprocedure(f.sig)) IS DISTINCT FROM 'postgres'
      OR (SELECT proconfig FROM pg_proc WHERE oid = to_regprocedure(f.sig)) IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[];
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'FINANCE_CHARGE_DAY_INTEREST_POSTFLIGHT: body, owner or search_path differ: %', v_bad; END IF;
  SELECT string_agg(f.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public._generate_finance_charges_idem_impl_20260721(date,uuid,uuid[],text,jsonb,boolean)', true, 'v', ARRAY['postgres']::text[]),
      ('public.preview_finance_charges(date)', true, 's', ARRAY['authenticated', 'postgres', 'service_role']::text[]),
      ('public._finance_charge_base_20261224(uuid,date)', false, 's', ARRAY['postgres']::text[]),
      ('public._finance_charge_lines_20261224(uuid,date,integer,bigint)', false, 's', ARRAY['postgres']::text[]),
      ('public._finance_charge_preview_20261224(date)', false, 's', ARRAY['postgres']::text[]),
      ('public.generate_finance_charges(date,uuid,uuid[],text,jsonb)', true, 'v', ARRAY['authenticated', 'postgres', 'service_role']::text[]),
      ('public._finance_charge_bill_to_lock_20261224()', true, 'v', ARRAY['postgres']::text[])) AS f(sig, secdef, vol, who)
   WHERE (SELECT prosecdef FROM pg_proc WHERE oid = to_regprocedure(f.sig)) IS DISTINCT FROM f.secdef
      OR (SELECT provolatile::text FROM pg_proc WHERE oid = to_regprocedure(f.sig)) IS DISTINCT FROM f.vol
      OR (SELECT array_agg(g.who ORDER BY g.who) FROM (
            SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS who
              FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
             WHERE p.oid = to_regprocedure(f.sig) AND a.privilege_type = 'EXECUTE') g) IS DISTINCT FROM f.who;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'FINANCE_CHARGE_DAY_INTEREST_POSTFLIGHT: security, volatility or grants differ: %', v_bad; END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.finance_charge_coverage'::regclass)
     OR (SELECT string_agg(polname || ':' || polcmd::text, ',' ORDER BY polname) FROM pg_policy
          WHERE polrelid = 'public.finance_charge_coverage'::regclass) IS DISTINCT FROM 'finance_charge_coverage_select_admin:r'
     OR (SELECT pg_get_expr(polqual, polrelid) FROM pg_policy
          WHERE polrelid = 'public.finance_charge_coverage'::regclass) NOT LIKE '%is_active = true%'
     OR has_table_privilege('anon', 'public.finance_charge_coverage', 'SELECT')
     OR has_table_privilege('service_role', 'public.finance_charge_coverage', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('authenticated', 'public.finance_charge_coverage', 'INSERT, UPDATE, DELETE')
     OR NOT has_table_privilege('authenticated', 'public.finance_charge_coverage', 'SELECT') THEN
    RAISE EXCEPTION 'FINANCE_CHARGE_DAY_INTEREST_POSTFLIGHT: finance_charge_coverage row security, policy or grants differ';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
       AND proname IN ('_generate_finance_charges_idem_impl_20260721', 'generate_finance_charges', 'preview_finance_charges')) <> 3 THEN
    RAISE EXCEPTION 'FINANCE_CHARGE_DAY_INTEREST_POSTFLIGHT: a finance-charge function has an overload';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.invoices'::regclass AND NOT tgisinternal
                  AND tgname = 'invoices_finance_charge_bill_to_lock_20261224' AND tgenabled = 'O'
                  AND tgfoid = 'public._finance_charge_bill_to_lock_20261224()'::regprocedure) THEN
    RAISE EXCEPTION 'FINANCE_CHARGE_DAY_INTEREST_POSTFLIGHT: the bill-to lock trigger is missing or disabled';
  END IF;
  IF (SELECT setting_value FROM public.app_settings WHERE setting_key = 'finance_charge_default_grace_days') IS NULL THEN
    RAISE EXCEPTION 'FINANCE_CHARGE_DAY_INTEREST_POSTFLIGHT: finance_charge_default_grace_days missing';
  END IF;
END;
$postflight$;
