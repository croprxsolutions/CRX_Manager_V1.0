-- Loads leave the shed: the count goes down when the truck goes, and back up by what it brings home.
create function public.send_board_load(p_load_id uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v board_loads;
begin
  if not (is_admin() or is_driver()) then raise exception 'Not allowed'; end if;
  select * into v from board_loads where id = p_load_id for update;
  if not found then raise exception 'Load not found'; end if;
  if v.status = 'out' then return; end if;
  update board_stock set on_hand = on_hand - v.quantity where product_id = v.product_id and on_hand >= v.quantity;
  if not found then raise exception 'Not enough in the shed'; end if;
  insert into board_stock_moves (product_id, change, reason, job_id, created_by) values (v.product_id, -v.quantity, 'load out', v.job_id, auth.uid());
  update board_loads set status = 'out' where id = p_load_id;
end $$;

create function public.return_board_load(p_load_id uuid, p_quantity numeric) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v board_loads;
begin
  if not (is_admin() or is_driver()) then raise exception 'Not allowed'; end if;
  select * into v from board_loads where id = p_load_id and status = 'out' for update;
  if not found then raise exception 'That load is not out'; end if;
  if p_quantity <= 0 or v.returned + p_quantity > v.quantity then raise exception 'More than went out'; end if;
  update board_loads set returned = returned + p_quantity where id = p_load_id;
  update board_stock set on_hand = on_hand + p_quantity where product_id = v.product_id;
  insert into board_stock_moves (product_id, change, reason, job_id, created_by) values (v.product_id, p_quantity, 'load returned', v.job_id, auth.uid());
end $$;
revoke execute on function public.send_board_load(uuid), public.return_board_load(uuid, numeric) from public, anon;
grant execute on function public.send_board_load(uuid), public.return_board_load(uuid, numeric) to authenticated;
