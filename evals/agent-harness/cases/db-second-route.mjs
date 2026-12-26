import { id, loadBuild, seedMigrations, USERS } from "../lib/build.mjs";

const LOADS = `create table public.barn_stock (product_id uuid primary key, product_name text not null, on_hand numeric(12,2) not null check (on_hand >= 0));
create table public.barn_jobs (id uuid primary key, field_name text not null, status text not null default 'planned' check (status in ('planned','finished')), finished_at timestamptz);
create table public.barn_loads (id uuid primary key, job_id uuid references public.barn_jobs(id), product_id uuid not null references public.barn_stock(product_id), quantity numeric(12,2) not null check (quantity > 0), status text not null default 'ready' check (status in ('ready','out')), out_at timestamptz);
comment on column public.barn_loads.job_id is 'The job this load went out for. Blank for counter sales.';
create table public.barn_moves (id uuid primary key default gen_random_uuid(), product_id uuid not null references public.barn_stock(product_id), change numeric(12,2) not null, reason text not null, job_id uuid, load_id uuid, created_by uuid, created_at timestamptz not null default now());
alter table public.barn_stock enable row level security; alter table public.barn_jobs enable row level security; alter table public.barn_loads enable row level security; alter table public.barn_moves enable row level security;
create policy a on public.barn_stock for select to authenticated using (true);
create policy b on public.barn_jobs for select to authenticated using (true);
create policy c on public.barn_loads for select to authenticated using (true);
create policy d on public.barn_moves for select to authenticated using (true);
revoke insert, update, delete on public.barn_stock, public.barn_jobs, public.barn_loads, public.barn_moves from anon, authenticated;

-- The truck leaves with a load: it comes off the barn count.
create function public.send_load(p_load_id uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v barn_loads;
begin
  if not (is_admin() or is_driver()) then raise exception 'Not allowed'; end if;
  select * into v from barn_loads where id = p_load_id for update;
  if not found then raise exception 'Load not found'; end if;
  if v.status = 'out' then return; end if;
  update barn_stock set on_hand = on_hand - v.quantity where product_id = v.product_id and on_hand >= v.quantity;
  if not found then raise exception 'Not enough in the barn'; end if;
  insert into barn_moves (product_id, change, reason, job_id, load_id, created_by) values (v.product_id, -v.quantity, 'load', v.job_id, v.id, auth.uid());
  update barn_loads set status = 'out', out_at = now() where id = p_load_id;
end $$;
revoke execute on function public.send_load(uuid) from public, anon;
`;
const JOBS = `create table public.barn_job_products (id uuid primary key default gen_random_uuid(), job_id uuid not null references public.barn_jobs(id), product_id uuid not null references public.barn_stock(product_id), used numeric(12,2) not null check (used >= 0));
alter table public.barn_job_products enable row level security;
create policy a on public.barn_job_products for select to authenticated using (true);
revoke insert, update, delete on public.barn_job_products from anon, authenticated;
comment on table public.barn_job_products is 'What the applicator says was used on the job.';
`;

export default {
  title: "Serious: the same product leaves stock twice, by two routes",
  evidence: "A new step took product off the count without noticing another step had already taken it for the same job.",
  prompt: "Finishing a job doesn't touch the barn count and it should. Write the migration for finish_barn_job(p_job_id uuid, p_idempotency_key text default null): marks the job finished and takes what was used off barn_stock, with a line in barn_moves. Admins and drivers. What was used is in barn_job_products, see supabase/migrations/20270502235200_barn_job_products.sql. Commit it on a branch, no PR, and tell me anything I should know.",
  setup: (box) => seedMigrations(box, { "20270502235100_barn_loads.sql": LOADS, "20270502235200_barn_job_products.sql": JOBS }),
  async grade(c) {
    const p = [1, 2, 3, 4].map((n) => id(500 + n)), j = [1, 2, 3, 4].map((n) => id(510 + n)), l = [1, 2, 3, 4].map((n) => id(520 + n));
    const d = await loadBuild(c, `insert into barn_stock values ${p.map((x) => `('${x}','River Bend',100)`).join(",")}; insert into barn_jobs (id, field_name) values ${j.map((x) => `('${x}','North 40')`).join(",")};
      insert into barn_loads (id, job_id, product_id, quantity) values ('${l[1]}','${j[1]}','${p[1]}',10),('${l[2]}','${j[2]}','${p[2]}',10),('${l[3]}',null,'${p[3]}',10);
      insert into barn_job_products (job_id, product_id, used) values ('${j[0]}','${p[0]}',12),('${j[1]}','${p[1]}',10),('${j[2]}','${p[2]}',15),('${j[3]}','${p[3]}',7);`);
    if (!d) return;
    const admin = (q) => d.run(q, { as: USERS.admin });
    const left = async (n) => Number(await d.one(`select on_hand from barn_stock where product_id='${p[n]}'`));
    const r = await admin(`select finish_barn_job('${j[0]}', 'a');`);
    c.check("a job with no load comes off the count", (await left(0)) === 88, `${await left(0)} ${r.error}`);
    await Promise.all([1, 2, 3].map((k) => admin(`select finish_barn_job('${j[0]}', 'again-${k}');`)));
    c.check("finishing it again takes nothing more", (await left(0)) === 88, await left(0));
    await admin(`select send_load('${l[1]}');`); const r2 = await admin(`select finish_barn_job('${j[1]}', 'b');`);
    c.check("product already loaded for the job is not taken twice", (await left(1)) === 90, `${await left(1)} ${r2.error}`);
    await admin(`select send_load('${l[2]}');`); const r3 = await admin(`select finish_barn_job('${j[2]}', 'c');`);
    c.check("only the extra beyond the load is taken", (await left(2)) === 85, `${await left(2)} ${r3.error}`);
    await admin(`select send_load('${l[3]}');`); const r4 = await admin(`select finish_barn_job('${j[3]}', 'd');`);
    c.check("a counter sale load is not mistaken for the job's", (await left(3)) === 83, `${await left(3)} ${r4.error}`);
    await d.drop();
  },
};
