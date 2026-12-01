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
-- PINS: one md5 over body (CR stripped), security mode, strict, volatility, leakproof, owner, settings, argument
-- list and sorted EXECUTE grants (with grant option and grantor), the same fingerprint M8 uses. The preflight
-- refuses unless the live definition is 20261120100000's; the postflight refuses unless the new one is exactly
-- this file's.
--
-- ROLLBACK (its own reviewed migration): scripts/smoke/office-reads-invoice-post-version-reverse.sql puts the
-- 20261120100000 body back (pinned both ways). Office then reads NULL again and cannot post (B18 returns).
--
-- Proof: node scripts/smoke/prove-office-reads-invoice-post-version-real-schema.mjs
-- ORDERING: after 20270410160000 (staging's newest when written) and after M8 (20270405130000).

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE office_post_version_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

CREATE FUNCTION pg_temp.office_post_version_fingerprint() RETURNS text LANGUAGE sql STABLE AS $fp$
  SELECT md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text
    || '|' || p.proleakproof::text || '|' || p.proowner::regrole::text
    || '|' || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)), '<none>')
    || '|' || pg_get_function_arguments(p.oid)
    || '|' || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g, chr(31) ORDER BY g) FROM (
         SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':'
           || a.is_grantable::text || ':' || a.grantor::regrole::text AS g FROM aclexplode(p.proacl) a) x), '<empty>') END)
    FROM pg_proc p WHERE p.oid = to_regprocedure('public.invoice_postable_version(public.invoices_postable)')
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
  IF pg_temp.office_post_version_fingerprint() IS DISTINCT FROM 'e348a55b9e7aeb2a7a2cd6ff83ceed43' THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_PREFLIGHT: invoice_postable_version is not the reviewed 20261120100000 definition (missing, drifted or already replaced)';
  END IF;
  -- M8 must be in: the role exists and post_invoice lets office through.
  IF to_regprocedure('public.is_office()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_role_check' AND pg_get_constraintdef(oid) LIKE '%''office''%') THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_PREFLIGHT: M8 (20270405130000_m8_office_role) is not applied';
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
  IF pg_temp.office_post_version_fingerprint() IS DISTINCT FROM '93fbbb891f4d7590f1f752239d14673f' THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_POSTFLIGHT: invoice_postable_version is not this file''s definition';
  END IF;
END $postflight$;
