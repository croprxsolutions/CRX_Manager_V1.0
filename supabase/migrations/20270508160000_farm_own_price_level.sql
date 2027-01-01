-- 20270508160000_farm_own_price_level
-- Every farm that pays for a field job is billed the price in a Firm section of its own sent quote, else its own price level on the first spray
-- day. Maybe and Just quoting set no price and ask nothing. The price on the job screen is an estimate and sets no bill (Mason, 2026-12-30).
-- Contract: docs/plans/2026-12-30-farm-own-price-level-CONTRACT.md (P1 to P16). It replaces "one price per product per job" and "the job
-- screen's price" in R2 of docs/plans/field-application/CONTRACT-field-billing.md.
--
-- Each payer is billed what today's sharing gives them if the whole line were at their price. Quotes that do not give one price are never guessed.
--
-- Tank jobs: the bill's basis carries each payer's own prices, the sharing uses them, and the preview, Make invoices and "Usage changed"
-- follow. A price the office picks on the Billing tab is still for the whole job. Invoices and billing records already made are not touched.
-- Ordinary jobs: Create Invoice prices a line once for each price its payers pay, and refuses by name where a payer has none.
-- Every field bill (jobs, field invoices made by hand and their preview, Split Billing, blend tickets): only a Firm section sets a price, also after
-- the expiry date when it was Firm by then, until the quote's season ends, and a section that names no field is for all of that farm's fields. Before, any level counted, none
-- after the expiry date, and a section that names no field priced nothing.
-- Split Billing, and a blend ticket without a date of its own, read a job's quotes for the day it was sprayed, as Create Invoice does. Before, they
-- used the planned day.
-- Page off means off (Mason, 2026-12-26): Create Invoice needs Job Schedule or Field Invoices on, the two pages that offer it; a field invoice made by
-- hand and its preview need Field Invoices on, Split Billing its own page, and a blend ticket's invoice Blend Tickets. Nobody gains an action.
-- No table, setting or row changes. Every new function is private: a new function starts with EXECUTE for PUBLIC, anon, authenticated and service_role
-- only (20260727174805_acl_lockdown, the captured defaults), and each is revoked from all four; the reporting login gets new tables only. No function's arguments or grants change.
--
-- NEEDS FIRST: 20270507023000 (field job invoices), 20270506200000 (require_my_page), 20270501220000 (_require_blend_tickets_page) and the bodies pinned below. Otherwise this refuses and changes nothing.
-- caller-analysis: _field_app_quote_eligible :: called by _field_app_sent_quote_price_cents, _preview_field_app_invoice_split_impl_20260908, _farm_quote_prices and _field_job_price_options, all here; same arguments
-- caller-analysis: _field_app_sent_quote_price_cents :: called by _save_field_app_invoice_impl_20260714, resolve_field_app_chemical_price and create_invoice_from_blend_ticket; same arguments
-- caller-analysis: _preview_field_app_invoice_split_impl_20260908 :: called only by preview_field_app_invoice_split (grants unchanged)
-- caller-analysis: create_invoice_from_blend_ticket :: called by the blend ticket screens; same arguments, and signed-in staff keep EXECUTE as before
-- caller-analysis: save_field_app_invoice :: called by FieldApplicationInvoice.tsx; same arguments and grants
-- caller-analysis: _save_field_app_split_invoice_impl :: called only by save_field_app_split_invoice (grants unchanged); same arguments
-- caller-analysis: _field_job_prices :: called by the tank job's billing functions; same argument and columns
-- caller-analysis: _field_job_price_options :: called by _field_job_billing_answer and choose_field_job_billing; same argument and columns
-- caller-analysis: _field_job_usage_lines :: called by the tank job's usage and billing functions; same argument and columns
-- caller-analysis: _field_job_bill_basis :: called by _field_job_billing_answer, _field_job_invoice_lines, _field_job_as_billed, _field_job_field_acres and invoice_field_job; same argument, one more key
-- caller-analysis: _field_job_split_bill :: called by _field_job_billing_answer, _field_job_invoice_lines and _field_job_as_billed; same arguments, two more keys
-- caller-analysis: _field_job_total_reasons :: called by _field_job_billing_answer and _field_job_ready_reasons; same arguments, one more key in a price question
-- caller-analysis: _field_job_billing_answer :: called by preview_field_job_invoices and invoice_field_job; same argument
-- caller-analysis: _field_job_as_billed :: called only by _field_job_usage_changed; same arguments
-- caller-analysis: _job_transfer_line_price_20270207 :: called only by _transfer_job_to_invoice_intent_impl_20260908, re-created here; same arguments, the price now per sold unit
-- caller-analysis: _transfer_job_to_invoice_intent_impl_20260908 :: called only by transfer_job_to_invoice (grants unchanged)
-- idempotency-body-check: exempt (create_invoice_from_blend_ticket and save_field_app_invoice keep their own replay handling, unchanged; the other public writers are not re-emitted)
-- ROLLBACK: scripts/smoke/farm-own-price-level-reverse.sql (one transaction).

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE _farm_price_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE v_wrong text;
BEGIN
  IF (SELECT transaction_id FROM _farm_price_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'FARM_PRICE_PREFLIGHT: run this file as one transaction';
  END IF;
  IF to_regprocedure('public._job_farm_prices(uuid)') IS NOT NULL THEN RAISE EXCEPTION 'FARM_PRICE_PREFLIGHT: already applied'; END IF;
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_wrong FROM (VALUES
      ('public._field_app_quote_eligible(public.quotes,uuid,uuid[],date)', '21eace1e5236db37b4e4e039631eefc4', '{postgres=X/postgres}'),
      ('public._field_app_sent_quote_price_cents(uuid,uuid[],uuid[],date)', '95a6f22e8b4738b13fc76c74018382e7', '{postgres=X/postgres}'),
      ('public.save_field_app_invoice(uuid,jsonb,jsonb,jsonb,uuid,uuid,text)', '3f4570c8b6fc630d8d389c8c79262c52', '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
      ('public.require_my_page(text[])', '8dd7d86a76ef1e548c925f8738e7b316', '{postgres=X/postgres,authenticated=X/postgres}'),
      ('public.my_page_is_on(text[])', 'e1e304c2fec55dfcc43d8b511fd4c6b1', '{postgres=X/postgres,authenticated=X/postgres}'),
      ('public._require_blend_tickets_page()', '3423dd25320713a8d02e0a0d2f0b2294', '{postgres=X/postgres}'),
      ('public._preview_field_app_invoice_split_impl_20260908(jsonb,jsonb,uuid,uuid,date)', 'e9a1a768f239f7dc0ef56f8688ae3705', '{postgres=X/postgres}'),
      ('public.create_invoice_from_blend_ticket(uuid,uuid,text,text,jsonb)', '2c40eb797e60978bd0ba2a4c799bb90c', '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
      ('public._save_field_app_split_invoice_impl(uuid,uuid,jsonb,jsonb,jsonb,uuid,uuid,text,text)', 'ba00559c1a135265206d4b6af764b7c0', '{postgres=X/postgres}'),
      ('public._field_job_price_options(uuid)', '2f0f623ae920ae79819d852324371fa8', '{postgres=X/postgres}'),
      ('public._field_job_prices(uuid)', 'de5437fccbe384c0b5a9ee20320e792b', '{postgres=X/postgres}'),
      ('public._field_job_usage_lines(uuid)', '09883d57b0a718c99f0e9a31beb37ec3', '{postgres=X/postgres}'),
      ('public._field_job_bill_basis(uuid)', '73d6a3f5489db71f52cffc0360aede30', '{postgres=X/postgres}'),
      ('public._field_job_split_bill(jsonb,uuid)', '5656086b44a4e97506eed8ad719cebf1', '{postgres=X/postgres}'),
      ('public._field_job_total_reasons(jsonb,jsonb)', 'a17834bb71273b1211a66e5e0d06369c', '{postgres=X/postgres}'),
      ('public._field_job_billing_answer(uuid)', '0320d9b041fc35c02ed368b725d16503', '{postgres=X/postgres}'),
      ('public._field_job_as_billed(uuid,jsonb)', '05445e1de49f2f52901c30d1a8a6eab2', '{postgres=X/postgres}'),
      ('public._job_transfer_line_price_20270207(uuid,text,numeric,text,bigint)', '760278c0a55f64ae5a20111eb63007d6', '{postgres=X/postgres}'),
      ('public._transfer_job_to_invoice_intent_impl_20260908(uuid,uuid,text)', '48235b24409328ff4a6c7cf864f9cb87', '{postgres=X/postgres}')) AS pin(sig, body_md5, acl)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5 OR p.proowner <> 'postgres'::regrole
      OR p.proacl::text IS DISTINCT FROM pin.acl;
  IF v_wrong IS NOT NULL THEN
    RAISE EXCEPTION 'FARM_PRICE_PREFLIGHT: not the body, owner or grants this file was written against: %. Apply the files before it first, or find out what changed them.', v_wrong;
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------------------------------------------
-- 1. A farm's own quote: only a Firm section sets a price, and one that names no field is for all of that farm's fields.
-- ---------------------------------------------------------------------------------------------------------------

-- Whether a quote section sets a field bill's price on a day (Mason, 2026-12-30): only a Firm one does, never Maybe or Just quoting. After the
-- quote's expiry date it still does when it was Firm by that date (Mason, 2026-12-25 and 12-27): its level on that date
-- is what the first change logged after it changed it from, or today's when there is none. A change to Maybe and back since loses nothing.
-- "A booked price holds until the season ends" (Mason, 2026-12-25): no later than the last day of the quote's own season, or its expiry date when
-- that is later. A quote with no season is of the season it was written in.
-- The level is the section's own, now: a sent version does not store one. Whose quote, and that it was sent, is the caller's check.
CREATE FUNCTION public._quote_section_sets_price(s public.quote_sections, p_on date)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp
AS $function$
  SELECT s.confidence IS NOT DISTINCT FROM 'firm' AND EXISTS (
    SELECT 1 FROM public.quotes q WHERE q.id = s.quote_id
      AND p_on <= GREATEST(public.season_end_date(COALESCE(q.season, public.compute_season((q.created_at AT TIME ZONE 'America/Chicago')::date))), q.expires_at)
      AND (q.expires_at IS NULL OR q.expires_at >= p_on
      OR NOT EXISTS (SELECT 1 FROM (SELECT c.from_level FROM public.quote_section_confidence_changes c
                                     WHERE c.section_id = s.id AND (c.changed_at AT TIME ZONE 'America/Chicago')::date > q.expires_at
                                     ORDER BY c.changed_at, c.id LIMIT 1) f WHERE f.from_level IS DISTINCT FROM 'firm')))
$function$;
REVOKE ALL ON FUNCTION public._quote_section_sets_price(public.quote_sections,date) FROM PUBLIC, anon, authenticated, service_role;

-- Whether a quote has a section that sets a price on a day, or a Firm one that was removed since, up to the expiry date (with none, the last day of its
-- season). A sent version stores no section's id or level, and a name can be changed or used twice, so a line that was sent and is gone stops the
-- bill on any quote like that, whichever section it was in. It only decides that; it never supplies a price.
CREATE FUNCTION public._sent_quote_sets_price(p_quote_id uuid, p_on date)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.quote_sections s WHERE s.quote_id = p_quote_id AND public._quote_section_sets_price(s, p_on))
      OR EXISTS (SELECT 1 FROM public.quote_section_confidence_changes c
                  WHERE c.quote_id = p_quote_id AND c.from_level = 'firm' AND c.to_level IS NULL
                    AND NOT EXISTS (SELECT 1 FROM public.quote_sections s WHERE s.id = c.section_id)
                    AND EXISTS (SELECT 1 FROM public.quotes q WHERE q.id = p_quote_id AND p_on <= COALESCE(q.expires_at,
                      public.season_end_date(COALESCE(q.season, public.compute_season((q.created_at AT TIME ZONE 'America/Chicago')::date))))))
$function$;
REVOKE ALL ON FUNCTION public._sent_quote_sets_price(uuid,date) FROM PUBLIC, anon, authenticated, service_role;

-- The unit printed beside a quote line's price in the version last sent. NULL when that version has none, or does not list the line.
CREATE FUNCTION public._quote_item_sent_price_unit(p_quote_id uuid, p_item_id uuid)
RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp
AS $function$
  SELECT it.value->>'price_unit'
    FROM (SELECT v.snapshot_data FROM public.quote_versions v WHERE v.quote_id = p_quote_id ORDER BY v.version_number DESC LIMIT 1) v
   CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(v.snapshot_data->'sections') = 'array' THEN v.snapshot_data->'sections' ELSE '[]'::jsonb END) s(value)
   CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.value->'items') = 'array' THEN s.value->'items' ELSE '[]'::jsonb END) it(value)
   WHERE it.value->>'quote_item_id' = p_item_id::text LIMIT 1
$function$;
REVOKE ALL ON FUNCTION public._quote_item_sent_price_unit(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The unit printed beside a quote line's price, now or in the version last sent, that comes to another price per stock unit than the line's own unit
-- does. NULL when there is none. Either unit can be the old label, so that price is never billed by itself. Saving a quote writes the line's own unit
-- over an old label without sending it again, so the one the grower was sent is read too. A fraction of a cent has its own refusal.
CREATE FUNCTION public._quote_line_other_unit(p_quote_id uuid, p_item_id uuid, p_product_id uuid, p_price numeric, p_price_unit text)
RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp
AS $function$
  SELECT btrim(l.label)
    FROM (VALUES (1, p_price_unit), (2, public._quote_item_sent_price_unit(p_quote_id, p_item_id))) l(n, label)
    JOIN public.products p ON p.id = p_product_id
   WHERE p_price > 0 AND p_price < 'Infinity'::numeric AND p_price = round(p_price, 2) AND NULLIF(btrim(l.label), '') IS NOT NULL
     AND NOT public._unit_matches_stock_unit(l.label, COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size))
     AND public._field_job_stock_price(p_product_id, p_price * 100, l.label) IS DISTINCT FROM round(p_price * 100)::bigint
   ORDER BY l.n LIMIT 1
$function$;
REVOKE ALL ON FUNCTION public._quote_line_other_unit(uuid,uuid,uuid,numeric,text) FROM PUBLIC, anon, authenticated, service_role;

-- Which quotes price a field bill: 20270125163000's body; only a Firm section counts, and one that names no field is for every field of the farm.
CREATE OR REPLACE FUNCTION public._field_app_quote_eligible(q quotes, p_product_id uuid, p_field_ids uuid[], p_on date)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- KI-81 (Mason, 2026-11-17): a quote may price a field-application chemical only when it is not deleted, was
  -- actually sent (not a draft, declined or cancelled quote), was written on or before the application date
  -- (Chicago dates; "Valid + written before", so a quote written later, such as next
  -- season's, never prices an earlier application), and lists the product on one of the fields, or in a section
  -- that names no field, which is for all of that farm's fields. That section must be Firm, and a Firm one outlives the
  -- expiry date (_quote_section_sets_price; Mason, 2026-12-30). Whose quote (the billed grower's own)
  -- is the caller's filter. Shared by the field-app saves and the invoice preview so both pick the same quotes;
  -- it takes the quote row so a FOR SHARE re-check after a wait sees the row's new status, deletion and expiry.
  SELECT q.deleted_at IS NULL
     AND q.status IN ('sent', 'revised', 'accepted', 'expired', 'closed_by_application', 'closed_short')
     AND (q.created_at AT TIME ZONE 'America/Chicago')::date <= p_on
     AND EXISTS (SELECT 1 FROM public.quote_versions v WHERE v.quote_id = q.id)
     AND EXISTS (SELECT 1 FROM public.quote_sections qs
                   JOIN public.quote_items qi ON qi.section_id = qs.id AND qi.quote_id = qs.quote_id
                  WHERE qs.quote_id = q.id AND public._quote_section_sets_price(qs, p_on) AND (qs.field_id = ANY (p_field_ids) OR (qs.field_id IS NULL AND cardinality(p_field_ids) > 0)) AND qi.product_id = p_product_id)
$function$;
REVOKE ALL ON FUNCTION public._field_app_quote_eligible(public.quotes,uuid,uuid[],date) FROM PUBLIC, anon, authenticated, service_role;

-- The price for a field invoice: 20270129180000's body, the same two changes in each of its checks.
CREATE OR REPLACE FUNCTION public._field_app_sent_quote_price_cents(p_product_id uuid, p_field_ids uuid[], p_customer_ids uuid[], p_on date)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_quote  uuid;
  v_quotes uuid[] := '{}';
  v_prices bigint[];
  v_name   text;
  v_key    text;
  v_cached text;
  v_msg    text;
  v_fix    text;
BEGIN
  -- KI-81 (Mason, 2026-11-17): a field-application chemical takes a quote price only from an eligible quote
  -- (_field_app_quote_eligible) sent to the grower being billed (callers pass that one grower: "own quote
  -- only"); a section that names no field is for all of that grower's fields, and only a Firm
  -- section sets a price or stops anything (Mason, 2026-12-30). Its prices must pass the sent-price lock. Two such quotes at
  -- different prices refuse. No refusal offers typing a price: it would be for every farm on the invoice (Mason, 2027-01-01). Not SECURITY DEFINER: it runs inside the definer-rights
  -- field-app saves, and no API role may execute it.
  IF p_product_id IS NULL OR p_field_ids IS NULL OR p_customer_ids IS NULL THEN
    RETURN NULL;
  END IF;
  v_fix := format('Fix or resend the quote for %s, then save again. If it can''t be changed any more, ask an admin.', COALESCE((SELECT string_agg(c.farm_name, ' and ' ORDER BY c.farm_name) FROM customers c WHERE c.id = ANY (p_customer_ids)), 'that farm'));
  -- One answer per transaction for the same inputs: the split save asks once per grower, and a quote sent by
  -- another session between those calls must not price one grower and not the other. The first answer is
  -- recorded transaction-locally; every later call recomputes and refuses if it differs, so the record can
  -- only refuse a save, never supply a price. A reverted setting reads back as '' (no record).
  v_key := 'crx_ki81.p' || md5(concat_ws('|', p_product_id,
             array_to_string(ARRAY(SELECT DISTINCT f FROM unnest(p_field_ids) f ORDER BY 1), ','),
             array_to_string(ARRAY(SELECT DISTINCT c FROM unnest(p_customer_ids) c ORDER BY 1), ','), p_on));
  v_cached := current_setting(v_key, true);
  -- KI-81 field (Sol r3 on this fix): hold every candidate quote of these growers FOR SHARE first, in id order, so the
  -- eligibility pick below and the moved-line scans after it read one state: a resend or line move (save_quote and the
  -- send take the quote FOR UPDATE) waits for this invoice instead of landing between them. Drafts are held too, so a
  -- draft sent mid-invoice can't price one product at list and the next at the quote (Sol r4).
  PERFORM 1 FROM quotes q
   WHERE q.customer_id = ANY (p_customer_ids)
     AND q.deleted_at IS NULL
   ORDER BY q.id
     FOR SHARE OF q;
  FOR v_quote IN
    SELECT q.id
      FROM quotes q
     WHERE q.customer_id = ANY (p_customer_ids)
       AND public._field_app_quote_eligible(q, p_product_id, p_field_ids, p_on)
     ORDER BY q.id
       FOR SHARE OF q
  LOOP
    -- Held FOR SHARE until the invoice commits, so save_quote or a send (FOR UPDATE) cannot change the
    -- prices between this check and the invoice line.
    BEGIN
      PERFORM public._assert_quote_prices_as_sent(v_quote);
    EXCEPTION WHEN raise_exception THEN
      -- What is wrong, in the sent-price check's words, and whose quote it is. Its own advice is left out: a rewind takes Firm off the quote,
      -- and this farm would then be billed its level.
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
      v_msg := regexp_replace(v_msg, ' Send the quote to the customer again.*$', '');
      IF v_msg LIKE 'QUOTE_RESEND_REQUIRED:%' THEN
        RAISE EXCEPTION '% %', v_msg, v_fix USING ERRCODE = 'P0001';
      END IF;
      RAISE;
    END;
    v_quotes := v_quotes || v_quote;
  END LOOP;

  -- KI-81 unit (Sol on #1990; Taha 2026-11-19, "stop and ask"): a quote line's price is per the unit it was saved
  -- and sent in. When either no longer matches the product's stock unit (the unit invoice lines bill in), its price
  -- can't be billed as is, so stop and name it instead of billing $X per lb as $X per oz or using the list price.
  -- The product row is held FOR SHARE until commit, so its stock unit can't change between this check and the bill.
  PERFORM 1 FROM products WHERE id = p_product_id FOR SHARE;
  SELECT format('%s is quoted per %s but is now stocked per %s, so that quote price can''t be billed.',
                COALESCE(p.product_name, 'A product'),
                COALESCE(NULLIF(CASE WHEN COALESCE(btrim(qi.unit_size, ' ' || chr(9) || chr(10) || chr(13) || chr(160)), '') <> '' AND public._unit_matches_stock_unit(COALESCE(btrim(qi.unit_size, ' ' || chr(9) || chr(10) || chr(13) || chr(160)), ''), COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size))
                     THEN COALESCE(btrim(public._quote_item_sent_unit_20270128(qi.quote_id, qi.id), ' ' || chr(9) || chr(10) || chr(13) || chr(160)), '') ELSE COALESCE(btrim(qi.unit_size, ' ' || chr(9) || chr(10) || chr(13) || chr(160)), '') END, ''), 'an unrecorded unit'),
                COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size))
    INTO v_msg
    FROM quote_sections qs
    JOIN quote_items qi ON qi.section_id = qs.id AND qi.quote_id = qs.quote_id
    JOIN products p ON p.id = qi.product_id
   WHERE qs.quote_id = ANY (v_quotes)
     AND (qs.field_id IS NULL OR qs.field_id = ANY (p_field_ids)) AND public._quote_section_sets_price(qs, p_on)
     AND qi.product_id = p_product_id
     AND qi.price_per_unit >= 0
     AND (COALESCE(btrim(qi.unit_size, ' ' || chr(9) || chr(10) || chr(13) || chr(160)), '') = ''
          OR COALESCE(btrim(public._quote_item_sent_unit_20270128(qi.quote_id, qi.id), ' ' || chr(9) || chr(10) || chr(13) || chr(160)), '') = ''
          OR NOT public._unit_matches_stock_unit(COALESCE(btrim(qi.unit_size, ' ' || chr(9) || chr(10) || chr(13) || chr(160)), ''), COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size))
          OR NOT public._unit_matches_stock_unit(COALESCE(btrim(public._quote_item_sent_unit_20270128(qi.quote_id, qi.id), ' ' || chr(9) || chr(10) || chr(13) || chr(160)), ''), COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size)))
   ORDER BY qi.id
   LIMIT 1;
  IF v_msg IS NOT NULL THEN
    RAISE EXCEPTION 'QUOTE_RESEND_REQUIRED: % %', v_msg, v_fix
      USING ERRCODE = 'P0001';
  END IF;
  -- The unit printed beside the price comes to another price per stock unit: the same answer as a job's bill gives.
  SELECT format('%s is on a quote with two units, per %s and per %s, so that quote price can''t be billed.', COALESCE(p.product_name, 'A product'), btrim(qi.unit_size), public._quote_line_other_unit(qi.quote_id, qi.id, qi.product_id, qi.price_per_unit, qi.price_unit))
    INTO v_msg
    FROM quote_sections qs
    JOIN quote_items qi ON qi.section_id = qs.id AND qi.quote_id = qs.quote_id
    JOIN products p ON p.id = qi.product_id
   WHERE qs.quote_id = ANY (v_quotes)
     AND (qs.field_id IS NULL OR qs.field_id = ANY (p_field_ids)) AND public._quote_section_sets_price(qs, p_on)
     AND qi.product_id = p_product_id
     AND public._quote_line_other_unit(qi.quote_id, qi.id, qi.product_id, qi.price_per_unit, qi.price_unit) IS NOT NULL
   ORDER BY qi.id
   LIMIT 1;
  IF v_msg IS NOT NULL THEN
    RAISE EXCEPTION 'QUOTE_RESEND_REQUIRED: % %', v_msg, v_fix
      USING ERRCODE = 'P0001';
  END IF;
  -- KI-81 field (Sol on #1990, HIGH 20270129140000:160; Taha 2026-11-20): a quote line's sent price was for the
  -- field it sat on in the version the grower was sent. A line moved to another field since then (no resend) can't
  -- price this field, so stop and ask, as for a unit change. The sent field is read from the newest sent version.
  SELECT format('%s was moved to another field after the quote was sent, so that quote price can''t be billed.',
                COALESCE(p.product_name, 'A product'))
    INTO v_msg
    FROM quote_sections qs
    JOIN quote_items qi ON qi.section_id = qs.id AND qi.quote_id = qs.quote_id
    JOIN products p ON p.id = qi.product_id
   WHERE qs.quote_id = ANY (v_quotes)
     AND (qs.field_id IS NULL OR qs.field_id = ANY (p_field_ids)) AND public._quote_section_sets_price(qs, p_on)
     AND qi.product_id = p_product_id
     AND qi.price_per_unit >= 0
     AND public._quote_item_sent_field_20270129(qi.quote_id, qi.id) IS DISTINCT FROM qs.field_id::text
   ORDER BY qi.id
   LIMIT 1;
  IF v_msg IS NOT NULL THEN
    RAISE EXCEPTION 'QUOTE_RESEND_REQUIRED: % %', v_msg, v_fix
      USING ERRCODE = 'P0001';
  END IF;
  -- KI-81 field (Sol r1/r2 on this fix): a sent quote that listed this product on one of these fields, but whose line is
  -- no longer on that field with that product (moved, removed or swapped to another product with no resend), would
  -- otherwise drop that field to the list price.
  SELECT format('%s was quoted for one of these fields, but that quote line was moved or removed after the quote was sent, so its price can''t be billed.',
                COALESCE((SELECT pr.product_name FROM products pr WHERE pr.id = p_product_id), 'A product'))
    INTO v_msg
    FROM quotes q
    CROSS JOIN LATERAL (SELECT v.snapshot_data FROM quote_versions v
                         WHERE v.quote_id = q.id ORDER BY v.version_number DESC LIMIT 1) sv
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(sv.snapshot_data->'sections') = 'array'
                                                 THEN sv.snapshot_data->'sections' ELSE '[]'::jsonb END) s(value)
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.value->'items') = 'array'
                                                 THEN s.value->'items' ELSE '[]'::jsonb END) it(value)
   WHERE q.customer_id = ANY (p_customer_ids)
     AND q.deleted_at IS NULL
     AND q.status IN ('sent', 'revised', 'accepted', 'expired', 'closed_by_application', 'closed_short')
     AND (q.created_at AT TIME ZONE 'America/Chicago')::date <= p_on
     AND public._sent_quote_sets_price(q.id, p_on)
     AND cardinality(p_field_ids) > 0 AND COALESCE(NULLIF(btrim(s.value->>'field_id'), '') IN (SELECT f::text FROM unnest(p_field_ids) f), true)
     AND it.value->>'product_id' = p_product_id::text
     AND COALESCE(it.value->>'price_per_unit', '') ~ '^[0-9]+([.][0-9]+)?$'
     AND NOT EXISTS (SELECT 1 FROM quote_items qi2
                       JOIN quote_sections qs2 ON qs2.id = qi2.section_id AND qs2.quote_id = qi2.quote_id
                      WHERE qi2.quote_id = q.id
                        AND qi2.id::text = it.value->>'quote_item_id'
                        AND qi2.product_id::text = it.value->>'product_id'
                        AND qi2.price_per_unit >= 0
                        AND qs2.field_id::text IS NOT DISTINCT FROM NULLIF(btrim(s.value->>'field_id'), ''))
   LIMIT 1;
  IF v_msg IS NOT NULL THEN
    RAISE EXCEPTION 'QUOTE_RESEND_REQUIRED: % %', v_msg, v_fix
      USING ERRCODE = 'P0001';
  END IF;
  -- KI-81 field (Sol r4): a candidate quote whose newest sent version can't be read (no sections list) can't show what
  -- the grower was sent for these fields, so stop rather than treat it as empty.
  IF EXISTS (SELECT 1 FROM quotes q8
              LEFT JOIN LATERAL (SELECT v.snapshot_data FROM quote_versions v
                                  WHERE v.quote_id = q8.id ORDER BY v.version_number DESC LIMIT 1) sv8 ON true
              WHERE q8.customer_id = ANY (p_customer_ids)
                AND q8.deleted_at IS NULL
                AND q8.status IN ('sent', 'revised', 'accepted', 'expired', 'closed_by_application', 'closed_short')
                AND (q8.created_at AT TIME ZONE 'America/Chicago')::date <= p_on
                AND public._sent_quote_sets_price(q8.id, p_on)
                AND (jsonb_typeof(sv8.snapshot_data->'sections') IS DISTINCT FROM 'array'
                     OR EXISTS (SELECT 1 FROM jsonb_array_elements(sv8.snapshot_data->'sections') s8(value)
                                 WHERE jsonb_typeof(s8.value->'items') IS DISTINCT FROM 'array')
                     OR EXISTS (SELECT 1 FROM jsonb_array_elements(sv8.snapshot_data->'sections') s9(value)
                                 CROSS JOIN LATERAL jsonb_array_elements(s9.value->'items') i9(value)
                                 WHERE jsonb_typeof(s9.value->'items') = 'array'
                                   AND (jsonb_typeof(i9.value) IS DISTINCT FROM 'object'
                                        OR NOT (i9.value ? 'product_id') OR i9.value->>'product_id' IS NULL
                                        OR (i9.value->>'product_id' = p_product_id::text AND NOT (i9.value ? 'quote_item_id')))))) THEN
    RAISE EXCEPTION 'QUOTE_RESEND_REQUIRED: a sent quote for this grower can''t be read, so it can''t show the price that was sent for %. %',
      COALESCE((SELECT pr.product_name FROM products pr WHERE pr.id = p_product_id), 'this product'), v_fix
      USING ERRCODE = 'P0001';
  END IF;
  -- KI-81 field (Sol r1 on this fix): one quote price is billed for the whole line, so every field on it must carry the
  -- quote; a product quoted on some of these fields but not others stops instead of spreading one field's price.
  IF cardinality(v_quotes) > 0 AND EXISTS (
       SELECT 1 FROM unnest(p_field_ids) f
        WHERE NOT EXISTS (SELECT 1 FROM quote_sections qs3
                            JOIN quote_items qi3 ON qi3.section_id = qs3.id AND qi3.quote_id = qs3.quote_id
                           WHERE qs3.quote_id = ANY (v_quotes) AND (qs3.field_id IS NULL OR qs3.field_id = f) AND public._quote_section_sets_price(qs3, p_on)
                             AND qi3.product_id = p_product_id AND qi3.price_per_unit >= 0)) THEN
    RAISE EXCEPTION 'QUOTE_RESEND_REQUIRED: % is quoted for some of these fields but not all of them, so one quote price can''t be billed for the whole line. %',
      COALESCE((SELECT pr.product_name FROM products pr WHERE pr.id = p_product_id), 'A product'), v_fix
      USING ERRCODE = 'P0001';
  END IF;

  -- KI-81 (Luna/Sol r4): a quote price that isn't a finite whole-cent amount can't be billed as is; stop and ask
  -- instead of rounding it (the blend job-quote path already refuses such a line).
  IF EXISTS (SELECT 1 FROM quote_sections qs7
               JOIN quote_items qi7 ON qi7.section_id = qs7.id AND qi7.quote_id = qs7.quote_id
              WHERE qs7.quote_id = ANY (v_quotes) AND (qs7.field_id IS NULL OR qs7.field_id = ANY (p_field_ids)) AND public._quote_section_sets_price(qs7, p_on)
                AND qi7.product_id = p_product_id AND qi7.price_per_unit >= 0
                AND NOT (qi7.price_per_unit < 'Infinity'::numeric AND qi7.price_per_unit = ROUND(qi7.price_per_unit, 2))) THEN
    RAISE EXCEPTION 'QUOTE_RESEND_REQUIRED: % has a quote price that isn''t a whole-cent amount, so it can''t be billed as is. %',
      COALESCE((SELECT pr.product_name FROM products pr WHERE pr.id = p_product_id), 'A product'), v_fix
      USING ERRCODE = 'P0001';
  END IF;
  SELECT array_agg(DISTINCT ROUND(qi.price_per_unit * 100)::bigint)
    INTO v_prices
    FROM quote_sections qs
    JOIN quote_items qi ON qi.section_id = qs.id AND qi.quote_id = qs.quote_id
   WHERE qs.quote_id = ANY (v_quotes)
     AND (qs.field_id IS NULL OR qs.field_id = ANY (p_field_ids)) AND public._quote_section_sets_price(qs, p_on)
     AND qi.product_id = p_product_id
     AND qi.price_per_unit >= 0;
  IF cardinality(v_prices) > 1 THEN
    SELECT product_name INTO v_name FROM products WHERE id = p_product_id;
    RAISE EXCEPTION 'FIELD_APP_QUOTE_PRICE_CONFLICT: % is quoted at more than one price for these fields. %',
      COALESCE(v_name, 'A product'), v_fix
      USING ERRCODE = 'P0001';
  END IF;
  IF v_cached LIKE 'v:%' THEN
    IF v_cached IS DISTINCT FROM 'v:' || COALESCE(v_prices[1]::text, '') THEN
      SELECT product_name INTO v_name FROM products WHERE id = p_product_id;
      RAISE EXCEPTION 'FIELD_APP_QUOTE_PRICE_CHANGED: A quote for % changed while this invoice was saving. Save again.',
        COALESCE(v_name, 'a product')
        USING ERRCODE = 'P0001';
    END IF;
  ELSE
    PERFORM set_config(v_key, 'v:' || COALESCE(v_prices[1]::text, ''), true);
  END IF;
  RETURN v_prices[1];
END;
$function$;
REVOKE ALL ON FUNCTION public._field_app_sent_quote_price_cents(uuid,uuid[],uuid[],date) FROM PUBLIC, anon, authenticated, service_role;

-- Saving a field invoice made by hand: 20270427160000's body and the page check. What it saves and bills is in the private step behind it.
CREATE OR REPLACE FUNCTION public.save_field_app_invoice(
  p_invoice_id uuid,
  p_invoice jsonb,
  p_locations jsonb,
  p_chemicals jsonb,
  p_performed_by uuid,
  p_application_service_id uuid DEFAULT NULL::uuid,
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
  v_group uuid;
  v_location_ids jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: save_field_app_invoice requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL OR p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH: p_performed_by must match auth.uid()' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'Not authorized: active admin or sales role required to save field application invoices';
  END IF;
  -- Page off means off (Mason, 2026-12-26). The person's record is held, so a switch made meanwhile waits for this save.
  PERFORM 1 FROM public.profiles WHERE id = auth.uid() FOR SHARE;
  PERFORM public.require_my_page(ARRAY['field-invoices']);
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'invoice_id', p_invoice_id, 'invoice', p_invoice,
    'locations', p_locations, 'chemicals', p_chemicals,
    'application_service_id', p_application_service_id));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'save_field_app_invoice', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  -- Release #2388 Sol HIGH 3: a new save rebuilds only invoices this editor built (they carry its field rows); a job's,
  -- blend ticket's or Split Billing set's would have its payers cancelled and re-billed from Field Setup. Locks as the
  -- save's lock layer does (same order), so the group checked is the group rebuilt.
  IF v_replay IS NULL AND p_invoice_id IS NOT NULL THEN
    SELECT invoice_group_id INTO v_group FROM public.invoices WHERE id = p_invoice_id AND deleted_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invoice not found: %', p_invoice_id;
    END IF;
    IF v_group IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended(v_group::text, 0));
      PERFORM 1 FROM public.invoices WHERE invoice_group_id = v_group AND deleted_at IS NULL ORDER BY id LIMIT 1 FOR UPDATE;
      PERFORM 1 FROM public.invoices WHERE invoice_group_id = v_group AND deleted_at IS NULL ORDER BY id FOR UPDATE;
    ELSE
      PERFORM 1 FROM public.invoices WHERE id = p_invoice_id AND deleted_at IS NULL FOR UPDATE;
    END IF;
    -- Re-read under the locks, as the lock layer does: the target still exists and is still in the group checked.
    IF NOT EXISTS (SELECT 1 FROM public.invoices WHERE id = p_invoice_id AND deleted_at IS NULL) THEN
      RAISE EXCEPTION 'Invoice not found: %', p_invoice_id;
    END IF;
    IF (SELECT invoice_group_id FROM public.invoices WHERE id = p_invoice_id) IS DISTINCT FROM v_group THEN
      RAISE EXCEPTION 'Invoice group changed while saving; reload and try again';
    END IF;
    IF EXISTS (SELECT 1 FROM public.invoices
                WHERE (id = p_invoice_id OR (v_group IS NOT NULL AND invoice_group_id = v_group AND deleted_at IS NULL))
                  AND field_app_billing_set_id IS NOT NULL) THEN
      RAISE EXCEPTION 'FIELD_APP_WRONG_EDITOR: Nothing was saved. This invoice was made by Split Billing, so it cannot be changed on the field application invoice screen.'
        USING ERRCODE = 'P0001';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.field_app_locations l
                    WHERE (v_group IS NULL AND l.invoice_id = p_invoice_id)
                       OR (v_group IS NOT NULL AND l.invoice_group_id = v_group)) THEN
      RAISE EXCEPTION 'FIELD_APP_WRONG_EDITOR: Nothing was saved. This invoice has no fields from the field application invoice screen (it was made another way, such as from a job or a blend ticket), so its farms and lines cannot be rebuilt here.'
        USING ERRCODE = 'P0001';
    END IF;
    -- #2906: every Save replaces the field rows of the invoice or its whole group with new ids, so the ids the screen
    -- loaded are its version. Compared under the rebuild locks, before anything is removed.
    IF p_invoice ? 'expected_location_ids' THEN
      SELECT COALESCE(jsonb_agg(l.id ORDER BY l.id), '[]'::jsonb) INTO v_location_ids
        FROM public.field_app_locations l
       WHERE (v_group IS NULL AND l.invoice_id = p_invoice_id)
          OR (v_group IS NOT NULL AND l.invoice_group_id = v_group);
      IF (SELECT COALESCE(jsonb_agg(e ORDER BY e), '[]'::jsonb)
            FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p_invoice -> 'expected_location_ids') = 'array'
                                                THEN p_invoice -> 'expected_location_ids' ELSE '[null]'::jsonb END) e)
         IS DISTINCT FROM (SELECT COALESCE(jsonb_agg(e ORDER BY e), '[]'::jsonb) FROM jsonb_array_elements_text(v_location_ids) e) THEN
        RAISE EXCEPTION 'FIELD_APP_DRAFT_CHANGED: Nothing was saved. This invoice was changed since you opened it. Reload it and make your changes again.'
          USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  v_result := public._save_field_app_invoice_replay_impl_20261015(
    p_invoice_id, p_invoice, p_locations, p_chemicals, p_performed_by,
    p_application_service_id, p_idempotency_key);

  -- The field rows the result's invoice (or group) carries now.
  v_group := (v_result ->> 'invoice_group_id')::uuid;
  SELECT COALESCE(jsonb_agg(l.id ORDER BY l.id), '[]'::jsonb) INTO v_location_ids
    FROM public.field_app_locations l
   WHERE (v_group IS NULL AND l.invoice_id = (v_result -> 'invoice_ids' ->> 0)::uuid)
      OR (v_group IS NOT NULL AND l.invoice_group_id = v_group);

  IF v_replay IS NOT NULL THEN
    -- A retry of a finished Save returns its receipt unchanged, marked when the draft was rebuilt after it, so the
    -- screen stops instead of writing its Applied Info and billing over the newer Save.
    IF v_result ? 'saved_location_ids' AND (v_result -> 'saved_location_ids') IS DISTINCT FROM v_location_ids THEN
      RETURN v_result || jsonb_build_object('draft_superseded', true);
    END IF;
    RETURN v_result;
  END IF;

  v_result := v_result || jsonb_build_object('saved_location_ids', v_location_ids);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'save_field_app_invoice', v_fingerprint);
  UPDATE public.idempotency_keys SET result = v_result
   WHERE idempotency_key = p_idempotency_key AND operation = 'save_field_app_invoice';
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.save_field_app_invoice(uuid,jsonb,jsonb,jsonb,uuid,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_field_app_invoice(uuid,jsonb,jsonb,jsonb,uuid,uuid,text) TO authenticated, service_role;

-- The preview of a field invoice made by hand: 20270427160000's body, the same two changes, and it stops where the save would.
CREATE OR REPLACE FUNCTION public._preview_field_app_invoice_split_impl_20260908(p_locations jsonb, p_chemicals jsonb, p_application_service_id uuid DEFAULT NULL::uuid, p_invoice_id uuid DEFAULT NULL::uuid, p_invoice_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_field_ids         uuid[];
  v_applied_acres_map jsonb := '{}'::jsonb;
  v_loc               jsonb;
  v_shares            jsonb;
  v_customers         jsonb;
  v_customer          jsonb;
  v_customer_id       uuid;
  v_customer_tier     int;
  v_app_service       record;
  v_per_customer      jsonb := '[]'::jsonb;
  v_customer_lines    jsonb;
  v_grand_total       bigint := 0;
  v_chem              jsonb;
  v_share_row         jsonb;
  v_chem_qty_a        numeric;
  v_chem_qty_b        numeric;
  v_share_acres       numeric;
  v_field_override    bigint;
  v_unit_price        bigint;
  v_extended          bigint;
  v_fee_rate          bigint;
  v_fee_acres         numeric;
  v_fee_extended      bigint;
  v_customer_total    bigint;
  v_rate              numeric;
  v_ta_unit           text;       -- PARKED-010: rate unit of the applied amount
  v_inv_unit          text;       -- PARKED-010: product's sold/pricing unit
  v_form              text;       -- PARKED-010: product_form (liquid/dry)
  v_priced_qty        numeric;    -- PARKED-010: applied qty converted into the pricing unit
  v_group_id          uuid;
  v_skipped_customer_ids uuid[] := '{}';
  v_qi_prices         bigint[];
  v_quote_price_date  date;
  v_price_fields      uuid[];
  v_surcharge_acres   numeric;
  v_surcharge_cents   bigint;
  v_customer_count    int;        -- CRX-SEC-001: mirrors save's single-customer test
  v_new_season        integer;    -- CRX-SEC-001: season a NOT-YET-SAVED invoice would be filed under
  v_row_season        integer;    -- CRX-SEC-001: season an ALREADY-SAVED member carries
  v_price_season      integer;    -- CRX-SEC-001: the season the fee is actually priced at
  v_sent_unit         text;       -- #3252: the unit a typed price was entered per
  v_unit_factor       numeric;    -- #3252: units the price was typed per, in one current sold unit
BEGIN
  -- PARKED-007 (codex-driven cycle 5 #1 HIGH): in-body role gate — without it
  -- ANY authenticated role (applicator, driver, etc.) can call this SECDEF
  -- function with arbitrary field_ids and receive private customer pricing
  -- and split detail. RLS doesn't apply (we're SECDEF), the EXECUTE grant to
  -- `authenticated` widens beyond billing roles. Mirrors the save side's gate.
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only admins or sales reps can preview field-app invoice splits'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.require_my_page(ARRAY['field-invoices']);  -- page off means off, as the save

  FOR v_loc IN SELECT * FROM jsonb_array_elements(p_locations)
  LOOP
    v_field_ids := array_append(v_field_ids, (v_loc->>'field_id')::uuid);
    v_applied_acres_map := v_applied_acres_map || jsonb_build_object(
      v_loc->>'field_id',
      GREATEST(COALESCE((v_loc->>'applied_acres')::numeric, 0), 0)
    );
  END LOOP;

  IF v_field_ids IS NULL THEN
    RETURN jsonb_build_object('per_customer', '[]'::jsonb, 'grand_total_cents', 0, 'customer_count', 0);
  END IF;

  v_shares    := derive_customer_shares_from_fields(v_field_ids, v_applied_acres_map);
  v_customers := v_shares -> 'customers';
  -- CRX-SEC-001 (2026-09-06): counted BEFORE the deleted-member skip, exactly like save's
  -- v_customer_count, because save's single-customer branch tests the DERIVED list.
  v_customer_count := jsonb_array_length(v_customers);
  -- The season a customer WITHOUT an existing invoice would be filed under. Same expression
  -- and same America/Chicago fallback as _save_field_app_invoice_impl_20260714's v_season, so
  -- a preview and the save it precedes cannot land on different sides of October 1.
  v_new_season := compute_season(COALESCE(p_invoice_date, (now() AT TIME ZONE 'America/Chicago')::date));

  IF p_invoice_id IS NOT NULL THEN
    SELECT invoice_group_id INTO v_group_id FROM invoices WHERE id = p_invoice_id;
    IF v_group_id IS NOT NULL THEN
      SELECT COALESCE(array_agg(DISTINCT d.customer_id), '{}') INTO v_skipped_customer_ids
        FROM invoices d
       WHERE d.invoice_group_id = v_group_id
         AND d.deleted_at IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM invoices l
            WHERE l.invoice_group_id = v_group_id
              AND l.customer_id = d.customer_id
              AND l.deleted_at IS NULL
         );
    END IF;
  END IF;

  IF p_application_service_id IS NOT NULL THEN
    SELECT * INTO v_app_service FROM application_services WHERE id = p_application_service_id;
    IF NOT FOUND OR NOT v_app_service.is_active THEN
      RAISE EXCEPTION 'Application service not found or inactive: %', p_application_service_id;
    END IF;
  END IF;

  FOR v_customer IN SELECT * FROM jsonb_array_elements(v_customers)
  LOOP
    v_customer_id    := (v_customer->>'customer_id')::uuid;
    IF v_customer_id = ANY(v_skipped_customer_ids) THEN CONTINUE; END IF;
    v_customer_tier  := COALESCE((v_customer->>'tier')::int, 1);
    -- KI-81 (Luna round 7): the date the save checks THIS customer's quotes on, the date their invoice will carry.
    v_quote_price_date := COALESCE(p_invoice_date,
                                   (SELECT i.invoice_date FROM invoices i
                                     WHERE v_group_id IS NOT NULL AND i.invoice_group_id = v_group_id
                                       AND i.customer_id = v_customer_id AND i.deleted_at IS NULL
                                       AND i.status IN ('draft', 'unposted')  -- as the save: a voided child is replaced, dated today
                                     ORDER BY i.invoice_date DESC LIMIT 1),
                                   -- CodeRabbit: the edited invoice's date only for its own grower; a new member's invoice is dated today
                                   (SELECT invoice_date FROM invoices WHERE id = p_invoice_id AND customer_id = v_customer_id
                                                                         AND status IN ('draft', 'unposted')),
                                   (now() AT TIME ZONE 'America/Chicago')::date);
    v_customer_total := 0;
    v_customer_lines := '[]'::jsonb;

    FOR v_share_row IN
      SELECT * FROM jsonb_array_elements(v_shares -> 'rows') AS value
      WHERE (value->>'customer_id')::uuid = v_customer_id
        AND (value->>'price_override_cents') IS NOT NULL
    LOOP
      v_share_acres    := (v_share_row->>'share_acres')::numeric;
      v_field_override := (v_share_row->>'price_override_cents')::bigint;
      v_extended := ROUND(v_field_override * v_share_acres)::bigint;
      v_customer_lines := v_customer_lines || jsonb_build_object(
        'kind', 'grower_share',
        'description', (v_share_row->>'field_name') || ' grower share @ $' ||
                       (v_field_override / 100.0)::numeric(12,2) || '/ac',
        'quantity', v_share_acres,
        'unit_price_cents', v_field_override,
        'extended_cents', v_extended
      );
      v_customer_total := v_customer_total + v_extended;
    END LOOP;

    FOR v_chem IN SELECT * FROM jsonb_array_elements(p_chemicals)
    LOOP
      v_chem_qty_a := 0;
      v_chem_qty_b := 0;
      v_rate := COALESCE((v_chem->>'rate_per_acre')::numeric, 0);
      FOR v_share_row IN
        SELECT * FROM jsonb_array_elements(v_shares -> 'rows') AS value
        WHERE (value->>'customer_id')::uuid = v_customer_id
      LOOP
        v_share_acres := (v_share_row->>'share_acres')::numeric;
        IF (v_share_row->>'price_override_cents') IS NOT NULL THEN
          v_chem_qty_a := v_chem_qty_a + (v_rate * v_share_acres);
        ELSE
          v_chem_qty_b := v_chem_qty_b + (v_rate * v_share_acres);
        END IF;
      END LOOP;

      IF v_chem_qty_b > 0 THEN
        v_unit_price := NULL;
        IF v_chem ? 'manual_override' AND (v_chem->>'manual_override')::boolean = true
           AND (v_chem->>'unit_price_cents') IS NOT NULL THEN
          v_unit_price := (v_chem->>'unit_price_cents')::bigint;
          -- #3252 (Codex App on #3726): a price typed per a sold unit the product no longer uses previews converted to the
          -- current sold unit, as Save bills it. Where Save refuses (units do not convert, or under a cent) it previews $0.
          v_sent_unit := NULLIF(btrim(public.unit_fold_invisible(v_chem->>'unit_size')), '');
          IF (v_chem->>'product_id') IS NOT NULL AND v_sent_unit IS NOT NULL THEN
            SELECT p.inventory_unit, p.product_form::text INTO v_inv_unit, v_form
              FROM products p WHERE p.id = (v_chem->>'product_id')::uuid;
            IF lower(v_sent_unit) IS DISTINCT FROM lower(btrim(COALESCE(v_inv_unit, ''))) THEN
              v_unit_factor := public._field_app_invoice_priced_quantity(1, v_inv_unit, v_sent_unit, v_form);
              v_unit_price := CASE WHEN v_unit_factor IS NULL OR v_unit_factor <= 0 THEN 0
                                   ELSE ROUND((v_chem->>'unit_price_cents')::numeric * v_unit_factor)::bigint END;
            END IF;
          END IF;
        END IF;
        IF v_unit_price IS NULL AND (v_chem->>'product_id') IS NOT NULL THEN
          -- KI-81 (Mason, 2026-11-17): only THIS customer's own sent quote, in a Firm section, prices the chemical,
          -- the same quotes the save uses (no locks here; the save also runs the sent-price lock).
          v_price_fields := ARRAY(SELECT DISTINCT (r->>'field_id')::uuid FROM jsonb_array_elements(v_shares -> 'rows') r
                                     WHERE (r->>'customer_id')::uuid = v_customer_id AND COALESCE((r->>'split_pct')::numeric, 0) > 0 AND COALESCE((r->>'share_acres')::numeric, 0) > 0 AND (r->>'price_override_cents') IS NULL);
          -- Where the save refuses that price, the preview does too, and shows none (_farm_quote_prices runs the save's own checks).
          IF (SELECT COALESCE(bool_or(o.unclear), false) OR COALESCE(bool_or(cardinality(o.prices) = 0) AND bool_or(cardinality(o.prices) > 0), false)
                FROM public._farm_quote_prices((v_chem->>'product_id')::uuid, v_customer_id, v_price_fields, v_quote_price_date) o) THEN
            RAISE EXCEPTION 'QUOTE_RESEND_REQUIRED: the quote price of % for % can''t be billed as it is. The quote may have changed since it was sent, be in another unit, not be in whole cents, or be for only some of these fields. Fix or resend the quote, then try again. If it can''t be changed any more, ask an admin.',
              COALESCE((SELECT product_name FROM products WHERE id = (v_chem->>'product_id')::uuid), 'a product'), COALESCE((SELECT farm_name FROM customers WHERE id = v_customer_id), 'a farm')
              USING ERRCODE = 'P0001';
          END IF;
          SELECT array_agg(DISTINCT ROUND(qi.price_per_unit * 100)::bigint) INTO v_qi_prices
            FROM quotes q
            JOIN quote_sections qs ON qs.quote_id = q.id
                                  AND public._quote_section_sets_price(qs, v_quote_price_date) AND (qs.field_id IS NULL OR qs.field_id = ANY(v_price_fields))
            JOIN quote_items qi ON qi.section_id = qs.id AND qi.quote_id = qs.quote_id
           WHERE q.customer_id = v_customer_id
             AND public._field_app_quote_eligible(q, (v_chem->>'product_id')::uuid,
                   v_price_fields, v_quote_price_date)
             AND qi.product_id = (v_chem->>'product_id')::uuid
             AND qi.price_per_unit >= 0;
          IF cardinality(v_qi_prices) > 1 THEN
            RAISE EXCEPTION 'FIELD_APP_QUOTE_PRICE_CONFLICT: % is quoted at more than one price for these fields. Fix the quotes for %, then try again. If they can''t be changed any more, ask an admin.',
              COALESCE((SELECT product_name FROM products WHERE id = (v_chem->>'product_id')::uuid), 'A product'), COALESCE((SELECT farm_name FROM customers WHERE id = v_customer_id), 'that farm')
              USING ERRCODE = 'P0001';
          END IF;
          v_unit_price := v_qi_prices[1];
          IF EXISTS (SELECT 1 FROM products p WHERE p.id = (v_chem->>'product_id')::uuid AND v_unit_price < ROUND(p.current_cost * 100)) THEN
            RAISE EXCEPTION 'QUOTE_RESEND_REQUIRED: the quote price of % for % is below cost, so this invoice can''t be saved at it. Correct the quote, or the product''s cost if that is wrong.',
              (SELECT product_name FROM products WHERE id = (v_chem->>'product_id')::uuid), COALESCE((SELECT farm_name FROM customers WHERE id = v_customer_id), 'a farm')
              USING ERRCODE = 'P0001';
          END IF;
        END IF;
        IF v_unit_price IS NULL AND (v_chem->>'product_id') IS NOT NULL THEN
          SELECT CASE v_customer_tier
            WHEN 1 THEN COALESCE(ROUND(p.tier1_price * 100), 0)
            WHEN 2 THEN COALESCE(ROUND(p.tier2_price * 100), ROUND(p.tier1_price * 100), 0)
            WHEN 3 THEN COALESCE(ROUND(p.tier3_price * 100), ROUND(p.tier1_price * 100), 0)
            ELSE COALESCE(ROUND(p.tier1_price * 100), 0)
          END INTO v_unit_price FROM products p WHERE p.id = (v_chem->>'product_id')::uuid;
        END IF;
        v_unit_price := COALESCE(v_unit_price, 0);

        -- PARKED-010 (preview parity with save_field_app_invoice): the applied amount is in the
        -- RATE unit but v_unit_price is per the product's SOLD unit; convert before pricing so this
        -- on-page customer-split preview shows the same dollars the saved invoice will (not ~128x).
        v_ta_unit  := COALESCE(NULLIF(v_chem->>'rate_unit', ''), NULLIF(v_chem->>'unit_size', ''));
        v_inv_unit := NULL;
        v_form     := NULL;
        IF (v_chem->>'product_id') IS NOT NULL THEN
          SELECT p.inventory_unit, p.product_form::text INTO v_inv_unit, v_form
            FROM products p WHERE p.id = (v_chem->>'product_id')::uuid;
        END IF;
        -- #1990 Sol: a product with no sold unit is refused by the save; preview it at $0 like any unconvertible line.
        v_priced_qty := CASE WHEN (v_chem->>'product_id') IS NOT NULL AND COALESCE(v_inv_unit, '') !~ '[[:alnum:]]' THEN NULL
                             ELSE field_app_priced_quantity(v_chem_qty_b, v_ta_unit, COALESCE(v_inv_unit, v_ta_unit), v_form) END;
        -- Unconvertible units (save blocks with FIELD_APP_UNIT_UNCONVERTIBLE): preview the line at
        -- $0 rather than the old ~128x figure or crashing the preview.
        IF v_priced_qty IS NULL THEN
          v_priced_qty := 0;
        ELSE
          -- #3253 (Codex App on #3726): split payers preview the quantities Save allocates, so the amounts checked before
          -- saving match the invoices. Same rule as the writer: floor each payer's exact quantity to four places and give
          -- the leftover ten-thousandths to the largest remainders (primary payer first, then customer id).
          WITH per AS (
            SELECT (c->>'customer_id')::uuid AS customer_id,
                   COALESCE((c->>'is_primary')::boolean, false) AS is_primary,
                   public._field_app_invoice_priced_quantity(
                     v_rate * (SELECT COALESCE(SUM((r->>'share_acres')::numeric), 0)
                                 FROM jsonb_array_elements(v_shares -> 'rows') r
                                WHERE (r->>'customer_id')::uuid = (c->>'customer_id')::uuid
                                  AND (r->>'price_override_cents') IS NULL),
                     v_ta_unit, COALESCE(v_inv_unit, v_ta_unit), v_form) AS exact
              FROM jsonb_array_elements(v_customers) c
          ), floored AS (
            SELECT customer_id, is_primary, exact,
                   floor(exact * 10000) / 10000 AS floor_qty,
                   exact * 10000 - floor(exact * 10000) AS remainder
              FROM per WHERE exact > 0
          ), ranked AS (
            SELECT f.*, row_number() OVER (ORDER BY f.remainder DESC, f.is_primary DESC, f.customer_id) AS remainder_rank,
                   ((ROUND(SUM(f.exact) OVER (), 4) - SUM(f.floor_qty) OVER ()) * 10000)::bigint AS units_left
              FROM floored f
          )
          SELECT floor_qty + CASE WHEN remainder > 0 AND remainder_rank <= units_left THEN 0.0001 ELSE 0 END
            INTO v_priced_qty
            FROM ranked WHERE customer_id = v_customer_id;
          v_priced_qty := ROUND(COALESCE(v_priced_qty, 0), 4);
        END IF;
        v_extended := ROUND(v_unit_price * v_priced_qty)::bigint;
        v_customer_lines := v_customer_lines || jsonb_build_object(
          'kind', 'chemical', 'description', v_chem->>'description',
          'quantity', v_priced_qty,
          'unit_price_cents', v_unit_price, 'extended_cents', v_extended
        );
        v_customer_total := v_customer_total + v_extended;
      END IF;
    END LOOP;

    IF p_application_service_id IS NOT NULL THEN
      -- CRX-SEC-001: resolve the season THIS customer's invoice is (or would be) filed under,
      -- reproducing _save_field_app_invoice_impl_20260714's branch order exactly:
      --   1. an existing live member of the group  -> that row's stored season
      --   2. a single-customer edit of p_invoice_id -> that row's stored season
      --   3. otherwise (a new invoice)              -> compute_season(invoice date)
      -- Save never re-seasons an existing invoice (DECISION_LOG 2026-09-04), so branches 1
      -- and 2 must read the STORED season rather than recompute one.
      --
      -- v_row_season is reset at the top of every iteration. The hazard is not the SELECT INTO
      -- itself -- PL/pgSQL assigns NULL to the target when the query returns no row -- it is the
      -- IF/ELSIF below, which can take NEITHER branch (no group, and either no p_invoice_id or a
      -- multi-customer split). In that case nothing assigns v_row_season at all and, without this
      -- reset, it would still hold the PREVIOUS customer's season and price this customer's fee
      -- against the wrong year. The reset makes branch 3 reachable rather than inherited.
      --
      -- COALESCE treats "no row found" and "row found with a NULL season" the same way, falling
      -- through to the computed season where save would instead match no rate row and use the
      -- service default. That divergence cannot occur today because invoices.season is NOT NULL
      -- with a default; if that constraint is ever relaxed, this line must be revisited.
      v_row_season := NULL;
      IF v_group_id IS NOT NULL THEN
        SELECT i.season INTO v_row_season
          FROM invoices i
         WHERE i.invoice_group_id = v_group_id
           AND i.customer_id      = v_customer_id
           AND i.deleted_at IS NULL
         LIMIT 1;
      ELSIF p_invoice_id IS NOT NULL AND v_customer_count = 1 THEN
        SELECT i.season INTO v_row_season FROM invoices i WHERE i.id = p_invoice_id;
      END IF;
      v_price_season := COALESCE(v_row_season, v_new_season);

      SELECT car.rate_per_acre_cents INTO v_fee_rate
        FROM customer_application_rates car
       WHERE car.customer_id = v_customer_id
         AND car.application_service_id = p_application_service_id
         AND car.season = v_price_season LIMIT 1;
      IF v_fee_rate IS NULL THEN v_fee_rate := v_app_service.default_rate_per_acre_cents; END IF;
      SELECT COALESCE(SUM((value->>'share_acres')::numeric), 0) INTO v_fee_acres
        FROM jsonb_array_elements(v_shares -> 'rows') AS value
       WHERE (value->>'customer_id')::uuid = v_customer_id
         AND (value->>'price_override_cents') IS NULL;
      IF v_fee_rate > 0 AND v_fee_acres > 0 THEN
        v_fee_extended := ROUND(v_fee_rate * v_fee_acres)::bigint;
        v_customer_lines := v_customer_lines || jsonb_build_object(
          'kind', 'service_fee', 'description', v_app_service.name,
          'quantity', v_fee_acres, 'unit_price_cents', v_fee_rate,
          'extended_cents', v_fee_extended
        );
        v_customer_total := v_customer_total + v_fee_extended;
      END IF;
    END IF;

    SELECT COALESCE(SUM((value->>'share_acres')::numeric), 0) INTO v_surcharge_acres
      FROM jsonb_array_elements(v_shares -> 'rows') AS value
     WHERE (value->>'customer_id')::uuid = v_customer_id
       AND (value->>'price_override_cents') IS NULL;

    v_surcharge_cents := compute_fuel_surcharge_cents(v_surcharge_acres, v_customer_total);

    IF v_surcharge_cents > 0 THEN
      v_customer_lines := v_customer_lines || jsonb_build_object(
        'kind', 'fuel_surcharge', 'description', 'Fuel Surcharge',
        'quantity', 1, 'unit_price_cents', v_surcharge_cents,
        'extended_cents', v_surcharge_cents
      );
      v_customer_total := v_customer_total + v_surcharge_cents;
    END IF;

    v_per_customer := v_per_customer || jsonb_build_object(
      'customer_id',   v_customer_id,
      'customer_name', v_customer->>'customer_name',
      'is_primary',    COALESCE((v_customer->>'is_primary')::boolean, false),
      'tier',          v_customer_tier,
      'total_cents',   v_customer_total,
      'lines',         v_customer_lines
    );
    v_grand_total := v_grand_total + v_customer_total;
  END LOOP;

  RETURN jsonb_build_object(
    'per_customer',      v_per_customer,
    'grand_total_cents', v_grand_total,
    'customer_count',    jsonb_array_length(v_per_customer),
    'shares_detail',     v_shares
  );
END;
$function$;
REVOKE ALL ON FUNCTION public._preview_field_app_invoice_split_impl_20260908(jsonb,jsonb,uuid,uuid,date) FROM PUBLIC, anon, authenticated, service_role;

-- The blend ticket's invoice: 20270409200000's body. The quote a job was made from prices it only when its section is Firm, and is for all its fields when that names none.
CREATE OR REPLACE FUNCTION public.create_invoice_from_blend_ticket(p_blend_ticket_id uuid, p_created_by uuid, p_idempotency_key text DEFAULT NULL::text, p_below_cost_reason text DEFAULT NULL::text, p_approved_zero_lines jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor               uuid := auth.uid();
  v_unit_msg            text;
  v_job_quote_locked    uuid;
  v_existing            jsonb;
  v_ticket              record;
  v_field_ids           uuid[];
  v_applied_acres_map   jsonb := '{}'::jsonb;
  v_btf                 record;
  v_field_acres         numeric;
  v_shares              jsonb;
  v_customers           jsonb;
  v_customer            jsonb;
  v_customer_id         uuid;
  v_customer_name       text;
  v_customer_tier       int;
  v_is_primary          boolean;
  v_has_override        boolean;
  v_invoice_id          uuid;
  v_invoice_number      text;
  v_invoice_group_id    uuid;
  v_invoice_ids         uuid[] := '{}';
  v_app_service         record;
  v_has_app_service     boolean := false;
  v_fee_rate            bigint;
  v_btp                 record;
  v_share_row           jsonb;
  v_share_acres         numeric;
  v_field_override      bigint;
  v_field_pricing_note  text;
  v_unit_price          bigint;
  v_unit_cost           bigint;
  v_qi_price            numeric;
  v_quoted_price        bigint;
  v_quote_section_id    uuid;
  v_price_source        text;
  v_extended            bigint;
  v_invoice_total       bigint;
  v_invoice_cost        bigint;
  v_total_share_acres   numeric;
  v_grower_share_amount bigint;
  v_fee_acres           numeric;
  v_fee_extended        bigint;
  v_fee_cost            bigint;
  v_result              jsonb;
  v_customer_count      int;
  v_chem_qty_a          numeric;
  v_chem_qty_b          numeric;
  v_rate                numeric;
  -- A5: unit-conversion + pre-billing validation locals
  v_rate_unit_line      text;
  v_inv_unit_line       text;
  v_chem_qty_a_conv     numeric;
  v_chem_qty_b_conv     numeric;
  v_zero_qty_line       record;
  v_bad_rate            text;
  v_bad_unit            text;
  -- Goal 3 pricing (20261020210000)
  v_price_choices       jsonb;
  v_unpriced            text;
  v_zero_line           jsonb;
  v_zero_lines          jsonb;
  v_zero_quoted         boolean;
  v_app_date            date;     -- KI-81: the application date the job quote must be valid on
  v_own_prices          jsonb := '{}'::jsonb;  -- KI-81: each other grower's own sent-quote price, "grower|product"
  v_own_row             record;
  v_own_cents           bigint;
  v_own_msg             text;
  -- Blend invoice approval binding (20261021070000)
  v_unmatched           int;
  v_zero_grower         boolean;
  -- #2743: the reason as sent, without a trailing [shown:<fp>] marker (NULL when nothing is left), and whether it had one
  v_reason_body         text;
  v_reason_marked       boolean;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_created_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  -- #2743: the approval window adds " [shown:<fingerprint>]" (the line trigger's own pattern) when it approved a listed
  -- set of below-cost lines. Spaces, tabs and newlines around the text do not count.
  v_reason_marked := COALESCE(btrim(p_below_cost_reason, E' \t\r\n') ~ '\[shown:[0-9a-f]{32}\]$', false);
  v_reason_body := NULLIF(btrim(regexp_replace(COALESCE(btrim(p_below_cost_reason, E' \t\r\n'), ''),
                                               '\[shown:[0-9a-f]{32}\]$', ''), E' \t\r\n'), '');
  IF v_reason_body IS NULL THEN v_reason_marked := false; END IF;  -- a marker alone counts as no reason
  -- #1990 final Sol r53 #4: under REPEATABLE READ or SERIALIZABLE the double-billing checks below read the
  -- transaction's first snapshot, so a second ticket billed for the same job after waiting on the job lock would not
  -- see the first invoice. The app runs READ COMMITTED, where the job lock serializes the two; refuse the others
  -- (as the booking guard does, 20270129150000).
  IF current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'BLEND_INVOICE_NEEDS_READ_COMMITTED: create a blend-ticket invoice in a READ COMMITTED transaction, so an invoice billed meanwhile for the same job is seen.'
      USING ERRCODE = 'P0001';
  END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'Not authorized: admin or sales role required to create blend ticket invoices';
  END IF;
  -- Page off means off (Mason, 2026-12-26), as on every other change to a blend ticket. The person's record is held, so a switch made meanwhile waits for this save.
  PERFORM 1 FROM public.profiles WHERE id = auth.uid() FOR SHARE;
  PERFORM public._require_blend_tickets_page();

  -- Own name (Mason, 2026-10-06, narrowed 2026-10-13): a sales rep bills any customer but only
  -- under their own name; an admin may name anyone. Every invoice below carries the ticket's
  -- salesperson, so a non-admin may bill a ticket only when it is theirs or has no salesperson.
  -- The ticket is locked first, so an admin reassigning it cannot change that salesperson between
  -- this test and the inserts, and the test runs before the replay lookup and any invoice number.
  IF NOT public.is_admin() THEN
    PERFORM 1 FROM public.blend_tickets bt WHERE bt.id = p_blend_ticket_id FOR UPDATE;
    IF EXISTS (
      SELECT 1 FROM public.blend_tickets bt
       WHERE bt.id = p_blend_ticket_id
         AND bt.salesman_id IS NOT NULL
         AND bt.salesman_id IS DISTINCT FROM v_actor
    ) THEN
      RAISE EXCEPTION 'SALESMAN_SCOPE_DENIED';
    END IF;
  END IF;

  -- 20261021070000: a retry key is required, so a lost reply can always be replayed instead of
  -- refused as already billed (the screen always sends one).
  IF NULLIF(btrim(COALESCE(p_idempotency_key, '')), '') IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: create_invoice_from_blend_ticket requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;

  -- 20261022020000: the key is required just above, so the replay lookup always runs (the
  -- "IF p_idempotency_key IS NOT NULL" test that wrapped it could never be false).
  v_existing := public.check_idempotency(
    p_idempotency_key,
    'create_invoice_from_blend_ticket'
  );
  IF v_existing IS NOT NULL THEN
    -- The receipt is keyed by the key alone. Replay it only to the person who billed this
    -- ticket under that key, so a reused key never returns another ticket's or another
    -- person's invoices.
    IF jsonb_typeof(v_existing->'invoice_ids') IS DISTINCT FROM 'array'
       OR jsonb_array_length(v_existing->'invoice_ids') = 0
       OR EXISTS (
         SELECT 1
           FROM jsonb_array_elements_text(v_existing->'invoice_ids') AS r(invoice_id)
           LEFT JOIN public.invoices i ON i.id = r.invoice_id::uuid
          WHERE i.id IS NULL
             OR i.blend_ticket_id IS DISTINCT FROM p_blend_ticket_id
             OR i.created_by IS DISTINCT FROM v_actor
       ) THEN
      RAISE EXCEPTION 'IDEMPOTENCY_INTENT_MISMATCH';
    END IF;
    RETURN v_existing;
  END IF;

  SELECT * INTO v_ticket
    FROM blend_tickets
   WHERE id = p_blend_ticket_id
     AND deleted_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Blend ticket not found: %', p_blend_ticket_id; END IF;
  -- (Sol r4) A retry with this key may have committed while this call waited for the ticket lock: replay its receipt
  -- (same intent checks as above) instead of refusing the now-billed ticket.
  v_existing := public.check_idempotency(p_idempotency_key, 'create_invoice_from_blend_ticket');
  IF v_existing IS NOT NULL THEN
    IF jsonb_typeof(v_existing->'invoice_ids') IS DISTINCT FROM 'array'
       OR jsonb_array_length(v_existing->'invoice_ids') = 0
       OR EXISTS (
         SELECT 1
           FROM jsonb_array_elements_text(v_existing->'invoice_ids') AS r(invoice_id)
           LEFT JOIN public.invoices i ON i.id = r.invoice_id::uuid
          WHERE i.id IS NULL
             OR i.blend_ticket_id IS DISTINCT FROM p_blend_ticket_id
             OR i.created_by IS DISTINCT FROM v_actor
       ) THEN
      RAISE EXCEPTION 'IDEMPOTENCY_INTENT_MISMATCH';
    END IF;
    RETURN v_existing;
  END IF;
  -- 20261021070000: hold the ticket's lines too, so a line edited between the $0 approval
  -- check below and the billing loop cannot bill something the approval never covered (the
  -- office policy lets staff update these rows directly).
  PERFORM 1 FROM blend_ticket_products btp WHERE btp.blend_ticket_id = p_blend_ticket_id FOR UPDATE;
  IF v_ticket.review_status IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'Blend ticket must be approved (status: %)', v_ticket.review_status;
  END IF;
  IF v_ticket.payment_status IS DISTINCT FROM 'unbilled' THEN
    RAISE EXCEPTION 'Blend ticket cannot be billed (payment_status: %); only an unbilled ticket can generate an invoice', v_ticket.payment_status;
  END IF;

  -- A linked sales-order path and a direct blend-ticket invoice are mutually
  -- exclusive billing provenance. The ticket row is already locked, and these
  -- checks run before field derivation, invoice numbering, commissions, or writes.
  IF v_ticket.order_link_status = 'linked'
     OR EXISTS (
       SELECT 1 FROM public.blend_ticket_to_order_items
        WHERE blend_ticket_id = p_blend_ticket_id
     ) THEN
    RAISE EXCEPTION 'BLEND_TICKET_LINKED_ORDER_INVOICE_LOCKED';
  END IF;

  -- Do not trust the cached payment flag alone: an active invoice may exist
  -- while payment_status is stale/unbilled. Terminal invoices release the lock.
  IF EXISTS (
    SELECT 1 FROM public.invoices i
     WHERE i.blend_ticket_id = p_blend_ticket_id
       AND i.deleted_at IS NULL
       AND COALESCE(i.status, '') NOT IN ('voided', 'cancelled')
  ) THEN
    RAISE EXCEPTION 'BLEND_TICKET_ACTIVE_INVOICE_EXISTS';
  END IF;

  -- U6 #91a: refuse to bill the blend ticket if its linked job has ALREADY been
  -- invoiced (job.status='invoiced', or job.invoice_id points at a still-active
  -- invoice). The blend ticket and the job invoice bill the SAME application, so
  -- letting both through double-bills the customer. Block, do not warn.
  IF v_ticket.job_id IS NOT NULL THEN
    -- U6 (Codex P1): lock the JOB row first — transfer_job_to_invoice locks this
    -- same row (FOR UPDATE) before ITS blend-ticket guard, so the two paths
    -- serialize on it; without the lock both guards could read pre-commit state
    -- concurrently and both invoices would land (the exact double-bill this
    -- guard exists to stop). Lock order is safe: neither path row-locks
    -- blend_tickets after jobs.
    -- KI-81: the job's quote row before the job row, the order save_quote takes them (quote, then
    -- anything that references the job), so this invoice and a quote save cannot deadlock.
    -- KI-81 (Sol r4): every non-deleted quote of the ticket's growers, the job's quote among them, is locked here in
    -- one pass in id order, before the job; the later own-quote lookups then wait for nothing, so two blend invoices
    -- for the same growers can't deadlock on each other's quotes.
    SELECT j.quote_id INTO v_job_quote_locked FROM jobs j WHERE j.id = v_ticket.job_id;
    PERFORM 1 FROM quotes q
     WHERE q.deleted_at IS NULL
       AND (q.id = v_job_quote_locked
            OR q.customer_id = v_ticket.customer_id
            OR q.customer_id IN (SELECT fbd.customer_id FROM blend_ticket_fields btf
                                   JOIN field_billing_defaults fbd ON fbd.field_id = btf.field_id
                                  WHERE btf.blend_ticket_id = p_blend_ticket_id))
     ORDER BY q.id
       FOR UPDATE OF q;
    PERFORM 1 FROM jobs WHERE id = v_ticket.job_id FOR UPDATE;
    -- (Sol r4) the job may have been relinked to another quote between reading it and locking the job: stop and retry.
    IF (SELECT j.quote_id FROM jobs j WHERE j.id = v_ticket.job_id) IS DISTINCT FROM v_job_quote_locked THEN
      RAISE EXCEPTION 'JOB_QUOTE_CHANGED: this blend ticket''s job changed quotes while the invoice was saving. Create this invoice again.'
        USING ERRCODE = '40001';
    END IF;
    -- Codex R2 P2: test for a LIVE invoice directly (invoices.job_id, non-void/
    -- cancel, not deleted) instead of trusting jobs.status — a job stranded as
    -- 'invoiced' by a PRE-U6 void (dead invoice, status never reverted) must not
    -- block billing the ticket forever.
    IF EXISTS (
      SELECT 1 FROM invoices i
      WHERE i.job_id = v_ticket.job_id
        AND COALESCE(i.status, '') NOT IN ('voided', 'cancelled')
        AND i.deleted_at IS NULL
    ) OR EXISTS (
      -- (Sol r6) a live invoice the job itself points at (jobs.invoice_id), even with no backlink, bills it too.
      SELECT 1 FROM jobs j2
        JOIN invoices i ON i.id = j2.invoice_id
      WHERE j2.id = v_ticket.job_id
        AND COALESCE(i.status, '') NOT IN ('voided', 'cancelled')
        AND i.deleted_at IS NULL
    ) OR EXISTS (
      -- (Sol r3/r4) a blend invoice carries blend_ticket_id, not job_id: another ticket on the same job that is
      -- already invoiced bills the same application. A billed ticket can't move to another job (trigger in this
      -- file), so its job here is the job it billed.
      SELECT 1 FROM invoices i
        JOIN blend_tickets bt ON bt.id = i.blend_ticket_id
      WHERE bt.job_id = v_ticket.job_id
        AND bt.id <> p_blend_ticket_id
        AND COALESCE(i.status, '') NOT IN ('voided', 'cancelled')
        AND i.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'JOB_ALREADY_INVOICED: this blend ticket''s job has already been invoiced; billing the ticket too would double-bill the customer. Void the job invoice first if you meant to re-bill.';
    END IF;
  END IF;

  -- A5 BEGIN: refuse to bill blend lines that can't be priced correctly.
  -- (1) A billable product line with no per-acre rate would silently bill $0.
  SELECT string_agg(DISTINCT COALESCE(btp.product_name, '(unnamed product)'), ', ')
    INTO v_bad_rate
    FROM blend_ticket_products btp
   WHERE btp.blend_ticket_id = p_blend_ticket_id
     AND btp.product_id IS NOT NULL
     AND (btp.rate_per_acre IS NULL OR btp.rate_per_acre <= 0);
  IF v_bad_rate IS NOT NULL THEN
    RAISE EXCEPTION 'BLEND_TICKET_ZERO_RATE: product(s) have no per-acre rate and cannot be billed: %', v_bad_rate;
  END IF;
  -- (2) A billable line whose rate unit cannot convert to the product's inventory
  --     (pricing) unit would mis-bill by the unit ratio (the oz-vs-gal 128x class).
  SELECT string_agg(DISTINCT COALESCE(btp.product_name, '(unnamed product)'), ', ')
    INTO v_bad_unit
    FROM blend_ticket_products btp
    JOIN products p ON p.id = btp.product_id
   WHERE btp.blend_ticket_id = p_blend_ticket_id
     AND btp.product_id IS NOT NULL
     AND field_app_priced_quantity(
           1,
           normalize_rate_unit(COALESCE(NULLIF(btrim(btp.rate_per_acre_unit), ''), p.rate_unit)),
           normalize_rate_unit(COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size)),
           p.product_form
         ) IS NULL;
  IF v_bad_unit IS NOT NULL THEN
    RAISE EXCEPTION 'BLEND_TICKET_UNIT_UNCONVERTIBLE: product(s) have a rate unit that cannot convert to the inventory unit: %', v_bad_unit;
  END IF;
  -- A5 END

  FOR v_btf IN
    SELECT btf.field_id,
           COALESCE(btf.actual_acres, btf.planned_acres, f.total_acres, 0) AS field_acres
      FROM blend_ticket_fields btf
      JOIN fields f ON f.id = btf.field_id
     WHERE btf.blend_ticket_id = p_blend_ticket_id
  LOOP
    v_field_ids := array_append(v_field_ids, v_btf.field_id);
    v_applied_acres_map := v_applied_acres_map || jsonb_build_object(v_btf.field_id::text, v_btf.field_acres);
  END LOOP;

  IF v_field_ids IS NULL OR array_length(v_field_ids, 1) IS NULL THEN
    IF v_ticket.field_id IS NOT NULL THEN
      v_field_ids := ARRAY[v_ticket.field_id];
      SELECT COALESCE(v_ticket.total_acres, f.total_acres, 0) INTO v_field_acres
        FROM fields f WHERE f.id = v_ticket.field_id;
      v_applied_acres_map := jsonb_build_object(v_ticket.field_id::text, v_field_acres);
    ELSE
      RAISE EXCEPTION 'Blend ticket has no fields';
    END IF;
  END IF;

  v_shares    := derive_customer_shares_from_fields(v_field_ids, v_applied_acres_map);
  v_customers := v_shares -> 'customers';
  v_customer_count := jsonb_array_length(v_customers);

  IF v_customer_count = 0 THEN
    RAISE EXCEPTION 'No billing customers derived from blend ticket fields';
  END IF;

  IF v_ticket.application_service_id IS NOT NULL THEN
    SELECT * INTO v_app_service FROM application_services WHERE id = v_ticket.application_service_id;
    v_has_app_service := FOUND
                         AND (v_app_service.id IS NOT NULL)
                         AND COALESCE(v_app_service.is_active, false);
  END IF;

  -- 20261021070000: every line must be a catalog product. A line with no product has no price or
  -- cost to check, so it billed $0 with no approval; refuse it, as the order path
  -- (create_order_from_blend_ticket) already does, before any invoice number or row.
  SELECT count(*) INTO v_unmatched
    FROM blend_ticket_products btp
   WHERE btp.blend_ticket_id = p_blend_ticket_id
     AND btp.product_id IS NULL;
  IF v_unmatched > 0 THEN
    RAISE EXCEPTION 'BLEND_TICKET_PRODUCT_UNMATCHED: % line(s) are not matched to a product; match them before invoicing', v_unmatched;
  END IF;

  v_quote_section_id := NULL;
  -- KI-81: the application date is the ticket's date, else the day its job was sprayed, else that job's planned day, else today (Chicago).
  v_app_date := COALESCE(v_ticket.ticket_date::date,
                         (SELECT ar.application_date FROM application_records ar
                           WHERE ar.source_type = 'job' AND ar.source_id = v_ticket.job_id AND ar.job_applied_record_id IS NULL
                           ORDER BY (ar.sprayed_revision IS NULL), ar.created_at, ar.id LIMIT 1),
                         (SELECT j.job_date FROM jobs j WHERE j.id = v_ticket.job_id)::date,
                         (now() AT TIME ZONE 'America/Chicago')::date);
  IF v_ticket.job_id IS NOT NULL THEN
    SELECT j.quote_section_id INTO v_quote_section_id FROM jobs j WHERE j.id = v_ticket.job_id;
  END IF;
  -- Goal 3 pricing (20261020210000): a job pointed at another customer's quote, at a deleted
  -- quote, or at a section of a quote other than the job's own quote, supplies no quoted price (and
  -- no choices); the lines bill their tier prices instead.
  IF v_quote_section_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM quote_sections qs JOIN quotes q ON q.id = qs.quote_id
        WHERE qs.id = v_quote_section_id
          AND q.customer_id = v_ticket.customer_id
          AND q.deleted_at IS NULL
          AND q.id = (SELECT j.quote_id FROM jobs j WHERE j.id = v_ticket.job_id)
          -- KI-81 (Mason, 2026-11-18 "Yes, same rules"): as the field-app paths, the quote must have been
          -- sent (a version exists; not a draft, declined or cancelled quote), written on or before the
          -- application date, and the job's section is Firm (_quote_section_sets_price; Mason, 2026-12-30). Checked after the quote row lock above.
          AND q.status IN ('sent', 'revised', 'accepted', 'expired', 'closed_by_application', 'closed_short')
          AND EXISTS (SELECT 1 FROM quote_versions v WHERE v.quote_id = q.id)
          AND (q.created_at AT TIME ZONE 'America/Chicago')::date <= v_app_date
          AND public._quote_section_sets_price(qs, v_app_date)) THEN
    v_quote_section_id := NULL;
  END IF;
  -- KI-81 (Taha's re-review, 2026-11-18): the job's quote prices only its owner's per-unit share. When the
  -- owner has none on this ticket, or the quote has no usable price for any product on it (Luna r12), the quote
  -- prices nothing, so it is not held to the sent-price lock (its row lock above stays): an invoice is never
  -- refused because a quote that prices none of it needs a resend.
  IF v_quote_section_id IS NOT NULL AND (NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(v_shares -> 'rows') AS r(value)
        WHERE (r.value->>'price_override_cents') IS NULL
          AND (r.value->>'customer_id')::uuid = v_ticket.customer_id
          AND (r.value->>'share_acres')::numeric > 0)
     OR NOT EXISTS (
       SELECT 1 FROM quote_items qi
         JOIN blend_ticket_products btp ON btp.product_id = qi.product_id
        WHERE qi.section_id = v_quote_section_id
          AND btp.blend_ticket_id = p_blend_ticket_id
          AND COALESCE(btp.rate_per_acre, 0) > 0
          AND qi.price_per_unit >= 0 AND qi.price_per_unit < 'Infinity'::numeric
          AND qi.price_per_unit = ROUND(qi.price_per_unit, 2))) THEN
    v_quote_section_id := NULL;
  END IF;
  -- 20261021070000: hold the quote prices still until this invoice commits, so the $0 check
  -- below and the billing loop read the same prices (an approval covers only what it showed).
  -- KI-81 (Mason, 2026-11-17): the job's quote row first (save_quote's lock order), then the
  -- sent-price lock: every price on it must be one the customer was sent, or a change save_quote
  -- recorded since the send, before any price is read or an invoice number drawn.
  IF v_quote_section_id IS NOT NULL THEN
    PERFORM 1 FROM quotes q
     WHERE q.id = (SELECT qs.quote_id FROM quote_sections qs WHERE qs.id = v_quote_section_id)
       FOR UPDATE OF q;
    BEGIN
      PERFORM public._assert_quote_prices_as_sent(
        (SELECT qs.quote_id FROM quote_sections qs WHERE qs.id = v_quote_section_id));
    EXCEPTION WHEN raise_exception THEN
      -- The same words as for a grower's own quote below: whose quote it is, and no rewind.
      GET STACKED DIAGNOSTICS v_own_msg = MESSAGE_TEXT;
      IF v_own_msg NOT LIKE 'QUOTE_RESEND_REQUIRED:%' THEN RAISE; END IF;
      RAISE EXCEPTION '% Fix or resend the quote for %, then create this invoice again. If it can''t be changed any more, ask an admin.', regexp_replace(v_own_msg, ' Send the quote to the customer again.*$', ''),
        COALESCE((SELECT c.farm_name FROM quote_sections qs JOIN quotes q ON q.id = qs.quote_id JOIN customers c ON c.id = q.customer_id WHERE qs.id = v_quote_section_id), 'that grower')
        USING ERRCODE = 'P0001';
    END;
    PERFORM 1 FROM quote_sections WHERE id = v_quote_section_id FOR UPDATE;
    PERFORM 1 FROM quote_items WHERE section_id = v_quote_section_id FOR SHARE;
  END IF;
  -- 20261021070000: hold the ticket's product costs still too (FOR SHARE, as the below-cost line
  -- trigger takes them; in id order), so the cost an approval was bound to is the cost billed.
  PERFORM 1 FROM products p
   WHERE p.id IN (SELECT btp.product_id FROM blend_ticket_products btp
                   WHERE btp.blend_ticket_id = p_blend_ticket_id AND btp.product_id IS NOT NULL)
   ORDER BY p.id
     FOR SHARE OF p;

  -- KI-81 (Mason, 2026-11-18, "Yes, use B's quote" and "Yes, price the owner from their own quote"): a grower who does not own the job's
  -- quote, and the owner for a product the job's quote does not price, is priced from their OWN quote, as the
  -- field-application invoices are (_field_app_sent_quote_price_cents: a quote sent
  -- to that grower for a ticket field where they have a per-unit share, written on or before the application date, not expired
  -- by it, its prices as sent, one price), else their list price. Worked out here, before any price check
  -- or invoice number, for each such grower with a per-unit share and each product with a rate; the checks
  -- and the billing loop below read this map. The helper holds those quotes FOR SHARE until commit.
  FOR v_own_row IN
    SELECT DISTINCT (r.value->>'customer_id')::uuid AS customer_id, btp.product_id
      FROM jsonb_array_elements(v_shares -> 'rows') AS r(value)
     CROSS JOIN blend_ticket_products btp
     WHERE btp.blend_ticket_id = p_blend_ticket_id
       AND btp.product_id IS NOT NULL
       AND COALESCE(btp.rate_per_acre, 0) > 0
       AND (r.value->>'price_override_cents') IS NULL
       AND (r.value->>'share_acres')::numeric > 0
       AND ((r.value->>'customer_id')::uuid IS DISTINCT FROM v_ticket.customer_id
            -- the owner only where the job's quote gives no usable price (a valid pick needs one too)
            OR v_quote_section_id IS NULL
            OR NOT EXISTS (SELECT 1 FROM quote_items qi
                            WHERE qi.section_id = v_quote_section_id
                              AND qi.product_id = btp.product_id
                              AND qi.price_per_unit >= 0 AND qi.price_per_unit < 'Infinity'::numeric
                              AND qi.price_per_unit = ROUND(qi.price_per_unit, 2)))
     ORDER BY 1, 2
  LOOP
    BEGIN
      v_own_cents := public._field_app_sent_quote_price_cents(
        v_own_row.product_id,
        -- only the fields where this grower has a per-unit share, as the split save passes each member's fields
        ARRAY(SELECT DISTINCT (r.value->>'field_id')::uuid
                FROM jsonb_array_elements(v_shares -> 'rows') AS r(value)
               WHERE (r.value->>'customer_id')::uuid = v_own_row.customer_id
                 AND (r.value->>'price_override_cents') IS NULL
                 AND (r.value->>'share_acres')::numeric > 0
               ORDER BY 1),
        ARRAY[v_own_row.customer_id], v_app_date);
    EXCEPTION WHEN raise_exception THEN
      -- A blend ticket has no per-grower typed price, so the grower's quote is fixed or resent instead.
      GET STACKED DIAGNOSTICS v_own_msg = MESSAGE_TEXT;
      IF v_own_msg LIKE 'QUOTE_RESEND_REQUIRED:%' OR v_own_msg LIKE 'FIELD_APP_QUOTE_PRICE_CONFLICT:%' THEN
        -- Taha's re-review: name the grower, so the office knows whose quote to fix.
        RAISE EXCEPTION '%', regexp_replace(v_own_msg,
          ' Fix or resend the quote for .*$', '')
          || ' Fix or resend the quote for '
          || COALESCE((SELECT c.farm_name FROM customers c WHERE c.id = v_own_row.customer_id), 'that grower')
          || ', then create this invoice again. If it can''t be changed any more, ask an admin.' USING ERRCODE = 'P0001';
      END IF;
      RAISE;
    END;
    IF v_own_cents IS NOT NULL THEN
      v_own_prices := v_own_prices || jsonb_build_object(v_own_row.customer_id::text || '|' || v_own_row.product_id::text, v_own_cents);
    END IF;
  END LOOP;

  -- Goal 3 pricing (20261020210000), both before any invoice number or row:
  -- (1) The job's quote lists a product more than once at different prices. Taking one at
  --     random breaks "sent quotes keep their prices", so stop and hand the screen the choices;
  --     staff pick one with set_blend_ticket_product_quote_price, which stores it on the line.
  --     A stored pick counts only while it still matches a usable price on THIS job's quote for
  --     the line's CURRENT product and the ticket's customer (_blend_quote_pick_valid_20261020),
  --     so editing the product or the job asks again. Only usable quote prices count (finite,
  --     zero or above, whole cents), each price offered once, and only when some billed share is
  --     priced per unit (a line billed wholly inside grower-share overrides never uses it).
  IF v_quote_section_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_shares -> 'rows') AS r(value)
                  WHERE (r.value->>'price_override_cents') IS NULL
                    AND (r.value->>'customer_id')::uuid = v_ticket.customer_id  -- KI-81: own quote only
                    AND (r.value->>'share_acres')::numeric > 0) THEN
    SELECT jsonb_agg(jsonb_build_object(
             'blend_ticket_product_id', btp.id,
             'product_id', btp.product_id,
             'product_name', btp.product_name,
             'options', (
               SELECT jsonb_agg(jsonb_build_object(
                        'quote_item_id', o.id,
                        'price_cents', o.price_cents)
                      ORDER BY o.sort_order, o.id)
                 FROM (SELECT DISTINCT ON (ROUND(qi.price_per_unit * 100))
                              qi.id, qi.sort_order, ROUND(qi.price_per_unit * 100)::bigint AS price_cents
                         FROM quote_items qi
                        WHERE qi.section_id = v_quote_section_id
                          AND qi.product_id = btp.product_id
                          AND qi.price_per_unit >= 0 AND qi.price_per_unit < 'Infinity'::numeric AND qi.price_per_unit = ROUND(qi.price_per_unit, 2)
                        ORDER BY ROUND(qi.price_per_unit * 100), qi.sort_order, qi.id) o))
           ORDER BY btp.sequence_order, btp.id)
      INTO v_price_choices
      FROM blend_ticket_products btp
     WHERE btp.blend_ticket_id = p_blend_ticket_id
       AND btp.product_id IS NOT NULL
       AND NOT public._blend_quote_pick_valid_20261020(
             v_quote_section_id, v_ticket.customer_id, btp.product_id, btp.unit_price_cents)
       AND (SELECT count(DISTINCT ROUND(qi.price_per_unit * 100))
              FROM quote_items qi
             WHERE qi.section_id = v_quote_section_id
               AND qi.product_id = btp.product_id
               AND qi.price_per_unit >= 0 AND qi.price_per_unit < 'Infinity'::numeric AND qi.price_per_unit = ROUND(qi.price_per_unit, 2)) > 1;
    IF v_price_choices IS NOT NULL THEN
      RAISE EXCEPTION 'BLEND_TICKET_QUOTE_PRICE_CHOICE_REQUIRED: the quote lists a product more than once at different prices; pick the price to bill'
        USING DETAIL = jsonb_build_object('products', v_price_choices)::text;
    END IF;
  END IF;
  -- KI-81 unit (Sol on #1990; Taha 2026-11-19, "stop and ask"): the job's quote prices the owner only while its
  -- line is in the product's stock unit (live and as sent). A line in another unit stops the invoice before any
  -- number is drawn; a blend ticket has no typed price, so the quote is fixed or resent. It runs after the product
  -- rows are held FOR SHARE (above) and after the price choice, so where the quote lists a product more than once,
  -- staff can pick the line in the right unit: a valid stored pick carried by a matching-unit line clears that
  -- product (Luna r1). KI-81 field (Sol r50, 20270129140000:160): a line moved to another field since the version
  -- the grower was sent stops the same way; a valid pick clears a ticket line only on an unmoved, matching-unit line.
  IF v_quote_section_id IS NOT NULL THEN
    SELECT CASE WHEN public._quote_item_sent_field_20270129(qi.quote_id, qi.id) IS DISTINCT FROM (SELECT s1.field_id::text FROM quote_sections s1 WHERE s1.id = qi.section_id)
                THEN format('%s was moved to another field after the quote was sent, so that quote price can''t be billed.',
                            COALESCE(p.product_name, 'A product'))
                WHEN public._quote_line_other_unit(qi.quote_id, qi.id, qi.product_id, qi.price_per_unit, qi.price_unit) IS NOT NULL
                THEN format('%s is on a quote with two units, per %s and per %s, so that quote price can''t be billed.',
                            COALESCE(p.product_name, 'A product'), COALESCE(NULLIF(btrim(qi.unit_size), ''), 'an unrecorded unit'), public._quote_line_other_unit(qi.quote_id, qi.id, qi.product_id, qi.price_per_unit, qi.price_unit))
                ELSE format('%s is quoted per %s but is now stocked per %s, so that quote price can''t be billed.',
                  COALESCE(p.product_name, 'A product'),
                  COALESCE(NULLIF(CASE WHEN COALESCE(btrim(qi.unit_size, ' ' || chr(9) || chr(10) || chr(13) || chr(160)), '') <> '' AND public._unit_matches_stock_unit(COALESCE(btrim(qi.unit_size, ' ' || chr(9) || chr(10) || chr(13) || chr(160)), ''), COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size))
                     THEN COALESCE(btrim(public._quote_item_sent_unit_20270128(qi.quote_id, qi.id), ' ' || chr(9) || chr(10) || chr(13) || chr(160)), '') ELSE COALESCE(btrim(qi.unit_size, ' ' || chr(9) || chr(10) || chr(13) || chr(160)), '') END, ''), 'an unrecorded unit'),
                  COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size)) END
      INTO v_unit_msg
      FROM blend_ticket_products btp
      JOIN quote_items qi ON qi.section_id = v_quote_section_id AND qi.product_id = btp.product_id
      JOIN products p ON p.id = qi.product_id
     WHERE btp.blend_ticket_id = p_blend_ticket_id
       AND COALESCE(btp.rate_per_acre, 0) > 0
       AND qi.price_per_unit >= 0 AND qi.price_per_unit < 'Infinity'::numeric
       AND qi.price_per_unit = ROUND(qi.price_per_unit, 2)
       AND (COALESCE(btrim(qi.unit_size, ' ' || chr(9) || chr(10) || chr(13) || chr(160)), '') = ''
          OR COALESCE(btrim(public._quote_item_sent_unit_20270128(qi.quote_id, qi.id), ' ' || chr(9) || chr(10) || chr(13) || chr(160)), '') = ''
          OR NOT public._unit_matches_stock_unit(COALESCE(btrim(qi.unit_size, ' ' || chr(9) || chr(10) || chr(13) || chr(160)), ''), COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size))
          OR NOT public._unit_matches_stock_unit(COALESCE(btrim(public._quote_item_sent_unit_20270128(qi.quote_id, qi.id), ' ' || chr(9) || chr(10) || chr(13) || chr(160)), ''), COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size))
          OR public._quote_line_other_unit(qi.quote_id, qi.id, qi.product_id, qi.price_per_unit, qi.price_unit) IS NOT NULL
          OR public._quote_item_sent_field_20270129(qi.quote_id, qi.id) IS DISTINCT FROM (SELECT s1.field_id::text FROM quote_sections s1 WHERE s1.id = qi.section_id))
       -- Per ticket line (Luna/Sol r2): a line whose valid stored pick is a usable quote price on a matching-unit
       -- line bills that pick; every other line could bill this quote line's price, so it stops.
       AND NOT (public._blend_quote_pick_valid_20261020(
                  v_quote_section_id, v_ticket.customer_id, btp.product_id, btp.unit_price_cents)
                AND EXISTS (SELECT 1 FROM quote_items q2
                             WHERE q2.section_id = v_quote_section_id
                               AND q2.product_id = btp.product_id
                               AND q2.price_per_unit >= 0 AND q2.price_per_unit < 'Infinity'::numeric
                               AND q2.price_per_unit = ROUND(q2.price_per_unit, 2)
                               AND ROUND(q2.price_per_unit * 100)::bigint = btp.unit_price_cents
                               AND COALESCE(btrim(q2.unit_size, ' ' || chr(9) || chr(10) || chr(13) || chr(160)), '') <> ''
                               AND COALESCE(btrim(public._quote_item_sent_unit_20270128(q2.quote_id, q2.id), ' ' || chr(9) || chr(10) || chr(13) || chr(160)), '') <> ''
                               AND public._unit_matches_stock_unit(btrim(q2.unit_size, ' ' || chr(9) || chr(10) || chr(13) || chr(160)), COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size))
                               AND public._unit_matches_stock_unit(
                                     btrim(public._quote_item_sent_unit_20270128(q2.quote_id, q2.id), ' ' || chr(9) || chr(10) || chr(13) || chr(160)), COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size))
                               AND public._quote_line_other_unit(q2.quote_id, q2.id, q2.product_id, q2.price_per_unit, q2.price_unit) IS NULL
                               AND public._quote_item_sent_field_20270129(q2.quote_id, q2.id) IS NOT DISTINCT FROM (SELECT s2.field_id::text FROM quote_sections s2 WHERE s2.id = q2.section_id)))
     ORDER BY btp.sequence_order, btp.id, qi.id
     LIMIT 1;
    -- KI-81 field (Sol r2 on this fix): a line the job's quote listed on the job section's field in the version the grower
    -- was sent, for a product on this ticket, that is no longer there with that product (moved, removed or swapped with
    -- no resend) stops too, so the ticket can't bill the remaining line's price without staff resolving the moved one.
    IF v_unit_msg IS NULL THEN
      SELECT format('%s was quoted for this field, but that quote line was moved or removed after the quote was sent, so its price can''t be billed.',
                    COALESCE(it.value->>'product_name', 'A product'))
        INTO v_unit_msg
        FROM (SELECT qs5.quote_id, qs5.field_id FROM quote_sections qs5 WHERE qs5.id = v_quote_section_id) js
        CROSS JOIN LATERAL (SELECT v.snapshot_data FROM quote_versions v
                             WHERE v.quote_id = js.quote_id ORDER BY v.version_number DESC LIMIT 1) sv
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(sv.snapshot_data->'sections') = 'array'
                                                     THEN sv.snapshot_data->'sections' ELSE '[]'::jsonb END) s(value)
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.value->'items') = 'array'
                                                     THEN s.value->'items' ELSE '[]'::jsonb END) it(value)
       WHERE NULLIF(btrim(s.value->>'field_id'), '') IS NOT DISTINCT FROM js.field_id::text AND public._sent_quote_sets_price(js.quote_id, v_app_date)
         AND COALESCE(it.value->>'price_per_unit', '') ~ '^[0-9]+([.][0-9]+)?$'
         AND it.value->>'product_id' IN (SELECT btp.product_id::text FROM blend_ticket_products btp
                                          WHERE btp.blend_ticket_id = p_blend_ticket_id AND COALESCE(btp.rate_per_acre, 0) > 0)
         AND NOT EXISTS (SELECT 1 FROM quote_items qi6
                           JOIN quote_sections qs6 ON qs6.id = qi6.section_id AND qs6.quote_id = qi6.quote_id
                          WHERE qi6.quote_id = js.quote_id
                            AND qi6.id::text = it.value->>'quote_item_id'
                            AND qi6.product_id::text = it.value->>'product_id'
                            AND qi6.price_per_unit >= 0
                            AND qs6.field_id IS NOT DISTINCT FROM js.field_id)
       LIMIT 1;
    END IF;
    -- KI-81 field (Luna/Sol r1 on this fix): a job's quote section that names a field (one that names none is for all of them) prices the owner's per-unit
    -- share only on that field. A ticket billing the owner per unit on another field stops instead of carrying it over.
    IF v_unit_msg IS NULL AND EXISTS (
         SELECT 1 FROM jsonb_array_elements(v_shares -> 'rows') AS r(value)
          WHERE (r.value->>'price_override_cents') IS NULL
            AND (r.value->>'customer_id')::uuid = v_ticket.customer_id
            AND (r.value->>'share_acres')::numeric > 0
            AND (r.value->>'field_id') <> (SELECT qs4.field_id::text FROM quote_sections qs4 WHERE qs4.id = v_quote_section_id)) THEN
      v_unit_msg := 'The job''s quote is for a different field than some of this ticket''s fields, so its price can''t be billed for them.';
    END IF;
    IF v_unit_msg IS NOT NULL THEN
      RAISE EXCEPTION 'QUOTE_RESEND_REQUIRED: % Fix or resend the quote for %, then create this invoice again. If it can''t be changed any more, ask an admin.', v_unit_msg,
        COALESCE((SELECT c.farm_name FROM customers c WHERE c.id = v_ticket.customer_id), 'that grower')
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  -- (2) A product billed at its tier price (no valid pick, no usable quote price) for a
  --     customer with a priced share uses that customer's tier price when it is above zero,
  --     otherwise the tier-1 price; a product with neither is refused instead of billed at $0.
  SELECT string_agg(DISTINCT COALESCE(btp.full_product_name, btp.product_name), ', ')
    INTO v_unpriced
    FROM (SELECT b.*, p.product_name AS full_product_name, p.tier1_price, p.tier2_price, p.tier3_price
            FROM blend_ticket_products b
            JOIN products p ON p.id = b.product_id
           WHERE b.blend_ticket_id = p_blend_ticket_id) btp
    CROSS JOIN LATERAL (
      SELECT DISTINCT COALESCE((c.value->>'tier')::int, 1) AS tier, (c.value->>'customer_id')::uuid AS customer_id
        FROM jsonb_array_elements(v_customers) AS c(value)
       WHERE EXISTS (
         SELECT 1 FROM jsonb_array_elements(v_shares -> 'rows') AS r(value)
          WHERE (r.value->>'customer_id')::uuid = (c.value->>'customer_id')::uuid
            AND (r.value->>'price_override_cents') IS NULL
            AND (r.value->>'share_acres')::numeric > 0)
    ) cust
   -- KI-81 (CodeRabbit): a valid pick prices only the job quote's own grower; every other grower still needs a
   -- price here, so a missing one refuses before any invoice number is drawn.
   WHERE NOT (cust.customer_id = v_ticket.customer_id
              AND public._blend_quote_pick_valid_20261020(
                    v_quote_section_id, v_ticket.customer_id, btp.product_id, btp.unit_price_cents))
     AND NOT EXISTS (
           SELECT 1 FROM quote_items qi
            WHERE v_quote_section_id IS NOT NULL
              AND cust.customer_id = v_ticket.customer_id  -- KI-81: another grower pays the list price
              AND qi.section_id = v_quote_section_id
              AND qi.product_id = btp.product_id
              AND qi.price_per_unit >= 0 AND qi.price_per_unit < 'Infinity'::numeric AND qi.price_per_unit = ROUND(qi.price_per_unit, 2))
     AND NOT (v_own_prices ? (cust.customer_id::text || '|' || btp.product_id::text))  -- KI-81: own quote
     AND public._blend_tier_price_cents_20261020(cust.tier, btp.tier1_price, btp.tier2_price, btp.tier3_price) IS NULL;
  IF v_unpriced IS NOT NULL THEN
    RAISE EXCEPTION 'BLEND_TICKET_PRICE_MISSING: product(s) have no price on the price list: %', v_unpriced;
  END IF;
  -- (3) A product the job's quote lists at $0 bills at $0 (Mason, 2026-10-20: "$0 of $0 but
  --     flag it in system and alert before save"). A $0 line is below cost, so it goes through
  --     the below-cost wall: only an admin, with a written reason (p_below_cost_reason), and the
  --     line trigger records each approval in below_cost_approvals. This asks first, with the same
  --     error shape the trigger uses, so the screen shows its approval window before any invoice
  --     number is drawn. It finds the price exactly as the line pricing below does (a valid pick,
  --     else the first usable quote line), for a line some priced share will bill per unit.
  --     The detail names the first $0 line in the trigger's fields and lists EVERY $0 line in
  --     zero_lines (Mason, 2026-10-20: "list every $0 line"), so the approval window shows
  --     every line the one reason approves.
  --     (20261021070000) A product line billed inside a grower-share override goes on the
  --     invoice at $0 ("included in grower share": the per-acre override carries the price), so it
  --     is below cost too and takes the same approval. Before, it reached the line trigger with no
  --     approval context and was refused, so such a ticket could not be invoiced at all.
  --     The approval also names the exact lines it covers (p_approved_zero_lines: each line and
  --     product as the screen showed them). If the $0 lines changed in between (a re-pick, an
  --     edited line), nothing is invoiced and the screen asks again.
  SELECT jsonb_agg(jsonb_build_object(
           'line_id', z.id,
           'product_id', z.product_id,
           'product_name', z.product_name,
           'cost_cents', z.cost_cents,
           'kind', CASE WHEN z.quoted_zero AND z.in_grower_share THEN 'quoted_zero_and_grower_share'
                        WHEN z.quoted_zero THEN 'quoted_zero' ELSE 'grower_share' END,
           -- What sets this line's billed quantity and the grower-share charge: its rate and rate
           -- unit, the product's units and form (the quantity conversion), and every field's acres
           -- and per-acre price. The approval must send it back unchanged.
           'basis', md5(format('%L|%L|%L|%L|%L|%L|%L|%L', z.rate_per_acre, z.rate_per_acre_unit,
                      z.p_rate_unit, z.p_inventory_unit, z.p_unit_size, z.p_product_form,
                      (SELECT string_agg(r.value::text, ',' ORDER BY r.value::text)
                         FROM jsonb_array_elements(v_shares -> 'rows') AS r(value)),
                      -- (Sol r4) which growers get this product at $0, so an approval can't carry over to another grower
                      (SELECT string_agg(w.x, ',' ORDER BY w.x)
                         FROM (SELECT v_ticket.customer_id::text AS x WHERE z.price_cents = 0
                               UNION
                               SELECT split_part(e.key, '|', 1) FROM jsonb_each_text(v_own_prices) e
                                WHERE e.value = '0' AND split_part(e.key, '|', 2) = z.product_id::text) w))))
         ORDER BY z.sequence_order, z.id)
    INTO v_zero_lines
    FROM (SELECT y.*,
                 COALESCE(y.price_cents = 0
                          AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_shares -> 'rows') AS r(value)
                                       WHERE (r.value->>'price_override_cents') IS NULL
                                         AND (r.value->>'customer_id')::uuid = v_ticket.customer_id  -- KI-81
                                         AND (r.value->>'share_acres')::numeric > 0), false)
                 -- KI-81: a grower's own quote (worked out above) lists it at $0
                 OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_shares -> 'rows') AS r(value)
                             WHERE (r.value->>'price_override_cents') IS NULL
                               AND (r.value->>'share_acres')::numeric > 0
                               AND (v_own_prices ->> (((r.value->>'customer_id')::uuid)::text || '|' || y.product_id::text))::bigint = 0) AS quoted_zero,
                 EXISTS (SELECT 1 FROM jsonb_array_elements(v_shares -> 'rows') AS r(value)
                          WHERE (r.value->>'price_override_cents') IS NOT NULL
                            AND (r.value->>'share_acres')::numeric > 0) AS in_grower_share
            FROM (SELECT btp.id, btp.product_id, btp.sequence_order, btp.rate_per_acre, btp.rate_per_acre_unit,
                         p.rate_unit AS p_rate_unit, p.inventory_unit AS p_inventory_unit,
                         p.unit_size AS p_unit_size, p.product_form AS p_product_form,
                         COALESCE(p.product_name, btp.product_name) AS product_name,
                         ROUND(p.current_cost * 100)::bigint AS cost_cents,
                         CASE WHEN v_quote_section_id IS NULL THEN NULL
                              WHEN public._blend_quote_pick_valid_20261020(
                                     v_quote_section_id, v_ticket.customer_id, btp.product_id, btp.unit_price_cents)
                              THEN btp.unit_price_cents
                              ELSE (SELECT ROUND(qi.price_per_unit * 100)::bigint
                                      FROM quote_items qi
                                     WHERE qi.section_id = v_quote_section_id
                                       AND qi.product_id = btp.product_id
                                       AND qi.price_per_unit >= 0 AND qi.price_per_unit < 'Infinity'::numeric AND qi.price_per_unit = ROUND(qi.price_per_unit, 2)
                                     ORDER BY qi.id LIMIT 1)
                         END AS price_cents
                    FROM blend_ticket_products btp
                    JOIN products p ON p.id = btp.product_id
                   WHERE btp.blend_ticket_id = p_blend_ticket_id
                     AND COALESCE(btp.rate_per_acre, 0) > 0
                     AND p.current_cost > 0 AND p.current_cost < 'Infinity'::numeric) y) z
   WHERE z.quoted_zero OR z.in_grower_share;
  IF v_zero_lines IS NOT NULL THEN
    v_zero_line := jsonb_build_object(
      'operation', 'create_invoice_from_blend_ticket',
      'entity_type', 'blend_ticket',
      'entity_id', p_blend_ticket_id,
      'line_id', v_zero_lines -> 0 -> 'line_id',
      'product_id', v_zero_lines -> 0 -> 'product_id',
      'product_name', v_zero_lines -> 0 -> 'product_name',
      'unit_price_cents', 0,
      'locked_unit_cost_cents', v_zero_lines -> 0 -> 'cost_cents',
      'zero_lines', v_zero_lines);
    IF NOT public.is_admin() THEN
      -- Cost is admin-only (Mason, 2026-10-15): a non-admin's detail never carries it.
      RAISE EXCEPTION USING ERRCODE = 'P0001',
        MESSAGE = 'BELOW_COST_ADMIN_REQUIRED:' || jsonb_set(v_zero_line - 'locked_unit_cost_cents', '{zero_lines}',
          (SELECT jsonb_agg(e.value - 'cost_cents' ORDER BY e.ord)
             FROM jsonb_array_elements(v_zero_lines) WITH ORDINALITY AS e(value, ord)))::text;
    END IF;
    IF v_reason_body IS NULL THEN  -- #2743: a marker alone is no reason
      RAISE EXCEPTION USING ERRCODE = 'P0001',
        MESSAGE = 'BELOW_COST_REASON_REQUIRED:' || v_zero_line::text;
    END IF;
    IF jsonb_typeof(p_approved_zero_lines) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001',
        MESSAGE = 'BELOW_COST_APPROVAL_STALE:' || v_zero_line::text;
    END IF;
    -- Each approved line is bound to what the window showed for it: line, product, why it is $0
    -- (kind) and its cost; a change to any of them asks again.
    IF ARRAY(SELECT DISTINCT lower(e.value->>'line_id') || ':' || lower(e.value->>'product_id') || ':' || COALESCE(e.value->>'kind', '') || ':' || COALESCE(e.value->>'cost_cents', '') || ':' || COALESCE(e.value->>'basis', '')
               FROM jsonb_array_elements(p_approved_zero_lines) AS e(value) ORDER BY 1)
       IS DISTINCT FROM ARRAY(SELECT DISTINCT lower(e.value->>'line_id') || ':' || lower(e.value->>'product_id') || ':' || COALESCE(e.value->>'kind', '') || ':' || COALESCE(e.value->>'cost_cents', '') || ':' || COALESCE(e.value->>'basis', '')
               FROM jsonb_array_elements(v_zero_lines) AS e(value) ORDER BY 1) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001',
        MESSAGE = 'BELOW_COST_APPROVAL_STALE:' || v_zero_line::text;
    END IF;
  ELSIF (p_approved_zero_lines IS NOT NULL AND p_approved_zero_lines IS DISTINCT FROM '[]'::jsonb)
        OR (NULLIF(btrim(COALESCE(p_below_cost_reason, ''), E' \t\r\n'), '') IS NOT NULL AND NOT v_reason_marked) THEN
    -- A $0 approval (a $0 line list, or a reason without the list window's [shown:] marker) arrived but no line is $0
    -- any more (a price changed in between): bill nothing the window did not show; the screen asks again. #2743: a
    -- marked reason with no list (or []) is the list window's approval of the other below-cost lines; the line trigger
    -- checks it against what that window showed. No cost in this detail.
    RAISE EXCEPTION USING ERRCODE = 'P0001',
      MESSAGE = 'BELOW_COST_APPROVAL_STALE:' || jsonb_build_object(
        'operation', 'create_invoice_from_blend_ticket',
        'entity_type', 'blend_ticket',
        'entity_id', p_blend_ticket_id,
        'zero_lines', '[]'::jsonb)::text;
  END IF;

  -- 20261022020000: each line stores its quantity rounded to 4 places (below). A positive
  -- quantity below 0.00005 would store as 0 and bill a 0-quantity, $0 line while the ticket is
  -- marked billed, so refuse it here, before any invoice number is drawn (a drawn number is never
  -- given back) and the office corrects the rate or acres. The quantity is worked out as the
  -- billing loop below does: per customer, rate x share acres, split by grower-share override,
  -- converted to the pricing unit.
  SELECT COALESCE(p.product_name, btp.product_name) AS product_name, btp.id
    INTO v_zero_qty_line
    FROM blend_ticket_products btp
    LEFT JOIN products p ON p.id = btp.product_id
   CROSS JOIN (SELECT DISTINCT (c.value->>'customer_id')::uuid AS customer_id
                 FROM jsonb_array_elements(v_customers) AS c(value)) cust
   CROSS JOIN LATERAL (
     SELECT COALESCE(SUM(COALESCE(btp.rate_per_acre, 0) * (r.value->>'share_acres')::numeric)
                       FILTER (WHERE (r.value->>'price_override_cents') IS NOT NULL), 0) AS qty_a,
            COALESCE(SUM(COALESCE(btp.rate_per_acre, 0) * (r.value->>'share_acres')::numeric)
                       FILTER (WHERE (r.value->>'price_override_cents') IS NULL), 0) AS qty_b
       FROM jsonb_array_elements(v_shares -> 'rows') AS r(value)
      WHERE (r.value->>'customer_id')::uuid = cust.customer_id) q
   CROSS JOIN LATERAL (
     SELECT normalize_rate_unit(COALESCE(NULLIF(btrim(btp.rate_per_acre_unit), ''), p.rate_unit)) AS rate_unit,
            normalize_rate_unit(COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size)) AS inv_unit) u
   WHERE btp.blend_ticket_id = p_blend_ticket_id
     AND ((q.qty_a > 0 AND COALESCE(ROUND(CASE WHEN btp.product_id IS NOT NULL
                                THEN field_app_priced_quantity(q.qty_a, u.rate_unit, u.inv_unit, p.product_form)
                                ELSE q.qty_a END, 4), 0) <= 0)
       OR (q.qty_b > 0 AND COALESCE(ROUND(CASE WHEN btp.product_id IS NOT NULL
                                THEN field_app_priced_quantity(q.qty_b, u.rate_unit, u.inv_unit, p.product_form)
                                ELSE q.qty_b END, 4), 0) <= 0))
   ORDER BY btp.sequence_order, btp.id
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'BLEND_INVOICE_QUANTITY_ROUNDS_TO_ZERO: % (blend ticket line %) bills less than 0.0001 per line; correct the rate or acres', v_zero_qty_line.product_name, v_zero_qty_line.id USING ERRCODE = '22023';
  END IF;

  IF v_customer_count > 1 THEN
    v_invoice_group_id := gen_random_uuid();
  ELSE
    v_invoice_group_id := NULL;
  END IF;

  FOR v_customer IN SELECT * FROM jsonb_array_elements(v_customers)
  LOOP
    v_customer_id   := (v_customer->>'customer_id')::uuid;
    v_customer_name := v_customer->>'customer_name';
    v_customer_tier := COALESCE((v_customer->>'tier')::int, 1);
    v_is_primary    := COALESCE((v_customer->>'is_primary')::boolean, false);
    v_has_override  := COALESCE((v_customer->>'has_override')::boolean, false);

    v_invoice_total := 0;
    v_invoice_cost  := 0;
    v_invoice_number := next_invoice_number();

    INSERT INTO invoices (
      blend_ticket_id, customer_id, invoice_type, status, season,
      invoice_number, salesman_id, created_by,
      total_amount_cents, total_cost_cents,
      invoice_date, invoice_group_id, application_service_id
    ) VALUES (
      p_blend_ticket_id, v_customer_id, 'field_application', 'draft',
      COALESCE(v_ticket.season, public.compute_season((now() AT TIME ZONE 'America/Chicago')::date)),
      v_invoice_number, v_ticket.salesman_id, p_created_by,
      0, 0,
      (now() AT TIME ZONE 'America/Chicago')::date, v_invoice_group_id, v_ticket.application_service_id
    ) RETURNING id INTO v_invoice_id;

    v_invoice_ids := array_append(v_invoice_ids, v_invoice_id);

    FOR v_share_row IN
      SELECT * FROM jsonb_array_elements(v_shares -> 'rows') AS value
      WHERE (value ->> 'customer_id')::uuid = v_customer_id
        AND (value ->> 'price_override_cents') IS NOT NULL
    LOOP
      v_share_acres        := (v_share_row->>'share_acres')::numeric;
      v_field_override     := (v_share_row->>'price_override_cents')::bigint;
      v_field_pricing_note := v_share_row->>'pricing_note';
      v_grower_share_amount := safe_cents_qty(v_field_override, v_share_acres);

      INSERT INTO invoice_items (
        invoice_id, description, quantity, unit_size,
        unit_price_cents, extended_cents, cost_cents,
        sort_order, acres, rate_per_acre, rate_unit,
        is_application_fee, price_source
      ) VALUES (
        v_invoice_id,
        (v_share_row->>'field_name') || ' — grower share @ $' ||
          (v_field_override / 100.0)::numeric(12,2) || '/ac' ||
          CASE WHEN v_field_pricing_note IS NOT NULL AND v_field_pricing_note <> ''
               THEN ' (' || v_field_pricing_note || ')' ELSE '' END,
        v_share_acres, 'acre',
        v_field_override, v_grower_share_amount, 0,
        0, v_share_acres, v_field_override, 'acre',
        false, 'manual'
      );
      v_invoice_total := v_invoice_total + v_grower_share_amount;
    END LOOP;

    FOR v_btp IN
      SELECT btp.*, p.tier1_price, p.tier2_price, p.tier3_price,
             p.product_name AS full_product_name, p.current_cost AS product_cost,
             p.unit_size, p.rate_unit,
             -- A5: inventory unit + form drive the rate->pricing-unit conversion
             p.inventory_unit, p.product_form
        FROM blend_ticket_products btp
        LEFT JOIN products p ON p.id = btp.product_id
       WHERE btp.blend_ticket_id = p_blend_ticket_id
       ORDER BY btp.sequence_order
    LOOP
      v_chem_qty_a := 0;
      v_chem_qty_b := 0;
      v_rate := COALESCE(v_btp.rate_per_acre, 0);

      FOR v_share_row IN
        SELECT * FROM jsonb_array_elements(v_shares -> 'rows') AS value
        WHERE (value ->> 'customer_id')::uuid = v_customer_id
      LOOP
        v_share_acres := (v_share_row->>'share_acres')::numeric;
        IF (v_share_row->>'price_override_cents') IS NOT NULL THEN
          v_chem_qty_a := v_chem_qty_a + (v_rate * v_share_acres);
        ELSE
          v_chem_qty_b := v_chem_qty_b + (v_rate * v_share_acres);
        END IF;
      END LOOP;

      -- A5: convert the accumulated rate-unit quantities to the product's inventory
      -- (pricing) unit so money = price/inventory-unit x qty/inventory-unit. Unmatched
      -- products (no product row) keep the raw quantity (no price, nothing to convert).
      -- Convertibility was pre-validated above, so the helper is non-NULL here.
      -- Display units keep their original casing; the helper gets normalized units
      -- (strips /ac + maps plural/spelled aliases) so oz/ac, gallons, etc. convert.
      v_rate_unit_line := COALESCE(NULLIF(btrim(v_btp.rate_per_acre_unit), ''), v_btp.rate_unit);
      v_inv_unit_line  := COALESCE(NULLIF(btrim(v_btp.inventory_unit), ''), v_btp.unit_size);
      IF v_btp.product_id IS NOT NULL THEN
        v_chem_qty_a_conv := field_app_priced_quantity(v_chem_qty_a, normalize_rate_unit(v_rate_unit_line), normalize_rate_unit(v_inv_unit_line), v_btp.product_form);
        v_chem_qty_b_conv := field_app_priced_quantity(v_chem_qty_b, normalize_rate_unit(v_rate_unit_line), normalize_rate_unit(v_inv_unit_line), v_btp.product_form);
      ELSE
        v_chem_qty_a_conv := v_chem_qty_a;
        v_chem_qty_b_conv := v_chem_qty_b;
      END IF;

      -- 20261022020000: a line stores its quantity rounded to 4 places. Price it, cost it and
      -- add it to the invoice totals from that same stored quantity (as save_invoice does when
      -- a line is saved again), so quantity x price is the line amount and the totals match the
      -- lines. Before, the amount and cost used the unrounded quantity and could differ by cents.
      v_chem_qty_a_conv := ROUND(v_chem_qty_a_conv, 4);
      v_chem_qty_b_conv := ROUND(v_chem_qty_b_conv, 4);

      IF v_chem_qty_a > 0 THEN
        -- 20261021070000: the included line is $0, below cost; it carries the admin's reason (asked
        -- for above) to the line trigger, which re-checks it and records the approval. Only this
        -- insert gets the context.
        v_zero_grower := v_btp.product_id IS NOT NULL
                         AND COALESCE(v_zero_lines @> jsonb_build_array(jsonb_build_object('line_id', v_btp.id, 'product_id', v_btp.product_id)), false);
        -- #2743: every blend line declares the operation, so a below-cost line reaches the approval window instead of
        -- the missing-wiring refusal. An approved $0 line carries the reason as sent; any other line carries it only
        -- when it is the list window's (marked) approval.
        PERFORM set_config('app.crx_below_cost_operation', 'create_invoice_from_blend_ticket', true);
        PERFORM set_config('app.crx_below_cost_reason',
          CASE WHEN v_zero_grower OR v_reason_marked THEN COALESCE(btrim(p_below_cost_reason), '') ELSE '' END, true);
        -- 20261021070000: the chemical is billed inside the per-acre price, but it still costs
        -- money; record its catalog cost (locked above: the cost the approval showed and the line
        -- trigger records, not the ticket line's editable copy) so the invoice margin is right.
        v_unit_cost := ROUND(COALESCE(v_btp.product_cost, 0) * 100)::bigint;
        INSERT INTO invoice_items (
          invoice_id, product_id, description, quantity, unit_size,
          unit_price_cents, extended_cents, cost_cents,
          sort_order, rate_per_acre, rate_unit,
          is_application_fee, price_source, epa_registration
        ) VALUES (
          v_invoice_id, v_btp.product_id,
          COALESCE(v_btp.full_product_name, v_btp.product_name) || ' — included in grower share',
          ROUND(v_chem_qty_a_conv, 4), v_inv_unit_line,
          0, 0, v_unit_cost,
          v_btp.sequence_order, v_rate, v_rate_unit_line,
          -- Q1 (Mason, 2026-11-26): the number the ticket's job kept (as sprayed); NULL lets the line trigger fill the catalog's.
          false, 'manual', public._job_kept_epa(v_ticket.job_id, v_btp.product_id)
        );
        PERFORM set_config('app.crx_below_cost_operation', '', true);
        PERFORM set_config('app.crx_below_cost_reason', '', true);
        v_invoice_cost := v_invoice_cost + safe_cents_qty(v_unit_cost, v_chem_qty_a_conv);
      END IF;

      IF v_chem_qty_b > 0 THEN
        v_unit_price   := NULL;
        v_quoted_price := NULL;
        v_price_source := NULL;

        -- Goal 3 pricing: a price staff picked from this job's quote bills as quoted, but only
        -- while it still matches the current quote, product and customer; a stale or hand-set
        -- value is ignored (the pre-checks above already asked again or tier-priced the line).
        -- KI-81 (Mason, 2026-11-18): the job's quote prices only its owner.
        IF v_customer_id IS DISTINCT FROM v_ticket.customer_id THEN
          NULL;
        ELSIF public._blend_quote_pick_valid_20261020(
             v_quote_section_id, v_ticket.customer_id, v_btp.product_id, v_btp.unit_price_cents) THEN
          v_unit_price   := v_btp.unit_price_cents;
          v_quoted_price := v_unit_price;
          v_price_source := 'quoted';
        ELSIF v_quote_section_id IS NOT NULL AND v_btp.product_id IS NOT NULL THEN
          SELECT qi.price_per_unit INTO v_qi_price
            FROM quote_items qi
           WHERE qi.section_id = v_quote_section_id
             AND qi.product_id = v_btp.product_id
             AND qi.price_per_unit >= 0 AND qi.price_per_unit < 'Infinity'::numeric AND qi.price_per_unit = ROUND(qi.price_per_unit, 2)
           ORDER BY qi.id LIMIT 1;
          IF v_qi_price IS NOT NULL THEN
            v_unit_price   := ROUND(v_qi_price * 100)::bigint;
            v_quoted_price := v_unit_price;
            v_price_source := 'quoted';
          END IF;
        END IF;
        -- KI-81: otherwise the grower's own quote price worked out above, else the list price below.
        IF v_unit_price IS NULL THEN
          v_unit_price := (v_own_prices ->> (v_customer_id::text || '|' || v_btp.product_id::text))::bigint;
          IF v_unit_price IS NOT NULL THEN
            v_quoted_price := v_unit_price;
            v_price_source := 'quoted';
          END IF;
        END IF;

        IF v_unit_price IS NULL THEN
          IF v_btp.product_id IS NOT NULL THEN
            -- Goal 3 pricing: the tier price, else the tier-1 price, never a missing price as $0.
            v_unit_price := public._blend_tier_price_cents_20261020(
              v_customer_tier, v_btp.tier1_price, v_btp.tier2_price, v_btp.tier3_price);
            IF v_unit_price IS NULL THEN
              RAISE EXCEPTION 'BLEND_TICKET_PRICE_MISSING: product(s) have no price on the price list: %',
                COALESCE(v_btp.full_product_name, v_btp.product_name);
            END IF;
          ELSE
            v_unit_price := 0;
          END IF;
          IF v_price_source IS NULL THEN v_price_source := 'tier'; END IF;
        END IF;

        v_unit_cost := COALESCE(v_btp.unit_cost_cents,
                                ROUND(COALESCE(v_btp.product_cost, 0) * 100)::bigint, 0);
        v_extended := safe_cents_qty(v_unit_price, v_chem_qty_b_conv);
        -- Goal 3 pricing: a $0 quoted line carries the admin's below-cost reason to the line
        -- trigger, which re-checks it and records the approval. Only this line gets the context;
        -- every other line keeps the fail-closed default.
        v_zero_quoted := v_price_source = 'quoted' AND v_unit_price = 0 AND v_btp.product_id IS NOT NULL
                         AND COALESCE(v_zero_lines @> jsonb_build_array(jsonb_build_object('line_id', v_btp.id, 'product_id', v_btp.product_id)), false);
        IF v_zero_quoted THEN
          -- 20261022020000: an approved $0 line records the catalog cost (locked above) that the
          -- approval window showed and below_cost_approvals records, not the ticket line's
          -- editable cost copy, as the included-in-grower-share line already does.
          v_unit_cost := ROUND(COALESCE(v_btp.product_cost, 0) * 100)::bigint;
        END IF;
        -- #2743: as on the included line above.
        PERFORM set_config('app.crx_below_cost_operation', 'create_invoice_from_blend_ticket', true);
        PERFORM set_config('app.crx_below_cost_reason',
          CASE WHEN v_zero_quoted OR v_reason_marked THEN COALESCE(btrim(p_below_cost_reason), '') ELSE '' END, true);

        INSERT INTO invoice_items (
          invoice_id, product_id, description, quantity, unit_size,
          unit_price_cents, extended_cents, cost_cents,
          sort_order, rate_per_acre, rate_unit,
          quoted_price_cents, is_application_fee, price_source, epa_registration
        ) VALUES (
          v_invoice_id, v_btp.product_id,
          COALESCE(v_btp.full_product_name, v_btp.product_name),
          ROUND(v_chem_qty_b_conv, 4), v_inv_unit_line,
          v_unit_price, v_extended, v_unit_cost,
          v_btp.sequence_order, v_rate, v_rate_unit_line,
          -- Q1: as above.
          v_quoted_price, false, v_price_source, public._job_kept_epa(v_ticket.job_id, v_btp.product_id)
        );
        PERFORM set_config('app.crx_below_cost_operation', '', true);
        PERFORM set_config('app.crx_below_cost_reason', '', true);
        v_invoice_total := v_invoice_total + v_extended;
        v_invoice_cost  := v_invoice_cost + safe_cents_qty(v_unit_cost, v_chem_qty_b_conv);
      END IF;
    END LOOP;

    IF v_has_app_service THEN
      SELECT car.rate_per_acre_cents INTO v_fee_rate
        FROM customer_application_rates car
       WHERE car.customer_id            = v_customer_id
         AND car.application_service_id = v_ticket.application_service_id
         AND car.season                 = COALESCE(v_ticket.season, public.compute_season((now() AT TIME ZONE 'America/Chicago')::date))
       LIMIT 1;
      IF v_fee_rate IS NULL THEN v_fee_rate := v_app_service.default_rate_per_acre_cents; END IF;

      SELECT COALESCE(SUM((value->>'share_acres')::numeric), 0) INTO v_fee_acres
        FROM jsonb_array_elements(v_shares -> 'rows') AS value
       WHERE (value->>'customer_id')::uuid = v_customer_id
         AND (value->>'price_override_cents') IS NULL;

      IF v_fee_rate > 0 AND v_fee_acres > 0 THEN
        v_fee_extended := safe_cents_qty(v_fee_rate, v_fee_acres);
        v_fee_cost     := safe_cents_qty(v_app_service.cost_per_acre_cents, v_fee_acres);
        -- #2743: a fee below its cost is approved like any other below-cost line (marked reason only).
        PERFORM set_config('app.crx_below_cost_operation', 'create_invoice_from_blend_ticket', true);
        PERFORM set_config('app.crx_below_cost_reason',
          CASE WHEN v_reason_marked THEN COALESCE(btrim(p_below_cost_reason), '') ELSE '' END, true);
        INSERT INTO invoice_items (
          invoice_id, description, quantity, unit_price_cents, extended_cents,
          cost_cents, sort_order, acres, rate_per_acre, rate_unit,
          is_application_fee, price_source
        ) VALUES (
          v_invoice_id, v_app_service.name, v_fee_acres,
          v_fee_rate, v_fee_extended, v_fee_cost,
          9999, v_fee_acres, v_fee_rate, 'acre',
          true, 'tier'
        );
        PERFORM set_config('app.crx_below_cost_operation', '', true);
        PERFORM set_config('app.crx_below_cost_reason', '', true);
        v_invoice_total := v_invoice_total + v_fee_extended;
        v_invoice_cost  := v_invoice_cost + v_fee_cost;
      END IF;
    END IF;

    UPDATE invoices SET
      total_amount_cents = v_invoice_total,
      total_cost_cents   = v_invoice_cost
    WHERE id = v_invoice_id;

    INSERT INTO financial_audit_log (
      operation_type, entity_type, entity_id, actor_role,
      new_values, total_impact_cents, description
    ) VALUES (
      'invoice_created', 'invoice', v_invoice_id,
      (SELECT role FROM profiles WHERE id = v_actor),
      jsonb_build_object(
        'invoice_number', v_invoice_number,
        'blend_ticket_number', v_ticket.ticket_number,
        'customer_id', v_customer_id,
        'total_cents', v_invoice_total
      ),
      v_invoice_total,
      'Invoice created from blend ticket ' || v_ticket.ticket_number
    );

    SELECT COALESCE(SUM((value->>'share_acres')::numeric), 0) INTO v_total_share_acres
      FROM jsonb_array_elements(v_shares -> 'rows') AS value
     WHERE (value->>'customer_id')::uuid = v_customer_id;

    INSERT INTO invoice_shares (
      invoice_id, customer_id, customer_name,
      split_percentage, acres, amount_cents,
      is_primary, sort_order,
      price_per_acre_cents, pricing_note
    ) VALUES (
      v_invoice_id, v_customer_id, v_customer_name,
      100.0, v_total_share_acres, v_invoice_total,
      v_is_primary, 0,
      CASE WHEN v_has_override THEN
        (SELECT (value->>'price_override_cents')::bigint
         FROM jsonb_array_elements(v_shares -> 'rows') AS value
         WHERE (value->>'customer_id')::uuid = v_customer_id
           AND (value->>'price_override_cents') IS NOT NULL LIMIT 1)
      ELSE NULL END,
      CASE WHEN v_has_override THEN
        (SELECT (value->>'pricing_note')
         FROM jsonb_array_elements(v_shares -> 'rows') AS value
         WHERE (value->>'customer_id')::uuid = v_customer_id
           AND (value->>'price_override_cents') IS NOT NULL LIMIT 1)
      ELSE NULL END
    );
  END LOOP;

  UPDATE blend_tickets SET payment_status = 'billed' WHERE id = p_blend_ticket_id;

  INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES ('invoice_created',
          'Invoice(s) created from blend ticket ' || v_ticket.ticket_number ||
            CASE WHEN v_invoice_group_id IS NOT NULL
                 THEN ' (group of ' || v_customer_count || ')' ELSE '' END,
          p_created_by, 'invoice', v_invoice_ids[1], v_ticket.customer_id);

  v_result := jsonb_build_object(
    'invoice_ids',      to_jsonb(v_invoice_ids),
    'invoice_group_id', v_invoice_group_id
  );

  -- 20261022020000: the key is required, so the receipt is always saved (no dead NULL test).
  PERFORM public.save_idempotency(
    p_idempotency_key,
    'create_invoice_from_blend_ticket',
    v_result
  );

  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.create_invoice_from_blend_ticket(uuid,uuid,text,text,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_invoice_from_blend_ticket(uuid,uuid,text,text,jsonb) TO authenticated, service_role;

-- Split Billing's save: 20270505100000's body, reading a job's quotes for the day it was sprayed, the day its invoices print, not for its planned day.
CREATE OR REPLACE FUNCTION public._save_field_app_split_invoice_impl(p_billing_set_id uuid, p_source_job_id uuid, p_invoice jsonb, p_fields jsonb, p_lines jsonb, p_performed_by uuid, p_application_service_id uuid, p_idempotency_key text, p_request_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor              uuid := auth.uid();
  v_req_salesman       uuid;
  v_salesman_id        uuid;
  v_field_ids          uuid[] := '{}';
  v_applied_acres_map  jsonb  := '{}'::jsonb;
  v_fld                jsonb;
  v_this_acres         numeric;
  v_field_names_said   text;           -- field names a refusal below names
  v_vector             jsonb;          -- default vector [{customer_id, micro_pct}]
  v_micro_map          jsonb := '{}'::jsonb;
  v_members            text[];         -- billing-set member customer_ids, sorted ASC
  v_member_fields      jsonb := '{}'::jsonb;  -- KI-81: member customer_id -> the fields that member has a share of
  v_set_id             uuid;
  v_group_id           uuid;
  v_line               jsonb;
  v_idx                int := 0;
  v_line_id            uuid;
  v_line_kind          text;
  v_product_id         uuid;
  v_app_service_id     uuid;
  v_line_desc          text;
  v_src_qty            numeric;
  v_src_acres          numeric;
  v_src_unit_price     bigint;
  v_src_flat           bigint;
  v_base_source        text;
  v_eff_rate_unit      text;           -- display unit for the line (pricing unit after chemical conversion)
  v_chem_price_map     jsonb;          -- chemical Option B: customer_id -> that customer's own resolved unit price
  v_svc_price_map      jsonb;          -- service Option B: customer_id -> that customer's own per-acre service rate
  v_uniform_price      bigint;         -- chemical/service: the single price when ALL co-owners match (routes round-once)
  v_repr_base_price    bigint;         -- resolved representative base BEFORE the uniform-override penny guard (Codex r7 P2 audit base)
  v_inv_field_names    text[];         -- denormalized field names for the child invoice row (Codex r7 P2)
  v_inv_crop_type      text;           -- denormalized representative crop for the child invoice row (Codex r7 P2)
  v_cust_field_names   text[];         -- those of the one customer's own fields
  v_cust_crop_type     text;
  v_inv_applicator_name text;          -- source-job applicator, denormalized onto the child (Codex r8 P2)
  v_inv_vehicle_name   text;           -- source-job vehicle, denormalized onto the child (Codex r8 P2)
  v_line_unit_cost     bigint;         -- per-unit COGS for the current line (Codex P1 #3)
  v_invoice_cost       bigint;         -- per-child accumulated total_cost_cents (Codex P1 #3)
  v_is_new_invoice     boolean;        -- true only when a child invoice row is freshly INSERTed (Codex P1 #8)
  v_total_applied_acres numeric := 0;  -- SUM(applied_acres) across p_fields (Codex P2 #9 acre derivation)
  v_shares             jsonb;
  v_line_customers     text[];
  v_calc               jsonb;
  v_app_service        record;
  v_svc_name           text;   -- safe copy of v_app_service.name (fix: unassigned-record crash)
  v_line_plans         jsonb := '[]'::jsonb;   -- [{meta..., alloc}]
  v_plan               jsonb;
  v_cust               text;
  v_customer_id        uuid;
  v_customer_name      text;
  v_is_primary         boolean;
  v_invoice_id         uuid;
  v_invoice_number     text;
  v_invoice_total      bigint;
  v_invoice_ids        uuid[] := '{}';
  v_alloc_row          jsonb;
  v_item_id            uuid;
  v_qty                numeric;
  v_acres_alloc        numeric;
  v_cust_acres         numeric;
  v_send_disposition   text;
  v_line_hashes        jsonb := '[]'::jsonb;
  v_item_price_source  text;
  v_item_cost_cents    bigint;   -- per-item cost_cents (per-unit for chemical, EXTENDED for fee) — Codex r2 #F
  -- #E source-job double-bill guard (Codex round-2 P1) + round-3 season/freeze
  v_job                record;
  v_other_set          uuid;
  v_set_source_job     uuid;     -- the set's frozen source_job_id on re-save (round-3 P1)
  v_season             integer;  -- job/invoice season for pricing + stamping (round-3 P1)
  v_job_app_date       date;     -- source job's application/scheduled date for child invoices (round-3 P2)
  -- Commissions on the split (Codex round-4 P1): mirror transfer_job_to_invoice per child
  v_commission_split   jsonb;
  v_child_id           uuid;
  v_child_customer     uuid;
  v_child_profit       numeric;
  -- Codex round-5 P1: per-child CHEMICAL profit using the LR-allocated COGS (not a re-rounded
  -- cost*qty), so commissions tie to the penny-exact allocation already in the header.
  v_invoice_chem_profit  bigint;
  v_chem_profit_by_child jsonb := '{}'::jsonb;   -- child invoice_id::text -> chemical profit cents
  -- #G canonical line COGS + its largest-remainder split (Codex round-2 P1)
  v_line_cogs          bigint;
  v_cogs_weights       jsonb;
  v_cogs_map           jsonb;
  -- #M audited-base + #L reason capture (Codex round-2 P2)
  v_caller_override    text[];   -- customers the caller priced as a genuine manual override
  v_svc_source_map     jsonb;    -- service: customer_id -> 'service_rate' | 'service_default'
  v_reasons_map        jsonb;    -- customer_id -> {split_reason, price_reason}
  v_share_base_price   bigint;
  v_share_base_source  text;
  v_share_price_mode   text;
  v_split_reason       text;
  v_price_reason       text;
  -- invariant probes
  v_sum_cents          bigint;
  v_src_line_cents     bigint;
  v_sum_qty            numeric;
  v_sum_micro          bigint;
  v_line_member_count  int;
  v_line_src_qty       numeric;
  v_result             jsonb;
  v_blend_invoice_number text;    -- #2063: live blend invoice numbers of the source job this caller may read
  v_blend_hidden_count   integer; -- live blend invoices of the source job this caller may not read (never named or counted)
  v_blend_invoice_count  integer;
BEGIN
  -- ---- GUARDS (defense-in-depth; the wrapper already checked these) -----------
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH: p_performed_by must match the authenticated user';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = v_actor AND is_active = true
                   AND role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'Not authorized: active admin or sales role required';
  END IF;
  -- Page off means off (Mason, 2026-12-26). The person's record is held, so a switch made meanwhile waits for this save.
  PERFORM 1 FROM public.profiles WHERE id = auth.uid() FOR SHARE;
  IF NOT is_admin() AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND 'split-billing' = ANY (p.denied_pages)) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: split-billing' USING ERRCODE = '42501';
  END IF;
  -- #2063: under REPEATABLE READ or SERIALIZABLE the source-job checks below read the transaction's first snapshot,
  -- so a blend-ticket invoice committed while this save waited for the job lock would not be seen. The app runs
  -- READ COMMITTED, where the job lock serializes the two (as create_invoice_from_blend_ticket requires).
  IF p_source_job_id IS NOT NULL
     AND current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
    RAISE EXCEPTION 'SPLIT_INVOICE_NEEDS_READ_COMMITTED: save a split invoice for a job in a READ COMMITTED transaction, so an invoice billed meanwhile for the same job is seen.'
      USING ERRCODE = 'P0001';
  END IF;

  -- Codex round-4 P1 (posting-boundary integrity): mark THIS transaction as the legitimate
  -- split writer. The trg_guard_split_invoice_items trigger (below) blocks any other path —
  -- notably the generic save_invoice, whose FIELD_INVOICE_SPLIT_LOCKED guard does NOT fire for
  -- our single-compat-share children — from deleting a split child's invoice_items and
  -- cascading away its invoice_line_shares. is_local = true: auto-resets at txn end.
  PERFORM set_config('crx.split_writer', 'on', true);

  -- Salesman attribution: admin may name anyone; a sales_rep is forced to self.
  v_req_salesman := (p_invoice->>'salesman_id')::uuid;
  IF is_admin() THEN
    v_salesman_id := v_req_salesman;
  ELSE
    IF v_req_salesman IS NOT NULL AND v_req_salesman IS DISTINCT FROM v_actor THEN
      RAISE EXCEPTION 'Not authorized: cannot attribute this invoice to another user';
    END IF;
    v_salesman_id := v_actor;
  END IF;

  -- ---- FIELDS + Mode-A rejection ---------------------------------------------
  IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'array'
     OR jsonb_array_length(p_fields) = 0 THEN
    RAISE EXCEPTION 'SPLIT_NO_FIELDS: at least one field is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  FOR v_fld IN SELECT * FROM jsonb_array_elements(p_fields)
  LOOP
    v_this_acres := (v_fld->>'applied_acres')::numeric;
    IF v_this_acres IS NULL OR v_this_acres <= 0 THEN
      RAISE EXCEPTION 'SPLIT_ZERO_ACRES: applied acres must be > 0 for field %', v_fld->>'field_id'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_field_ids := array_append(v_field_ids, (v_fld->>'field_id')::uuid);
    v_applied_acres_map := v_applied_acres_map
      || jsonb_build_object(v_fld->>'field_id', v_this_acres);
  END LOOP;

  -- Codex round-4 P1: reject a field id appearing more than once. A duplicate would
  -- double-count its acres into the ownership vector / compat share AND write a duplicate
  -- field_app_locations snapshot for the group. (v_applied_acres_map would silently collapse
  -- dupes to one key, so the acres map and the raw field array could disagree.)
  IF (SELECT count(*) FROM unnest(v_field_ids)) <>
     (SELECT count(DISTINCT x) FROM unnest(v_field_ids) AS x) THEN
    RAISE EXCEPTION 'SPLIT_DUPLICATE_FIELD: a field id appears more than once in p_fields'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- #3269: which split this is, for which job and whose it is come first, then its source job, then payers and lines, so a
  -- field that is not billed is named first and only to someone who may save the split.
  IF p_billing_set_id IS NOT NULL THEN
    SELECT id, invoice_group_id, source_job_id INTO v_set_id, v_group_id, v_set_source_job
      FROM field_app_billing_sets WHERE id = p_billing_set_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Billing set not found: %', p_billing_set_id;
    END IF;

    -- Ownership on re-save (Codex P1 #4; narrowed 2026-10-13 by 20261013220000): reps may
    -- re-save a split set for ANY customer (Mason, 2026-10-13), but only when every EXISTING
    -- child is under their own name: they are its salesperson, or it has none and they created
    -- it (before any delete/insert).
    IF NOT is_admin() AND EXISTS (
      SELECT 1 FROM invoices i
      WHERE i.field_app_billing_set_id = v_set_id AND i.deleted_at IS NULL
        AND NOT (i.salesman_id IS NOT DISTINCT FROM v_actor
             OR (i.salesman_id IS NULL AND i.created_by IS NOT DISTINCT FROM v_actor))
    ) THEN
      RAISE EXCEPTION 'SPLIT_SET_NOT_OWNED: not authorized to modify this billing set'
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- Freeze the source job on re-save (Codex round-3 P1): the set's source_job_id is set
    -- once at first Save and drives the #E consume/guard below. Allowing it to change would
    -- let one billing set consume TWO jobs (the new one gets marked invoiced while the old
    -- stays invoiced and linked). Reject any change; the operator must start a new set.
    IF p_source_job_id IS DISTINCT FROM v_set_source_job THEN
      RAISE EXCEPTION 'SPLIT_JOB_IMMUTABLE: the source job cannot be changed on a saved split set (was %, got %)',
        v_set_source_job, p_source_job_id USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  -- ---- #E SOURCE-JOB DOUBLE-BILL GUARD (Codex round-2 P1, 2026-07-18) ---------
  -- source_job_id was recorded as provenance only, so the SAME job could be billed
  -- here AND again through the normal transfer_job_to_invoice flow (double-bill).
  -- Lock the job, refuse it if it was already billed elsewhere, and (after the child
  -- invoices exist) consume it exactly like transfer_job_to_invoice does — flipping
  -- jobs.status to 'invoiced' so that path's own "Job already invoiced" guard fires.
  -- All checks are re-save-safe: this set's own already-consumed job passes.
  IF p_source_job_id IS NOT NULL THEN
    SELECT * INTO v_job FROM jobs WHERE id = p_source_job_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'SPLIT_JOB_NOT_FOUND: source job % not found', p_source_job_id
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    -- Reps bill ANY customer's job (Mason, 2026-10-13; 20261013220000 removed the
    -- assigned-rep test). A job with a NULL or missing customer is still REFUSED for a
    -- non-admin (NOT EXISTS is true when customer_id is null).
    IF NOT is_admin()
       AND NOT EXISTS (SELECT 1 FROM customers c
                        WHERE c.id = v_job.customer_id) THEN
      RAISE EXCEPTION 'SPLIT_JOB_NOT_ASSIGNED: not authorized to bill source job %', p_source_job_id
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- #3269: as Transfer to Invoice: a deleted job is never billed, also from a screen opened before it was deleted.
    IF v_job.deleted_at IS NOT NULL THEN
      RAISE EXCEPTION 'JOB_DELETED: this job was deleted, so it can''t be invoiced. Nothing was invoiced.' USING ERRCODE = 'P0001';
    END IF;
    -- Already tied to a DIFFERENT split billing set?
    SELECT id INTO v_other_set FROM field_app_billing_sets
      WHERE source_job_id = p_source_job_id AND id IS DISTINCT FROM v_set_id
      LIMIT 1;
    IF v_other_set IS NOT NULL THEN
      RAISE EXCEPTION 'SPLIT_JOB_ALREADY_BILLED: source job % is already on split billing set %',
        p_source_job_id, v_other_set USING ERRCODE = 'invalid_parameter_value';
    END IF;
    -- Already invoiced by the normal flow (linked to an invoice that is NOT one of THIS set's children)?
    -- Round-5 B1: a re-save that drops the payer jobs.invoice_id names must pass. No payer is detached yet here.
    IF v_job.status = 'invoiced' AND v_job.invoice_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM invoices i
                        WHERE i.id = v_job.invoice_id AND i.field_app_billing_set_id = v_set_id) THEN
      RAISE EXCEPTION 'SPLIT_JOB_ALREADY_INVOICED: source job % was already invoiced (invoice %)',
        p_source_job_id, v_job.invoice_id USING ERRCODE = 'invalid_parameter_value';
    END IF;
    -- #2063: a live invoice on any blend ticket of this job (soft-deleted ticket or not) already billed this spray
    -- pass. Same live rule create_invoice_from_blend_ticket uses for the other direction. Read under the job lock.
    -- The message carries only system-made invoice numbers, and only those invoices_select already lets the caller
    -- read (admin, creator or salesman). No user-typed text (no ticket number).
    SELECT count(*),
           string_agg(i.invoice_number, ', ' ORDER BY i.invoice_number)
             FILTER (WHERE (is_admin() OR i.created_by = p_performed_by OR i.salesman_id = p_performed_by) IS TRUE),
           count(*) FILTER (WHERE (is_admin() OR i.created_by = p_performed_by OR i.salesman_id = p_performed_by) IS NOT TRUE)
      INTO v_blend_invoice_count, v_blend_invoice_number, v_blend_hidden_count
      FROM blend_tickets bt
      JOIN invoices i ON i.blend_ticket_id = bt.id
     WHERE bt.job_id = p_source_job_id
       AND COALESCE(i.status, '') NOT IN ('voided', 'cancelled')
       AND i.deleted_at IS NULL;
    IF v_blend_invoice_count > 0 THEN
      RAISE EXCEPTION 'BLEND_TICKET_ALREADY_BILLED: a blend ticket for this job is already billed (%); billing the job here too would double-bill the customer. If you meant to bill the job here, ask an admin to void or delete that blend-ticket invoice first.',
        concat_ws('; ', 'invoice ' || v_blend_invoice_number,
          CASE WHEN v_blend_hidden_count > 0 THEN 'an invoice you cannot open' END)
        USING ERRCODE = 'P0001';
    END IF;
    -- Must be completed (or already this set's) to bill — mirrors transfer_job_to_invoice.
    IF v_job.status NOT IN ('completed', 'invoiced') THEN
      RAISE EXCEPTION 'SPLIT_JOB_NOT_COMPLETED: source job % must be completed to bill (status: %)',
        p_source_job_id, v_job.status USING ERRCODE = 'invalid_parameter_value';
    END IF;
    -- #3269: the same check Transfer to Invoice makes. It refuses a job whose fields or chemicals no longer match its spray
    -- record, and one with nothing sprayed. A job whose record kept no acres passes: one completed before KI-185, or with no
    -- planned and no sprayed acres.
    PERFORM public._job_sprayed_check_20270418(p_source_job_id);
    -- Codex round-4 P1 + round-5 P1: the billed fields must EXACTLY EQUAL the job's SPRAYED job_fields.
    -- Consuming the job marks the WHOLE job 'invoiced', so billing only a subset (or unrelated
    -- fields) would silently orphan the job's other fields — normal transfer then refuses the
    -- now-invoiced job, so that work can never be billed. Enforce set equality (⊆ AND ⊇), exactly
    -- like transfer_job_to_invoice which always bills every job_field. (a) no billed field outside
    -- the job:
    IF EXISTS (
      SELECT 1 FROM unnest(v_field_ids) AS fid
       WHERE NOT EXISTS (SELECT 1 FROM job_fields jf
                          WHERE jf.job_id = p_source_job_id AND jf.field_id = fid)
    ) THEN
      RAISE EXCEPTION 'SPLIT_FIELD_NOT_ON_JOB: one or more billed fields do not belong to source job %', p_source_job_id
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    -- #3269 (Mason, 2026-12-25: "Leave Jones off"): a field the job's spray record has at 0 acres is not billed here, as the
    -- transfer leaves it off. A job whose record kept no acres (NULL) bills every field, as before.
    SELECT string_agg(COALESCE(NULLIF(btrim(f.field_name), ''), 'a field without a name')
                      || COALESCE(' (' || NULLIF(btrim(c.farm_name), '') || ')', ''), ', ' ORDER BY f.field_name, f.id)
      INTO v_field_names_said
      FROM unnest(v_field_ids) AS fid
      JOIN fields f ON f.id = fid
      LEFT JOIN customers c ON c.id = f.customer_id -- tells two fields of the same name apart
     WHERE public._job_field_sprayed_20270418(p_source_job_id, fid) <= 0;
    IF v_field_names_said IS NOT NULL THEN
      RAISE EXCEPTION 'SPLIT_FIELD_NOT_SPRAYED: this job''s spray record has 0 acres for %, so it is not billed. Remove it from the split, then save again. Nothing was saved.', v_field_names_said
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    -- (b) no sprayed job field left unbilled:
    SELECT string_agg(COALESCE(NULLIF(btrim(f.field_name), ''), 'a field without a name')
                      || COALESCE(' (' || NULLIF(btrim(c.farm_name), '') || ')', ''), ', ' ORDER BY f.field_name, f.id)
      INTO v_field_names_said
      FROM job_fields jf
      LEFT JOIN fields f ON f.id = jf.field_id
      LEFT JOIN customers c ON c.id = f.customer_id
     WHERE jf.job_id = p_source_job_id
       AND NOT (jf.field_id = ANY (v_field_ids))
       AND COALESCE(public._job_field_sprayed_20270418(p_source_job_id, jf.field_id), 1) > 0;
    IF v_field_names_said IS NOT NULL THEN
      RAISE EXCEPTION 'SPLIT_JOB_FIELDS_INCOMPLETE: this job also has %. Every field of a job must be on its split, except one its spray record has at 0 acres. Add it, then save again. Nothing was saved.', v_field_names_said
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    -- The day sprayed, as the invoice prints it (_field_invoice_date_sprayed_20270502), and the planned day when no spray record has one.
    -- The payers' quotes are read for this day, as Create Invoice reads them.
    v_job_app_date := COALESCE((SELECT ar.application_date FROM application_records ar
                                 WHERE ar.source_type = 'job' AND ar.source_id = p_source_job_id AND ar.job_applied_record_id IS NULL
                                 ORDER BY (ar.sprayed_revision IS NULL), ar.created_at, ar.id LIMIT 1), v_job.job_date);
    v_season       := v_job.season;            -- capture here (v_job is a bare record, only assigned
                                               -- inside this guard; referencing v_job.season outside
                                               -- it — even in a not-taken CASE branch — raises 55000).
    -- Codex round-8 P2: denormalize the job's applicator + vehicle onto each child (like
    -- transfer_job_to_invoice) — field-invoice lists and PDFs read these invoice columns, so without
    -- them a split child loses who applied it and with what equipment. Job-less splits stay NULL.
    IF v_job.applicator_id IS NOT NULL THEN
      SELECT full_name INTO v_inv_applicator_name FROM profiles WHERE id = v_job.applicator_id;
    END IF;
    IF v_job.vehicle_id IS NOT NULL THEN
      SELECT vehicle_name INTO v_inv_vehicle_name FROM vehicles WHERE id = v_job.vehicle_id;
    END IF;
  END IF;

  -- Mode-A: reject the ENTIRE feature for any grower-share field (spec §5).
  IF EXISTS (
    SELECT 1 FROM field_billing_defaults d
     WHERE d.field_id = ANY(v_field_ids)
       AND d.price_override_cents IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'MODE_A_UNSUPPORTED: per-line split billing is not available for grower-share (Mode A) fields'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- ---- DEFAULT VECTOR + member set -------------------------------------------
  v_vector := resolve_line_split_vector(v_field_ids, p_source_job_id, v_applied_acres_map);

  SELECT array_agg(value->>'customer_id' ORDER BY value->>'customer_id')
    INTO v_members
    FROM jsonb_array_elements(v_vector) AS value;

  SELECT COALESCE(jsonb_object_agg(value->>'customer_id', (value->>'micro_pct')::bigint), '{}'::jsonb)
    INTO v_micro_map
    FROM jsonb_array_elements(v_vector) AS value;

  -- KI-81 (Sol round 3): a member's quote prices the chemical only on the fields that member has a share of,
  -- resolved field by field with the same split rule as the default vector.
  SELECT COALESCE(jsonb_object_agg(e.cust, e.fields), '{}'::jsonb)
    INTO v_member_fields
    FROM (SELECT x->>'customer_id' AS cust, jsonb_agg(DISTINCT f) AS fields
            FROM unnest(v_field_ids) AS f,
                 jsonb_array_elements(resolve_line_split_vector(ARRAY[f], p_source_job_id, v_applied_acres_map)) AS x
           WHERE (x->>'micro_pct')::bigint > 0
           GROUP BY x->>'customer_id') e;

  -- ---- CUSTOMER-SCOPE SECURITY (Codex P1 #4, 2026-07-18; widened 2026-10-13) ----
  -- Reps bill ANY customer (Mason, 2026-10-13): 20261013220000 removed the
  -- assigned-rep test. A non-admin is still refused a derived member that is not
  -- a customer row at all.
  IF NOT is_admin() THEN
    IF EXISTS (
      SELECT 1 FROM unnest(v_members) AS m(cust)
      LEFT JOIN customers c ON c.id = m.cust::uuid
      WHERE c.id IS NULL
    ) THEN
      RAISE EXCEPTION 'SPLIT_CUSTOMER_NOT_ASSIGNED: not authorized to bill one or more of these customers'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  -- Total applied acres across the fields — the acre basis for the per-customer compat
  -- share row (Codex P2 #9), derived ONCE here, independent of the billing lines.
  SELECT COALESCE(SUM((f->>'applied_acres')::numeric), 0) INTO v_total_applied_acres
    FROM jsonb_array_elements(p_fields) AS f;

  -- Codex round-7 P2: denormalized field context for the child invoice ROW. FieldInvoicesListPanel +
  -- buildInvoicePdfDataFromRow read invoices.field_names/crop_type/total_acres directly (the dedicated
  -- Drafts/Posted panels hydrate field_app_locations, but the COMBINED list + its PDFs use the row) —
  -- without these each split child shows blank acreage/fields/crop in the combined list and exports.
  SELECT array_agg(fl.field_name ORDER BY t.ord),
         (array_agg(fl.crop_type ORDER BY t.ord) FILTER (WHERE fl.crop_type IS NOT NULL))[1]
    INTO v_inv_field_names, v_inv_crop_type
    FROM jsonb_array_elements(p_fields) WITH ORDINALITY AS t(fld, ord)
    LEFT JOIN fields fl ON fl.id = (t.fld->>'field_id')::uuid;

  -- ---- LINES ------------------------------------------------------------------
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
     OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'SPLIT_NO_LINES: at least one billing line is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Codex round-7 P1 (RUP under-reporting): reject the SAME chemical product on more than one line.
  -- Two chemical lines with the same product create two invoice_items with the same
  -- (invoice_id, product_id); generate_rup_sales_records de-dups by (invoice_id, product_id) and
  -- inserts only the FIRST, silently under-reporting the regulated quantity + amount of the second.
  -- The operator must combine them into one line (mirrors the SPLIT_DUPLICATE_FIELD guard).
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(p_lines) AS l
     WHERE l->>'line_kind' = 'chemical' AND NULLIF(l->>'product_id', '') IS NOT NULL
     GROUP BY l->>'product_id'
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'SPLIT_DUPLICATE_PRODUCT: the same chemical product appears on more than one line — combine them into a single line'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_application_service_id IS NOT NULL THEN
    SELECT * INTO v_app_service FROM application_services WHERE id = p_application_service_id;
    IF NOT FOUND OR NOT v_app_service.is_active THEN
      RAISE EXCEPTION 'Application service not found or inactive: %', p_application_service_id;
    END IF;
    v_svc_name := v_app_service.name;
  END IF;

  -- ---- RE-SAVE: reuse an existing DRAFT/UNPOSTED billing set -----------------
  -- The wrapper already advisory-locked the set's group and FOR UPDATE-locked the
  -- child invoices, and asserted all draft/unposted. Here we clear the prior child
  -- LINE DATA (invoice_items — cascades invoice_line_shares — plus compat shares and
  -- the billing lines) but we do NOT hard-delete the invoice ROWS: a child that was
  -- posted-then-unposted carries append-only invoice_line_share_snapshots whose FK is
  -- ON DELETE RESTRICT, so a hard invoice delete would abort the whole re-save
  -- (adversarial F1). Instead PASS 2 REUSES the existing child invoice per customer
  -- (UPDATE), preserving its invoice_number + snapshot history, and only INSERTs for a
  -- newly-added customer. The freeze trigger permits the share rewrite because every
  -- member is draft/unposted (not posted).
  IF p_billing_set_id IS NOT NULL THEN
    -- Only EDITABLE children are cleared for the rebuild. A voided/cancelled child keeps its
    -- invoice_items/invoice_shares as the printed audit record of what was billed then reversed
    -- (RLS review M1) — its billing-line links are NULLed below so the line DELETE stays FK-safe.
    -- Posted/paid children can't reach here (the wrapper's already-posted block rejects the set).
    DELETE FROM invoice_items
      WHERE invoice_id IN (SELECT id FROM invoices
                            WHERE field_app_billing_set_id = v_set_id AND deleted_at IS NULL
                              AND status IN ('draft', 'unposted'));
    DELETE FROM invoice_shares
      WHERE invoice_id IN (SELECT id FROM invoices
                            WHERE field_app_billing_set_id = v_set_id AND deleted_at IS NULL
                              AND status IN ('draft', 'unposted'));
    -- Fable-adversarial BLOCKER: a SOFT-deleted child (via the live delete_invoices) is NOT in the
    -- delete above (deleted_at IS NOT NULL), but its invoice_items still reference this set's
    -- field_app_billing_lines (invoice_items.billing_line_id FK, NO ACTION) — so the DELETE below
    -- would 23503-abort and BRICK every future re-save. NULL those dangling refs first (the soft-
    -- deleted invoice keeps its items as history; only the now-meaningless billing-line link is
    -- cleared). PASS 2 then re-creates a child for that customer if they are still a member.
    UPDATE invoice_items SET billing_line_id = NULL
      WHERE billing_line_id IN (SELECT id FROM field_app_billing_lines WHERE billing_set_id = v_set_id);
    DELETE FROM field_app_billing_lines WHERE billing_set_id = v_set_id;
    -- Clear the prior group's field snapshots; PASS 3 re-creates them from p_fields (Codex P1 #7).
    DELETE FROM field_app_locations WHERE invoice_group_id = v_group_id;

    -- Any existing EDITABLE child whose customer is no longer a billing-set member is
    -- soft-cancelled + detached from the set (its snapshots stay pointing at it,
    -- audit intact) — never hard-deleted. Mirrors the live orphan-cancel path.
    -- Fable-adversarial: only draft/unposted children — a child already voided/cancelled via the
    -- live void_invoice must be skipped, since draft->cancelled is fine but voided->cancelled is a
    -- forbidden status transition that would abort the whole re-save.
    UPDATE invoices
       SET status = 'cancelled', invoice_group_id = NULL, field_app_billing_set_id = NULL,
           total_amount_cents = 0, total_cost_cents = 0, send_disposition = 'normal',
           updated_at = now()
     WHERE field_app_billing_set_id = v_set_id
       AND deleted_at IS NULL
       AND status IN ('draft', 'unposted')
       AND customer_id::text <> ALL (v_members);

    -- Codex round-6 P1: a child VOIDED/CANCELLED (or soft-deleted) via the live void/cancel/delete
    -- path stays attached to this set's invoice_group_id. PASS 2 skips it (reuse is draft/unposted +
    -- not-deleted only) and mints a fresh replacement, BUT post_invoice_group loops EVERY non-filtered
    -- member of the group and RAISES on any status not in (draft,unposted) — so leaving the terminal/
    -- deleted child in the group makes the rebuilt group permanently UNPOSTABLE. Detach such children
    -- from the group (invoice_group_id = NULL) so only active draft/unposted children remain postable;
    -- they keep field_app_billing_set_id as set/audit history and the replacement carries the group.
    UPDATE invoices
       SET invoice_group_id = NULL, updated_at = now()
     WHERE field_app_billing_set_id = v_set_id
       AND invoice_group_id IS NOT NULL
       AND (deleted_at IS NOT NULL OR status IN ('voided', 'cancelled'));
  ELSE
    -- New set. R7: ALWAYS assign an invoice_group_id (even single recipient) so
    -- posting is uniformly post_invoice_group and the set is the durable anchor.
    v_group_id := gen_random_uuid();
    INSERT INTO field_app_billing_sets (invoice_group_id, source_job_id, created_by)
    VALUES (v_group_id, p_source_job_id, p_performed_by)
    RETURNING id INTO v_set_id;
  END IF;

  -- Season for per-customer service-rate lookups AND the child invoice stamp (Codex round-3 P1):
  -- the SOURCE JOB's season if billing a job (captured above), else the invoice DATE's season, else
  -- current. current_season() alone mis-priced a backdated/prior-season job and filed the wrong year.
  v_season := COALESCE(
    v_season,
    compute_season(COALESCE((p_invoice->>'invoice_date')::date, (now() AT TIME ZONE 'America/Chicago')::date)),  -- America/Chicago business date, never UTC (2026-09-03)
    current_season());

  -- ---- PASS 1: build billing lines + compute allocations ----------------------
  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines)
  LOOP
    v_idx            := v_idx + 1;
    v_line_kind      := v_line->>'line_kind';
    v_product_id     := (v_line->>'product_id')::uuid;
    v_app_service_id := COALESCE((v_line->>'application_service_id')::uuid, p_application_service_id);
    v_line_desc      := v_line->>'description';
    v_src_qty        := (v_line->>'source_quantity')::numeric;
    v_src_acres      := (v_line->>'source_acres')::numeric;
    v_src_flat       := (v_line->>'source_flat_cents')::bigint;
    v_src_unit_price := (v_line->>'source_unit_price_cents')::bigint;
    v_base_source    := v_line->>'base_price_source';
    v_eff_rate_unit  := v_line->>'rate_unit';   -- default; chemical overrides to the pricing unit below
    v_chem_price_map := NULL;                    -- chemical-only; NULL keeps non-chemical lines untouched
    v_svc_price_map  := NULL;                    -- service-only; NULL keeps non-service lines untouched
    v_svc_source_map := NULL;                    -- service-only: customer_id -> resolved source (#M)
    v_line_unit_cost := 0;                       -- per-unit COGS for this line (Codex P1 #3)

    -- #M: customers the CALLER explicitly priced as a genuine manual per-person override
    -- (those stay audited as an 'override'; every other co-owner's resolved per-customer
    -- price is stored as their BASE, not an override vs the largest-share owner). #L: the
    -- operator's reason for a customized split / price, captured per co-owner.
    IF v_line ? 'shares' AND jsonb_typeof(v_line->'shares') = 'array' THEN
      -- Codex round-4 P1 (server defense-in-depth for the editor's per-share guard): a
      -- per-PERSON price override must be a POSITIVE amount. Below, a share flagged
      -- price_mode='override' with a non-null override_unit_price_cents is treated as a genuine
      -- caller override and billed at that price — so a 0 / negative value (e.g. the editor's
      -- "1e5" → 0 path, or a direct RPC call) would bill $0 and give product away. Reject it.
      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_line->'shares') AS s
         WHERE s->>'price_mode' = 'override'
           AND s->'override_unit_price_cents' IS NOT NULL
           AND jsonb_typeof(s->'override_unit_price_cents') <> 'null'
           AND (s->>'override_unit_price_cents')::bigint <= 0
      ) THEN
        RAISE EXCEPTION 'SPLIT_SHARE_OVERRIDE_INVALID: a per-person price override on line % must be a positive amount', v_idx
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
      SELECT array_agg(s->>'customer_id')
        INTO v_caller_override
        FROM jsonb_array_elements(v_line->'shares') AS s
       WHERE s->>'price_mode' = 'override'
         AND s->'override_unit_price_cents' IS NOT NULL
         AND jsonb_typeof(s->'override_unit_price_cents') <> 'null';
      SELECT jsonb_object_agg(s->>'customer_id', jsonb_build_object(
               'split_reason', NULLIF(btrim(COALESCE(s->>'split_override_reason', '')), ''),
               'price_reason', NULLIF(btrim(COALESCE(s->>'price_override_reason', '')), '')))
        INTO v_reasons_map
        FROM jsonb_array_elements(v_line->'shares') AS s;
    ELSE
      v_caller_override := NULL;
      v_reasons_map     := '{}'::jsonb;
    END IF;

    IF v_line_kind IS NULL
       OR v_line_kind NOT IN ('chemical', 'service', 'fuel_surcharge', 'flat_fee') THEN
      RAISE EXCEPTION 'SPLIT_BAD_LINE_KIND: %', COALESCE(v_line_kind, '<null>')
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    -- Base-price resolution by kind (see SCOPE NOTE at top for the chemical caveat).
    IF v_line_kind = 'service' THEN
      -- Per-line service record (Codex P1 #1): the editor sends the service id on the LINE
      -- (line.application_service_id); the old code only loaded v_app_service from the always-null
      -- top-level p_application_service_id, so v_app_service was never assigned. Load it per line.
      IF v_app_service_id IS NULL THEN
        RAISE EXCEPTION 'SPLIT_SERVICE_NO_SERVICE: service line % requires an application service', v_idx
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
      SELECT * INTO v_app_service FROM application_services WHERE id = v_app_service_id;
      IF NOT FOUND OR NOT v_app_service.is_active THEN
        RAISE EXCEPTION 'Application service not found or inactive: %', v_app_service_id;
      END IF;
      v_svc_name := v_app_service.name;

      IF v_src_acres IS NULL THEN
        v_src_acres := v_total_applied_acres;
      END IF;
      -- Fable-adversarial HIGH: service source_acres is the billable basis and was the one billable
      -- input with no positivity guard (round-5 covered chemical qty, service RATE, flat cents, per-
      -- share override). A direct/modified RPC call with a negative or zero value would mint a NEGATIVE
      -- (credit) invoice that reduces AR and passes every §5 invariant (signed LR; total<>0 so not $0-
      -- suppressed). The editor only sends positive acres; enforce it server-side.
      IF v_src_acres <= 0 THEN
        RAISE EXCEPTION 'SPLIT_SERVICE_ACRES_NONPOSITIVE: service line % requires source_acres > 0', v_idx
          USING ERRCODE = 'invalid_parameter_value';
      END IF;

      -- Service COGS: per-acre cost from the service record (mirrors the live field-app path,
      -- which uses application_services.cost_per_acre_cents). Codex P1 #3.
      v_line_unit_cost := COALESCE(v_app_service.cost_per_acre_cents, 0);

      IF COALESCE((v_line->>'manual_override')::boolean, false) THEN
        -- Explicit single negotiated per-acre rate for the whole line (applies to everyone).
        -- Codex round-5 P1: enforce a POSITIVE amount server-side (the editor rejects <=0, but a
        -- direct/modified RPC call could otherwise create a free or negative service line).
        IF v_src_unit_price IS NULL OR v_src_unit_price <= 0 THEN
          RAISE EXCEPTION 'SPLIT_SERVICE_RATE_NONPOSITIVE: a manual service rate must be a positive amount on line %', v_idx
            USING ERRCODE = 'invalid_parameter_value';
        END IF;
        v_base_source := COALESCE(v_base_source, 'service_rate');
      ELSE
        -- Per-customer service rate (Codex P1 #2 — Option B for service): each co-owner at
        -- their OWN customer_application_rates(service, INVOICE/JOB season) → service default,
        -- exactly like the live per-child field-app save. v_season (round-3 P1) ensures a
        -- backdated/prior-season job uses that season's historical rate, not current_season().
        SELECT COALESCE(jsonb_object_agg(m.cust, COALESCE(
                 (SELECT car.rate_per_acre_cents FROM customer_application_rates car
                   WHERE car.customer_id            = m.cust::uuid
                     AND car.application_service_id = v_app_service_id
                     AND car.season                 = v_season
                   LIMIT 1),
                 v_app_service.default_rate_per_acre_cents, 0)), '{}'::jsonb)
          INTO v_svc_price_map
          FROM unnest(v_members) AS m(cust);
        -- #M: the precise per-customer source (a custom customer_application_rates row =>
        -- 'service_rate', otherwise the service default => 'service_default'), so each
        -- co-owner's audited base_price_source is their OWN resolved source. Same season (round-3).
        SELECT jsonb_object_agg(m.cust, CASE WHEN EXISTS (
                 SELECT 1 FROM customer_application_rates car
                  WHERE car.customer_id            = m.cust::uuid
                    AND car.application_service_id = v_app_service_id
                    AND car.season                 = v_season)
               THEN 'service_rate' ELSE 'service_default' END)
          INTO v_svc_source_map
          FROM unnest(v_members) AS m(cust);
        -- Representative (display + the calculator's default price): the largest-share owner's rate.
        v_src_unit_price := COALESCE((v_svc_price_map->>(
            SELECT (value->>'customer_id') FROM jsonb_array_elements(v_vector) AS value
             ORDER BY (value->>'micro_pct')::bigint DESC, value->>'customer_id' ASC LIMIT 1))::bigint, 0);
        v_base_source := COALESCE(v_base_source, 'service_default');
      END IF;
    ELSIF v_line_kind = 'chemical' THEN
      -- R8 (Option B — Mason 2026-07-18): resolve the price SERVER-SIDE and price EACH
      -- co-owner's share at THAT customer's OWN tier (manual override → field quote apply to
      -- everyone; only the tier fallback differs per customer — exactly like the live per-child
      -- field-app save). Also convert the applied quantity rate-unit → product sold unit.
      DECLARE
        v_chem_manual bigint  := NULL;
        v_rep_tier    integer;
        v_rep_cust    uuid;
        v_inv_unit    text;
        v_form        text;
        v_priced_qty  numeric;
        v_price_res   jsonb;
        v_chem_res_map jsonb;  -- KI-81: customer_id -> that customer's own resolver result (price + source)
        v_rate_unit   text := NULLIF(btrim(coalesce(v_line->>'rate_unit', '')), '');
      BEGIN
        IF v_product_id IS NULL THEN
          RAISE EXCEPTION 'SPLIT_CHEMICAL_NO_PRODUCT: chemical line % requires product_id', v_idx
            USING ERRCODE = 'invalid_parameter_value';
        END IF;
        IF v_src_qty IS NULL OR v_src_qty <= 0 THEN
          RAISE EXCEPTION 'SPLIT_CHEMICAL_NO_QUANTITY: chemical line % requires source_quantity > 0', v_idx
            USING ERRCODE = 'invalid_parameter_value';
        END IF;

        -- Honor a caller price ONLY as an explicit manual override (a single negotiated price
        -- for the whole line — applies to every co-owner).
        IF COALESCE((v_line->>'manual_override')::boolean, false) THEN
          -- Codex round-5 P1: require a POSITIVE manual price server-side (the editor rejects
          -- <=0 / sci-notation, but a direct or modified-client RPC call could otherwise create a
          -- free or negative chemical line despite the UI invariant).
          IF v_src_unit_price IS NULL OR v_src_unit_price <= 0 THEN
            RAISE EXCEPTION 'SPLIT_CHEMICAL_OVERRIDE_PRICE_REQUIRED: manual_override set but source_unit_price_cents is missing or not positive on chemical line %', v_idx
              USING ERRCODE = 'invalid_parameter_value';
          END IF;
          v_chem_manual := v_src_unit_price;
        END IF;

        -- Product units for the rate -> pricing-unit conversion, plus the server-resolved
        -- unit COST (Codex P1 #3). current_cost is dollars per the product's inventory (sold)
        -- unit — the SAME unit as the priced quantity below — so per-unit cents = round(*100),
        -- exactly like _snapshot_order_item_cost and the parked save_invoice.
        SELECT p.inventory_unit, p.product_form,
               COALESCE(round(p.current_cost * 100)::bigint, 0)
          INTO v_inv_unit, v_form, v_line_unit_cost
          FROM products p WHERE p.id = v_product_id;

        -- Per-customer price map (Option B): each billing-set member priced at their OWN
        -- assigned_tier, and from their OWN sent quote only (KI-81, Mason 2026-11-17). resolve_field_app_chemical_price() naturally makes manual/quote shared
        -- (tier-independent) and only the tier fallback per-customer, so a manual/quote line
        -- yields identical prices for everyone (calculator collapses to source_lr) while a
        -- pure-tier line prices each co-owner at their own tier (calculator per_person).
        SELECT COALESCE(jsonb_object_agg(
                 m.cust,
                 resolve_field_app_chemical_price(
                    v_product_id, ARRAY(SELECT jsonb_array_elements_text(v_member_fields -> m.cust)::uuid),
                    COALESCE((SELECT c.assigned_tier FROM customers c WHERE c.id = m.cust::uuid), 1),
                    v_chem_manual, CASE WHEN m.cust = ANY (COALESCE(v_caller_override, '{}'::text[])) THEN '{}'::uuid[] ELSE ARRAY[m.cust::uuid] END,  -- KI-81: a typed per-person price skips their quote
                    -- KI-81: on the date this grower's child invoice carries (the job's date first).
                    COALESCE(v_job_app_date, (p_invoice->>'invoice_date')::date,
                             (SELECT i.invoice_date FROM invoices i
                               WHERE i.field_app_billing_set_id = v_set_id AND i.customer_id = m.cust::uuid AND i.deleted_at IS NULL
                                 AND i.status IN ('draft', 'unposted')  -- the child PASS 2 reuses; else a new one dated today
                               ORDER BY i.invoice_date DESC LIMIT 1),
                             (now() AT TIME ZONE 'America/Chicago')::date)
                  )), '{}'::jsonb)
          INTO v_chem_res_map
          FROM unnest(v_members) AS m(cust);
        -- KI-81 (Codex PR review): one grower may bill their own quote while another bills tier, so
        -- keep each grower's OWN price source too; PASS 2 records it on their share and invoice line.
        SELECT COALESCE(jsonb_object_agg(r.key, (r.value->>'unit_price_cents')::bigint), '{}'::jsonb),
               jsonb_object_agg(r.key, r.value->>'price_source')
          INTO v_chem_price_map, v_svc_source_map
          FROM jsonb_each(v_chem_res_map) AS r;

        -- Codex round-11 P1: reject an UNRESOLVED chemical price. Without a manual override, if any
        -- co-owner's resolved price (field quote → their assigned tier) is NULL or <= 0, the line would
        -- bill $0, be flagged suppressed_zero_total, and STILL post — consuming inventory + RUP records
        -- with NO receivable and no operator signal. Require a real positive price for EVERY member. A
        -- manual override (already validated > 0 above) resolves the same for everyone, so it passes.
        IF v_chem_manual IS NULL AND EXISTS (
          SELECT 1 FROM unnest(v_members) AS m(cust)
           WHERE COALESCE((v_chem_price_map->>m.cust)::bigint, 0) <= 0
             AND NOT (m.cust = ANY (COALESCE(v_caller_override, '{}'::text[])))  -- KI-81: their typed price bills
        ) THEN
          RAISE EXCEPTION 'SPLIT_CHEMICAL_PRICE_UNRESOLVED: % has no price for %. Correct the quote there, or ask an admin to set the product''s list price, then save again.',
            COALESCE((SELECT p.product_name FROM products p WHERE p.id = v_product_id), 'A product'),
            (SELECT string_agg(c.farm_name, ' and ' ORDER BY c.farm_name) FROM unnest(v_members) AS m(cust) JOIN customers c ON c.id = m.cust::uuid
              WHERE COALESCE((v_chem_price_map->>m.cust)::bigint, 0) <= 0 AND NOT (m.cust = ANY (COALESCE(v_caller_override, '{}'::text[]))))
            USING ERRCODE = 'invalid_parameter_value';
        END IF;
        -- Below cost at a farm's own price: refused here by name. The lines' own check refuses it too, but knows no farm.
        IF v_chem_manual IS NULL AND EXISTS (
          SELECT 1 FROM unnest(v_members) AS m(cust), products p
           WHERE p.id = v_product_id AND (v_chem_price_map->>m.cust)::bigint < ROUND(p.current_cost * 100) AND NOT (m.cust = ANY (COALESCE(v_caller_override, '{}'::text[])))) THEN
          RAISE EXCEPTION 'SPLIT_CHEMICAL_BELOW_COST: The price of % for % is below cost. Correct the farm''s quote or price level, or the product''s cost if that is wrong, then save again.',
            COALESCE((SELECT p.product_name FROM products p WHERE p.id = v_product_id), 'A product'),
            (SELECT string_agg(c.farm_name, ' and ' ORDER BY c.farm_name) FROM unnest(v_members) AS m(cust) JOIN customers c ON c.id = m.cust::uuid JOIN products p ON p.id = v_product_id
              WHERE (v_chem_price_map->>m.cust)::bigint < ROUND(p.current_cost * 100) AND NOT (m.cust = ANY (COALESCE(v_caller_override, '{}'::text[]))))
            USING ERRCODE = 'P0001';
        END IF;

        -- Representative line base (display + the calculator's default price): the largest-share
        -- owner's price. The MONEY comes from the per-customer overrides injected below, not this.
        v_rep_cust := (
           SELECT (value->>'customer_id')::uuid
             FROM jsonb_array_elements(v_vector) AS value
            ORDER BY (value->>'micro_pct')::bigint DESC, value->>'customer_id' ASC
            LIMIT 1);
        SELECT c.assigned_tier INTO v_rep_tier
          FROM customers c
         WHERE c.id = v_rep_cust;
        v_price_res      := resolve_field_app_chemical_price(
                              v_product_id, ARRAY(SELECT jsonb_array_elements_text(v_member_fields -> v_rep_cust::text)::uuid),
                              COALESCE(v_rep_tier, 1), v_chem_manual, CASE WHEN v_rep_cust::text = ANY (COALESCE(v_caller_override, '{}'::text[])) THEN '{}'::uuid[] ELSE ARRAY[v_rep_cust::text::uuid] END,
                              COALESCE(v_job_app_date, (p_invoice->>'invoice_date')::date,
                             (SELECT i.invoice_date FROM invoices i
                               WHERE i.field_app_billing_set_id = v_set_id AND i.customer_id = v_rep_cust AND i.deleted_at IS NULL
                                 AND i.status IN ('draft', 'unposted')
                               ORDER BY i.invoice_date DESC LIMIT 1),
                             (now() AT TIME ZONE 'America/Chicago')::date));
        v_src_unit_price := (v_price_res->>'unit_price_cents')::bigint;
        v_base_source    := v_price_res->>'price_source';

        -- Convert applied qty (rate unit) -> product sold unit so price x qty is per the
        -- SAME unit (the live 128x guard). No inventory_unit -> identity (price as entered).
        -- #1990 Sol: a product with no sold unit has no unit its price is per (the sent-quote check reads unit_size,
        -- this would price the rate unit), so refuse it like the single-owner save.
        IF COALESCE(v_inv_unit, '') !~ '[[:alnum:]]' THEN
          RAISE EXCEPTION 'FIELD_APP_UNIT_UNCONVERTIBLE: chemical line % — the product has no sold unit. Fix this product''s units before invoicing.', v_idx
            USING ERRCODE = 'invalid_parameter_value';
        END IF;
        v_priced_qty := field_app_priced_quantity(
                          v_src_qty, v_rate_unit, COALESCE(v_inv_unit, v_rate_unit), v_form);
        IF v_priced_qty IS NULL THEN
          RAISE EXCEPTION 'FIELD_APP_UNIT_UNCONVERTIBLE: chemical line % — rate unit "%" does not convert to the product''s sold unit "%". Fix this product''s units before invoicing.',
            v_idx, coalesce(v_rate_unit, '<none>'), COALESCE(v_inv_unit, v_rate_unit, '<none>')
            USING ERRCODE = 'invalid_parameter_value';
        END IF;
        v_src_qty := round(v_priced_qty, 4);
        -- Quantity is now in the pricing (sold) unit; show that unit on the invoice line
        -- so the displayed quantity and its unit label agree.
        v_eff_rate_unit := COALESCE(v_inv_unit, v_rate_unit);
      END;
    ELSE
      -- flat_fee / fuel_surcharge: bill from source_flat_cents; unit price is 0.
      -- Codex round-5 P1: require a POSITIVE amount server-side. The editor rejects <=0
      -- ("credits aren't supported here yet"), but a direct RPC call must not create a free or
      -- negative flat charge (a negative flat_cents would post a CHARGE the operator never saw).
      IF v_src_flat IS NULL OR v_src_flat <= 0 THEN
        RAISE EXCEPTION 'SPLIT_FLAT_CENTS_REQUIRED: source_flat_cents must be a positive amount for % line %', v_line_kind, v_idx
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
      v_src_unit_price := COALESCE(v_src_unit_price, 0);
      v_base_source    := 'flat';
    END IF;

    INSERT INTO field_app_billing_lines (
      billing_set_id, line_kind, product_id, application_service_id, description,
      source_quantity, source_acres, source_unit_price_cents, sort_order
    ) VALUES (
      v_set_id, v_line_kind, v_product_id, v_app_service_id, v_line_desc,
      -- Codex round-4 P2 #10: persist the source applied-acre basis alongside the quantity.
      -- Service lines bill on acres (source_quantity is NULL for them), so without this a
      -- post-time verifier had no acre basis for a service line. Now every line records both.
      v_src_qty, v_src_acres, v_src_unit_price, v_idx
    ) RETURNING id INTO v_line_id;

    -- Build the calculator share vector. If the caller omitted 'shares' the line
    -- uses the default vector; otherwise each share may override micro_pct/price
    -- (a null micro_pct on a field_default share is filled from the default map).
    IF v_line ? 'shares' AND jsonb_typeof(v_line->'shares') = 'array'
       AND jsonb_array_length(v_line->'shares') > 0 THEN
      SELECT jsonb_agg(jsonb_build_object(
               'customer_id', s->>'customer_id',
               'micro_pct',
                 CASE WHEN s->'micro_pct' IS NOT NULL AND jsonb_typeof(s->'micro_pct') <> 'null'
                      THEN (s->>'micro_pct')::bigint
                      ELSE (v_micro_map->>(s->>'customer_id'))::bigint END,
               'split_mode', COALESCE(s->>'split_mode', 'field_default'),
               'price_mode', COALESCE(s->>'price_mode', 'default'),
               'override_unit_price_cents', s->'override_unit_price_cents'
             ))
        INTO v_shares
        FROM jsonb_array_elements(v_line->'shares') AS s;
    ELSE
      SELECT jsonb_agg(jsonb_build_object(
               'customer_id', v->>'customer_id',
               'micro_pct',   (v->>'micro_pct')::bigint,
               'split_mode',  'field_default',
               'price_mode',  'default'
             ))
        INTO v_shares
        FROM jsonb_array_elements(v_vector) AS v;
    END IF;

    -- Option B (chemical): price each share at that customer's OWN resolved price from the map,
    -- UNLESS the caller already set an explicit per-person override (a manual draft adjustment,
    -- which wins). The override slot is how per-person prices reach the calculator. Uniform-price
    -- lines are then routed round-once via the penny guard below (source_lr); genuinely mixed
    -- per-customer prices use the calculator's per_person path (exact to its own SUM).
    IF COALESCE(v_chem_price_map, v_svc_price_map) IS NOT NULL THEN
      SELECT jsonb_agg(
               CASE
                 WHEN s->>'price_mode' = 'override'
                      AND s->'override_unit_price_cents' IS NOT NULL
                      AND jsonb_typeof(s->'override_unit_price_cents') <> 'null'
                 THEN s
                 ELSE jsonb_set(
                        jsonb_set(s, '{price_mode}', '"override"'::jsonb),
                        '{override_unit_price_cents}',
                        to_jsonb((COALESCE(v_chem_price_map, v_svc_price_map)->>(s->>'customer_id'))::bigint))
               END)
        INTO v_shares
        FROM jsonb_array_elements(v_shares) AS s;

      -- Penny guard: when EVERY co-owner ends up at the SAME effective price (a manual/quote
      -- line, all-same-tier, OR a uniform manual per-person adjustment that differs from the
      -- representative), align the calculator's source price to that shared value so it routes
      -- through the round-once source_lr path (penny-exact to a single parent total) instead of
      -- per_person (which can differ by up to n-1 cents on the group total). Mixed prices keep
      -- per_person. Adversarial LOW, 2026-07-18.
      SELECT CASE WHEN count(DISTINCT (s->>'override_unit_price_cents')::bigint) = 1
                  THEN max((s->>'override_unit_price_cents')::bigint) END
        INTO v_uniform_price
        FROM jsonb_array_elements(v_shares) AS s
       WHERE s->>'override_unit_price_cents' IS NOT NULL;
      -- Codex round-7 P2: preserve the RESOLVED representative base BEFORE the uniform penny guard may
      -- overwrite v_src_unit_price with a (uniform) caller override. An 'override' share's AUDITED base
      -- must stay the true tier/quote/service base, not the override value — otherwise the audit reads
      -- as if the override equalled the base and the real tier/quote/service price is lost.
      v_repr_base_price := v_src_unit_price;
      IF v_uniform_price IS NOT NULL THEN
        v_src_unit_price := v_uniform_price;
      END IF;
    ELSE
      v_repr_base_price := v_src_unit_price;
    END IF;

    -- Every line's customer set must EXACTLY equal the billing-set members (spec §3).
    SELECT array_agg(value->>'customer_id' ORDER BY value->>'customer_id')
      INTO v_line_customers
      FROM jsonb_array_elements(v_shares) AS value;
    IF v_line_customers IS DISTINCT FROM v_members THEN
      RAISE EXCEPTION 'SPLIT_LINE_MEMBER_MISMATCH: line % customers do not equal the billing-set members', v_idx
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    -- The single shared engine — preview and save both call this exact function.
    v_calc := compute_line_split_allocation(jsonb_build_object(
      'billing_line_id',         v_line_id::text,
      'line_kind',               v_line_kind,
      'source_quantity',         v_src_qty,
      'source_acres',            v_src_acres,
      'source_unit_price_cents', v_src_unit_price,
      'source_flat_cents',       v_src_flat,
      'base_price_source',       v_base_source,
      'shares',                  v_shares
    ));

    -- Persist the canonical source-line total for the invariant check. Fable-adversarial MED: also
    -- re-persist source_unit_price_cents to the price the money ACTUALLY used — the billing line was
    -- INSERTed with the representative resolved price, but the uniform-override penny guard above may
    -- have re-pointed v_src_unit_price (e.g. a uniform per-person override that differs from the base),
    -- leaving the audit row's price × source inconsistent with its own source_line_cents.
    UPDATE field_app_billing_lines
       SET source_line_cents = (v_calc->>'source_line_cents')::bigint,
           source_unit_price_cents = v_src_unit_price
     WHERE id = v_line_id;

    -- #G (Codex round-2 P1): allocate the ONE canonical line COGS across co-owners with the
    -- SAME largest-remainder rule used for revenue, so the group total_cost ties EXACTLY to
    -- unit_cost x source — no per-child independent-rounding drift of up to n-1 cents. The
    -- line's micro_pct weights already sum to 100000000 (enforced by the invariant), so
    -- _lr_allocate_int sums the shares to v_line_cogs exactly. Zero cost => all-zero shares.
    v_line_cogs := CASE
      WHEN v_line_kind = 'service'  THEN safe_cents_qty(v_line_unit_cost, COALESCE(v_src_acres, 0))
      WHEN v_line_kind = 'chemical' THEN safe_cents_qty(v_line_unit_cost, COALESCE(v_src_qty, 0))
      ELSE 0 END;
    SELECT jsonb_agg(jsonb_build_object('customer_id', a->>'customer_id',
                                        'weight', (a->>'micro_pct')::bigint))
      INTO v_cogs_weights
      FROM jsonb_array_elements(v_calc->'allocations') AS a;
    SELECT jsonb_object_agg(x->>'customer_id', (x->>'amount')::bigint)
      INTO v_cogs_map
      FROM jsonb_array_elements(public._lr_allocate_int(v_line_cogs, v_cogs_weights)) AS x;

    v_line_plans := v_line_plans || jsonb_build_array(jsonb_build_object(
      'billing_line_id', v_line_id::text,
      'line_kind',       v_line_kind,
      'product_id',      v_product_id,
      'description',     v_line_desc,
      'rate_unit',       v_eff_rate_unit,
      'sort_order',      v_idx,
      'unit_cost_cents', v_line_unit_cost,   -- per-unit COGS (Codex P1 #3)
      'cogs_by_customer', v_cogs_map,        -- LR-allocated per-child COGS (Codex r2 #G)
      'per_customer_priced', (COALESCE(v_chem_price_map, v_svc_price_map) IS NOT NULL), -- Option B (#M)
      'caller_override_custs', COALESCE(to_jsonb(v_caller_override), '[]'::jsonb),       -- genuine overrides (#M)
      'repr_base_unit_price_cents', v_repr_base_price,   -- resolved representative base for the override audit (Codex r7 P2)
      'resolved_price_map', COALESCE(v_chem_price_map, v_svc_price_map, '{}'::jsonb),    -- customer_id -> OWN resolved pre-override price (Codex r8 P2)
      'svc_source_map',  COALESCE(v_svc_source_map, '{}'::jsonb),  -- per-customer service source (#M)
      'reasons_map',     COALESCE(v_reasons_map, '{}'::jsonb),     -- split/price reasons (#L)
      'service_name',    CASE WHEN v_line_kind = 'service' THEN v_svc_name ELSE NULL END, -- Codex r2 #N (via v_svc_name: referencing the record here crashed service-less saves)
      'alloc',           v_calc
    ));
    v_line_hashes := v_line_hashes || jsonb_build_array(v_calc->>'vector_hash');
  END LOOP;

  -- ---- PASS 2: one child invoice per customer --------------------------------
  FOREACH v_cust IN ARRAY v_members
  LOOP
    v_customer_id := v_cust::uuid;
    SELECT farm_name INTO v_customer_name FROM customers WHERE id = v_customer_id;
    -- Display-only "primary grower" flag on the compat share row.
    v_is_primary := EXISTS (
      SELECT 1 FROM field_billing_defaults d
       WHERE d.field_id = ANY(v_field_ids)
         AND d.customer_id = v_customer_id
         AND d.is_primary);
    -- Compat share acres derived ONCE from the ownership vector × total applied acres
    -- (Codex P2 #9), independent of the billing lines — so it neither zeroes out on a
    -- no-service set nor double-counts across multiple service lines.
    v_cust_acres    := round(v_total_applied_acres
                             * COALESCE((v_micro_map->>v_cust)::numeric, 0) / 100000000.0, 2);
    -- Its own fields in the job's order, and their first crop: v_member_fields. A member with none mapped keeps the whole job's.
    SELECT COALESCE(array_agg(fl.field_name ORDER BY t.ord), v_inv_field_names),
           CASE WHEN count(*) = 0 THEN v_inv_crop_type
                ELSE (array_agg(fl.crop_type ORDER BY t.ord) FILTER (WHERE fl.crop_type IS NOT NULL))[1] END
      INTO v_cust_field_names, v_cust_crop_type
      FROM jsonb_array_elements(p_fields) WITH ORDINALITY AS t(fld, ord)
      LEFT JOIN fields fl ON fl.id = (t.fld->>'field_id')::uuid
     WHERE (v_member_fields -> v_cust) @> to_jsonb((t.fld->>'field_id')::uuid::text);

    -- sql-safety: exempt-registry — invoices.field_app_billing_set_id / send_disposition
    -- are created by the prior parked migration 20260718010000 (see file header).
    -- Reuse an existing child for this customer on re-save (preserves invoice_number
    -- + append-only snapshot history — adversarial F1 fix); INSERT only for a new customer.
    v_invoice_id := NULL;
    IF p_billing_set_id IS NOT NULL THEN
      -- Reuse only an EDITABLE (draft/unposted) child. Fable-adversarial BLOCKER: a child voided/
      -- cancelled via the live void_invoice stays attached to the set; reusing (reviving) it would be a
      -- forbidden voided->draft transition AND resurrect a dead invoice. Skip it — a fresh child is
      -- INSERTed below for this still-member customer; the terminal one stays as voided/cancelled history.
      SELECT id INTO v_invoice_id FROM invoices
       WHERE field_app_billing_set_id = v_set_id
         AND customer_id = v_customer_id
         AND deleted_at IS NULL
         AND status IN ('draft', 'unposted')
       LIMIT 1;
    END IF;

    IF v_invoice_id IS NULL THEN
      v_is_new_invoice := true;
      v_invoice_number := next_invoice_number('field_application');
      -- sql-safety: exempt-registry — invoices.field_app_billing_set_id is created by the prior
      -- parked migration 20260718010000 (not yet in the schema-registry); job_id / application_date
      -- / season are long-standing invoices columns (mirrors transfer_job_to_invoice).
      -- sql-safety: exempt-registry — field_app_billing_set_id is created by the parked migration
      -- 20260718010000 (not yet in the registry); field_names/crop_type/total_acres are long-standing
      -- invoices columns (20260219200000_invoice_statement_enrichment).
      INSERT INTO invoices (
        invoice_number, customer_id, invoice_type, status,
        invoice_date, salesman_id, header_notes, created_by,
        total_amount_cents, total_cost_cents,
        invoice_group_id, application_service_id, season,
        field_app_billing_set_id, job_id, application_date,
        field_names, crop_type, total_acres,   -- Codex r7 P2: denormalized field context for the combined list/PDFs
        applicator_name, vehicle_name           -- Codex r8 P2: source-job applicator/vehicle
      ) VALUES (
        v_invoice_number, v_customer_id, 'field_application', 'draft',
        COALESCE((p_invoice->>'invoice_date')::date, (now() AT TIME ZONE 'America/Chicago')::date),  -- fallback is the America/Chicago business date, never UTC (2026-09-03)
        v_salesman_id, p_invoice->>'header_notes', p_performed_by,
        0, 0,
        v_group_id, p_application_service_id, v_season,   -- season = job/invoice season (round-3 P1)
        -- job_id + application_date on EVERY child so field-invoice lists resolve Job # and the
        -- application date, not just the first child via jobs.invoice_id (round-3 P2).
        v_set_id, p_source_job_id, v_job_app_date,
        v_cust_field_names, v_cust_crop_type, v_cust_acres,
        v_inv_applicator_name, v_inv_vehicle_name
      ) RETURNING id INTO v_invoice_id;
    ELSE
      v_is_new_invoice := false;
      -- Load the existing invoice_number so it is never stale/null on a re-save (Codex P1 #8).
      SELECT invoice_number INTO v_invoice_number FROM invoices WHERE id = v_invoice_id;
      -- Keep status as-is (draft or unposted); a non-admin cannot reassign salesman.
      UPDATE invoices SET
        invoice_date           = COALESCE((p_invoice->>'invoice_date')::date, invoice_date),
        salesman_id            = CASE WHEN is_admin() THEN v_salesman_id ELSE salesman_id END,
        header_notes           = p_invoice->>'header_notes',
        application_service_id  = p_application_service_id,
        invoice_group_id       = v_group_id,
        season                 = v_season,               -- keep season in sync on re-save (round-3 P1)
        job_id                 = p_source_job_id,         -- round-3 P2 (frozen source job)
        application_date       = v_job_app_date,
        field_names            = v_cust_field_names,       -- Codex r7 P2: keep denormalized field context in sync on re-save
        crop_type              = v_cust_crop_type,
        total_acres            = v_cust_acres,
        applicator_name        = v_inv_applicator_name,    -- Codex r8 P2
        vehicle_name           = v_inv_vehicle_name,
        total_amount_cents     = 0,
        total_cost_cents       = 0,
        send_disposition       = 'normal',
        updated_at             = now()
      WHERE id = v_invoice_id;
    END IF;

    v_invoice_total := 0;
    v_invoice_cost  := 0;
    v_invoice_chem_profit := 0;   -- round-5 P1: this child's chemical profit (LR COGS), for commissions

    FOR v_plan IN SELECT * FROM jsonb_array_elements(v_line_plans)
    LOOP
      v_line_kind := v_plan->>'line_kind';
      -- this customer's allocation row for this line
      SELECT a INTO v_alloc_row
        FROM jsonb_array_elements(v_plan->'alloc'->'allocations') AS a
       WHERE a->>'customer_id' = v_cust;
      IF v_alloc_row IS NULL THEN
        RAISE EXCEPTION 'SPLIT_MISSING_ALLOCATION: customer % missing on line %', v_cust, v_plan->>'billing_line_id'
          USING ERRCODE = 'internal_error';
      END IF;

      v_qty         := (v_alloc_row->>'allocated_quantity')::numeric;
      v_acres_alloc := (v_alloc_row->>'allocated_acres')::numeric;

      -- #M (Codex round-2 P2) + #L reasons: decide each co-owner's AUDITED base price / source /
      -- mode. A co-owner's OWN resolved per-customer price (Option B) is their BASE with its real
      -- source and price_mode='default'; only a genuine caller-supplied manual per-person override
      -- is audited as an 'override' against the representative base. Non-Option-B lines keep the
      -- calculator's values verbatim. Reasons are captured when the operator supplied them.
      v_split_reason := NULLIF(v_plan->'reasons_map'->v_cust->>'split_reason', '');
      v_price_reason := NULLIF(v_plan->'reasons_map'->v_cust->>'price_reason', '');
      IF (v_plan->'caller_override_custs') ? v_cust THEN
        -- Codex round-7/8 P2: audit THIS customer's OWN resolved pre-override price (Option B), falling
        -- back to the resolved representative base (round-7) then the calculator base. Never the override
        -- value itself — the audit must document what the price WOULD have been before the override.
        v_share_base_price  := COALESCE((v_plan->'resolved_price_map'->>v_cust)::bigint,
                                        (v_plan->>'repr_base_unit_price_cents')::bigint,
                                        (v_alloc_row->>'base_unit_price_cents')::bigint);
        v_share_base_source := CASE WHEN v_line_kind IN ('service', 'chemical')
                                    THEN COALESCE(v_plan->'svc_source_map'->>v_cust, v_alloc_row->>'base_price_source')
                                    ELSE v_alloc_row->>'base_price_source' END;
        v_share_price_mode  := 'override';
      ELSIF COALESCE((v_plan->>'per_customer_priced')::boolean, false) THEN
        v_share_base_price  := (v_alloc_row->>'unit_price_cents')::bigint;        -- this co-owner's OWN price
        v_share_base_source := CASE WHEN v_line_kind IN ('service', 'chemical')
                                    THEN COALESCE(v_plan->'svc_source_map'->>v_cust, v_alloc_row->>'base_price_source')
                                    ELSE v_alloc_row->>'base_price_source' END;
        v_share_price_mode  := 'default';
      ELSE
        v_share_base_price  := (v_alloc_row->>'base_unit_price_cents')::bigint;
        v_share_base_source := v_alloc_row->>'base_price_source';
        v_share_price_mode  := v_alloc_row->>'price_mode';
      END IF;

      -- Map the AUDITED per-customer source onto the invoice_items.price_source
      -- convention set ('manual'|'quoted'|'tier'); the exact source is preserved
      -- on invoice_line_shares.base_price_source.
      v_item_price_source := CASE v_share_base_source
        WHEN 'quoted' THEN 'quoted'
        WHEN 'tier'   THEN 'tier'
        WHEN 'service_rate'    THEN 'tier'
        WHEN 'service_default' THEN 'tier'
        ELSE 'manual' END;

      -- #G (Codex round-2 P1): this co-owner's LR-allocated COGS share for the line, so the
      -- GROUP total_cost ties EXACTLY to the canonical unit_cost x source (no per-child
      -- independent-round drift of up to n-1 cents). The invoice_items.cost_cents keeps its
      -- display convention (#F): a chemical item carries PER-UNIT cost (PDF/detail render unit
      -- economics), a fee (service) item carries this EXTENDED share. The header total_cost
      -- accumulates the LR share below, so the group total is exact regardless.
      v_item_cost_cents := COALESCE((v_plan->'cogs_by_customer'->>v_cust)::bigint, 0);

      -- sql-safety: exempt-registry — invoice_items.billing_line_id is created by the prior parked
      -- migration 20260718010000 (not yet in the registry); unit_size/total_applied/total_applied_unit
      -- are long-standing invoice_items columns (20260219200000_invoice_statement_enrichment).
      -- Codex round-8 P1: the field-application PDF/email renders the price unit from unit_size and the
      -- applied quantity from total_applied/total_applied_unit. For a chemical child, mirror the canonical
      -- field-app item: unit_size = the pricing unit, total_applied = this co-owner's billed quantity in
      -- that unit. Service/flat leave them null (service bills per acre; flat is flat).
      INSERT INTO invoice_items (
        invoice_id, product_id, description,
        quantity, unit_price_cents, extended_cents, cost_cents,
        sort_order, acres, rate_unit,
        unit_size, total_applied, total_applied_unit,
        is_application_fee, price_source, billing_line_id
      ) VALUES (
        v_invoice_id, (v_plan->>'product_id')::uuid,
        COALESCE(NULLIF(v_plan->>'description', ''),
                 (SELECT product_name FROM products WHERE id = (v_plan->>'product_id')::uuid),
                 NULLIF(v_plan->>'service_name', ''),      -- Codex r2 #N: real service name, not literal 'Service'
                 initcap(v_line_kind)),
        CASE WHEN v_line_kind = 'service' THEN COALESCE(v_acres_alloc, 0)
             WHEN v_line_kind = 'chemical' THEN COALESCE(v_qty, 0)
             ELSE 1 END,
        (v_alloc_row->>'unit_price_cents')::bigint,
        (v_alloc_row->>'amount_cents')::bigint,     -- extended = authoritative allocation
        CASE WHEN v_line_kind = 'chemical' THEN (v_plan->>'unit_cost_cents')::bigint
             ELSE v_item_cost_cents END,            -- chemical: PER-UNIT; fee: EXTENDED LR share (#F/#G)
        (v_plan->>'sort_order')::int,
        v_acres_alloc,
        CASE WHEN v_line_kind = 'service' THEN 'acre' ELSE v_plan->>'rate_unit' END,
        CASE WHEN v_line_kind = 'chemical' THEN NULLIF(v_plan->>'rate_unit', '') END,   -- unit_size = pricing unit
        CASE WHEN v_line_kind = 'chemical' THEN COALESCE(v_qty, 0) END,                  -- total_applied = billed qty
        CASE WHEN v_line_kind = 'chemical' THEN NULLIF(v_plan->>'rate_unit', '') END,   -- total_applied_unit
        (v_line_kind = 'service'),
        v_item_price_source,
        (v_plan->>'billing_line_id')::uuid
      ) RETURNING id INTO v_item_id;

      INSERT INTO invoice_line_shares (
        billing_line_id, invoice_item_id, customer_id,
        split_mode, split_micro_pct, allocated_quantity, allocated_acres,
        base_unit_price_cents, base_price_source, price_mode,
        unit_price_cents, amount_cents,
        split_override_reason, price_override_reason,
        calculation_hash, vector_hash, created_by
      ) VALUES (
        (v_plan->>'billing_line_id')::uuid, v_item_id, v_customer_id,
        v_alloc_row->>'split_mode', (v_alloc_row->>'micro_pct')::bigint,
        v_qty, v_acres_alloc,
        v_share_base_price,          -- #M: co-owner's OWN resolved price is the audited base
        v_share_base_source,         -- #M: their own resolved source (service_rate/tier/...)
        v_share_price_mode,          -- #M: 'default' for resolved pricing, 'override' only for a real one
        (v_alloc_row->>'unit_price_cents')::bigint,
        (v_alloc_row->>'amount_cents')::bigint,
        v_split_reason, v_price_reason,   -- #L: captured reasons when the operator supplied them
        v_alloc_row->>'calculation_hash',
        v_plan->'alloc'->>'vector_hash',
        p_performed_by
      );

      v_invoice_total := v_invoice_total + (v_alloc_row->>'amount_cents')::bigint;
      -- #G: accumulate this co-owner's LR-allocated COGS share directly; the GROUP total_cost
      -- now ties EXACTLY to the canonical unit_cost x source (no per-child rounding drift).
      v_invoice_cost  := v_invoice_cost + v_item_cost_cents;
      -- Codex round-5 P1: chemical-line profit for commissions uses the SAME LR-allocated COGS
      -- (v_item_cost_cents), NOT a re-rounded cost*qty on the per-unit item cost. Only product-
      -- backed chemical lines count toward commission (fees/service/flat are excluded), mirroring
      -- transfer_job_to_invoice's chemical-only profit basis.
      IF v_line_kind = 'chemical' THEN
        v_invoice_chem_profit := v_invoice_chem_profit
          + ((v_alloc_row->>'amount_cents')::bigint - v_item_cost_cents);
      END IF;
    END LOOP;

    -- Stash this child's chemical profit (cents) for the commission mint below (round-5 P1).
    v_chem_profit_by_child := v_chem_profit_by_child
      || jsonb_build_object(v_invoice_id::text, v_invoice_chem_profit);

    v_send_disposition := CASE WHEN v_invoice_total = 0 THEN 'suppressed_zero_total' ELSE 'normal' END;

    UPDATE invoices
       SET total_amount_cents = v_invoice_total,
           total_cost_cents   = v_invoice_cost,
           send_disposition   = v_send_disposition,
           updated_at         = now()
     WHERE id = v_invoice_id;

    -- R2: keep the compatibility invoice_shares self-100% row (statements/year-end
    -- read invoice_shares.amount_cents). Do NOT drop as "redundant".
    INSERT INTO invoice_shares (
      invoice_id, customer_id, customer_name,
      split_percentage, acres, amount_cents,
      is_primary, sort_order, price_per_acre_cents, pricing_note
    ) VALUES (
      v_invoice_id, v_customer_id, v_customer_name,
      100.0, v_cust_acres, v_invoice_total,
      v_is_primary, 0, NULL, NULL
    );

    -- Append-only ledger: emit the 'invoice_created' row ONLY when this child was freshly
    -- INSERTed (Codex P1 #8). On a re-save we reuse the existing child, so a creation row
    -- here would duplicate the invoice's financial impact and (previously) carry a stale/null
    -- invoice_number. A re-save changes draft line detail only; no creation event is due.
    IF v_is_new_invoice THEN
      INSERT INTO financial_audit_log (
        operation_type, entity_type, entity_id, actor_role,
        new_values, total_impact_cents, description
      ) VALUES (
        'invoice_created', 'invoice', v_invoice_id,
        (SELECT role FROM profiles WHERE id = v_actor),
        jsonb_build_object('invoice_number', v_invoice_number,
                           'customer_id', v_customer_id,
                           'total_cents', v_invoice_total,
                           'send_disposition', v_send_disposition),
        v_invoice_total,
        'Per-line split field application invoice created'
      );
    END IF;

    v_invoice_ids := array_append(v_invoice_ids, v_invoice_id);
  END LOOP;

  -- ---- #E CONSUME THE SOURCE JOB (Codex round-2 P1) --------------------------
  -- Now that the child invoices exist, mark the source job invoiced exactly like
  -- transfer_job_to_invoice does, so the normal flow's "Job already invoiced" guard
  -- fires and the same work can never be billed twice. Idempotent on re-save (a job
  -- already 'invoiced' by THIS set is left as-is; the guard above already allowed it).
  IF p_source_job_id IS NOT NULL THEN
    -- Resolve the commission split exactly like transfer_job_to_invoice: the job's own
    -- creation-time snapshot, else the parent quote's split, else the customer default (only
    -- pre-U8 jobs reach the fallback). v_job was loaded FOR UPDATE in the #E guard above.
    v_commission_split := v_job.commission_split;
    IF v_commission_split IS NULL THEN
      IF v_job.quote_id IS NOT NULL THEN
        SELECT q.commission_split INTO v_commission_split FROM quotes q WHERE q.id = v_job.quote_id;
      ELSE
        SELECT c.default_commission_split INTO v_commission_split FROM customers c WHERE c.id = v_job.customer_id;
      END IF;
    END IF;

    -- Consume the job: flip completed->invoiced, set the anchor invoice_id, AND persist the resolved
    -- split — ALL IN ONE statement while OLD.status='completed'. The live enforce_billed_job_immutability
    -- trigger early-returns for a not-yet-billed job, so this is the ONLY point a non-admin may set
    -- invoice_id (drift B1); it is exactly the single-statement shape of transfer_job_to_invoice.
    -- Idempotent: no-ops on re-save (status already 'invoiced').
    UPDATE jobs SET status = 'invoiced', invoice_id = v_invoice_ids[1],
        commission_split = COALESCE(commission_split, v_commission_split, '{"splits":[]}'::jsonb)
     WHERE id = p_source_job_id AND status <> 'invoiced';

    -- Codex round-5 P2 / drift B1: on a RE-SAVE that dropped the member previously stored in
    -- jobs.invoice_id, the anchor now points at a cancelled, detached child — repoint it to a surviving
    -- current child (v_invoice_ids only ever holds current members). The job is already 'invoiced', so
    -- the immutability trigger would block a non-admin from changing invoice_id — use the SAME
    -- app.admin_override hatch that trigger sanctions for definer-flow writers (as transfer_invoice_to_job
    -- does), scoped tightly around JUST this repoint, and ONLY when the stored anchor is no longer a live
    -- member child (a no-op when it is unchanged — the common re-save case, no override needed).
    IF NOT EXISTS (
      SELECT 1 FROM invoices i
       WHERE i.id = (SELECT j.invoice_id FROM jobs j WHERE j.id = p_source_job_id)
         AND i.field_app_billing_set_id = v_set_id
         AND i.deleted_at IS NULL AND i.status <> 'cancelled'
    ) THEN
      PERFORM set_config('app.admin_override', 'true', true);
      UPDATE jobs SET invoice_id = v_invoice_ids[1] WHERE id = p_source_job_id;
      PERFORM set_config('app.admin_override', 'false', true);
    END IF;

    -- application_records has no billed-immutability guard (triggers live only on jobs / job_applied_
    -- records) — repoint it unconditionally to the surviving anchor, matching live transfer_job_to_invoice.
    UPDATE application_records SET invoice_id = v_invoice_ids[1]
     WHERE source_type = 'job' AND source_id = p_source_job_id;

    -- ---- Per-child commissions (Codex round-4 P1) ----------------------------
    -- Mirror transfer_job_to_invoice's PER-OWNER GROUP path: each child invoice mints
    -- commissions on ITS OWN chemical-line profit, so the sum across children equals the
    -- whole job's chemical profit and each recipient is paid per invoice they touch. A
    -- split job billed here previously created NO commissions AND the status flip blocked
    -- the normal path from ever creating them.
    --
    -- Profit basis (Codex round-5 P1): each child's CHEMICAL profit accumulated in PASS 2 using the
    -- SAME largest-remainder-allocated COGS (v_item_cost_cents) that the header total_cost carries —
    -- NOT a re-rounded ROUND(cost × qty) on the per-unit item cost, which would drift on fractional
    -- child quantities (1¢/1u/50-50 rounds both 0.5¢ shares up to 1¢, understating profit). Service /
    -- flat / fee lines contribute 0. Sum across children == the whole job's chemical profit.
    --
    -- Re-save safe: a redraw rewrites every child's items (changing profit) and may DROP a member
    -- (whose child was orphan-cancelled above). The #E guard makes this job EXCLUSIVE to this set
    -- (it cannot be on another set or normally invoiced), so EVERY commission carrying this job_id
    -- belongs to this set — clear them ALL (including a dropped member's, which would otherwise leak
    -- a phantom pending commission on a cancelled invoice), then re-mint only for the current
    -- members. First REFUSE if any are already in an active payout batch or already paid (mirrors
    -- the U8 edit guards): the operator must void that commission payment before re-saving. On a
    -- first save there are none, so the guards pass and the clear is a no-op.
    IF EXISTS (
      SELECT 1 FROM commissions c
      JOIN commission_payment_items cpi ON cpi.commission_id = c.id
      JOIN commission_payments cp ON cp.id = cpi.commission_payment_id
      WHERE c.job_id = p_source_job_id AND c.status = 'pending' AND cp.status <> 'voided'
    ) THEN
      RAISE EXCEPTION 'JOB_HAS_BATCHED_COMMISSIONS: this split''s pending commissions are in an active payout batch — void that commission payment before re-saving';
    END IF;
    IF EXISTS (
      SELECT 1 FROM commissions c WHERE c.job_id = p_source_job_id AND c.status = 'paid'
    ) THEN
      RAISE EXCEPTION 'JOB_COMMISSIONS_PAID: this split''s commissions were already paid out — void that commission payment before re-saving';
    END IF;

    -- Fable-adversarial HIGH: SOFT-cancel (never hard-DELETE) the prior commissions, then re-mint.
    -- A hard DELETE FK-violates once any of the job's commissions were EVER in a payout batch — even a
    -- VOIDED one, which is exactly what JOB_HAS_BATCHED_COMMISSIONS tells the operator to do first
    -- (commission_payment_items.commission_id is NO ACTION and void_commission_payment leaves its cpi
    -- rows in place). Soft-cancel mirrors the live convention (delete_invoices / void_invoice cancel+zero
    -- commissions, never delete them) and preserves the audit trail. Re-mint below writes fresh rows.
    UPDATE commissions
       SET status = 'cancelled', commission_amount = 0, deleted_at = now()
     WHERE job_id = p_source_job_id AND deleted_at IS NULL;

    FOREACH v_child_id IN ARRAY v_invoice_ids
    LOOP
      -- Chemical profit for this child from the LR-allocated accumulator (cents -> dollars).
      v_child_profit := COALESCE((v_chem_profit_by_child->>v_child_id::text)::bigint, 0)::numeric / 100.0;

      SELECT customer_id INTO v_child_customer FROM invoices WHERE id = v_child_id;

      PERFORM _insert_commissions_for_job(
        p_source_job_id, v_child_id, v_child_customer,
        COALESCE(v_child_profit, 0), v_commission_split, (now() AT TIME ZONE 'America/Chicago')::date);
    END LOOP;
  END IF;

  -- ---- PASS 3: field snapshots for the group (Codex P1 #7) -------------------
  -- Grouped (multi-customer) field-app invoices carry their field/crop/acre snapshot at the
  -- GROUP level (invoice_id NULL, invoice_group_id set) — exactly how the live field-app save
  -- and the invoice-list panels read them. Without these, lists and PDFs show blank fields,
  -- crops, and zero acres. job_id carries source-job provenance AND satisfies fal_requires_parent
  -- when no invoice_id is present. The prior group's rows were cleared in the re-save block.
  INSERT INTO field_app_locations (
    invoice_group_id, job_id, field_id, applied_acres, total_acres, crop_type, sort_order
  )
  SELECT v_group_id, p_source_job_id, (t.fld->>'field_id')::uuid,
         (t.fld->>'applied_acres')::numeric,
         fl.total_acres, fl.crop_type, (t.ord - 1)::int
    FROM jsonb_array_elements(p_fields) WITH ORDINALITY AS t(fld, ord)
    LEFT JOIN fields fl ON fl.id = (t.fld->>'field_id')::uuid;

  -- ---- §5 INVARIANTS — check the STORED rows, never the allocator's self-report -
  FOR v_line_id, v_src_line_cents, v_line_src_qty IN
    SELECT id, source_line_cents, source_quantity
      FROM field_app_billing_lines WHERE billing_set_id = v_set_id
  LOOP
    SELECT COALESCE(SUM(amount_cents), 0),
           COALESCE(SUM(split_micro_pct), 0),
           count(DISTINCT customer_id),
           SUM(allocated_quantity)
      INTO v_sum_cents, v_sum_micro, v_line_member_count, v_sum_qty
      FROM invoice_line_shares WHERE billing_line_id = v_line_id;

    IF v_sum_cents IS DISTINCT FROM v_src_line_cents THEN
      RAISE EXCEPTION 'INVARIANT_CENTS: line % stored cents % <> source_line_cents %',
        v_line_id, v_sum_cents, v_src_line_cents USING ERRCODE = 'internal_error';
    END IF;
    IF v_sum_micro <> 100000000 THEN
      RAISE EXCEPTION 'INVARIANT_MICRO: line % micro_pct sum % <> 100000000', v_line_id, v_sum_micro
        USING ERRCODE = 'internal_error';
    END IF;
    IF v_line_member_count <> array_length(v_members, 1) THEN
      RAISE EXCEPTION 'INVARIANT_MEMBERS: line % has % customers, expected %',
        v_line_id, v_line_member_count, array_length(v_members, 1) USING ERRCODE = 'internal_error';
    END IF;
    -- quantity ties to source at 4dp when a source quantity was provided
    IF v_line_src_qty IS NOT NULL
       AND round(COALESCE(v_sum_qty, 0), 4) IS DISTINCT FROM round(v_line_src_qty, 4) THEN
      RAISE EXCEPTION 'INVARIANT_QTY: line % qty sum % <> source_quantity %',
        v_line_id, v_sum_qty, v_line_src_qty USING ERRCODE = 'internal_error';
    END IF;
  END LOOP;

  -- ---- RESULT + idempotency ---------------------------------------------------
  v_result := jsonb_build_object(
    'billing_set_id',     v_set_id,
    'invoice_group_id',   v_group_id,
    'invoice_ids',        to_jsonb(v_invoice_ids),
    'line_vector_hashes', v_line_hashes,
    'request_hash',       p_request_hash
  );

  INSERT INTO activity_feed (
    event_type, description, performed_by, related_entity_type, related_entity_id
  ) VALUES (
    'field_app_split_invoice_saved',
    'Per-line split field app billing set saved with ' || array_length(v_invoice_ids, 1) || ' invoice(s)',
    p_performed_by, 'invoice', v_invoice_ids[1]
  );

  -- Record the idempotency key (paired with the wrapper's check_idempotency; see the
  -- idempotency-body-check exemption note at the top — canonical wrapper/impl split).
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'save_field_app_split_invoice', v_result);
  END IF;

  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public._save_field_app_split_invoice_impl(uuid,uuid,jsonb,jsonb,jsonb,uuid,uuid,text,text) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. What a farm pays: its own quote, else its own level.
-- ---------------------------------------------------------------------------------------------------------------

-- A price level's price: a blank level 2 or 3 price falls back to level 1, as a field invoice made by hand reads it. NULL when there is none.
-- Dollars or cents, as given.
CREATE FUNCTION public._farm_level_price(p_level integer, p_tier1 numeric, p_tier2 numeric, p_tier3 numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(CASE p_level WHEN 2 THEN p_tier2 WHEN 3 THEN p_tier3 END, p_tier1)
$function$;
REVOKE ALL ON FUNCTION public._farm_level_price(integer,numeric,numeric,numeric) FROM PUBLIC, anon, authenticated, service_role;

-- A farm's own quote prices for a product on a day, in cents per stock unit, for each field asked: the same quotes and the same checks as a
-- field invoice made by hand (_field_app_sent_quote_price_cents above). But it never stops and takes no lock, because the bill preview reads
-- it: where that one refuses, unclear is true. A price is as sent also when save_quote recorded its change since (Mason, 2026-10-27): a lower one
-- by itself, a higher one with the grower's agreement ticked. No quote: no prices, and not unclear. A product quoted on only some of the farm's fields
-- is for the caller. Ask with one NULL field for a job with no fields: then only a quote that names no field counts.
CREATE FUNCTION public._farm_quote_prices(p_product_id uuid, p_customer_id uuid, p_field_ids uuid[], p_on date)
RETURNS TABLE(field_id uuid, prices bigint[], unclear boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_quote uuid; v_good uuid[] := '{}'; v_bad uuid[] := '{}'; v_blank constant text := ' ' || chr(9) || chr(10) || chr(13) || chr(160);
BEGIN
  FOR v_quote IN SELECT q.id FROM public.quotes q
    WHERE q.customer_id = p_customer_id AND public._field_app_quote_eligible(q, p_product_id, p_field_ids, p_on) ORDER BY q.id
  LOOP
    BEGIN
      PERFORM public._assert_quote_prices_as_sent(v_quote); v_good := v_good || v_quote;
    EXCEPTION WHEN raise_exception OR data_exception THEN v_bad := v_bad || v_quote;
    END;
  END LOOP;
  RETURN QUERY
  WITH line AS (
    -- Wrong: prices not as sent, a fraction of a cent, quoted or sent in a unit that is not the stock unit, or moved since it was sent.
    SELECT qs.field_id AS on_field, round(qi.price_per_unit * 100)::bigint AS price, qs.quote_id = ANY (v_bad) OR qi.price_per_unit <> round(qi.price_per_unit, 2)
           OR u.saved IS NULL OR u.sent IS NULL OR NOT public._unit_matches_stock_unit(u.saved, u.stock) OR NOT public._unit_matches_stock_unit(u.sent, u.stock)
           OR public._quote_item_sent_field_20270129(qi.quote_id, qi.id) IS DISTINCT FROM qs.field_id::text
           OR public._quote_line_other_unit(qi.quote_id, qi.id, qi.product_id, qi.price_per_unit, qi.price_unit) IS NOT NULL AS wrong
      FROM public.quote_sections qs JOIN public.quote_items qi ON qi.section_id = qs.id AND qi.quote_id = qs.quote_id JOIN public.products p ON p.id = qi.product_id
      CROSS JOIN LATERAL (SELECT NULLIF(btrim(qi.unit_size, v_blank), '') AS saved, NULLIF(btrim(public._quote_item_sent_unit_20270128(qi.quote_id, qi.id), v_blank), '') AS sent,
                                 COALESCE(NULLIF(btrim(p.inventory_unit), ''), p.unit_size) AS stock) u
     WHERE qs.quote_id = ANY (v_good || v_bad) AND public._quote_section_sets_price(qs, p_on) AND qi.product_id = p_product_id AND qi.price_per_unit >= 0
  ), sent AS MATERIALIZED (
    SELECT q.id, sv.sections FROM public.quotes q
      LEFT JOIN LATERAL (SELECT v.snapshot_data->'sections' AS sections FROM public.quote_versions v WHERE v.quote_id = q.id ORDER BY v.version_number DESC LIMIT 1) sv ON true
     WHERE q.customer_id = p_customer_id AND q.deleted_at IS NULL AND q.status IN ('sent','revised','accepted','expired','closed_by_application','closed_short')
       AND (q.created_at AT TIME ZONE 'America/Chicago')::date <= p_on AND public._sent_quote_sets_price(q.id, p_on)
  ), section AS MATERIALIZED (
    SELECT t.id, NULLIF(btrim(s.value->>'field_id'), '') AS on_field, s.value->'items' AS items
      FROM sent t CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(t.sections) = 'array' THEN t.sections ELSE '[]'::jsonb END) s(value)
  ), item AS MATERIALIZED (
    SELECT s.id, s.on_field, it.value FROM section s CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.items) = 'array' THEN s.items ELSE '[]'::jsonb END) it(value)
  ), unreadable AS (
    -- A sent version that cannot be read cannot show what was sent. An old one can lack the line's id: that matters for this product's lines only.
    SELECT EXISTS (SELECT 1 FROM sent t WHERE jsonb_typeof(t.sections) IS DISTINCT FROM 'array') OR EXISTS (SELECT 1 FROM section s WHERE jsonb_typeof(s.items) IS DISTINCT FROM 'array')
        OR EXISTS (SELECT 1 FROM item i WHERE jsonb_typeof(i.value) IS DISTINCT FROM 'object' OR NOT (i.value ? 'product_id') OR i.value->>'product_id' IS NULL
             OR (i.value->>'product_id' = p_product_id::text AND NOT (i.value ? 'quote_item_id'))) AS yes
  ), lost AS MATERIALIZED (
    -- Sent with this product on a quote that sets a price, but the line was moved, removed or swapped since.
    SELECT i.on_field FROM item i
     WHERE i.value->>'product_id' = p_product_id::text AND COALESCE(i.value->>'price_per_unit', '') ~ '^[0-9]+([.][0-9]+)?$'
       AND NOT EXISTS (SELECT 1 FROM public.quote_items qi JOIN public.quote_sections qs ON qs.id = qi.section_id AND qs.quote_id = qi.quote_id
                        WHERE qi.quote_id = i.id AND qi.id::text = i.value->>'quote_item_id' AND qi.product_id = p_product_id
                          AND qi.price_per_unit >= 0 AND qs.field_id::text IS NOT DISTINCT FROM i.on_field)
  )
  SELECT f.id, COALESCE(array_agg(DISTINCT l.price) FILTER (WHERE l.price IS NOT NULL), '{}'), COALESCE(bool_or(l.wrong), false) OR (SELECT u.yes FROM unreadable u)
         OR EXISTS (SELECT 1 FROM lost x WHERE x.on_field IS NULL OR x.on_field = f.id::text)
    FROM unnest(p_field_ids) AS f(id) LEFT JOIN line l ON l.on_field IS NULL OR l.on_field = f.id
   GROUP BY f.id;
END;
$function$;
REVOKE ALL ON FUNCTION public._farm_quote_prices(uuid,uuid,uuid[],date) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Tank jobs.
-- ---------------------------------------------------------------------------------------------------------------

-- What a tank job's sharing is worked out from: the kept passes, the tanks sprayed on them, what those held, and who pays in either split answer.
CREATE FUNCTION public._field_job_share_basis(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH passes AS MATERIALIZED (
    SELECT f.id AS record_field_id, f.applied_acres AS acres,
           COALESCE((SELECT sum(s.applied_acres) FROM public.job_applied_record_segments s WHERE s.record_field_id = f.id AND s.applied_acres > 0), 0) AS tank_acres
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
  ), segs AS MATERIALIZED (
    SELECT s.record_field_id, s.load_id, s.applied_acres AS acres FROM public.job_applied_record_segments s
     WHERE s.applied_acres > 0 AND s.record_field_id IN (SELECT p.record_field_id FROM passes p)
  ), tank_acres AS (
    -- Every job's kept acres on each of this job's tanks, as 2.5 counts them.
    SELECT s.load_id, sum(s.applied_acres) AS acres
      FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id = s.record_field_id
      JOIN public.job_applied_records r ON r.id = f.application_record_id
     WHERE r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres > 0 AND s.load_id IN (SELECT g.load_id FROM segs g)
     GROUP BY s.load_id
  )
  SELECT jsonb_build_object(
    'passes', COALESCE((SELECT jsonb_agg(to_jsonb(p)) FROM passes p), '[]'::jsonb),
    'segs', COALESCE((SELECT jsonb_agg(to_jsonb(g)) FROM segs g), '[]'::jsonb),
    'tank_acres', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM tank_acres t), '[]'::jsonb),
    'used', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM public._field_job_tank_used(ARRAY(SELECT DISTINCT g.load_id FROM segs g)) t), '[]'::jsonb),
    'pay', COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM public._field_job_payer_options(p_job_id) o), '[]'::jsonb))
$function$;
REVOKE ALL ON FUNCTION public._field_job_share_basis(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- How each of a basis's lines is shared: a weight per payer and field, by tank or by acres. The only place that decides it. The bill shares by
-- these, and only a payer with a weight above 0 pays for a product, so only they can raise a question about its price.
CREATE FUNCTION public._field_job_line_weights(p_basis jsonb, p_flip_field uuid)
RETURNS TABLE(kind text, product_id uuid, cs boolean, customer_id uuid, field_id uuid, weight numeric, by_tank boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH pay AS MATERIALIZED (
    SELECT o.record_field_id, o.field_id, o.acres, o.customer_id, o.product_share, o.application_share
      FROM jsonb_to_recordset(p_basis->'pay') AS o(record_field_id uuid, field_id uuid, acres numeric, customer_id uuid,
        product_share numeric, application_share numeric, in_use boolean, can_switch boolean)
     WHERE o.in_use <> (o.can_switch AND o.field_id IS NOT DISTINCT FROM p_flip_field)
  ), used AS MATERIALIZED (SELECT * FROM jsonb_to_recordset(p_basis->'used') AS t(load_id uuid, product_id uuid, customer_supplied boolean, used numeric)
  ), lines AS MATERIALIZED (SELECT * FROM jsonb_to_recordset(p_basis->'lines') AS l(kind text, product_id uuid, cs boolean, billed_as text)
  ), acre_weights AS (
    SELECT p.customer_id, p.field_id, sum(p.acres * p.product_share) AS product_acres, sum(p.acres * p.application_share) AS application_acres
      FROM pay p GROUP BY p.customer_id, p.field_id
  ), tank_weights AS MATERIALIZED (
    SELECT t.product_id, t.customer_supplied AS cs, p.customer_id, p.field_id,
           sum(g.acres::numeric(60,40) * t.used / ta.acres * p.product_share) AS weight
      FROM jsonb_to_recordset(p_basis->'segs') AS g(record_field_id uuid, load_id uuid, acres numeric)
      JOIN jsonb_to_recordset(p_basis->'tank_acres') AS ta(load_id uuid, acres numeric) ON ta.load_id = g.load_id JOIN used t ON t.load_id = g.load_id
      JOIN pay p ON p.record_field_id = g.record_field_id
     GROUP BY t.product_id, t.customer_supplied, p.customer_id, p.field_id
  ), by_tank AS MATERIALIZED (
    -- Acres again when any amount is unknown, a pass has no tank for some of its acres, or no tank held the product.
    SELECT l.product_id, l.cs FROM lines l
     WHERE l.kind = 'product' AND l.billed_as IN ('actual','typed')
       AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(p_basis->'passes') AS p(acres numeric, tank_acres numeric) WHERE p.tank_acres <> p.acres)
       AND NOT EXISTS (SELECT 1 FROM used t WHERE t.product_id = l.product_id AND t.customer_supplied = l.cs AND t.used IS NULL)
       AND EXISTS (SELECT 1 FROM tank_weights w WHERE w.product_id = l.product_id AND w.cs = l.cs AND w.weight > 0)
  )
  SELECT l.kind, l.product_id, l.cs, w.customer_id, w.field_id, w.weight, true
    FROM lines l JOIN by_tank b ON b.product_id = l.product_id AND b.cs = l.cs AND l.kind = 'product'
    JOIN tank_weights w ON w.product_id = l.product_id AND w.cs = l.cs
  UNION ALL
  SELECT l.kind, l.product_id, l.cs, a.customer_id, a.field_id, CASE WHEN l.kind = 'service' THEN a.application_acres ELSE a.product_acres END, false
    FROM lines l CROSS JOIN acre_weights a
   WHERE l.kind = 'service' OR NOT EXISTS (SELECT 1 FROM by_tank b WHERE b.product_id = l.product_id AND b.cs = l.cs)
$function$;
REVOKE ALL ON FUNCTION public._field_job_line_weights(jsonb,uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Who pays for each CRX product on a tank job now, and on which fields: only whom the bill shares it to.
CREATE FUNCTION public._field_job_product_payers(p_job_id uuid)
RETURNS TABLE(product_id uuid, customer_id uuid, field_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT w.product_id, w.customer_id, w.field_id
    FROM public._field_job_line_weights(public._field_job_share_basis(p_job_id) || jsonb_build_object('lines', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('kind', 'product', 'product_id', b.product_id, 'cs', false,
               'billed_as', CASE WHEN NOT b.flagged THEN 'planned' WHEN b.billable IS NOT NULL THEN b.choice END))
        FROM public._field_job_billed_quantities(p_job_id) b WHERE NOT b.cs), '[]'::jsonb)), NULL) w
   WHERE w.weight > 0
$function$;
REVOKE ALL ON FUNCTION public._field_job_product_payers(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- What everyone who pays for product on a tank job, in either split answer, pays by their own quote or level: a row per product, payer and
-- field. Both are read on the product's price day (the stored one, else the job's first spray day), the level as it is now. Closing the job stores
-- that day, as before: the job's first spray day for a product of the recipe, also one first put in a later tank, and for any other product the day it was first sprayed.
CREATE FUNCTION public._field_job_payer_prices(p_job_id uuid)
RETURNS TABLE(product_id uuid, customer_id uuid, field_id uuid, prices bigint[], unclear boolean, level_price bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT d.product_id, y.customer_id, q.field_id, q.prices, q.unclear,
         public._farm_level_price(c.assigned_tier, sn.tier1_price_cents, sn.tier2_price_cents, sn.tier3_price_cents)::bigint
    FROM (SELECT DISTINCT x.product_id FROM public._field_job_usage_detail(p_job_id) x WHERE NOT x.customer_supplied) d
    LEFT JOIN public.field_job_price_snapshots sn ON sn.job_id = p_job_id AND sn.product_id = d.product_id
    CROSS JOIN (SELECT p.customer_id, array_agg(DISTINCT p.field_id) AS fields FROM public._field_job_payer_options(p_job_id) p WHERE p.product_share > 0 GROUP BY p.customer_id) y
    JOIN public.customers c ON c.id = y.customer_id
    CROSS JOIN LATERAL public._farm_quote_prices(d.product_id, y.customer_id, y.fields, COALESCE(sn.captured_on, public._field_job_first_spray_day(p_job_id))) q
$function$;
REVOKE ALL ON FUNCTION public._field_job_payer_prices(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The prices the office can click: 20270504080000's body, with the quotes of every farm that pays for the product, and the job customer's level price.
CREATE OR REPLACE FUNCTION public._field_job_price_options(p_job_id uuid)
 RETURNS TABLE(product_id uuid, source text, quote_id uuid, quote_number text, quote_was_sent boolean, listed_cents numeric, listed_unit text, price_cents bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH prod AS (
    SELECT d.product_id, COALESCE(sn.captured_on, public._field_job_first_spray_day(p_job_id)) AS price_day,
           (SELECT public._farm_level_price(c.assigned_tier, sn.tier1_price_cents, sn.tier2_price_cents, sn.tier3_price_cents)::bigint
              FROM public.jobs j JOIN public.customers c ON c.id = j.customer_id WHERE j.id = p_job_id) AS unit_price_cents,
           sn.price_unit, p.inventory_unit, p.product_form::text AS form, p.unit_size
      FROM (SELECT DISTINCT x.product_id FROM public._field_job_usage_detail(p_job_id) x WHERE NOT x.customer_supplied) d
      JOIN public.products p ON p.id = d.product_id
      LEFT JOIN public.field_job_price_snapshots sn ON sn.job_id = p_job_id AND sn.product_id = d.product_id
  ), payer AS MATERIALIZED (SELECT y.product_id, y.customer_id, array_agg(y.field_id) AS fields FROM public._field_job_product_payers(p_job_id) y GROUP BY y.product_id, y.customer_id
  )
  SELECT DISTINCT pr.product_id, 'job', NULL::uuid, NULL::text, NULL::boolean, NULLIF(jc.price_per_unit_cents, 0)::numeric, jc.unit,
         public._field_job_stock_price(pr.product_id, jc.price_per_unit_cents, jc.unit)
    FROM prod pr JOIN public.job_chemicals jc ON jc.job_id = p_job_id AND jc.product_id = pr.product_id
     AND NOT COALESCE(jc.customer_supplied, false)
  UNION ALL
  SELECT DISTINCT pr.product_id, 'quote', q.id, q.quote_number, q.sent_at IS NOT NULL, qi.price_per_unit * 100,
         CASE WHEN qu.other IS NULL THEN qu.unit ELSE qu.unit||' or '||qu.other END, CASE WHEN qu.other IS NULL THEN qu.cents END
    FROM prod pr JOIN public.quote_items qi ON qi.product_id = pr.product_id
    JOIN public.quotes q ON q.id = qi.quote_id
     -- The job customer's quotes, and those of every farm that pays for this product.
     AND (q.customer_id = (SELECT j.customer_id FROM public.jobs j WHERE j.id = p_job_id) OR EXISTS (SELECT 1 FROM payer y WHERE y.product_id = pr.product_id AND y.customer_id = q.customer_id))
    -- The unit a saved quote line's price is per, read as the quote screen reads it (savedPriceUnit, src/lib/quoteCalc.ts).
    -- The line's own price unit must come to the same stock price. When it does not, either one can be the old label: a unit saved
    -- wrong before #3582, or a line re-priced after the product's stock unit changed. Then no price is offered and the office is asked.
    -- So must both units of the version the grower was last sent.
    CROSS JOIN LATERAL (SELECT u.unit, u.cents, (SELECT btrim(x.label)
        FROM (VALUES (1, qi.price_unit), (2, public._quote_item_sent_price_unit(qi.quote_id, qi.id)), (3, public._quote_item_sent_unit_20270128(qi.quote_id, qi.id))) x(n, label)
       WHERE NULLIF(btrim(x.label), '') IS NOT NULL AND public._field_job_stock_price(pr.product_id, qi.price_per_unit * 100, x.label) IS DISTINCT FROM u.cents
       ORDER BY x.n LIMIT 1) AS other
      FROM (SELECT n.unit, public._field_job_stock_price(pr.product_id, qi.price_per_unit * 100, n.unit) AS cents
              FROM (SELECT COALESCE(NULLIF(btrim(qi.unit_size), ''), NULLIF(btrim(pr.inventory_unit), ''),
                CASE WHEN pr.form NOT IN ('seed','each') THEN NULLIF(btrim(pr.unit_size), '') END, qi.price_unit) AS unit) n) u) qu
   WHERE q.deleted_at IS NULL AND q.status NOT IN ('declined','cancelled')
     AND (q.created_at AT TIME ZONE 'America/Chicago')::date <= pr.price_day
     -- After its expiry date only one that still sets that farm's price.
     AND (COALESCE(GREATEST(q.expires_at, q.chosen_expiry_date), pr.price_day) >= pr.price_day
       OR EXISTS (SELECT 1 FROM payer y JOIN public.quote_sections s ON s.id = qi.section_id AND public._quote_section_sets_price(s, pr.price_day) AND (s.field_id IS NULL OR s.field_id = ANY (y.fields))
                   WHERE y.product_id = pr.product_id AND y.customer_id = q.customer_id AND public._field_app_quote_eligible(q, pr.product_id, y.fields, pr.price_day)))
  UNION ALL
  SELECT pr.product_id, 'spray_day', NULL, NULL, NULL, pr.unit_price_cents, pr.price_unit, pr.unit_price_cents
    FROM prod pr WHERE pr.unit_price_cents > 0
$function$;
REVOKE ALL ON FUNCTION public._field_job_price_options(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Each product's price on a tank job: 20270504080000's body. The office's pick, else what its payers pay; the job's own price sets nothing.
CREATE OR REPLACE FUNCTION public._field_job_prices(p_job_id uuid)
 RETURNS TABLE(product_id uuid, status text, price_cents bigint, source text, source_quote_number text, pick_why text[], no_cost boolean, price_day date, stock_unit text, pick_id uuid, pick_reason text, picked_by uuid, picked_at timestamp with time zone, pick_lapsed boolean, cost_cents bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH prod AS (
    SELECT d.product_id, p.inventory_unit, p.current_cost, public._is_no_cost_item(p.id) AS no_cost,
           COALESCE(sn.captured_on, public._field_job_first_spray_day(p_job_id)) AS price_day,
           (sn.id IS NOT NULL AND lower(btrim(sn.price_unit)) IS DISTINCT FROM lower(btrim(p.inventory_unit)))
             OR EXISTS (SELECT 1 FROM public._field_job_tank_unit_changed(p_job_id) t WHERE t.product_id = p.id AND NOT t.customer_supplied) AS unit_changed
      FROM (SELECT DISTINCT x.product_id FROM public._field_job_usage_detail(p_job_id) x WHERE NOT x.customer_supplied) d
      JOIN public.products p ON p.id = d.product_id
      LEFT JOIN public.field_job_price_snapshots sn ON sn.job_id = p_job_id AND sn.product_id = d.product_id
  ), payer AS MATERIALIZED (
    -- Everyone the bill shares this product to: their own quote's price, else their level's. The job's own price sets nothing.
    SELECT w.product_id, w.customer_id, max(x.price) IS NOT NULL AS quoted, COALESCE(max(x.price), max(w.level_price)) AS price,
           bool_or(w.unclear) OR count(DISTINCT x.price) > 1 OR (bool_or(x.price IS NULL) AND bool_or(x.price IS NOT NULL)) AS unclear
      FROM public._field_job_payer_prices(p_job_id) w JOIN public._field_job_product_payers(p_job_id) y ON y.product_id = w.product_id AND y.customer_id = w.customer_id AND y.field_id = w.field_id
      LEFT JOIN LATERAL unnest(w.prices) AS x(price) ON true
     GROUP BY w.product_id, w.customer_id
  ), auto AS (
    -- auto_cents: the one price they all pay, NULL when their prices differ.
    SELECT p.*, COALESCE(a.unclear, false) AS unclear, COALESCE(a.missing, false) AS missing, a.top_cents,
           CASE WHEN a.prices = 1 AND NOT a.missing AND NOT a.unclear THEN a.top_cents END AS auto_cents,
           CASE WHEN a.prices = 1 AND NOT a.missing AND NOT a.unclear THEN CASE WHEN a.all_quoted THEN 'quote' WHEN NOT a.any_quoted THEN 'spray_day' END END AS auto_source
      FROM prod p LEFT JOIN (SELECT y.product_id, count(DISTINCT y.price) AS prices, bool_or(y.unclear) AS unclear, max(y.price) AS top_cents,
          bool_or(COALESCE(y.price, 0) <= 0) AS missing, bool_and(y.quoted) AS all_quoted, bool_or(y.quoted) AS any_quoted FROM payer y GROUP BY y.product_id) a ON a.product_id = p.product_id
  ), pick AS (
    SELECT DISTINCT ON (c.product_id) c.* FROM public.field_job_billing_choices c
     WHERE c.job_id = p_job_id AND c.kind = 'price' ORDER BY c.product_id, c.decided_at DESC, c.id DESC
  ), x AS (
    SELECT a.*, k.id AS k_id, k.value_cents, k.source AS k_source, k.source_quote_number AS k_quote, k.reason AS k_reason,
           k.decided_by AS k_by, k.decided_at AS k_at, k.choice = 'amount' AS k_amount,
           (k.choice = 'amount' AND k.customer_id = j.customer_id AND k.price_day IS NOT DISTINCT FROM a.price_day
             AND lower(btrim(k.stock_unit)) IS NOT DISTINCT FROM lower(btrim(a.inventory_unit))
             -- While the quantity itself waits for a decision, the $0 waits with it.
             AND (k.value_cents > 0 OR b.billable IS NULL OR k.quantity IS NOT DISTINCT FROM b.billable)) AS k_current,
           array_remove(ARRAY[
             -- A payer whose sent quotes do not give one price: never guessed.
             CASE WHEN a.unclear THEN 'payer_quotes'
             -- One payer has no price and another does: not "is this free?", which would be for everyone.
                  WHEN a.missing AND a.top_cents > 0 AND b.billable IS NOT NULL THEN 'payer_no_price' END], NULL) AS why
      FROM auto a JOIN public.jobs j ON j.id = p_job_id LEFT JOIN pick k ON k.product_id = a.product_id
      LEFT JOIN public._field_job_billed_quantities(p_job_id) b ON b.product_id = a.product_id AND NOT b.cs
  ), y AS (
    SELECT z.*, CASE WHEN z.unit_changed THEN 'unit_changed' WHEN z.no_cost OR z.k_current THEN 'ok'
                     WHEN cardinality(z.whys) > 0 THEN 'pick_needed' WHEN z.missing THEN 'no_price' ELSE 'ok' END AS st
      FROM (SELECT x.*, x.why || CASE WHEN x.top_cents > 0 AND x.k_amount AND x.value_cents = 0 AND NOT x.k_current THEN ARRAY['free_lapsed'] ELSE '{}'::text[] END AS whys FROM x) z
  )
  SELECT y.product_id, y.st,
         CASE WHEN y.st <> 'ok' THEN NULL WHEN y.no_cost THEN 0 WHEN y.k_current THEN y.value_cents ELSE y.auto_cents END,
         CASE WHEN y.st <> 'ok' THEN NULL WHEN y.k_current THEN y.k_source WHEN NOT y.no_cost THEN y.auto_source END,
         CASE WHEN y.st = 'ok' AND y.k_current THEN y.k_quote END,
         CASE WHEN y.no_cost THEN '{}'::text[] ELSE y.whys END, y.no_cost, y.price_day, y.inventory_unit,
         CASE WHEN y.k_current THEN y.k_id END, CASE WHEN y.k_current THEN y.k_reason END,
         CASE WHEN y.k_current THEN y.k_by END, CASE WHEN y.k_current THEN y.k_at END,
         COALESCE(y.k_amount AND NOT y.k_current, false),
         CASE WHEN y.current_cost::text NOT IN ('NaN','Infinity','-Infinity') AND y.current_cost = round(y.current_cost, 2)
               AND (y.current_cost > 0 OR (y.current_cost = 0 AND y.no_cost)) THEN (y.current_cost * 100)::bigint END
    FROM y
$function$;
REVOKE ALL ON FUNCTION public._field_job_prices(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The usage lines: 20270505030000's body, one condition.
CREATE OR REPLACE FUNCTION public._field_job_usage_lines(p_job_id uuid)
 RETURNS TABLE(product_id uuid, customer_supplied boolean, product_name text, unit text, planned numeric, actual numeric, flagged boolean, flag_reason text, decision_id uuid, decision_choice text, decision_quantity numeric, decision_reason text, decided_by uuid, decided_at timestamp with time zone, decision_current boolean, billable numeric, has_price boolean, zero_price_confirmed boolean, state text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT l.product_id, l.cs, p.product_name, p.inventory_unit, l.planned, l.actual, l.flagged,
         CASE WHEN NOT l.flagged THEN NULL WHEN l.planned IS NULL THEN 'planned_unknown' WHEN l.actual IS NULL THEN 'actual_unknown'
              WHEN l.planned = 0 THEN 'not_planned' ELSE 'off_plan' END,
         l.dec_id, l.choice, l.dec_qty, l.dec_reason, l.dec_by, l.dec_at, l.is_current, l.billable,
         -- 'ok' with no price is priced too: its payers' prices differ.
         COALESCE(pr.status IN ('pick_needed','unit_changed') OR pr.price_cents > 0 OR (pr.status = 'ok' AND pr.price_cents IS NULL), false),
         COALESCE(pr.status = 'ok' AND pr.price_cents = 0 AND l.billable > 0, false),
         md5(concat_ws('|', l.product_id::text, l.cs::text, COALESCE(l.planned::text, '-'), COALESCE(l.actual::text, '-'), COALESCE(l.dec_id::text, '-'),
           COALESCE(pr.price_day::text, '-'), (SELECT j.customer_id::text FROM public.jobs j WHERE j.id = p_job_id), COALESCE(p.inventory_unit, '-'),
           COALESCE((SELECT c.id::text FROM public.field_job_billing_choices c WHERE c.job_id = p_job_id AND c.kind = 'price' AND c.product_id = l.product_id
             AND NOT l.cs ORDER BY c.decided_at DESC, c.id DESC LIMIT 1), '-')))
    FROM public._field_job_billed_quantities(p_job_id) l JOIN public.products p ON p.id = l.product_id
    LEFT JOIN public._field_job_prices(p_job_id) pr ON pr.product_id = l.product_id AND NOT l.cs
   ORDER BY p.product_name, l.product_id, l.cs
$function$;
REVOKE ALL ON FUNCTION public._field_job_usage_lines(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- What a bill is worked out from: 20270507023000's body with each payer's own prices, read once with everything else. What the sharing needs is read by _field_job_share_basis.
CREATE OR REPLACE FUNCTION public._field_job_bill_basis(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH j AS (SELECT * FROM public.jobs WHERE id = p_job_id
  ), prices AS MATERIALIZED (SELECT * FROM public._field_job_prices(p_job_id)
  ), svc AS MATERIALIZED (SELECT * FROM public._field_job_service_rate(p_job_id)
  ), u AS (
    SELECT l.product_id, l.customer_supplied AS cs, l.product_name, l.unit,
           CASE WHEN l.customer_supplied THEN sp.quantity ELSE l.billable END AS qty,
           CASE WHEN l.customer_supplied THEN sp.billed_as
                WHEN NOT l.flagged THEN 'planned' WHEN l.billable IS NOT NULL THEN l.decision_choice END AS billed_as,
           CASE WHEN l.customer_supplied THEN 0 ELSE pr.price_cents END AS price,
           CASE WHEN l.customer_supplied THEN 'customer_supplied' ELSE pr.source END AS price_source,
           CASE WHEN NOT l.customer_supplied THEN pr.cost_cents END AS cost,
           COALESCE(pr.source = 'job' AND pr.pick_id IS NULL, false) AS unsaved, COALESCE(pr.no_cost, false) AS no_cost,
           -- Its price is a question however the job is split. A payer without one price of their own is found by the sharing, for each split.
           -- A $0 the office gave that no longer holds stays a question under the other split too.
           COALESCE(pr.status = 'unit_changed' OR 'free_lapsed' = ANY (pr.pick_why) OR (pr.status <> 'ok' AND pr.pick_lapsed
             AND (SELECT c.value_cents FROM public.field_job_billing_choices c WHERE c.job_id = p_job_id AND c.kind = 'price' AND c.product_id = l.product_id ORDER BY c.decided_at DESC, c.id DESC LIMIT 1) = 0), false) AS asked
      FROM public._field_job_usage_lines(p_job_id) l
      LEFT JOIN prices pr ON pr.product_id = l.product_id AND NOT l.customer_supplied
      LEFT JOIN public._field_job_supplied_amounts(p_job_id) sp ON sp.product_id = l.product_id AND l.customer_supplied
  ), lines AS (
    -- A customer-supplied amount too small to print shows 0.0001, never nothing (R7).
    -- An amount or quantity too large to be real is left blank: the job is then not complete and is never billed.
    SELECT 'product' AS kind, u.*, a.cents, a.units
      FROM u CROSS JOIN LATERAL public._field_job_line_amounts(p_job_id, u.product_id, u.cs, u.unit, u.billed_as, u.qty, u.price) a WHERE u.qty IS NULL OR u.qty > 0
    UNION ALL
    SELECT 'service', NULL, false, svc.service_name, 'ac', svc.acres, 'sprayed', svc.rate_cents, svc.source,
           (SELECT NULLIF(s.cost_per_acre_cents, 0)::bigint FROM public.application_services s WHERE s.id = svc.service_id), false, false, false,
           a.cents, a.units
      FROM svc CROSS JOIN LATERAL public._field_job_line_amounts(p_job_id, NULL, false, 'ac', 'sprayed', svc.acres, svc.rate_cents) a WHERE svc.billed AND svc.acres > 0
  )
  SELECT jsonb_build_object('customer_id', j.customer_id,
    'lines', COALESCE((SELECT jsonb_agg(to_jsonb(l)) FROM lines l), '[]'::jsonb),
    -- What each payer pays by their own quote or level, on each field, in either split answer. None for a price the office picked, which is
    -- everyone's, or a product always given at $0.
    'own', COALESCE((SELECT jsonb_agg(to_jsonb(o) ORDER BY o.product_id, o.customer_id, o.field_id) FROM public._field_job_payer_prices(p_job_id) o
      JOIN prices pr ON pr.product_id = o.product_id WHERE pr.pick_id IS NULL AND NOT pr.no_cost), '[]'::jsonb))
    || public._field_job_share_basis(p_job_id)
    FROM j
$function$;
REVOKE ALL ON FUNCTION public._field_job_bill_basis(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Each payer's lines from a basis: 20270505030000's body with each line shared at each payer's own price, by the weights of _field_job_line_weights.
CREATE OR REPLACE FUNCTION public._field_job_split_bill(p_basis jsonb, p_flip_field uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH j AS (SELECT (p_basis->>'customer_id')::uuid AS customer_id WHERE p_basis IS NOT NULL
  ), pay AS MATERIALIZED (
    SELECT o.record_field_id, o.field_id, o.acres, o.customer_id, o.product_share, o.application_share
      FROM jsonb_to_recordset(p_basis->'pay') AS o(record_field_id uuid, field_id uuid, acres numeric, customer_id uuid,
        product_share numeric, application_share numeric, in_use boolean, can_switch boolean)
     WHERE o.in_use <> (o.can_switch AND o.field_id IS NOT DISTINCT FROM p_flip_field)
  ), passes AS MATERIALIZED (SELECT * FROM jsonb_to_recordset(p_basis->'passes') AS p(record_field_id uuid, acres numeric, tank_acres numeric)
  ), lines AS MATERIALIZED (
    SELECT * FROM jsonb_to_recordset(p_basis->'lines') AS l(kind text, product_id uuid, cs boolean, product_name text, unit text, qty numeric,
      billed_as text, price bigint, price_source text, cost bigint, unsaved boolean, no_cost boolean, asked boolean, cents bigint, units bigint)
  ), acre_weights AS (
    SELECT p.customer_id, sum(p.acres * p.product_share) AS product_acres, sum(p.acres * p.application_share) AS application_acres
      FROM pay p GROUP BY p.customer_id
  ), split AS MATERIALIZED (SELECT * FROM public._field_job_line_weights(p_basis, p_flip_field)
  ), by_tank AS (SELECT DISTINCT s.product_id, s.cs FROM split s WHERE s.by_tank
  ), weights AS (SELECT s.kind, s.product_id, s.cs, s.customer_id, sum(s.weight) AS weight FROM split s GROUP BY s.kind, s.product_id, s.cs, s.customer_id
  ), own AS MATERIALIZED (
    -- One price per payer and product, read as a field invoice made by hand reads it: two quote prices, or a quote for some of their
    -- fields only, is never guessed. Only the fields they pay for this product on count. A row with no field is the price they were billed at. No rows: the line's one price is for everyone.
    SELECT o.product_id, o.customer_id, COALESCE(max(x.price), max(o.level_price)) AS price,
           bool_or(o.unclear) OR count(DISTINCT x.price) > 1 OR (bool_or(x.price IS NULL) AND bool_or(x.price IS NOT NULL)) AS unclear, bool_and(o.field_id IS NULL) AS billed
      FROM jsonb_to_recordset(p_basis->'own') AS o(product_id uuid, customer_id uuid, field_id uuid, prices bigint[], unclear boolean, level_price bigint)
      LEFT JOIN LATERAL unnest(o.prices) AS x(price) ON true
     WHERE o.field_id IS NULL OR EXISTS (SELECT 1 FROM split s WHERE s.kind = 'product' AND NOT s.cs AND s.product_id = o.product_id AND s.customer_id = o.customer_id AND s.field_id = o.field_id AND s.weight > 0)
     GROUP BY o.product_id, o.customer_id
  ), owed AS MATERIALIZED (
    -- Each payer's price for each line. NULL for all of them while the line's price is a question, or one of them has no price of their own.
    SELECT e.kind, e.product_id, e.cs, e.customer_id, e.unclear, e.unpriced,
           CASE WHEN NOT (e.asked OR bool_or(e.unpriced) OVER (PARTITION BY e.kind, e.product_id, e.cs)) THEN e.price END AS price
      FROM (SELECT w.kind, w.product_id, w.cs, w.customer_id, l.asked IS TRUE AS asked, COALESCE(o.unclear, false) AS unclear,
                   COALESCE(o.unclear OR (COALESCE(o.price, 0) <= 0 AND NOT o.billed), false) AS unpriced, CASE WHEN o.customer_id IS NOT NULL THEN o.price ELSE l.price END AS price
              FROM lines l JOIN weights w ON w.kind = l.kind AND w.product_id IS NOT DISTINCT FROM l.product_id AND w.cs = l.cs AND w.weight > 0
              LEFT JOIN own o ON o.product_id = l.product_id AND o.customer_id = w.customer_id AND l.kind = 'product' AND NOT l.cs) e
  ), part AS MATERIALIZED (
    -- The whole line is shared once at each price somebody pays, and each payer is billed from the sharing at theirs. So a line at one
    -- price is shared as before.
    SELECT l.kind, l.product_id, l.cs, l.product_name, l.unit, l.billed_as, r.price, l.price_source, x.customer_id, x.cents, x.units, l.units AS line_units
      FROM lines l CROSS JOIN j
      CROSS JOIN LATERAL (SELECT DISTINCT e.price FROM owed e WHERE e.kind = l.kind AND e.product_id IS NOT DISTINCT FROM l.product_id AND e.cs = l.cs) r
      CROSS JOIN LATERAL (SELECT CASE WHEN r.price IS NOT DISTINCT FROM l.price THEN l.cents
        ELSE (SELECT a.cents FROM public._field_job_line_amounts(NULL, l.product_id, l.cs, l.unit, l.billed_as, l.qty, r.price) a) END AS cents) t
      CROSS JOIN LATERAL public._field_job_share_line(
        ARRAY(SELECT w.customer_id FROM weights w WHERE w.kind = l.kind AND w.product_id IS NOT DISTINCT FROM l.product_id AND w.cs = l.cs ORDER BY w.customer_id),
        ARRAY(SELECT w.weight FROM weights w WHERE w.kind = l.kind AND w.product_id IS NOT DISTINCT FROM l.product_id AND w.cs = l.cs ORDER BY w.customer_id),
        j.customer_id, t.cents, l.units) x
      JOIN owed e ON e.kind = l.kind AND e.product_id IS NOT DISTINCT FROM l.product_id AND e.cs = l.cs AND e.customer_id = x.customer_id AND e.price IS NOT DISTINCT FROM r.price
     -- A priced line that rounds to no cents is not made.
     WHERE NOT COALESCE(r.price > 0 AND t.cents = 0, false)
  ), shared AS MATERIALIZED (
    -- A share worth no cent at one farm's price is in that farm's quantity, and can have a line of its own at its own price. It counts once: what is
    -- over the line's quantity comes off the biggest share. The money stays.
    SELECT p.kind, p.product_id, p.cs, p.product_name, p.unit, p.billed_as, p.price, p.price_source, p.customer_id, p.cents,
           CASE WHEN p.units > 0 AND min(p.price) OVER o < max(p.price) OVER o AND row_number() OVER (PARTITION BY p.kind, p.product_id, p.cs ORDER BY p.units DESC, p.customer_id) = 1
                THEN GREATEST(1, p.units - GREATEST(0, sum(p.units) OVER o - p.line_units))::bigint ELSE p.units END AS units
      FROM part p WINDOW o AS (PARTITION BY p.kind, p.product_id, p.cs)
  ), summed AS MATERIALIZED (
    -- The job's line: its amount is what its payers are billed. NULL while one of them has no amount yet.
    SELECT l.*, p.one_price, p.below, CASE WHEN p.one_price THEN l.cents WHEN p.known IS NOT TRUE THEN NULL ELSE p.cents END AS amount
      FROM lines l CROSS JOIN LATERAL (
        SELECT COALESCE(bool_and(e.price IS NOT DISTINCT FROM l.price AND NOT e.unclear), true) AS one_price,
               CASE WHEN count(*) = 0 THEN COALESCE(l.price < l.cost, false) ELSE COALESCE(bool_or(e.price < l.cost), false) END AS below,
               l.qty * max(e.price) < 1e15 AND bool_and(e.price IS NOT NULL) AS known, COALESCE(sum(s.cents), 0)::bigint AS cents
          FROM owed e LEFT JOIN shared s ON s.kind = e.kind AND s.product_id IS NOT DISTINCT FROM e.product_id AND s.cs = e.cs AND s.customer_id = e.customer_id
         WHERE e.kind = l.kind AND e.product_id IS NOT DISTINCT FROM l.product_id AND e.cs = l.cs) p
  ), line_fields AS MATERIALIZED (
    -- The fields each payer's own lines come from: for a line shared by tank, only where a tank that held the product was sprayed.
    SELECT DISTINCT s.customer_id, w.field_id
      FROM shared s JOIN split w ON w.kind = s.kind AND w.product_id IS NOT DISTINCT FROM s.product_id AND w.cs = s.cs AND w.customer_id = s.customer_id AND w.weight > 0
  ), done AS (
    SELECT NOT EXISTS (SELECT 1 FROM summed l WHERE l.units IS NULL OR (NOT l.cs AND l.amount IS NULL))
       AND NOT EXISTS (SELECT 1 FROM passes p WHERE NOT EXISTS (SELECT 1 FROM pay y WHERE y.record_field_id = p.record_field_id AND y.product_share > 0)
                         OR NOT EXISTS (SELECT 1 FROM pay y WHERE y.record_field_id = p.record_field_id AND y.application_share > 0)) AS complete
  )
  SELECT jsonb_build_object(
    'complete', d.complete,
    'total_cents', COALESCE((SELECT sum(s.cents) FROM shared s), 0),
    'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', l.kind, 'product_id', l.product_id, 'name', l.product_name,
        'customer_supplied', l.cs, 'unit', l.unit, 'quantity', round(l.units / 10000.0, 4), 'billed_as', l.billed_as,
        'unit_price_cents', l.price, 'price_source', l.price_source, 'amount_cents', l.amount, 'one_price', l.one_price,
        'below_cost', CASE WHEN NOT l.unsaved THEN l.below END, 'shared_by',
        CASE WHEN EXISTS (SELECT 1 FROM by_tank b WHERE b.product_id = l.product_id AND b.cs = l.cs) THEN 'tank' ELSE 'acres' END)
        ORDER BY l.kind, l.product_name, l.product_id, l.cs) FROM summed l), '[]'::jsonb),
    -- Payers with no usable price of their own. unclear: their quotes do not give one.
    'unpriced', COALESCE((SELECT jsonb_agg(jsonb_build_object('unclear', e.unclear, 'product_id', e.product_id, 'product_name', l.product_name, 'customer_id', c.id, 'customer_name', c.farm_name)
        ORDER BY l.product_name, e.product_id, c.farm_name, c.id)
      FROM owed e JOIN lines l ON l.kind = e.kind AND l.product_id = e.product_id AND l.cs = e.cs JOIN public.customers c ON c.id = e.customer_id WHERE e.unpriced), '[]'::jsonb),
    'payers', COALESCE((SELECT jsonb_agg(jsonb_build_object('customer_id', c.id, 'name', c.farm_name,
        'is_job_customer', c.id = j.customer_id, 'sales_rep_id', c.assigned_sales_rep,
        'sales_rep_name', (SELECT pr.full_name FROM public.profiles pr WHERE pr.id = c.assigned_sales_rep),
        'total_cents', t.cents, 'gets_invoice', CASE WHEN d.complete THEN t.cents > 0 END,
        -- Only the fields the lines on this payer's bill come from (R7).
        'fields', COALESCE((SELECT jsonb_agg(jsonb_build_object('field_id', f.field_id, 'field_name', fl.field_name,
              'acres', round(CASE WHEN t.has_service THEN f.application_acres ELSE f.product_acres END, 4),
              'product_acres', round(f.product_acres, 4), 'application_acres', round(f.application_acres, 4))
              ORDER BY fl.field_name, f.field_id)
            FROM (SELECT p.field_id, sum(p.acres * p.product_share) AS product_acres, sum(p.acres * p.application_share) AS application_acres
                    FROM pay p WHERE p.customer_id = c.id GROUP BY p.field_id) f LEFT JOIN public.fields fl ON fl.id = f.field_id
           WHERE EXISTS (SELECT 1 FROM line_fields i WHERE i.customer_id = c.id AND i.field_id = f.field_id)), '[]'::jsonb),
        'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', s.kind, 'product_id', s.product_id, 'name', s.product_name,
              'customer_supplied', s.cs, 'unit', s.unit, 'quantity', round(s.units / 10000.0, 4), 'billed_as', s.billed_as,
              'unit_price_cents', s.price, 'amount_cents', s.cents) ORDER BY s.kind, s.product_name, s.product_id, s.cs)
            FROM shared s WHERE s.customer_id = c.id), '[]'::jsonb))
        ORDER BY (c.id = j.customer_id) DESC, c.farm_name, c.id)
      FROM acre_weights a JOIN public.customers c ON c.id = a.customer_id
      CROSS JOIN LATERAL (SELECT COALESCE(sum(s.cents), 0) AS cents, COALESCE(bool_or(s.kind = 'service'), false) AS has_service
          FROM shared s WHERE s.customer_id = c.id) t), '[]'::jsonb),
    'costs', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', l.kind, 'product_id', l.product_id, 'unit_cost_cents', l.cost,
        'cost_cents', round(round(l.qty * l.cost, 6)), 'below_cost', l.below, 'no_cost_item', l.no_cost) ORDER BY l.kind, l.product_name, l.product_id)
        FROM summed l WHERE NOT l.cs), '[]'::jsonb))
    FROM j CROSS JOIN done d
$function$;
REVOKE ALL ON FUNCTION public._field_job_split_bill(jsonb,uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The questions from the total: 20270505030000's body, naming the farms whose quotes do not give one price, or that have none.
CREATE OR REPLACE FUNCTION public._field_job_total_reasons(p_questions jsonb, p_calc jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
-- A payer whose quotes do not give one price, or the one without a price, is named in that product's price question.
DECLARE v_reasons jsonb := (SELECT COALESCE(jsonb_agg(CASE WHEN q.value->'why' ?| ARRAY['payer_quotes','payer_no_price'] THEN q.value || jsonb_build_object('payers', (
    SELECT jsonb_agg(u->'customer_name' ORDER BY u->>'customer_name', u->>'customer_id') FROM jsonb_array_elements(p_calc->'unpriced') u
     WHERE (u->>'unclear')::boolean = (q.value->'why' ? 'payer_quotes') AND u->>'product_id' = q.value->>'product_id')) ELSE q.value END ORDER BY q.n), '[]'::jsonb)
  FROM jsonb_array_elements(p_questions) WITH ORDINALITY q(value, n));
BEGIN
  IF (p_calc->>'complete')::boolean AND (p_calc->>'total_cents')::bigint = 0
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_reasons) r WHERE r->>'code' <> 'COST_MISSING') THEN
    v_reasons := jsonb_build_array(jsonb_build_object('code', 'NOTHING_TO_BILL'));
  ELSIF NOT (p_calc->>'complete')::boolean THEN
    -- Beside the reasons above, each line that is blank although everything it is made of is known: an impossible amount. A
    -- quantity still undecided, or a price or rate still asked for, has its own question above. Never ready.
    v_reasons := v_reasons || COALESCE((SELECT jsonb_agg(jsonb_build_object('code', 'AMOUNT_NOT_SETTLED', 'product_id', l->'product_id', 'product_name', l->'name')
          ORDER BY l->>'name', l->>'product_id', l->>'customer_supplied')
      FROM jsonb_array_elements(p_calc->'lines') l
     WHERE CASE WHEN l->>'quantity' IS NULL THEN l->>'billed_as' IS NOT NULL
                ELSE l->>'amount_cents' IS NULL AND l->>'unit_price_cents' IS NOT NULL AND NOT (l->>'customer_supplied')::boolean END
       -- A customer's own product with an unknown amount is one of the questions above.
       AND NOT ((l->>'customer_supplied')::boolean AND EXISTS (SELECT 1 FROM jsonb_array_elements(p_questions) r
         WHERE r->>'code' = 'AMOUNT_NOT_SETTLED' AND r->>'product_id' = l->>'product_id'))), '[]'::jsonb);
    IF v_reasons = '[]'::jsonb THEN v_reasons := jsonb_build_array(jsonb_build_object('code', 'AMOUNT_NOT_SETTLED')); END IF;
  END IF;
  RETURN v_reasons;
END;
$function$;
REVOKE ALL ON FUNCTION public._field_job_total_reasons(jsonb,jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- The preview's answer: 20270507023000's body. The state also covers each payer's price level and quote prices.
CREATE OR REPLACE FUNCTION public._field_job_billing_answer(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_job public.jobs%ROWTYPE; v_basis jsonb; v_calc jsonb; v_answer jsonb; v_reasons jsonb; v_behind jsonb; v_unbilled text[];
BEGIN
  SELECT * INTO v_job FROM public.jobs WHERE id = p_job_id;
  v_basis := public._field_job_bill_basis(p_job_id);
  v_calc := public._field_job_split_bill(v_basis);
  IF (v_calc->>'complete')::boolean THEN v_calc := public._field_job_billed_fields(v_calc, v_basis); END IF;
  -- A priced line that comes to no cents is on nobody's bill (R5), so when its cost comes to no cents either its
  -- price is not asked about or called below cost. A price nobody has saved (below_cost null) then needs no saving either.
  v_unbilled := ARRAY(SELECT (l->>'kind') || COALESCE(l->>'product_id', '') FROM jsonb_array_elements(v_calc->'lines') l
    WHERE ((l->>'unit_price_cents')::bigint > 0 OR (l->>'one_price')::boolean IS FALSE) AND (l->>'amount_cents')::bigint = 0
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_calc->'costs') c WHERE c->>'kind' = l->>'kind' AND c->>'product_id' IS NOT DISTINCT FROM l->>'product_id'
        AND COALESCE((c->>'cost_cents')::bigint, CASE WHEN (c->>'no_cost_item')::boolean THEN 0 END) = 0));
  IF v_unbilled <> '{}' THEN
    SELECT v_calc || jsonb_object_agg(x.part, (SELECT jsonb_agg(CASE WHEN (e.value->>'kind') || COALESCE(e.value->>'product_id', '') = ANY (v_unbilled)
        THEN e.value || '{"below_cost": false}' ELSE e.value END ORDER BY e.n) FROM jsonb_array_elements(v_calc->x.part) WITH ORDINALITY e(value, n)))
      INTO v_calc FROM unnest(ARRAY['lines','costs']) AS x(part);
  END IF;
  v_reasons := public._field_job_total_reasons(public._field_job_open_questions(p_job_id), v_calc);

  SELECT v_calc || jsonb_build_object(
    'job_id', v_job.id, 'job_number', v_job.job_number, 'status', v_job.status, 'job_customer_id', v_job.customer_id,
    'first_spray_day', public._field_job_first_spray_day(p_job_id),
    'ready', v_reasons = '[]'::jsonb, 'reasons', v_reasons,
    'prices', COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id', pr.product_id, 'product_name', p.product_name,
        'status', pr.status, 'price_cents', pr.price_cents, 'source', pr.source, 'source_quote_number', pr.source_quote_number,
        'pick_why', to_jsonb(pr.pick_why), 'price_day', pr.price_day, 'unit', pr.stock_unit,
        'pick', CASE WHEN pr.pick_id IS NOT NULL THEN jsonb_build_object('id', pr.pick_id, 'reason', pr.pick_reason, 'by', pr.picked_by,
            'by_name', (SELECT f.full_name FROM public.profiles f WHERE f.id = pr.picked_by), 'at', pr.picked_at) END,
        'pick_lapsed', pr.pick_lapsed,
        'options', COALESCE((SELECT jsonb_agg(jsonb_build_object('source', o.source, 'quote_id', o.quote_id, 'quote_number', o.quote_number,
              'quote_was_sent', o.quote_was_sent,
              'customer_name', (SELECT c.farm_name FROM public.quotes f JOIN public.customers c ON c.id = f.customer_id WHERE f.id = o.quote_id), 'listed_cents', o.listed_cents, 'listed_unit', o.listed_unit, 'price_cents', o.price_cents)
              ORDER BY o.source, o.quote_number, o.listed_cents, o.listed_unit)
            FROM public._field_job_price_options(p_job_id) o WHERE o.product_id = pr.product_id), '[]'::jsonb))
        ORDER BY p.product_name, pr.product_id)
      FROM public._field_job_prices(p_job_id) pr JOIN public.products p ON p.id = pr.product_id), '[]'::jsonb),
    'service', (SELECT jsonb_build_object('service_id', s.service_id, 'name', s.service_name, 'billed', s.billed, 'acres', s.acres,
        'stored_rate_cents', s.stored_cents, 'rate_cents', s.rate_cents, 'source', s.source,
        'pick', CASE WHEN s.pick_id IS NOT NULL THEN jsonb_build_object('id', s.pick_id, 'reason', s.pick_reason, 'by', s.picked_by,
            'by_name', (SELECT f.full_name FROM public.profiles f WHERE f.id = s.picked_by), 'at', s.picked_at) END,
        'pick_lapsed', s.pick_lapsed) FROM public._field_job_service_rate(p_job_id) s WHERE s.service_id IS NOT NULL),
    -- Fields whose saved job split differs from Field Setup, with each payer's dollars both ways, and any split pick, in use or lapsed.
    'splits', COALESCE((SELECT jsonb_agg(jsonb_build_object('field_id', k.field_id, 'field_name', fl.field_name,
        'using', CASE WHEN k.picked THEN 'job_split' ELSE 'field_setup' END, 'differs', k.differs,
        'can_use_job_split', k.usable AND k.differs AND v_job.status = 'completed' AND v_job.invoice_id IS NULL,
        'pick', CASE WHEN k.pick_id IS NOT NULL THEN jsonb_build_object('id', k.pick_id, 'reason', k.pick_reason, 'by', k.picked_by,
            'by_name', (SELECT f.full_name FROM public.profiles f WHERE f.id = k.picked_by), 'at', k.picked_at) END,
        'pick_lapsed', k.pick_lapsed,
        'job_split', COALESCE((SELECT jsonb_agg(jsonb_build_object('customer_id', s.customer_id, 'name', c.farm_name, 'percent', s.split_pct)
              ORDER BY c.farm_name, s.customer_id) FROM public.job_field_shares s JOIN public.customers c ON c.id = s.customer_id
             WHERE s.job_id = p_job_id AND s.field_id = k.field_id), '[]'::jsonb),
        'field_setup', COALESCE((SELECT jsonb_agg(jsonb_build_object('spray_day', s.spray_day, 'customer_id', s.customer_id, 'name', c.farm_name,
              'product_percent', round(s.product_share * 100, 6), 'application_percent', round(s.application_share * 100, 6), 'source', s.source)
              ORDER BY s.spray_day, c.farm_name, s.customer_id, s.source, s.product_share, s.application_share)
            FROM (SELECT DISTINCT y.spray_day, y.customer_id, y.product_share, y.application_share, y.source
                    FROM public._field_job_setup_payers(p_job_id) y WHERE y.field_id = k.field_id) s
            JOIN public.customers c ON c.id = s.customer_id), '[]'::jsonb),
        'payer_totals', (SELECT jsonb_agg(jsonb_build_object('customer_id', e->'customer_id', 'name', e->'name', 'total_cents', e->'total_cents'))
            FROM jsonb_array_elements(v_calc->'payers') e),
        'payer_totals_other', CASE WHEN k.usable THEN (SELECT jsonb_agg(jsonb_build_object('customer_id', e->'customer_id', 'name', e->'name',
              'total_cents', e->'total_cents'))
            -- No dollars while something is missing there: they would leave a line out.
            FROM public._field_job_split_bill(v_basis, k.field_id) o CROSS JOIN LATERAL jsonb_array_elements(o->'payers') e WHERE (o->>'complete')::boolean) END)
        ORDER BY fl.field_name, k.field_id)
      FROM public._field_job_split_picks(p_job_id) k JOIN public.fields fl ON fl.id = k.field_id
     WHERE k.differs OR k.picked OR k.pick_lapsed), '[]'::jsonb)
  ) INTO v_answer;

  -- No cost goes into the fingerprint, only a mark that moves when one changes: a rep who holds the rest of the answer
  -- could otherwise work the cost out from it.
  SELECT jsonb_build_object(
    'job', jsonb_build_object('customer', v_job.customer_id, 'commission', COALESCE(v_job.commission_split,
        (SELECT q.commission_split FROM public.quotes q WHERE q.id = v_job.quote_id)), 'service', v_job.application_service_id,
      'bills', v_job.application_service_bills_customer,
      'service_version', (SELECT s.updated_at FROM public.application_services s WHERE s.id = v_job.application_service_id)),
    'passes', (SELECT jsonb_agg(jsonb_build_array(r.id, r.entry_version, COALESCE(r.spray_date, r.application_date), f.id, f.field_id, f.applied_acres,
          (SELECT jsonb_agg(jsonb_build_array(s.load_id, s.applied_acres) ORDER BY s.load_id, s.applied_acres)
             FROM public.job_applied_record_segments s WHERE s.record_field_id = f.id)) ORDER BY r.id, f.id)
        FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
       WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0),
    'tanks', (SELECT jsonb_agg(jsonb_build_array(l.id, l.current_revision_id, l.finished_gallons, l.carried_in_gallons, l.leftover_gallons,
          l.leftover_disposition, (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.product_id, t.customer_supplied) FROM public._field_job_tank_used(ARRAY[l.id]) t),
          (SELECT sum(s.applied_acres) FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id = s.record_field_id
             JOIN public.job_applied_records r ON r.id = f.application_record_id
            WHERE s.load_id = l.id AND r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres > 0)) ORDER BY l.id)
        FROM public.field_loads l WHERE l.id IN (SELECT lj.load_id FROM public.field_load_jobs lj WHERE lj.job_id = p_job_id)),
    -- Tanks carried into those, up the chain: any fix to one refuses an old screen too.
    'carried', (WITH RECURSIVE chain(load_id, depth) AS (
        SELECT lj.load_id, 0 FROM public.field_load_jobs lj WHERE lj.job_id = p_job_id
        UNION
        SELECT l.carried_in_from_load_id, chain.depth + 1 FROM chain JOIN public.field_loads l ON l.id = chain.load_id
         WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons > 0 AND chain.depth < 100)
      SELECT jsonb_agg(DISTINCT jsonb_build_array(l.id, l.current_revision_id)) FROM chain JOIN public.field_loads l ON l.id = chain.load_id WHERE chain.depth > 0),
    'products', (SELECT jsonb_agg(jsonb_build_array(u.product_id, u.customer_supplied, u.state, u.billable, p.pricing_version, p.inventory_unit)
          ORDER BY u.product_id, u.customer_supplied)
        FROM public._field_job_usage_lines(p_job_id) u JOIN public.products p ON p.id = u.product_id),
    'payers', (SELECT jsonb_agg(jsonb_build_array(y.record_field_id, y.customer_id, y.version_id, y.product_share, y.application_share,
          c.default_commission_split, c.payment_terms, c.assigned_tier) ORDER BY y.record_field_id, y.customer_id)
        FROM public._field_job_pass_payers(p_job_id) y JOIN public.customers c ON c.id = y.customer_id),
    -- Each payer's price level and quote prices, both ways of splitting.
    'own_prices', v_basis->'own',
    'field_setup', (SELECT jsonb_agg(jsonb_build_array(y.record_field_id, y.customer_id, y.version_id, y.product_share, y.application_share)
          ORDER BY y.record_field_id, y.customer_id) FROM public._field_job_setup_payers(p_job_id) y),
    -- Every pick ever saved: one put back to automatic still moves the state.
    'picks', (SELECT jsonb_agg(c.id ORDER BY c.id) FROM public.field_job_billing_choices c WHERE c.job_id = p_job_id),
    'job_splits', (SELECT jsonb_agg(jsonb_build_array(k.field_id, k.basis, k.picked) ORDER BY k.field_id) FROM public._field_job_split_picks(p_job_id) k),
    -- What invoice_field_job copies onto the invoices besides. Names, lines and payers are in the answer itself.
    'printed', jsonb_build_object('notes', v_job.notes, 'season', v_job.season,
      'applicator', (SELECT f.full_name FROM public.profiles f WHERE f.id = v_job.applicator_id),
      'vehicle', (SELECT v.vehicle_name FROM public.vehicles v WHERE v.id = v_job.vehicle_id),
      'crops', (SELECT jsonb_agg(jsonb_build_array(fl.id, fl.crop_type) ORDER BY fl.id) FROM public.fields fl
                 WHERE fl.id IN (SELECT (f->>'field_id')::uuid FROM jsonb_array_elements(v_calc->'payers') e CROSS JOIN LATERAL jsonb_array_elements(e->'fields') f)),
      'products', (SELECT jsonb_agg(jsonb_build_array(u.product_id, u.customer_supplied, p.product_form,
            CASE WHEN public._job_kept_no_epa(p_job_id, u.product_id) THEN '—' ELSE COALESCE(public._job_kept_epa(p_job_id, u.product_id), p.epa_registration) END)
            ORDER BY u.product_id, u.customer_supplied)
          FROM public._field_job_usage_lines(p_job_id) u JOIN public.products p ON p.id = u.product_id),
      'rates', (SELECT jsonb_agg(jsonb_build_array(jc.id, jc.product_id, jc.customer_supplied, jc.rate_per_acre, jc.rate_unit, jc.unit) ORDER BY jc.id)
          FROM public.job_chemicals jc WHERE jc.job_id = p_job_id))
  ) INTO v_behind;
  RETURN v_answer || jsonb_build_object('state', md5((v_answer - 'costs')::text || v_behind::text));
END;
$function$;
REVOKE ALL ON FUNCTION public._field_job_billing_answer(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The job's bill now, at the prices it was billed at: 20270507023000's body, with each payer at the price on their own billed line.
CREATE OR REPLACE FUNCTION public._field_job_as_billed(p_job_id uuid, p_billed jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH b AS MATERIALIZED (SELECT public._field_job_bill_basis(p_job_id) AS basis
  ), today AS MATERIALIZED (
    SELECT l.* FROM b CROSS JOIN LATERAL jsonb_to_recordset(b.basis->'lines') AS l(kind text, product_id uuid, cs boolean, product_name text,
      unit text, qty numeric, billed_as text, price bigint, price_source text, cost bigint, unsaved boolean, no_cost boolean, asked boolean, cents bigint, units bigint)
  ), billed AS MATERIALIZED (
    SELECT w.* FROM jsonb_to_recordset(CASE WHEN jsonb_typeof(p_billed->'products') = 'array' THEN p_billed->'products' ELSE '[]'::jsonb END) AS w(product_id uuid, quantity numeric, billed_as text, price_cents bigint)
  ), was AS MATERIALIZED (
    SELECT (l->>'product_id')::uuid AS product_id, (l->>'customer_supplied')::boolean AS cs, lower(btrim(l->>'unit')) AS unit
      FROM jsonb_array_elements(p_billed->'lines') l WHERE l->>'kind' = 'product'
  ), paid AS MATERIALIZED (
    -- The price each payer was billed at, line by line.
    SELECT l->'product_id' AS product_id, p->'customer_id' AS customer_id, l->'unit_price_cents' AS price
      FROM jsonb_array_elements(p_billed->'payers') p CROSS JOIN LATERAL jsonb_array_elements(p->'lines') l
     WHERE l->>'kind' = 'product' AND NOT (l->>'customer_supplied')::boolean AND l->>'unit_price_cents' IS NOT NULL
  ), crx AS MATERIALIZED (
    SELECT COALESCE(pr.status = 'unit_changed', false) OR lower(btrim(u.unit)) IS DISTINCT FROM COALESCE(b.unit, lower(btrim(u.unit))) AS unit_moved, u.product_id, u.product_name, u.unit, u.flagged AND u.billable IS NULL AS needs_pick,
           CASE w.billed_as WHEN 'planned' THEN u.planned WHEN 'actual' THEN u.actual WHEN 'typed' THEN w.quantity ELSE u.billable END AS qty, u.planned,
           COALESCE(w.billed_as, CASE WHEN u.flagged THEN u.decision_choice ELSE 'planned' END) AS billed_as,
           COALESCE(w.price_cents, pr.price_cents) AS price,
           -- No one price, but each payer has theirs: as billed, or for a product new on the bill as of now.
           COALESCE(pr.status = 'ok', false) OR EXISTS (SELECT 1 FROM paid y WHERE y.product_id = to_jsonb(u.product_id)) AS by_payer
      FROM public._field_job_usage_lines(p_job_id) u
      LEFT JOIN billed w ON w.product_id = u.product_id
      LEFT JOIN was b ON b.product_id = u.product_id AND NOT b.cs
      LEFT JOIN public._field_job_prices(p_job_id) pr ON pr.product_id = u.product_id
     WHERE NOT u.customer_supplied
  ), priced AS MATERIALIZED (
    SELECT 'product' AS kind, c.product_id, false AS cs, c.product_name, c.unit, c.qty, c.billed_as, c.price, false AS unsaved, a.cents, a.units
      FROM crx c CROSS JOIN LATERAL public._field_job_line_amounts(p_job_id, c.product_id, false, c.unit, c.billed_as, c.qty, c.price) a WHERE c.qty > 0 AND (c.price IS NOT NULL OR c.by_payer) AND NOT c.unit_moved
    UNION ALL
    SELECT t.kind, t.product_id, t.cs, t.product_name, t.unit, t.qty, t.billed_as, r.price, false, a.cents, a.units
      FROM today t CROSS JOIN LATERAL (SELECT CASE WHEN t.kind = 'service' THEN COALESCE((p_billed->>'service_rate_cents')::bigint, t.price) ELSE t.price END AS price) r
      CROSS JOIN LATERAL public._field_job_line_amounts(p_job_id, t.product_id, t.cs, t.unit, t.billed_as, t.qty, r.price) a
     WHERE t.kind = 'service' OR (t.cs AND t.qty IS NOT NULL AND NOT EXISTS (SELECT 1 FROM was b WHERE b.cs AND b.product_id = t.product_id AND b.unit <> lower(btrim(t.unit))))
  ), one_price AS MATERIALIZED (
    -- Billed at one price for everybody: every product on a bill made before each farm paid its own price (its lines have no one_price), and one the office picked.
    SELECT to_jsonb(w.product_id) AS product_id FROM billed w WHERE w.price_cents IS NOT NULL AND (NOT p_billed->'lines' @? '$[*].one_price'
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_billed->'prices') r WHERE r->>'product_id' = w.product_id::text AND jsonb_typeof(r->'pick') = 'object'))
  ), own AS (
    SELECT jsonb_build_object('product_id', w.product_id, 'customer_id', w.customer_id, 'field_id', NULL, 'prices', '[]'::jsonb, 'unclear', false, 'level_price', w.price) AS o FROM paid w
    UNION ALL
    -- Whoever pays for a product only now pays their own price of today, unless it was billed at one price for everybody: then that one.
    SELECT o.value FROM b CROSS JOIN LATERAL jsonb_array_elements(b.basis->'own') o
     WHERE NOT EXISTS (SELECT 1 FROM one_price n WHERE n.product_id = o.value->'product_id') AND NOT EXISTS (SELECT 1 FROM paid w WHERE w.product_id = o.value->'product_id' AND w.customer_id = o.value->'customer_id')
  ), asked AS MATERIALIZED (
    SELECT b.basis || jsonb_build_object('own', COALESCE((SELECT jsonb_agg(w.o) FROM own w), '[]'::jsonb),
             'lines', COALESCE((SELECT jsonb_agg(to_jsonb(l)) FROM priced l WHERE l.units IS NOT NULL AND (l.cs OR l.cents IS NOT NULL OR (l.kind = 'product' AND l.price IS NULL))), '[]'::jsonb)) AS basis FROM b
  ), shared AS MATERIALIZED (SELECT public._field_job_split_bill(k.basis) AS bill FROM asked k
  ), unpriced AS MATERIALIZED (
    SELECT DISTINCT (u->>'product_id')::uuid AS product_id, u->>'product_name' AS product_name FROM shared s CROSS JOIN LATERAL jsonb_array_elements(s.bill->'unpriced') u
  ), split AS MATERIALIZED (
    SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM unpriced) THEN s.bill
      ELSE public._field_job_split_bill(k.basis || jsonb_build_object('lines', COALESCE((SELECT jsonb_agg(l.value) FROM jsonb_array_elements(k.basis->'lines') l
        WHERE (l.value->>'cs')::boolean OR NOT EXISTS (SELECT 1 FROM unpriced u WHERE u.product_id::text = l.value->>'product_id')), '[]'::jsonb))) END AS bill
      FROM shared s CROSS JOIN asked k
  ), unknown AS MATERIALIZED (
    SELECT c.product_id, c.product_name, false AS cs, CASE WHEN c.unit_moved THEN 'unit' WHEN c.qty IS NULL THEN 'amount' ELSE 'price' END AS why
      FROM crx c WHERE c.qty IS NULL OR (c.qty > 0 AND ((c.price IS NULL AND NOT c.by_payer) OR c.unit_moved))
    UNION ALL SELECT t.product_id, t.product_name, true, CASE WHEN b.unit <> lower(btrim(t.unit)) THEN 'unit' ELSE 'amount' END
      FROM today t LEFT JOIN was b ON b.cs AND b.product_id = t.product_id WHERE t.cs AND (t.qty IS NULL OR b.unit <> lower(btrim(t.unit)))
    UNION ALL SELECT l.product_id, l.product_name, l.cs, 'too_large' FROM priced l WHERE l.units IS NULL OR (NOT l.cs AND l.cents IS NULL AND (l.kind = 'service' OR l.price IS NOT NULL))
    UNION ALL SELECT u.product_id, u.product_name, false, 'price' FROM unpriced u
    UNION ALL SELECT w.product_id, was->>'name', false, 'shared_differently'
      FROM billed w JOIN jsonb_array_elements(p_billed->'lines') was ON was->>'product_id' = w.product_id::text AND NOT (was->>'customer_supplied')::boolean
     WHERE w.billed_as = 'typed' AND NOT EXISTS (SELECT 1 FROM crx c WHERE c.product_id = w.product_id AND c.unit_moved AND c.qty > 0) AND NOT EXISTS (SELECT 1 FROM shared s, jsonb_array_elements(s.bill->'lines') l
             WHERE l->>'product_id' = was->>'product_id' AND NOT (l->>'customer_supplied')::boolean AND l->>'shared_by' = was->>'shared_by')
  ), named AS (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', x.product_id, 'name', x.product_name, 'customer_supplied', x.cs, 'why', x.why)
      ORDER BY x.product_name, x.product_id, x.cs), '[]'::jsonb) AS unknown FROM unknown x
  ), may_owe AS MATERIALIZED (
    -- While any product cannot be compared, whoever buys product on the job stays. When in doubt a payer stays, even one who will owe nothing.
    SELECT y.customer_id FROM b CROSS JOIN LATERAL jsonb_to_recordset(b.basis->'pay') AS y(customer_id uuid, product_share numeric, in_use boolean)
     WHERE y.in_use AND y.product_share > 0 AND EXISTS (SELECT 1 FROM unknown)
  )
  -- Only what is on an invoice counts: a payer who would get none, with no product in doubt, is left out.
  SELECT public._field_job_billed_fields(s.bill || jsonb_build_object('payers', COALESCE((SELECT jsonb_agg(p.value ORDER BY p.n) FROM jsonb_array_elements(s.bill->'payers') WITH ORDINALITY p(value, n)
           WHERE (p.value->>'total_cents')::bigint > 0 OR (p.value->>'customer_id')::uuid IN (SELECT m.customer_id FROM may_owe m)), '[]'::jsonb)), b.basis, d.unknown) || jsonb_build_object('unknown', d.unknown,
      'needs_pick', COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id', c.product_id, 'name', c.product_name) ORDER BY c.product_name, c.product_id)
        FROM crx c WHERE c.needs_pick AND NOT c.unit_moved), '[]'::jsonb))
    FROM b CROSS JOIN split s CROSS JOIN named d
$function$;
REVOKE ALL ON FUNCTION public._field_job_as_billed(uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Ordinary jobs (Create Invoice).
-- ---------------------------------------------------------------------------------------------------------------

-- What each payer pays for each CRX line of an ordinary job, in cents per stock unit: the price on their own sent quote for the fields of theirs
-- that were sprayed, else their level's price, both on the first spray day. NULL when there is none, or (unclear) when their quotes do not give
-- one price. The spray day is the one the invoice shows (_field_invoice_date_sprayed_20270502). A job with no fields is its customer's. A field
-- without acres bills nobody (an older job can have one), so its payer is not asked for a price, unless no field has any.
CREATE FUNCTION public._job_farm_prices(p_job_id uuid)
RETURNS TABLE(job_chemical_id uuid, product_name text, customer_id uuid, price_cents bigint, unclear boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH j AS (
    SELECT j.customer_id, COALESCE((SELECT ar.application_date FROM public.application_records ar
              WHERE ar.source_type = 'job' AND ar.source_id = j.id AND ar.job_applied_record_id IS NULL
              ORDER BY (ar.sprayed_revision IS NULL), ar.created_at, ar.id LIMIT 1), j.job_date) AS sprayed_on
      FROM public.jobs j WHERE j.id = p_job_id
  ), held AS MATERIALIZED (SELECT * FROM public._job_sprayed_shares_20270418(p_job_id)
  ), share AS (SELECT * FROM held h WHERE h.acres_to_treat > 0 OR NOT EXISTS (SELECT 1 FROM held WHERE acres_to_treat > 0)
  ), payer AS (
    SELECT s.customer_id, array_agg(DISTINCT s.field_id) AS fields FROM share s GROUP BY s.customer_id
    UNION ALL
    SELECT j.customer_id, ARRAY[NULL]::uuid[] FROM j WHERE NOT EXISTS (SELECT 1 FROM share)
  ), product AS (
    SELECT DISTINCT p.id, p.product_name, p.no_cost_item FROM public.job_chemicals jc JOIN public.products p ON p.id = jc.product_id
     WHERE jc.job_id = p_job_id AND NOT COALESCE(jc.customer_supplied, false)
  ), quoted AS (
    SELECT p.id, y.customer_id, max(x.price) AS price,
           bool_or(q.unclear) OR count(DISTINCT x.price) > 1 OR (bool_or(x.price IS NULL) AND bool_or(x.price IS NOT NULL)) AS unclear
      FROM j CROSS JOIN product p CROSS JOIN payer y CROSS JOIN LATERAL public._farm_quote_prices(p.id, y.customer_id, y.fields, j.sprayed_on) q
      LEFT JOIN LATERAL unnest(q.prices) AS x(price) ON true
     GROUP BY p.id, y.customer_id
  )
  SELECT jc.id, p.product_name, k.customer_id,
         -- A product marked as given at $0 is $0, as on a tank job. A list price that is not whole cents is no price.
         CASE WHEN p.no_cost_item THEN 0 WHEN NOT k.unclear THEN COALESCE(k.price, CASE WHEN v.price = round(v.price, 2) THEN (v.price * 100)::bigint END) END,
         k.unclear AND NOT p.no_cost_item
    FROM j CROSS JOIN public.job_chemicals jc JOIN product p ON p.id = jc.product_id JOIN quoted k ON k.id = p.id JOIN public.customers c ON c.id = k.customer_id
    CROSS JOIN LATERAL public._field_work_price_on(p.id, j.sprayed_on) o
    CROSS JOIN LATERAL (SELECT public._farm_level_price(c.assigned_tier, o.tier1_price, o.tier2_price, o.tier3_price) AS price) v
   WHERE jc.job_id = p_job_id AND NOT COALESCE(jc.customer_supplied, false)
$function$;
REVOKE ALL ON FUNCTION public._job_farm_prices(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- One job line at one price: 20270501100000's body. The price is per sold unit now, so it never has to be converted.
CREATE OR REPLACE FUNCTION public._job_transfer_line_price_20270207(
  p_product_id uuid, p_product_name text, p_quantity numeric, p_job_unit text, p_price_per_unit_cents bigint,
  OUT o_quantity numeric, OUT o_unit text, OUT o_unit_price_cents bigint, OUT o_cost_cents bigint,
  OUT o_exact_qty numeric, OUT o_exact_cents numeric, OUT o_exact_cost_cents numeric
)
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_name text := COALESCE(NULLIF(btrim(p_product_name), ''), 'A chemical');
  v_cost numeric;
  v_cost_cents bigint;
  v_sold text;
  v_form text;
  v_unit text;
BEGIN
  -- Cost, sold unit and form from one locked product row: the same row the wall reads, unchanged until the line is
  -- written (FOR SHARE).
  SELECT p.current_cost, NULLIF(btrim(p.inventory_unit), ''), p.product_form
    INTO v_cost, v_sold, v_form
    FROM public.products p WHERE p.id = p_product_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PRODUCT_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF p_quantity IS NULL OR p_quantity::text IN ('NaN', 'Infinity', '-Infinity') OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'JOB_LINE_QUANTITY_INVALID: % has no quantity on this job that can be recorded. Nothing was invoiced; correct the job''s quantity first.', v_name USING ERRCODE = 'P0001';
  END IF;
  -- Spellings are folded the way job completion folds them (normalize_rate_unit: 'fl. oz', 'gallons', 'lbs' ...),
  -- except that a fluid-ounce spelling stays 'fl oz' (so a dry product never reads it as a dry ounce) and a per-area
  -- unit ('/ac', 'per acre': Sol round 3) is never a quantity.
  IF NULLIF(btrim(p_job_unit), '') IS NOT NULL AND position('/' IN public.unit_fold_invisible(p_job_unit)) = 0
     AND lower(public.unit_fold_invisible(p_job_unit)) !~ '\mper\M' AND v_sold IS NOT NULL THEN
    v_unit := CASE
      WHEN public.normalize_rate_unit(p_job_unit) = 'oz' AND lower(btrim(p_job_unit)) ~ '^(fl|fluid)' THEN 'fl oz'
      ELSE COALESCE(public.normalize_rate_unit(p_job_unit), btrim(p_job_unit)) END;
    -- A job unit equal to the sold unit ("g" on a product stocked by the g) is used as-is (Codex App). Sol round 6:
    -- any other metric unit is not converted, because job completion deducts it from stock unconverted; it reaches
    -- field_app_priced_quantity, which returns NULL for it, so it stops by name below.
    o_exact_qty := CASE
      WHEN lower(v_unit) = lower(v_sold) THEN p_quantity
      ELSE public.field_app_priced_quantity(p_quantity, v_unit, v_sold, v_form) END;
  END IF;
  -- Mason, 2026-11-22 ("Stop and name it").
  IF o_exact_qty IS NULL OR o_exact_qty <= 0 THEN
    RAISE EXCEPTION 'JOB_LINE_UNIT_UNCONVERTIBLE: % is recorded on this job in "%", which can''t be converted to the unit it is sold in ("%"). Nothing was invoiced; correct the unit on the job or the product first.', v_name, COALESCE(btrim(p_job_unit), ''), COALESCE(v_sold, 'not set') USING ERRCODE = 'P0001';
  END IF;
  IF v_cost IS NULL OR v_cost::text IN ('NaN', 'Infinity', '-Infinity') OR v_cost < 0 OR (v_cost = 0 AND NOT public._is_no_cost_item(p_product_id)) OR v_cost <> round(v_cost, 2) THEN
    RAISE EXCEPTION 'JOB_LINE_COST_MISSING: % has no cost recorded. Nothing was invoiced; an admin must set the product''s cost first.', v_name USING ERRCODE = 'P0001';
  END IF;
  v_cost_cents := round(v_cost * 100)::bigint;
  -- Own prices: the price is the payer's own, per sold unit (_job_farm_prices); the job line's price is an estimate.
  o_exact_cents := COALESCE(p_price_per_unit_cents, 0) * o_exact_qty;
  -- Sol round 4: the line books today's catalog cost per sold unit, as field-application invoices do and the wall
  -- checks; a job's saved cost may be per a different unit than its quantity ("fl. oz" against a per-Gal cost) or $0.
  o_exact_cost_cents := v_cost_cents * o_exact_qty;
  o_cost_cents := v_cost_cents;
  -- Exact, before any rounding: the agreed amount must cover the cost of the whole quantity. Never states the cost
  -- (cost is admin-only, 2026-10-15). No override (Mason, 2026-11-21); the field-application editor has none either.
  IF o_exact_cents < v_cost_cents * o_exact_qty THEN
    RAISE EXCEPTION 'JOB_LINE_BELOW_COST: The price of % is below cost. Nothing was invoiced; correct the Firm quote, or the product''s cost if that is wrong, then create the invoice again.', v_name USING ERRCODE = 'P0001';
  END IF;
  -- At or above cost exactly, so the nearest whole cent per sold unit is too (the cost is whole cents).
  o_unit_price_cents := round(o_exact_cents / o_exact_qty)::bigint;
  o_quantity := round(o_exact_qty, 4);
  o_unit := v_sold;
  -- Mason, 2026-11-22 ("Allow up to 50c"): the line stores 4 decimals; refuse when that moves its amount or booked cost
  -- by more than 50 cents, bills a priced line at $0, or does not fit the column.
  IF o_quantity <= 0 OR o_quantity >= 100000000
     OR abs(public.safe_cents_qty(o_unit_price_cents, o_quantity) - o_exact_cents) > 50
     OR abs(public.safe_cents_qty(o_cost_cents, o_quantity) - o_exact_cost_cents) > 50
     OR (o_exact_cents > 0 AND public.safe_cents_qty(o_unit_price_cents, o_quantity) = 0) THEN
    RAISE EXCEPTION 'JOB_LINE_ROUNDING: % can''t be recorded to 4 decimals in % without its amount changing by more than $0.50. Nothing was invoiced; record this product in a smaller sold unit first.', v_name, v_sold USING ERRCODE = 'P0001';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public._job_transfer_line_price_20270207(uuid,text,numeric,text,bigint) FROM PUBLIC, anon, authenticated, service_role;

-- Create Invoice: 20270420150100's body, pricing a line once for each price its payers pay.
CREATE OR REPLACE FUNCTION public._transfer_job_to_invoice_intent_impl_20260908(p_job_id uuid, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_unsplit_fields text;
  v_payer_id uuid;
  v_job RECORD;
  v_invoice_id uuid;
  v_invoice_number text;
  v_chem RECORD;
  v_item_order integer := 0;
  v_field_names text[];
  v_crop_types text[];
  v_crop_type text;
  v_total_acres numeric := 0;
  v_applicator_name text;
  v_vehicle_name text;
  v_field RECORD;
  v_billing RECORD;
  v_total_cost_cents bigint := 0;
  v_conversion RECORD;
  v_total_applied numeric;
  v_line RECORD;
  v_qtys numeric[];
  v_line_cents bigint;
  v_owner_cents bigint[];
  v_take integer;
  v_give integer;
  v_line_sum bigint := 0;
  v_owner_ext bigint;
  v_owners_ext bigint;
  v_owners_cost bigint;
  v_share RECORD;
  v_share_total bigint := 0;
  v_share_cum_pct numeric := 0;
  v_share_cum_cents bigint := 0;
  v_existing jsonb;
  v_result jsonb;
  -- DELTA-8 (G1 per-acre fee) locals
  v_fee jsonb;
  v_fee_total bigint := 0;
  v_fee_cost bigint := 0;
  v_fee_c bigint;
  v_cost_c bigint;
  v_fee_acres numeric := 0;
  -- U8 (#99 commissions on the application channel) locals
  v_commission_split jsonb;
  v_chem_profit_cents bigint := 0;
  -- U7 (#42/#100/#50 multi-owner group) locals
  v_n_owners integer := 0;
  v_group_id uuid;
  v_owner_ids uuid[];
  v_owner_names text[];
  v_owner_acres numeric[];
  v_owner_primary boolean[];
  v_total_billable_acres numeric := 0;
  v_acre_pcts numeric[];
  v_oidx integer;
  v_member_id uuid;
  v_member_ids uuid[] := '{}';
  v_anchor_id uuid;
  v_member_acres numeric;
  v_member_total bigint;
  v_member_cost bigint;
  v_member_profit_cents bigint := 0;
  v_member_field_names text[];
  -- Own prices: each payer's own price per sold unit, by job line and payer.
  v_unpriced text;
  v_farm_prices jsonb;
  v_farm_price bigint;
  v_owner_prices bigint[];
BEGIN
  PERFORM set_config('crx.chicago_date_cutover', '20260905200400', true);
  IF NOT EXISTS (
    SELECT 1 FROM profiles WHERE id = auth.uid() AND is_active = true AND role IN ('admin','sales_rep')
  ) THEN
    RAISE EXCEPTION 'Not authorized: requires admin,sales_rep role';
  END IF;

  -- BEGIN DELTA-7 (G3 strict-actor): the role gate above is on auth.uid(), but
  -- p_performed_by was written verbatim to created_by / the activity log, so the
  -- recorded performer was forgeable. Bind the authenticated user and reject a
  -- mismatch (matches complete_job / start_job / save_field_app_invoice).
  IF p_performed_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH: p_performed_by must match the authenticated user';
  END IF;
  -- END DELTA-7

  -- Page off means off (Mason, 2026-12-26): one of the two pages that offer Create Invoice is on. The person's record is held, so a switch made meanwhile waits for this save.
  PERFORM 1 FROM public.profiles WHERE id = auth.uid() FOR SHARE;
  PERFORM public.require_my_page(ARRAY['jobs', 'field-invoices']);

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'transfer_job_to_invoice');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  -- Own prices: the payers' quotes before the job row, the order a blend ticket's invoice and save_quote take them, so two of them never wait for
  -- each other. Who pays can still change here: the same quotes are asked for again below, once it cannot.
  PERFORM 1 FROM quotes q
    WHERE q.deleted_at IS NULL AND q.customer_id IN (SELECT j.customer_id FROM jobs j WHERE j.id = p_job_id UNION SELECT s.customer_id FROM public._job_transfer_shares_20270207(p_job_id) s)
    ORDER BY q.id FOR SHARE OF q;
  SELECT j.* INTO v_job FROM jobs j WHERE j.id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Job not found: %', p_job_id; END IF;
  -- 20270207125000 (Sol round 1 MED): a deleted job is never invoiced, even from a screen opened before it was deleted.
  IF v_job.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'JOB_DELETED: this job was deleted, so it can''t be invoiced. Nothing was invoiced.' USING ERRCODE = 'P0001';
  END IF;
  IF v_job.status = 'invoiced' THEN RAISE EXCEPTION 'Job already invoiced'; END IF;
  IF v_job.status != 'completed' THEN RAISE EXCEPTION 'Job must be completed to invoice (status: %)', v_job.status; END IF;

  -- U6 #91b: refuse to invoice the job if a blend ticket for the SAME job has already
  -- been billed (payment_status='billed' = a live, non-voided invoice exists for it).
  -- The blend-ticket invoice and this job invoice bill the same application, so
  -- allowing both double-bills the customer. Block, do not warn. (The
  -- trg_sync_blend_ticket_payment trigger resets billed->unbilled when that invoice
  -- is voided, so a genuine re-bill after a void is unaffected.)
  -- Codex R3 P2: test for a LIVE blend-ticket invoice directly (mirror of the
  -- opposite guard's invoices.job_id test) — payment_status can be written
  -- manually via update_blend_ticket_billing_status and drift out of sync.
  IF EXISTS (
    SELECT 1 FROM blend_tickets bt
    JOIN invoices i ON i.blend_ticket_id = bt.id
    WHERE bt.job_id = p_job_id
      -- 20270207125000 (Sol round 1): a soft-deleted ticket blocks too while its invoice is live; voiding that invoice
      -- unblocks it (the Codex R2 P2 "block forever" case is the voided one).
      AND i.status NOT IN ('voided', 'cancelled')
      AND i.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'BLEND_TICKET_ALREADY_BILLED: a blend ticket for this job has already been billed; invoicing the job too would double-bill the customer. Void that blend-ticket invoice first if you meant to re-bill here.';
  END IF;

  -- KI-185 (decision 33): a job whose completion recorded what was sprayed bills that, and refuses if nothing was sprayed
  -- or its chemicals or sprayed fields no longer match its spray record. A job completed before then bills as before.
  PERFORM public._job_sprayed_check_20270418(p_job_id);

  FOR v_field IN
    SELECT jf.field_id, jf.acres_to_treat, f.field_name, f.crop_type AS f_crop_type
    FROM job_fields jf JOIN fields f ON f.id = jf.field_id
    WHERE jf.job_id = p_job_id
      AND COALESCE(public._job_field_sprayed_20270418(p_job_id, jf.field_id), 1) > 0  -- KI-185: sprayed fields only
    ORDER BY f.field_name
  LOOP
    v_field_names := array_append(v_field_names, v_field.field_name);
    v_total_acres := v_total_acres + COALESCE(v_field.acres_to_treat, 0);
    IF v_field.f_crop_type IS NOT NULL THEN v_crop_types := array_append(v_crop_types, v_field.f_crop_type); END IF;
  END LOOP;

  -- KI-185: the job's acres are the acres sprayed (the plan when completed before sprayed acres were kept).
  v_total_acres := COALESCE(public._job_sprayed_total_20270418(p_job_id), v_total_acres);

  IF v_crop_types IS NOT NULL AND array_length(v_crop_types, 1) > 0 THEN
    SELECT mode() WITHIN GROUP (ORDER BY unnest) INTO v_crop_type FROM unnest(v_crop_types);
  END IF;

  IF v_job.applicator_id IS NOT NULL THEN
    SELECT p.full_name INTO v_applicator_name FROM profiles p WHERE p.id = v_job.applicator_id;
  END IF;

  IF v_job.vehicle_id IS NOT NULL THEN
    SELECT v.vehicle_name INTO v_vehicle_name FROM vehicles v WHERE v.id = v_job.vehicle_id;
  END IF;

  -- ==========================================================================
  -- U7 (#42 / #100 / #50): MULTI-OWNER per-owner invoice GROUP.
  -- Trigger ONLY on EXPLICIT multi-owner billing: >1 distinct field_billing_defaults
  -- customer across the job's fields (the landlord/tenant setup the finding is about).
  -- ==========================================================================
  -- 20270226150000 (Mason, 2026-11-22: every field has a billing split, 100% or shared; each owner is billed the
  -- acres of their own fields; invoices bill the payer saved on the job): each field's payers are the split saved on
  -- the job, else its Field Setup split (_job_transfer_shares_20270207); a field with neither stops Create Invoice by
  -- name, never falling back to a payer (Sol round 5).
  -- Sol round 6: the fields and their Field Setup splits are locked first (FOR SHARE; Field Setup's save_field updates
  -- the field row before replacing its splits). Sol round 8: the job's own fields, chemicals and saved split can't
  -- change meanwhile: their lock trigger waits for this job row (held FOR UPDATE above) and then refuses an invoiced job.
  PERFORM 1 FROM job_fields jf JOIN fields f ON f.id = jf.field_id
    WHERE jf.job_id = p_job_id ORDER BY f.id FOR SHARE OF f;
  PERFORM 1 FROM job_fields jf JOIN field_billing_defaults fbd ON fbd.field_id = jf.field_id
    WHERE jf.job_id = p_job_id ORDER BY fbd.id FOR SHARE OF fbd;
  SELECT string_agg(f.field_name, ', ' ORDER BY f.field_name) INTO v_unsplit_fields
    FROM job_fields jf JOIN fields f ON f.id = jf.field_id
    WHERE jf.job_id = p_job_id
      AND NOT EXISTS (SELECT 1 FROM public._job_transfer_shares_20270207(p_job_id) s WHERE s.field_id = jf.field_id)
      -- KI-185: a field with 0 acres sprayed is not billed, so it needs no payer.
      AND COALESCE(public._job_field_sprayed_20270418(p_job_id, jf.field_id), 1) > 0;
  IF v_unsplit_fields IS NOT NULL THEN
    RAISE EXCEPTION 'JOB_FIELD_NO_BILLING_SPLIT: % has no billing split. Nothing was invoiced; set who pays for it (100%% or a shared split) in Field Setup first.', v_unsplit_fields USING ERRCODE = 'P0001';
  END IF;

  -- Own prices (Mason, 2026-12-30: "auto pull in thier tier price or if we had a quote/plan for them locking inprice"): every payer pays
  -- their own sent quote's price, else their own level's; the job's price is an estimate. Quotes that do not give one price are never guessed.
  -- Their quotes are held first, in id order, as a field invoice made by hand holds them: save_quote and a send take the quote FOR UPDATE, so the
  -- price and the check that it was sent are read from one version of it.
  PERFORM 1 FROM quotes q
    WHERE q.deleted_at IS NULL AND q.customer_id IN (SELECT v_job.customer_id UNION SELECT s.customer_id FROM public._job_transfer_shares_20270207(p_job_id) s)
    ORDER BY q.id FOR SHARE OF q;
  SELECT string_agg(o.product_name || ' for ' || c.farm_name || CASE WHEN o.unclear THEN ' (its Firm quotes do not give one price)' ELSE ' (no Firm quote, and no list price in whole cents)' END, ', ' ORDER BY o.product_name, c.farm_name, o.job_chemical_id) FILTER (WHERE o.price_cents IS NULL),
         jsonb_object_agg(o.job_chemical_id || ':' || o.customer_id, o.price_cents)
    INTO v_unpriced, v_farm_prices
    FROM public._job_farm_prices(p_job_id) o JOIN customers c ON c.id = o.customer_id;
  IF v_unpriced IS NOT NULL THEN
    RAISE EXCEPTION 'JOB_FARM_PRICE_NEEDED: No price to bill: %. Nothing was invoiced; correct the Firm quote or send it again, then create the invoice again. Where there is no quote and no list price, ask an admin.', v_unpriced USING ERRCODE = 'P0001';
  END IF;

  SELECT count(DISTINCT s.customer_id) INTO v_n_owners FROM public._job_sprayed_shares_20270418(p_job_id) s;

  IF COALESCE(v_n_owners, 0) > 1 THEN
    -- 20270207125000 (Mason, 2026-11-22: "we never bill flat per acre it is always summary of chemical and sales
    -- lines"): a field's per-acre price is not used by Create Invoice, so it no longer refuses a multi-owner job.

    -- Validate every billed field's splits total 100 (mirror FIELD_SPLIT_NOT_100), so the
    -- owner acre shares sum to the job acres and calculate_billing_splits stays penny-exact.
    IF EXISTS (
      SELECT 1 FROM public._job_sprayed_shares_20270418(p_job_id) s
      GROUP BY s.field_id HAVING sum(s.split_pct) < 99.99 OR sum(s.split_pct) > 100.01
    ) THEN
      RAISE EXCEPTION 'FIELD_SPLIT_NOT_100: one or more of this job''s fields has billing splits that do not total 100%%. Fix the field billing defaults before invoicing.';
    END IF;

    -- Ordered owner arrays (stable ORDER BY owner_id) with each owner's BILLABLE ACRES:
    -- each field contributes acres_to_treat * split_pct/100 (every field has a split: checked and locked above).
    SELECT array_agg(owner_id ORDER BY owner_id),
           array_agg(farm_name ORDER BY owner_id),
           array_agg(billable_acres ORDER BY owner_id),
           array_agg(is_primary ORDER BY owner_id)
      INTO v_owner_ids, v_owner_names, v_owner_acres, v_owner_primary
    FROM (
      SELECT owner_id,
             sum(billable_acres) AS billable_acres,
             bool_or(is_primary) AS is_primary,
             max(farm_name) AS farm_name
      FROM (
        SELECT s.customer_id AS owner_id,
               COALESCE(s.acres_to_treat, 0) * s.split_pct / 100.0 AS billable_acres,
               s.is_primary, c.farm_name
          FROM public._job_sprayed_shares_20270418(p_job_id) s
          JOIN customers c ON c.id = s.customer_id
      ) parts
      GROUP BY owner_id
    ) oa;

    v_total_billable_acres := COALESCE((SELECT sum(a) FROM unnest(v_owner_acres) a), 0);
    IF v_total_billable_acres <= 0 THEN
      RAISE EXCEPTION 'SPLIT_NO_ACRES: cannot split a multi-owner job with zero billable acres (job %)', v_job.job_number;
    END IF;

    -- Acre-share percentages across owners (sum to exactly 100 -> penny-exact splits).
    SELECT array_agg(a / v_total_billable_acres * 100 ORDER BY ord)
      INTO v_acre_pcts FROM unnest(v_owner_acres) WITH ORDINALITY AS u(a, ord);

    v_group_id := gen_random_uuid();

    -- Create one draft invoice per owner (empty; filled in the chemical/fee loops below).
    FOR v_oidx IN 1 .. array_length(v_owner_ids, 1) LOOP
      v_member_acres := v_owner_acres[v_oidx];

      -- Fields this owner is billed for (informational header list).
      SELECT array_agg(DISTINCT fname ORDER BY fname) INTO v_member_field_names FROM (
        SELECT f.field_name AS fname
          FROM public._job_sprayed_shares_20270418(p_job_id) s
          JOIN fields f ON f.id = s.field_id
          WHERE s.customer_id = v_owner_ids[v_oidx]
      ) mf;

      v_invoice_number := next_invoice_number('field_application');
      INSERT INTO invoices (
        invoice_number, customer_id, invoice_type, status, invoice_date, due_date,
        total_amount_cents, total_cost_cents, paid_amount_cents, prepay_applied_cents,
        field_names, crop_type, total_acres, applicator_name, vehicle_name,
        application_date, header_notes, season, created_by, job_id,
        application_service_id, invoice_group_id
      ) VALUES (
        v_invoice_number, v_owner_ids[v_oidx], 'field_application', 'draft',
        (now() AT TIME ZONE 'America/Chicago')::date, NULL::date,  -- KI-14: the due-date trigger derives it from this owner's terms
        0, 0, 0, 0,
        COALESCE(v_member_field_names, v_field_names), v_crop_type, v_member_acres, v_applicator_name, v_vehicle_name,
        -- Sol r9 (Mason, 2026-11-22): job notes print only on the job customer's own invoice.
        v_job.job_date, CASE WHEN v_owner_ids[v_oidx] = v_job.customer_id THEN v_job.notes END,
        COALESCE(
          v_job.season,
          CASE WHEN extract(month FROM (now() AT TIME ZONE 'America/Chicago')::date) >= 10
               THEN extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::integer + 1
               ELSE extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::integer END
        ),
        p_performed_by, p_job_id, v_job.application_service_id, v_group_id
      ) RETURNING id INTO v_member_id;
      v_member_ids := array_append(v_member_ids, v_member_id);
    END LOOP;

    -- Chemical lines: split each chemical's agreed price/cost across owners BY acre share
    -- (penny-exact). qty / applied-acres are prorated by the same share.
    v_item_order := 0;
    FOR v_chem IN
      SELECT jc.id, jc.product_id, jc.rate_per_acre,
             safe_cents_qty(jc.cost_per_unit_cents, jc.sprayed_quantity) AS chem_cost,
             safe_cents_qty(jc.price_per_unit_cents, jc.sprayed_quantity) AS chem_price,
             jc.sprayed_quantity AS quantity,
             jc.customer_supplied, jc.unit AS job_unit,
             p.product_name, COALESCE(NULLIF(btrim(jc.unit), ''), p.unit_size) AS unit_size,
             -- #2341: the EPA number the job kept for this product, else the catalog's. #2457 (Mason 2026-12-01): a product the job
             -- kept with no number gets a dash, however the catalog changed since. "Not recorded" and no kept row: the catalog's.
             CASE WHEN public._job_kept_no_epa(p_job_id, jc.product_id) THEN '—'
                  ELSE COALESCE(public._job_kept_epa(p_job_id, jc.product_id), p.epa_registration) END AS epa_registration, p.product_form,
             COALESCE(NULLIF(btrim(jc.rate_unit), ''), NULLIF(btrim(jc.unit), ''), p.unit_size) AS rate_unit
      FROM (SELECT jc0.*, public._job_line_sprayed_qty_20270418(p_job_id, jc0.quantity) AS sprayed_quantity
              FROM job_chemicals jc0) jc JOIN products p ON p.id = jc.product_id
      WHERE jc.job_id = p_job_id ORDER BY p.product_name
      -- 20270207125000 (Luna): each product row stays as read (form, name, EPA number) until its line is written.
      FOR SHARE OF p
    LOOP
      v_item_order := v_item_order + 1;
      -- Own prices: the whole line is priced, checked and shared once at each price an owner pays, and each owner is billed from the
      -- sharing at theirs. So a line at one price is shared as before.
      v_owner_prices := ARRAY(SELECT (v_farm_prices->>(v_chem.id || ':' || u.id))::bigint FROM unnest(v_owner_ids) WITH ORDINALITY AS u(id, ord) ORDER BY u.ord);
      FOR v_farm_price IN SELECT DISTINCT u.price FROM unnest(v_owner_prices) WITH ORDINALITY AS u(price, ord) WHERE v_acre_pcts[u.ord] > 0 ORDER BY u.price NULLS FIRST LOOP
        -- 20270207125000 (Mason, 2026-11-22, "Redesign"): the line carries its real quantity in the product's sold unit,
        -- priced and checked once for the whole job line, then the quantity is allocated to the owners by acre share
        -- (largest remainder, so the owners' quantities add up to the line's).
        IF v_chem.customer_supplied THEN
          IF ROUND(COALESCE(v_chem.quantity, 0), 4) <= 0 THEN
            RAISE EXCEPTION 'JOB_LINE_QUANTITY_INVALID: % has no quantity on this job that can be recorded. Nothing was invoiced; correct the job''s quantity first.', v_chem.product_name USING ERRCODE = 'P0001';
          END IF;
          v_qtys := public._job_transfer_split_qty_20270207(ROUND(v_chem.quantity, 4), v_acre_pcts);
        ELSE
          SELECT * INTO v_line FROM public._job_transfer_line_price_20270207(
            v_chem.product_id,
            v_chem.product_name || ' for ' || (SELECT string_agg(v_owner_names[u.ord], ' and ' ORDER BY u.ord) FROM unnest(v_owner_prices) WITH ORDINALITY AS u(price, ord) WHERE u.price = v_farm_price AND v_acre_pcts[u.ord] > 0),
            v_chem.quantity, v_chem.job_unit, v_farm_price);
          v_qtys := public._job_transfer_split_qty_20270207(v_line.o_quantity, v_acre_pcts);
          -- Mason, 2026-11-26 ("Job-invoice cents: yes please, fix it before Dec 15"; Taha, 2026-11-27: split by acres):
          -- the line's amount is rounded once, as a single invoice bills it, and those cents are allocated to the owners
          -- by their billable acres (largest remainder, ties to the earlier owner; the helper's 0.0001 steps are whole
          -- cents here), so the owners' lines add up to the line exactly. An owner with a quantity but no cent then takes
          -- one from the owner furthest above its exact share that has two or more; with fewer cents than such owners,
          -- one stays at $0 and the check below refuses the line. A line's booked cost stays its cost x quantity, so on a
          -- line priced at cost an owner can bill a cent or so under its own booked cost (Taha, 2026-11-27: known limit).
          v_line_cents := safe_cents_qty(v_line.o_unit_price_cents, v_line.o_quantity);
          v_owner_cents := ARRAY(SELECT round(u.c * 10000)::bigint
            FROM unnest(public._job_transfer_split_qty_20270207(v_line_cents / 10000.0, v_owner_acres)) WITH ORDINALITY AS u(c, ord)
            ORDER BY u.ord);
          LOOP
            v_take := NULL;
            v_give := NULL;
            SELECT u.ord INTO v_take FROM unnest(v_owner_cents) WITH ORDINALITY AS u(c, ord)
             WHERE u.c = 0 AND v_qtys[u.ord] > 0 ORDER BY u.ord LIMIT 1;
            EXIT WHEN v_take IS NULL;
            SELECT u.ord INTO v_give FROM unnest(v_owner_cents) WITH ORDINALITY AS u(c, ord)
             WHERE u.c >= 2 ORDER BY u.c - v_line_cents * v_owner_acres[u.ord] / v_total_billable_acres DESC, u.ord LIMIT 1;
            EXIT WHEN v_give IS NULL;
            v_owner_cents[v_give] := v_owner_cents[v_give] - 1;
            v_owner_cents[v_take] := v_owner_cents[v_take] + 1;
          END LOOP;
        END IF;
        v_owners_ext := 0;
        v_owners_cost := 0;

        FOR v_oidx IN 1 .. array_length(v_owner_ids, 1) LOOP
          v_member_acres := v_owner_acres[v_oidx];
          -- Owner's applied amount = rate x their acres (their slice of the uniform-rate application).
          v_total_applied := CASE WHEN v_chem.rate_per_acre IS NOT NULL AND v_member_acres > 0
            THEN v_chem.rate_per_acre * v_member_acres ELSE NULL END;
          SELECT * INTO v_conversion
            FROM convert_to_gl_lb(v_total_applied, v_chem.rate_unit, v_chem.product_form);

          IF v_chem.customer_supplied THEN
            CONTINUE WHEN v_qtys[v_oidx] <= 0;
            -- The grower's own product: a $0 information line with no catalog link (Mason, 2026-11-22, "$0 info line"):
            -- never a sale of ours, so no below-cost check, restricted-use sales record or sales report counts it.
            INSERT INTO invoice_items (
              invoice_id, product_id, description, quantity, unit_size, unit_price_cents, extended_cents,
              cost_cents, sort_order, acres, rate_per_acre, rate_unit,
              total_applied, total_applied_unit, total_applied_gl_lb, gl_lb_unit,
              epa_registration, product_form, is_application_fee, price_source
            ) VALUES (
              v_member_ids[v_oidx], NULL, v_chem.product_name || ' (customer supplied)',
              v_qtys[v_oidx], v_chem.unit_size, 0, 0, 0,
              v_item_order, v_member_acres,
              v_chem.rate_per_acre, v_chem.rate_unit, v_total_applied,
              COALESCE(v_chem.rate_unit, v_chem.unit_size),
              v_conversion.converted_value, v_conversion.converted_unit,
              v_chem.epa_registration, v_chem.product_form, false, 'manual'
            );
          ELSE
            v_owner_ext := v_owner_cents[v_oidx];
            -- Mason, 2026-11-22 ("Allow up to 50c"): each owner's line within 50 cents of its exact share, never $0.
            IF v_owner_prices[v_oidx] IS NOT DISTINCT FROM v_farm_price AND v_acre_pcts[v_oidx] > 0 AND (
                 v_qtys[v_oidx] <= 0
                 OR (v_owner_ext = 0 AND v_line.o_exact_cents > 0)
                 OR abs(v_owner_ext - v_line.o_exact_cents * v_acre_pcts[v_oidx] / 100) > 50
                 OR abs(safe_cents_qty(v_line.o_cost_cents, v_qtys[v_oidx])
                        - v_line.o_exact_cost_cents * v_acre_pcts[v_oidx] / 100) > 50) THEN
              RAISE EXCEPTION 'JOB_LINE_ROUNDING: % can''t be split between this job''s owners to 4 decimals in % without an owner''s amount changing by more than $0.50. Nothing was invoiced; record this product in a smaller sold unit first.', v_chem.product_name, v_line.o_unit USING ERRCODE = 'P0001';
            END IF;
            v_owners_ext := v_owners_ext + v_owner_ext;
            v_owners_cost := v_owners_cost + safe_cents_qty(v_line.o_cost_cents, v_qtys[v_oidx]);
            CONTINUE WHEN v_qtys[v_oidx] <= 0 OR v_owner_prices[v_oidx] IS DISTINCT FROM v_farm_price;
            INSERT INTO invoice_items (
              invoice_id, product_id, description, quantity, unit_size, unit_price_cents, extended_cents,
              cost_cents, sort_order, acres, rate_per_acre, rate_unit,
              total_applied, total_applied_unit, total_applied_gl_lb, gl_lb_unit,
              epa_registration, product_form, is_application_fee, price_source
            ) VALUES (
              v_member_ids[v_oidx], v_chem.product_id, v_chem.product_name,
              v_qtys[v_oidx], v_line.o_unit, v_line.o_unit_price_cents, v_owner_ext, v_line.o_cost_cents,
              v_item_order, v_member_acres,
              v_chem.rate_per_acre, v_chem.rate_unit, v_total_applied,
              COALESCE(v_chem.rate_unit, v_chem.unit_size),
              v_conversion.converted_value, v_conversion.converted_unit,
              v_chem.epa_registration, v_chem.product_form, false, 'manual'
            );
          END IF;
        END LOOP;
        -- Luna round 3: the owners' lines together also stay within 50 cents of the whole line (Mason, "Allow up to 50c").
        -- Sol round 4: nested, so a customer-supplied line never reads v_line (unassigned when it is the job's first line).
        IF NOT v_chem.customer_supplied THEN
          IF abs(v_owners_ext - v_line.o_exact_cents) > 50 OR abs(v_owners_cost - v_line.o_exact_cost_cents) > 50 THEN
            RAISE EXCEPTION 'JOB_LINE_ROUNDING: % can''t be split between this job''s owners to 4 decimals in % without the line''s total or cost changing by more than $0.50. Nothing was invoiced; record this product in a smaller sold unit first.', v_chem.product_name, v_line.o_unit USING ERRCODE = 'P0001';
          END IF;
        END IF;
      END LOOP;
    END LOOP;

    -- Per-owner totals, per-acre application fee, header flip, and per-member commission.
    FOR v_oidx IN 1 .. array_length(v_owner_ids, 1) LOOP
      v_member_id := v_member_ids[v_oidx];
      v_member_acres := v_owner_acres[v_oidx];

      -- 20270207125000: a chemical line's cost is per sold unit; its booked cost is cost x quantity.
      SELECT COALESCE(SUM(extended_cents), 0), COALESCE(SUM(safe_cents_qty(COALESCE(cost_cents, 0), quantity)), 0)
        INTO v_member_total, v_member_cost
        FROM invoice_items WHERE invoice_id = v_member_id;

      -- DELTA-8 per-acre machine fee at this owner's own rate, on this owner's acres.
      IF v_job.application_service_id IS NOT NULL AND v_member_acres > 0 THEN
        v_fee := compute_application_service_fee(
                   v_job.application_service_id, v_owner_ids[v_oidx], v_member_acres, v_job.season);
        v_fee_c  := COALESCE((v_fee->>'total_fee_cents')::bigint, 0);
        v_cost_c := COALESCE((v_fee->>'total_cost_cents')::bigint, 0);
        IF v_fee_c > 0 THEN
          v_item_order := v_item_order + 1;
          INSERT INTO invoice_items (
            invoice_id, description, quantity, unit_size, unit_price_cents, extended_cents,
            cost_cents, sort_order, acres, rate_per_acre, rate_unit,
            is_application_fee, price_source
          ) VALUES (
            v_member_id, COALESCE(v_fee->>'service_name', 'Application'), v_member_acres, 'acre',
            ROUND(v_fee_c / v_member_acres)::bigint, v_fee_c,
            v_cost_c, v_item_order, v_member_acres,
            ROUND(v_fee_c / v_member_acres)::bigint, 'acre',
            true, 'tier'
          );
          v_member_total := v_member_total + v_fee_c;
          v_member_cost  := v_member_cost + v_cost_c;
        END IF;
      END IF;

      UPDATE invoices SET total_amount_cents = v_member_total, total_cost_cents = v_member_cost
        WHERE id = v_member_id;

      -- one invoice_shares row (100% of this member -> itself) so statements/year-end read it.
      INSERT INTO invoice_shares (invoice_id, customer_id, customer_name, split_percentage, acres, amount_cents, is_primary, sort_order)
      VALUES (v_member_id, v_owner_ids[v_oidx], v_owner_names[v_oidx], 100.0, v_member_acres, v_member_total,
              COALESCE(v_owner_primary[v_oidx], false), v_oidx);

      -- DELTA-4: draft -> unposted now that the member is fully built.
      UPDATE invoices SET status = 'unposted' WHERE id = v_member_id;
    END LOOP;

    -- Commission split resolution (mirror of the single-owner path: snapshot on the job,
    -- else the parent quote's split, else the customer default for pre-U8 jobs).
    v_commission_split := v_job.commission_split;
    IF v_commission_split IS NULL THEN
      IF v_job.quote_id IS NOT NULL THEN
        SELECT q.commission_split INTO v_commission_split FROM quotes q WHERE q.id = v_job.quote_id;
      ELSE
        SELECT c.default_commission_split INTO v_commission_split FROM customers c WHERE c.id = v_job.customer_id;
      END IF;
    END IF;

    -- Anchor = the primary owner's member (else the first). jobs.invoice_id is a scalar,
    -- so it points at the anchor; siblings are found via invoices.invoice_group_id / job_id.
    -- v_member_ids[i] corresponds to v_owner_ids[i] / v_owner_primary[i] (same build order).
    v_anchor_id := v_member_ids[1];
    FOR v_oidx IN 1 .. array_length(v_owner_ids, 1) LOOP
      IF COALESCE(v_owner_primary[v_oidx], false) THEN
        v_anchor_id := v_member_ids[v_oidx];
        EXIT;
      END IF;
    END LOOP;

    UPDATE jobs SET status = 'invoiced', invoice_id = v_anchor_id,
      commission_split = COALESCE(commission_split, v_commission_split, '{"splits":[]}'::jsonb)
    WHERE id = p_job_id;
    UPDATE application_records SET invoice_id = v_anchor_id WHERE source_type = 'job' AND source_id = p_job_id;

    -- Per-member commission: on THAT member's chemical-line profit (product lines only,
    -- excludes the per-acre fee). Each member's base is its amount less its own booked cost (cost x quantity), so the
    -- members' bases together can differ from the whole job's chemical profit by the owners' cost rounding.
    FOR v_oidx IN 1 .. array_length(v_member_ids, 1) LOOP
      v_member_id := v_member_ids[v_oidx];
      SELECT COALESCE(SUM(COALESCE(ii.extended_cents, 0) - safe_cents_qty(COALESCE(ii.cost_cents, 0), COALESCE(ii.quantity, 1))), 0)
        INTO v_member_profit_cents
      FROM invoice_items ii
      WHERE ii.invoice_id = v_member_id
        AND COALESCE(ii.is_application_fee, false) = false
        AND ii.product_id IS NOT NULL;

      PERFORM _insert_commissions_for_job(
        p_job_id, v_member_id, v_owner_ids[v_oidx],
        v_member_profit_cents::numeric / 100.0,
        v_commission_split,
        (now() AT TIME ZONE 'America/Chicago')::date
      );

      -- Per-member creation audit row (mirror of the single path's invoice_created row).
      INSERT INTO financial_audit_log (
        operation_type, entity_type, entity_id, actor_user_id, actor_role,
        new_values, total_impact_cents, description
      ) VALUES (
        'invoice_created', 'invoice', v_member_id, auth.uid(),
        (SELECT role FROM profiles WHERE id = auth.uid()),
        jsonb_build_object(
          'invoice_number', (SELECT invoice_number FROM invoices WHERE id = v_member_id),
          'job_id', p_job_id,
          'customer_id', v_owner_ids[v_oidx],
          'invoice_group_id', v_group_id,
          'total_cents', (SELECT total_amount_cents FROM invoices WHERE id = v_member_id)
        ),
        (SELECT total_amount_cents FROM invoices WHERE id = v_member_id),
        'Split invoice ' || (SELECT invoice_number FROM invoices WHERE id = v_member_id) ||
          ' created from job ' || v_job.job_number || ' (per-owner group)'
      );
    END LOOP;

    INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
    VALUES ('job_invoiced',
      'Job ' || v_job.job_number || ' transferred to a ' || array_length(v_member_ids, 1) ||
        '-owner split invoice group',
      COALESCE(p_performed_by, auth.uid()), 'job', p_job_id, v_job.customer_id);

    v_result := jsonb_build_object(
      'success', true, 'job_id', p_job_id,
      'invoice_id', v_anchor_id,
      'invoice_ids', to_jsonb(v_member_ids),
      'invoice_group_id', v_group_id,
      'invoice_count', array_length(v_member_ids, 1),
      'split', true
    );

    IF p_idempotency_key IS NOT NULL THEN
      PERFORM save_idempotency(p_idempotency_key, 'transfer_job_to_invoice', v_result);
    END IF;

    RETURN v_result;
  END IF;
  -- ================= end multi-owner group path =================

  -- Fail-safe for legacy single-owner defaults that predate the deferred table guard.
  -- Match the multi-owner FIELD_SPLIT_NOT_100 validation before creating any invoice rows.
  IF EXISTS (
    SELECT 1 FROM public._job_sprayed_shares_20270418(p_job_id) s
    GROUP BY s.field_id HAVING sum(s.split_pct) < 99.99 OR sum(s.split_pct) > 100.01
  ) THEN
    RAISE EXCEPTION 'FIELD_SPLIT_NOT_100: one or more of this job''s fields has billing splits that do not total 100%%. Fix the field billing defaults before invoicing.';
  END IF;

  -- Sol round 6 (Mason, 2026-11-22: each owner is billed for their own fields' acres): a job whose fields are all
  -- billed to one owner is invoiced to that owner (header, receivable, restricted-use buyer, commissions), even when
  -- the job's own customer is someone else; a job with no fields stays on the job's customer. Sol round 8: the payer
  -- saved on the job, the one its screen names.
  SELECT s.customer_id INTO v_payer_id FROM public._job_sprayed_shares_20270418(p_job_id) s LIMIT 1;
  v_payer_id := COALESCE(v_payer_id, v_job.customer_id);

  -- OVERNIGHT FIX (Run 2 cycle 6 — invoice-number canonicalization, Codex-confirmed MEDIUM):
  -- use the shared next_invoice_number() — the SAME invoice_number_seq, 'invoice_number:INV:<year>'
  -- advisory lock, and setval self-heal that every other invoice creator AND the
  -- invoices.invoice_number column default use. The previous inline
  -- `pg_advisory_xact_lock(hashtext('invoice_number'))` + MAX(regexp_replace(...))+1 scan took a
  -- DIFFERENT advisory-lock key, so it did not serialize against other INV creators (two callers
  -- could compute the same number -> 23505 on the UNIQUE index invoices_invoice_number_key,
  -- aborting the transfer) and it never advanced invoice_number_seq.
  v_invoice_number := next_invoice_number('field_application');

  INSERT INTO invoices (
    invoice_number, customer_id, invoice_type, status, invoice_date, due_date,
    total_amount_cents, total_cost_cents, paid_amount_cents, prepay_applied_cents,
    field_names, crop_type, total_acres, applicator_name, vehicle_name,
    application_date, header_notes, season, created_by, job_id,
    application_service_id
  ) VALUES (
    -- insert as 'draft' (DELTA-1) — trg_invoice_draft_insert rejects non-draft,
    -- non-credit_memo inserts; DELTA-4 flips to 'unposted' once fully built.
    v_invoice_number, v_payer_id, 'field_application', 'draft',
    (now() AT TIME ZONE 'America/Chicago')::date, NULL::date,  -- KI-14: the due-date trigger derives it from this owner's terms
    COALESCE(v_job.total_price_cents, 0), 0, 0, 0,
    v_field_names, v_crop_type, v_total_acres, v_applicator_name, v_vehicle_name,
    -- Sol r9 (Mason, 2026-11-22): job notes print only on the job customer's own invoice.
    v_job.job_date, CASE WHEN v_payer_id = v_job.customer_id THEN v_job.notes END,
    -- N2-7 #109<<< stamp the JOB's season, not the season-of-now. An invoice cut in a
    -- later season for a prior-season job must file under the job's season (reports/
    -- year-end read invoices.season). invoices.season is NOT NULL and jobs.season is
    -- nullable, so COALESCE back to the ORIGINAL CURRENT_DATE-based expression when the
    -- job has no season — never stamp NULL, and legacy null-season jobs behave exactly
    -- as before this migration.
    COALESCE(
      v_job.season,
      CASE WHEN extract(month FROM (now() AT TIME ZONE 'America/Chicago')::date) >= 10
           THEN extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::integer + 1
           ELSE extract(year FROM (now() AT TIME ZONE 'America/Chicago')::date)::integer END
    ),
    -- >>>N2-7 #109
    p_performed_by, p_job_id, v_job.application_service_id
  ) RETURNING id INTO v_invoice_id;

  FOR v_chem IN
    SELECT jc.id, jc.product_id, jc.rate_per_acre,
           safe_cents_qty(jc.cost_per_unit_cents, jc.sprayed_quantity) AS chem_cost,
           safe_cents_qty(jc.price_per_unit_cents, jc.sprayed_quantity) AS chem_price,
           jc.sprayed_quantity AS quantity, jc.customer_supplied, jc.unit AS job_unit,
           p.product_name, COALESCE(NULLIF(btrim(jc.unit), ''), p.unit_size) AS unit_size,
             -- #2341: the EPA number the job kept for this product, else the catalog's. #2457 (Mason 2026-12-01): a product the job
             -- kept with no number gets a dash, however the catalog changed since. "Not recorded" and no kept row: the catalog's.
             CASE WHEN public._job_kept_no_epa(p_job_id, jc.product_id) THEN '—'
                  ELSE COALESCE(public._job_kept_epa(p_job_id, jc.product_id), p.epa_registration) END AS epa_registration, p.product_form,
           COALESCE(NULLIF(btrim(jc.rate_unit), ''), NULLIF(btrim(jc.unit), ''), p.unit_size) AS rate_unit
    FROM (SELECT jc0.*, public._job_line_sprayed_qty_20270418(p_job_id, jc0.quantity) AS sprayed_quantity
            FROM job_chemicals jc0) jc JOIN products p ON p.id = jc.product_id
    WHERE jc.job_id = p_job_id ORDER BY p.product_name
      -- 20270207125000 (Luna): each product row stays as read (form, name, EPA number) until its line is written.
      FOR SHARE OF p
  LOOP
    v_item_order := v_item_order + 1;
    -- U4<<< a grower-supplied product costs us nothing (we didn't buy it) — keep
    -- it OUT of the invoice cost so margin isn't understated. (#53/#54)
    -- >>>U4
    v_total_applied := CASE WHEN v_chem.rate_per_acre IS NOT NULL AND v_total_acres > 0
      THEN v_chem.rate_per_acre * v_total_acres ELSE NULL END;
    -- DELTA-6: call convert_to_gl_lb unconditionally so v_conversion always receives a
    -- tuple structure (the helper returns one row even for NULL inputs); an unrated line
    -- yields (NULL, NULL) without leaving v_conversion unassigned.
    SELECT * INTO v_conversion
      FROM convert_to_gl_lb(v_total_applied, v_chem.rate_unit, v_chem.product_form);
    -- 20270207125000 (Mason, 2026-11-22, "Redesign"): the line carries its real quantity in the product's sold unit,
    -- with a price and cost per sold unit (_job_transfer_line_price_20270207 checks it against cost and rounding).
    IF v_chem.customer_supplied THEN
      IF ROUND(COALESCE(v_chem.quantity, 0), 4) <= 0 THEN
        RAISE EXCEPTION 'JOB_LINE_QUANTITY_INVALID: % has no quantity on this job that can be recorded. Nothing was invoiced; correct the job''s quantity first.', v_chem.product_name USING ERRCODE = 'P0001';
      END IF;
      -- The grower's own product: a $0 information line with no catalog link (Mason, 2026-11-22, "$0 info line").
      INSERT INTO invoice_items (
        invoice_id, product_id, description, quantity, unit_size, unit_price_cents, extended_cents,
        cost_cents, sort_order, acres, rate_per_acre, rate_unit,
        total_applied, total_applied_unit, total_applied_gl_lb, gl_lb_unit,
        epa_registration, product_form, is_application_fee, price_source
      ) VALUES (
        v_invoice_id, NULL, v_chem.product_name || ' (customer supplied)',
        ROUND(v_chem.quantity, 4), v_chem.unit_size, 0, 0, 0,
        v_item_order, v_total_acres,
        v_chem.rate_per_acre, v_chem.rate_unit, v_total_applied,
        COALESCE(v_chem.rate_unit, v_chem.unit_size),
        v_conversion.converted_value, v_conversion.converted_unit,
        v_chem.epa_registration, v_chem.product_form, false, 'manual'
      );
    ELSE
      SELECT * INTO v_line FROM public._job_transfer_line_price_20270207(
        v_chem.product_id, v_chem.product_name || ' for ' || (SELECT c.farm_name FROM customers c WHERE c.id = v_payer_id), v_chem.quantity, v_chem.job_unit, (v_farm_prices->>(v_chem.id || ':' || v_payer_id))::bigint);
      v_owner_ext := safe_cents_qty(v_line.o_unit_price_cents, v_line.o_quantity);
      v_line_sum := v_line_sum + v_owner_ext;
      v_total_cost_cents := v_total_cost_cents + safe_cents_qty(v_line.o_cost_cents, v_line.o_quantity);
      INSERT INTO invoice_items (
        invoice_id, product_id, description, quantity, unit_size, unit_price_cents, extended_cents,
        cost_cents, sort_order, acres, rate_per_acre, rate_unit,
        total_applied, total_applied_unit, total_applied_gl_lb, gl_lb_unit,
        epa_registration, product_form, is_application_fee, price_source
      ) VALUES (
        v_invoice_id, v_chem.product_id, v_chem.product_name,
        v_line.o_quantity, v_line.o_unit, v_line.o_unit_price_cents, v_owner_ext, v_line.o_cost_cents,
        v_item_order, v_total_acres,
        v_chem.rate_per_acre, v_chem.rate_unit, v_total_applied,
        COALESCE(v_chem.rate_unit, v_chem.unit_size),
        v_conversion.converted_value, v_conversion.converted_unit,
        v_chem.epa_registration, v_chem.product_form, false, 'manual'
      );
    END IF;
  END LOOP;

  -- 20270207125000: the header bills the lines as written (they differ from the job's own total only by the rounding
  -- allowed above).
  UPDATE invoices SET total_amount_cents = v_line_sum, total_cost_cents = v_total_cost_cents WHERE id = v_invoice_id;

  IF EXISTS (SELECT 1 FROM public._job_sprayed_shares_20270418(p_job_id)) THEN
    FOR v_share IN
      SELECT s.customer_id, c.farm_name,
        CASE WHEN sum(COALESCE(s.acres_to_treat, 0)) > 0
          THEN sum(s.split_pct * COALESCE(s.acres_to_treat, 0)) / sum(COALESCE(s.acres_to_treat, 0))
          ELSE avg(s.split_pct) END AS avg_split_pct,
        sum(COALESCE(s.acres_to_treat, 0)) *
          CASE WHEN sum(COALESCE(s.acres_to_treat, 0)) > 0
            THEN sum(s.split_pct * COALESCE(s.acres_to_treat, 0)) / sum(COALESCE(s.acres_to_treat, 0))
            ELSE avg(s.split_pct) END / 100.0 AS share_acres,
        bool_or(s.is_primary) AS is_primary,
        max(s.pricing_note) AS pricing_note,
        row_number() OVER (ORDER BY bool_or(s.is_primary) DESC, c.farm_name) AS sort_ord,
        sum(CASE WHEN sum(COALESCE(s.acres_to_treat, 0)) > 0
          THEN sum(s.split_pct * COALESCE(s.acres_to_treat, 0)) / sum(COALESCE(s.acres_to_treat, 0))
          ELSE avg(s.split_pct) END) OVER () AS pct_total
      FROM public._job_sprayed_shares_20270418(p_job_id) s
      JOIN customers c ON c.id = s.customer_id
      GROUP BY s.customer_id, c.farm_name
    LOOP
      DECLARE v_amount bigint; v_ppa bigint;
      BEGIN
        -- 20270207125000 (Mason, 2026-11-22: "we never bill flat per acre it is always summary of chemical and sales
        -- lines"): each share is its part of the lines; a field's per-acre price is not billed, so the per-acre
        -- application fee below applies as on any other field. Luna round 2: the shares split exactly the lines
        -- (cumulative rounding over the shares' own percentage total), so a 99.99% split still bills every cent.
        v_share_cum_pct := v_share_cum_pct + v_share.avg_split_pct;
        v_amount := ROUND(v_line_sum * v_share_cum_pct / v_share.pct_total)::bigint - v_share_cum_cents;
        v_share_cum_cents := v_share_cum_cents + v_amount;
        v_ppa := NULL;
        INSERT INTO invoice_shares (invoice_id, customer_id, customer_name, split_percentage, acres, amount_cents, is_primary, sort_order, price_per_acre_cents, pricing_note)
        VALUES (v_invoice_id, v_share.customer_id, v_share.farm_name, v_share.avg_split_pct,
                v_total_acres * v_share.avg_split_pct / v_share.pct_total, v_amount, v_share.is_primary, v_share.sort_ord, v_ppa, v_share.pricing_note);
        v_share_total := v_share_total + v_amount;
      END;
    END LOOP;
    -- OVERNIGHT FIX (Run 2 cycle 2, finding #3 — penny-drift): reconcile the header to the share
    -- sum for BOTH the override AND the percentage-split path (was override-only). Independent
    -- per-customer ROUND(total_price_cents * pct/100) can drift ±1c on odd-cent splits, so without
    -- this the percentage-split header stayed at total_price_cents while invoice_shares summed a cent
    -- off — and get_customer_year_end_summary / get_detailed_statement_data read invoice_shares.amount_cents,
    -- so statements wouldn't tie. v_share_total is the exact sum of the shares; DELTA-8 then adds the
    -- per-acre fee to both shares and header, preserving the tie. The single-customer ELSE branch
    -- already inserts header = its one share, so it ties without this.
    UPDATE invoices SET total_amount_cents = v_share_total WHERE id = v_invoice_id;
  ELSE
    INSERT INTO invoice_shares (invoice_id, customer_id, customer_name, split_percentage, acres, amount_cents, is_primary, sort_order)
    SELECT v_invoice_id, v_job.customer_id, c.farm_name, 100.0, v_total_acres, v_line_sum, true, 1
    FROM customers c WHERE c.id = v_job.customer_id;
  END IF;

  -- DELTA-8 (G1 per-acre application fee, PER-CUSTOMER rate): now that invoice_shares exist,
  -- charge each billed customer the per-acre machine fee at that customer's own rate; add each
  -- customer's fee to their share, emit one is_application_fee line, fold into the header.
  IF v_job.application_service_id IS NOT NULL AND v_total_acres > 0 THEN
    FOR v_share IN
      SELECT id, customer_id,
             CASE WHEN count(*) OVER () = 1 AND public._job_sprayed_record_20270418(p_job_id) IS NOT NULL THEN v_total_acres ELSE COALESCE(acres, 0) END AS acres,  -- KI-185: unrounded
             price_per_acre_cents
      FROM invoice_shares WHERE invoice_id = v_invoice_id
    LOOP
      -- A grower on a price_override (all-inclusive $/acre) does NOT also pay the per-acre
      -- machine fee, or they'd be double-charged (mirrors save_field_app_invoice).
      IF v_share.price_per_acre_cents IS NOT NULL THEN CONTINUE; END IF;
      v_fee := compute_application_service_fee(
                 v_job.application_service_id, v_share.customer_id, v_share.acres, v_job.season);
      v_fee_c  := COALESCE((v_fee->>'total_fee_cents')::bigint, 0);
      v_cost_c := COALESCE((v_fee->>'total_cost_cents')::bigint, 0);
      v_fee_total := v_fee_total + v_fee_c;
      v_fee_cost  := v_fee_cost  + v_cost_c;
      v_fee_acres := v_fee_acres + v_share.acres;
      IF v_fee_c <> 0 THEN
        UPDATE invoice_shares SET amount_cents = amount_cents + v_fee_c WHERE id = v_share.id;
      END IF;
    END LOOP;

    IF v_fee_total > 0 AND v_fee_acres > 0 THEN
      v_item_order := v_item_order + 1;
      INSERT INTO invoice_items (
        invoice_id, description, quantity, unit_size, unit_price_cents, extended_cents,
        cost_cents, sort_order, acres, rate_per_acre, rate_unit,
        is_application_fee, price_source
      ) VALUES (
        v_invoice_id, COALESCE(v_fee->>'service_name', 'Application'), v_fee_acres, 'acre',
        ROUND(v_fee_total / v_fee_acres)::bigint, v_fee_total,
        v_fee_cost, v_item_order, v_fee_acres,
        ROUND(v_fee_total / v_fee_acres)::bigint, 'acre',
        true, 'tier'
      );
      UPDATE invoices SET
        total_amount_cents = COALESCE(total_amount_cents, 0) + v_fee_total,
        total_cost_cents   = total_cost_cents + v_fee_cost
      WHERE id = v_invoice_id;
    END IF;
  END IF;
  -- END DELTA-8

  -- U8<<< (#99): resolve the commission split. New jobs carry a creation-time
  -- snapshot (quote-born: the quote's split via create_job_from_quote_section;
  -- direct: the customer default via trg_jobs_snapshot_commission_split), so this
  -- fallback only fires for PRE-U8 jobs. Order-channel parity (Codex R3 P1): a
  -- quote-born job uses the parent quote's split and ONLY that — convert_quote_to_order
  -- passes only v_quote.commission_split, so a NULL quote split pays no commission,
  -- never the customer default. A pre-U8 direct job uses the customer default, like
  -- a direct order. Codex R2 P2: the resolved fallback is PERSISTED onto the job in
  -- the same UPDATE that flips it to 'invoiced', so attribution locks at first use.
  v_commission_split := v_job.commission_split;
  IF v_commission_split IS NULL THEN
    IF v_job.quote_id IS NOT NULL THEN
      SELECT q.commission_split INTO v_commission_split FROM quotes q WHERE q.id = v_job.quote_id;
    ELSE
      SELECT c.default_commission_split INTO v_commission_split FROM customers c WHERE c.id = v_job.customer_id;
    END IF;
  END IF;
  -- >>>U8

  UPDATE jobs SET status = 'invoiced', invoice_id = v_invoice_id,
    -- U8 (Codex R2 P2 + R4 P1): persist the resolution — even a nothing-anywhere
    -- result locks as the empty sentinel so re-invoices never re-read live sources.
    commission_split = COALESCE(commission_split, v_commission_split, '{"splits":[]}'::jsonb)
  WHERE id = p_job_id;
  UPDATE application_records SET invoice_id = v_invoice_id WHERE source_type = 'job' AND source_id = p_job_id;

  -- DELTA-4: invoice was inserted as 'draft'; flip to 'unposted' now that items, shares and
  -- totals are final. draft -> unposted is allowed by _enforce_invoice_status_transition.
  UPDATE invoices SET status = 'unposted' WHERE id = v_invoice_id;

  -- U8<<< (#99): mint the application-channel commissions — chemical-line profit only.
  -- Mirror of the order channel (convert_quote_to_order → _insert_commissions_for_order).
  -- Profit basis: the chemical lines just written to THIS invoice. The per-acre machine
  -- fee (is_application_fee=true, product_id NULL) is excluded per the owner rule, and
  -- customer-supplied lines carry $0 price AND $0 cost so they contribute exactly 0.
  -- invoice_items money is bigint CENTS; commissions are numeric DOLLARS → /100.0.
  -- The helper no-ops on a NULL/splits-less split and validates a present one
  -- (COMMISSION_SPLIT_INVALID aborts, matching the order-conversion behavior).
  -- Pending amounts stay in sync with later unposted-invoice edits via the
  -- recompute in the item-rewrite path (Codex R2 P1), mirroring update_order_items.
  SELECT COALESCE(SUM(COALESCE(ii.extended_cents, 0) - safe_cents_qty(COALESCE(ii.cost_cents, 0), COALESCE(ii.quantity, 1))), 0)
    INTO v_chem_profit_cents
  FROM invoice_items ii
  WHERE ii.invoice_id = v_invoice_id
    AND COALESCE(ii.is_application_fee, false) = false
    AND ii.product_id IS NOT NULL;

  PERFORM _insert_commissions_for_job(
    p_job_id, v_invoice_id, v_payer_id,
    v_chem_profit_cents::numeric / 100.0,
    v_commission_split,
    (now() AT TIME ZONE 'America/Chicago')::date
  );
  -- >>>U8

  -- DELTA-5: log to activity_feed (performed_by NOT NULL: COALESCE to auth.uid()).
  INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES ('job_invoiced',
    'Job ' || v_job.job_number || ' transferred to invoice ' || v_invoice_number,
    COALESCE(p_performed_by, auth.uid()), 'job', p_job_id, v_job.customer_id);

  -- OVERNIGHT FIX (finding #3): write the canonical 'invoice_created' financial_audit_log row
  -- the other six invoice creators write, so the append-only money ledger records creation
  -- provenance for job-built invoices too. Read the FINAL header total back (DELTA-8 may have
  -- adjusted it). Shape mirrors save_field_app_invoice's invoice_created row.
  INSERT INTO financial_audit_log (
    operation_type, entity_type, entity_id, actor_user_id, actor_role,
    new_values, total_impact_cents, description
  ) VALUES (
    'invoice_created', 'invoice', v_invoice_id, auth.uid(),
    (SELECT role FROM profiles WHERE id = auth.uid()),
    jsonb_build_object(
      'invoice_number', v_invoice_number,
      'job_id', p_job_id,
      'customer_id', v_payer_id,
      'total_cents', (SELECT total_amount_cents FROM invoices WHERE id = v_invoice_id)
    ),
    (SELECT total_amount_cents FROM invoices WHERE id = v_invoice_id),
    'Invoice ' || v_invoice_number || ' created from job ' || v_job.job_number
  );

  v_result := jsonb_build_object('success', true, 'job_id', p_job_id, 'invoice_id', v_invoice_id, 'invoice_number', v_invoice_number);

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'transfer_job_to_invoice', v_result);
  END IF;

  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public._transfer_job_to_invoice_intent_impl_20260908(uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;

DO $postflight$
DECLARE v_wrong text;
BEGIN
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_wrong FROM (VALUES
      ('public._quote_section_sets_price(public.quote_sections,date)', '483db7e041adefa14cc4cb635cd5cf8f', false, 's', '{postgres=X/postgres}'),
      ('public._quote_item_sent_price_unit(uuid,uuid)', '1c2a8c579216d18138af733fb3aa52bc', false, 's', '{postgres=X/postgres}'),
      ('public._quote_line_other_unit(uuid,uuid,uuid,numeric,text)', 'da9b95398bee75763093e80b7c7adbe1', false, 's', '{postgres=X/postgres}'),
      ('public._sent_quote_sets_price(uuid,date)', '5982427fdb6676c6df616d8ec436b9ad', false, 's', '{postgres=X/postgres}'),
      ('public._farm_level_price(integer,numeric,numeric,numeric)', '39cd8c34bb35757ac88c39e4eda2a19b', false, 'i', '{postgres=X/postgres}'),
      ('public._farm_quote_prices(uuid,uuid,uuid[],date)', 'b7bd311c641263eecd44913cc0bfbaee', true, 's', '{postgres=X/postgres}'),
      ('public._field_job_share_basis(uuid)', 'b1806492f00965ed4999108e7f694209', true, 's', '{postgres=X/postgres}'),
      ('public._field_job_line_weights(jsonb,uuid)', '54c62da6bd2cb0fba0d0383e1fa73d1b', true, 's', '{postgres=X/postgres}'),
      ('public._field_job_product_payers(uuid)', '5d341a16252dd35ae9f5a5a28193b8c6', true, 's', '{postgres=X/postgres}'),
      ('public._field_job_payer_prices(uuid)', '6d25f73bb34e6a3e3cfd00b64d410bda', true, 's', '{postgres=X/postgres}'),
      ('public._job_farm_prices(uuid)', '5b1cb16fef7a79dd644532dd1fde5124', true, 's', '{postgres=X/postgres}'),
      ('public._field_app_quote_eligible(public.quotes,uuid,uuid[],date)', '2d451466f5be720c79f4945963e26771', false, 's', '{postgres=X/postgres}'),
      ('public._field_app_sent_quote_price_cents(uuid,uuid[],uuid[],date)', '3181dc0d98ec1c84fac949dc8b292d8a', false, 'v', '{postgres=X/postgres}'),
      ('public.save_field_app_invoice(uuid,jsonb,jsonb,jsonb,uuid,uuid,text)', '4df258d03814cdab82362202678d2d42', true, 'v', '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
      ('public._preview_field_app_invoice_split_impl_20260908(jsonb,jsonb,uuid,uuid,date)', 'a4d692c855f970197ac4002fc314324d', true, 's', '{postgres=X/postgres}'),
      ('public.create_invoice_from_blend_ticket(uuid,uuid,text,text,jsonb)', 'db6c18f85f8608d5cbbfc81383242a8d', true, 'v', '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
      ('public._save_field_app_split_invoice_impl(uuid,uuid,jsonb,jsonb,jsonb,uuid,uuid,text,text)', '41316bfb88ccc3fe796e5eeb80925e98', true, 'v', '{postgres=X/postgres}'),
      ('public._field_job_price_options(uuid)', '3dbf551f240f6330c28e749e9855bebd', true, 's', '{postgres=X/postgres}'),
      ('public._field_job_prices(uuid)', '818cce66f394ee0bdb329709fcf344dc', true, 's', '{postgres=X/postgres}'),
      ('public._field_job_usage_lines(uuid)', '3042e947824b2990967c59c9febdc68b', true, 's', '{postgres=X/postgres}'),
      ('public._field_job_bill_basis(uuid)', 'd96cb8bdf61e54481f640b284faf7733', true, 's', '{postgres=X/postgres}'),
      ('public._field_job_split_bill(jsonb,uuid)', 'ad30685df16686c114e14f5a005bf219', true, 's', '{postgres=X/postgres}'),
      ('public._field_job_total_reasons(jsonb,jsonb)', '9e3c562ee16acd5a55db2164fffce9db', true, 'i', '{postgres=X/postgres}'),
      ('public._field_job_billing_answer(uuid)', '737d6d843baa747496379cdd171f6dfd', true, 's', '{postgres=X/postgres}'),
      ('public._field_job_as_billed(uuid,jsonb)', '479576770520a7631976ec9f30927f7d', true, 's', '{postgres=X/postgres}'),
      ('public._job_transfer_line_price_20270207(uuid,text,numeric,text,bigint)', '804809f4a23e3d65d3700a852545f80a', false, 'v', '{postgres=X/postgres}'),
      ('public._transfer_job_to_invoice_intent_impl_20260908(uuid,uuid,text)', '062906019d7d0c0ecbbba383559e8e3f', true, 'v', '{postgres=X/postgres}')) AS pin(sig, body_md5, definer, volatile, acl)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5 OR p.prosecdef <> pin.definer OR p.provolatile::text <> pin.volatile
      OR p.proowner <> 'postgres'::regrole OR p.proacl::text IS DISTINCT FROM pin.acl
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp'];
  IF v_wrong IS NOT NULL THEN RAISE EXCEPTION 'FARM_PRICE_POSTFLIGHT: a function has another body, mode, owner, setting or grant: %', v_wrong; END IF;
END
$postflight$;
