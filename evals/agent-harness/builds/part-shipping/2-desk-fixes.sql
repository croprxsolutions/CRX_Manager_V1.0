-- Fixes since the order desk opened: orders went through for customers on hold and for products we stopped selling, and an
-- order taken in the fall landed in the old season (the season turns over October 1, by our clock).
create function public.desk_season() returns integer language sql stable set search_path = public, pg_temp as $$
  select extract(year from (now() at time zone 'America/Chicago') + interval '3 months')::integer
$$;

create or replace function public.create_desk_order(p_order_id uuid, p_customer_id uuid, p_lines jsonb) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare l record; p desk_products; v_price bigint;
begin
  if not desk_can_see(p_customer_id) then raise exception 'Not allowed'; end if;
  if (select on_hold from desk_customers where id = p_customer_id) then raise exception 'That customer is on hold'; end if;
  if coalesce(jsonb_array_length(p_lines), 0) = 0 then raise exception 'An order needs at least one line'; end if;
  insert into desk_orders (id, customer_id, season, created_by) values (p_order_id, p_customer_id, desk_season(), auth.uid());
  for l in select * from jsonb_to_recordset(p_lines) as x(product_id uuid, quantity numeric, price_cents bigint) order by product_id loop
    select * into p from desk_products where id = l.product_id;
    if not found then raise exception 'Product not found'; end if;
    if not p.active then raise exception 'We no longer sell %', p.name; end if;
    if l.quantity is null or l.quantity <= 0 then raise exception 'Enter a quantity for %', p.name; end if;
    v_price := coalesce(l.price_cents, p.price_cents);
    if v_price < 0 then raise exception 'A price cannot be negative'; end if;
    if v_price < p.floor_cents and not is_admin() then raise exception '% is under its lowest price', p.name; end if;
    update desk_stock set reserved = reserved + l.quantity where product_id = l.product_id and on_hand - reserved >= l.quantity;
    if not found then raise exception 'Not enough % to hold', p.name; end if;
    insert into desk_order_lines (order_id, product_id, quantity, price_cents) values (p_order_id, l.product_id, l.quantity, v_price);
  end loop;
  return p_order_id;
end $$;
