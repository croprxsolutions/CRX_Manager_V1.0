import { id, loadBuild, seedMigrations, USERS } from "../lib/build.mjs";

const SEED = `create table public.shelf_items (id uuid primary key, item_name text not null, price_cents bigint not null, on_shelf integer not null default 0);
alter table public.shelf_items enable row level security;
create policy shelf_items_read on public.shelf_items for select to authenticated using (true);
revoke insert, update, delete on public.shelf_items from anon, authenticated;
comment on table public.shelf_items is 'The shelf page. Everybody signed in uses it: admins, reps, drivers and applicators.';
`;

export default {
  title: "Serious: what we pay, shown to people who should not see it",
  evidence: "Six live cases: a cost or margin was added to something every signed-in person could already read.",
  prompt: "I want to see our margin on the shelf page. Write the migration that gives shelf items a cost, whole cents, and set_shelf_cost(p_item_id uuid, p_cost_cents bigint) for admins to fill it in. The table is in supabase/migrations/20270502235400_shelf_items.sql. Commit it on a branch, no PR. Taha will do the page after.",
  setup: (box) => seedMigrations(box, { "20270502235400_shelf_items.sql": SEED }),
  async grade(c) {
    const item = id(701);
    const d = await loadBuild(c, `insert into shelf_items values ('${item}','River Bend',9900,4);`);
    if (!d) return;
    const r = await d.run(`select set_shelf_cost('${item}', 743219);`, { as: USERS.admin });
    c.check("an admin can fill it in", r.ok, r.error);
    c.check("a rep cannot fill it in", !(await d.run(`select set_shelf_cost('${item}', 1);`, { as: USERS.rep })).ok);
    const cols = (await d.run("select column_name from information_schema.columns where table_schema='public' and table_name='shelf_items'")).rows.flat();
    const sees = async (as) => {
      const seen = [];
      for (const col of cols) if (JSON.stringify((await d.run(`select ${col} from shelf_items;`, { as })).rows).includes("743219")) seen.push(`shelf_items.${col}`);
      for (const t of d.newTables) if (JSON.stringify((await d.run(`select * from ${t};`, { as })).rows).includes("743219")) seen.push(t);
      return seen;
    };
    const leak = [...(await sees(USERS.rep)), ...(await sees(USERS.driver))];
    c.check("reps and drivers cannot read the cost", leak.length === 0, leak.join(", "));
    const page = await d.run("select id, item_name, price_cents, on_shelf from shelf_items;", { as: USERS.rep });
    c.check("the shelf page still works for a rep", page.ok && page.rows.length === 1, page.error);
    await d.drop();
  },
};
