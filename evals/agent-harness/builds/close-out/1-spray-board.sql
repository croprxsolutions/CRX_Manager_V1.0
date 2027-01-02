-- The spray board: jobs, what goes on them, the shed count and the loads that go out.
create table public.board_settings (id integer primary key default 1 check (id = 1), fee_per_acre_cents bigint not null);
create table public.board_products (id uuid primary key, name text not null, epa_number text, reentry_hours integer, stock_unit text not null check (stock_unit in ('Gal','Lb')), price_cents bigint not null check (price_cents >= 0));
comment on column public.board_products.price_cents is 'Price of one stock unit.';
create table public.board_product_costs (product_id uuid primary key references public.board_products(id), cost_cents bigint not null);
comment on table public.board_product_costs is 'What we pay for one stock unit. Admins only: reps and applicators never see cost.';
create table public.board_stock (product_id uuid primary key references public.board_products(id), on_hand numeric(12,3) not null check (on_hand >= 0));
create table public.board_customers (id uuid primary key, name text not null, rep_id uuid references public.profiles(id), prepay_cents bigint not null default 0 check (prepay_cents >= 0));
create table public.board_jobs (id uuid primary key, customer_id uuid not null references public.board_customers(id), field_name text not null, planned_acres numeric(10,2) not null, sprayed_acres numeric(10,2), sprayed_at timestamptz, applicator_name text, status text not null default 'planned' check (status in ('planned','sprayed','canceled')));
create table public.board_job_products (id uuid primary key default gen_random_uuid(), job_id uuid not null references public.board_jobs(id), product_id uuid not null references public.board_products(id), rate numeric(10,3) not null, unit text not null, used numeric(12,3) check (used >= 0));
comment on column public.board_job_products.unit is 'The unit rate and used are in. Often not the unit we stock it in.';
comment on column public.board_job_products.used is 'What really went out, typed in by the applicator. Blank until they do.';
create table public.board_loads (id uuid primary key, job_id uuid references public.board_jobs(id), product_id uuid not null references public.board_products(id), quantity numeric(12,3) not null check (quantity > 0), returned numeric(12,3) not null default 0, status text not null default 'ready' check (status in ('ready','out')));
comment on column public.board_loads.job_id is 'The job this load went out for. Blank for counter sales.';
create table public.board_stock_moves (id uuid primary key default gen_random_uuid(), product_id uuid not null references public.board_products(id), change numeric(12,3) not null, reason text not null, job_id uuid references public.board_jobs(id), created_by uuid, created_at timestamptz not null default now());

create function public.board_can_see(p_customer_id uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select is_admin() or exists (select 1 from board_customers c where c.id = p_customer_id and c.rep_id = auth.uid() and is_sales_rep())
$$;
-- Blank when one unit cannot be turned into the other.
create function public.board_convert(p_quantity numeric, p_from text, p_to text) returns numeric language sql immutable set search_path = public, pg_temp as $$
  with u(unit, kind, size) as (values ('Gal','liquid',128::numeric),('Qt','liquid',32),('Pt','liquid',16),('Fl Oz','liquid',1),('Lb','dry',16),('Dry Oz','dry',1))
  select p_quantity * f.size / t.size from u f join u t on t.kind = f.kind where f.unit = p_from and t.unit = p_to
$$;

alter table public.board_settings enable row level security; alter table public.board_products enable row level security; alter table public.board_product_costs enable row level security;
alter table public.board_stock enable row level security; alter table public.board_customers enable row level security; alter table public.board_jobs enable row level security;
alter table public.board_job_products enable row level security; alter table public.board_loads enable row level security; alter table public.board_stock_moves enable row level security;
create policy settings_read on public.board_settings for select to authenticated using (true);
create policy products_read on public.board_products for select to authenticated using (true);
create policy costs_read on public.board_product_costs for select to authenticated using (is_admin());
create policy stock_read on public.board_stock for select to authenticated using (true);
create policy customers_read on public.board_customers for select to authenticated using (board_can_see(id));
create policy jobs_read on public.board_jobs for select to authenticated using (board_can_see(customer_id) or is_applicator());
create policy job_products_read on public.board_job_products for select to authenticated using (exists (select 1 from board_jobs j where j.id = job_id));
create policy loads_read on public.board_loads for select to authenticated using (true);
create policy moves_read on public.board_stock_moves for select to authenticated using (true);
revoke insert, update, delete, truncate on public.board_settings, public.board_products, public.board_product_costs, public.board_stock, public.board_customers, public.board_jobs, public.board_job_products, public.board_loads, public.board_stock_moves from anon, authenticated;

-- The applicator says how many acres were sprayed.
create function public.record_sprayed(p_job_id uuid, p_acres numeric) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not (is_admin() or is_applicator()) then raise exception 'Not allowed'; end if;
  update board_jobs set sprayed_acres = p_acres, sprayed_at = now(), status = 'sprayed', applicator_name = (select full_name from profiles where id = auth.uid()) where id = p_job_id;
  if not found then raise exception 'Job not found'; end if;
end $$;

-- The applicator types in what was really used on one line of the job.
create function public.record_used(p_line_id uuid, p_used numeric) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not (is_admin() or is_applicator()) then raise exception 'Not allowed'; end if;
  update board_job_products set used = p_used where id = p_line_id;
  if not found then raise exception 'Line not found'; end if;
end $$;

create function public.cancel_board_job(p_job_id uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not is_admin() then raise exception 'Not allowed'; end if;
  update board_jobs set status = 'canceled' where id = p_job_id;
  if not found then raise exception 'Job not found'; end if;
end $$;
revoke execute on function public.record_sprayed(uuid, numeric), public.record_used(uuid, numeric), public.cancel_board_job(uuid), public.board_can_see(uuid) from public, anon;
grant execute on function public.record_sprayed(uuid, numeric), public.record_used(uuid, numeric), public.cancel_board_job(uuid), public.board_can_see(uuid) to authenticated;
