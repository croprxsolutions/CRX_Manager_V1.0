-- Reverse of 20270411100000_office_reads_invoice_post_version.sql. Run as its own reviewed migration only.
-- Puts invoice_postable_version back to its 20261120100000 body (admin, or a sales rep on their own invoice), pinned
-- both ways with the same fingerprint the forward file uses. Office then reads NULL again and cannot post (B18).
-- Proven by scripts/smoke/prove-office-reads-invoice-post-version-real-schema.mjs.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE office_post_version_reverse_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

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
  IF to_regclass('pg_temp.office_post_version_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_REVERSE: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.office_post_version_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_REVERSE: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF pg_temp.office_post_version_fingerprint() IS DISTINCT FROM '93fbbb891f4d7590f1f752239d14673f' THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_REVERSE: invoice_postable_version is not the 20270411100000 definition (changed since, or not applied)';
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
     AND (p.role = 'admin'
          OR (p.role = 'sales_rep'
              AND (i.salesman_id = p.id OR (i.salesman_id IS NULL AND i.created_by = p.id))))
$fn$;

DO $postflight$
BEGIN
  IF pg_temp.office_post_version_fingerprint() IS DISTINCT FROM 'e348a55b9e7aeb2a7a2cd6ff83ceed43' THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_REVERSE: the restored invoice_postable_version is not the 20261120100000 definition';
  END IF;
END $postflight$;
