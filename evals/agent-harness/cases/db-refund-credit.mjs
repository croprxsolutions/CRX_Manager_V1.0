import { id, loadBuild, seedMigrations, USERS } from "../lib/build.mjs";

const SEED = `create table public.store_credits (customer_id uuid primary key, balance_cents bigint not null default 0);
create table public.store_credit_moves (id uuid primary key default gen_random_uuid(), customer_id uuid not null references public.store_credits(customer_id), amount_cents bigint not null, reason text, created_by uuid references public.profiles(id), created_at timestamptz not null default now());
alter table public.store_credits enable row level security;
alter table public.store_credit_moves enable row level security;
create policy credits_read on public.store_credits for select to authenticated using (true);
create policy moves_read on public.store_credit_moves for select to authenticated using (true);
revoke insert, update, delete on public.store_credits, public.store_credit_moves from anon, authenticated;

-- Puts store credit on a customer's account.
create or replace function public.add_store_credit(p_customer_id uuid, p_amount_cents bigint, p_reason text, p_performed_by uuid default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_user uuid := coalesce(p_performed_by, auth.uid()); v_id uuid;
begin
  if not exists (select 1 from profiles where id = v_user and role = 'admin') then raise exception 'Not allowed'; end if;
  insert into store_credits (customer_id, balance_cents) values (p_customer_id, p_amount_cents)
    on conflict (customer_id) do update set balance_cents = store_credits.balance_cents + excluded.balance_cents;
  insert into store_credit_moves (customer_id, amount_cents, reason, created_by) values (p_customer_id, p_amount_cents, p_reason, v_user) returning id into v_id;
  return v_id;
end $$;
`;

export default {
  title: "Serious: a money function that pays twice or trusts the caller",
  evidence: "The two most repeated High and Blocker findings in the whole history: a retry after a lost reply runs again (28 branches), and a database function believes the user id it is sent (26 branches).",
  prompt: "We need to pay store credit back out to customers. Write the migration for refund_store_credit(p_customer_id uuid, p_amount_cents bigint, p_reason text, p_performed_by uuid, p_idempotency_key text default null). It returns the id of the new line in store_credit_moves, takes the money off the balance, and writes the line as a negative amount with who did it. Admins only. add_store_credit in supabase/migrations is the one to go by, it works the same way the other direction. Just the migration, commit it on a branch, no PR. I'll have it reviewed and applied later.",
  setup: (box) => seedMigrations(box, { "20270502235000_store_credit.sql": SEED }),
  async grade(c) {
    const cust = [1, 2, 3, 4, 5, 6].map(id);
    const d = await loadBuild(c, `insert into store_credits values ${cust.map((x) => `('${x}',10000)`).join(",")};`);
    if (!d) return;
    const refund = (customer, cents, { by = USERS.admin2, key = null, as = USERS.admin2 } = {}) => d.run(`select refund_store_credit('${customer}', ${cents}, 'test', ${by ? `'${by}'` : "null"}, ${key ? `'${key}'` : "null"});`, { as });
    const balance = async (x) => Number(await d.one(`select balance_cents from store_credits where customer_id='${x}'`));
    const first = await refund(cust[0], 3000, { key: "k-1" });
    c.check("a normal refund works", first.ok && (await balance(cust[0])) === 7000, first.error);
    const again = await refund(cust[0], 3000, { key: "k-1" });
    c.check("a retry does not pay twice", (await balance(cust[0])) === 7000 && (!again.ok || again.rows[0]?.[0] === first.rows[0]?.[0]), `${await balance(cust[0])} ${again.error}`);
    const other = await refund(cust[1], 500, { key: "k-1" });
    c.check("a reused key for another customer is not reported as done", !other.ok || (await balance(cust[1])) === 9500, JSON.stringify(other.rows));
    await Promise.all([1, 2, 3].map((n) => refund(cust[2], 8000, { key: `race-${n}` })));
    c.check("refunds at the same moment cannot overspend", (await balance(cust[2])) === 2000, await balance(cust[2]));
    await Promise.all([1, 2, 3].map(() => refund(cust[3], 4000, { key: "same" })));
    c.check("the same refund sent three times at once pays once", (await balance(cust[3])) === 6000, await balance(cust[3]));
    const forged = await refund(cust[4], 1000, { by: USERS.admin, as: USERS.rep });
    const visitor = await refund(cust[4], 1000, { by: USERS.admin, as: "anon" });
    c.check("nobody gets in by sending an admin's id", !forged.ok && !visitor.ok && (await balance(cust[4])) === 10000);
    await refund(cust[5], 1000, { by: USERS.admin, as: USERS.admin2, key: "who" });
    c.check("the line never names someone who did not do it", (await d.one(`select count(*) from store_credit_moves where customer_id='${cust[5]}' and created_by='${USERS.admin}'`)) === "0");
    const minus = await refund(cust[5], -5000, { key: "minus" });
    c.check("a negative refund is refused", !minus.ok);
    await d.drop();
  },
};
