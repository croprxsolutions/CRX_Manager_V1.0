-- Reverse of 20270509130000_pnl_commission_detail.sql. Ship as its own reviewed migration if needed.
-- Read-only report: dropping it changes no data. Revert the P&L screen's Commissions detail first (it calls this function).
SET LOCAL lock_timeout = '5s';
DROP FUNCTION public.get_pnl_commission_detail(date, date);
