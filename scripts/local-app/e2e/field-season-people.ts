import { randomUUID } from 'node:crypto';
import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import { localSql } from './local-db';

// Shared by the field season rehearsal specs: the invented people, farms and products of one run, one browser window per
// person, and the business steps each role does through its own screen. SQL here only sets up people and stock and reads results.

export const PHONE = { width: 390, height: 844 };
export const TABLET = { width: 820, height: 1180 };
export const DESKTOP = { width: 1440, height: 900 };
const VIEW = { admin: DESKTOP, rep: DESKTOP, otherRep: DESKTOP, mixer: TABLET, applicator: PHONE, driver: PHONE } as const;
export type Role = keyof typeof VIEW;
export interface Person { id: string; name: string; email: string }

export const asOwner = (sql: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`);
/** SQL as a signed-in person, the way the API runs it. Only for questions about who may read or do something. */
export const asPerson = (who: Person, sql: string) => localSql(`BEGIN;
  SELECT set_config('request.jwt.claims','{"sub":"${who.id}","role":"authenticated"}',true) \\g /dev/null
  SELECT set_config('request.jwt.claim.sub','${who.id}',true) \\g /dev/null
  SET LOCAL ROLE authenticated;
  ${sql}
  ROLLBACK;`);
const quoted = (text: string) => text.replaceAll("'", "''");

/** The run's own staff, with the local admin's password. The admin itself is the saved local login. */
export function makePeople(tag: string): Record<Role, Person> {
  const adminEmail = process.env.LOCAL_TEST_EMAIL!;
  const admin = localSql(`SELECT id FROM public.profiles WHERE email = '${quoted(adminEmail)}' AND role = 'admin';`);
  expect(admin).toMatch(/^[0-9a-f-]{36}$/);
  const person = (name: string): Person => { const id = randomUUID(); return { id, name: `${name} ${tag}`, email: `${id}@fixture.example.test` }; };
  const made = { rep: person('Riley Rep'), otherRep: person('Oakley Otherrep'), mixer: person('Morgan Mixer'), applicator: person('Avery Applicator'), driver: person('Dana Driver') };
  const roles = { rep: 'sales_rep', otherRep: 'sales_rep', mixer: 'applicator', applicator: 'applicator', driver: 'driver' };
  localSql(`BEGIN; SET LOCAL request.jwt.claim.sub = '${admin}';
    ${(Object.keys(made) as (keyof typeof made)[]).map((key) => `INSERT INTO auth.users (id, instance_id, email, encrypted_password, aud, role, email_confirmed_at,
        confirmation_token, recovery_token, email_change, email_change_token_new, raw_user_meta_data, created_at, updated_at)
      SELECT '${made[key].id}', instance_id, '${made[key].email}', encrypted_password, aud, role, now(), '', '', '', '', '{"role":"${roles[key]}"}'::jsonb, now(), now()
        FROM auth.users WHERE id = '${admin}';
      UPDATE public.profiles SET full_name = '${made[key].name}', role = '${roles[key]}', is_active = true WHERE id = '${made[key].id}';`).join('\n')}
    COMMIT;`);
  // A new test database lists its logins wrongly in the staff name list; the screens read whose job it is from there.
  const ids = Object.values(made).map((p) => `'${p.id}'`).join(',');
  asOwner(`UPDATE public.profile_public_directory d SET role = p.role, is_active = p.is_active, full_name = p.full_name FROM public.profiles p WHERE p.id = d.id AND d.id IN (${ids});`);
  expect(localSql(`SELECT count(*) FROM public.profile_public_directory WHERE is_active AND id IN (${ids});`)).toBe('5');
  return { ...made, admin: { id: admin, name: 'admin', email: adminEmail } };
}
/** A freshly built copy has no field billing start date, and without one no invoice can be made. Set by the admin's own action; a date already there stays. */
export function ensureBillingStart(admin: Person) {
  const shown = localSql("SELECT updated_at FROM public.app_settings WHERE setting_key = 'field_billing_start_date' AND setting_value = '';");
  if (shown) localSql(`BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${admin.id}","role":"authenticated"}', true) \\g /dev/null
    SET LOCAL ROLE authenticated; SELECT public.set_field_billing_start_date('2026-12-05', '${shown}', '${randomUUID()}') \\g /dev/null
    COMMIT;`);
  expect(localSql("SELECT setting_value <> '' FROM public.app_settings WHERE setting_key = 'field_billing_start_date';")).toBe('t');
}
/** The run's staff can no longer sign in; their jobs and records keep their names. */
export const retirePeople = (people: Record<Role, Person>) => asOwner(`UPDATE public.profiles SET is_active = false
  WHERE email LIKE '%@fixture.example.test' AND id IN (${Object.values(people).map((p) => `'${p.id}'`).join(',')});`);

export interface Email { to: string; subject: string; html: string }
/** One signed-in window per person, each at the size that person works at. Every email request is caught in the browser: none leaves. */
export function windows(browser: Browser, people: Record<Role, Person>, baseURL: string) {
  const open = new Map<Role, Page>();
  const emails: Email[] = [];
  const as = async (role: Role): Promise<Page> => {
    const known = open.get(role);
    if (known) return known;
    const context = await browser.newContext({ baseURL, viewport: VIEW[role] });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
    await page.route('**/functions/v1/**', async (route) => {
      if (route.request().method() === 'POST' && route.request().url().includes('/send-email')) emails.push(route.request().postDataJSON() as Email);
      await route.fulfill({ json: { success: true }, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    });
    await page.goto('/login');
    await page.locator('#email').fill(people[role].email);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.locator('button[type="submit"]').click();
    await expect(page).not.toHaveURL(/login/);
    open.set(role, page);
    return page;
  };
  const close = async () => { for (const page of open.values()) await page.context().close(); open.clear(); };
  return { as, close, emails, open };
}
export type Windows = ReturnType<typeof windows>;

export interface Product { id: string; name: string }
export interface Farm { id: string; name: string }
export interface World { tag: string; home: Farm; lake: Farm; weed: Product; wet: Product; rig: string; service: string; crew: string }

/** Two farms, two products (Weedout $12.35, Wetter $8.53, both costing less; 1,000 gal each), a rig, a $8.75 spray service and a loader. */
export function makeWorld(tag: string, by: Person, weedPrice = 12.35, seller?: Person): World {
  const farm = (name: string): Farm => ({ id: randomUUID(), name: `${name} ${tag} (invented)` });
  const product = (name: string): Product => ({ id: randomUUID(), name: `${name} ${tag}` });
  const w: World = { tag, home: farm('Home Farm'), lake: farm('Lake Farm'), weed: product('Weedout'), wet: product('Wetter'), rig: `Rig ${tag}`, service: `Ground spray ${tag}`, crew: `Lee Loader ${tag}` };
  const [rig, crew] = [randomUUID(), randomUUID()];
  const split = seller ? `'${JSON.stringify({ splits: [{ recipient: seller.name, recipient_user_id: seller.id, percentage: 100 }] })}'::jsonb` : 'NULL';
  asOwner(`INSERT INTO public.customers(id,farm_name,is_active,assigned_tier,email,default_commission_split) VALUES ('${w.home.id}','${w.home.name}',true,1,'home-${tag}@fixture.example.test',${split}),('${w.lake.id}','${w.lake.name}',true,1,'lake-${tag}@fixture.example.test',NULL);
    INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup) VALUES
      ('${w.weed.id}','${w.weed.name}','liquid','Gal','Gal','gal',5,${weedPrice},${weedPrice + 1},${weedPrice + 2},true,false),
      ('${w.wet.id}','${w.wet.name}','liquid','Gal','Gal','gal',3,8.53,9.53,10.53,true,false);
    INSERT INTO public.application_services(id,name,default_rate_per_acre_cents,cost_per_acre_cents,is_active,bills_customer) VALUES ('${randomUUID()}','${w.service}',875,500,true,true);
    INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${rig}','${w.rig}','ground','active');
    INSERT INTO public.ground_crews(id,name,created_by) VALUES ('${crew}','Crew ${tag}','${by.id}');
    INSERT INTO public.ground_crew_members(crew_id,name,is_active) VALUES ('${crew}','${w.crew}',true);`);
  localSql(`INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order) VALUES
    ('${w.weed.id}','Main Warehouse',1000,0,0),('${w.wet.id}','Main Warehouse',1000,0,0);`);
  return w;
}

export interface FieldPlot { id: string; name: string; acres: number }
export function makeField(w: World, name: string, acres: number, payers: [Farm, number][] = [[w.home, 100]]): FieldPlot {
  const plot = { id: randomUUID(), name: `${name} ${w.tag}`, acres };
  const version = randomUUID();
  asOwner(`INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${plot.id}','${w.home.id}','${plot.name}',${acres},true,'IA');
    INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${version}','${plot.id}',1,'2026-01-01');
    INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES
      ${payers.map(([p, pct]) => `('${version}','${p.id}',${pct * 1_000_000},${pct * 1_000_000})`).join(',')};
    INSERT INTO public.field_billing_defaults(field_id,customer_id,split_pct,is_primary) VALUES
      ${payers.map(([p, pct], i) => `('${plot.id}','${p.id}',${pct},${i === 0})`).join(',')};`);
  return plot;
}

export const setBatchStock = (on: boolean) => localSql(`UPDATE public.app_settings SET setting_value='${on}' WHERE setting_key='field_batch_stock_enabled';`);
export const readBatchStock = () => localSql(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`) === 'true';
export const onHand = (p: Product) => Number(localSql(`SELECT quantity_available FROM public.inventory WHERE product_id='${p.id}' AND location='Main Warehouse';`));

// ---------------------------------------------------------------- the rep schedules

export interface Line { product: Product; rate: string; rateUnit?: string }
export interface Job { id: string; number: string }
/** The rep's New Job screen, from the farm to Save Job. Prices are the ones the screen fills in. */
export async function schedule(page: Page, w: World, plan: { fields: [FieldPlot, number][]; lines: Line[]; applicator: Person; gpa: number; rig?: string }): Promise<Job> {
  await page.goto(`/jobs/new?customer_id=${w.home.id}`);
  await expect(page.getByRole('heading', { name: /New Job/ })).toBeVisible();
  const details = page.locator('#job-details');
  await details.locator('div:has(> label:text-is("Applicator")) select').selectOption({ label: `${plan.applicator.name} (applicator)` });
  await details.locator('div:has(> label:text-is("Vehicle")) select').selectOption({ label: `${plan.rig ?? w.rig} (ground)` });
  await details.locator('div:has(> label:text-is("Application Service")) select').selectOption({ label: `${w.service} ($8.75/ac default)` });
  for (const [i, [plot, acres]] of plan.fields.entries()) {
    await page.getByRole('button', { name: 'Add Field', exact: true }).click();
    const last = page.getByPlaceholder('Select field...').last();
    await last.fill(plot.name);
    await page.getByRole('option', { name: plot.name }).click();
    await page.locator('div:has(> label:text-is("Acres")) input').nth(i).fill(String(acres));
  }
  for (const [i, line] of plan.lines.entries()) {
    await page.getByRole('button', { name: 'Add Chemical' }).click();
    const row = page.locator('#job-chemicals div.space-y-3 > div.border.rounded-lg').nth(i);
    await row.getByPlaceholder('Select product...').fill(line.product.name);
    await page.getByRole('option', { name: new RegExp(line.product.name) }).first().click();
    await row.locator('div:has(> label:text-is("Unit")) select').selectOption('Gal');
    await row.locator('div:has(> label:text-is("Rate Unit")) select').selectOption(line.rateUnit ?? 'Gal');
    // After the unit: changing a rate's unit clears the rate, and the screen says so.
    await row.locator('div:has(> label:text-is("Rate/ac")) input').fill(line.rate);
  }
  await page.locator('#job-loader').getByPlaceholder('e.g. 15').fill(String(plan.gpa));
  const reply = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/rpc/save_job'));
  await page.getByRole('button', { name: /^Save Job/ }).click();
  const saved = await reply;
  expect(saved.ok(), await saved.text()).toBe(true);
  await expect(page).toHaveURL(/\/jobs\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('button', { name: 'Save Changes' })).toBeVisible();
  const id = page.url().split('/').at(-1)!;
  return { id, number: localSql(`SELECT job_number FROM public.jobs WHERE id='${id}';`) };
}

// ---------------------------------------------------------------- the mixer, on the tablet

export const tankCode = (load: string) => `Tank ${load.slice(0, 6).toUpperCase()}`;
/** Mixes one tank for one job and confirms it. `amounts` are typed beside the product's own name. Returns the tank's id. */
export async function mixTank(page: Page, w: World, job: Job, tank: { amounts: [Product, string][]; mixed: string; water: string; carriedIn?: number }): Promise<string> {
  // A mixer leaves the last tank's receipt with "Back to jobs"; without that the tablet shows that tank again first.
  const back = page.getByRole('button', { name: 'Back to jobs' });
  if (await back.isVisible()) await back.click();
  await page.goto('/mixer');
  await page.getByLabel(`Mix for ${job.number}`).check();
  await page.getByRole('button', { name: /Mix a load for 1 job/ }).click();
  await expect(page.getByRole('heading', { name: 'Confirm load' })).toBeVisible();
  for (const [product, amount] of tank.amounts) await inputRow(page, product).getByLabel('Tank amount').fill(amount);
  if (tank.carriedIn) await expect(page.getByText(new RegExp(`${tank.carriedIn} gal carried in from its last load`))).toBeVisible();
  await page.getByRole('button', { name: /Mixed by/ }).first().click();
  await page.getByRole('option', { name: w.crew }).click();
  await page.getByLabel('Gallons mixed now (not counting carry-in)').fill(tank.mixed);
  await page.getByLabel('Water gallons').fill(tank.water);
  const reply = page.waitForResponse((r) => r.url().includes('/rpc/confirm_field_load'));
  await page.getByRole('button', { name: 'Confirm load' }).click();
  const answer = await reply;
  expect(answer.ok(), await answer.text()).toBe(true);
  await expect(page.getByText(new RegExp(`^Tank [0-9A-F]{6} on ${w.rig}$`))).toBeVisible();
  return (answer.request().postDataJSON() as { p_load_id: string }).p_load_id;
}
/** Moves a tank's mixing time back, for a pass sprayed on an earlier day: the phone refuses a start before the tank was mixed. */
export const mixedDaysAgo = (load: string, days: number) => asOwner(`UPDATE public.field_loads SET confirmed_at = confirmed_at - interval '${days} days' WHERE id='${load}';`);
/** The tank counts as mixed at 8 AM Central that many days ago, so a pass entered later that day fits at any hour the test runs. */
export const mixedMorningDaysAgo = (load: string, days: number) => asOwner(`UPDATE public.field_loads SET confirmed_at = ((now() AT TIME ZONE 'America/Chicago')::date - ${days} + time '08:00') AT TIME ZONE 'America/Chicago' WHERE id='${load}';`);
/** A tank row of the mixer's form, by the product picked in it. */
export function inputRow(page: Page, product: Product): Locator {
  return page.getByRole('listitem').filter({ has: page.getByLabel('Tank amount') }).filter({ has: page.locator(`input[value="${product.name}"]`) });
}

// ---------------------------------------------------------------- the applicator, on the phone

export interface Pass {
  plot: FieldPlot; acres: string; tank: string; gpa?: string; crew?: string;
  /** datetime-local values; left out, "Now" is pressed for the start. */
  start?: string; finish?: string;
  end: 'Load not finished yet' | 'Ran dry' | 'Gallons left, staying in the tank' | 'Gallons left, moved to a tote'; gallonsLeft?: string;
  pause?: { left: string; note: string }; fieldFinished?: boolean;
}
export async function openPhoneJob(page: Page, job: Job) {
  await page.goto('/applicator-phone');
  await page.getByRole('button', { name: new RegExp(job.number) }).click();
}
export async function fillPass(page: Page, pass: Pass) {
  await page.getByRole('button', { name: new RegExp(pass.plot.name) }).click();
  await expect(page.getByRole('heading', { name: "Today's work entry" })).toBeVisible();
  if (pass.start) await page.getByLabel('Start time').fill(pass.start);
  else await page.getByRole('button', { name: 'Now' }).first().click();
  if (pass.finish) await page.getByLabel('Finish time').fill(pass.finish);
  await page.getByLabel('Load and revision 1').click();
  await page.getByRole('option', { name: new RegExp(tankCode(pass.tank), 'i') }).last().click();
  await page.getByLabel('Acres for load 1', { exact: true }).fill(pass.acres);
  if (pass.gpa) await page.getByLabel('Gallons per acre sprayed', { exact: true }).fill(pass.gpa);
  await page.getByRole('checkbox', { name: 'I sprayed at this rate.' }).check();
  await page.getByRole('checkbox', { name: pass.crew ? new RegExp(pass.crew) : 'No ground crew on this pass' }).check();
  await page.getByLabel('When this load finished').click();
  await page.getByRole('option', { name: pass.end }).click();
  if (pass.gallonsLeft) await page.getByLabel('Gallons left', { exact: true }).fill(pass.gallonsLeft);
  await page.getByLabel('Wind speed (mph)').fill('6');
  if (pass.pause) {
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByLabel('Acres left').fill(pass.pause.left);
    await page.getByLabel('Resume note').fill(pass.pause.note);
  }
  if (pass.fieldFinished) await page.getByRole('checkbox', { name: 'I confirm the field is finished.' }).check();
}
export async function savePass(page: Page) {
  await page.getByRole('button', { name: 'Save work entry' }).click();
  await expect(page.getByText(/^Work entry saved\./).first()).toBeVisible();
}
export async function markDone(page: Page, job: Job) {
  await openPhoneJob(page, job);
  await page.getByRole('button', { name: 'Job done' }).click();
  await expect(page.getByText(`${job.number} marked ready for review.`)).toBeVisible();
}

// ---------------------------------------------------------------- the office

export const review = (page: Page) => page.locator('section', { has: page.getByRole('heading', { name: 'Field work review' }) });
export const billing = (page: Page) => page.locator('#job-billing');
export async function openReview(page: Page, job: Job): Promise<Locator> {
  await page.goto(`/jobs/${job.id}`);
  await expect(review(page).getByRole('heading', { name: 'Planned and actual product' })).toBeVisible({ timeout: 30_000 });
  return review(page);
}
export async function closeJob(page: Page, job: Job) {
  const panel = await openReview(page, job);
  await panel.getByRole('button', { name: 'Close job' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Close job' }).click();
  await expect(page.getByText('Job closed. Spray records written.')).toBeVisible();
}
export async function openBilling(page: Page, job: Job): Promise<Locator> {
  await page.goto(`/jobs/${job.id}?tab=billing`);
  const panel = billing(page);
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await expect(panel).toHaveAttribute('aria-busy', 'false');
  return panel;
}
export async function makeInvoices(page: Page, count: number, total: string) {
  const name = count === 1 ? 'Make invoice' : `Make ${count} invoices`;
  await billing(page).getByRole('button', { name }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(total).first()).toBeVisible();
  await dialog.getByRole('button', { name }).click();
  await expect(page.getByText(count === 1 ? /^Invoice \S+ made\.$/ : `${count} invoices made.`)).toBeVisible();
}
/** Each farm's price is its own quote's or its level's, not the job screen's, so a rep has none to save or choose before the bill. */
export async function expectPriced(page: Page) {
  await expect(billing(page).getByRole('button', { name: /^Make (\d+ )?invoices?$/ })).toBeEnabled({ timeout: 30_000 });
  await expect(billing(page).getByRole('button', { name: /^Save (price|all)/ })).toHaveCount(0);
  await expect(billing(page).getByText('Before this job can be billed')).toHaveCount(0);
}
export async function startCorrection(page: Page, reason: string) {
  await review(page).getByRole('button', { name: 'Correct job' }).click();
  await page.getByPlaceholder('Reason (required)').fill(reason);
  await page.getByRole('button', { name: 'Start correction' }).click();
  await expect(page.getByText('Correction started.')).toBeVisible();
}
export async function editPassAcres(page: Page, field: string, acres: string) {
  await review(page).getByRole('button', { name: new RegExp(`^Edit pass ${field}`) }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Acres sprayed').fill(acres);
  await dialog.getByRole('button', { name: 'Save pass' }).click();
  await expect(page.getByText('Pass changed.')).toBeVisible();
}
/** Says of each pass marked as a possible duplicate that it is a pass of its own. */
export async function keepPasses(page: Page, passes: number) {
  const marked = review(page).getByText('Possible Duplicate');
  for (let left = passes; left > 0; left -= 1) {
    await expect(marked).toHaveCount(left);
    await review(page).getByRole('button', { name: /^Keep pass / }).first().click();
  }
  await expect(marked).toHaveCount(0);
}
export async function finishCorrection(page: Page) {
  await expect(review(page).getByRole('button', { name: 'Finish correction' })).toBeEnabled({ timeout: 30_000 });
  await review(page).getByRole('button', { name: 'Finish correction' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Finish correction' }).click();
  await expect(page.getByText('Correction finished.')).toBeVisible();
}

/** The Unbilled list's row for a job, after the list has loaded. */
export async function unbilledRow(page: Page, job: Job): Promise<Locator> {
  await page.goto('/field-invoices?tab=unbilled');
  await expect(page.getByRole('heading', { name: 'Completed jobs — not billed' })).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState('networkidle');
  return page.getByRole('row').filter({ hasText: job.number });
}
/** What Season Reports shows for this season: acres by field of a job, and tank gallons of a product. */
export async function seasonReports(page: Page, job: Job, products: Product[]) {
  await page.goto('/field-season-reports');
  await expect(page.getByRole('heading', { name: 'Season Reports' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  const acres = await page.locator('table').first().getByRole('row').filter({ hasText: job.number }).allInnerTexts();
  const totals = (await page.locator('#acres-acres-by-grower').innerText()).replace(/\s+/g, ' ');
  await page.getByRole('tab', { name: 'Blend report' }).click();
  await expect(page.getByText(/product lines? from/)).toBeVisible();
  const blend: string[] = [];
  for (const p of products) blend.push(...await page.locator('table').first().getByRole('row').filter({ hasText: p.name }).allInnerTexts());
  const tidy = (rows: string[]) => rows.map((r) => r.replace(/\s*\n?\t\s*/g, ' | ').replace(/\s+/g, ' '));
  return { acres: tidy(acres), blend: tidy(blend), acresOf: (farm: Farm) => totals.match(new RegExp(`${farm.name.replace(/[()]/g, '\\$&')} ([\\d.,]+) ac`))?.[1] };
}

// ---------------------------------------------------------------- what the database holds

/** Live invoices of a job: farm, cents, and each line's description, quantity and cents. */
export const invoicesOf = (job: Job) => JSON.parse(localSql(`SELECT coalesce(jsonb_agg(x ORDER BY (x->>'cents')::bigint DESC), '[]') FROM (
  SELECT jsonb_build_object('farm', c.farm_name, 'status', i.status, 'cents', i.total_amount_cents, 'lines', (SELECT jsonb_agg(jsonb_build_array(
      coalesce(p.product_name, 'service'), trim_scale(l.quantity)::text, l.unit_price_cents, l.extended_cents) ORDER BY p.product_name NULLS LAST)
      FROM public.invoice_items l LEFT JOIN public.products p ON p.id = l.product_id WHERE l.invoice_id = i.id)) x
  FROM public.invoices i JOIN public.customers c ON c.id = i.customer_id WHERE i.job_id = '${job.id}' AND i.deleted_at IS NULL AND i.status <> 'cancelled') y;`)) as
  { farm: string; status: string; cents: number; lines: [string, string, number, number][] }[];
/** The filed spray records of a job: day, acres, and gallons of each product. */
export const recordsOf = (job: Job) => JSON.parse(localSql(`SELECT coalesce(jsonb_agg(jsonb_build_object('day', r.application_date, 'acres', r.total_acres, 'products', r.product_data) ORDER BY r.start_at, r.total_acres DESC), '[]')
  FROM public.application_records r WHERE r.source_type = 'job' AND r.source_id = '${job.id}';`)) as { day: string; acres: number; products: Record<string, unknown>[] }[];
/** Stock movements of a product, oldest first. */
export const moves = (p: Product) => localSql(`SELECT coalesce(string_agg((CASE WHEN t.from_location IS NOT NULL THEN '-' ELSE '+' END) || trim_scale(t.quantity), ' ' ORDER BY t.created_at, t.id), '')
  FROM public.inventory_transactions t WHERE t.product_id = '${p.id}';`);
export const statusOf = (job: Job) => localSql(`SELECT status || ' ' || stock_path FROM public.jobs WHERE id='${job.id}';`);
/** Planned day for a datetime-local box: `days` before today at the given Central hour. */
export function centralDay(days = 0): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(Date.now() - days * 86_400_000));
}
