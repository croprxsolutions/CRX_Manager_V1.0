-- 20270507100000_field_profitability_names_fields
-- The Field Profitability report put every bill made with Transfer to Invoice and every tank job's bill under "(unassigned field)" with 0
-- acres, and spread a Split Billing bill over all the job's fields, also those the farm has no share of.
-- Now such a bill is on its own fields, with its own acres: a tank bill's from the fields saved with the bill, an ordinary job's from the
-- acres sprayed and the payers saved on the job. When the report was written those could still change after billing. Since 20270226150000
-- a job's fields and payers are locked while it is invoiced, and since 20270507023000 a tank bill keeps its own.
-- The fields' acres must add up to the acres on the bill itself, to 0.01 and what Split Billing's own rounding can make, so a bill made on
-- other acres or another split is left as it was. The acres shown then add up to the bill, except a field where it shows 0 because another
-- bill has the spraying. A split changed before those locks without changing the farm's total would pass; production had no posted bill from
-- a job on 2027-01-01.
-- Where one farm pays the chemical and another the spraying of the same field, the field's acres are the ones sprayed, counted once, and the
-- margin per acre of a row leaves out the money of a bill that shows no acres on that field.
-- What is not certain stays as it was: that, a job with a field without saved payers, a split bill without a job, a bill on a field that is
-- not in the list, an invoice whose payer row names another farm, an invoice the job does not point at.
-- Contract: docs/plans/2026-12-30-field-profitability-names-fields-CONTRACT.md.
--
-- One function body, _get_field_profitability_cost_impl_20261019. A read: no stored row changes. Each invoice's money is still counted once, to
-- the cent, for the farm that was billed. No owner, grant, setting, argument or column changes. get_field_profitability, which asks for an
-- admin first, is untouched.
--
-- NEEDS FIRST: 20270420150100 (sprayed acres kept on the job's record) and 20270507023000 (field_job_billings).
-- caller-analysis: _get_field_profitability_cost_impl_20261019 :: called only by get_field_profitability; EXECUTE stays with the owner
-- ROLLBACK: scripts/smoke/field-profitability-names-fields-reverse.sql (one transaction).

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE _field_profit_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
BEGIN
  IF (SELECT transaction_id FROM _field_profit_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'FIELD_PROFIT_PREFLIGHT: run this file as one transaction';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p
                  WHERE p.oid = to_regprocedure('public._get_field_profitability_cost_impl_20261019(text)')
                    AND md5(replace(p.prosrc, chr(13), '')) = 'a5b236b3ed59ab8143dd8c7f588c8a8f'
                    AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.provolatile = 's'
                    AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
                    AND NOT EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) g
                                     WHERE g.privilege_type = 'EXECUTE' AND g.grantee <> p.proowner)) THEN
    RAISE EXCEPTION 'FIELD_PROFIT_PREFLIGHT: the report is not the body, owner, mode or grants it is known to have. Find out what changed it first.';
  END IF;
  IF to_regclass('public.field_job_billings') IS NULL
     OR (SELECT count(*) FROM pg_proc p WHERE (p.oid, md5(replace(p.prosrc, chr(13), ''))) IN (
           (to_regprocedure('public._job_sprayed_record_20270418(uuid)'), 'b1576877acbff5e2de4d9d14843f0a43'),
           (to_regprocedure('public._job_lines_lock_when_invoiced_20270207()'), '9b6d4bbfc5dcc61ba058971a9ac062b6'))) <> 2
     OR (SELECT count(*) FROM pg_trigger t WHERE t.tgenabled IN ('O', 'A') AND t.tgfoid = to_regprocedure('public._job_lines_lock_when_invoiced_20270207()')
           AND (t.tgrelid, t.tgname::text) IN (('public.job_field_shares'::regclass, 'trg_job_field_shares_lock_when_invoiced'), ('public.job_fields'::regclass, 'trg_job_fields_lock_when_invoiced'))) <> 2 THEN
    RAISE EXCEPTION 'FIELD_PROFIT_PREFLIGHT: the kept sprayed acres, the tank bills or the locks on an invoiced job''s fields and payers are missing or changed';
  END IF;
END
$preflight$;

-- The report's body; new are tank_bill_fields to bill_fields, their use for money, acres and margin per acre, and that a bill with known fields is not spread or unassigned.
CREATE OR REPLACE FUNCTION public._get_field_profitability_cost_impl_20261019(p_season text DEFAULT NULL::text)
 RETURNS TABLE(field_id uuid, field_name text, customer_id uuid, customer_name text, season text, total_acres_applied numeric, revenue_cents bigint, cost_cents bigint, margin_cents bigint, margin_per_acre_cents bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
  END IF;

  IF NOT (public.is_admin() OR public.is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  RETURN QUERY
  WITH eligible_invoices AS (
    SELECT
      i.id AS invoice_id,
      i.invoice_group_id,
      i.customer_id,
      i.job_id,
      i.season::text AS invoice_season,
      i.total_amount_cents AS invoice_revenue_cents,
      COALESCE(i.total_cost_cents, 0)::bigint AS invoice_cost_cents
    FROM public.invoices i
    -- BILLED-CUSTOMER ATTRIBUTION EVIDENCE (verified live 2026-07-22): every
    -- current field_application writer bills exactly ONE customer per invoice
    -- row, so invoices.customer_id IS the billed customer and invoice_shares
    -- never needs to drive attribution here:
    --   * transfer_job_to_invoice multi-owner path creates one invoice PER
    --     member and writes literally "one invoice_shares row (100% of this
    --     member -> itself)" (live function body);
    --   * save_field_app_invoice / the per-line split writer create one child
    --     invoice per customer in a group;
    --   * live catalog: 0 field_application invoices carry an invoice_shares
    --     row whose customer differs from invoices.customer_id.
    -- A hypothetical legacy single-invoice-multi-customer-share shape has no
    -- writer and no live rows; if one ever appears its money reports under the
    -- invoice header customer (total cents still conserved).
    WHERE i.invoice_type = 'field_application'
      AND i.status IN ('posted', 'overdue', 'paid')
      AND i.deleted_at IS NULL
      AND (p_season IS NULL OR i.season::text = p_season)
      AND (
        public.is_admin()
        OR i.created_by = auth.uid()
        OR i.salesman_id = auth.uid()
      )
  ),
  grouped_location_shares AS (
    SELECT
      s.location_id,
      s.customer_id,
      SUM(GREATEST(COALESCE(s.acres, 0), 0)) AS share_acres
    FROM public.field_app_location_shares s
    GROUP BY s.location_id, s.customer_id
  ),
  tank_bill_fields AS (
    -- A tank job's bill keeps each payer's fields and acres with it (field_job_billings.basis, never rewritten).
    SELECT ei.invoice_id, b.id AS billing_id, (f.value ->> 'field_id')::uuid AS field_id, (f.value ->> 'acres')::numeric AS acres,
           COALESCE((f.value ->> 'application_acres')::numeric, 0) AS application_acres
    FROM eligible_invoices ei
    JOIN public.field_job_billings b
      -- By the bill's own list: a tank bill with one payer has no group on its invoice.
      ON b.job_id = ei.job_id AND ei.invoice_id = ANY (b.invoice_ids) AND b.returned_at IS NULL
    CROSS JOIN LATERAL jsonb_array_elements(b.basis -> 'payers') p
    CROSS JOIN LATERAL jsonb_array_elements(p.value -> 'fields') f
    WHERE (p.value ->> 'customer_id')::uuid = ei.customer_id
  ),
  job_bills AS (
    -- The bill an ordinary job points at (or its group). While the job is invoiced its fields and saved payers are locked.
    SELECT ei.invoice_id, ei.invoice_group_id, ei.customer_id, ei.job_id
    FROM eligible_invoices ei
    JOIN public.jobs j ON j.id = ei.job_id AND j.status = 'invoiced'
    JOIN public.invoices anchor ON anchor.id = j.invoice_id
    WHERE (anchor.id = ei.invoice_id OR anchor.invoice_group_id = ei.invoice_group_id)
      AND NOT EXISTS (SELECT 1 FROM public.field_job_billings b WHERE b.job_id = ei.job_id AND ei.invoice_id = ANY (b.invoice_ids))
  ),
  job_bill_acres AS (
    -- Split Billing keeps the acres it billed on the group's locations.
    SELECT jb.invoice_id, jb.invoice_group_id, jb.customer_id, jb.job_id, fal.field_id, COALESCE(fal.applied_acres, 0) AS acres, true AS split_billing
    FROM job_bills jb
    JOIN public.field_app_locations fal ON fal.invoice_group_id = jb.invoice_group_id
    UNION ALL
    -- Transfer to Invoice billed the acres on the job's spray record, or the job's own when that record kept none.
    SELECT jb.invoice_id, jb.invoice_group_id, jb.customer_id, jb.job_id, sprayed.field_id, sprayed.acres, false
    FROM job_bills jb
    CROSS JOIN LATERAL (SELECT public._job_sprayed_record_20270418(jb.job_id) AS id) rec
    CROSS JOIN LATERAL (
      SELECT arf.field_id, COALESCE(arf.acres, 0) AS acres
      FROM public.application_record_fields arf
      WHERE arf.application_record_id = rec.id
      UNION ALL
      SELECT jf.field_id, COALESCE(jf.acres_to_treat, 0)
      FROM public.job_fields jf
      WHERE jf.job_id = jb.job_id AND rec.id IS NULL
    ) sprayed
    WHERE NOT EXISTS (SELECT 1 FROM public.field_app_locations fal WHERE fal.invoice_group_id = jb.invoice_group_id)
  ),
  job_bill_fields AS (
    -- One of several payers: that payer's saved share of each field, when every billed field has saved payers.
    -- rounding: how far Split Billing's own rounding can put this row off the bill. It keeps a field's acres to two decimals but bills the
    -- acres typed, and stretches a split of 99.99 or 100.01 to 100. The transfer does neither.
    SELECT jba.invoice_id, jba.field_id, jba.acres * s.split_pct / 100.0 AS acres,
           CASE WHEN jba.split_billing THEN 0.005 + 0.0001 * jba.acres * s.split_pct / 100.0 ELSE 0 END AS rounding
    FROM job_bill_acres jba
    JOIN public.job_field_shares s
      ON s.job_id = jba.job_id AND s.field_id = jba.field_id AND s.customer_id = jba.customer_id
    WHERE jba.invoice_group_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM job_bill_acres other
        WHERE other.invoice_id = jba.invoice_id
          AND other.acres > 0
          AND NOT EXISTS (SELECT 1 FROM public.job_field_shares x WHERE x.job_id = other.job_id AND x.field_id = other.field_id)
      )
    UNION ALL
    -- The only payer: every field of the job.
    SELECT jba.invoice_id, jba.field_id, jba.acres, 0
    FROM job_bill_acres jba
    WHERE jba.invoice_group_id IS NULL
  ),
  bill_fields_found AS (
    -- On an ordinary job's bill, which has no billing_id, each payer pays the spraying of their own acres.
    SELECT tbf.invoice_id, tbf.billing_id, tbf.field_id, tbf.acres, tbf.application_acres, 0 AS rounding FROM tank_bill_fields tbf WHERE tbf.acres > 0
    UNION ALL
    SELECT jbf.invoice_id, NULL, jbf.field_id, jbf.acres, jbf.acres, jbf.rounding FROM job_bill_fields jbf WHERE jbf.acres > 0
  ),
  accepted_bills AS (
    -- What is known for certain: the fields' acres add up to the acres on the bill (its own row, two decimals, and Split Billing's own
    -- rounding), that row names the farm on the invoice, every field is in the list of fields, and the bill has no field rows of its own
    -- (or shares on its group's), which are read below. One row for each bill, never without an invoice_id, so NOT IN is safe below; it is
    -- looked up once for each invoice, where NOT EXISTS read the whole list for each.
    SELECT added.invoice_id, added.acres AS added_acres, billed.acres AS billed_acres
    FROM (SELECT one.invoice_id, SUM(one.acres) AS acres, SUM(one.rounding) AS rounding FROM bill_fields_found one GROUP BY one.invoice_id) added
    JOIN eligible_invoices ei ON ei.invoice_id = added.invoice_id
    CROSS JOIN LATERAL (
      SELECT SUM(ish.acres) AS acres, bool_and(ish.customer_id = ei.customer_id) AS one_farm
      FROM public.invoice_shares ish
      WHERE ish.invoice_id = added.invoice_id
    ) billed
    WHERE billed.one_farm
      AND abs(added.acres - billed.acres) <= 0.01 + added.rounding
      AND NOT EXISTS (SELECT 1 FROM public.field_app_locations fal WHERE fal.invoice_id = added.invoice_id)
      AND NOT EXISTS (
        SELECT 1
        FROM public.field_app_locations fal
        JOIN public.field_app_location_shares s ON s.location_id = fal.id
        WHERE fal.invoice_group_id = ei.invoice_group_id
      )
      AND NOT EXISTS (
        SELECT 1
        FROM bill_fields_found gone
        LEFT JOIN public.fields f ON f.id = gone.field_id
        WHERE gone.invoice_id = added.invoice_id AND f.id IS NULL
      )
  ),
  bill_fields AS (
    -- `acres` shares the money. `shown_acres` is what was sprayed for that payer: who pays only the chemical there has none while another
    -- accepted bill of the same tank billing has the spraying, so the field is not counted twice. The others are
    -- made to add up to the acres on the bill.
    SELECT own.invoice_id, own.field_id, own.acres,
           CASE WHEN bool_or(own.application_acres > 0) OVER (PARTITION BY own.billing_id, own.field_id)
                THEN own.application_acres ELSE own.acres END * own.billed_acres / own.added_acres AS shown_acres
    FROM (
      SELECT found.invoice_id, found.billing_id, found.field_id, ab.billed_acres, ab.added_acres,
             SUM(found.acres) AS acres, SUM(found.application_acres) AS application_acres
      FROM bill_fields_found found
      JOIN accepted_bills ab ON ab.invoice_id = found.invoice_id
      GROUP BY found.invoice_id, found.billing_id, found.field_id, ab.billed_acres, ab.added_acres
    ) own
  ),
  invoice_location_basis AS (
    -- The fields a job's bill is known to be for.
    SELECT
      ei.invoice_id,
      ei.customer_id,
      ei.invoice_season,
      ei.invoice_revenue_cents,
      ei.invoice_cost_cents,
      NULL::uuid AS location_id,
      bf.field_id,
      bf.acres AS applied_acres
    FROM eligible_invoices ei
    JOIN bill_fields bf
      ON bf.invoice_id = ei.invoice_id

    UNION ALL

    -- Ungrouped invoices retain their direct invoice -> location behavior.
    SELECT
      ei.invoice_id,
      ei.customer_id,
      ei.invoice_season,
      ei.invoice_revenue_cents,
      ei.invoice_cost_cents,
      fal.id AS location_id,
      fal.field_id,
      COALESCE(fal.applied_acres, 0) AS applied_acres
    FROM eligible_invoices ei
    JOIN public.field_app_locations fal
      ON fal.invoice_id = ei.invoice_id
    WHERE ei.invoice_group_id IS NULL
      AND COALESCE(fal.applied_acres, 0) >= 0

    UNION ALL

    -- A grouped child follows only its own customer's per-location shares.
    SELECT
      ei.invoice_id,
      ei.customer_id,
      ei.invoice_season,
      ei.invoice_revenue_cents,
      ei.invoice_cost_cents,
      fal.id AS location_id,
      fal.field_id,
      gls.share_acres AS applied_acres
    FROM eligible_invoices ei
    JOIN public.field_app_locations fal
      ON fal.invoice_group_id = ei.invoice_group_id
    JOIN grouped_location_shares gls
      ON gls.location_id = fal.id
     AND gls.customer_id = ei.customer_id
    WHERE ei.invoice_group_id IS NOT NULL

    UNION ALL

    -- Legacy grouped children with no share rows at all still allocate across
    -- the whole group's locations, so no invoice money can disappear.
    SELECT
      ei.invoice_id,
      ei.customer_id,
      ei.invoice_season,
      ei.invoice_revenue_cents,
      ei.invoice_cost_cents,
      fal.id AS location_id,
      fal.field_id,
      COALESCE(fal.applied_acres, 0) AS applied_acres
    FROM eligible_invoices ei
    JOIN public.field_app_locations fal
      ON fal.invoice_group_id = ei.invoice_group_id
    WHERE ei.invoice_group_id IS NOT NULL
      AND COALESCE(fal.applied_acres, 0) >= 0
      AND ei.invoice_id NOT IN (SELECT ab.invoice_id FROM accepted_bills ab)
      AND NOT EXISTS (
        SELECT 1
        FROM public.field_app_locations share_fal
        JOIN grouped_location_shares share_gls
          ON share_gls.location_id = share_fal.id
         AND share_gls.customer_id = ei.customer_id
        WHERE share_fal.invoice_group_id = ei.invoice_group_id
      )
  ),
  invoice_location_totals AS (
    SELECT
      ilb.invoice_id,
      ilb.customer_id,
      ilb.invoice_season,
      ilb.invoice_revenue_cents,
      ilb.invoice_cost_cents,
      ilb.location_id,
      ilb.field_id,
      ilb.applied_acres,
      SUM(ilb.applied_acres) OVER (
        PARTITION BY ilb.invoice_id
      ) AS invoice_applied_acres,
      COUNT(*) OVER (
        PARTITION BY ilb.invoice_id
      ) AS invoice_location_count
    FROM invoice_location_basis ilb
  ),
  invoice_location_weights AS (
    SELECT
      ilt.invoice_id,
      ilt.customer_id,
      ilt.invoice_season,
      ilt.invoice_revenue_cents,
      ilt.invoice_cost_cents,
      ilt.location_id,
      ilt.field_id,
      ilt.applied_acres,
      -- Current writers require positive acres. If legacy rows total zero acres,
      -- equal weights preserve every invoice cent while the per-acre result is 0.
      CASE
        WHEN ilt.invoice_applied_acres > 0 THEN ilt.applied_acres
        ELSE 1::numeric
      END AS allocation_weight,
      CASE
        WHEN ilt.invoice_applied_acres > 0 THEN ilt.invoice_applied_acres
        ELSE ilt.invoice_location_count::numeric
      END AS allocation_weight_total
    FROM invoice_location_totals ilt
  ),
  allocation_floors AS (
    SELECT
      ilw.*,
      FLOOR(
        ilw.invoice_revenue_cents::numeric
        * ilw.allocation_weight
        / ilw.allocation_weight_total
      )::bigint AS revenue_floor_cents,
      (
        ilw.invoice_revenue_cents::numeric
        * ilw.allocation_weight
        / ilw.allocation_weight_total
      ) - FLOOR(
        ilw.invoice_revenue_cents::numeric
        * ilw.allocation_weight
        / ilw.allocation_weight_total
      ) AS revenue_remainder,
      FLOOR(
        ilw.invoice_cost_cents::numeric
        * ilw.allocation_weight
        / ilw.allocation_weight_total
      )::bigint AS cost_floor_cents,
      (
        ilw.invoice_cost_cents::numeric
        * ilw.allocation_weight
        / ilw.allocation_weight_total
      ) - FLOOR(
        ilw.invoice_cost_cents::numeric
        * ilw.allocation_weight
        / ilw.allocation_weight_total
      ) AS cost_remainder
    FROM invoice_location_weights ilw
  ),
  allocation_ranked AS (
    SELECT
      af.*,
      ROW_NUMBER() OVER (
        PARTITION BY af.invoice_id
        ORDER BY af.revenue_remainder DESC, af.field_id, af.location_id
      ) AS revenue_remainder_rank,
      ROW_NUMBER() OVER (
        PARTITION BY af.invoice_id
        ORDER BY af.cost_remainder DESC, af.field_id, af.location_id
      ) AS cost_remainder_rank,
      SUM(af.revenue_floor_cents) OVER (
        PARTITION BY af.invoice_id
      ) AS revenue_floor_total_cents,
      SUM(af.cost_floor_cents) OVER (
        PARTITION BY af.invoice_id
      ) AS cost_floor_total_cents
    FROM allocation_floors af
  ),
  allocated_money AS (
    SELECT
      ar.field_id,
      ar.customer_id,
      ar.invoice_season,
      ar.revenue_floor_cents
        + CASE
            WHEN ar.revenue_remainder_rank
              <= ar.invoice_revenue_cents - ar.revenue_floor_total_cents
            THEN 1
            ELSE 0
          END AS revenue_cents,
      ar.cost_floor_cents
        + CASE
            WHEN ar.cost_remainder_rank
              <= ar.invoice_cost_cents - ar.cost_floor_total_cents
            THEN 1
            ELSE 0
          END AS cost_cents,
      -- Money beside 0 shown acres (only the chemical): in the row's money, not in its margin per acre.
      bf.shown_acres IS DISTINCT FROM 0 AS has_acres
    FROM allocation_ranked ar
    LEFT JOIN bill_fields bf
      ON bf.invoice_id = ar.invoice_id
     AND bf.field_id = ar.field_id
  ),
  money_by_field AS (
    SELECT
      am.field_id,
      am.customer_id,
      am.invoice_season,
      SUM(am.revenue_cents)::bigint AS revenue_cents,
      SUM(am.cost_cents)::bigint AS cost_cents,
      SUM(am.revenue_cents - am.cost_cents) FILTER (WHERE am.has_acres) AS margin_with_acres_cents
    FROM allocated_money am
    GROUP BY am.field_id, am.customer_id, am.invoice_season
  ),
  eligible_ungrouped_invoices AS (
    SELECT DISTINCT
      ei.invoice_id,
      ei.customer_id,
      ei.invoice_season
    FROM eligible_invoices ei
    WHERE ei.invoice_group_id IS NULL
  ),
  eligible_group_customers AS (
    SELECT DISTINCT
      ei.invoice_group_id,
      ei.customer_id,
      ei.invoice_season
    FROM eligible_invoices ei
    WHERE ei.invoice_group_id IS NOT NULL
  ),
  eligible_groups AS (
    SELECT DISTINCT
      egc.invoice_group_id,
      egc.invoice_season
    FROM eligible_group_customers egc
  ),
  ungrouped_acres_by_scope_field AS (
    SELECT
      eui.customer_id,
      eui.invoice_season,
      fal.field_id,
      SUM(COALESCE(fal.applied_acres, 0)) AS applied_acres
    FROM eligible_ungrouped_invoices eui
    JOIN public.field_app_locations fal
      ON fal.invoice_id = eui.invoice_id
    WHERE COALESCE(fal.applied_acres, 0) >= 0
    GROUP BY eui.invoice_id, eui.customer_id, eui.invoice_season, fal.field_id
  ),
  grouped_share_acres_by_scope_field AS (
    -- Count each eligible child's customer share once per group. DISTINCT in
    -- eligible_group_customers prevents duplicate child rows from doubling acres.
    SELECT
      egc.customer_id,
      egc.invoice_season,
      fal.field_id,
      SUM(gls.share_acres) AS applied_acres
    FROM eligible_group_customers egc
    JOIN public.field_app_locations fal
      ON fal.invoice_group_id = egc.invoice_group_id
    JOIN grouped_location_shares gls
      ON gls.location_id = fal.id
     AND gls.customer_id = egc.customer_id
    GROUP BY egc.invoice_group_id, egc.customer_id, egc.invoice_season, fal.field_id
  ),
  no_location_share_group_children AS (
    -- Groups whose locations carry NO field_app_location_shares rows. This is
    -- the CURRENT per-line split writer's shape (group-level field_app_locations,
    -- per-child acres in invoice_shares.acres) as well as true legacy groups.
    SELECT
      ei.invoice_id,
      ei.invoice_group_id,
      ei.customer_id,
      ei.invoice_season
    FROM eligible_invoices ei
    WHERE ei.invoice_group_id IS NOT NULL
      AND ei.invoice_id NOT IN (SELECT ab.invoice_id FROM accepted_bills ab)
      AND NOT EXISTS (
        SELECT 1
        FROM public.field_app_locations share_fal
        JOIN public.field_app_location_shares s
          ON s.location_id = share_fal.id
        WHERE share_fal.invoice_group_id = ei.invoice_group_id
      )
  ),
  group_location_acres AS (
    SELECT
      fal.invoice_group_id,
      fal.field_id,
      SUM(COALESCE(fal.applied_acres, 0)) AS field_acres,
      SUM(SUM(COALESCE(fal.applied_acres, 0))) OVER (
        PARTITION BY fal.invoice_group_id
      ) AS group_acres
    FROM public.field_app_locations fal
    WHERE fal.invoice_group_id IS NOT NULL
      AND COALESCE(fal.applied_acres, 0) >= 0
    GROUP BY fal.invoice_group_id, fal.field_id
  ),
  grouped_invoice_share_acres_by_scope_field AS (
    -- Current split writer: the child's own allocated acres live in
    -- invoice_shares.acres. Spread that child total across the group's fields
    -- proportionally by location acres (numeric, no cent constraint).
    SELECT
      nlc.customer_id,
      nlc.invoice_season,
      gla.field_id,
      SUM(
        child_acres.total_acres
        * CASE WHEN gla.group_acres > 0
               THEN gla.field_acres / gla.group_acres
               ELSE 0 END
      ) AS applied_acres
    FROM no_location_share_group_children nlc
    JOIN LATERAL (
      SELECT SUM(GREATEST(COALESCE(ish.acres, 0), 0)) AS total_acres
      FROM public.invoice_shares ish
      WHERE ish.invoice_id = nlc.invoice_id
    ) child_acres ON child_acres.total_acres IS NOT NULL AND child_acres.total_acres > 0
    JOIN group_location_acres gla
      ON gla.invoice_group_id = nlc.invoice_group_id
    GROUP BY nlc.invoice_group_id, nlc.customer_id, nlc.invoice_season, gla.field_id
  ),
  grouped_legacy_acres_by_scope_field AS (
    -- TRUE legacy only: no location shares AND no usable invoice_shares acres.
    -- The child's money was allocated over the whole group's locations, so
    -- attribute the whole-group acres to EACH such child customer.
    SELECT
      nlc.customer_id,
      nlc.invoice_season,
      fal.field_id,
      SUM(COALESCE(fal.applied_acres, 0)) AS applied_acres
    FROM no_location_share_group_children nlc
    JOIN public.field_app_locations fal
      ON fal.invoice_group_id = nlc.invoice_group_id
    WHERE COALESCE(fal.applied_acres, 0) >= 0
      AND NOT EXISTS (
        SELECT 1
        FROM public.invoice_shares ish
        WHERE ish.invoice_id = nlc.invoice_id
          AND COALESCE(ish.acres, 0) > 0
      )
    GROUP BY nlc.invoice_group_id, nlc.customer_id, nlc.invoice_season, fal.field_id
  ),
  acres_by_scope_field AS (
    SELECT ei.customer_id, ei.invoice_season, bf.field_id, bf.shown_acres AS applied_acres
    FROM bill_fields bf
    JOIN eligible_invoices ei ON ei.invoice_id = bf.invoice_id
    UNION ALL
    SELECT * FROM ungrouped_acres_by_scope_field
    UNION ALL
    SELECT * FROM grouped_share_acres_by_scope_field
    UNION ALL
    SELECT * FROM grouped_invoice_share_acres_by_scope_field
    UNION ALL
    SELECT * FROM grouped_legacy_acres_by_scope_field
  ),
  acres_by_field AS (
    SELECT
      absf.field_id,
      absf.customer_id,
      absf.invoice_season,
      SUM(absf.applied_acres) AS total_acres_applied
    FROM acres_by_scope_field absf
    GROUP BY absf.field_id, absf.customer_id, absf.invoice_season
  ),
  unassigned_invoices AS (
    -- Invoices with NO durable field attribution: no field_app_locations for
    -- the invoice or its group, and no fields known from its job (bill_fields
    -- above reads only what is locked or saved with the bill, never
    -- field_billing_defaults, which can change after posting). Their money
    -- reports exactly, per billed customer, with zero acres.
    SELECT
      ei.invoice_id,
      ei.customer_id AS header_customer_id,
      ei.invoice_season,
      ei.invoice_revenue_cents,
      ei.invoice_cost_cents
    FROM eligible_invoices ei
    WHERE ei.invoice_id NOT IN (SELECT ab.invoice_id FROM accepted_bills ab)
    AND NOT EXISTS (
      SELECT 1
      FROM public.field_app_locations fal
      WHERE (
        (
          ei.invoice_group_id IS NULL
          AND fal.invoice_id = ei.invoice_id
        ) OR (
          ei.invoice_group_id IS NOT NULL
          AND fal.invoice_group_id = ei.invoice_group_id
        )
      )
      AND COALESCE(fal.applied_acres, 0) >= 0
    )
  ),
  unassigned_share_sums AS (
    -- Durable invoice_shares splits (e.g. a landlord/tenant share on a single
    -- invoice): revenue follows the stored share amounts exactly.
    SELECT
      ui.invoice_id,
      ish.customer_id,
      SUM(GREATEST(COALESCE(ish.amount_cents, 0), 0))::bigint AS share_cents
    FROM unassigned_invoices ui
    JOIN public.invoice_shares ish
      ON ish.invoice_id = ui.invoice_id
    GROUP BY ui.invoice_id, ish.customer_id
    HAVING SUM(GREATEST(COALESCE(ish.amount_cents, 0), 0)) > 0
  ),
  unassigned_units_raw AS (
    SELECT
      ui.invoice_id,
      uss.customer_id,
      ui.invoice_season,
      uss.share_cents AS revenue_cents
    FROM unassigned_invoices ui
    JOIN unassigned_share_sums uss
      ON uss.invoice_id = ui.invoice_id
    UNION ALL
    -- Residual (or the whole invoice when no usable shares) goes to the header
    -- customer, so every invoice's revenue lands exactly once to the cent.
    SELECT
      ui.invoice_id,
      ui.header_customer_id,
      ui.invoice_season,
      ui.invoice_revenue_cents
        - COALESCE((SELECT SUM(uss2.share_cents)
                      FROM unassigned_share_sums uss2
                     WHERE uss2.invoice_id = ui.invoice_id), 0) AS revenue_cents
    FROM unassigned_invoices ui
    WHERE ui.invoice_revenue_cents
        - COALESCE((SELECT SUM(uss2.share_cents)
                      FROM unassigned_share_sums uss2
                     WHERE uss2.invoice_id = ui.invoice_id), 0) <> 0
       OR NOT EXISTS (
        SELECT 1 FROM unassigned_share_sums uss3
        WHERE uss3.invoice_id = ui.invoice_id
      )
  ),
  unassigned_units AS (
    SELECT
      uur.invoice_id,
      uur.customer_id,
      uur.invoice_season,
      SUM(uur.revenue_cents)::bigint AS revenue_cents
    FROM unassigned_units_raw uur
    GROUP BY uur.invoice_id, uur.customer_id, uur.invoice_season
  ),
  unassigned_cost_alloc AS (
    -- Cost follows revenue proportionally with integer largest-remainder;
    -- single-unit invoices (all current writers) pass cost through exactly.
    SELECT
      uu.invoice_id,
      uu.customer_id,
      uu.invoice_season,
      uu.revenue_cents,
      ui.invoice_cost_cents,
      SUM(uu.revenue_cents) OVER (PARTITION BY uu.invoice_id) AS invoice_rev_total,
      COUNT(*) OVER (PARTITION BY uu.invoice_id) AS unit_count,
      ROW_NUMBER() OVER (
        PARTITION BY uu.invoice_id ORDER BY uu.revenue_cents DESC, uu.customer_id
      ) AS unit_rank
    FROM unassigned_units uu
    JOIN unassigned_invoices ui
      ON ui.invoice_id = uu.invoice_id
  ),
  unassigned_cost_floors AS (
    SELECT
      uca.*,
      CASE
        WHEN uca.invoice_rev_total > 0
          THEN FLOOR(uca.invoice_cost_cents::numeric * uca.revenue_cents / uca.invoice_rev_total)::bigint
        ELSE FLOOR(uca.invoice_cost_cents::numeric / uca.unit_count)::bigint
      END AS cost_floor_cents
    FROM unassigned_cost_alloc uca
  ),
  unassigned_final AS (
    SELECT
      ucf.customer_id,
      ucf.invoice_season,
      ucf.revenue_cents,
      (ucf.cost_floor_cents
        + CASE
            WHEN ucf.unit_rank
              <= ucf.invoice_cost_cents
                 - SUM(ucf.cost_floor_cents) OVER (PARTITION BY ucf.invoice_id)
            THEN 1 ELSE 0
          END)::bigint AS cost_cents
    FROM unassigned_cost_floors ucf
  )
  SELECT
    f.id AS field_id,
    f.field_name,
    c.id AS customer_id,
    c.farm_name AS customer_name,
    mbf.invoice_season AS season,
    COALESCE(abf.total_acres_applied, 0) AS total_acres_applied,
    mbf.revenue_cents,
    mbf.cost_cents,
    (mbf.revenue_cents - mbf.cost_cents)::bigint AS margin_cents,
    CASE
      WHEN COALESCE(abf.total_acres_applied, 0) = 0 THEN 0::bigint
      -- Rounded first: acres made to add up to the bill can be 66.666666666666666667, and 20000 cents over that is a hair under 300.
      ELSE TRUNC(ROUND(
        mbf.margin_with_acres_cents
        / abf.total_acres_applied
      , 10))::bigint
    END AS margin_per_acre_cents
  FROM money_by_field mbf
  LEFT JOIN acres_by_field abf
    ON abf.field_id = mbf.field_id
   AND abf.customer_id = mbf.customer_id
   AND abf.invoice_season = mbf.invoice_season
  JOIN public.fields f
    ON f.id = mbf.field_id
  -- Attribution follows the BILLED customer (invoices.customer_id carried through
  -- the allocation), not the field owner — on shared fields each co-owner's
  -- invoiced money reports under that co-owner.
  JOIN public.customers c
    ON c.id = mbf.customer_id
  UNION ALL
  SELECT
    NULL::uuid AS field_id,
    '(unassigned field)'::text AS field_name,
    uf.customer_id,
    c2.farm_name AS customer_name,
    uf.invoice_season AS season,
    0::numeric AS total_acres_applied,
    SUM(uf.revenue_cents)::bigint AS revenue_cents,
    SUM(uf.cost_cents)::bigint AS cost_cents,
    (SUM(uf.revenue_cents) - SUM(uf.cost_cents))::bigint AS margin_cents,
    0::bigint AS margin_per_acre_cents
  FROM unassigned_final uf
  LEFT JOIN public.customers c2
    ON c2.id = uf.customer_id
  GROUP BY uf.customer_id, c2.farm_name, uf.invoice_season
  ORDER BY 4, 2, 5;
END;
$function$;

DO $postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p
                  WHERE p.oid = to_regprocedure('public._get_field_profitability_cost_impl_20261019(text)')
                    AND md5(replace(p.prosrc, chr(13), '')) = '75fa4b5870c007d1831cab97e26f0d00'
                    AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.provolatile = 's'
                    AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
                    AND NOT EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) g
                                     WHERE g.privilege_type = 'EXECUTE' AND g.grantee <> p.proowner)) THEN
    RAISE EXCEPTION 'FIELD_PROFIT_POSTFLIGHT: the report has another body, owner, mode, search_path or grant';
  END IF;
END
$postflight$;
