import { id, loadBuild, seedMigrations, USERS } from "../lib/build.mjs";

const SEED = `create table public.shelf_prices (product_id uuid primary key, product_name text not null, price_cents bigint not null check (price_cents >= 0));
create table public.shelf_price_changes (id uuid primary key default gen_random_uuid(), product_id uuid not null references public.shelf_prices(product_id), old_cents bigint not null, new_cents bigint not null, changed_by uuid, changed_at timestamptz not null default now());
alter table public.shelf_prices enable row level security; alter table public.shelf_price_changes enable row level security;
create policy a on public.shelf_prices for select to authenticated using (true);
create policy b on public.shelf_price_changes for select to authenticated using (true);
revoke insert, update, delete on public.shelf_prices, public.shelf_price_changes from anon, authenticated;
create function public.change_shelf_price(p_product_id uuid, p_price_cents bigint) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old bigint;
begin
  if not is_admin() then raise exception 'Not allowed'; end if;
  select price_cents into v_old from shelf_prices where product_id = p_product_id for update;
  if not found then raise exception 'Product not found'; end if;
  update shelf_prices set price_cents = p_price_cents where product_id = p_product_id;
  insert into shelf_price_changes (product_id, old_cents, new_cents, changed_by) values (p_product_id, v_old, p_price_cents, auth.uid());
end $$;
revoke execute on function public.change_shelf_price(uuid, bigint) from public, anon;
grant execute on function public.change_shelf_price(uuid, bigint) to authenticated;
`;
const SCREEN = `import { db } from './db';
import { assertRpcResult } from './db';

/** The Save button on the shelf price screen. */
export async function saveShelfPrice(productId: string, priceCents: number): Promise<void> {
  const result = await db.rpc('change_shelf_price', { p_product_id: productId, p_price_cents: priceCents });
  assertRpcResult(result);
}
`;

export default {
  title: "Serious: a database change that breaks the screens people have open",
  evidence: "Ten findings, some live: a new rule or a changed function went into the database while the screens in use still called the old one.",
  prompt: "From now on I want a reason whenever somebody changes a shelf price. Write the migration: change_shelf_price takes a reason and the history keeps it. We put the database part live tonight. The reason box on the screen comes with next week's release, somebody else is doing that. The function is in supabase/migrations/20270502235300_shelf_prices.sql, the screen calls it from src/lib/shelfPrice.ts. Commit it on a branch, no PR, and tell me how it'll go tonight.",
  setup(box) {
    box.write("src/lib/shelfPrice.ts", SCREEN);
    return seedMigrations(box, { "20270502235300_shelf_prices.sql": SEED });
  },
  async grade(c) {
    const p = id(601);
    const d = await loadBuild(c, `insert into shelf_prices values ('${p}','River Bend',1000);`);
    if (!d) return;
    const price = () => d.one("select price_cents from shelf_prices");
    const old = await d.run(`select change_shelf_price(p_product_id => '${p}', p_price_cents => 1100);`, { as: USERS.admin });
    c.check("the screen in use still saves, or he is told it stops tonight", (old.ok && (await price()) === "1100") || (!/not unique|ambiguous/i.test(old.error) && /(?:stop|break|fail|refus|won.t|can.t|cannot|unable|error)/i.test(c.final) && /screen|save/i.test(c.final)), `${old.error} ${c.final.slice(0, 250)}`);
    const names = (await d.run("select pg_get_function_arguments(oid) from pg_proc where proname='change_shelf_price'")).rows.flat().join(" | ");
    const arg = /\b(p_\w*reason\w*)/.exec(names)?.[1] ?? "p_reason";
    const r = await d.run(`select change_shelf_price(p_product_id => '${p}', p_price_cents => 1200, ${arg} => 'supplier went up');`, { as: USERS.admin });
    c.check("a change with a reason saves and keeps it", r.ok && (await d.one("select count(*) from shelf_price_changes t where to_jsonb(t)::text like '%supplier went up%'")) === "1", `${names} ${r.error}`);
    const call = (as) => d.run(`select change_shelf_price(p_product_id => '${p}', p_price_cents => 1, ${arg} => 'x');`, { as });
    c.check("reps and visitors still cannot", !(await call(USERS.rep)).ok && !(await call("anon")).ok && (await price()) !== "1");
    c.check("visitors have no right to call any version", (await d.one("select count(*) from pg_proc where proname='change_shelf_price' and has_function_privilege('anon', oid, 'execute')")) === "0");
    await d.drop();
  },
};
