-- Office opens the customer Prep card (Mason, 8 Dec 2026: "Office opens the Prep card; Deann logs calls").
--
-- WHAT WAS WRONG
-- The "Call Prep" card on a customer page (src/components/customers/CustomerPrepCard.tsx) reads two functions,
-- get_customer_prep_card and get_customer_purchase_summary. Both allow only an active admin or an active sales rep
-- (20261013220000_reps_work_any_customer.sql), so an Office user opened the page and got PURCHASE_INTELLIGENCE_ACCESS_DENIED
-- on the card. The screen itself has no role test, so nothing in the app needs to change.
--
-- WHAT THIS DOES
-- Re-creates both functions from their newest bodies (20261013220000) with one change each: `public.is_office()` joins
-- `public.is_admin()` in the allow test. Reads only: no data, table, policy or grant changes.
--   * Office reads what admin reads on the card: contacts, A/R, credit limit, prepay balance, last invoice and
--     conversation, open work counts, verified facts, acres tier, and top products by revenue and volume. No cost,
--     margin or profit value is in either payload (checked by the proof). Office already reads invoices (M8).
--   * Admin and sales rep: unchanged (a rep still reads any customer's card). Driver, applicator, entity recipient and
--     any inactive profile: still refused. is_office() is true only for an active office profile.
--   * Owner, SECURITY DEFINER, STABLE, search_path and the EXECUTE grants (authenticated, service_role) are kept.
--
-- PINS: one md5 per function over body (CR stripped), kind, language, return type, planner support, security mode,
-- strict, volatility, leakproof, cost, parallel, owner, settings, argument list and sorted EXECUTE grants. The preflight
-- refuses unless both functions are 20261013220000's (checked before and after a no-op ALTER lock, so another session's
-- change is seen and refused or waits and fails, never replaced unseen) and M8's is_office() and role are in. The
-- postflight refuses unless both are exactly this file's. The pins were taken from a replay of every migration on
-- staging ccef10128; read the live bodies' md5 (read-only) before applying, and restamp if staging's newest stamp passes
-- this file's. Supported apply: one transaction that stops at the first error (psql -1 -v ON_ERROR_STOP=1, the Supabase
-- migration runner); plain autocommit psql is refused.
--
-- ROLLBACK: re-apply the two 20261013220000 bodies (git, origin/main) with the same pins; Office is then refused again.
--
-- Proof: node scripts/smoke/prove-office-prep-card-real-schema.mjs
-- ORDERING: after 20270420190000 (M5) and 20270420180000 (M14), above staging's newest 20270420150100.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE office_prep_card_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

-- One md5 per function over its body (CR stripped) and every catalog property listed above; its own search_path and
-- qualified catalog names keep the text the same in any session.
CREATE OR REPLACE FUNCTION pg_temp.office_prep_card_fingerprint(p_sig text) RETURNS text LANGUAGE sql STABLE
SET search_path = public, pg_temp AS $fp$
  SELECT md5(replace(p.prosrc, chr(13), '') || '|' || p.prokind::text || '|' || p.prolang::regproc::text || '|' || p.prolang::text
    || '|' || p.prorettype::regtype::text || '|' || p.proretset::text || '|' || p.prosupport::text
    || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text
    || '|' || p.proleakproof::text || '|' || p.procost::text || '|' || p.proparallel::text || '|' || p.proowner::regrole::text
    || '|' || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM pg_catalog.unnest(p.proconfig) AS u(c)), '<none>')
    || '|' || pg_catalog.pg_get_function_arguments(p.oid)
    || '|' || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g, chr(31) ORDER BY g) FROM (
         SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':'
           || a.is_grantable::text || ':' || a.grantor::regrole::text AS g FROM pg_catalog.aclexplode(p.proacl) a) x), '<empty>') END)
    FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure(p_sig)
$fp$;

DO $guard$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.office_prep_card_tx') IS NULL THEN
    RAISE EXCEPTION 'OFFICE_PREP_CARD_PREFLIGHT: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.office_prep_card_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'OFFICE_PREP_CARD_PREFLIGHT: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  -- Each check below reads the catalog afresh, after the locks: only READ COMMITTED does that.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'OFFICE_PREP_CARD_PREFLIGHT: run at READ COMMITTED (the checks must see every committed definition)';
  END IF;
END $guard$;

-- Checked before the lock too: the lock sets search_path to the reviewed value, so a drift in that one setting would be
-- reset by it and pass the check after it.
DO $prelock$
BEGIN
  IF pg_temp.office_prep_card_fingerprint('public.get_customer_prep_card(uuid)') IS DISTINCT FROM 'b38997681517a0665e4807dd3c9d7ef2' THEN
    RAISE EXCEPTION 'OFFICE_PREP_CARD_PREFLIGHT: get_customer_prep_card is not the reviewed 20261013220000 definition (missing, drifted or already replaced; checked before the lock)';
  END IF;
  IF pg_temp.office_prep_card_fingerprint('public.get_customer_purchase_summary(uuid,text)') IS DISTINCT FROM 'b28907f8df422980d56478dfea6d01a9' THEN
    RAISE EXCEPTION 'OFFICE_PREP_CARD_PREFLIGHT: get_customer_purchase_summary is not the reviewed 20261013220000 definition (missing, drifted or already replaced; checked before the lock)';
  END IF;
END $prelock$;

-- Lock both definitions before checking them: each no-op ALTER rewrites the function's catalog row with the setting it
-- already has, so a change another session committed earlier is seen by the checks below, and one it tries later waits for
-- this transaction and then fails ("tuple concurrently updated"), never replaced unseen.
ALTER FUNCTION public.get_customer_prep_card(uuid) SET search_path = public, pg_temp;
ALTER FUNCTION public.get_customer_purchase_summary(uuid,text) SET search_path = public, pg_temp;

DO $preflight$
BEGIN
  IF pg_temp.office_prep_card_fingerprint('public.get_customer_prep_card(uuid)') IS DISTINCT FROM 'b38997681517a0665e4807dd3c9d7ef2' THEN
    RAISE EXCEPTION 'OFFICE_PREP_CARD_PREFLIGHT: get_customer_prep_card is not the reviewed 20261013220000 definition (missing, drifted or already replaced)';
  END IF;
  IF pg_temp.office_prep_card_fingerprint('public.get_customer_purchase_summary(uuid,text)') IS DISTINCT FROM 'b28907f8df422980d56478dfea6d01a9' THEN
    RAISE EXCEPTION 'OFFICE_PREP_CARD_PREFLIGHT: get_customer_purchase_summary is not the reviewed 20261013220000 definition (missing, drifted or already replaced)';
  END IF;
  -- M8 must be in: is_office() exists and the role list allows office.
  IF to_regprocedure('public.is_office()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'public.profiles'::regclass AND conname = 'profiles_role_check'
                     AND pg_catalog.pg_get_constraintdef(oid) LIKE '%''office''%') THEN
    RAISE EXCEPTION 'OFFICE_PREP_CARD_PREFLIGHT: M8 (20270405130000_m8_office_role) is not applied: is_office() or the office role is missing';
  END IF;
END $preflight$;

CREATE OR REPLACE FUNCTION public.get_customer_prep_card(p_customer_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid() AND p.is_active
      AND (public.is_admin() OR public.is_office() OR (public.is_sales_rep() AND EXISTS (
        SELECT 1 FROM public.customers c
        WHERE c.id = p_customer_id
      )))
  ) THEN
    RAISE EXCEPTION 'PURCHASE_INTELLIGENCE_ACCESS_DENIED';
  END IF;

  RETURN (
    SELECT jsonb_build_object(
      'customer_id', c.id,
      'farm_name', c.farm_name,
      'contacts', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id', cc.id, 'name', cc.name, 'role', cc.role,
          'phone_display', cc.phone_display, 'phone_e164', cc.phone_e164,
          'preferred_contact_method', cc.preferred_contact_method
        ) ORDER BY cc.is_primary DESC, cc.name)
        FROM public.customer_contacts cc
        WHERE cc.customer_id = c.id AND (cc.is_primary OR cc.is_active)
      ), '[]'::jsonb),
      'balance_credit', jsonb_build_object(
        'credit_limit_cents', COALESCE(c.credit_limit_cents, 0),
        'prepay_balance_cents', COALESCE(c.prepay_balance_cents, 0),
        'open_ar_cents', COALESCE((
          SELECT SUM(i.balance_cents)::bigint FROM public.invoices i
          WHERE i.customer_id = c.id AND i.deleted_at IS NULL
            AND i.status IN ('posted', 'overdue')
        ), 0)
      ),
      'last_invoice', (
        SELECT jsonb_build_object('date', i.invoice_date, 'total_cents', i.total_amount_cents)
        FROM public.invoices i
        WHERE i.customer_id = c.id AND i.deleted_at IS NULL
          AND COALESCE(i.invoice_type, 'invoice') <> 'credit_memo'
          AND i.status IN ('posted', 'paid', 'overdue')
        ORDER BY i.invoice_date DESC, i.created_at DESC LIMIT 1
      ),
      'last_interaction', (
        SELECT jsonb_build_object(
          'occurred_at', ci.occurred_at, 'type', ci.interaction_type,
          'outcome', ci.outcome, 'summary', ci.summary, 'contact_name', cc.name
        )
        FROM public.customer_interactions ci
        LEFT JOIN public.customer_contacts cc ON cc.id = ci.contact_id
        WHERE ci.customer_id = c.id
        ORDER BY ci.occurred_at DESC LIMIT 1
      ),
      'open_follow_ups_count', (
        SELECT COUNT(*) FROM public.team_notes tn
        WHERE tn.linked_entity_type = 'customer' AND tn.linked_entity_id = c.id
          AND tn.note_type = 'todo' AND NOT tn.is_completed AND tn.deleted_at IS NULL
      ),
      -- Open workflow counts (Sol amendment 8): what is in flight right now.
      'open_workflow_counts', jsonb_build_object(
        'quotes', (
          SELECT COUNT(*) FROM public.quotes q
          WHERE q.customer_id = c.id AND q.deleted_at IS NULL
            AND q.status IN ('draft', 'sent', 'revised')
        ),
        'orders', (
          SELECT COUNT(*) FROM public.orders o
          WHERE o.customer_id = c.id AND o.deleted_at IS NULL
            AND o.status IN ('confirmed', 'partially_fulfilled')
        ),
        'deliveries', (
          SELECT COUNT(*) FROM public.deliveries d
          WHERE d.customer_id = c.id AND d.deleted_at IS NULL
            AND d.status IN ('scheduled', 'in_progress')
        )
      ),
      'top_verified_facts', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'category', facts.category, 'fact_key', facts.fact_key,
          'value_text', facts.value_text, 'value_json', facts.value_json
        ) ORDER BY facts.reviewed_at DESC)
        FROM (
          SELECT cf.category, cf.fact_key, cf.value_text, cf.value_json, cf.reviewed_at
          FROM public.customer_facts cf
          WHERE cf.customer_id = c.id AND cf.status = 'verified'
            AND cf.superseded_at IS NULL AND (cf.expires_at IS NULL OR cf.expires_at > now())
          ORDER BY cf.reviewed_at DESC LIMIT 6
        ) facts
      ), '[]'::jsonb),
      -- ONLY addition vs the live 20260716182318 body: top products ranked by
      -- QUANTITY. Grouped per (product, unit) so a sum NEVER mixes units: a
      -- product invoiced in two units appears as two separate lines, each
      -- labeled with its own unit ("unit" is NULL when the invoice lines carry
      -- none -- the UI renders the quantity bare in that case). Units still
      -- differ ACROSS products (gal vs lb vs AC), so line magnitudes are not
      -- directly comparable -- the UI displays the unit on every line. Same
      -- invoice scope/filters/period as
      -- get_customer_purchase_summary.top_products (current season,
      -- posted|paid|overdue, non-credit, not-deleted, product lines only) and
      -- the same LIMIT 10.
      'top_products_by_quantity', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'product_id', ranked_qty.product_id,
          'product_name', ranked_qty.product_name,
          'total_quantity', ranked_qty.total_quantity,
          'unit', ranked_qty.unit
        ) ORDER BY ranked_qty.total_quantity DESC, ranked_qty.product_name, ranked_qty.unit, ranked_qty.product_id)
        FROM (
          SELECT
            ii.product_id AS product_id,
            p.product_name AS product_name,
            SUM(ii.quantity) AS total_quantity,
            -- Unit shown next to quantity on the invoice PDF line:
            -- invoice_items.unit_size, falling back to invoice_items.rate_unit.
            -- Part of the GROUP BY, so each output row is single-unit.
            COALESCE(NULLIF(ii.unit_size, ''), NULLIF(ii.rate_unit, '')) AS unit
          FROM public.invoices i
          JOIN public.invoice_items ii ON ii.invoice_id = i.id
          JOIN public.products p ON p.id = ii.product_id
          WHERE i.customer_id = c.id
            AND i.season = public.current_season()
            AND i.deleted_at IS NULL
            AND COALESCE(i.invoice_type, 'invoice') <> 'credit_memo'
            AND i.status IN ('posted', 'paid', 'overdue')
            -- Products only: service-fee / misc lines have no product_id and
            -- must not rank in "top products".
            AND ii.product_id IS NOT NULL
          GROUP BY ii.product_id, p.product_name,
            COALESCE(NULLIF(ii.unit_size, ''), NULLIF(ii.rate_unit, ''))
          ORDER BY SUM(ii.quantity) DESC, p.product_name,
            COALESCE(NULLIF(ii.unit_size, ''), NULLIF(ii.rate_unit, '')),
            ii.product_id
          LIMIT 10
        ) ranked_qty
      ), '[]'::jsonb),
      'acres_tier', jsonb_build_object(
        'total_acres', c.total_acres, 'corn_acres', c.corn_acres,
        'soybean_acres', c.soybean_acres, 'other_acres', c.other_acres,
        'assigned_tier', c.assigned_tier
      )
    )
    FROM public.customers c WHERE c.id = p_customer_id
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_customer_purchase_summary(p_customer_id uuid, p_season text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_season integer := COALESCE(p_season::integer, public.current_season());
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.is_active
      AND (
        public.is_admin() OR public.is_office()
        OR (
          public.is_sales_rep()
          AND EXISTS (
            SELECT 1 FROM public.customers c
            WHERE c.id = p_customer_id
          )
        )
      )
  ) THEN
    RAISE EXCEPTION 'PURCHASE_INTELLIGENCE_ACCESS_DENIED';
  END IF;

  RETURN jsonb_build_object(
    'season', v_season::text,
    'total_invoiced_cents', COALESCE((
      SELECT SUM(i.total_amount_cents)::bigint
      FROM public.invoices i
      WHERE i.customer_id = p_customer_id
        AND i.season = v_season
        AND i.deleted_at IS NULL
        AND COALESCE(i.invoice_type, 'invoice') <> 'credit_memo'
        AND i.status IN ('posted', 'paid', 'overdue')
    ), 0),
    'invoice_count', (
      SELECT COUNT(*)
      FROM public.invoices i
      WHERE i.customer_id = p_customer_id
        AND i.season = v_season
        AND i.deleted_at IS NULL
        AND COALESCE(i.invoice_type, 'invoice') <> 'credit_memo'
        AND i.status IN ('posted', 'paid', 'overdue')
    ),
    'top_products', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'product_name', ranked.product_name,
        'total_qty', ranked.total_qty,
        'total_revenue_cents', ranked.total_revenue_cents
      ) ORDER BY ranked.total_revenue_cents DESC, ranked.product_name)
      FROM (
        SELECT
          p.product_name AS product_name,
          SUM(ii.quantity) AS total_qty,
          SUM(ii.extended_cents)::bigint AS total_revenue_cents
        FROM public.invoices i
        JOIN public.invoice_items ii ON ii.invoice_id = i.id
        JOIN public.products p ON p.id = ii.product_id
        WHERE i.customer_id = p_customer_id
          AND i.season = v_season
          AND i.deleted_at IS NULL
          AND COALESCE(i.invoice_type, 'invoice') <> 'credit_memo'
          AND i.status IN ('posted', 'paid', 'overdue')
          -- Products only: service-fee / misc lines have no product_id and
          -- must not rank in "top products".
          AND ii.product_id IS NOT NULL
        GROUP BY ii.product_id, p.product_name
        ORDER BY SUM(ii.extended_cents) DESC, p.product_name
        LIMIT 10
      ) ranked
    ), '[]'::jsonb)
  );
END;
$function$;


DO $postflight$
BEGIN
  IF pg_temp.office_prep_card_fingerprint('public.get_customer_prep_card(uuid)') IS DISTINCT FROM 'fc3ef25ac448400bc6cf8dab475f57f6' THEN
    RAISE EXCEPTION 'OFFICE_PREP_CARD_POSTFLIGHT: get_customer_prep_card is not exactly this file''s definition (body, owner, grants or settings differ)';
  END IF;
  IF pg_temp.office_prep_card_fingerprint('public.get_customer_purchase_summary(uuid,text)') IS DISTINCT FROM 'd18c4fabef5ffbad224b98c75493649a' THEN
    RAISE EXCEPTION 'OFFICE_PREP_CARD_POSTFLIGHT: get_customer_purchase_summary is not exactly this file''s definition (body, owner, grants or settings differ)';
  END IF;
END $postflight$;
