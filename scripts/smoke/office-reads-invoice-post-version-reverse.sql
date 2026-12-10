-- Reverse of 20270413140000_office_reads_invoice_post_version.sql. Run as its own reviewed migration only.
-- Puts invoice_postable_version back to its 20261120100000 body (admin, or a sales rep on their own invoice), pinned
-- both ways with the same fingerprint the forward file uses. Office then reads NULL again and cannot post (B18).
-- Proven by scripts/smoke/prove-office-reads-invoice-post-version-real-schema.mjs.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE office_post_version_reverse_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

-- One md5 over a function's body (CR stripped), kind, language, return type, planner support, security mode, strict,
-- volatility, leakproof, cost, parallel, owner, settings, argument list and sorted EXECUTE grants (with grant option
-- and grantor). Its own search_path and qualified catalog names keep the text the same in any session.
-- CREATE OR REPLACE: the forward file and its reverse can run in one session.
-- Language: plpgsql's OID differs by database (13619 on staging, 13573 on live), so plpgsql hashes as '13619|13619'
-- everywhere. The functions pinned here are LANGUAGE sql (OID 14 in every database), so their pins are unchanged.
-- New fingerprints hash pg_language.lanname instead (docs/reference/gotchas.md).
CREATE OR REPLACE FUNCTION pg_temp.office_post_version_fingerprint(p_sig text) RETURNS text LANGUAGE sql STABLE
SET search_path = public, pg_temp AS $fp$
  SELECT md5(replace(p.prosrc, chr(13), '') || '|' || p.prokind::text || '|' || (CASE WHEN p.prolang = (SELECT l.oid FROM pg_catalog.pg_language l WHERE l.lanname = 'plpgsql') THEN '13619|13619' ELSE p.prolang::regproc::text || '|' || p.prolang::text END)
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
  IF to_regclass('pg_temp.office_post_version_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_REVERSE: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.office_post_version_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_REVERSE: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  -- Each check below reads the catalog afresh, after the locks: only READ COMMITTED does that.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_REVERSE: run at READ COMMITTED (the checks must see every committed definition)';
  END IF;
END $guard$;

-- Check both definitions before the lock too (Sol r3 HIGH): the lock sets search_path to the reviewed value, so a
-- drift in that one setting would be reset by it and pass the check after it. Checked here first, it is refused.
DO $prelock$
BEGIN
  IF pg_temp.office_post_version_fingerprint('public.invoice_postable_version(public.invoices_postable)') IS DISTINCT FROM 'cea37235fee765570241faebfe1f406d' THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_REVERSE: invoice_postable_version is not the 20270413140000 definition (changed since, or not applied; checked before the lock)';
  END IF;
  IF pg_temp.office_post_version_fingerprint('public._invoice_post_version(uuid)') IS DISTINCT FROM '8163fca0257486d934a161d39a6e6b35' THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_REVERSE: _invoice_post_version changed since 20270413140000 (checked before the lock)';
  END IF;
END $prelock$;

-- Lock both definitions before checking them (Sol r2 HIGH): each no-op ALTER rewrites the function's catalog row with
-- the setting it already has, so a change another session committed earlier is seen by the checks below, and one it
-- tries later waits for this transaction and then fails ("tuple concurrently updated"), never replaced unseen.
ALTER FUNCTION public.invoice_postable_version(public.invoices_postable) SET search_path = public, pg_temp;
ALTER FUNCTION public._invoice_post_version(uuid) SET search_path = public, pg_temp;

DO $preflight$
BEGIN
  IF pg_temp.office_post_version_fingerprint('public.invoice_postable_version(public.invoices_postable)') IS DISTINCT FROM 'cea37235fee765570241faebfe1f406d' THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_REVERSE: invoice_postable_version is not the 20270413140000 definition (changed since, or not applied)';
  END IF;
  IF pg_temp.office_post_version_fingerprint('public._invoice_post_version(uuid)') IS DISTINCT FROM '8163fca0257486d934a161d39a6e6b35' THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_REVERSE: _invoice_post_version changed since 20270413140000';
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
  IF pg_temp.office_post_version_fingerprint('public.invoice_postable_version(public.invoices_postable)') IS DISTINCT FROM 'a2db9299813f38642605af9c822e1820' THEN
    RAISE EXCEPTION 'OFFICE_POST_VERSION_REVERSE: the restored invoice_postable_version is not the 20261120100000 definition';
  END IF;
END $postflight$;
