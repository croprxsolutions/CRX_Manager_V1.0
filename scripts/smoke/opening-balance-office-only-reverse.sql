-- Undo of 20270505010000_opening_balance_office_only.sql: a customer's own rep can settle an opening balance again.
-- Run as one transaction (psql -1 with ON_ERROR_STOP), only as a reviewed corrective migration. No row changes.
SET LOCAL lock_timeout = '2s';
DROP TRIGGER guard_opening_balance_settlement ON public.invoices;
DROP FUNCTION public._guard_opening_balance_settlement_20270505();
