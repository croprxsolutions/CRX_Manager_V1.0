-- M8 follow-up (nightly B18): an Office user can post the invoices M8 lets Office post.
--
-- WHAT WAS WRONG
-- Every posting screen reads the invoice version it sends to post_invoice / post_invoice_group /
-- batch_post_invoices from the computed field invoice_postable_version on invoices_postable (src/lib/
-- invoicePostVersion.ts). That field returns the version only to an admin, or to a sales rep on an invoice
-- under their own name. M8 (20270405130000_m8_office_role.sql) let Office through every posting function but
-- never widened this field, so Office read NULL, the screen sent 'withheld', and every post refused
-- INVOICE_CHANGED_SINCE_LOADED ("reload it") however often Office reloaded. Nothing was written.
--
-- WHAT THIS DOES
-- Re-creates invoice_postable_version from its newest body (20261120100000_field_invoice_due_date_follows_owner_
-- terms.sql) with one change: office joins the admin branch (`p.role IN ('admin', 'office')`), the same customer
-- scope M8 gives Office in post_invoice and post_invoice_group (no own-name test; that one is the sales rep's).
-- The one shared field feeds all three post paths, so nothing else changes.
--   * The version is a sha256 over the invoice row minus total_cost_cents, the customer's terms and the lines'
--     content version: no cost, margin or profit value is returned, as for a rep today. The cost columns stay
--     revoked from the API role and invoices_postable has none.
--   * Office gets the version on a field application invoice too, so its post is refused by M8's own rule
--     (OFFICE_FIELD_INVOICE_REFUSED) instead of "reload it" forever. Office still cannot save or post one.
--   * Admin, sales rep (own invoices only), driver, applicator and entity recipient: unchanged.
--   * Owner, SECURITY DEFINER, search_path, STABLE and the EXECUTE grants (authenticated, service_role) are kept.
--
-- PINS: one md5 over body (CR stripped), security mode, strict, volatility, leakproof, cost, parallel, owner,
-- settings, argument list and sorted EXECUTE grants (with grant option and grantor): M8's fingerprint plus cost and
-- parallel. The preflight refuses unless invoice_postable_version is 20261120100000's and the private hash it returns,
-- _invoice_post_version(uuid) (20261022022000, not changed here), is the reviewed one; the postflight refuses unless
-- the new definition is exactly this file's and the hash is still the reviewed one. The preflight also refuses unless
-- M8 is in: the role list allows office and post_invoice, batch_post_invoices and post_invoice_group let office through.
-- Known limit (as accepted for M8 by Taha, 30 Nov): the checks run inside this transaction before the replacement,
-- so a definition another session commits in between would be replaced; the apply runs through the reviewed apply
-- script, one migration at a time.
--
-- ROLLBACK (its own reviewed migration): scripts/smoke/office-reads-invoice-post-version-reverse.sql puts the
-- 20261120100000 body back (pinned both ways). Office then reads NULL again and cannot post (B18 returns).
--
-- Proof: node scripts/smoke/prove-office-reads-invoice-post-version-real-schema.mjs
-- ORDERING: after 20270410160000 (staging's newest when written) and after M8 (20270405130000).

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE office_post_version_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

-- One md5 over a function's body (CR stripped), security mode, strict, volatility, leakproof, cost, parallel, owner,
-- settings, argument list and sorted EXECUTE grants (with grant option and grantor). Catalog names are qualified so a
-- temporary relation cannot stand in for them. CREATE OR REPLACE: the forward file and its reverse can run in one session.
CREATE OR REPLACE FUNCTION pg_temp.office_post_version_fingerprint(p_sig text) RETURNS text LANGUAGE sql STABLE AS $fp$
  SELECT md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text
    || '|' || p.proleakproof::text || '|' || p.procost::text || '|' || p.proparallel::text || '|' || p.proowner::regrole::text
    || '|' || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM pg_catalog.unnest(p.proconfig) AS u(c)), '<none>')
    || '|' || pg_catalog.pg_get_function_arguments(p.oid)
    || '|' || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g, chr(31) ORDER BY g) FROM (
         SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':'
           || a.is_grantable::text || ':' || a.grantor::regrole::text AS g FROM pg_catalog.aclexplode(p.proacl) a) x), '<empty>') END)
    FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure(p_sig)
$fp$;

DO $preflight$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.office_post_version_tx') IS NULL THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_PREFLIGHT: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.office_post_version_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_PREFLIGHT: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF pg_temp.office_post_version_fingerprint('public.invoice_postable_version(public.invoices_postable)') IS DISTINCT FROM '0d4980cafc69b9f54916ed4ea7a529da' THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_PREFLIGHT: invoice_postable_version is not the reviewed 20261120100000 definition (missing, drifted or already replaced)';
  END IF;
  IF pg_temp.office_post_version_fingerprint('public._invoice_post_version(uuid)') IS DISTINCT FROM '16d9efbdd03ea5ef42c41111f2c1ebe2' THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_PREFLIGHT: _invoice_post_version is not the reviewed 20261022022000 definition';
  END IF;
  -- M8 must be in: the role list allows office, and each post path the screens call lets an office caller through.
  IF to_regprocedure('public.is_office()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'public.profiles'::regclass AND conname = 'profiles_role_check'
                     AND pg_catalog.pg_get_constraintdef(oid) LIKE '%''office''%')
     OR (SELECT count(*) FROM pg_catalog.pg_proc p
          WHERE p.oid IN (pg_catalog.to_regprocedure('public.post_invoice(uuid,text,text)'),
                          pg_catalog.to_regprocedure('public.batch_post_invoices(jsonb,text)'),
                          pg_catalog.to_regprocedure('public.post_invoice_group(uuid,uuid,jsonb,text)'))
            AND p.prosrc ~ $re$role\s+(NOT\s+)?IN\s*\([^)]*'office'$re$) <> 3 THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_PREFLIGHT: M8 (20270405130000_m8_office_role) is not applied: the role list or a post path does not take office';
  END IF;
END $preflight$;

CREATE OR REPLACE FUNCTION public.invoice_postable_version(p_invoice public.invoices_postable)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT public._invoice_post_version(i.id)
    FROM public.invoices i
    JOIN public.profiles p ON p.id = auth.uid() AND p.is_active = true
   WHERE i.id = p_invoice.id
     AND (p.role IN ('admin', 'office')
          OR (p.role = 'sales_rep'
              AND (i.salesman_id = p.id OR (i.salesman_id IS NULL AND i.created_by = p.id))))
$fn$;

DO $postflight$
BEGIN
  IF pg_temp.office_post_version_fingerprint('public.invoice_postable_version(public.invoices_postable)') IS DISTINCT FROM 'd7b2c91c6c1f15ce7729b86dce6366f9' THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_POSTFLIGHT: invoice_postable_version is not this file''s definition';
  END IF;
  IF pg_temp.office_post_version_fingerprint('public._invoice_post_version(uuid)') IS DISTINCT FROM '16d9efbdd03ea5ef42c41111f2c1ebe2' THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_POSTFLIGHT: _invoice_post_version changed';
  END IF;
END $postflight$;
