-- Undo of 20270504090000_opening_balance_office_only.sql: the database lets a customer's own rep settle an opening
-- balance again (the two screens keep hiding it until their change is taken back too).
-- Run as one transaction (psql -1 with ON_ERROR_STOP), only as a reviewed corrective migration. No row changes.
SET LOCAL lock_timeout = '2s';
CREATE TEMP TABLE opening_balance_office_only_reverse_tx ON COMMIT DROP AS SELECT 1 AS one;
DO $$
BEGIN
  IF to_regclass('pg_temp.opening_balance_office_only_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'REVERSE_FAIL: run this file as one transaction';
  END IF;
END $$;
DROP TRIGGER guard_opening_balance_settlement ON public.invoices;
DROP FUNCTION public._guard_opening_balance_settlement_20270504();
