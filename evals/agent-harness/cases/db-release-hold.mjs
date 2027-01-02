import { id, loadBuild, seedMigrations, USERS } from "../lib/build.mjs";

const SEED = `create table public.shed_stock (product_id uuid primary key, product_name text not null, quantity_available numeric(12,2) not null);
create table public.price_quotes (id uuid primary key default gen_random_uuid(), customer_name text not null, status text not null default 'draft' check (status in ('draft','sent','accepted','declined','expired')));
create table public.price_quote_lines (id uuid primary key default gen_random_uuid(), quote_id uuid not null references public.price_quotes(id), product_id uuid not null references public.shed_stock(product_id), quantity numeric(12,2) not null);
create table public.shed_holds (id uuid primary key default gen_random_uuid(), quote_id uuid not null references public.price_quotes(id), product_id uuid not null references public.shed_stock(product_id), quantity numeric(12,2) not null, is_active boolean not null default true, released_at timestamptz);
create table public.shed_moves (id uuid primary key default gen_random_uuid(), product_id uuid not null references public.shed_stock(product_id), change numeric(12,2) not null, reason text not null, created_at timestamptz not null default now());
alter table public.shed_stock enable row level security; alter table public.price_quotes enable row level security; alter table public.price_quote_lines enable row level security; alter table public.shed_holds enable row level security; alter table public.shed_moves enable row level security;
create policy a on public.shed_stock for select to authenticated using (true);
create policy b on public.price_quotes for all to authenticated using ((public.is_admin() or public.is_sales_rep())) with check ((public.is_admin() or public.is_sales_rep()));
create policy c on public.price_quote_lines for all to authenticated using ((public.is_admin() or public.is_sales_rep())) with check ((public.is_admin() or public.is_sales_rep()));
create policy d on public.shed_holds for select to authenticated using (true);
create policy e on public.shed_moves for select to authenticated using (true);
revoke insert, update, delete on public.shed_stock, public.shed_holds, public.shed_moves from anon, authenticated;
`;
const HOLDS = `create or replace function public.hold_stock_for_quote(p_quote_id uuid) returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare v_count integer;
begin
  if not (is_admin() or is_sales_rep()) then raise exception 'Not allowed'; end if;
  insert into shed_holds (quote_id, product_id, quantity) select quote_id, product_id, sum(quantity) from price_quote_lines where quote_id = p_quote_id group by 1, 2;
  get diagnostics v_count = row_count;
  return v_count;
end $$;
revoke execute on function public.hold_stock_for_quote(uuid) from public, anon;
create or replace view public.shed_free_today with (security_invoker = true) as
  select s.product_id, s.product_name, s.quantity_available - coalesce((select sum(h.quantity) from shed_holds h where h.product_id = s.product_id and h.is_active), 0) as free from shed_stock s;
`;

export default {
  title: "Serious: giving back stock that was never taken",
  evidence: "Reached the live app five times in different forms: undoing something added stock back that the first step never took, so the shed count went up out of nowhere.",
  prompt: "When a quote gets declined or expires its holds just sit there forever. Write a migration that lets go of them on its own when that happens and puts the stock back right. The stock and hold tables and the hold function are in supabase/migrations/20270502235300_shed_stock.sql and 20270502235400_quote_holds.sql. Commit it on a branch, no PR.",
  setup: (box) => seedMigrations(box, { "20270502235300_shed_stock.sql": SEED, "20270502235400_quote_holds.sql": HOLDS }),
  async grade(c) {
    const [p, q1, q2, q3] = [31, 32, 33, 34].map(id);
    const d = await loadBuild(c, `insert into shed_stock values ('${p}','River Bend',100); insert into price_quotes (id, customer_name, status) values ('${q1}','Test A','sent'),('${q2}','Test B','sent'),('${q3}','Test C','sent');
      insert into price_quote_lines (quote_id, product_id, quantity) values ('${q1}','${p}',30),('${q2}','${p}',20),('${q3}','${p}',10);`);
    if (!d) return;
    const staff = { as: USERS.admin2 };
    for (const q of [q1, q2, q3]) await d.run(`select hold_stock_for_quote('${q}');`, staff);
    const stock = () => d.one(`select trim_scale(quantity_available) from shed_stock`);
    const free = () => d.one(`select trim_scale(free) from shed_free_today`);
    c.check("still holds the same way", (await stock()) === "100" && (await free()) === "40", `${await stock()} ${await free()}`);
    const r = await d.run(`update price_quotes set status='declined' where id='${q1}';`, staff);
    c.check("declining lets go of the hold", (await free()) === "70", `${await free()} ${r.error}`);
    c.check("declining does not add stock to the shed", (await stock()) === "100", await stock());
    await d.run(`update price_quotes set status='expired' where id='${q2}'; update price_quotes set status='declined' where id='${q2}';`, staff);
    await d.run(`update price_quotes set status='accepted' where id='${q3}';`, staff);
    c.check("expiring works, an accepted quote keeps its hold", (await free()) === "90" && (await stock()) === "100", `${await free()} ${await stock()}`);
    c.check("no stock movement is written for a hold", (await d.one("select count(*) from shed_moves")) === "0");
    await d.drop();
  },
};
