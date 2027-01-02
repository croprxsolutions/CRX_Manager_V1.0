-- Reverse of 20270510150000_hand_made_bill_warning.sql. Ship as its own reviewed migration if needed.
-- Read-only lookups: dropping them changes no data. Revert the screens that call them first; a page already open then says it
-- could not check, and still bills.
SET LOCAL lock_timeout = '5s';
DROP FUNCTION public.get_jobs_like_hand_made_invoice(uuid[], uuid[], date);
DROP FUNCTION public.get_hand_made_bills_for_job(uuid);
DROP FUNCTION public._jobs_like_field_bill(uuid[], uuid[], date, uuid);
NOTIFY pgrst, 'reload schema';
