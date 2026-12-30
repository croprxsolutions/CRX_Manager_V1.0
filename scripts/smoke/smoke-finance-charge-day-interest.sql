-- Rolled-back proof for 20270505090000_finance_charge_day_interest (T2.2, KI-132): finance charges are
-- day-counted APR interest on what is still owed after open credit memos and free prepay, from the day after the due
-- date (15 grace days by default), never charging a day twice, and preview_finance_charges shows the run's figure.
--
-- Synthetic customers "ZZ Test Farms (fake) ...", 8% APR unless stated. Dates are Mason's cases moved back ONE year
-- (as of 2025-12-31 and 2026-01-31, due 2025-11-15 ...); 2025 and 2026 have the same month lengths, so every day count
-- is Mason's. The public preview and run take today only, so these dated cases call the internal functions
-- (_finance_charge_preview_20261224, _generate_finance_charges_idem_impl_20260721) that the public ones wrap:
--   1  $1,000.00 due 11-15 unpaid -> 46 days -> 1008; FIN 1008, base 100000; preview = generated.
--   2  same + $200.00 prepay -> base 80000 -> 807.
--   3  paid in full 11-29 -> no line.
--   4  due 12-20 -> nothing on 12-31 (11 days, inside 15); as of 01-31 -> 42 days -> 921.
--   5  charged 12-31 (1008); 01-31 -> 31 days -> 679; void the December charge -> a December re-run charges 1008 again.
--   6  opening balance only, a 0% customer, $1,000 with a $300 credit memo + $900 prepay -> nothing.
--   7  7.25% -> 914; 18% -> 2268.
--   8  customer grace 0 -> the default 15 applies; grace 45 -> an invoice due 11-30 is not charged on 12-31.
--   9  same-month re-run (and an earlier date in the same month) -> charges_generated 0, already_charged 1; void after the month is closed -> refused; an as-of
--      in a closed month -> refused by check_period_open.
--   10 a sales rep and a Billing Office user are refused (admin only), with the admin gate's own error and SQLSTATE.
--      This harness runs as postgres with JWT claims set, so it proves the in-function gate, not API-role EXECUTE grants.
--   11 $500 due 11-15 + $300 due 12-01, $600 prepay -> oldest first: 0 and 200 -> 30 days -> 132 (single-invoice text);
--      the preview's days are the charged invoice's 30, not the covered invoice's 46.
--   12 $500 due 11-15 + $300 due 12-01, no prepay -> 46 and 30 days -> 701, "on 2 overdue invoices" + one line each.
--   13 A $1,000 due 11-15 + B $1,000 due 12-20: 12-31 charges A only (B inside grace) -> 1008; 01-31 counts each
--      invoice from its own last charge: A 31 days, B 42 days (from 12-21) -> ROUND(100000 x 73 x 8 / 36500) = 1600.
--   14 $1,000 due 11-15: December charged then voided, January run -> 77 days -> 1688; a December re-run after it
--      charges nothing (those days are in January's charge), and January's period_start is 11-16.
--   15 grace change after a run: $1,000 due 12-01, 12-31 charges 30 days (658); grace raised to 30 -> 01-31 charges
--      only the 31 days left (679), never 61 (1337).
--   16 (Sol r4 HIGH) a charged run assesses every qualifying invoice, the $0 ones too: A $1,000 due 11-15 + B $1,000
--      due 11-20, $1,000 prepay covers A on 12-31 (B 41 days -> 899; A covered at $0 through 12-31); the prepay is then
--      applied to B -> 01-31 counts A for January only (31 days -> 679), not from 11-16 (1688); voiding both charges
--      frees A's $0 days again (1688). 16b: an invoice posted after the 12-31 run (due 11-20) counts from its due date
--      on 01-31 (A 31 + C 72 days -> 2258), not from 12-31 (1359).
--   17 A $1,000 due 11-15 + B $1,000 due 12-15: 12-20 charges A (35 days, 767); 01-31 charges A from 12-21 and B
--      from 12-16; void 12-20, a 12-31 re-run charges A 11-16..12-20 = 35 days (767), not 30 (658).
--   18 $1,000 due 11-15: 12-20 (767), 01-31 (42 days, 921); void 12-20, 12-31 re-run 767 records 12-20 as its end;
--      void January, a 01-31 re-run counts 12-21..01-31 = 42 days (921), not 31 (679).
--   19 an old charge with no coverage rows (period_end 11-30) on an invoice due 11-01: 12-31 counts 31 days from
--      11-30 (679), never 60 from the due date (1315).
--   24 (Sol r2 HIGH 1) $1,000 due 11-15 charged through 12-31 and 01-31; the December charge is voided; the 02-28 run
--      charges the 46 freed days plus February's 28 (74 days, 1622) and writes two coverage rows; the standing coverage
--      rows for the invoice are then disjoint and cover exactly 11-16..02-28.
--   25 (Sol r3 HIGH 2) the invoice save (save_invoice) that changes Bill to on the unposted December charge invoice is
--      refused (FINANCE_CHARGE_BILL_TO_LOCKED) and the invoice keeps its customer; a normal misc charge is still
--      re-billed by the same save; voiding the charge and running December again charges 1008 once.
--   30 (Sol r2 MED 10) an 8,000,000,000,000,000-cent invoice overdue more than 1,200 days: the interest sum does
--      not overflow bigint (numeric throughout); (Sol r3 MED 10) its notes read $80,000,000,000,000.00, never '#'.
--   33 (Sol r3 MED 9) 25 invoices -> the notes list 20, then "...and 5 more invoices"; the charge is all 25 (2521).
--   35 (Sol r4) each customer's previewed amount is checked: 1508/508 for 1008/1008 refused; one already charged and
--      one changed refused (not "already generated"); all already charged -> already generated.
--      Malformed maps (bad uuid, "10.08", "-5", true, null, an object, 10.08, an array, a string) ->
--      FINANCE_CHARGE_PREVIEW_REQUIRED with no key, charge or advisory lock left.
--   36 (Sol r4) a customer grace of 2,147,483,647 days: preview and run still work for everyone, that customer has none.
--   34 (Sol r3 polish) a request completed as of yesterday replays its stored result through the public run; a new
--      request for yesterday is refused (TODAY_ONLY). Case 32 also checks a refused total takes no invoice number, and
--      case 10 that a rep or Billing Office gets INSUFFICIENT_ROLE before any date or total check.
--   31 (Sol r3) finance charges run as of today only: as an admin, the public preview and run refuse yesterday and
--      tomorrow (FINANCE_CHARGE_TODAY_ONLY); as of today the public preview equals the internal one and the run charges
--      that figure. Every other case runs the internal functions (date-parametric, no API grant) for its dates.
--   32 (Sol r3 MED 7/8, Sol r4) the public run carries each previewed amount: none -> FINANCE_CHARGE_PREVIEW_REQUIRED;
--      1007 when today's figure is 1008 -> FINANCE_CHARGE_PREVIEW_CHANGED and nothing created; 1008 -> charged, the same
--      key replays the stored result (and refuses another amount); a second run of the same preview -> already_charged 1.
--   40-49 (Mason, 25 Dec 2026, answers 10 and 11): unused prepay stops interest while it sits there; a skipped month's days are
--      charged by the next run, each day once. $1,000 due 11-15 unless stated; prepay dates are set inside this transaction.
--      40 $1,000 prepay sat from 11-10; the 12-31 run charges nothing (no charge row); it is used on another invoice on
--         01-01 -> 01-31 charges January only: 31 days, 679 (never 77 days, 1688).
--      41 December never run at all, prepay used elsewhere on 01-10 -> 22 days, 482.
--      42 $400 prepay used elsewhere on 01-01, December never run -> 46 days on $600 + 31 on $1,000 -> 1284, one note line
--         and two coverage rows; the 02-28 run then charges 28 days, 614 (no day twice).
--      43 no prepay, December never run -> 01-31 charges 77 days (1688); 02-28 charges 28 days (614): 105 days in all.
--      44 prepay used on 01-10 on an OLDER overdue invoice (due 11-01): it was covering that one -> 77 days, 1688.
--      45 prepay came in 12-20, used elsewhere 01-01 -> 34 + 31 = 65 days, 1425 (the days before it came in count).
--      46 prepay refunded on 01-01 -> 31 days, 679.
--      47 $400 prepay used on the invoice itself on 01-01 -> $600 for 77 days, 1013 (the run date's balance, as before).
--      48 a payment dated 11-10 but entered 12-20 left prepay on file, used elsewhere 01-01 -> 31 days, 679.
--      49 as 44, but the older invoice was only posted on 01-05 and got the prepay that day: until then the prepay covered
--         this one -> 27 days, 592.
-- Opens (and at the end closes) accounting months inside this transaction: container only. Terminal exception -> nothing
-- commits. Container proof: prove-finance-charge-day-interest-real-schema.mjs.

DO $smoke$
DECLARE
  v_admin uuid;
  v_rep uuid;
  v_office uuid;
  v_suffix text := substr(md5(random()::text), 1, 8);
  v_dec date := DATE '2025-12-31';
  v_jan date := DATE '2026-01-31';
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  c1 uuid; c2 uuid; c3 uuid; c4 uuid; c5 uuid; c6a uuid; c6b uuid; c6c uuid; c7a uuid; c7b uuid;
  c8a uuid; c8b uuid; c11 uuid; c12 uuid; c13 uuid; c14 uuid; c15 uuid; c16 uuid; c16b uuid; c17 uuid; c18 uuid; c19 uuid; c24 uuid; c25 uuid; c25b uuid; c30 uuid; c31 uuid; c32 uuid; c33 uuid; c34 uuid; c35a uuid; c35b uuid; c35c uuid; c36 uuid; v_cm uuid; v_text text; v_seq_last bigint; v_seq_called boolean;
  v_pp uuid;
  v_inv uuid;
  v_fin uuid;
  r jsonb;
  p record;
  b record;
  f record;
  v_n integer;
  v_err text;
  v_case record;
  v_c uuid;
  v_set uuid;
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;
  SELECT id INTO v_rep FROM public.profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at LIMIT 1;
  SELECT id INTO v_office FROM public.profiles WHERE role = 'driver' AND is_active ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL OR v_rep IS NULL OR v_office IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: need an active admin, sales rep and driver';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  -- A Billing Office user for case 10 (the driver, made office inside this rolled-back transaction).
  UPDATE public.profiles SET role = 'office' WHERE id = v_office;
  -- Every month this chain touches is open while it builds (rolled back).
  UPDATE public.accounting_periods SET status = 'open'
   WHERE status = 'closed' AND period_end >= DATE '2025-10-01' AND period_start <= v_today;

  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 01 ' || v_suffix, 'ZZ-FC-01-' || v_suffix, true, 8, true, 0) RETURNING id INTO c1;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 02 ' || v_suffix, 'ZZ-FC-02-' || v_suffix, true, 8, true, 0) RETURNING id INTO c2;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 03 ' || v_suffix, 'ZZ-FC-03-' || v_suffix, true, 8, true, 0) RETURNING id INTO c3;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 04 ' || v_suffix, 'ZZ-FC-04-' || v_suffix, true, 8, true, 0) RETURNING id INTO c4;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 05 ' || v_suffix, 'ZZ-FC-05-' || v_suffix, true, 8, true, 0) RETURNING id INTO c5;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 06a ' || v_suffix, 'ZZ-FC-06A-' || v_suffix, true, 8, true, 0) RETURNING id INTO c6a;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 06b ' || v_suffix, 'ZZ-FC-06B-' || v_suffix, true, 0, true, 0) RETURNING id INTO c6b;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 06c ' || v_suffix, 'ZZ-FC-06C-' || v_suffix, true, 8, true, 0) RETURNING id INTO c6c;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 07a ' || v_suffix, 'ZZ-FC-07A-' || v_suffix, true, 7.25, true, 0) RETURNING id INTO c7a;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 07b ' || v_suffix, 'ZZ-FC-07B-' || v_suffix, true, 18, true, 0) RETURNING id INTO c7b;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 08a ' || v_suffix, 'ZZ-FC-08A-' || v_suffix, true, 8, true, 0) RETURNING id INTO c8a;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 08b ' || v_suffix, 'ZZ-FC-08B-' || v_suffix, true, 8, true, 45) RETURNING id INTO c8b;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 11 ' || v_suffix, 'ZZ-FC-11-' || v_suffix, true, 8, true, 0) RETURNING id INTO c11;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 12 ' || v_suffix, 'ZZ-FC-12-' || v_suffix, true, 8, true, 0) RETURNING id INTO c12;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 13 ' || v_suffix, 'ZZ-FC-13-' || v_suffix, true, 8, true, 0) RETURNING id INTO c13;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 14 ' || v_suffix, 'ZZ-FC-14-' || v_suffix, true, 8, true, 0) RETURNING id INTO c14;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 15 ' || v_suffix, 'ZZ-FC-15-' || v_suffix, true, 8, true, 0) RETURNING id INTO c15;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 16 ' || v_suffix, 'ZZ-FC-16-' || v_suffix, true, 8, true, 0) RETURNING id INTO c16;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 16b ' || v_suffix, 'ZZ-FC-16B-' || v_suffix, true, 8, true, 0) RETURNING id INTO c16b;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 17 ' || v_suffix, 'ZZ-FC-17-' || v_suffix, true, 8, true, 0) RETURNING id INTO c17;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 18 ' || v_suffix, 'ZZ-FC-18-' || v_suffix, true, 8, true, 0) RETURNING id INTO c18;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 19 ' || v_suffix, 'ZZ-FC-19-' || v_suffix, true, 8, true, 0) RETURNING id INTO c19;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 24 ' || v_suffix, 'ZZ-FC-24-' || v_suffix, true, 8, true, 0) RETURNING id INTO c24;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 25 ' || v_suffix, 'ZZ-FC-25-' || v_suffix, true, 8, true, 0) RETURNING id INTO c25;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 25b ' || v_suffix, 'ZZ-FC-25B-' || v_suffix, true, 8, true, 0) RETURNING id INTO c25b;

  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
  VALUES ('ZZ-FC-01-' || v_suffix, c1, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, v_admin),
         ('ZZ-FC-02-' || v_suffix, c2, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, v_admin),
         ('ZZ-FC-03-' || v_suffix, c3, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, v_admin),
         ('ZZ-FC-04-' || v_suffix, c4, 'chemical_sale', 'draft', DATE '2025-11-20', DATE '2025-12-20', 100000, v_admin),
         ('ZZ-FC-05-' || v_suffix, c5, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, v_admin),
         ('ZZ-FC-06B-' || v_suffix, c6b, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, v_admin),
         ('ZZ-FC-06C-' || v_suffix, c6c, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, v_admin),
         ('ZZ-FC-06CM-' || v_suffix, c6c, 'credit_memo', 'draft', DATE '2025-10-20', NULL, -30000, v_admin),
         ('ZZ-FC-07A-' || v_suffix, c7a, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, v_admin),
         ('ZZ-FC-07B-' || v_suffix, c7b, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, v_admin),
         ('ZZ-FC-08A-' || v_suffix, c8a, 'chemical_sale', 'draft', DATE '2025-11-20', DATE '2025-12-20', 100000, v_admin),
         ('ZZ-FC-08B-' || v_suffix, c8b, 'chemical_sale', 'draft', DATE '2025-10-31', DATE '2025-11-30', 100000, v_admin),
         ('ZZ-FC-11A-' || v_suffix, c11, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 50000, v_admin),
         ('ZZ-FC-11B-' || v_suffix, c11, 'chemical_sale', 'draft', DATE '2025-11-01', DATE '2025-12-01', 30000, v_admin),
         ('ZZ-FC-12A-' || v_suffix, c12, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 50000, v_admin),
         ('ZZ-FC-12B-' || v_suffix, c12, 'chemical_sale', 'draft', DATE '2025-11-01', DATE '2025-12-01', 30000, v_admin),
         ('ZZ-FC-13A-' || v_suffix, c13, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, v_admin),
         ('ZZ-FC-13B-' || v_suffix, c13, 'chemical_sale', 'draft', DATE '2025-11-20', DATE '2025-12-20', 100000, v_admin),
         ('ZZ-FC-14-' || v_suffix, c14, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, v_admin),
         ('ZZ-FC-15-' || v_suffix, c15, 'chemical_sale', 'draft', DATE '2025-11-01', DATE '2025-12-01', 100000, v_admin),
         ('ZZ-FC-16A-' || v_suffix, c16, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, v_admin),
         ('ZZ-FC-16B-' || v_suffix, c16, 'chemical_sale', 'draft', DATE '2025-10-21', DATE '2025-11-20', 100000, v_admin),
         ('ZZ-FC-16BA-' || v_suffix, c16b, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, v_admin),
         ('ZZ-FC-17A-' || v_suffix, c17, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, v_admin),
         ('ZZ-FC-17B-' || v_suffix, c17, 'chemical_sale', 'draft', DATE '2025-11-15', DATE '2025-12-15', 100000, v_admin),
         ('ZZ-FC-18-' || v_suffix, c18, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, v_admin),
         ('ZZ-FC-19-' || v_suffix, c19, 'chemical_sale', 'draft', DATE '2025-10-02', DATE '2025-11-01', 100000, v_admin),
         ('ZZ-FC-24-' || v_suffix, c24, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, v_admin),
         ('ZZ-FC-25-' || v_suffix, c25, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, v_admin);
  UPDATE public.invoices SET status = 'posted', posted_by = v_admin, posted_at = now()
   WHERE invoice_number LIKE 'ZZ-FC-%-' || v_suffix AND status = 'draft';

  -- Prepay on file (free prepay credits). An opening credit must be dated in the current month; the run reads today's balance.
  r := public.record_opening_balance(c2, 'credit', 20000, v_today, NULL, 'ZZ fake prepay', 'zz-fc-pp2-' || v_suffix, false);
  r := public.record_opening_balance(c6c, 'credit', 90000, v_today, NULL, 'ZZ fake prepay', 'zz-fc-pp6-' || v_suffix, false);
  r := public.record_opening_balance(c11, 'credit', 60000, v_today, NULL, 'ZZ fake prepay', 'zz-fc-pp11-' || v_suffix, false);
  r := public.record_opening_balance(c16, 'credit', 100000, v_today, NULL, 'ZZ fake prepay', 'zz-fc-pp16-' || v_suffix, false);
  -- 6a: a Chem Man opening balance only.
  r := public.record_opening_balance(c6a, 'owed', 100000, DATE '2025-10-16', DATE '2025-11-15', 'ZZ fake', 'zz-fc-ob6-' || v_suffix, false);
  -- 3: paid in full on 2025-11-29, inside the grace days.
  SELECT id INTO v_inv FROM public.invoices WHERE invoice_number = 'ZZ-FC-03-' || v_suffix;
  r := public.allocate_payment(p_customer_id => c3, p_total_cents => 100000, p_payment_method => 'check',
         p_reference_number => NULL, p_check_number => 'ZZ903' || v_suffix, p_payment_date => DATE '2025-11-29', p_notes => NULL,
         p_allocations => jsonb_build_array(jsonb_build_object('invoice_id', v_inv, 'amount_cents', 100000)),
         p_performed_by => v_admin, p_idempotency_key => 'zz-fc-pay3-' || v_suffix);
  -- Case 1 -----------------------------------------------------------------------------------------------------------
  -- Before 20270505090000 there is no internal preview: the old public one (which took any past date) shows the old
  -- figure, so the chain fails here first (the prover's RED).
  IF to_regprocedure('public._finance_charge_preview_20261224(date)') IS NULL THEN
    EXECUTE 'SELECT charge_amount_cents FROM public.preview_finance_charges($1) WHERE customer_id = $2' INTO v_n USING v_dec, c1;
    RAISE EXCEPTION 'SMOKE_FAIL: case 1 preview charge %, expected 1008', v_n;
  END IF;
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_dec) x WHERE x.customer_id = c1;
  IF p.charge_amount_cents IS DISTINCT FROM 1008::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 1 preview charge %, expected 1008', p.charge_amount_cents;
  END IF;
  IF p.overdue_balance_cents IS DISTINCT FROM 100000 OR p.base_amount_cents IS DISTINCT FROM 100000 OR p.prepay_available_cents IS DISTINCT FROM 0
     OR p.open_credit_cents IS DISTINCT FROM 0 OR p.grace_days IS DISTINCT FROM 15 OR p.days_overdue IS DISTINCT FROM 46 OR p.charge_rate IS DISTINCT FROM 8 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 1 preview row %', row_to_json(p);
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c1], 'zz-fc-1-' || v_suffix);
  IF (r ->> 'charges_generated')::int IS DISTINCT FROM 1 OR (r ->> 'already_charged')::int IS DISTINCT FROM 0
     OR (r ->> 'total_charged_cents') IS DISTINCT FROM '1008' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 1 run %', r;
  END IF;
  SELECT fc.amount_cents, fc.base_amount_cents, fc.charge_rate, fc.period_start, fc.period_end, i.total_amount_cents,
         i.header_notes, i.status, ii.description
    INTO f
    FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id
    JOIN public.invoice_items ii ON ii.invoice_id = i.id
   WHERE fc.customer_id = c1;
  IF f.total_amount_cents IS DISTINCT FROM 1008 OR f.amount_cents IS DISTINCT FROM 1008 OR f.base_amount_cents IS DISTINCT FROM 100000 OR f.charge_rate IS DISTINCT FROM 8
     OR f.period_end IS DISTINCT FROM v_dec OR f.period_start IS DISTINCT FROM DATE '2025-11-16' OR f.status IS DISTINCT FROM 'unposted'
     OR f.header_notes IS DISTINCT FROM 'Finance charge: 8% APR on $1,000.00 overdue, 46 days'
     OR f.description IS DISTINCT FROM 'Finance charge: 8% APR on $1,000.00 overdue, 46 days' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 1 charge %', row_to_json(f);
  END IF;

  -- Case 2 -----------------------------------------------------------------------------------------------------------
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_dec) x WHERE x.customer_id = c2;
  IF p.charge_amount_cents IS DISTINCT FROM 807::bigint OR p.base_amount_cents IS DISTINCT FROM 80000 OR p.prepay_available_cents IS DISTINCT FROM 20000
     OR p.overdue_balance_cents IS DISTINCT FROM 100000 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 2 preview %', row_to_json(p);
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c2], 'zz-fc-2-' || v_suffix);
  SELECT fc.base_amount_cents, i.total_amount_cents, i.header_notes INTO f
    FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id WHERE fc.customer_id = c2;
  IF f.total_amount_cents IS DISTINCT FROM 807 OR f.base_amount_cents IS DISTINCT FROM 80000
     OR f.header_notes IS DISTINCT FROM 'Finance charge: 8% APR on $800.00 overdue (after $200.00 credits and prepayment), 46 days' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 2 charge %', row_to_json(f);
  END IF;

  -- Case 3 -----------------------------------------------------------------------------------------------------------
  IF EXISTS (SELECT 1 FROM public._finance_charge_preview_20261224(v_dec) x WHERE x.customer_id = c3) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 3 a paid invoice is previewed';
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c3], 'zz-fc-3-' || v_suffix);
  IF (r ->> 'charges_generated')::int IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'SMOKE_FAIL: case 3 run %', r; END IF;

  -- Case 4 -----------------------------------------------------------------------------------------------------------
  IF EXISTS (SELECT 1 FROM public._finance_charge_preview_20261224(v_dec) x WHERE x.customer_id = c4) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 4 charged inside the grace days';
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c4], 'zz-fc-4d-' || v_suffix);
  IF (r ->> 'charges_generated')::int IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'SMOKE_FAIL: case 4 December run %', r; END IF;
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_jan) x WHERE x.customer_id = c4;
  IF p.charge_amount_cents IS DISTINCT FROM 921::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 4 January preview %, expected 921', p.charge_amount_cents;
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_jan, v_admin, ARRAY[c4], 'zz-fc-4j-' || v_suffix);
  IF (SELECT sum(fc.amount_cents) FROM public.finance_charges fc WHERE fc.customer_id = c4) IS DISTINCT FROM 921::numeric THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 4 January charge %', r;
  END IF;

  -- Case 5 -----------------------------------------------------------------------------------------------------------
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c5], 'zz-fc-5d-' || v_suffix);
  SELECT fc.invoice_id INTO v_fin FROM public.finance_charges fc WHERE fc.customer_id = c5 AND fc.period_end = v_dec;
  IF (SELECT total_amount_cents FROM public.invoices WHERE id = v_fin) IS DISTINCT FROM 1008::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 5 December charge %', r;
  END IF;
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_jan) x WHERE x.customer_id = c5;
  IF p.charge_amount_cents IS DISTINCT FROM 679::bigint OR p.base_amount_cents IS DISTINCT FROM 100000 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 5 January preview %, expected 679', row_to_json(p);
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_jan, v_admin, ARRAY[c5], 'zz-fc-5j-' || v_suffix);
  SELECT fc.amount_cents, fc.period_start, i.header_notes INTO f
    FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id
   WHERE fc.customer_id = c5 AND fc.period_end = v_jan;
  IF f.amount_cents IS DISTINCT FROM 679::bigint OR f.period_start IS DISTINCT FROM DATE '2026-01-01'
     OR f.header_notes IS DISTINCT FROM 'Finance charge: 8% APR on $1,000.00 overdue, 31 days' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 5 January charge %', row_to_json(f);
  END IF;
  PERFORM public.void_invoice(v_fin, 'ZZ fake void of the December charge', 'zz-fc-5v-' || v_suffix);
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_dec) x WHERE x.customer_id = c5;
  IF p.charge_amount_cents IS DISTINCT FROM 1008::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 5 December preview after the void %, expected 1008', p.charge_amount_cents;
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c5], 'zz-fc-5r-' || v_suffix);
  IF (SELECT i.total_amount_cents FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id
       WHERE fc.customer_id = c5 AND fc.period_end = v_dec AND i.status NOT IN ('voided', 'cancelled')) IS DISTINCT FROM 1008::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 5 December re-run %', r;
  END IF;

  -- Case 6 -----------------------------------------------------------------------------------------------------------
  IF EXISTS (SELECT 1 FROM public._finance_charge_preview_20261224(v_dec) x WHERE x.customer_id IN (c6a, c6b, c6c)) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 6 an opening balance, a 0%% customer or a fully covered balance is previewed';
  END IF;
  SELECT * INTO b FROM public._finance_charge_base_20261224(c6c, v_dec);
  IF b.overdue_cents IS DISTINCT FROM 100000 OR b.open_credit_cents IS DISTINCT FROM 30000 OR b.prepay_cents IS DISTINCT FROM 90000 OR b.base_cents IS DISTINCT FROM 0 OR b.interest_cents IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 6 covered base %', row_to_json(b);
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c6a, c6b, c6c], 'zz-fc-6-' || v_suffix);
  IF (r ->> 'charges_generated')::int IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'SMOKE_FAIL: case 6 run %', r; END IF;

  -- Case 7 -----------------------------------------------------------------------------------------------------------
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_dec) x WHERE x.customer_id = c7a;
  IF p.charge_amount_cents IS DISTINCT FROM 914::bigint THEN RAISE EXCEPTION 'SMOKE_FAIL: case 7 7.25%% preview %', p.charge_amount_cents; END IF;
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_dec) x WHERE x.customer_id = c7b;
  IF p.charge_amount_cents IS DISTINCT FROM 2268::bigint THEN RAISE EXCEPTION 'SMOKE_FAIL: case 7 18%% preview %', p.charge_amount_cents; END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c7a, c7b], 'zz-fc-7-' || v_suffix);
  IF (SELECT string_agg(i.total_amount_cents::text || '/' || i.header_notes, ' | ' ORDER BY i.total_amount_cents)
        FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id WHERE fc.customer_id IN (c7a, c7b))
     IS DISTINCT FROM '914/Finance charge: 7.25% APR on $1,000.00 overdue, 46 days | 2268/Finance charge: 18% APR on $1,000.00 overdue, 46 days' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 7 charges %', r;
  END IF;

  -- Case 8 -----------------------------------------------------------------------------------------------------------
  IF EXISTS (SELECT 1 FROM public._finance_charge_preview_20261224(v_dec) x WHERE x.customer_id IN (c8a, c8b)) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 8 charged inside the grace days';
  END IF;
  IF (SELECT grace_days FROM public._finance_charge_base_20261224(c8a, v_dec)) IS DISTINCT FROM 15
     OR (SELECT grace_days FROM public._finance_charge_base_20261224(c8b, v_dec)) IS DISTINCT FROM 45 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 8 grace days not GREATEST(customer, default 15)';
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c8a, c8b], 'zz-fc-8-' || v_suffix);
  IF (r ->> 'charges_generated')::int IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'SMOKE_FAIL: case 8 run %', r; END IF;

  -- Case 11 ----------------------------------------------------------------------------------------------------------
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_dec) x WHERE x.customer_id = c11;
  IF p.charge_amount_cents IS DISTINCT FROM 132::bigint OR p.base_amount_cents IS DISTINCT FROM 20000 OR p.overdue_balance_cents IS DISTINCT FROM 80000
     OR p.days_overdue IS DISTINCT FROM 30 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 11 preview %', row_to_json(p);
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c11], 'zz-fc-11-' || v_suffix);
  SELECT i.total_amount_cents, i.header_notes INTO f
    FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id WHERE fc.customer_id = c11;
  IF f.total_amount_cents IS DISTINCT FROM 132
     OR f.header_notes IS DISTINCT FROM 'Finance charge: 8% APR on $200.00 overdue (after $600.00 credits and prepayment), 30 days' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 11 charge %', row_to_json(f);
  END IF;

  -- Case 12 ----------------------------------------------------------------------------------------------------------
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_dec) x WHERE x.customer_id = c12;
  IF p.charge_amount_cents IS DISTINCT FROM 701::bigint THEN RAISE EXCEPTION 'SMOKE_FAIL: case 12 preview %', p.charge_amount_cents; END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c12], 'zz-fc-12-' || v_suffix);
  IF (r ->> 'total_charged_cents') IS DISTINCT FROM '701' THEN RAISE EXCEPTION 'SMOKE_FAIL: case 12 run total %', r; END IF;
  SELECT i.total_amount_cents, i.header_notes, ii.description INTO f
    FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id
    JOIN public.invoice_items ii ON ii.invoice_id = i.id WHERE fc.customer_id = c12;
  IF f.total_amount_cents IS DISTINCT FROM 701
     OR f.description IS DISTINCT FROM 'Finance charge: 8% APR on 2 overdue invoices'
     OR f.header_notes IS DISTINCT FROM 'Finance charge: 8% APR on 2 overdue invoices' || chr(10)
          || 'ZZ-FC-12A-' || v_suffix || ': $500.00, 46 days' || chr(10) || 'ZZ-FC-12B-' || v_suffix || ': $300.00, 30 days' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 12 charge %', row_to_json(f);
  END IF;

  -- Case 13 ----------------------------------------------------------------------------------------------------------
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c13], 'zz-fc-13d-' || v_suffix);
  SELECT i.total_amount_cents, i.header_notes INTO f
    FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id
   WHERE fc.customer_id = c13 AND fc.period_end = v_dec;
  IF f.total_amount_cents IS DISTINCT FROM 1008::bigint
     OR f.header_notes IS DISTINCT FROM 'Finance charge: 8% APR on $1,000.00 overdue, 46 days' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 13 December charge %, expected 1008 on A only', row_to_json(f);
  END IF;
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_jan) x WHERE x.customer_id = c13;
  IF p.charge_amount_cents IS DISTINCT FROM 1600::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 13 January preview %, expected 1600', p.charge_amount_cents;
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_jan, v_admin, ARRAY[c13], 'zz-fc-13j-' || v_suffix);
  SELECT fc.amount_cents, fc.base_amount_cents, fc.period_start, i.total_amount_cents, i.header_notes INTO f
    FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id
   WHERE fc.customer_id = c13 AND fc.period_end = v_jan;
  IF f.total_amount_cents IS DISTINCT FROM 1600::bigint OR f.amount_cents IS DISTINCT FROM 1600 OR f.base_amount_cents IS DISTINCT FROM 200000
     OR f.period_start IS DISTINCT FROM DATE '2025-12-21'
     OR f.header_notes IS DISTINCT FROM 'Finance charge: 8% APR on 2 overdue invoices' || chr(10)
          || 'ZZ-FC-13A-' || v_suffix || ': $1,000.00, 31 days' || chr(10) || 'ZZ-FC-13B-' || v_suffix || ': $1,000.00, 42 days' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 13 January charge %', row_to_json(f);
  END IF;

  -- Case 14 ----------------------------------------------------------------------------------------------------------
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c14], 'zz-fc-14d-' || v_suffix);
  SELECT fc.invoice_id INTO v_fin FROM public.finance_charges fc WHERE fc.customer_id = c14 AND fc.period_end = v_dec;
  PERFORM public.void_invoice(v_fin, 'ZZ fake void of the December charge', 'zz-fc-14v-' || v_suffix);
  r := public._generate_finance_charges_idem_impl_20260721(v_jan, v_admin, ARRAY[c14], 'zz-fc-14j-' || v_suffix);
  SELECT fc.amount_cents, fc.period_start, i.header_notes INTO f
    FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id
   WHERE fc.customer_id = c14 AND fc.period_end = v_jan;
  IF f.amount_cents IS DISTINCT FROM 1688::bigint OR f.period_start IS DISTINCT FROM DATE '2025-11-16'
     OR f.header_notes IS DISTINCT FROM 'Finance charge: 8% APR on $1,000.00 overdue, 77 days' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 14 January charge %, expected 1688 from 11-16', row_to_json(f);
  END IF;
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_dec) x WHERE x.customer_id = c14;
  IF FOUND THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 14 December re-run previewed %, expected no line (January already counted those days)', p.charge_amount_cents;
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c14], 'zz-fc-14r-' || v_suffix);
  IF (r ->> 'charges_generated')::int IS DISTINCT FROM 0
     OR (SELECT count(*) FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id
          WHERE fc.customer_id = c14 AND i.status NOT IN ('voided', 'cancelled')) <> 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 14 December re-run charged %', r;
  END IF;

  -- Case 15 ----------------------------------------------------------------------------------------------------------
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c15], 'zz-fc-15d-' || v_suffix);
  IF (SELECT sum(fc.amount_cents) FROM public.finance_charges fc WHERE fc.customer_id = c15) IS DISTINCT FROM 658::numeric THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 15 December charge %, expected 658 (30 days)', r;
  END IF;
  UPDATE public.customers SET finance_charge_grace_days = 30 WHERE id = c15;
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_jan) x WHERE x.customer_id = c15;
  IF p.charge_amount_cents IS DISTINCT FROM 679::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 15 January after a grace change %, expected 679', p.charge_amount_cents;
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_jan, v_admin, ARRAY[c15], 'zz-fc-15j-' || v_suffix);
  SELECT fc.amount_cents, i.header_notes INTO f
    FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id WHERE fc.customer_id = c15 AND fc.period_end = v_jan;
  IF f.amount_cents IS DISTINCT FROM 679::bigint OR f.header_notes IS DISTINCT FROM 'Finance charge: 8% APR on $1,000.00 overdue, 31 days' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 15 January charge %', row_to_json(f);
  END IF;

  -- Case 16 ----------------------------------------------------------------------------------------------------------
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c16], 'zz-fc-16d-' || v_suffix);
  SELECT i.total_amount_cents, i.header_notes INTO f
    FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id WHERE fc.customer_id = c16 AND fc.period_end = v_dec;
  IF f.total_amount_cents IS DISTINCT FROM 899::bigint
     OR f.header_notes IS DISTINCT FROM 'Finance charge: 8% APR on $1,000.00 overdue (after $1,000.00 credits and prepayment), 41 days' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 16 December charge %, expected 899 on B only', row_to_json(f);
  END IF;
  -- Sol r4 HIGH: A was assessed too (at $0, the prepay covered it): its December days are covered
  IF NOT EXISTS (SELECT 1 FROM public.finance_charge_coverage cov JOIN public.invoices i ON i.id = cov.invoice_id
                  WHERE i.invoice_number = 'ZZ-FC-16A-' || v_suffix AND cov.net_cents = 0
                    AND cov.counted_from = DATE '2025-11-16' AND cov.charged_through = v_dec AND cov.days = 46) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 16 December run wrote no $0 coverage for A (the prepay covered it)';
  END IF;
  SELECT pc.id INTO v_pp FROM public.prepay_credits pc WHERE pc.customer_id = c16;
  SELECT id INTO v_inv FROM public.invoices WHERE invoice_number = 'ZZ-FC-16B-' || v_suffix;
  PERFORM public.apply_prepay_to_invoice(v_pp, v_inv, 100000, v_admin, 'zz-fc-16pp-' || v_suffix);
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_jan) x WHERE x.customer_id = c16;
  -- the prepay moved to B: A owes $1,000 now, but its November and December days were assessed (at $0) in December
  IF p.charge_amount_cents IS DISTINCT FROM 679::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 16 January preview %, expected 679 (A January only, 31 days)', p.charge_amount_cents;
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_jan, v_admin, ARRAY[c16], 'zz-fc-16j-' || v_suffix);
  SELECT fc.amount_cents, fc.period_start INTO f
    FROM public.finance_charges fc WHERE fc.customer_id = c16 AND fc.period_end = v_jan;
  IF f.amount_cents IS DISTINCT FROM 679::bigint OR f.period_start IS DISTINCT FROM DATE '2026-01-01' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 16 January charge %', row_to_json(f);
  END IF;
  -- voiding both charges frees every day they covered, the $0 days included: A from 11-16 again (77 days, 1688)
  PERFORM public.void_invoice(fc.invoice_id, 'ZZ fake void', 'zz-fc-16v' || fc.period_end || '-' || v_suffix)
     FROM public.finance_charges fc WHERE fc.customer_id = c16;
  IF (SELECT sum(x.charge_amount_cents) FROM public._finance_charge_lines_20261224(c16, v_jan, 0, 0) l
        CROSS JOIN LATERAL (SELECT ROUND(l.net_cents::numeric * l.days * 8 / 36500)::bigint AS charge_amount_cents) x
       WHERE l.invoice_number = 'ZZ-FC-16A-' || v_suffix) IS DISTINCT FROM 1688::numeric THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 16 voided charges did not free the $0 days of A';
  END IF;
  -- 16b: an invoice posted after the December run
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
  VALUES ('ZZ-FC-16BC-' || v_suffix, c16b, 'chemical_sale', 'draft', DATE '2025-10-21', DATE '2025-11-20', 100000, v_admin);
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c16b], 'zz-fc-16bd-' || v_suffix);
  IF (SELECT sum(fc.amount_cents) FROM public.finance_charges fc WHERE fc.customer_id = c16b) IS DISTINCT FROM 1008::numeric THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 16b December charge %, expected 1008 on A only', r;
  END IF;
  UPDATE public.invoices SET status = 'posted', posted_by = v_admin, posted_at = now()
   WHERE invoice_number = 'ZZ-FC-16BC-' || v_suffix;
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_jan) x WHERE x.customer_id = c16b;
  IF p.charge_amount_cents IS DISTINCT FROM 2258::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 16b January preview %, expected 2258 (A 31 + C 72 days)', p.charge_amount_cents;
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_jan, v_admin, ARRAY[c16b], 'zz-fc-16bj-' || v_suffix);
  SELECT i.total_amount_cents, i.header_notes INTO f
    FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id WHERE fc.customer_id = c16b AND fc.period_end = v_jan;
  IF f.total_amount_cents IS DISTINCT FROM 2258::bigint
     OR f.header_notes IS DISTINCT FROM 'Finance charge: 8% APR on 2 overdue invoices' || chr(10)
          || 'ZZ-FC-16BA-' || v_suffix || ': $1,000.00, 31 days' || chr(10) || 'ZZ-FC-16BC-' || v_suffix || ': $1,000.00, 72 days' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 16b January charge %', row_to_json(f);
  END IF;

  -- Case 17 ----------------------------------------------------------------------------------------------------------
  r := public._generate_finance_charges_idem_impl_20260721(DATE '2025-12-20', v_admin, ARRAY[c17], 'zz-fc-17d-' || v_suffix);
  SELECT fc.invoice_id, fc.amount_cents INTO f FROM public.finance_charges fc WHERE fc.customer_id = c17;
  IF f.amount_cents IS DISTINCT FROM 767::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 17 December 20 charge %, expected 767 on A only', r;
  END IF;
  v_fin := f.invoice_id;
  r := public._generate_finance_charges_idem_impl_20260721(v_jan, v_admin, ARRAY[c17], 'zz-fc-17j-' || v_suffix);
  IF (SELECT fc.amount_cents FROM public.finance_charges fc WHERE fc.customer_id = c17 AND fc.period_end = v_jan)
     IS DISTINCT FROM 1951::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 17 January charge %, expected 1951 (A 42 + B 47 days)', r;
  END IF;
  PERFORM public.void_invoice(v_fin, 'ZZ fake void of the December 20 charge', 'zz-fc-17v-' || v_suffix);
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_dec) x WHERE x.customer_id = c17;
  IF p.charge_amount_cents IS DISTINCT FROM 767::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 17 December re-run %, expected 767 (A 11-16..12-20)', p.charge_amount_cents;
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c17], 'zz-fc-17r-' || v_suffix);
  IF (SELECT fc.amount_cents FROM public.finance_charges fc WHERE fc.customer_id = c17 AND fc.period_end = v_dec)
     IS DISTINCT FROM 767::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 17 December re-run charge %', r;
  END IF;

  -- Case 18 ----------------------------------------------------------------------------------------------------------
  r := public._generate_finance_charges_idem_impl_20260721(DATE '2025-12-20', v_admin, ARRAY[c18], 'zz-fc-18d-' || v_suffix);
  SELECT fc.invoice_id INTO v_fin FROM public.finance_charges fc WHERE fc.customer_id = c18;
  r := public._generate_finance_charges_idem_impl_20260721(v_jan, v_admin, ARRAY[c18], 'zz-fc-18j-' || v_suffix);
  IF (SELECT fc.amount_cents FROM public.finance_charges fc WHERE fc.customer_id = c18 AND fc.period_end = v_jan)
     IS DISTINCT FROM 921::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 18 January charge %, expected 921 (42 days)', r;
  END IF;
  PERFORM public.void_invoice(v_fin, 'ZZ fake void of the December 20 charge', 'zz-fc-18v-' || v_suffix);
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c18], 'zz-fc-18r-' || v_suffix);
  IF (SELECT fc.amount_cents FROM public.finance_charges fc WHERE fc.customer_id = c18 AND fc.period_end = v_dec
       AND fc.invoice_id <> v_fin) IS DISTINCT FROM 767::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 18 December re-run %, expected 767 (11-16..12-20)', r;
  END IF;
  SELECT fc.invoice_id INTO v_fin FROM public.finance_charges fc WHERE fc.customer_id = c18 AND fc.period_end = v_jan;
  PERFORM public.void_invoice(v_fin, 'ZZ fake void of the January charge', 'zz-fc-18vj-' || v_suffix);
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_jan) x WHERE x.customer_id = c18;
  IF p.charge_amount_cents IS DISTINCT FROM 921::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 18 January re-run %, expected 921 (12-21..01-31)', p.charge_amount_cents;
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_jan, v_admin, ARRAY[c18], 'zz-fc-18rj-' || v_suffix);
  IF (SELECT fc.amount_cents FROM public.finance_charges fc WHERE fc.customer_id = c18 AND fc.period_end = v_jan
       AND fc.invoice_id <> v_fin) IS DISTINCT FROM 921::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 18 January re-run charge %', r;
  END IF;

  -- Case 19 ----------------------------------------------------------------------------------------------------------
  -- An old monthly charge (written before coverage rows existed): a standing FIN invoice and its finance_charges row.
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
  VALUES ('ZZ-FC-19L-' || v_suffix, c19, 'misc_charge', 'draft', DATE '2025-11-30', DATE '2025-12-30', 667, v_admin)
  RETURNING id INTO v_fin;
  UPDATE public.invoices SET status = 'posted', posted_by = v_admin, posted_at = now() WHERE id = v_fin;
  INSERT INTO public.finance_charges (customer_id, invoice_id, amount_cents, charge_rate, base_amount_cents, period_start, period_end, created_by)
  VALUES (c19, v_fin, 667, 8, 100000, DATE '2025-10-31', DATE '2025-11-30', v_admin);
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_dec) x WHERE x.customer_id = c19;
  IF p.charge_amount_cents IS DISTINCT FROM 679::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 19 legacy charge preview %, expected 679 (31 days from 11-30)', p.charge_amount_cents;
  END IF;
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c19], 'zz-fc-19-' || v_suffix);
  SELECT fc.amount_cents, fc.period_start INTO f FROM public.finance_charges fc WHERE fc.customer_id = c19 AND fc.period_end = v_dec;
  IF f.amount_cents IS DISTINCT FROM 679::bigint OR f.period_start IS DISTINCT FROM DATE '2025-12-01' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 19 legacy charge run %', row_to_json(f);
  END IF;

  -- Case 24 ----------------------------------------------------------------------------------------------------------
  -- 1008 (46 days) through 12-31, 679 (31 days) through 01-31; void December; 02-28 charges 11-16..12-31 (46) plus
  -- 02-01..02-28 (28): ROUND(100000 x 74 x 8 / 36500) = ROUND(1621.92) = 1622.
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c24], 'zz-fc-24d-' || v_suffix);
  r := public._generate_finance_charges_idem_impl_20260721(v_jan, v_admin, ARRAY[c24], 'zz-fc-24j-' || v_suffix);
  IF (SELECT string_agg(fc.amount_cents::text, ',' ORDER BY fc.period_end) FROM public.finance_charges fc WHERE fc.customer_id = c24)
     IS DISTINCT FROM '1008,679' THEN
    RAISE EXCEPTION 'SMOKE_SETUP: case 24 December and January charges';
  END IF;
  SELECT fc.invoice_id INTO v_fin FROM public.finance_charges fc WHERE fc.customer_id = c24 AND fc.period_end = v_dec;
  PERFORM public.void_invoice(v_fin, 'ZZ fake void of the December charge', 'zz-fc-24v-' || v_suffix);
  r := public._generate_finance_charges_idem_impl_20260721(DATE '2026-02-28', v_admin, ARRAY[c24], 'zz-fc-24f-' || v_suffix);
  SELECT id INTO v_inv FROM public.invoices WHERE invoice_number = 'ZZ-FC-24-' || v_suffix;
  SELECT fc.id, fc.amount_cents, fc.period_start INTO f
    FROM public.finance_charges fc WHERE fc.customer_id = c24 AND fc.period_end = DATE '2026-02-28';
  IF f.amount_cents IS DISTINCT FROM 1622::bigint OR f.period_start IS DISTINCT FROM DATE '2025-11-16'
     OR (SELECT string_agg(cov.counted_from || '..' || cov.charged_through || '=' || cov.days, ' ' ORDER BY cov.counted_from)
           FROM public.finance_charge_coverage cov WHERE cov.finance_charge_id = f.id AND cov.invoice_id = v_inv)
        IS DISTINCT FROM '2025-11-16..2025-12-31=46 2026-02-01..2026-02-28=28' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 24 February run after voiding December % %, expected 1622 from 11-16 with two coverage rows',
      row_to_json(f), (SELECT json_agg(cov) FROM public.finance_charge_coverage cov WHERE cov.finance_charge_id = f.id);
  END IF;
  -- no day twice: the standing coverage rows for the invoice are disjoint and cover exactly 11-16..02-28
  IF (SELECT count(*) FROM public.finance_charge_coverage ca
        JOIN public.finance_charge_coverage cb ON ca.invoice_id = cb.invoice_id AND ca.ctid < cb.ctid
        JOIN public.finance_charges fa ON fa.id = ca.finance_charge_id JOIN public.invoices ia ON ia.id = fa.invoice_id
        JOIN public.finance_charges fb ON fb.id = cb.finance_charge_id JOIN public.invoices ib ON ib.id = fb.invoice_id
       WHERE ca.invoice_id = v_inv AND ia.status NOT IN ('voided', 'cancelled') AND ib.status NOT IN ('voided', 'cancelled')
         AND daterange(ca.counted_from, ca.charged_through, '[]') && daterange(cb.counted_from, cb.charged_through, '[]')) <> 0
     OR (SELECT range_agg(daterange(cov.counted_from, cov.charged_through, '[]'))
           FROM public.finance_charge_coverage cov JOIN public.finance_charges fc ON fc.id = cov.finance_charge_id
           JOIN public.invoices ci ON ci.id = fc.invoice_id
          WHERE cov.invoice_id = v_inv AND ci.status NOT IN ('voided', 'cancelled'))
        IS DISTINCT FROM datemultirange(daterange(DATE '2025-11-16', DATE '2026-02-28', '[]')) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 24 standing coverage overlaps or leaves a gap';
  END IF;

  -- Case 25 ----------------------------------------------------------------------------------------------------------
  -- Sol r3 HIGH 2: the invoice editor's save (save_invoice) cannot move a generated charge invoice to another customer
  -- (its notes name this customer's invoices); a normal invoice still can; void and run again works.
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c25], 'zz-fc-25d-' || v_suffix);
  SELECT fc.invoice_id INTO v_fin FROM public.finance_charges fc WHERE fc.customer_id = c25 AND fc.period_end = v_dec;
  IF v_fin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: case 25 December charge'; END IF;
  BEGIN
    PERFORM public.save_invoice(
      (SELECT jsonb_build_object('id', i.id, 'customer_id', c25b, 'invoice_type', i.invoice_type, 'status', i.status,
                                 'invoice_date', i.invoice_date, 'due_date', i.due_date, 'header_notes', i.header_notes)
         FROM public.invoices i WHERE i.id = v_fin),
      (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'description', ii.description, 'charge_type', 'other',
                                           'quantity', ii.quantity, 'unit_price_cents', ii.unit_price_cents,
                                           'extended_cents', ii.extended_cents))
         FROM public.invoice_items ii WHERE ii.invoice_id = v_fin),
      'zz-fc-25s-' || v_suffix);
    RAISE EXCEPTION 'SMOKE_FAIL: case 25 a finance charge invoice was moved to another customer';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF SQLERRM IS DISTINCT FROM 'FINANCE_CHARGE_BILL_TO_LOCKED: A finance charge can''t be moved to another customer. Void it (post it first if it is still unposted) and run finance charges again.' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: case 25 bill-to refusal %', SQLERRM;
    END IF;
  END;
  IF (SELECT customer_id FROM public.invoices WHERE id = v_fin) IS DISTINCT FROM c25 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 25 the charge invoice changed customer';
  END IF;
  -- a normal (non-finance) misc charge is still re-billed by the same save
  v_cm := public.save_invoice(
    jsonb_build_object('customer_id', c25, 'invoice_type', 'misc_charge', 'status', 'draft', 'invoice_date', v_today),
    jsonb_build_array(jsonb_build_object('description', 'ZZ fake freight', 'charge_type', 'freight', 'quantity', 1,
                                         'unit_price_cents', 2500, 'extended_cents', 2500)),
    'zz-fc-25n-' || v_suffix);
  PERFORM public.save_invoice(
    jsonb_build_object('id', v_cm, 'customer_id', c25b, 'invoice_type', 'misc_charge', 'status', 'draft', 'invoice_date', v_today),
    jsonb_build_array(jsonb_build_object('description', 'ZZ fake freight', 'charge_type', 'freight', 'quantity', 1,
                                         'unit_price_cents', 2500, 'extended_cents', 2500)),
    'zz-fc-25r-' || v_suffix);
  IF (SELECT customer_id FROM public.invoices WHERE id = v_cm) IS DISTINCT FROM c25b THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 25 a normal invoice could not be re-billed';
  END IF;
  -- void the charge, run December again: the same 1008
  PERFORM public.void_invoice(v_fin, 'ZZ fake void of the December charge', 'zz-fc-25v-' || v_suffix);
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c25], 'zz-fc-25d2-' || v_suffix);
  IF (r ->> 'charges_generated')::int IS DISTINCT FROM 1
     OR (SELECT fc.amount_cents FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id
          WHERE fc.customer_id = c25 AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled')) IS DISTINCT FROM 1008::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 25 void and run again %, expected one standing 1008', r;
  END IF;

  -- Case 30 ----------------------------------------------------------------------------------------------------------
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 30 ' || v_suffix, 'ZZ-FC-30-' || v_suffix, true, 8, true, 0) RETURNING id INTO c30;
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
  VALUES ('ZZ-FC-30-' || v_suffix, c30, 'chemical_sale', 'draft', v_today - 1300, v_today - 1270, 8000000000000000, v_admin);
  UPDATE public.invoices SET status = 'posted', posted_by = v_admin, posted_at = now() WHERE invoice_number = 'ZZ-FC-30-' || v_suffix;
  BEGIN
    SELECT * INTO b FROM public._finance_charge_base_20261224(c30, v_today);
  EXCEPTION WHEN numeric_value_out_of_range THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 30 a large old balance overflowed the interest sum: %', SQLERRM;
  END;
  IF b.max_days IS DISTINCT FROM 1270 OR b.interest_cents IS DISTINCT FROM ROUND(8000000000000000::numeric * 1270 * 8 / 36500)::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 30 large balance: % days, interest %', b.max_days, b.interest_cents;
  END IF;
  -- Sol r3 MED 10: the generated notes spell the amount out, never '#' marks
  r := public._generate_finance_charges_idem_impl_20260721(v_today, v_admin, ARRAY[c30], 'zz-fc-30-' || v_suffix);
  SELECT i.header_notes INTO v_text FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id
   WHERE fc.customer_id = c30;
  IF v_text IS DISTINCT FROM 'Finance charge: 8% APR on $80,000,000,000,000.00 overdue, 1270 days'
     OR (SELECT fc.amount_cents FROM public.finance_charges fc WHERE fc.customer_id = c30) IS DISTINCT FROM b.interest_cents
     OR EXISTS (SELECT 1 FROM public.financial_audit_log a JOIN public.finance_charges fc ON fc.invoice_id = a.entity_id
                 WHERE fc.customer_id = c30 AND a.description LIKE '%#%') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 30 large-balance notes %', v_text;
  END IF;

  -- Case 33 ----------------------------------------------------------------------------------------------------------
  -- Sol r3 MED 9: 25 invoices of $100 due 46 days ago -> 20 invoice lines, then "...and 5 more invoices"; the charge is
  -- the whole 25: ROUND(25 x 10000 x 46 x 8 / 36500) = 2521.
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 33 ' || v_suffix, 'ZZ-FC-33-' || v_suffix, true, 8, true, 0) RETURNING id INTO c33;
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
  SELECT 'ZZ-FC-33-' || lpad(g::text, 2, '0') || '-' || v_suffix, c33, 'chemical_sale', 'draft', v_today - 76, v_today - 46, 10000, v_admin
    FROM generate_series(1, 25) g;
  UPDATE public.invoices SET status = 'posted', posted_by = v_admin, posted_at = now() WHERE customer_id = c33;
  r := public._generate_finance_charges_idem_impl_20260721(v_today, v_admin, ARRAY[c33], 'zz-fc-33-' || v_suffix);
  SELECT i.header_notes INTO v_text FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id
   WHERE fc.customer_id = c33;
  IF (SELECT fc.amount_cents FROM public.finance_charges fc WHERE fc.customer_id = c33) IS DISTINCT FROM 2521::bigint
     OR array_length(string_to_array(v_text, chr(10)), 1) IS DISTINCT FROM 22
     OR split_part(v_text, chr(10), 1) IS DISTINCT FROM 'Finance charge: 8% APR on 25 overdue invoices'
     OR split_part(v_text, chr(10), 21) IS DISTINCT FROM 'ZZ-FC-33-20-' || v_suffix || ': $100.00, 46 days'
     OR split_part(v_text, chr(10), 22) IS DISTINCT FROM '...and 5 more invoices' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 33 25 invoices: charge %, notes %', (SELECT fc.amount_cents FROM public.finance_charges fc WHERE fc.customer_id = c33), v_text;
  END IF;

  -- Case 31 ----------------------------------------------------------------------------------------------------------
  -- $1,000 due 46 days before today: as of today 46 days, 1008. The public preview and run take today only.
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 31 ' || v_suffix, 'ZZ-FC-31-' || v_suffix, true, 8, true, 0) RETURNING id INTO c31;
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
  VALUES ('ZZ-FC-31-' || v_suffix, c31, 'chemical_sale', 'draft', v_today - 76, v_today - 46, 100000, v_admin);
  UPDATE public.invoices SET status = 'posted', posted_by = v_admin, posted_at = now() WHERE invoice_number = 'ZZ-FC-31-' || v_suffix;
  FOR v_n IN SELECT unnest(ARRAY[-1, 1]) LOOP
    BEGIN
      PERFORM count(*) FROM public.preview_finance_charges(v_today + v_n);
      RAISE EXCEPTION 'SMOKE_FAIL: case 31 the public preview accepted today %', CASE WHEN v_n < 0 THEN '-1' ELSE '+1' END;
    EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
      IF SQLERRM IS DISTINCT FROM 'FINANCE_CHARGE_TODAY_ONLY: Finance charges run as of today. Reload the page and preview again.' THEN
        RAISE EXCEPTION 'SMOKE_FAIL: case 31 preview refusal %', SQLERRM;
      END IF;
    END;
    BEGIN
      r := public.generate_finance_charges(v_today + v_n, v_admin, ARRAY[c31], 'zz-fc-31x' || v_n || '-' || v_suffix, jsonb_build_object(c31, '1008'));
      RAISE EXCEPTION 'SMOKE_FAIL: case 31 the public run accepted today %', CASE WHEN v_n < 0 THEN '-1' ELSE '+1' END;
    EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
      IF SQLERRM IS DISTINCT FROM 'FINANCE_CHARGE_TODAY_ONLY: Finance charges run as of today. Reload the page and preview again.' THEN
        RAISE EXCEPTION 'SMOKE_FAIL: case 31 run refusal %', SQLERRM;
      END IF;
    END;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.finance_charges fc WHERE fc.customer_id = c31) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 31 a refused run left a charge';
  END IF;
  SELECT * INTO p FROM public.preview_finance_charges(v_today) x WHERE x.customer_id = c31;
  IF p.charge_amount_cents IS DISTINCT FROM 1008::bigint
     OR row_to_json(p)::text IS DISTINCT FROM
        (SELECT row_to_json(x)::text FROM public._finance_charge_preview_20261224(v_today) x WHERE x.customer_id = c31) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 31 public preview % is not the internal figure (1008)', row_to_json(p);
  END IF;
  r := public.generate_finance_charges(v_today, v_admin, ARRAY[c31], 'zz-fc-31-' || v_suffix, jsonb_build_object(c31, p.charge_amount_cents::text));
  IF (r ->> 'charges_generated')::int IS DISTINCT FROM 1 OR (r ->> 'total_charged_cents') IS DISTINCT FROM '1008'
     OR (SELECT fc.amount_cents FROM public.finance_charges fc WHERE fc.customer_id = c31) IS DISTINCT FROM 1008::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 31 the public run as of today %, expected 1008', r;
  END IF;

  -- Case 32 ----------------------------------------------------------------------------------------------------------
  -- Sol r3 MED 7/8, Sol r4: the run carries each previewed amount. $1,000 due 46 days ago: 1008.
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 32 ' || v_suffix, 'ZZ-FC-32-' || v_suffix, true, 8, true, 0) RETURNING id INTO c32;
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
  VALUES ('ZZ-FC-32-' || v_suffix, c32, 'chemical_sale', 'draft', v_today - 76, v_today - 46, 100000, v_admin);
  UPDATE public.invoices SET status = 'posted', posted_by = v_admin, posted_at = now() WHERE invoice_number = 'ZZ-FC-32-' || v_suffix;
  -- an old screen (no total) must preview again
  BEGIN
    r := public.generate_finance_charges(v_today, v_admin, ARRAY[c32], 'zz-fc-32o-' || v_suffix);
    RAISE EXCEPTION 'SMOKE_FAIL: case 32 a run with no previewed amounts was accepted';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF SQLERRM IS DISTINCT FROM 'FINANCE_CHARGE_PREVIEW_REQUIRED: Reload the page and preview finance charges again.' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: case 32 no-total refusal %', SQLERRM;
    END IF;
  END;
  -- a total that is not today's figure creates nothing (no charge, no invoice, no claimed key)
  SELECT s.last_value, s.is_called INTO v_seq_last, v_seq_called FROM public.mc_invoice_number_seq s;
  BEGIN
    r := public.generate_finance_charges(v_today, v_admin, ARRAY[c32], 'zz-fc-32m-' || v_suffix, jsonb_build_object(c32, '1007'));
    RAISE EXCEPTION 'SMOKE_FAIL: case 32 a run whose total changed since the preview was accepted';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF SQLERRM IS DISTINCT FROM 'FINANCE_CHARGE_PREVIEW_CHANGED: Balances changed since the preview. Preview again.' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: case 32 changed-total refusal %', SQLERRM;
    END IF;
  END;
  IF EXISTS (SELECT 1 FROM public.finance_charges fc WHERE fc.customer_id = c32)
     OR (SELECT count(*) FROM public.invoices i WHERE i.customer_id = c32) <> 1
     OR EXISTS (SELECT 1 FROM public.idempotency_keys k WHERE k.idempotency_key = 'zz-fc-32m-' || v_suffix) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 32 a refused run left a charge, an invoice or a claimed key';
  END IF;
  -- Sol r3 polish B1: the total is checked before any invoice number is taken (a sequence never rolls back)
  IF (SELECT s.last_value FROM public.mc_invoice_number_seq s) IS DISTINCT FROM v_seq_last
     OR (SELECT s.is_called FROM public.mc_invoice_number_seq s) IS DISTINCT FROM v_seq_called THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 32 a refused run took invoice number(s): % -> %', v_seq_last,
      (SELECT s.last_value FROM public.mc_invoice_number_seq s);
  END IF;
  -- the previewed amount: charged; the same key replays the stored result (not re-checked: today would now be 0)
  r := public.generate_finance_charges(v_today, v_admin, ARRAY[c32], 'zz-fc-32-' || v_suffix, jsonb_build_object(c32, '1008'));
  IF (r ->> 'charges_generated')::int IS DISTINCT FROM 1 OR (r ->> 'total_charged_cents') IS DISTINCT FROM '1008' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 32 the previewed amount did not charge 1008: %', r;
  END IF;
  IF public.generate_finance_charges(v_today, v_admin, ARRAY[c32], 'zz-fc-32-' || v_suffix, jsonb_build_object(c32, '1008')) IS DISTINCT FROM r THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 32 the replay did not return the stored result';
  END IF;
  BEGIN
    PERFORM public.generate_finance_charges(v_today, v_admin, ARRAY[c32], 'zz-fc-32-' || v_suffix, jsonb_build_object(c32, '1009'));
    RAISE EXCEPTION 'SMOKE_FAIL: case 32 the same key accepted a different total';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF SQLERRM NOT LIKE 'IDEMPOTENCY_REQUEST_MISMATCH:%' THEN RAISE EXCEPTION 'SMOKE_FAIL: case 32 same key, other total %', SQLERRM; END IF;
  END;
  -- a second screen with the same preview (another run went first): "already generated", not a false mismatch
  r := public.generate_finance_charges(v_today, v_admin, ARRAY[c32], 'zz-fc-32b-' || v_suffix, jsonb_build_object(c32, '1008'));
  IF (r ->> 'charges_generated')::int IS DISTINCT FROM 0 OR (r ->> 'already_charged')::int IS DISTINCT FROM 1
     OR (SELECT count(*) FROM public.finance_charges fc WHERE fc.customer_id = c32) <> 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 32 a second run of the same preview %, expected already_charged 1', r;
  END IF;

  -- Case 34 ----------------------------------------------------------------------------------------------------------
  -- Sol r3 polish B2: a completed request replays its stored result through the public run even once its date is no
  -- longer today; a NEW request for that date is refused. $1,000 due 46 days before today, run as of yesterday.
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 34 ' || v_suffix, 'ZZ-FC-34-' || v_suffix, true, 8, true, 0) RETURNING id INTO c34;
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
  VALUES ('ZZ-FC-34-' || v_suffix, c34, 'chemical_sale', 'draft', v_today - 76, v_today - 46, 100000, v_admin);
  UPDATE public.invoices SET status = 'posted', posted_by = v_admin, posted_at = now() WHERE invoice_number = 'ZZ-FC-34-' || v_suffix;
  SELECT * INTO p FROM public._finance_charge_preview_20261224(v_today - 1) x WHERE x.customer_id = c34;
  r := public._generate_finance_charges_idem_impl_20260721(v_today - 1, v_admin, ARRAY[c34], 'zz-fc-34-' || v_suffix,
                                                           jsonb_build_object(c34, p.charge_amount_cents::text));
  IF (r ->> 'charges_generated')::int IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'SMOKE_SETUP: case 34 yesterday run %', r; END IF;
  IF public.generate_finance_charges(v_today - 1, v_admin, ARRAY[c34], 'zz-fc-34-' || v_suffix, jsonb_build_object(c34, p.charge_amount_cents::text))
       IS DISTINCT FROM r
     OR (SELECT count(*) FROM public.finance_charges fc WHERE fc.customer_id = c34) <> 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 34 the public replay of a completed request did not return its stored result';
  END IF;
  BEGIN
    PERFORM public.generate_finance_charges(v_today - 1, v_admin, ARRAY[c34], 'zz-fc-34n-' || v_suffix, jsonb_build_object(c34, p.charge_amount_cents::text));
    RAISE EXCEPTION 'SMOKE_FAIL: case 34 a new request for yesterday was accepted';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF SQLERRM IS DISTINCT FROM 'FINANCE_CHARGE_TODAY_ONLY: Finance charges run as of today. Reload the page and preview again.' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: case 34 new-request refusal %', SQLERRM;
    END IF;
  END;

  -- Case 35 ----------------------------------------------------------------------------------------------------------
  -- Sol r4: each customer's previewed amount is checked, not one total. Two customers at 1008 each; c35c has nothing
  -- to charge today (as if paid after the preview).
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 35a ' || v_suffix, 'ZZ-FC-35A-' || v_suffix, true, 8, true, 0) RETURNING id INTO c35a;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 35b ' || v_suffix, 'ZZ-FC-35B-' || v_suffix, true, 8, true, 0) RETURNING id INTO c35b;
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 35c ' || v_suffix, 'ZZ-FC-35C-' || v_suffix, true, 8, true, 0) RETURNING id INTO c35c;
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
  VALUES ('ZZ-FC-35A-' || v_suffix, c35a, 'chemical_sale', 'draft', v_today - 76, v_today - 46, 100000, v_admin),
         ('ZZ-FC-35B-' || v_suffix, c35b, 'chemical_sale', 'draft', v_today - 76, v_today - 46, 100000, v_admin),
         ('ZZ-FC-35C-' || v_suffix, c35c, 'chemical_sale', 'draft', v_today - 30, v_today, 100000, v_admin);
  UPDATE public.invoices SET status = 'posted', posted_by = v_admin, posted_at = now()
   WHERE invoice_number IN ('ZZ-FC-35A-' || v_suffix, 'ZZ-FC-35B-' || v_suffix, 'ZZ-FC-35C-' || v_suffix);
  -- previewed 1508 and 508 (the same 2016 total) but today 1008 and 1008: refused, nothing created
  BEGIN
    PERFORM public.generate_finance_charges(v_today, v_admin, ARRAY[c35a, c35b], 'zz-fc-35s-' || v_suffix,
                                            jsonb_build_object(c35a, '1508', c35b, '508'));
    RAISE EXCEPTION 'SMOKE_FAIL: case 35 two changed amounts with the same total were accepted';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF SQLERRM IS DISTINCT FROM 'FINANCE_CHARGE_PREVIEW_CHANGED: Balances changed since the preview. Preview again.' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: case 35 swapped-amount refusal %', SQLERRM;
    END IF;
  END;
  IF EXISTS (SELECT 1 FROM public.finance_charges fc WHERE fc.customer_id IN (c35a, c35b)) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 35 a refused run left a charge';
  END IF;
  r := public.generate_finance_charges(v_today, v_admin, ARRAY[c35a], 'zz-fc-35a-' || v_suffix, jsonb_build_object(c35a, '1008'));
  IF (r ->> 'charges_generated')::int IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'SMOKE_FAIL: case 35 c35a run %', r; END IF;
  -- c35a was charged by another run, c35c's previewed 1008 is gone: refused, not "already generated"
  BEGIN
    PERFORM public.generate_finance_charges(v_today, v_admin, ARRAY[c35a, c35c], 'zz-fc-35c-' || v_suffix,
                                            jsonb_build_object(c35a, '1008', c35c, '1008'));
    RAISE EXCEPTION 'SMOKE_FAIL: case 35 one already charged and one changed answered already generated';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF SQLERRM IS DISTINCT FROM 'FINANCE_CHARGE_PREVIEW_CHANGED: Balances changed since the preview. Preview again.' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: case 35 charged-and-changed refusal %', SQLERRM;
    END IF;
  END;
  -- every selected customer already charged: "already generated"
  r := public.generate_finance_charges(v_today, v_admin, ARRAY[c35a], 'zz-fc-35d-' || v_suffix, jsonb_build_object(c35a, '1008'));
  IF (r ->> 'charges_generated')::int IS DISTINCT FROM 0 OR (r ->> 'already_charged')::int IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 35 all already charged %', r;
  END IF;

  -- Sol r4 re-review B3: a malformed amounts map is refused with the named code, before any claim or lock
  v_n := (SELECT count(*) FROM pg_locks l WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid());
  FOR v_text IN SELECT unnest(ARRAY[
      '{"not-a-uuid": "1008"}', jsonb_build_object(c35b, '10.08')::text, jsonb_build_object(c35b, '-5')::text,
      jsonb_build_object(c35b, true)::text, jsonb_build_object(c35b, NULL::text)::text,
      jsonb_build_object(c35b, jsonb_build_object('cents', 1008))::text, jsonb_build_object(c35b, 10.08)::text,
      '["1008"]', '"1008"']) LOOP
    BEGIN
      PERFORM public.generate_finance_charges(v_today, v_admin, ARRAY[c35b], 'zz-fc-35m-' || md5(v_text) || '-' || v_suffix,
                                              v_text::jsonb);
      RAISE EXCEPTION 'SMOKE_FAIL: case 35 a malformed amounts map was accepted: %', v_text;
    EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
      IF SQLERRM IS DISTINCT FROM 'FINANCE_CHARGE_PREVIEW_REQUIRED: Reload the page and preview finance charges again.' THEN
        RAISE EXCEPTION 'SMOKE_FAIL: case 35 malformed map % refused as %', v_text, SQLERRM;
      END IF;
    END;
    IF EXISTS (SELECT 1 FROM public.idempotency_keys k WHERE k.idempotency_key = 'zz-fc-35m-' || md5(v_text) || '-' || v_suffix)
       OR EXISTS (SELECT 1 FROM public.finance_charges fc WHERE fc.customer_id = c35b)
       OR (SELECT count(*) FROM pg_locks l WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid()) <> v_n THEN
      RAISE EXCEPTION 'SMOKE_FAIL: case 35 malformed map % left a key, a charge or a lock', v_text;
    END IF;
  END LOOP;
  -- a whole JSON number is accepted like a string
  BEGIN
    PERFORM public.generate_finance_charges(v_today, v_admin, ARRAY[c35b], 'zz-fc-35n-' || v_suffix, jsonb_build_object(c35b, 1007));
    RAISE EXCEPTION 'SMOKE_FAIL: case 35 a wrong whole-number amount was accepted';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF SQLERRM IS DISTINCT FROM 'FINANCE_CHARGE_PREVIEW_CHANGED: Balances changed since the preview. Preview again.' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: case 35 whole-number amount %', SQLERRM;
    END IF;
  END;

  -- Case 36 ----------------------------------------------------------------------------------------------------------
  -- Sol r4 MED: a grace of 2,147,483,647 days must not abort the preview or the run for everyone.
  INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
  VALUES ('ZZ Test Farms (fake) 36 ' || v_suffix, 'ZZ-FC-36-' || v_suffix, true, 8, true, 2147483647) RETURNING id INTO c36;
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
  VALUES ('ZZ-FC-36-' || v_suffix, c36, 'chemical_sale', 'draft', v_today - 76, v_today - 46, 100000, v_admin);
  UPDATE public.invoices SET status = 'posted', posted_by = v_admin, posted_at = now() WHERE invoice_number = 'ZZ-FC-36-' || v_suffix;
  IF EXISTS (SELECT 1 FROM public.preview_finance_charges(v_today) x WHERE x.customer_id = c36)
     OR NOT EXISTS (SELECT 1 FROM public.preview_finance_charges(v_today) x WHERE x.customer_id = c35b) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 36 preview with a max grace customer';
  END IF;
  r := public.generate_finance_charges(v_today, v_admin, ARRAY[c35b, c36], 'zz-fc-36-' || v_suffix, jsonb_build_object(c35b, '1008'));
  IF (r ->> 'charges_generated')::int IS DISTINCT FROM 1
     OR EXISTS (SELECT 1 FROM public.finance_charges fc WHERE fc.customer_id = c36) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 36 run with a max grace customer %', r;
  END IF;

  -- Cases 40-49 -------------------------------------------------------------------------------------------------------
  -- Mason's answers 10 and 11 (25 Dec 2026). One row per case: the prepay's amount, the day it came in and the day it was
  -- used; where it went (else = an invoice not yet late, older = an overdue invoice due 11-01, self, refund); whether
  -- December was run; then the January days and cents.
  FOR v_case IN
    SELECT * FROM (VALUES
      (40, 100000, DATE '2025-11-10', DATE '2026-01-01', 'else',   true,  31,  679),
      (41, 100000, DATE '2025-11-10', DATE '2026-01-10', 'else',   false, 22,  482),
      (42,  40000, DATE '2025-11-10', DATE '2026-01-01', 'else',   false, 77, 1284),
      (43,      0, NULL::date,        NULL::date,        NULL,     false, 77, 1688),
      (44, 100000, DATE '2025-10-20', DATE '2026-01-10', 'older',  false, 77, 1688),
      (45, 100000, DATE '2025-12-20', DATE '2026-01-01', 'else',   false, 65, 1425),
      (46, 100000, DATE '2025-11-10', DATE '2026-01-01', 'refund', false, 31,  679),
      (47,  40000, DATE '2025-11-10', DATE '2026-01-01', 'self',   false, 77, 1013),
      (48, 100000, DATE '2025-12-20', DATE '2026-01-01', 'else',   false, 31,  679),
      (49, 100000, DATE '2025-11-10', DATE '2026-01-05', 'older',  true,  27,  592)
    ) AS t(n, prepay, came_in, used_on, went_to, dec_run, jan_days, jan_cents) ORDER BY n
  LOOP
    INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days, prepay_balance_cents)
    VALUES ('ZZ Test Farms (fake) ' || v_case.n || ' ' || v_suffix, 'ZZ-FC-' || v_case.n || '-' || v_suffix, true, 8, true, 0, v_case.prepay)
    RETURNING id INTO v_c;
    INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
    SELECT 'ZZ-FC-' || v_case.n || x.tag || '-' || v_suffix, v_c, 'chemical_sale', 'draft', x.due - 30, x.due, 100000, v_admin
      FROM (VALUES ('A', DATE '2025-11-15'), ('else', DATE '2026-03-15'), ('older', DATE '2025-11-01')) AS x(tag, due)
     WHERE x.tag = 'A' OR x.tag = v_case.went_to;
    -- posted on its invoice date; case 49's older invoice only on 2026-01-05, after the December run
    UPDATE public.invoices SET status = 'posted', posted_by = v_admin, posted_at = (invoice_date + TIME '12:00') AT TIME ZONE 'America/Chicago'
     WHERE customer_id = v_c AND status = 'draft' AND NOT (v_case.n = 49 AND due_date = DATE '2025-11-01');
    IF v_case.prepay > 0 THEN
      v_set := NULL;
      IF v_case.n = 48 THEN
        -- the payment's own date (11-10) is earlier than the day the office typed it in
        INSERT INTO public.allocation_sets (entity_type, entity_id, customer_id, payment_date, created_by)
        VALUES ('payment', gen_random_uuid(), v_c, DATE '2025-11-10', v_admin) RETURNING id INTO v_set;
      END IF;
      INSERT INTO public.prepay_credits (customer_id, season, original_amount_cents, balance_cents, payment_method, created_by, created_at, allocation_set_id)
      VALUES (v_c, 2026, v_case.prepay, v_case.prepay, 'check', v_admin,
              (v_case.came_in + TIME '12:00') AT TIME ZONE 'America/Chicago', v_set) RETURNING id INTO v_pp;
    END IF;
    IF v_case.dec_run THEN
      r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[v_c], 'zz-fc-dec-' || v_case.n || v_suffix);
      IF (r ->> 'charges_generated')::int IS DISTINCT FROM 0 OR EXISTS (SELECT 1 FROM public.finance_charges WHERE customer_id = v_c) THEN
        RAISE EXCEPTION 'SMOKE_FAIL: case % December %, expected no charge while the prepay covers it', v_case.n, r;
      END IF;
    END IF;
    UPDATE public.invoices SET status = 'posted', posted_by = v_admin, posted_at = TIMESTAMP '2026-01-05 09:00' AT TIME ZONE 'America/Chicago'
     WHERE customer_id = v_c AND status = 'draft';
    IF v_case.went_to = 'refund' THEN
      INSERT INTO public.money_reversals (kind, customer_id, entry_date, occurred_on, amount_cents, reference, reason, performed_by)
      VALUES ('outside_refund', v_c, v_case.used_on, v_case.used_on, v_case.prepay, 'ZZ-FC-46', 'ZZ fake refund', v_admin) RETURNING id INTO v_inv;
      INSERT INTO public.money_reversal_lines (reversal_id, line_kind, prepay_credit_id, amount_cents)
      VALUES (v_inv, 'prepay_credit', v_pp, v_case.prepay);
    ELSIF v_case.prepay > 0 THEN
      SELECT id INTO v_inv FROM public.invoices
       WHERE invoice_number = 'ZZ-FC-' || v_case.n || CASE v_case.went_to WHEN 'self' THEN 'A' ELSE v_case.went_to END || '-' || v_suffix;
      PERFORM public.apply_prepay_to_invoice(v_pp, v_inv, v_case.prepay, v_admin, 'zz-fc-use-' || v_case.n || v_suffix);
      -- the app always stamps now(): set the day this fixture says it was used (rolled back)
      PERFORM set_config('app.bypass_ledger_immutability', 'true', true);
      UPDATE public.prepay_applications SET applied_at = (v_case.used_on + TIME '12:00') AT TIME ZONE 'America/Chicago' WHERE prepay_credit_id = v_pp;
      PERFORM set_config('app.bypass_ledger_immutability', '', true);
    END IF;
    IF v_case.prepay > 0 AND (SELECT balance_cents FROM public.prepay_credits WHERE id = v_pp) IS DISTINCT FROM 0::bigint THEN
      RAISE EXCEPTION 'SMOKE_SETUP: case % prepay not used up', v_case.n;
    END IF;
    SELECT * INTO p FROM public._finance_charge_preview_20261224(v_jan) x WHERE x.customer_id = v_c;
    IF p.charge_amount_cents IS DISTINCT FROM v_case.jan_cents::bigint OR p.days_overdue IS DISTINCT FROM v_case.jan_days
       OR p.overdue_balance_cents IS DISTINCT FROM (CASE WHEN v_case.n = 47 THEN 60000 ELSE 100000 END)::bigint
       OR p.base_amount_cents IS DISTINCT FROM p.overdue_balance_cents THEN
      RAISE EXCEPTION 'SMOKE_FAIL: case % January preview %, expected % days and %', v_case.n, row_to_json(p), v_case.jan_days, v_case.jan_cents;
    END IF;
    r := public._generate_finance_charges_idem_impl_20260721(v_jan, v_admin, ARRAY[v_c], 'zz-fc-jan-' || v_case.n || v_suffix);
    SELECT fc.id, fc.amount_cents, fc.period_start, i.header_notes INTO f
      FROM public.finance_charges fc JOIN public.invoices i ON i.id = fc.invoice_id WHERE fc.customer_id = v_c;
    IF f.amount_cents IS DISTINCT FROM v_case.jan_cents::bigint THEN
      RAISE EXCEPTION 'SMOKE_FAIL: case % January charge %, expected %', v_case.n, row_to_json(f), v_case.jan_cents;
    END IF;
    -- every day from 11-16 to 01-31 is now assessed once, the days the prepay covered at $0
    IF (SELECT sum(cov.days) FROM public.finance_charge_coverage cov JOIN public.invoices i ON i.id = cov.invoice_id
         WHERE cov.finance_charge_id = f.id AND i.invoice_number = 'ZZ-FC-' || v_case.n || 'A-' || v_suffix) IS DISTINCT FROM 77::bigint
       OR (SELECT count(*) FROM public.finance_charge_coverage a JOIN public.finance_charge_coverage nxt
             ON nxt.finance_charge_id = a.finance_charge_id AND nxt.invoice_id = a.invoice_id AND nxt.counted_from > a.counted_from
            AND nxt.counted_from <= a.charged_through WHERE a.finance_charge_id = f.id) <> 0 THEN
      RAISE EXCEPTION 'SMOKE_FAIL: case % coverage is not 77 days, each once', v_case.n;
    END IF;
    IF v_case.n = 40 AND (f.period_start IS DISTINCT FROM DATE '2026-01-01'
         OR f.header_notes IS DISTINCT FROM 'Finance charge: 8% APR on $1,000.00 overdue, 31 days') THEN
      RAISE EXCEPTION 'SMOKE_FAIL: case 40 text %', row_to_json(f);
    END IF;
    IF v_case.n = 42 AND (f.header_notes IS DISTINCT FROM 'Finance charge: 8% APR on 1 overdue invoice' || chr(10)
           || 'ZZ-FC-42A-' || v_suffix || ': $600.00, 46 days; $1,000.00, 31 days'
         OR (SELECT string_agg(cov.net_cents || 'x' || cov.days, ' ' ORDER BY cov.counted_from)
               FROM public.finance_charge_coverage cov WHERE cov.finance_charge_id = f.id) IS DISTINCT FROM '60000x46 100000x31') THEN
      RAISE EXCEPTION 'SMOKE_FAIL: case 42 text or coverage %', row_to_json(f);
    END IF;
    -- the run after it charges February only
    IF v_case.n IN (42, 43) THEN
      SELECT * INTO p FROM public._finance_charge_preview_20261224(DATE '2026-02-28') x WHERE x.customer_id = v_c;
      IF p.charge_amount_cents IS DISTINCT FROM 614::bigint OR p.days_overdue IS DISTINCT FROM 28 THEN
        RAISE EXCEPTION 'SMOKE_FAIL: case % February preview %, expected 28 days and 614', v_case.n, row_to_json(p);
      END IF;
    END IF;
  END LOOP;

  -- Case 9 -----------------------------------------------------------------------------------------------------------
  r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c1], 'zz-fc-9-' || v_suffix);
  IF (r ->> 'charges_generated')::int IS DISTINCT FROM 0 OR (r ->> 'already_charged')::int IS DISTINCT FROM 1 OR (r ->> 'skipped_already_charged')::int IS DISTINCT FROM 1
     OR (SELECT count(*) FROM public.finance_charges WHERE customer_id = c1) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 9 same-month re-run %', r;
  END IF;
  IF EXISTS (SELECT 1 FROM public._finance_charge_preview_20261224(v_dec) x WHERE x.customer_id = c1) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 9 preview offers an already charged month';
  END IF;
  -- An earlier date in the same month after the 12-31 charge: nothing is left to count, and it still reports the
  -- customer as already charged (Sol r1 MED 9).
  r := public._generate_finance_charges_idem_impl_20260721(DATE '2025-12-20', v_admin, ARRAY[c1], 'zz-fc-9e-' || v_suffix);
  IF (r ->> 'charges_generated')::int IS DISTINCT FROM 0 OR (r ->> 'already_charged')::int IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 9 earlier same-month request %, expected already_charged 1', r;
  END IF;

  -- Case 10 ----------------------------------------------------------------------------------------------------------
  -- through the public functions (today), the way the screen calls them
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  BEGIN
    PERFORM count(*) FROM public.preview_finance_charges(v_today);
    RAISE EXCEPTION 'SMOKE_FAIL: case 10 a sales rep previewed finance charges';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    -- only the admin gate itself counts as the refusal; any other error fails the chain
    IF SQLSTATE IS DISTINCT FROM 'P0001' OR SQLERRM IS DISTINCT FROM 'Permission denied: requires admin role' THEN RAISE; END IF;
  END;
  BEGIN
    -- yesterday and no total: the role is refused first (Sol r3 polish B6)
    r := public.generate_finance_charges(v_today - 1, v_rep, ARRAY[c12], 'zz-fc-10r-' || v_suffix);
    RAISE EXCEPTION 'SMOKE_FAIL: case 10 a sales rep ran finance charges';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF SQLSTATE IS DISTINCT FROM 'P0001' OR SQLERRM IS DISTINCT FROM 'INSUFFICIENT_ROLE' THEN RAISE; END IF;
  END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_office, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_office::text, true);
  IF NOT public.is_office() THEN RAISE EXCEPTION 'SMOKE_SETUP: the office user is not office'; END IF;
  BEGIN
    PERFORM count(*) FROM public.preview_finance_charges(v_today);
    RAISE EXCEPTION 'SMOKE_FAIL: case 10 Billing Office previewed finance charges';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    -- only the admin gate itself counts as the refusal; any other error fails the chain
    IF SQLSTATE IS DISTINCT FROM 'P0001' OR SQLERRM IS DISTINCT FROM 'Permission denied: requires admin role' THEN RAISE; END IF;
  END;
  BEGIN
    -- yesterday and no total: the role is refused first (Sol r3 polish B6)
    r := public.generate_finance_charges(v_today - 1, v_office, ARRAY[c12], 'zz-fc-10o-' || v_suffix);
    RAISE EXCEPTION 'SMOKE_FAIL: case 10 Billing Office ran finance charges';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF SQLSTATE IS DISTINCT FROM 'P0001' OR SQLERRM IS DISTINCT FROM 'INSUFFICIENT_ROLE' THEN RAISE; END IF;
  END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  -- Case 9, closed month: December 2025 closed (rolled back). A month closes only with no unposted invoice in it, so
  -- the December charges are posted first, as the office would.
  UPDATE public.invoices SET status = 'posted', posted_by = v_admin, posted_at = now()
   WHERE status = 'unposted' AND invoice_date BETWEEN DATE '2025-12-01' AND v_dec
     AND id IN (SELECT fc.invoice_id FROM public.finance_charges fc);
  UPDATE public.accounting_periods SET status = 'closed', closed_by = v_admin, closed_at = now()
   WHERE period_start = DATE '2025-12-01';
  IF NOT FOUND THEN
    INSERT INTO public.accounting_periods (period_start, period_end, status, closed_by, closed_at, notes)
    VALUES (DATE '2025-12-01', v_dec, 'closed', v_admin, now(), '[E2E] rollback-only finance charge fixture');
  END IF;
  SELECT fc.invoice_id INTO v_fin FROM public.finance_charges fc WHERE fc.customer_id = c1;
  BEGIN
    PERFORM public.void_invoice(v_fin, 'ZZ fake void in a closed month', 'zz-fc-9v-' || v_suffix);
    RAISE EXCEPTION 'SMOKE_FAIL: case 9 a charge in a closed month was voided';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    v_err := SQLERRM;
  END;
  IF v_err NOT LIKE 'Date % falls in closed accounting period (% to %)'
     OR (SELECT status FROM public.invoices WHERE id = v_fin) IN ('voided', 'cancelled') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: case 9 the closed-month charge is void (%)', v_err;
  END IF;
  BEGIN
    PERFORM count(*) FROM public._finance_charge_preview_20261224(v_dec);
    RAISE EXCEPTION 'SMOKE_FAIL: case 9 preview accepted a closed month';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF SQLERRM NOT LIKE 'Date % falls in closed accounting period (% to %)' THEN RAISE EXCEPTION 'SMOKE_FAIL: case 9 preview refusal %', SQLERRM; END IF;
  END;
  BEGIN
    r := public._generate_finance_charges_idem_impl_20260721(v_dec, v_admin, ARRAY[c12], 'zz-fc-9c-' || v_suffix);
    RAISE EXCEPTION 'SMOKE_FAIL: case 9 a run accepted a closed month';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF SQLERRM NOT LIKE 'Date % falls in closed accounting period (% to %)' THEN RAISE EXCEPTION 'SMOKE_FAIL: case 9 run refusal %', SQLERRM; END IF;
  END;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
