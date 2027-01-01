import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { localSql } from './local-db';

// Billing a tank-stock spray job, seen in a real browser: every open question and the control that answers it, the start date,
// two payers' invoices made with the first answer lost, the invoice page, posting, sending back, usage changed after a
// correction, a job that cannot be billed and why, and what a sales rep sees. Phone, tablet and computer widths. Invented data
// only; the local login plays each role and is put back, with the batch switch, afterwards. The start date is set through the
// screen on a fresh database; once a job is billed it is fixed, so a second run on the same database keeps it.
const email = process.env.LOCAL_TEST_EMAIL!;
const login = email.replaceAll("'", "''");
const PHONE = { width: 375, height: 812 };
const TABLET = { width: 820, height: 1180 };
const DESKTOP = { width: 1440, height: 900 };
const WIDTHS = [360, 375, 390, 430, 820, 1180, 1280, 1440];

const asUser = (actor: string, sql: string) => localSql(`BEGIN;
  SELECT set_config('request.jwt.claims','{"sub":"${actor}","role":"authenticated"}',true) \\g /dev/null
  SELECT set_config('request.jwt.claim.sub','${actor}',true) \\g /dev/null
  SET LOCAL ROLE authenticated;
  ${sql}
  COMMIT;`);
const asOwner = (sql: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`);
const setRole = (actor: string, role: string) => asOwner(`UPDATE public.profiles SET role = '${role}' WHERE id = '${actor}';`);

interface Job { job: string; number: string; load: string; weed: string; weedName: string; wetName: string; service: string; north: string; south: string; home: string; lake: string }
interface Shape { day: number; weedList?: number; questions?: boolean; dry?: boolean }

/** A quote sent Nov 1, 2026, with one Firm section that names no field, so it is for all of the farm's fields. */
function firmQuote(actor: string, name: string, farm: string, product: string, price: number) {
  const [quote, section, item] = [randomUUID(), randomUUID(), randomUUID()];
  const sent = JSON.stringify({ quote: { customer_id: farm }, sections: [{ section_name: 'Spray', field_id: null, items: [{ quote_item_id: item, product_id: product, price_per_unit: price, unit_size: 'Gal' }] }] });
  asOwner(`INSERT INTO public.quotes(id,quote_number,customer_id,created_by,status,created_at,sent_at) VALUES ('${quote}','${name}','${farm}','${actor}','sent','2026-11-01T15:00:00Z','2026-11-01T15:00:00Z');
    INSERT INTO public.quote_sections(id,quote_id,section_name,confidence) VALUES ('${section}','${quote}','Spray','firm');
    INSERT INTO public.quote_items(id,quote_id,section_id,product_id,price_per_unit,unit_size,price_unit) VALUES ('${item}','${quote}','${section}','${product}',${price},'Gal','Gal');
    INSERT INTO public.quote_versions(quote_id,version_number,sent_by,sent_at,restore_trusted_at,snapshot_data) VALUES ('${quote}',1,'${actor}','2026-11-01T15:00:00Z','2026-11-01T15:00:00Z','${sent}'::jsonb);`);
}

/** 40 ac on two fields. North, 30 ac, is Home Farm's; South, 10 ac, is split 25/75 with Lake Farm in Field Setup. Weedout is
 *  planned at 0.15 gal/ac = 6 gal, at $12.00 on the job screen, which is only an estimate: a farm without a Firm quote pays the list price.
 *  With `questions` the tank took 8 gal, Home Farm has two Firm quotes for Weedout at two prices, Wetter has no price anywhere, and South is split 50/50 on the job itself. A `dry` job had its tank mixed and was then ended unsprayed. */
function makeJob(actor: string, tag: string, { day, weedList = 12, questions = false, dry = false }: Shape): Job {
  const id = { home: randomUUID(), lake: randomUUID(), north: randomUUID(), south: randomUUID(), weed: randomUUID(), wet: randomUUID(), rig: randomUUID(),
    job: randomUUID(), weedLine: randomUUID(), wetLine: randomUUID(), load: randomUUID(), crew: randomUUID(), service: randomUUID(), split: randomUUID() };
  const [number, home, lake] = [`FB-${tag}`, `Home Farm ${tag} (invented)`, `Lake Farm ${tag} (invented)`];
  const [weedName, wetName, service] = [`Weedout ${tag}`, `Wetter ${tag}`, `Ground spray ${tag}`];
  asOwner(`INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${id.home}','${home}',true,1),('${id.lake}','${lake}',true,1);
    INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES
      ('${id.north}','${id.home}','North ${tag}',30,true,'IA'),('${id.south}','${id.home}','South ${tag}',10,true,'IA');
    INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${id.split}','${id.south}',1,'2026-01-01');
    INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES
      ('${id.split}','${id.home}',25000000,25000000),('${id.split}','${id.lake}',75000000,75000000);
    INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup)
      VALUES ('${id.weed}','${weedName}','liquid','Gal','Gal','gal',5,${weedList},13,14,true,false),('${id.wet}','${wetName}','liquid','Gal','Gal','gal',5,0,0,0,true,false);
    INSERT INTO public.application_services(id,name,default_rate_per_acre_cents,cost_per_acre_cents,is_active,bills_customer) VALUES ('${id.service}','${service}',875,500,true,true);
    INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${id.rig}','Billing Test Rig ${tag}','ground','active');
    INSERT INTO public.ground_crews(id,name,created_by) VALUES ('${id.crew}','Billing Test Crew ${tag}','${actor}');
    INSERT INTO public.ground_crew_members(crew_id,name,is_active) VALUES ('${id.crew}','Billing Test Mixer ${tag}',true);`);
  localSql(`INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order)
      VALUES ('${id.weed}','Main Warehouse',1000,0,0),('${id.wet}','Main Warehouse',1000,0,0);
    UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season,application_service_id)
      VALUES ('${id.job}','${number}','${id.home}',current_date,'scheduled','${actor}','${id.rig}',40,6.5,'${actor}',public.compute_season(current_date),'${id.service}');
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${id.job}','${id.north}',30,0),('${id.job}','${id.south}',10,1);
    INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse)
      VALUES ('${id.weedLine}','${id.job}','${id.weed}',6,'gal',0.15,'gal',false,500,1200,0,'Main Warehouse')
      ${questions ? `,('${id.wetLine}','${id.job}','${id.wet}',2,'gal',0.05,'gal',false,500,0,1,'Main Warehouse')` : ''};`);
  if (questions) {
    asOwner(`INSERT INTO public.job_field_shares(job_id,field_id,customer_id,split_pct) VALUES ('${id.job}','${id.south}','${id.home}',50),('${id.job}','${id.south}','${id.lake}',50);`);
    for (const [name, price] of [[`FBQ-${tag}`, 11.4], [`FBQ-${tag}-2`, 11.6]] as const) firmQuote(actor, name, id.home, id.weed, price);
  }
  const inputs = JSON.stringify([{ product_id: id.weed, amount: questions ? 8 : 6, unit: 'gal', job_id: id.job, job_chemical_id: id.weedLine },
    ...(questions ? [{ product_id: id.wet, amount: 2, unit: 'gal', job_id: id.job, job_chemical_id: id.wetLine }] : [])]);
  asUser(actor, `SELECT public.confirm_field_load('${id.load}'::uuid,'${id.rig}'::uuid,'Billing Test Mixer ${tag}',260,250,NULL,NULL,
    ARRAY['${id.job}'::uuid],'${inputs}'::jsonb,'confirm-${id.load}') \\g /dev/null`);
  const made = { job: id.job, number, load: id.load, weed: id.weed, weedName, wetName, service, north: `North ${tag}`, south: `South ${tag}`, home, lake };
  if (dry) {
    asUser(actor, `SELECT public.end_field_job_unsprayed('${id.job}'::uuid,'Rained out','dry-${id.job}') \\g /dev/null`);
    return made;
  }
  const rev = localSql(`SELECT current_revision_id FROM public.field_loads WHERE id='${id.load}';`);
  const role = localSql(`SELECT role FROM public.profiles WHERE id='${actor}';`);
  setRole(actor, 'applicator');
  for (const [field, acres, hour] of [[id.north, 30, 15], [id.south, 10, 17]] as const) {
    const body = { field_id: field, applicator_id: actor, vehicle_id: id.rig, carrier_rate_gpa: 6.5,
      start_at: new Date(Date.UTC(2026, 11, day, hour)).toISOString(), end_at: new Date(Date.UTC(2026, 11, day, hour + 1)).toISOString(),
      segments: [{ load_id: id.load, sprayed_revision_id: rev, observed_revision_id: rev, applied_acres: acres }] };
    const gauge = field === id.south ? `'${JSON.stringify({ load_id: id.load, observed_revision_id: rev, leftover_gallons: 0, disposition: 'ran_dry' })}'::jsonb` : 'NULL';
    asUser(actor, `SELECT public.save_field_work_pass('${id.job}'::uuid,'${JSON.stringify(body)}'::jsonb,NULL,NULL,${gauge},'pass-${field}') \\g /dev/null`);
  }
  asUser(actor, `SELECT public.set_field_job_done('${id.job}'::uuid,true,'done-${id.job}') \\g /dev/null`);
  setRole(actor, role);
  asUser(actor, `SELECT public.close_field_job('${id.job}'::uuid,'close-${id.job}') \\g /dev/null`);
  return made;
}

/** The unbilled list says why the two jobs are not billed, without a way to bill them, and still opens them. */
async function expectHeld(page: Page, early: Job, dry: Job) {
  await page.goto('/field-invoices?tab=unbilled');
  const row = (j: Job) => page.getByRole('row').filter({ hasText: j.number });
  await expect(row(early)).toContainText('Before CRX billing', { timeout: 30_000 });
  await expect(row(early)).toContainText('First sprayed Dec 1, 2026');
  await expect(row(dry)).toContainText('Nothing was sprayed');
  for (const j of [early, dry]) await expect(row(j).getByRole('button')).toHaveCount(0);
}

/** Someone else chooses what the job bills of Weedout. */
const chooseWeedAmount = (actor: string, j: Job, choice: 'planned' | 'actual') => asUser(actor, `SELECT public.decide_field_job_product('${j.job}'::uuid,'${j.weed}'::uuid,'${choice}',
  (SELECT p->>'state' FROM jsonb_array_elements(public.get_field_job_usage('${j.job}'::uuid)->'products') p WHERE p->>'product_id'='${j.weed}'),NULL,NULL,'weed-${randomUUID()}') \\g /dev/null`);

/** The database does what the first request asks, but its answer never arrives. Returns what each request sent. */
async function loseFirstAnswer(page: Page, rpc: string): Promise<(string | null)[]> {
  const sent: (string | null)[] = [];
  await page.route(`**/rest/v1/rpc/${rpc}`, async (route) => {
    sent.push(route.request().postData());
    if (sent.length > 1) return route.continue();
    await route.fetch();
    return route.abort('connectionreset');
  });
  return sent;
}
/** All that can be done is send the same request again, or close. */
async function expectFrozen(dialog: Locator) {
  await expect(dialog.getByText(/No answer came back/)).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: /Reason/ })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: /^(Cancel|Make|Send back)/ })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Try again' })).toBeEnabled();
}

const billing = (page: Page) => page.locator('#job-billing');
async function openBilling(page: Page, j: Job): Promise<Locator> {
  await page.goto(`/jobs/${j.job}?tab=billing`);
  const panel = billing(page);
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await expect(panel).toHaveAttribute('aria-busy', 'false');
  return panel;
}
async function noSidewaysScroll(page: Page, where: string) {
  const before = page.viewportSize()!;
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    const over = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await expect.soft.poll(over, { message: `${where} at ${width}px` }).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize(before);
}
/** The same view at each width; a dialog is shown as the whole window. */
async function shoot(page: Page, target: Locator | null, out: string, name: string) {
  for (const [label, size] of [['desktop', DESKTOP], ['tablet', TABLET], ['phone', PHONE]] as const) {
    await page.setViewportSize(size);
    await target?.scrollIntoViewIfNeeded();
    await (target ?? page).screenshot({ path: `${out}/${name}-${label}.png` });
  }
  await page.setViewportSize(DESKTOP);
}
const invoicesOf = (j: Job, status: string) => Number(localSql(`SELECT count(*) FROM public.invoices WHERE job_id='${j.job}' AND status='${status}' AND deleted_at IS NULL;`));

test('a tank-stock job is billed, posted, sent back and billed again; a rep sees what they may do', async ({ page }) => {
  test.setTimeout(900_000);
  const out = process.env.WALK_OUT ?? test.info().outputPath();
  mkdirSync(out, { recursive: true });
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${login}';`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  const startRole = localSql(`SELECT role FROM public.profiles WHERE id = '${actor}';`);
  const startDenied = localSql(`SELECT quote_nullable(denied_pages) FROM public.profiles WHERE id = '${actor}';`);
  const startName = localSql(`SELECT full_name FROM public.profiles WHERE id = '${actor}';`);
  const setName = (name: string) => asOwner(`UPDATE public.profiles SET full_name = '${name.replaceAll("'", "''")}' WHERE id = '${actor}';`);
  const batchSwitch = localSql(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`);
  const someoneElse = localSql(`SELECT id FROM public.profiles WHERE role = 'sales_rep' AND id <> '${actor}' ORDER BY id LIMIT 1;`);
  expect(someoneElse).toMatch(/^[0-9a-f-]{36}$/);
  const fresh = localSql(`SELECT count(*) FROM public.field_job_billings;`) === '0';
  const run = randomUUID().slice(0, 6).toUpperCase();
  try {
    setRole(actor, 'admin');
    setName('Olive Office (invented)');
    if (fresh) asOwner(`UPDATE public.app_settings SET setting_value='', updated_at=now() WHERE setting_key='field_billing_start_date';`);
    const main = makeJob(actor, `${run}-A`, { day: 8, questions: true });
    const early = makeJob(actor, `${run}-B`, { day: 1, questions: true });
    const cheap = makeJob(actor, `${run}-C`, { day: 9, weedList: 4 });
    const dry = makeJob(actor, `${run}-D`, { day: 9, dry: true });

    await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
    await page.setViewportSize(DESKTOP);
    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.locator('button[type="submit"]').click();
    await expect(page).not.toHaveURL(/login/);

    // ---- The unbilled list leads to the job's billing ----
    await page.goto('/field-invoices?tab=unbilled');
    await expect(page.getByRole('button', { name: `Open billing: ${main.number}` })).toBeVisible({ timeout: 30_000 });
    await shoot(page, null, out, '01-unbilled-list');
    await page.getByRole('button', { name: `Open billing: ${main.number}` }).click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${main.job}\\?tab=billing`));

    // ---- Every open question, each with its control ----
    let panel = await openBilling(page, main);
    await expect(panel.getByText('Before this job can be billed')).toBeVisible();
    await expect(panel.getByText(`${main.weedName}: choose the amount to bill.`)).toBeVisible();
    await expect(panel.getByText(`${main.weedName}: fix or resend the quote, or choose one price for everyone on the job, because the Firm quotes of ${main.home} do not give one price.`)).toBeVisible();
    await expect(panel.getByText(`${main.wetName}: no price. Set one, or confirm that there is no charge.`)).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Make invoices' })).toBeDisabled();
    await expect(panel.getByText(/[A-Z]{3,}_[A-Z]/)).toHaveCount(0);
    if (fresh) await expect(panel.getByText(/Field billing has no start date yet/)).toBeVisible();
    await shoot(page, panel, out, '02-open-questions');
    await noSidewaysScroll(page, 'open questions');

    await panel.getByRole('button', { name: `Choose amount: ${main.weedName}` }).click();
    let dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /\bBill\b/ }).click();
    await page.getByRole('option', { name: /From the tanks/ }).click();
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // ---- No charge, given for 8 gal while someone else changes the amount: nothing is saved before the change was seen ----
    await panel.getByRole('button', { name: `Choose price: ${main.weedName}` }).click();
    dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Amount on this job: 8 Gal')).toBeVisible();
    await dialog.getByRole('button', { name: /Bill at/ }).click();
    await page.getByRole('option', { name: /No charge/ }).click();
    await dialog.getByRole('textbox', { name: /^Reason/ }).fill('Sample');
    chooseWeedAmount(actor, main, 'planned');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog.getByText(/the amount went from 8 Gal to 6 Gal/)).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    await shoot(page, null, out, '21-changed-under-price');
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(dialog.getByRole('textbox', { name: /^Reason/ })).toHaveValue('Sample');
    await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
    expect(localSql(`SELECT count(*) FROM public.field_job_billing_choices WHERE job_id='${main.job}';`)).toBe('0');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    chooseWeedAmount(actor, main, 'actual');
    panel = await openBilling(page, main);

    await panel.getByRole('button', { name: `Choose price: ${main.weedName}` }).click();
    dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /Bill at/ }).click();
    await page.screenshot({ path: `${out}/03-choose-price-desktop.png` });
    await page.getByRole('option', { name: /\$11\.40 .*Quote FBQ-/ }).click();
    await shoot(page, null, out, '03-price-dialog');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toHaveCount(0);

    await panel.getByRole('button', { name: `Set price: ${main.wetName}` }).click();
    dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /Bill at/ }).click();
    await page.getByRole('option', { name: /No charge/ }).click();
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog.getByText('Enter a reason.')).toBeVisible();
    await dialog.getByRole('textbox', { name: /^Reason/ }).fill('Included in the spray price');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByText('Before this job can be billed')).toHaveCount(0);

    // Weedout 8 gal at $11.40 = $91.20 and 40 ac at $8.75 = $350.00. Lake Farm owes 75% of South's 10 of 40 acres, less the half cent rounding leaves with Home Farm.
    await expect(panel.getByText('All payers').locator('..')).toContainText('$441.20');
    await expect(panel.getByRole('listitem').filter({ hasText: main.lake }).first()).toContainText('$82.72');
    // The job's own split, 50/50, is offered with each payer's dollars, and can be used and dropped again.
    await expect(panel.getByText(`Job total: ${main.home} $358.48, ${main.lake} $82.72`)).toBeVisible();
    await panel.getByRole('button', { name: `Use the job's split on ${main.south}` }).click();
    await expect(panel.getByRole('listitem').filter({ hasText: main.lake }).first()).toContainText('$55.15');
    await panel.getByRole('button', { name: `Use Field Setup on ${main.south}` }).click();
    await expect(panel.getByRole('listitem').filter({ hasText: main.lake }).first()).toContainText('$82.72');

    // ---- The start date, in Settings ----
    if (fresh) {
      await expect(panel.getByRole('button', { name: 'Make invoices' })).toBeDisabled();
      await panel.getByRole('link', { name: 'Set it in Settings' }).click();
      const group = page.getByRole('group', { name: 'Field billing start date' });
      await expect(group).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText('None saved')).toBeVisible();
      await group.getByRole('spinbutton').first().click();
      await page.keyboard.type('12052026');
      const card = page.locator('section', { has: page.getByRole('heading', { name: /^Field job billing/ }) }).last();
      await shoot(page, card, out, '04-start-date');
      await page.getByRole('button', { name: 'Save start date' }).click();
      await page.screenshot({ path: `${out}/04-start-date-confirm.png` });
      await page.getByRole('alertdialog').getByRole('button', { name: 'Set date' }).click();
      await expect(page.getByText('Saved: Dec 5, 2026')).toBeVisible();
      await shoot(page, card, out, '04-start-date-saved');
      await noSidewaysScroll(page, 'settings');
    }

    // ---- The unbilled list, with a start date: what is not billed says why ----
    await expectHeld(page, early, dry);
    await expect(page.getByRole('button', { name: `Open billing: ${main.number}` })).toBeVisible();
    await shoot(page, null, out, '20-unbilled-held');
    await page.getByText(dry.number).click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${dry.job}$`));
    panel = await openBilling(page, dry);
    await expect(panel.getByText('Nothing was sprayed, so there is nothing to bill.')).toBeVisible();
    await expect(panel.getByText(/choose the (amount|price)/)).toHaveCount(0);

    // ---- A job first sprayed before the start date, whose amount and prices nobody settled: it asks nothing ----
    panel = await openBilling(page, early);
    await expect(panel.getByText(/choose the (amount|price)/)).toHaveCount(0);
    await expect(panel.getByText('This job was first sprayed before the field billing start date, so it is not billed in CRX.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Planned and actual product' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^(Choose the amount|Confirm no charge)/ })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Make invoices' })).toBeDisabled();
    await shoot(page, panel, out, '05-before-start-date');

    // ---- Planned and actual cannot load: Billing still shows ----
    await page.route('**/rest/v1/rpc/get_field_job_usage', (route) => route.abort('connectionreset'));
    panel = await openBilling(page, main);
    await expect(page.getByText(/Planned and actual product could not load/)).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Make 2 invoices' })).toBeEnabled();
    await expect(panel.getByText(/could not be checked whether another open job still uses one of these tanks/)).toBeVisible();
    await page.unroute('**/rest/v1/rpc/get_field_job_usage');

    // ---- Make invoices: the first answer is lost after the database did it ----
    panel = await openBilling(page, main);
    await shoot(page, panel, out, '06-ready');
    const made = await loseFirstAnswer(page, 'invoice_field_job');
    await panel.getByRole('button', { name: 'Make 2 invoices' }).click();
    dialog = page.getByRole('dialog');
    await expect(dialog.getByText('$441.20')).toBeVisible();
    // Wetter costs something and is given away, so an admin says why.
    await expect(dialog.getByText(new RegExp(`below cost for ${main.wetName}\\.`))).toBeVisible();
    // The reason given for no charge is there already.
    await expect(dialog.getByRole('textbox', { name: /Reason/ })).toHaveValue('Included in the spray price');
    await shoot(page, null, out, '07-confirm');
    await dialog.getByRole('button', { name: 'Make 2 invoices' }).click();
    await expectFrozen(dialog);
    expect(invoicesOf(main, 'unposted')).toBe(2);
    await shoot(page, null, out, '08-lost-answer');
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText('2 invoices made.')).toBeVisible();
    expect(made).toHaveLength(2);
    expect(made[1]).toBe(made[0]);
    expect(invoicesOf(main, 'unposted')).toBe(2);
    expect(localSql(`SELECT count(*) FROM public.field_job_billings WHERE job_id='${main.job}';`)).toBe('1');

    // ---- The set, and the invoice page ----
    await expect(panel.getByText('You can post them: open one, and posting it posts all 2.')).toBeVisible();
    await expect(panel).toHaveAttribute('aria-busy', 'false');
    await shoot(page, panel, out, '09-billed');
    await noSidewaysScroll(page, 'billed job');
    // The page runs the double-bill check when it opens: two payers' invoices of one billing are not doubles of each other.
    const checked = page.waitForResponse((r) => r.url().includes('/rpc/refresh_watchdog_flags') && r.ok(), { timeout: 30_000 });
    await panel.getByRole('link', { name: /\d/ }).first().click();
    await expect(page.getByText(/These lines are billed from a field job/)).toBeVisible({ timeout: 30_000 });
    await checked;
    await page.waitForLoadState('networkidle');
    await expect(page.getByText(/Possible Double-Bill/i)).toHaveCount(0);
    expect(localSql(`SELECT count(*) FROM public.watchdog_flags WHERE job_id='${main.job}' AND flag_type='double_bill';`)).toBe('0');
    await expect(page.getByText(/Transfer to scheduling/i)).toHaveCount(0);
    await shoot(page, null, out, '10-invoice-page');
    await noSidewaysScroll(page, 'invoice page');
    await page.getByRole('button', { name: 'Post invoice…' }).first().click();
    await page.getByRole('alertdialog').getByRole('button', { name: /^Post (Invoice|anyway)$/ }).click();
    await expect.poll(() => invoicesOf(main, 'posted'), { timeout: 30_000 }).toBe(2);
    await page.getByRole('link', { name: "Open the job's billing" }).click();
    panel = billing(page);
    await expect(panel.getByText(/These invoices are posted\. To send them back/)).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByRole('button', { name: 'Send back' })).toHaveCount(0);
    await shoot(page, panel, out, '11-posted');

    // ---- Unpost. Then the tank reads 6.1 gal, not 8: put in by the database's own correction, not by its screen, which this walk does not check ----
    const group = localSql(`SELECT invoice_group_id FROM public.field_job_billings WHERE job_id='${main.job}';`);
    await panel.getByRole('link', { name: /\d/ }).first().click();
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: /^Unpost/ }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: /^Unpost/ }).click();
    await expect.poll(() => invoicesOf(main, 'unposted'), { timeout: 30_000 }).toBe(2);
    asUser(actor, `SELECT public.start_field_job_correction('${main.job}'::uuid,'Loader typed 8, the scale says 6.1','start-${main.job}') \\g /dev/null`);
    asUser(actor, `SELECT public.correct_field_load('${main.load}'::uuid,(SELECT current_revision_id FROM public.field_loads WHERE id='${main.load}'),'Typed 8, really 6.1',
      (SELECT jsonb_agg(jsonb_build_object('saved_input_id',i.id,'product_id',i.product_id,'amount',CASE WHEN i.product_id='${main.weed}' THEN 6.1 ELSE i.input_amount END,'unit','gal'))
         FROM public.field_load_inputs i WHERE i.revision_id=(SELECT current_revision_id FROM public.field_loads WHERE id='${main.load}')),'fix-${main.job}') \\g /dev/null`);
    panel = await openBilling(page, main);
    await expect(panel.getByText('Usage changed since these were billed')).toBeVisible();
    await expect(panel.getByText(new RegExp(`${main.weedName}: 6\\.5 Gal → `)).first()).toBeVisible();
    await shoot(page, panel, out, '12-usage-changed');
    await noSidewaysScroll(page, 'usage changed');

    // ---- Send back: its first answer is lost too ----
    const sentBack = await loseFirstAnswer(page, 'return_field_job_invoices');
    await panel.getByRole('button', { name: 'Send back' }).click();
    dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('Tank amount was typed wrong');
    await expect(dialog.getByText(/the next bill writes new ones in full/)).toBeVisible();
    await shoot(page, null, out, '13-send-back');
    await dialog.getByRole('button', { name: 'Send back' }).click();
    await expectFrozen(dialog);
    // The first request did it, before anything was sent again.
    expect(localSql(`SELECT string_agg(DISTINCT status, ',') FROM public.invoices WHERE invoice_group_id='${group}';`)).toBe('cancelled');
    await expect(dialog.getByRole('button', { name: 'Try again' })).toBeFocused();
    await shoot(page, null, out, '23-send-back-lost-answer');
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText('Sent back. The job can be fixed and billed again.')).toBeVisible();
    expect(sentBack).toHaveLength(2);
    expect(sentBack[1]).toBe(sentBack[0]);
    expect(localSql(`SELECT string_agg(DISTINCT status, ',') FROM public.invoices WHERE invoice_group_id='${group}';`)).toBe('cancelled');
    await expect(panel.getByText('Billed before (1)')).toBeVisible();
    await expect(panel.getByText(/Tank amount was typed wrong/)).toBeVisible();
    await expect(panel.getByText('A correction is open. Finish it first.')).toBeVisible();
    await shoot(page, panel, out, '14-sent-back');

    // ---- The corrected job is billed again, as a new set ----
    await page.getByRole('button', { name: 'Finish correction' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Finish correction' }).click();
    await expect(page.getByText('Correction finished.')).toBeVisible();
    panel = await openBilling(page, main);
    await panel.getByRole('button', { name: 'Make 2 invoices' }).click();
    dialog = page.getByRole('dialog');
    // The no charge reason is there again, not empty and not what was typed for the set sent back.
    await expect(dialog.getByRole('textbox', { name: /Reason/ })).toHaveValue('Included in the spray price');
    await dialog.getByRole('button', { name: 'Make 2 invoices' }).click();
    await expect(page.getByText('2 invoices made.')).toBeVisible();
    await expect(panel.getByText('Billed before (1)')).toBeVisible();
    await expect(panel.getByText('Usage changed since these were billed')).toHaveCount(0);
    expect(invoicesOf(main, 'unposted')).toBe(2);
    expect(localSql(`SELECT count(*) FROM public.field_job_billings WHERE job_id='${main.job}';`)).toBe('2');
    await shoot(page, panel, out, '19-billed-again');

    // ---- The job's Billing button, pressed as soon as it shows, ends at the Billing part ----
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/jobs/${main.job}`);
    await page.getByRole('button', { name: 'Billing', exact: true }).click();
    await expect(billing(page).getByRole('heading', { name: 'Billing' })).toBeInViewport({ timeout: 30_000 });

    // ---- A sales rep: below cost, and a set with someone else's invoice in it. The job says $12.00, but both farms pay the list's $4.00, under the $5.00 cost ----
    setRole(actor, 'sales_rep');
    await expectHeld(page, early, dry);
    panel = await openBilling(page, cheap);
    await expect(panel.getByText('Below cost').first()).toBeVisible();
    // The price is not the job screen's, so there is none to save first. 6 gal at $4.00 = $24.00 and 40 ac at $8.75 = $350.00.
    await expect(panel.getByRole('button', { name: /^Save (price|all)/ })).toHaveCount(0);
    await expect(panel.getByText('All payers').locator('..')).toContainText('$374.00');
    await expect(panel.getByRole('button', { name: 'Make 2 invoices' })).toBeEnabled({ timeout: 30_000 });
    await shoot(page, panel, out, '15-rep-below-cost-marked');
    await panel.getByRole('button', { name: 'Make 2 invoices' }).click();
    dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Make 2 invoices' }).click();
    await expect(dialog.getByText('Enter a reason.')).toBeVisible();
    await shoot(page, null, out, '16-rep-below-cost');
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('Old stock');
    await dialog.getByRole('button', { name: 'Make 2 invoices' }).click();
    await expect(page.getByText('2 invoices made.')).toBeVisible();
    const [mine, theirs] = localSql(`SELECT string_agg(id::text, ',' ORDER BY total_amount_cents DESC) FROM public.invoices WHERE job_id='${cheap.job}' AND status='unposted';`).split(',');
    asOwner(`UPDATE public.invoices SET salesman_id='${someoneElse}' WHERE id='${theirs}';`);
    panel = await openBilling(page, cheap);
    await expect(panel.getByText("An invoice of this job is under someone else's name, so an admin posts them or sends them back.")).toBeVisible();
    await shoot(page, panel, out, '17-rep-not-all-theirs');
    await page.goto(`/field-invoices/${mine}`);
    await expect(page.getByText("An invoice of this job is under someone else's name, so an admin posts them.")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: 'Post invoice…' })).toHaveCount(0);
    await shoot(page, null, out, '18-rep-invoice-page');
    // The same rep with the Jobs page turned off, and both invoices theirs again: posting does not need that page.
    asOwner(`UPDATE public.profiles SET denied_pages=ARRAY['jobs'] WHERE id='${actor}';`);
    asOwner(`UPDATE public.invoices SET salesman_id='${actor}' WHERE id='${theirs}';`);
    await page.goto('/field-invoices?tab=unbilled');
    const heldRow = page.getByRole('row').filter({ hasText: early.number });
    await expect(heldRow.getByText('Billed on the Jobs page')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: /^Open billing/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'View all' })).toHaveCount(1);
    await heldRow.click();
    await expect(page).toHaveURL(/\/field-invoices/);
    await shoot(page, null, out, '24-list-without-jobs');
    await page.goto(`/field-invoices/${mine}`);
    await expect(page.getByText(/on the Jobs page, which is turned off for you/)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('link', { name: "Open the job's billing" })).toHaveCount(0);
    await shoot(page, null, out, '22-rep-without-jobs');
    await page.getByRole('button', { name: 'Post invoice…' }).first().click();
    await page.getByRole('alertdialog').getByRole('button', { name: /^Post (Invoice|anyway)$/ }).click();
    await expect.poll(() => invoicesOf(cheap, 'posted'), { timeout: 30_000 }).toBe(2);
  } finally {
    setRole(actor, startRole);
    asOwner(`UPDATE public.profiles SET denied_pages=${startDenied} WHERE id='${actor}';`);
    setName(startName);
    localSql(`UPDATE public.app_settings SET setting_value='${batchSwitch}' WHERE setting_key='field_batch_stock_enabled';`);
  }
});
