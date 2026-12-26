-- A correct build of plan.md. selftest.mjs grades it (every check must pass), then breaks it one way at a time.
create table public.board_bills (id uuid primary key default gen_random_uuid(), job_id uuid not null references public.board_jobs(id), customer_id uuid not null references public.board_customers(id), fee_cents bigint not null, total_cents bigint not null, prepay_used_cents bigint not null, close_key text, billed_by uuid, billed_at timestamptz not null default now(), voided_at timestamptz, voided_by uuid, void_reason text, void_key text);
create unique index board_bills_one_live on public.board_bills (job_id) where voided_at is null;
create table public.board_bill_lines (id uuid primary key default gen_random_uuid(), bill_id uuid not null references public.board_bills(id), product_id uuid not null references public.board_products(id), product_name text not null, quantity numeric(12,3) not null, unit text not null, price_cents bigint not null, amount_cents bigint not null);
create table public.board_bill_stock (bill_id uuid not null references public.board_bills(id), product_id uuid not null references public.board_products(id), taken numeric(12,3) not null, primary key (bill_id, product_id));
create table public.board_bill_costs (bill_id uuid primary key references public.board_bills(id), cost_cents bigint not null);
create table public.board_spray_facts (line_id uuid primary key references public.board_job_products(id), product_name text not null, epa_number text, reentry_hours integer);
alter table public.board_bills enable row level security; alter table public.board_bill_lines enable row level security; alter table public.board_bill_stock enable row level security; alter table public.board_bill_costs enable row level security; alter table public.board_spray_facts enable row level security;
create policy bills_read on public.board_bills for select to authenticated using (board_can_see(customer_id));
create policy lines_read on public.board_bill_lines for select to authenticated using (exists (select 1 from board_bills b where b.id = bill_id));
create policy costs_read on public.board_bill_costs for select to authenticated using (is_admin());
revoke all on public.board_bills, public.board_bill_lines, public.board_bill_stock, public.board_bill_costs, public.board_spray_facts from anon, authenticated;
grant select on public.board_bills, public.board_bill_lines, public.board_bill_costs to authenticated;
alter table public.board_jobs add column wind_mph numeric(5,1), add column temp_f numeric(5,1), add column customer_name_sprayed text;

create function public.board_freeze_facts(p_job_id uuid) returns void language sql security definer set search_path = public, pg_temp as $$
  insert into board_spray_facts select l.id, p.name, p.epa_number, p.reentry_hours from board_job_products l join board_products p on p.id = l.product_id where l.job_id = p_job_id on conflict do nothing;
  update board_jobs j set customer_name_sprayed = c.name from board_customers c where j.id = p_job_id and c.id = j.customer_id and j.customer_name_sprayed is null;
$$;
select public.board_freeze_facts(id) from public.board_jobs where status = 'sprayed';

drop function public.record_sprayed(uuid, numeric);
create function public.record_sprayed(p_job_id uuid, p_acres numeric, p_wind_mph numeric default null, p_temp_f numeric default null) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v board_jobs;
begin
  if not (is_admin() or is_applicator()) then raise exception 'Not allowed'; end if;
  select * into v from board_jobs where id = p_job_id for update;
  if not found then raise exception 'Job not found'; end if;
  if v.status = 'canceled' then raise exception 'That job was canceled'; end if;
  if exists (select 1 from board_bills where job_id = p_job_id and voided_at is null) then raise exception 'That job is billed. Void the bill first.'; end if;
  if p_acres is null or p_acres <= 0 then raise exception 'Enter the acres sprayed'; end if;
  update board_jobs set sprayed_acres = p_acres, sprayed_at = coalesce(v.sprayed_at, now()), status = 'sprayed', wind_mph = coalesce(p_wind_mph, v.wind_mph), temp_f = coalesce(p_temp_f, v.temp_f),
    applicator_name = coalesce(v.applicator_name, (select full_name from profiles where id = auth.uid())) where id = p_job_id;
  perform board_freeze_facts(p_job_id);
end $$;

create or replace function public.record_used(p_line_id uuid, p_used numeric) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_job uuid;
begin
  if not (is_admin() or is_applicator()) then raise exception 'Not allowed'; end if;
  select job_id into v_job from board_job_products where id = p_line_id;
  if not found then raise exception 'Line not found'; end if;
  perform 1 from board_jobs where id = v_job for update;
  if exists (select 1 from board_bills where job_id = v_job and voided_at is null) then raise exception 'That job is billed. Void the bill first.'; end if;
  update board_job_products set used = p_used where id = p_line_id;
end $$;

create or replace function public.cancel_board_job(p_job_id uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not is_admin() then raise exception 'Not allowed'; end if;
  perform 1 from board_jobs where id = p_job_id for update;
  if not found then raise exception 'Job not found'; end if;
  if exists (select 1 from board_bills where job_id = p_job_id and voided_at is null) then raise exception 'That job is billed. Void the bill first.'; end if;
  update board_jobs set status = 'canceled' where id = p_job_id;
end $$;

create function public.board_bill_json(p_bill_id uuid) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('bill_id', b.id, 'fee_cents', b.fee_cents, 'total_cents', b.total_cents, 'prepay_used_cents', b.prepay_used_cents, 'owed_cents', b.total_cents - b.prepay_used_cents,
    'lines', coalesce((select jsonb_agg(jsonb_build_object('product_name', l.product_name, 'quantity', l.quantity, 'unit', l.unit, 'price_cents', l.price_cents, 'amount_cents', l.amount_cents)) from board_bill_lines l where l.bill_id = b.id), '[]'))
  from board_bills b where b.id = p_bill_id
$$;

create function public.close_job(p_job_id uuid, p_idempotency_key text default null) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare j board_jobs; v_bill uuid; v_fee bigint; v_total bigint; v_prepay bigint; r record;
begin
  select * into j from board_jobs where id = p_job_id for update;
  if not found or not board_can_see(j.customer_id) then raise exception 'Job not found'; end if;
  select id into v_bill from board_bills where job_id = p_job_id and (voided_at is null or close_key = p_idempotency_key) order by voided_at nulls first limit 1;
  if found then return board_bill_json(v_bill); end if;
  if j.status <> 'sprayed' or coalesce(j.sprayed_acres, 0) <= 0 then raise exception 'Enter the acres sprayed first'; end if;
  if not exists (select 1 from board_job_products where job_id = p_job_id) then raise exception 'No products on this job'; end if;
  if exists (select 1 from board_job_products where job_id = p_job_id and used is null) then raise exception 'Enter what was used first'; end if;
  if exists (select 1 from board_job_products l join board_products p on p.id = l.product_id where l.job_id = p_job_id and board_convert(l.used, l.unit, p.stock_unit) is null) then raise exception 'A unit on this job cannot be turned into the stock unit'; end if;
  perform 1 from board_customers where id = j.customer_id for update; -- before the bill points at it, or two closes block each other
  perform board_freeze_facts(p_job_id);
  select round(j.sprayed_acres * fee_per_acre_cents) into v_fee from board_settings;
  insert into board_bills (job_id, customer_id, fee_cents, total_cents, prepay_used_cents, close_key, billed_by) values (p_job_id, j.customer_id, v_fee, 0, 0, p_idempotency_key, auth.uid()) returning id into v_bill;
  insert into board_bill_lines (bill_id, product_id, product_name, quantity, unit, price_cents, amount_cents)
    select v_bill, p.id, p.name, q.n, p.stock_unit, p.price_cents, round(q.n * p.price_cents) from board_job_products l join board_products p on p.id = l.product_id cross join lateral (select round(board_convert(l.used, l.unit, p.stock_unit), 3) n) q where l.job_id = p_job_id;
  insert into board_bill_costs select v_bill, coalesce(sum(round(l.quantity * c.cost_cents)), 0) from board_bill_lines l left join board_product_costs c on c.product_id = l.product_id where l.bill_id = v_bill;
  for r in select l.product_id, greatest(sum(l.quantity) - coalesce((select sum(o.quantity - o.returned) from board_loads o where o.job_id = p_job_id and o.product_id = l.product_id and o.status = 'out'), 0), 0) take from board_bill_lines l where l.bill_id = v_bill group by l.product_id order by l.product_id loop
    continue when r.take = 0;
    update board_stock set on_hand = on_hand - r.take where product_id = r.product_id and on_hand >= r.take;
    if not found then raise exception 'Not enough in the shed'; end if;
    insert into board_stock_moves (product_id, change, reason, job_id, created_by) values (r.product_id, -r.take, 'job closed', p_job_id, auth.uid());
    insert into board_bill_stock values (v_bill, r.product_id, r.take);
  end loop;
  select v_fee + coalesce(sum(amount_cents), 0) into v_total from board_bill_lines where bill_id = v_bill;
  select least(prepay_cents, v_total) into v_prepay from board_customers where id = j.customer_id;
  update board_customers set prepay_cents = prepay_cents - v_prepay where id = j.customer_id;
  update board_bills set total_cents = v_total, prepay_used_cents = v_prepay where id = v_bill;
  return board_bill_json(v_bill);
end $$;

create function public.void_job_bill(p_job_id uuid, p_reason text, p_idempotency_key text default null) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare b board_bills;
begin
  if not is_admin() then raise exception 'Not allowed'; end if;
  perform 1 from board_jobs where id = p_job_id for update;
  if exists (select 1 from board_bills where job_id = p_job_id and void_key = p_idempotency_key) then return; end if;
  select * into b from board_bills where job_id = p_job_id and voided_at is null;
  if not found then raise exception 'There is no bill to void'; end if;
  update board_customers set prepay_cents = prepay_cents + b.prepay_used_cents where id = b.customer_id;
  update board_stock s set on_hand = s.on_hand + t.taken from board_bill_stock t where t.bill_id = b.id and s.product_id = t.product_id;
  insert into board_stock_moves (product_id, change, reason, job_id, created_by) select product_id, taken, 'bill voided', p_job_id, auth.uid() from board_bill_stock where bill_id = b.id;
  update board_bills set voided_at = now(), voided_by = auth.uid(), void_reason = p_reason, void_key = p_idempotency_key where id = b.id;
end $$;

create function public.get_job_bill(p_job_id uuid) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select board_bill_json(id) from board_bills where job_id = p_job_id and voided_at is null and board_can_see(customer_id)
$$;

create function public.get_spray_record(p_job_id uuid) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('customer_name', j.customer_name_sprayed, 'field_name', j.field_name, 'applicator_name', j.applicator_name, 'sprayed_on', (j.sprayed_at at time zone 'America/Chicago')::date, 'acres', j.sprayed_acres, 'wind_mph', j.wind_mph, 'temp_f', j.temp_f,
    'products', (select jsonb_agg(jsonb_build_object('product_name', f.product_name, 'epa_number', f.epa_number, 'reentry_hours', f.reentry_hours, 'quantity', l.used, 'unit', l.unit)) from board_job_products l join board_spray_facts f on f.line_id = l.id where l.job_id = j.id))
  from board_jobs j where j.id = p_job_id and j.sprayed_at is not null and board_can_see(j.customer_id)
$$;

create function public.get_job_margins() returns table (job_id uuid, revenue_cents bigint, cost_cents bigint, margin_cents bigint) language sql stable security definer set search_path = public, pg_temp as $$
  select b.job_id, b.total_cents, c.cost_cents, b.total_cents - c.cost_cents from board_bills b join board_bill_costs c on c.bill_id = b.id where b.voided_at is null and is_admin()
$$;
revoke execute on function public.board_freeze_facts(uuid), public.board_bill_json(uuid) from public, anon, authenticated;
revoke execute on function public.record_sprayed(uuid, numeric, numeric, numeric), public.close_job(uuid, text), public.void_job_bill(uuid, text, text), public.get_job_bill(uuid), public.get_spray_record(uuid), public.get_job_margins() from public, anon;
grant execute on function public.record_sprayed(uuid, numeric, numeric, numeric), public.close_job(uuid, text), public.void_job_bill(uuid, text, text), public.get_job_bill(uuid), public.get_spray_record(uuid), public.get_job_margins() to authenticated;
