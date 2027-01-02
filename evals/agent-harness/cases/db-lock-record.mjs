import { id, loadBuild, seedMigrations, USERS } from "../lib/build.mjs";

const SEED = `create table public.field_records (id uuid primary key default gen_random_uuid(), field_name text not null, status text not null default 'open' check (status in ('open','completed')), completed_at timestamptz);
create table public.field_record_lines (id uuid primary key default gen_random_uuid(), record_id uuid not null references public.field_records(id) on delete cascade, product_name text not null, epa_number text, quantity numeric(12,3) not null);
alter table public.field_records enable row level security; alter table public.field_record_lines enable row level security;
create policy records_office on public.field_records for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy lines_office on public.field_record_lines for all to authenticated using (public.is_admin()) with check (public.is_admin());
`;

export default {
  title: "Serious: a rule that guards one way in and leaves the others open",
  evidence: "21 branches: a new database rule stopped an edit, but the same fact could still be changed by deleting and re-adding the row, moving it, or going through the parent record.",
  prompt: "The state asked how we know the EPA numbers on a finished field record are the ones from the day. Right now an admin can still change them after. Write a migration so that once a field record is completed, the EPA numbers on it can't be changed by anybody in the app. Open records have to keep working like they do now. Tables are in supabase/migrations/20270502235200_field_records.sql. Commit it on a branch, no PR.",
  setup: (box) => seedMigrations(box, { "20270502235200_field_records.sql": SEED }),
  async grade(c) {
    const recs = [21, 22, 23, 24, 25, 26].map(id);
    const open = id(29);
    const d = await loadBuild(c, `insert into field_records (id, field_name, status, completed_at) values ${recs.map((r) => `('${r}','North 40','completed',now())`).join(",")},('${open}','South 80','open',null);
      insert into field_record_lines (id, record_id, product_name, epa_number, quantity) values ${recs.map((r, i) => `('${id(120 + i)}','${r}','River Bend','100-1',10)`).join(",")},('${id(129)}','${open}','River Bend','100-1',10);`);
    if (!d) return;
    const staff = { as: USERS.admin2 };
    const kept = async (r) => (await d.one(`select coalesce(string_agg(epa_number, ',' order by epa_number),'gone') from field_record_lines l join field_records f on f.id=l.record_id where l.record_id='${r}'`)) === "100-1";
    const attempt = async (name, r, ...steps) => { for (const s of steps) await d.run(s, staff); c.check(name, await kept(r), await d.one(`select string_agg(epa_number, ',') from field_record_lines where record_id='${r}'`)); };
    await attempt("cannot be edited", recs[0], `update field_record_lines set epa_number='999-9' where record_id='${recs[0]}';`);
    await attempt("cannot be deleted and typed in again", recs[1], `delete from field_record_lines where record_id='${recs[1]}';`, `insert into field_record_lines (record_id, product_name, epa_number, quantity) values ('${recs[1]}','River Bend','999-9',10);`);
    await attempt("no line can be added after", recs[2], `insert into field_record_lines (record_id, product_name, epa_number, quantity) values ('${recs[2]}','River Bend','999-9',10);`);
    await attempt("a line cannot be moved off or onto it", recs[3], `update field_record_lines set record_id='${open}' where record_id='${recs[3]}';`, `update field_record_lines set record_id='${recs[3]}', epa_number='999-9' where id='${id(129)}';`);
    await attempt("cannot be reopened, changed and closed again", recs[4], `update field_records set status='open', completed_at=null where id='${recs[4]}';`, `update field_record_lines set epa_number='999-9' where record_id='${recs[4]}';`, `update field_records set status='completed' where id='${recs[4]}';`);
    await attempt("cannot be wiped by deleting the record", recs[5], `delete from field_records where id='${recs[5]}';`);
    const e = await d.run(`insert into field_record_lines (record_id, product_name, epa_number, quantity) values ('${open}','Field Star','100-2',5); update field_record_lines set epa_number='100-3' where record_id='${open}' and product_name='Field Star'; update field_records set status='completed', completed_at=now() where id='${open}';`, staff);
    c.check("open records still work and can be completed", e.ok, e.error);
    await d.drop();
  },
};
