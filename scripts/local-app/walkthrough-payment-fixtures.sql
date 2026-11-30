-- Invented data only. One farm with two open invoices, so Record Payments has something to pay
-- in a screen walkthrough. Safe to run again: rows that exist (even if since paid) are kept.
-- Invoices must be created as draft, so these are written as supabase_admin with triggers off,
-- the same way the real-schema provers under scripts/smoke/ seed posted invoices.
SET session_replication_role = replica;

INSERT INTO public.customers (id, farm_name, is_active)
VALUES ('c0ca1000-0000-4000-8000-000000000010', 'Test Payment Farm (invented)', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date,
  total_amount_cents, created_by, posted_by, posted_at)
SELECT v.id, v.invoice_number, 'c0ca1000-0000-4000-8000-000000000010', 'misc_charge', 'posted',
  CURRENT_DATE - v.age, CURRENT_DATE - v.age + 30, v.cents, a.id, a.id, now()
FROM (VALUES
  ('c0ca1000-0000-4000-8000-000000000011'::uuid, 'TEST-PAY-1', 20, 30000),
  ('c0ca1000-0000-4000-8000-000000000012'::uuid, 'TEST-PAY-2', 10, 20000)
) AS v(id, invoice_number, age, cents)
CROSS JOIN (SELECT p.id FROM public.profiles p WHERE p.role = 'admin' ORDER BY p.created_at LIMIT 1) AS a
ON CONFLICT (id) DO NOTHING;

SET session_replication_role = origin;

DO $payment_fixture_check$ BEGIN
  IF (SELECT count(*) FROM public.invoices WHERE id IN ('c0ca1000-0000-4000-8000-000000000011', 'c0ca1000-0000-4000-8000-000000000012')) <> 2 THEN
    RAISE EXCEPTION 'The walkthrough payment fixture expected two invoices (is the admin test user missing?)';
  END IF;
END $payment_fixture_check$;
