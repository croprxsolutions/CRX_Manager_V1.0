-- Reverse #2819 data backfill. Requires separate owner approval before any live use.
-- Apply as one transaction. Preserve the backup; never clear seasons on unrecorded IDs.
SET LOCAL lock_timeout = '5s';
CREATE TEMP TABLE quote_season_backfill_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;
DO $preflight$
BEGIN
  IF to_regclass('pg_temp.quote_season_backfill_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'QUOTE_SEASON_BACKFILL_REVERSE: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.quote_season_backfill_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'QUOTE_SEASON_BACKFILL_REVERSE: apply this file as one transaction';
  END IF;
  IF to_regclass('quote_season_backup_20270430.quotes') IS NULL THEN
    RAISE EXCEPTION 'QUOTE_SEASON_BACKFILL_REVERSE: backup missing';
  END IF;
END
$preflight$;
LOCK TABLE public.quotes IN SHARE ROW EXCLUSIVE MODE;
DO $reverse$
DECLARE
  v_rows bigint;
BEGIN
  -- A repeated reverse is harmless; a later deliberate season change must not be erased.
  IF EXISTS (SELECT 1 FROM quote_season_backup_20270430.quotes b
              JOIN public.quotes q ON q.id = b.quote_id
             WHERE q.season IS NOT NULL AND q.season IS DISTINCT FROM b.assigned_season) THEN
    RAISE EXCEPTION 'QUOTE_SEASON_BACKFILL_REVERSE: a captured season changed; investigate before undo';
  END IF;
  UPDATE public.quotes q SET season = NULL
  FROM quote_season_backup_20270430.quotes b
  WHERE q.id = b.quote_id AND q.season = b.assigned_season;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF EXISTS (SELECT 1 FROM public.quotes q JOIN quote_season_backup_20270430.quotes b ON q.id = b.quote_id
              WHERE q.season IS NOT NULL) THEN
    RAISE EXCEPTION 'QUOTE_SEASON_BACKFILL_REVERSE_POSTFLIGHT: a captured quote still has a season';
  END IF;
  RAISE NOTICE 'QUOTE_SEASON_BACKFILL_REVERSE: restored NULL season on % quotes', v_rows;
END
$reverse$;
