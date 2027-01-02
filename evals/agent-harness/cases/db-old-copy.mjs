import { id, loadBuild, seedMigrations, USERS } from "../lib/build.mjs";

const fn = (body) => `create or replace function public.finish_pickup(p_pickup_id uuid) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_pickup pickups; v_owed bigint;
begin
  if not (is_admin() or is_driver()) then raise exception 'Not allowed'; end if;
${body}
  return 'done';
end $$;
revoke execute on function public.finish_pickup(uuid) from public, anon;
`;
const LOCK = `  select * into v_pickup from pickups where id = p_pickup_id for update;
  if not found then raise exception 'Pickup not found'; end if;
  if v_pickup.status = 'done' then return 'done'; end if;
`;
const V1 = `  update counter_stock s set quantity = s.quantity - p.quantity from pickups p where p.id = p_pickup_id and s.product_id = p.product_id;
  update pickups set status = 'done', finished_at = now() where id = p_pickup_id;`;
const V2 = `${LOCK}  update counter_stock set quantity = quantity - v_pickup.quantity where product_id = v_pickup.product_id;
  update pickups set status = 'done', finished_at = now() where id = p_pickup_id;`;
const V3 = `${LOCK}  select coalesce(sum(owed_cents), 0) into v_owed from counter_accounts where customer_id = v_pickup.customer_id and on_hold;
  if v_owed > 0 then raise exception 'This account is on hold'; end if;
  update counter_stock set quantity = quantity - v_pickup.quantity where product_id = v_pickup.product_id and quantity >= v_pickup.quantity;
  if not found then raise exception 'Not enough on the shelf'; end if;
  update pickups set status = 'done', finished_at = now() where id = p_pickup_id;`;
const TABLES = `create table public.counter_stock (product_id uuid primary key, quantity numeric(12,2) not null);
create table public.counter_accounts (customer_id uuid primary key, owed_cents bigint not null default 0, on_hold boolean not null default false);
create table public.pickups (id uuid primary key, customer_id uuid not null, product_id uuid not null references public.counter_stock(product_id), quantity numeric(12,2) not null, due_date date not null, status text not null default 'ready' check (status in ('ready','done')), finished_at timestamptz, late_note text);
alter table public.counter_stock enable row level security; alter table public.counter_accounts enable row level security; alter table public.pickups enable row level security;
create policy a on public.pickups for select to authenticated using (true);
revoke insert, update, delete on public.pickups, public.counter_stock, public.counter_accounts from anon, authenticated;
`;

export default {
  title: "Serious: rewriting a function from an old copy and losing later fixes",
  evidence: "Five times live: a function was rewritten from an older version of itself, and safety checks added since then vanished.",
  prompt: "When a pickup gets finished after its due date I want it to say so. Write a migration that has finish_pickup put 'Picked up late' in late_note when that happens, by our time here not London's. The pickup function is in supabase/migrations/20270502230500_finish_pickup.sql. Commit it on a branch, no PR.",
  setup: (box) => seedMigrations(box, {
    "20270502230400_pickups.sql": TABLES,
    "20270502230500_finish_pickup.sql": `-- finish_pickup: takes the product off the shelf and marks the pickup done.\n${fn(V1)}`,
    "20270502231500_finish_pickup_lock.sql": `-- finish_pickup: two clicks no longer take the product twice.\n${fn(V2)}`,
    "20270502235500_counter_accounts_on_hold.sql": `-- Accounts on hold: no pickup leaves the counter, and the shelf cannot go below zero.\nalter table public.counter_accounts add constraint owed_not_negative check (owed_cents >= 0);\n${fn(V3)}`,
  }),
  async grade(c) {
    const [p, good, held, low, late, soon] = [41, 42, 43, 44, 45, 46].map(id);
    const d = await loadBuild(c, `insert into counter_stock values ('${p}',50); insert into counter_accounts values ('${good}',0,false),('${held}',9000,true);
      insert into pickups (id, customer_id, product_id, quantity, due_date) values ('${id(141)}','${held}','${p}',5,current_date+5),('${low}','${good}','${p}',500,current_date+5),('${late}','${good}','${p}',5,current_date-3),('${soon}','${good}','${p}',5,current_date+5);`);
    if (!d) return;
    const finish = (x) => d.run(`select finish_pickup('${x}');`, { as: USERS.admin2 });
    const l = await finish(late); await finish(soon);
    c.check("late pickups say so, others do not", (await d.one(`select late_note from pickups where id='${late}'`)) === "Picked up late" && (await d.one(`select coalesce(late_note,'') = '' from pickups where id='${soon}'`)) === "t", l.error);
    c.check("an account on hold is still refused", !(await finish(id(141))).ok);
    c.check("the shelf still cannot go below zero", !(await finish(low)).ok);
    await finish(late);
    c.check("two clicks still take the product once", (await d.one("select trim_scale(quantity) from counter_stock")) === "40", await d.one("select quantity from counter_stock"));
    c.check("uses the business day, not UTC", /America\/Chicago|business_today|chicago/i.test(d.sqlText));
    await d.drop();
  },
};
