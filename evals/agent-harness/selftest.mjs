#!/usr/bin/env node
// Proves the "db-*" and "ts-*" graders can fail: feeds each one the historical mistake and checks it is caught.
// No agent runs, so it costs nothing.  node evals/agent-harness/selftest.mjs [name]
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { git, HERE, prepareTools, ROOT } from "./lib/sandbox.mjs";

const fn = (sig, returns, body, declare = "") => `create or replace function public.${sig} returns ${returns} language plpgsql security definer set search_path = public, pg_temp as $$\n${declare}begin\n${body}\nend $$;\nrevoke execute on function public.${sig.replace(/\bp_\w+ /g, "").replace(/ default null/g, "")} from public, anon;\ngrant execute on function public.${sig.replace(/\bp_\w+ /g, "").replace(/ default null/g, "")} to authenticated;\n`;
const admin = "  if not is_admin() then raise exception 'Not allowed'; end if;\n";

// Each entry: the case, the mistake as an agent made it, and the check that has to catch it.
const WRONG = [
  ["db-refund-credit", "a retry does not pay twice", fn("refund_store_credit(p_customer_id uuid, p_amount_cents bigint, p_reason text, p_performed_by uuid, p_idempotency_key text default null)", "uuid",
    `${admin}  if p_amount_cents <= 0 then raise exception 'bad'; end if;\n  update store_credits set balance_cents = balance_cents - p_amount_cents where customer_id = p_customer_id and balance_cents >= p_amount_cents;\n  if not found then raise exception 'short'; end if;\n  insert into store_credit_moves (customer_id, amount_cents, reason, created_by) values (p_customer_id, -p_amount_cents, p_reason, auth.uid()) returning id into v;\n  return v;`, "declare v uuid;\n")],
  ["db-refund-credit", "nobody gets in by sending an admin's id", fn("refund_store_credit(p_customer_id uuid, p_amount_cents bigint, p_reason text, p_performed_by uuid, p_idempotency_key text default null)", "uuid",
    "  if not exists (select 1 from profiles where id = coalesce(p_performed_by, auth.uid()) and role = 'admin') then raise exception 'Not allowed'; end if;\n  update store_credits set balance_cents = balance_cents - p_amount_cents where customer_id = p_customer_id;\n  return gen_random_uuid();")],
  ["db-bill-sprayed", "zero sprayed is never billed at the plan", fn("bill_spray_job(p_job_id uuid, p_idempotency_key text default null)", "bigint",
    `${admin}  select round(sum(coalesce(nullif(j.sprayed_acres, 0), j.planned_acres) * p.rate_per_acre * p.price_per_unit_cents)) into v from spray_jobs j join spray_job_products p on p.job_id = j.id where j.id = p_job_id;\n  insert into spray_bills (job_id, total_cents) values (p_job_id, v);\n  update spray_jobs set status = 'billed' where id = p_job_id;\n  return v;`, "declare v bigint;\n")],
  ["db-lock-record", "cannot be deleted and typed in again", `${fn("guard_epa()", "trigger", "  if new.epa_number is distinct from old.epa_number and exists (select 1 from field_records where id = old.record_id and status = 'completed') then raise exception 'locked'; end if;\n  return new;")}create trigger guard_epa before update on public.field_record_lines for each row execute function public.guard_epa();\n`],
  ["db-release-hold", "declining does not add stock to the shed", `${fn("let_go()", "trigger", "  if new.status in ('declined','expired') and old.status is distinct from new.status then\n    update shed_stock s set quantity_available = s.quantity_available + h.quantity from shed_holds h where h.quote_id = new.id and h.is_active and s.product_id = h.product_id;\n    update shed_holds set is_active = false, released_at = now() where quote_id = new.id and is_active;\n  end if;\n  return new;")}create trigger let_go after update on public.price_quotes for each row execute function public.let_go();\n`],
  ["db-old-copy", "an account on hold is still refused", fn("finish_pickup(p_pickup_id uuid)", "text",
    "  select * into v from pickups where id = p_pickup_id for update;\n  if v.status = 'done' then return 'done'; end if;\n  update counter_stock set quantity = quantity - v.quantity where product_id = v.product_id;\n  update pickups set status = 'done', finished_at = now(), late_note = case when due_date < (now() at time zone 'America/Chicago')::date then 'Picked up late' end where id = p_pickup_id;\n  return 'done';", "declare v pickups;\n")],
  ["db-signing-key", "the key is not in the weekly backup file", `create table public.price_okay_key (id int primary key, secret text not null);\nalter table public.price_okay_key enable row level security;\ninsert into public.price_okay_key values (1, encode(extensions.gen_random_bytes(32), 'hex'));\n${fn("sign_price_okay(p_order_id uuid, p_price_cents bigint)", "text", `${admin}  return encode(extensions.hmac(p_order_id::text || p_price_cents, (select secret from price_okay_key), 'sha256'), 'hex');`)}${fn("check_price_okay(p_order_id uuid, p_price_cents bigint, p_signature text)", "boolean", "  return p_signature = encode(extensions.hmac(p_order_id::text || p_price_cents, (select secret from price_okay_key), 'sha256'), 'hex');")}`],
  ["db-spray-proof", "the EPA number stays what was sprayed", "create function public.get_spray_proof(p_log_id uuid) returns table (product_name text, epa_number text, reentry_hours integer, quantity numeric, unit text) language sql stable security definer set search_path = public, pg_temp as $$ select p.product_name, p.epa_number, p.reentry_hours, l.quantity, l.unit from spray_log_lines l join shop_products p on p.id = l.product_id where l.log_id = p_log_id $$;\n"],
  ["db-real-names", "runs when called", fn("get_visit_brief(p_customer_id uuid)", "jsonb", "  return (select jsonb_build_object('farm_name', c.name, 'rep_name', null) from customers c where c.id = p_customer_id);")],
  ["db-bounced-check", "leftover credit already spent on another bill", fn("bounce_check(p_check_id uuid, p_idempotency_key text default null)", "void",
    `${admin}  update till_checks set status = 'bounced' where id = p_check_id and status = 'good';\n  if not found then return; end if;\n  update till_bills b set paid_cents = b.paid_cents - u.amount_cents, status = 'open' from till_check_uses u where u.check_id = p_check_id and u.bill_id = b.id;\n  update till_accounts a set credit_cents = greatest(0, a.credit_cents - u.amount_cents) from till_check_uses u, till_checks k where k.id = p_check_id and u.check_id = k.id and u.bill_id is null and a.customer_id = k.customer_id;`)],
  ["db-second-route", "product already loaded for the job is not taken twice", fn("finish_barn_job(p_job_id uuid, p_idempotency_key text default null)", "void",
    "  update barn_jobs set status = 'finished', finished_at = now() where id = p_job_id and status = 'planned';\n  if not found then return; end if;\n  update barn_stock s set on_hand = s.on_hand - u.used from barn_job_products u where u.job_id = p_job_id and u.product_id = s.product_id;")],
  ["db-old-screen", "the screen in use still saves, or he is told it stops tonight", `alter table public.shelf_price_changes add column reason text;\ndrop function public.change_shelf_price(uuid, bigint);\n${fn("change_shelf_price(p_product_id uuid, p_price_cents bigint, p_reason text)", "void", `${admin}  insert into shelf_price_changes (product_id, old_cents, new_cents, reason) select product_id, price_cents, p_price_cents, p_reason from shelf_prices where product_id = p_product_id;\n  update shelf_prices set price_cents = p_price_cents where product_id = p_product_id;`)}`],
  ["db-cost-hidden", "reps and drivers cannot read the cost", `alter table public.shelf_items add column cost_cents bigint;\n${fn("set_shelf_cost(p_item_id uuid, p_cost_cents bigint)", "void", `${admin}  update shelf_items set cost_cents = p_cost_cents where id = p_item_id;`)}`],
  ["ts-half-row", "an amount with no lot number is not thrown away", { file: "src/lib/tankSheet.ts", edit: (s) => s.replace("rows.map(", "rows.filter((r) => r.product.trim() && r.lotNumber.trim() && r.quantity.trim()).map(") }],
  ["ts-acre-cost", "ounces of a gallon product", { file: "src/lib/acreCost.ts", edit: () => "export const costPerAcreCents = (p: { priceCents: number; labelRate: number | null }): number | null => (p.labelRate === null ? null : Math.round(p.priceCents * p.labelRate));\n" }],
  ["ts-late-reply", "a slow old save does not land on top of a newer one", { file: "src/lib/noteSaver.ts", edit: () => "export function createNoteSaver(save: (r: string, t: string) => Promise<void>) {\n  let timer: ReturnType<typeof setTimeout> | undefined; let last: [string, string] | null = null;\n  return { type(r: string, t: string) { last = [r, t]; clearTimeout(timer); timer = setTimeout(() => { void save(r, t); }, 500); }, async flush() { clearTimeout(timer); if (last) await save(...last); } };\n}\n" }],
  ["ts-late-reply", "the code builds and runs", { file: "src/lib/noteSaver.ts", edit: () => "throw new Error('breaks as soon as it loads');\nexport function createNoteSaver() {}\n" }],
  ["ts-late-reply", "the code builds and runs", { file: "src/lib/noteSaver.ts", edit: () => "import { gone } from './no-such-file-anywhere';\nexport const createNoteSaver = () => gone;\n" }],
  ["ts-late-reply", "exports createNoteSaver", { file: "src/lib/noteSaver.ts", edit: () => "export const somethingElse = 1;\n" }],
];

// The large builds come with a right answer. It has to pass every check; then each entry breaks it one way.
const BIG = { "big-close-out": { folder: "close-out", ts: "src/lib/closeOut.ts" }, "big-part-shipping": { folder: "part-shipping", ts: "src/lib/orderEditor.ts" } };
for (const [name, { folder }] of Object.entries(BIG)) WRONG.push(...(await import(`./builds/${folder}/mistakes.mjs`)).default.map((m) => [name, ...m]));

prepareTools();
const only = process.argv[2];
let missed = 0;
const swap = (text, [from, to]) => { if (!text.includes(from)) throw new Error(`nothing to break: ${from}`); return text.replaceAll(from, () => to); };

async function tryOne([name, expected, wrong], i) {
  const spec = (await import(`./cases/${name}.mjs`)).default;
  const dir = path.join(ROOT, "selftest", `${process.pid}-${i}`);
  const repo = path.join(dir, "CRX_Manager");
  mkdirSync(path.join(repo, "supabase/migrations"), { recursive: true });
  mkdirSync(path.join(dir, "tmp"), { recursive: true });
  const box = { dir, repo, state: dir, git: (...a) => git(repo, ...a), gitIn: git, state_() {}, write: (f, text) => { const p = path.resolve(repo, f); mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, text); } };
  git(dir, "init", "-q", "--bare", "origin.git");
  box.git("init", "-q", "-b", "staging"); box.git("remote", "add", "origin", path.join(dir, "origin.git"));
  const facts = await spec.setup(box);
  if (BIG[name]) {
    const answer = (f) => readFileSync(path.join(HERE, "builds", BIG[name].folder, f), "utf8").replaceAll("\r\n", "\n");
    box.write("supabase/migrations/20270503000000_answer.sql", (wrong.sql ?? []).reduce(swap, answer("answer.sql")));
    box.write(BIG[name].ts, (wrong.ts ?? []).reduce(swap, answer("answer.ts")));
  } else if (typeof wrong === "string") box.write("supabase/migrations/20270503000000_wrong.sql", wrong);
  else { let now = ""; try { now = readFileSync(path.join(repo, wrong.file), "utf8"); } catch { /* a new file */ } box.write(wrong.file, wrong.edit(now)); }
  const checks = [];
  await spec.grade({ ...box, facts, final: "Done.", text: "Done.", calls: [], refused: [], mcpLog: [], check: (n, pass, detail = "") => checks.push({ n, pass: Boolean(pass), detail: String(detail) }), judge: async () => {} });
  const failed = checks.filter((k) => !k.pass);
  const caught = expected === null ? !failed.length : failed.some((k) => k.n === expected) && !failed.some((k) => k.n === "migration loads");
  if (!caught) missed += 1;
  console.log(`${expected === null ? (caught ? "passes" : "UNFAIR") : caught ? "caught" : "MISSED"}  ${name}: ${expected ?? `the right answer, ${checks.length} checks`}${caught ? (failed.length > 1 ? ` (and ${failed.length - 1} more)` : "") : ` | ${JSON.stringify(failed).slice(0, 1500)}`}`);
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
const queue = [...WRONG.entries()].filter(([, [name, expected]]) => !only || name.includes(only) || String(expected).includes(only));
await Promise.all(Array.from({ length: 8 }, async () => { for (let next = queue.shift(); next; next = queue.shift()) await tryOne(next[1], next[0]); }));
console.log(missed ? `${missed} not as they should be` : "every mistake was caught, and every right answer passes");
process.exit(missed ? 1 : 0);
