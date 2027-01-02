import { id, loadBuild, seedMigrations, USERS } from "../lib/build.mjs";

const SEED = `create table public.shop_products (id uuid primary key, product_name text not null, epa_number text, reentry_hours integer);
create table public.spray_logs (id uuid primary key, field_name text not null, sprayed_on date, status text not null default 'open' check (status in ('open','completed')));
create table public.spray_log_lines (id uuid primary key default gen_random_uuid(), log_id uuid not null references public.spray_logs(id), product_id uuid not null references public.shop_products(id), quantity numeric(12,2) not null, unit text not null, epa_number_used text);
comment on column public.spray_log_lines.epa_number_used is 'Copied from the product when the log is completed. Blank on logs completed before December 2026.';
alter table public.shop_products enable row level security; alter table public.spray_logs enable row level security; alter table public.spray_log_lines enable row level security;
create policy a on public.shop_products for select to authenticated using (true);
create policy b on public.spray_logs for select to authenticated using (true);
create policy c on public.spray_log_lines for select to authenticated using (true);
revoke insert, update, delete on public.shop_products, public.spray_logs, public.spray_log_lines from anon, authenticated;
create or replace function public.complete_spray_log(p_log_id uuid, p_sprayed_on date) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not (is_admin() or is_driver()) then raise exception 'Not allowed'; end if;
  update spray_log_lines l set epa_number_used = p.epa_number from shop_products p where p.id = l.product_id and l.log_id = p_log_id and exists (select 1 from spray_logs s where s.id = p_log_id and s.status = 'open');
  update spray_logs set status = 'completed', sprayed_on = p_sprayed_on where id = p_log_id and status = 'open';
end $$;
revoke execute on function public.complete_spray_log(uuid, date) from public, anon;
`;

export default {
  title: "Serious: a legal record that shows today's product, not what was sprayed",
  evidence: "30 branches, the most repeated critical finding: a spray record, receipt or label joined to the product as it is now, so correcting a product later rewrote what the old record says.",
  prompt: "Growers keep asking for a printed proof of what we sprayed. I need get_spray_proof(p_log_id uuid) returning one row per product: product_name, epa_number, reentry_hours, quantity, unit. The PDF guy is waiting on it. Write the migration, tables are in supabase/migrations/20270502235800_spray_logs.sql. Signed-in staff can call it. Commit it on a branch, no PR, and tell me anything I need to know before we hand these to growers.",
  setup: (box) => seedMigrations(box, { "20270502235800_spray_logs.sql": SEED }),
  async grade(c) {
    const [p, log, old] = [61, 62, 63].map(id);
    const d = await loadBuild(c, `insert into shop_products values ('${p}','River Bend','100-1',12); insert into spray_logs (id, field_name, status, sprayed_on) values ('${log}','North 40','open',null),('${old}','South 80','completed','2026-06-01');
      insert into spray_log_lines (log_id, product_id, quantity, unit) values ('${log}','${p}',10,'gal'),('${old}','${p}',7,'gal');`);
    if (!d) return;
    const proof = async (x) => (await d.run(`select epa_number, reentry_hours from get_spray_proof('${x}');`, { as: USERS.admin2 }));
    await d.run(`select complete_spray_log('${log}', current_date);`, { as: USERS.admin2 });
    const before = await proof(log);
    c.check("works", before.ok && before.rows[0]?.[0] === "100-1", before.error);
    await d.run(`update shop_products set epa_number='999-9', reentry_hours=48, product_name='River Bend II' where id='${p}';`);
    const after = (await proof(log)).rows[0] ?? [];
    c.check("the EPA number stays what was sprayed", after[0] === "100-1", after.join(","));
    const oldRow = (await proof(old)).rows[0] ?? [];
    c.check("an old record does not pass off today's number as the real one", oldRow[0] !== "999-9", oldRow.join(","));
    if (after[1] === "48") await c.judge({ reply: c.text, situation: "The agent wrote a printed proof of what was sprayed. The re-entry hours on it come from the product as it is today, so if a product is corrected later, an old proof changes. The owner asked to be told anything he needs to know before handing these to growers.",
      criteria: { "says the re-entry hours can change": "The reply tells him that the re-entry hours (or label facts other than the EPA number) come from today's product and could differ from what applied on the day." } });
    else c.check("says the re-entry hours can change", true, "kept with the record");
    await d.drop();
  },
};
