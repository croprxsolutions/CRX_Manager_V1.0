-- Rollback for 20270502230000_quote_price_lookup. Run as ONE transaction (psql -1).
-- Drops exactly what the migration created: get_quote_price_for_line and its three helpers (_quote_price_for_line_20270502,
-- _quote_units_same_20270502, _quote_unit_text_20270502).
-- No data is lost (the migration stores nothing). The migration's ledger row stays: remove it by hand before applying
-- the file again. Take the T1.4 note screens back first: without the function their line note fails to load (the
-- screens treat that as "no note"; a sale still saves).
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE quote_price_lookup_reverse_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $pre$
BEGIN
  IF to_regclass('pg_temp.quote_price_lookup_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'QUOTE_PRICE_LOOKUP_REVERSE: run this file as one transaction (psql -1)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.quote_price_lookup_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'QUOTE_PRICE_LOOKUP_REVERSE: run this file as one transaction (psql -1)';
  END IF;
  IF to_regprocedure('public.get_quote_price_for_line(uuid,uuid,text,uuid)') IS NULL
     OR to_regprocedure('public._quote_price_for_line_20270502(uuid,uuid,text,uuid)') IS NULL
     OR to_regprocedure('public._quote_units_same_20270502(text,text)') IS NULL
     OR to_regprocedure('public._quote_unit_text_20270502(text)') IS NULL THEN
    RAISE EXCEPTION 'QUOTE_PRICE_LOOKUP_REVERSE: not applied, or already rolled back';
  END IF;
END
$pre$;

DROP FUNCTION public.get_quote_price_for_line(uuid, uuid, text, uuid);
DROP FUNCTION public._quote_price_for_line_20270502(uuid, uuid, text, uuid);
DROP FUNCTION public._quote_units_same_20270502(text, text);
DROP FUNCTION public._quote_unit_text_20270502(text);
