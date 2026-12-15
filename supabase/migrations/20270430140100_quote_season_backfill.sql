-- 20270430140100_quote_season_backfill
-- STATUS: NOT APPLIED. Main restamps at merge time.
-- WHY: #2819: historical quotes have NULL seasons and are excluded from paying programs.
-- WHAT: backfill only NULL seasons from each quote's Chicago creation business day,
--   using compute_season(date), the same Oct-Sep helper used by #3850 expiry.
--   Keep IDs and assigned seasons in an owner-only backup, following the private-schema
--   backup pattern in 20270301100000_live_test_data_reset (no public/API access).
-- NOT CHANGED: any non-NULL season, quote content, functions or access to business tables.
--   Normal quote UPDATE triggers still run (including updated_at/row_version).
-- ROLLBACK: scripts/smoke/quote-season-backfill-reverse.sql sets only captured IDs back to
--   NULL, refusing rows whose assigned season later changed. Keep backup as recovery evidence.
-- APPROVAL: writes existing rows; requires Mason's own "I approve" for this exact file at release.
--   Show scripts/smoke/count-null-quote-seasons.sql results first. No approval is claimed here.
-- APPLY: one transaction, after quote_season_on_save. No automatic live apply.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE quote_season_backfill_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.quote_season_backfill_tx') IS NULL THEN
    RAISE EXCEPTION 'QUOTE_SEASON_BACKFILL_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.quote_season_backfill_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'QUOTE_SEASON_BACKFILL_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (VALUES
      ('public._save_quote_below_cost_impl_20260810(uuid,jsonb,jsonb,uuid,text)', 'aecbd0ce4b216000148495c720bf2918'),
      ('public._duplicate_quote_below_cost_impl_20260810(uuid,uuid,text)', '590a358acfff19e10b2caa036ed4206d'),
      ('public._create_quote_from_template_replay_impl_20261015(uuid,uuid,uuid,text)', 'c7955ec0a56af2f1908f43950bdf9470')
    ) AS pin(sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
    WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
  ) THEN
    RAISE EXCEPTION 'QUOTE_SEASON_BACKFILL_PREFLIGHT: apply quote_season_on_save first; writer body drifted';
  END IF;
  IF to_regnamespace('quote_season_backup_20270430') IS NOT NULL THEN
    RAISE EXCEPTION 'QUOTE_SEASON_BACKFILL_PREFLIGHT: backup already exists; do not overwrite recovery evidence';
  END IF;
END
$preflight$;

-- Freeze the captured NULL set against concurrent writes through postflight.
LOCK TABLE public.quotes IN SHARE ROW EXCLUSIVE MODE;

CREATE SCHEMA quote_season_backup_20270430 AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA quote_season_backup_20270430 FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE quote_season_backup_20270430.quotes (
  quote_id uuid PRIMARY KEY,
  assigned_season integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE quote_season_backup_20270430.quotes ENABLE ROW LEVEL SECURITY;
CREATE POLICY quote_season_backup_owner ON quote_season_backup_20270430.quotes
  FOR ALL TO postgres USING (true) WITH CHECK (true);
CREATE TRIGGER set_updated_at BEFORE UPDATE ON quote_season_backup_20270430.quotes
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
REVOKE ALL ON quote_season_backup_20270430.quotes FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO quote_season_backup_20270430.quotes (quote_id, assigned_season)
SELECT id, public.compute_season((created_at AT TIME ZONE 'America/Chicago')::date)
FROM public.quotes WHERE season IS NULL;

DO $backfill$
DECLARE
  v_rows bigint;
BEGIN
  UPDATE public.quotes SET season = public.compute_season((created_at AT TIME ZONE 'America/Chicago')::date)
  WHERE season IS NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> (SELECT count(*) FROM quote_season_backup_20270430.quotes)
     OR EXISTS (SELECT 1 FROM public.quotes WHERE season IS NULL)
     OR EXISTS (SELECT 1 FROM quote_season_backup_20270430.quotes b
                  LEFT JOIN public.quotes q ON q.id = b.quote_id
                 WHERE q.id IS NULL OR q.season IS DISTINCT FROM b.assigned_season) THEN
    RAISE EXCEPTION 'QUOTE_SEASON_BACKFILL_POSTFLIGHT: expected every captured quote filled and zero NULL seasons';
  END IF;
  RAISE NOTICE 'QUOTE_SEASON_BACKFILL: updated % quotes; 0 NULL seasons remain', v_rows;
END
$backfill$;
