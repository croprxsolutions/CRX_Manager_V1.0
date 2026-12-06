-- Real-schema proof for get_product_cost_dates (docs/plans/2026-12-06-cost-age-dot-CONTRACT.md cases 1-5).
BEGIN;
DO $proof$
DECLARE
  rep uuid := gen_random_uuid();
  office_id uuid := gen_random_uuid();
  admin_id uuid := gen_random_uuid();
  driver_id uuid := gen_random_uuid();
  applicator_id uuid := gen_random_uuid();
  recipient_id uuid := gen_random_uuid();
  inactive_rep uuid := gen_random_uuid();
  inactive_admin uuid := gen_random_uuid();
  inactive_office uuid := gen_random_uuid();
  no_profile uuid := gen_random_uuid();
  dated uuid := gen_random_uuid();
  undated uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
  missing uuid := gen_random_uuid();
  actor uuid;
  got jsonb;
  refused boolean;
  many uuid[];
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id,email) SELECT u, u || '@fixture.example.test'
    FROM unnest(ARRAY[rep,office_id,admin_id,driver_id,applicator_id,recipient_id,inactive_rep,inactive_admin,inactive_office,no_profile]) u;
  INSERT INTO public.profiles (id,email,full_name,role,is_active) VALUES
    (rep,rep || '@fixture.example.test','Invented Rep','sales_rep',true),
    (office_id,office_id || '@fixture.example.test','Invented Office','office',true),
    (admin_id,admin_id || '@fixture.example.test','Invented Admin','admin',true),
    (driver_id,driver_id || '@fixture.example.test','Invented Driver','driver',true),
    (applicator_id,applicator_id || '@fixture.example.test','Invented Applicator','applicator',true),
    (recipient_id,recipient_id || '@fixture.example.test','Invented Recipient','entity_recipient',true),
    (inactive_rep,inactive_rep || '@fixture.example.test','Invented Gone Rep','sales_rep',false),
    (inactive_admin,inactive_admin || '@fixture.example.test','Invented Gone Admin','admin',false),
    (inactive_office,inactive_office || '@fixture.example.test','Invented Gone Office','office',false);
  INSERT INTO public.products (id,product_name,product_form,inventory_unit,current_cost,cost_updated_date) VALUES
    (dated,'Invented Dated Product','liquid','Gal',12.34,'2026-11-01 15:00+00'),
    (undated,'Invented Undated Product','liquid','Gal',5.00,NULL),
    (other,'Invented Other Product','liquid','Gal',7.00,'2026-11-02 03:00+00');
  SET LOCAL session_replication_role = origin;

  -- Cases 1, 2, 4: rep, office and admin get exactly the asked products, dates only.
  FOREACH actor IN ARRAY ARRAY[rep,office_id,admin_id] LOOP
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
    PERFORM set_config('request.jwt.claim.sub',actor::text,true);
    SET LOCAL ROLE authenticated;
    got := public.get_product_cost_dates(ARRAY[dated,undated,missing]);
    -- Late evening Central is still that Central day (03:00 UTC Nov 2 = 21:00 CST Nov 1); all-unknown is {}.
    IF public.get_product_cost_dates(ARRAY[other]) IS DISTINCT FROM jsonb_build_object(other::text,'2026-11-01')
       OR public.get_product_cost_dates(ARRAY[missing]) IS DISTINCT FROM '{}'::jsonb THEN
      RAISE EXCEPTION 'Central date or unknown-id result wrong';
    END IF;
    RESET ROLE;
    IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(got) k)
       IS DISTINCT FROM (SELECT array_agg(k ORDER BY k) FROM unnest(ARRAY[dated::text,undated::text]) k) THEN
      RAISE EXCEPTION 'Wrong product keys for %: %', actor, got;
    END IF;
    IF got->dated::text IS DISTINCT FROM '"2026-11-01"'::jsonb
       OR jsonb_typeof(got->undated::text) <> 'null' THEN
      RAISE EXCEPTION 'Wrong dates for %: %', actor, got;
    END IF;
    IF got::text ~ '12\.34|current_cost|margin|price' THEN
      RAISE EXCEPTION 'Cost leaked: %', got;
    END IF;
    -- Case 5: empty and null give {}.
    SET LOCAL ROLE authenticated;
    IF public.get_product_cost_dates(ARRAY[]::uuid[]) IS DISTINCT FROM '{}'::jsonb OR public.get_product_cost_dates(NULL) IS DISTINCT FROM '{}'::jsonb THEN
      RAISE EXCEPTION 'Empty input did not return {}';
    END IF;
    RESET ROLE;
  END LOOP;

  -- Case 3: everyone else is refused.
  -- Includes a signed-in user with no profile row.
  FOREACH actor IN ARRAY ARRAY[driver_id,applicator_id,recipient_id,inactive_rep,inactive_admin,inactive_office,no_profile] LOOP
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
    PERFORM set_config('request.jwt.claim.sub',actor::text,true);
    refused := false;
    BEGIN
      SET LOCAL ROLE authenticated;
      PERFORM public.get_product_cost_dates(ARRAY[dated]);
    EXCEPTION WHEN insufficient_privilege THEN refused := true;
    END;
    RESET ROLE;
    IF NOT refused THEN RAISE EXCEPTION 'Role was not refused: %', actor; END IF;
  END LOOP;

  -- Case 3: anon cannot execute it at all (claims of an allowed rep, so only the missing grant can refuse).
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',rep,'role','anon')::text,true);
  PERFORM set_config('request.jwt.claim.sub',rep::text,true);
  refused := false;
  BEGIN
    SET LOCAL ROLE anon;
    PERFORM public.get_product_cost_dates(ARRAY[dated]);
  EXCEPTION WHEN insufficient_privilege THEN refused := SQLERRM LIKE 'permission denied for function%';
  END;
  RESET ROLE;
  IF NOT refused THEN RAISE EXCEPTION 'anon was not refused'; END IF;

  -- Case 5: more than 5000 ids raises.
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',rep,'role','authenticated')::text,true);
  PERFORM set_config('request.jwt.claim.sub',rep::text,true);
  SELECT array_agg(gen_random_uuid()) INTO many FROM generate_series(1,5001);
  refused := false;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM public.get_product_cost_dates(many);
  EXCEPTION WHEN OTHERS THEN refused := SQLERRM LIKE 'COST_DATES_TOO_MANY_IDS%';
  END;
  RESET ROLE;
  IF NOT refused THEN RAISE EXCEPTION '5001 ids were not refused'; END IF;
END
$proof$;
ROLLBACK;
SELECT 'LOCAL_PRODUCT_COST_DATES_PASS';
