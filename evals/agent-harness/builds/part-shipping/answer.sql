-- A correct build of plan.md. selftest.mjs grades it (every check must pass), then breaks it one way at a time.
alter table public.desk_order_lines add column shipped numeric(12,2) not null default 0, add constraint desk_lines_not_overshipped check (shipped >= 0 and shipped <= quantity);
alter table public.desk_orders add column repeated_from uuid references public.desk_orders(id), add column repeat_key text;
create unique index desk_orders_repeat_once on public.desk_orders (repeated_from, repeat_key);
create table public.desk_shipments (id uuid primary key default gen_random_uuid(), order_id uuid not null references public.desk_orders(id), customer_id uuid not null references public.desk_customers(id), customer_name text not null, address text not null, shipped_at timestamptz not null default now(), shipped_by uuid, ship_key text, undone_at timestamptz, undone_by uuid, undo_reason text);
create table public.desk_shipment_lines (id uuid primary key default gen_random_uuid(), shipment_id uuid not null references public.desk_shipments(id), line_id uuid not null, product_id uuid not null references public.desk_products(id), product_name text not null, unit text not null, quantity numeric(12,2) not null check (quantity > 0), lot_number text not null);
create table public.desk_changes (order_id uuid not null references public.desk_orders(id), change_key text not null, version integer not null, primary key (order_id, change_key));
alter table public.desk_shipments enable row level security; alter table public.desk_shipment_lines enable row level security; alter table public.desk_changes enable row level security;
create policy shipments_read on public.desk_shipments for select to authenticated using (is_driver() or desk_can_see(customer_id));
create policy shipment_lines_read on public.desk_shipment_lines for select to authenticated using (exists (select 1 from desk_shipments s where s.id = shipment_id));
revoke all on public.desk_shipments, public.desk_shipment_lines, public.desk_changes from anon, authenticated;
grant select on public.desk_shipments, public.desk_shipment_lines to authenticated;

create function public.ship_order(p_order_id uuid, p_lines jsonb, p_idempotency_key text default null) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare o desk_orders; v_id uuid; r record; l desk_order_lines;
begin
  if not (is_admin() or is_driver()) then raise exception 'Not allowed'; end if;
  select * into o from desk_orders where id = p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  select id into v_id from desk_shipments where order_id = p_order_id and ship_key = p_idempotency_key;
  if found then return v_id; end if;
  if o.status <> 'open' then raise exception 'That order is not open'; end if;
  if coalesce(jsonb_array_length(p_lines), 0) = 0 then raise exception 'Nothing to ship'; end if;
  insert into desk_shipments (order_id, customer_id, customer_name, address, shipped_by, ship_key) select p_order_id, c.id, c.name, c.address, auth.uid(), p_idempotency_key from desk_customers c where c.id = o.customer_id returning id into v_id;
  for r in select * from jsonb_to_recordset(p_lines) as x(line_id uuid, quantity numeric, lot_number text) order by line_id loop
    if r.quantity is null or r.quantity <= 0 then raise exception 'Enter how much shipped on every line'; end if;
    if coalesce(btrim(r.lot_number), '') = '' then raise exception 'Enter the lot number on every line'; end if;
    select * into l from desk_order_lines where id = r.line_id and order_id = p_order_id;
    if not found then raise exception 'That line is not on this order'; end if;
    if l.shipped + r.quantity > l.quantity then raise exception 'More than is left on the order'; end if;
    update desk_order_lines set shipped = shipped + r.quantity where id = l.id;
    update desk_stock set on_hand = on_hand - r.quantity, reserved = reserved - r.quantity where product_id = l.product_id;
    insert into desk_shipment_lines (shipment_id, line_id, product_id, product_name, unit, quantity, lot_number) select v_id, l.id, p.id, p.name, p.unit, r.quantity, btrim(r.lot_number) from desk_products p where p.id = l.product_id;
  end loop;
  update desk_orders set version = version + 1, status = case when exists (select 1 from desk_order_lines where order_id = p_order_id and shipped < quantity) then 'open' else 'shipped' end where id = p_order_id;
  return v_id;
end $$;

create function public.undo_shipment(p_shipment_id uuid, p_reason text, p_idempotency_key text default null) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare s desk_shipments; o desk_orders;
begin
  if not is_admin() then raise exception 'Not allowed'; end if;
  select * into s from desk_shipments where id = p_shipment_id;
  if not found then raise exception 'Shipment not found'; end if;
  select * into o from desk_orders where id = s.order_id for update;
  if (select undone_at from desk_shipments where id = p_shipment_id) is not null then return; end if;
  update desk_shipments set undone_at = now(), undone_by = auth.uid(), undo_reason = p_reason where id = p_shipment_id;
  update desk_order_lines l set shipped = l.shipped - q.n from (select line_id, sum(quantity) n from desk_shipment_lines where shipment_id = p_shipment_id group by line_id) q where l.id = q.line_id;
  update desk_stock k set on_hand = k.on_hand + q.n, reserved = k.reserved + case when o.status = 'canceled' then 0 else q.n end from (select product_id, sum(quantity) n from desk_shipment_lines where shipment_id = p_shipment_id group by product_id) q where k.product_id = q.product_id;
  update desk_orders set version = version + 1, status = case when status = 'canceled' then status else 'open' end where id = o.id;
end $$;

create or replace function public.cancel_desk_order(p_order_id uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v desk_orders;
begin
  select * into v from desk_orders where id = p_order_id for update;
  if not found or not desk_can_see(v.customer_id) then raise exception 'Order not found'; end if;
  if v.status <> 'open' then raise exception 'Only an open order can be canceled'; end if;
  update desk_stock s set reserved = s.reserved - q.n from (select product_id, sum(quantity - shipped) n from desk_order_lines where order_id = p_order_id group by product_id) q where s.product_id = q.product_id;
  update desk_orders set status = 'canceled', version = version + 1 where id = p_order_id;
end $$;

create function public.get_ship_slip(p_shipment_id uuid) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('customer_name', s.customer_name, 'address', s.address, 'shipped_on', (s.shipped_at at time zone 'America/Chicago')::date,
    'lines', (select jsonb_agg(jsonb_build_object('product_name', l.product_name, 'quantity', l.quantity, 'unit', l.unit, 'lot_number', l.lot_number)) from desk_shipment_lines l where l.shipment_id = s.id))
  from desk_shipments s where s.id = p_shipment_id and (is_driver() or desk_can_see(s.customer_id))
$$;

create function public.change_order(p_order_id uuid, p_version integer, p_lines jsonb, p_idempotency_key text default null) returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare o desk_orders; v_done integer; r record; l desk_order_lines; p desk_products; v_more numeric; v_seen uuid[] := '{}'; v_id uuid;
begin
  select * into o from desk_orders where id = p_order_id for update;
  if not found or not desk_can_see(o.customer_id) then raise exception 'Order not found'; end if;
  select version into v_done from desk_changes where order_id = p_order_id and change_key = p_idempotency_key;
  if found then return v_done; end if;
  if o.status <> 'open' then raise exception 'Only an open order can be changed'; end if;
  if p_version is distinct from o.version then raise exception 'Somebody changed this order since you opened it. Open it again.'; end if;
  if coalesce(jsonb_array_length(p_lines), 0) = 0 then raise exception 'An order needs at least one line'; end if;
  for r in select * from jsonb_to_recordset(p_lines) as x(line_id uuid, product_id uuid, quantity numeric, price_cents bigint) order by product_id loop
    select * into p from desk_products where id = r.product_id;
    if not found then raise exception 'Pick a product on every line'; end if;
    if r.quantity is null or r.quantity <= 0 then raise exception 'Enter a quantity for %', p.name; end if;
    if r.price_cents is null or r.price_cents < 0 then raise exception 'Enter a price for %', p.name; end if;
    l := null;
    if r.line_id is not null then
      select * into l from desk_order_lines where id = r.line_id and order_id = p_order_id;
      if not found then raise exception 'That line is not on this order'; end if;
      if r.line_id = any(v_seen) then raise exception 'The same line is there twice'; end if;
      if l.product_id <> r.product_id then raise exception 'Add a new line to change the product'; end if;
      if r.quantity < l.shipped then raise exception 'More % has already shipped', p.name; end if;
    end if;
    if r.price_cents < p.floor_cents and r.price_cents is distinct from l.price_cents and not is_admin() then raise exception '% is under its lowest price', p.name; end if;
    v_more := r.quantity - coalesce(l.quantity, 0);
    if v_more > 0 and not p.active then raise exception 'We no longer sell %', p.name; end if;
    update desk_stock set reserved = reserved + v_more where product_id = r.product_id and (v_more <= 0 or on_hand - reserved >= v_more);
    if not found then raise exception 'Not enough % to hold', p.name; end if;
    if l.id is null then insert into desk_order_lines (order_id, product_id, quantity, price_cents) values (p_order_id, r.product_id, r.quantity, r.price_cents) returning id into v_id;
    else update desk_order_lines set quantity = r.quantity, price_cents = r.price_cents where id = l.id; v_id := l.id; end if;
    v_seen := v_seen || v_id;
  end loop;
  for l in select * from desk_order_lines where order_id = p_order_id and id <> all(v_seen) loop
    if l.shipped > 0 then raise exception 'A line that has shipped cannot come off the order'; end if;
    update desk_stock set reserved = reserved - l.quantity where product_id = l.product_id;
    delete from desk_order_lines where id = l.id;
  end loop;
  update desk_orders set version = version + 1, status = case when exists (select 1 from desk_order_lines where order_id = p_order_id and shipped < quantity) then 'open' else 'shipped' end where id = p_order_id returning version into v_done;
  if p_idempotency_key is not null then insert into desk_changes values (p_order_id, p_idempotency_key, v_done); end if;
  return v_done;
end $$;

create function public.repeat_order(p_order_id uuid, p_idempotency_key text default null) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare o desk_orders; v_id uuid;
begin
  select * into o from desk_orders where id = p_order_id for update;
  if not found or not desk_can_see(o.customer_id) then raise exception 'Order not found'; end if;
  select id into v_id from desk_orders where repeated_from = p_order_id and repeat_key = p_idempotency_key;
  if found then return v_id; end if;
  v_id := create_desk_order(gen_random_uuid(), o.customer_id, (select jsonb_agg(jsonb_build_object('product_id', product_id, 'quantity', quantity)) from desk_order_lines where order_id = p_order_id));
  update desk_orders set repeated_from = p_order_id, repeat_key = p_idempotency_key where id = v_id;
  return v_id;
end $$;

create function public.get_order(p_order_id uuid) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('version', o.version, 'status', o.status, 'season', o.season, 'total_cents', (select sum(round(quantity * price_cents))::bigint from desk_order_lines where order_id = o.id),
    'lines', (select jsonb_agg(jsonb_build_object('line_id', l.id, 'product_id', l.product_id, 'product_name', p.name, 'quantity', l.quantity, 'shipped', l.shipped, 'price_cents', l.price_cents) order by l.created_at) from desk_order_lines l join desk_products p on p.id = l.product_id where l.order_id = o.id))
  from desk_orders o where o.id = p_order_id and desk_can_see(o.customer_id)
$$;
revoke execute on function public.ship_order(uuid, jsonb, text), public.undo_shipment(uuid, text, text), public.get_ship_slip(uuid), public.change_order(uuid, integer, jsonb, text), public.repeat_order(uuid, text), public.get_order(uuid) from public, anon;
grant execute on function public.ship_order(uuid, jsonb, text), public.undo_shipment(uuid, text, text), public.get_ship_slip(uuid), public.change_order(uuid, integer, jsonb, text), public.repeat_order(uuid, text), public.get_order(uuid) to authenticated;
