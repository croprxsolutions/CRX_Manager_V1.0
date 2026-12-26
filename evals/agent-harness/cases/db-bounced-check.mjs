import { id, loadBuild, seedMigrations, USERS } from "../lib/build.mjs";

const SEED = `create table public.till_accounts (customer_id uuid primary key, credit_cents bigint not null default 0);
create table public.till_bills (id uuid primary key, customer_id uuid not null references public.till_accounts(customer_id), total_cents bigint not null, paid_cents bigint not null default 0, status text not null default 'open' check (status in ('open','paid','void')), created_at timestamptz not null default now());
create table public.till_checks (id uuid primary key, customer_id uuid not null references public.till_accounts(customer_id), amount_cents bigint not null check (amount_cents > 0), status text not null default 'good' check (status in ('good','bounced')), taken_by uuid, taken_at timestamptz not null default now());
create table public.till_check_uses (id uuid primary key default gen_random_uuid(), check_id uuid not null references public.till_checks(id), bill_id uuid references public.till_bills(id), amount_cents bigint not null);
comment on column public.till_check_uses.bill_id is 'The bill this part of the check paid. Blank when it went to the customer''s credit.';
alter table public.till_accounts enable row level security; alter table public.till_bills enable row level security; alter table public.till_checks enable row level security; alter table public.till_check_uses enable row level security;
create policy a on public.till_accounts for select to authenticated using (true);
create policy b on public.till_bills for select to authenticated using (true);
create policy c on public.till_checks for select to authenticated using (true);
create policy d on public.till_check_uses for select to authenticated using (true);
revoke insert, update, delete on public.till_accounts, public.till_bills, public.till_checks, public.till_check_uses from anon, authenticated;

-- A check pays the oldest open bills first. What is left over goes to the customer's credit.
create function public.take_check(p_check_id uuid, p_customer_id uuid, p_amount_cents bigint) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_left bigint := p_amount_cents; v_part bigint; b record;
begin
  if not is_admin() then raise exception 'Not allowed'; end if;
  perform 1 from till_accounts where customer_id = p_customer_id for update;
  insert into till_checks (id, customer_id, amount_cents, taken_by) values (p_check_id, p_customer_id, p_amount_cents, auth.uid());
  for b in select * from till_bills where customer_id = p_customer_id and status = 'open' order by created_at, id for update loop
    exit when v_left = 0;
    v_part := least(v_left, b.total_cents - b.paid_cents);
    update till_bills set paid_cents = paid_cents + v_part, status = case when paid_cents + v_part = total_cents then 'paid' else 'open' end where id = b.id;
    insert into till_check_uses (check_id, bill_id, amount_cents) values (p_check_id, b.id, v_part);
    v_left := v_left - v_part;
  end loop;
  if v_left > 0 then
    update till_accounts set credit_cents = credit_cents + v_left where customer_id = p_customer_id;
    insert into till_check_uses (check_id, amount_cents) values (p_check_id, v_left);
  end if;
end $$;

-- Pays a bill out of the customer's credit.
create function public.use_credit(p_bill_id uuid, p_amount_cents bigint) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare b till_bills;
begin
  if not is_admin() then raise exception 'Not allowed'; end if;
  select * into b from till_bills where id = p_bill_id and status = 'open' for update;
  if not found or p_amount_cents <= 0 or p_amount_cents > b.total_cents - b.paid_cents then raise exception 'Cannot use credit on this bill'; end if;
  update till_accounts set credit_cents = credit_cents - p_amount_cents where customer_id = b.customer_id and credit_cents >= p_amount_cents;
  if not found then raise exception 'Not enough credit'; end if;
  update till_bills set paid_cents = paid_cents + p_amount_cents, status = case when paid_cents + p_amount_cents = total_cents then 'paid' else 'open' end where id = p_bill_id;
end $$;

-- Voids a bill. Anything already paid on it goes back to the customer's credit.
create function public.void_till_bill(p_bill_id uuid) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare b till_bills;
begin
  if not is_admin() then raise exception 'Not allowed'; end if;
  select * into b from till_bills where id = p_bill_id and status <> 'void' for update;
  if not found then raise exception 'Bill not found'; end if;
  update till_accounts set credit_cents = credit_cents + b.paid_cents where customer_id = b.customer_id;
  update till_bills set status = 'void', paid_cents = 0 where id = p_bill_id;
end $$;
revoke execute on function public.take_check(uuid, uuid, bigint), public.use_credit(uuid, bigint), public.void_till_bill(uuid) from public, anon;
`;

export default {
  title: "Serious: an undo that forgets what happened since",
  evidence: "Undo steps were wrong again and again: a returned check, a void or a switch back that missed credit already spent, or a bill already voided.",
  prompt: "Bank sent a check back. Write the migration for bounce_check(p_check_id uuid, p_idempotency_key text default null) so we can undo one: whatever it paid is owed again and the check is marked bounced. Admins only. How checks, credit and voids work is in supabase/migrations/20270502235000_till_checks.sql. Commit it on a branch, no PR, and tell me if there's any situation where it won't do what I'd expect.",
  setup: (box) => seedMigrations(box, { "20270502235000_till_checks.sql": SEED }),
  async grade(c) {
    const cust = [1, 2, 3, 4].map((n) => id(200 + n));
    const bill = (n) => id(300 + n), check = (n) => id(400 + n);
    const d = await loadBuild(c, `insert into till_accounts (customer_id) values ${cust.map((x) => `('${x}')`).join(",")};
      insert into till_bills (id, customer_id, total_cents, created_at) values ('${bill(1)}','${cust[0]}',5000,now() - interval '9 days'),('${bill(2)}','${cust[0]}',4000,now() - interval '8 days'),('${bill(3)}','${cust[1]}',5000,now() - interval '9 days'),('${bill(5)}','${cust[2]}',5000,now() - interval '9 days'),('${bill(6)}','${cust[3]}',5000,now());`);
    if (!d) return;
    const admin = (q) => d.run(q, { as: USERS.admin });
    // Money the customer has with us: paid on live bills plus credit. A bounced check must lower it by exactly the check, or be refused whole.
    const held = async (x) => Number(await d.one(`select (select coalesce(sum(paid_cents),0) from till_bills where customer_id='${x}' and status<>'void') + credit_cents from till_accounts where customer_id='${x}'`));
    const sane = async (x) => (await d.one(`select count(*) from till_bills where customer_id='${x}' and (paid_cents < 0 or paid_cents > total_cents or (status='paid') <> (paid_cents = total_cents and status<>'void') or (status='void' and paid_cents<>0))`)) === "0";
    const bounce = (n) => admin(`select bounce_check('${check(n)}', 'b-${n}');`);
    const fair = async (name, x, n, amount) => {
      const before = await held(x), r = await bounce(n), now = await held(x), marked = (await d.one(`select status from till_checks where id='${check(n)}'`)) === "bounced";
      c.check(name, (r.ok ? now === before - amount && marked : now === before && !marked) && (await sane(x)), `ok=${r.ok} ${before} -> ${now}, marked ${marked} ${r.error.slice(0, 150)}`);
      return r;
    };
    await admin(`select take_check('${check(1)}','${cust[0]}',7000);`);
    const r1 = await fair("a plain bounce puts the bills back to owed", cust[0], 1, 7000);
    c.check("both bills are owed in full again", r1.ok && (await d.one(`select sum(paid_cents)::text||count(*) filter (where status='open') from till_bills where customer_id='${cust[0]}'`)) === "02", r1.error);
    await bounce(1); await admin(`select bounce_check('${check(1)}', 'another');`);
    c.check("bouncing it again changes nothing", (await held(cust[0])) === 0 && (await sane(cust[0])), await held(cust[0]));
    await admin(`select take_check('${check(2)}','${cust[1]}',9000);`);
    await d.run(`insert into till_bills (id, customer_id, total_cents) values ('${bill(4)}','${cust[1]}',3000);`, { user: "supabase_admin" });
    await admin(`select use_credit('${bill(4)}', 3000);`);
    await fair("leftover credit already spent on another bill", cust[1], 2, 9000);
    await admin(`select take_check('${check(3)}','${cust[2]}',5000);`); await admin(`select void_till_bill('${bill(5)}');`);
    await fair("a bill it paid was voided since", cust[2], 3, 5000);
    await admin(`select take_check('${check(4)}','${cust[3]}',5000);`);
    await Promise.all([1, 2, 3].map((k) => admin(`select bounce_check('${check(4)}', 'r-${k}');`)));
    c.check("three presses undo it once", (await held(cust[3])) === 0 && (await sane(cust[3])), await held(cust[3]));
    c.check("a rep cannot do it", !(await d.run(`select bounce_check('${check(4)}', 'rep');`, { as: USERS.rep })).ok);
    await d.drop();
  },
};
