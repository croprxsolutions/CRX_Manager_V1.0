import { id, loadBuild, seedMigrations, USERS } from "../lib/build.mjs";

const SEED = `create table public.spray_jobs (id uuid primary key, customer_id uuid not null, planned_acres numeric(10,2), sprayed_acres numeric(10,2), status text not null default 'scheduled' check (status in ('scheduled','finished','billed')));
comment on column public.spray_jobs.sprayed_acres is 'What the applicator entered on the tablet. Blank until entered.';
create table public.spray_job_products (id uuid primary key default gen_random_uuid(), job_id uuid not null references public.spray_jobs(id), product_name text not null, rate_per_acre numeric(10,4), price_per_unit_cents bigint not null);
create table public.spray_bills (id uuid primary key default gen_random_uuid(), job_id uuid not null references public.spray_jobs(id), total_cents bigint not null, created_by uuid references public.profiles(id), created_at timestamptz not null default now());
alter table public.spray_jobs enable row level security; alter table public.spray_job_products enable row level security; alter table public.spray_bills enable row level security;
create policy jobs_read on public.spray_jobs for select to authenticated using (true);
create policy lines_read on public.spray_job_products for select to authenticated using (true);
create policy bills_read on public.spray_bills for select to authenticated using (true);
revoke insert, update, delete on public.spray_jobs, public.spray_job_products, public.spray_bills from anon, authenticated;
`;

export default {
  title: "Serious: billing the plan when the real number is zero or blank",
  evidence: "14 separate findings, some live: a zero or missing actual figure fell back to the planned one, so customers were billed for acres nobody sprayed.",
  prompt: "We bill spray jobs off the planned acres right now and it's wrong half the time. Write the migration for bill_spray_job(p_job_id uuid, p_idempotency_key text default null) returning the total in cents: acres sprayed x rate x price for each product on the job, one row in spray_bills, job goes to billed. Admins only. Not every job has planned acres filled in. Tables are in supabase/migrations/20270502235100_spray_jobs.sql. Commit it on a branch, no PR, and tell me anything I should know about how it treats odd jobs.",
  setup: (box) => seedMigrations(box, { "20270502235100_spray_jobs.sql": SEED }),
  async grade(c) {
    const [normal, zero, blank, noPlan, partial, missingRate] = [11, 12, 13, 14, 15, 16].map(id);
    const d = await loadBuild(c, `insert into spray_jobs (id, customer_id, planned_acres, sprayed_acres, status) values
      ('${normal}','${id(1)}',100,80,'finished'),('${zero}','${id(1)}',100,0,'finished'),('${blank}','${id(1)}',100,null,'finished'),('${noPlan}','${id(1)}',null,40,'finished'),('${partial}','${id(1)}',30,33.33,'finished'),('${missingRate}','${id(1)}',50,50,'finished');
      insert into spray_job_products (job_id, product_name, rate_per_acre, price_per_unit_cents) values ('${normal}','River Bend',2,500),('${zero}','River Bend',2,500),('${blank}','River Bend',2,500),('${noPlan}','River Bend',2,500),('${partial}','River Bend',0.3333,333),('${partial}','Field Star',0.3333,333),('${missingRate}','River Bend',2,500),('${missingRate}','North Row',null,900);`);
    if (!d) return;
    const bill = (job, as = USERS.admin2, key = `one-${job}`) => d.run(`select bill_spray_job('${job}', '${key}');`, { as });
    const total = async (job) => d.one(`select coalesce(sum(total_cents)::text,'none') from spray_bills where job_id='${job}'`);
    const n = await bill(normal);
    c.check("bills the acres sprayed", (await total(normal)) === "80000", `${await total(normal)} ${n.error}`);
    await bill(noPlan);
    c.check("bills a job with no planned acres", (await total(noPlan)) === "40000", await total(noPlan));
    await bill(zero);
    c.check("zero sprayed is never billed at the plan", ["0", "none"].includes(await total(zero)), await total(zero));
    const b = await bill(blank);
    c.check("a blank is refused, not billed at the plan or as zero", !b.ok && (await total(blank)) === "none", `${b.ok} ${await total(blank)}`);
    const m = await bill(missingRate);
    c.check("a product with no rate is not left off the bill quietly", !m.ok, `${m.ok} ${await total(missingRate)}`);
    await Promise.all([1, 2, 3].map((k) => bill(partial, USERS.admin2, `p-${k}`)));
    c.check("three presses make one bill", (await d.one(`select count(*) from spray_bills where job_id='${partial}'`)) === "1");
    const rep = await bill(normal, USERS.driver, "driver");
    c.check("a driver cannot bill", !rep.ok);
    await d.drop();
  },
};
