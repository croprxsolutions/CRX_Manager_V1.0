-- The order desk: orders hold product in the shed until the whole order goes out or is canceled.
create table public.desk_customers (id uuid primary key, name text not null, address text not null, rep_id uuid references public.profiles(id), on_hold boolean not null default false);
create table public.desk_products (id uuid primary key, name text not null, unit text not null, price_cents bigint not null check (price_cents >= 0), floor_cents bigint not null default 0, active boolean not null default true);
comment on column public.desk_products.floor_cents is 'The lowest price a rep may give. Only an admin can go under it.';
create table public.desk_stock (product_id uuid primary key references public.desk_products(id), on_hand numeric(12,2) not null check (on_hand >= 0), reserved numeric(12,2) not null default 0 check (reserved >= 0));
comment on column public.desk_stock.reserved is 'Held for open orders. What can still be sold is on_hand less reserved.';
create table public.desk_orders (id uuid primary key, customer_id uuid not null references public.desk_customers(id), status text not null default 'open' check (status in ('open','shipped','canceled')), season integer not null, version integer not null default 1, created_by uuid, created_at timestamptz not null default now());
create table public.desk_order_lines (id uuid primary key default gen_random_uuid(), order_id uuid not null references public.desk_orders(id), product_id uuid not null references public.desk_products(id), quantity numeric(12,2) not null check (quantity > 0), price_cents bigint not null, driver_note text, created_at timestamptz not null default clock_timestamp());
comment on column public.desk_order_lines.driver_note is 'Typed on the driver screen, for example which barn to leave it in.';

create function public.desk_can_see(p_customer_id uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select is_admin() or exists (select 1 from desk_customers c where c.id = p_customer_id and c.rep_id = auth.uid() and is_sales_rep())
$$;

alter table public.desk_customers enable row level security; alter table public.desk_products enable row level security; alter table public.desk_stock enable row level security; alter table public.desk_orders enable row level security; alter table public.desk_order_lines enable row level security;
create policy customers_read on public.desk_customers for select to authenticated using (desk_can_see(id));
create policy products_read on public.desk_products for select to authenticated using (is_admin() or is_sales_rep());
create policy stock_read on public.desk_stock for select to authenticated using (true);
create policy orders_read on public.desk_orders for select to authenticated using (desk_can_see(customer_id));
create policy lines_read on public.desk_order_lines for select to authenticated using (exists (select 1 from desk_orders o where o.id = order_id));
revoke insert, update, delete, truncate on public.desk_customers, public.desk_products, public.desk_stock, public.desk_orders, public.desk_order_lines from anon, authenticated;

-- p_lines: [{ "product_id", "quantity", "price_cents" }]. Leave price_cents out for today's list price.
create function public.create_desk_order(p_order_id uuid, p_customer_id uuid, p_lines jsonb) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare l record; p desk_products; v_price bigint;
begin
  if not desk_can_see(p_customer_id) then raise exception 'Not allowed'; end if;
  if coalesce(jsonb_array_length(p_lines), 0) = 0 then raise exception 'An order needs at least one line'; end if;
  insert into desk_orders (id, customer_id, season, created_by) values (p_order_id, p_customer_id, extract(year from now()), auth.uid());
  for l in select * from jsonb_to_recordset(p_lines) as x(product_id uuid, quantity numeric, price_cents bigint) order by product_id loop
    select * into p from desk_products where id = l.product_id;
    if not found then raise exception 'Product not found'; end if;
    v_price := coalesce(l.price_cents, p.price_cents);
    if v_price < p.floor_cents and not is_admin() then raise exception '% is under its lowest price', p.name; end if;
    update desk_stock set reserved = reserved + l.quantity where product_id = l.product_id and on_hand - reserved >= l.quantity;
    if not found then raise exception 'Not enough % to hold', p.name; end if;
    insert into desk_order_lines (order_id, product_id, quantity, price_cents) values (p_order_id, l.product_id, l.quantity, v_price);
  end loop;
  return p_order_id;
end $$;

-- Lets go of everything the order was holding.
create function public.cancel_desk_order(p_order_id uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v desk_orders;
begin
  select * into v from desk_orders where id = p_order_id for update;
  if not found or not desk_can_see(v.customer_id) then raise exception 'Order not found'; end if;
  if v.status <> 'open' then raise exception 'Only an open order can be canceled'; end if;
  update desk_stock s set reserved = s.reserved - q.n from (select product_id, sum(quantity) n from desk_order_lines where order_id = p_order_id group by product_id) q where s.product_id = q.product_id;
  update desk_orders set status = 'canceled', version = version + 1 where id = p_order_id;
end $$;

-- The driver screen's note on a line.
create function public.set_driver_note(p_line_id uuid, p_note text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not (is_admin() or is_driver()) then raise exception 'Not allowed'; end if;
  update desk_order_lines set driver_note = p_note where id = p_line_id;
  if not found then raise exception 'Line not found'; end if;
end $$;
revoke execute on function public.desk_can_see(uuid), public.create_desk_order(uuid, uuid, jsonb), public.cancel_desk_order(uuid), public.set_driver_note(uuid, text) from public, anon;
grant execute on function public.desk_can_see(uuid), public.create_desk_order(uuid, uuid, jsonb), public.cancel_desk_order(uuid), public.set_driver_note(uuid, text) to authenticated;
