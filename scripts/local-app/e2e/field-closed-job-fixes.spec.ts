import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { localSql } from './local-db';

// Fixing a tank or a pass on a closed or invoiced field job (#3941), in a real browser. An admin corrects a tank on an
// invoiced job from the job page; on a closed job the office changes a pass's acres, rate and day and adds a missed pass,
// with the reply lost on both; a sales rep is offered neither on an invoiced job. Every result is read from the database.
// The computer is set to a time zone far from Central. Invented data only; the batch switch and the applicator's name are put back afterwards.
// Contract: docs/plans/2026-12-24-field-closed-job-fixes-CONTRACT.md.
const PHONE = { width: 375, height: 812 };
const DESKTOP = { width: 1440, height: 900 };
const WIDTHS = [360, 375, 390, 430, 820, 1180, 1440];
test.use({ timezoneId: 'Asia/Karachi' });

const profile = (email: string) => {
  const id = localSql(`SELECT id FROM public.profiles WHERE email = '${email.replaceAll("'", "''")}';`);
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  return id;
};
const asUser = (actor: string, sql: string) => localSql(`BEGIN;
  SELECT set_config('request.jwt.claims','{"sub":"${actor}","role":"authenticated"}',true) \\g /dev/null
  SELECT set_config('request.jwt.claim.sub','${actor}',true) \\g /dev/null
  SET LOCAL ROLE authenticated;
  ${sql}
  COMMIT;`);
const asOwner = (sql: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`);

interface Job { job: string; number: string; load: string; product: string; productName: string; passId: string; north: string; south: string; crew: string }

/** A closed batch job, created by the rep: 40 ac on North sprayed from one 400 gal tank holding 10 gal (100 gal left over),
 *  and 20 ac on South closed as skipped. */
function makeClosedJob(people: { rep: string; crew: string; admin: string }, tag: string): Job {
  const id = { customer: randomUUID(), north: randomUUID(), south: randomUUID(), product: randomUUID(), rig: randomUUID(), job: randomUUID(), line: randomUUID(),
    load: randomUUID(), crew: randomUUID(), member: randomUUID() };
  const productName = `Weedout ${tag}`;
  asOwner(`INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${id.customer}','Closed Job Farm ${tag} (invented)',true,1);
    INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${id.north}','${id.customer}','North ${tag}',40,true,'IA'),
      ('${id.south}','${id.customer}','South ${tag}',20,true,'IA');
    INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup)
      VALUES ('${id.product}','${productName}','liquid','Gal','Gal','gal',5,12,13,14,true,false);
    INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${id.rig}','Closed Job Rig ${tag}','ground','active');
    INSERT INTO public.ground_crews(id,name,created_by) VALUES ('${id.crew}','Closed Job Crew ${tag}','${people.admin}');
    INSERT INTO public.ground_crew_members(id,crew_id,name,is_active) VALUES ('${id.member}','${id.crew}','Casey ${tag}',true);`);
  localSql(`INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order) VALUES ('${id.product}','Main Warehouse',1000,0,0);
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season)
      VALUES ('${id.job}','CJ-${tag}','${id.customer}',current_date,'scheduled','${people.crew}','${id.rig}',60,5,'${people.rep}',public.compute_season(current_date));
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${id.job}','${id.north}',40,0),('${id.job}','${id.south}',20,1);
    INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse)
      VALUES ('${id.line}','${id.job}','${id.product}',7.5,'gal',0.125,'gal',false,500,1200,0,'Main Warehouse');`);
  asUser(people.crew, `SELECT public.confirm_field_load('${id.load}'::uuid,'${id.rig}'::uuid,'Casey ${tag}',400,390,100,'to_tote',ARRAY['${id.job}'::uuid],
    '${JSON.stringify([{ product_id: id.product, amount: 10, unit: 'gal', job_id: id.job, job_chemical_id: id.line }])}'::jsonb,'mix-${id.load}') \\g /dev/null`);
  const revision = localSql(`SELECT current_revision_id FROM public.field_loads WHERE id='${id.load}';`);
  const body = { applicator_id: people.crew, vehicle_id: id.rig, field_id: id.north, carrier_rate_gpa: 5, start_at: '2026-12-08T15:00:00Z', end_at: '2026-12-08T16:30:00Z',
    notes: 'windy corner', beginning_tach: 101.5, end_tach: 103, crew_member_ids: [id.member],
    start_weather: { time: '09:00', temp_f: 41, wind_direction: 'NW', wind_mph: 7, humidity_pct: 55, source: 'manual' },
    segments: [{ load_id: id.load, sprayed_revision_id: revision, observed_revision_id: revision, applied_acres: 40 }] };
  asUser(people.crew, `SELECT public.save_field_work_pass('${id.job}'::uuid,'${JSON.stringify(body)}'::jsonb,NULL,NULL,NULL,'pass-${id.job}') \\g /dev/null`);
  asUser(people.rep, `SELECT public.close_field_remaining_acres('${id.job}'::uuid,'${id.south}'::uuid,20,'Thought it was skipped','acres-${id.job}') \\g /dev/null
    SELECT public.close_field_job('${id.job}'::uuid,'close-${id.job}') \\g /dev/null`);
  return { job: id.job, number: `CJ-${tag}`, load: id.load, product: id.product, productName, north: id.north, south: id.south, crew: id.crew,
    passId: localSql(`SELECT id FROM public.job_applied_records WHERE job_id='${id.job}';`) };
}

/** Billed directly: a batch job cannot be invoiced yet. One posted invoice with one line. */
function markInvoiced(j: Job, admin: string): string {
  const invoice = randomUUID();
  asOwner(`INSERT INTO public.invoices(id,invoice_number,customer_id,invoice_type,status,invoice_date,due_date,total_amount_cents,created_by,posted_at)
      SELECT '${invoice}','${j.number}-INV',customer_id,'field_application','posted',current_date,current_date,9000,'${admin}',now() FROM public.jobs WHERE id='${j.job}';
    INSERT INTO public.invoice_items(invoice_id,product_id,description,quantity,unit_price_cents,extended_cents) VALUES ('${invoice}','${j.product}','invented line',7.5,1200,9000);
    UPDATE public.jobs SET status='invoiced', invoice_id='${invoice}' WHERE id='${j.job}';`);
  return invoice;
}
const invoiceMark = (invoice: string) => localSql(`SELECT md5((SELECT to_jsonb(i)::text FROM public.invoices i WHERE i.id='${invoice}')
  || (SELECT string_agg(to_jsonb(it)::text,'|' ORDER BY it.id) FROM public.invoice_items it WHERE it.invoice_id='${invoice}'));`);
const stock = (j: Job) => Number(localSql(`SELECT quantity_available FROM public.inventory WHERE product_id='${j.product}' AND location='Main Warehouse';`));
interface Filed { number: string; day: string; acres: number; gallons: number; product: number; corrected: boolean; crew: string }
const filed = (passId: string) => JSON.parse(localSql(`SELECT jsonb_build_object('number',record_number,'day',application_date,'acres',total_acres,'gallons',total_volume,
  'product',round((product_data->0->>'quantity')::numeric,4),'corrected',being_corrected,
  'crew',crew_members->0->>'crew_name') FROM public.application_records WHERE job_applied_record_id='${passId}';`)) as Filed;

async function signIn(browser: Browser, who: 'TEST' | 'REP'): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.setViewportSize(DESKTOP);
  await page.goto('/login');
  await page.locator('#email').fill(process.env[`LOCAL_${who}_EMAIL`]!);
  await page.locator('#password').fill(process.env[`LOCAL_${who}_PASSWORD`]!);
  await page.locator('button[type="submit"]').click();
  await expect(page).not.toHaveURL(/login/);
  return page;
}
async function openJob(page: Page, j: Job): Promise<Locator> {
  await page.goto(`/jobs/${j.job}`);
  const panel = page.locator('section', { has: page.getByRole('heading', { name: 'Field work review' }) });
  await expect(panel.getByRole('heading', { name: 'Planned and actual product' })).toBeVisible({ timeout: 30_000 });
  return panel;
}
async function startCorrection(page: Page, panel: Locator, reason: string) {
  await panel.getByRole('button', { name: 'Correct job' }).click();
  await page.getByPlaceholder('Reason (required)').fill(reason);
  await page.getByRole('button', { name: 'Start correction' }).click();
  await expect(panel.getByText('Being corrected', { exact: true })).toBeVisible();
}
async function finishCorrection(page: Page, panel: Locator) {
  await expect(panel.getByRole('button', { name: 'Finish correction' })).toBeEnabled({ timeout: 30_000 });
  await panel.getByRole('button', { name: 'Finish correction' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Finish correction' }).click();
  await expect(page.getByText('Correction finished.')).toBeVisible();
}
/** The next save reaches the database, but its answer never comes back. */
async function loseNextReply(page: Page) {
  await page.route(/\/rpc\/save_field_work_pass/, async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
}
async function setDay(page: Page, box: Locator, digits: string) {
  await box.getByRole('spinbutton').first().click();
  await page.keyboard.type(digits);
}
/** The dialog at both widths, and never wider than the screen. */
async function shootDialog(page: Page, out: string, name: string) {
  const dialog = page.getByRole('dialog');
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await expect.soft.poll(() => dialog.evaluate((el) => [el, ...el.querySelectorAll('*')].some((x) => x.scrollWidth - x.clientWidth > 1
      && getComputedStyle(x).overflowX === 'auto')), { message: `${name} at ${width}px` }).toBe(false);
    await expect.soft.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), { message: `${name} page at ${width}px` }).toBeLessThanOrEqual(0);
  }
  for (const [label, size] of [['phone', PHONE], ['desktop', DESKTOP]] as const) {
    await page.setViewportSize(size);
    await page.screenshot({ path: `${out}/${name}-${label}.png` });
  }
  await page.setViewportSize({ width: 375, height: 1900 });
  await page.screenshot({ path: `${out}/${name}-phone-whole.png` });
  await page.setViewportSize(DESKTOP);
}

test('the office fixes a tank on an invoiced job, and changes and adds passes on a closed one', async ({ browser }) => {
  test.setTimeout(600_000);
  const out = process.env.WALK_OUT ?? test.info().outputPath();
  mkdirSync(out, { recursive: true });
  const people = { admin: profile(process.env.LOCAL_TEST_EMAIL!), rep: profile(process.env.LOCAL_REP_EMAIL!), crew: profile(process.env.LOCAL_APPLICATOR_EMAIL!) };
  // The seeded logins skip the trigger that fills the people directory, which the applicator list reads: name this one again.
  const crewName = 'Test Applicator (invented)';
  const nameApplicator = (name: string) => asUser(people.admin, `UPDATE public.profiles SET full_name='${name.replaceAll("'", "''")}' WHERE id='${people.crew}';`);
  const seededName = localSql(`SELECT full_name FROM public.profiles WHERE id='${people.crew}';`);
  const batchSwitch = localSql(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`);
  const run = randomUUID().slice(0, 6).toUpperCase();
  try {
    nameApplicator(crewName);
    expect(localSql(`SELECT role||'|'||is_active FROM public.profile_public_view WHERE id='${people.crew}';`)).toBe('applicator|true');
    localSql(`UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';`);
    const billed = makeClosedJob(people, `${run}-A`);
    const closed = makeClosedJob(people, `${run}-B`);
    const invoice = markInvoiced(billed, people.admin);

    // ---- A tank on an invoiced job: an admin, from the job page to the tablet and back ----
    const admin = await signIn(browser, 'TEST');
    const before = { invoice: invoiceMark(invoice), stock: stock(billed), record: filed(billed.passId) };
    expect(before.record).toMatchObject({ day: '2026-12-08', acres: 40, gallons: 200, product: 5, corrected: false });
    let panel = await openJob(admin, billed);
    await startCorrection(admin, panel, 'Loader typed 10, the ticket says 12');
    await expect(panel.getByText(/^Fix the passes, closed acres or tanks below/)).toBeVisible();
    const tank = `Tank ${billed.load.slice(0, 6).toUpperCase()}`;
    const link = panel.getByRole('link', { name: `Correct ${tank}` });
    if (!await link.isVisible()) await panel.getByRole('button', { name: 'Show all tanks' }).click();
    await link.scrollIntoViewIfNeeded();
    await admin.screenshot({ path: `${out}/01-invoiced-tank-link-desktop.png` });
    await link.click();
    await expect(admin.getByText(new RegExp(`^${tank} on Closed Job Rig`))).toBeVisible({ timeout: 20_000 });
    await admin.getByRole('button', { name: 'Correct load' }).click();
    await admin.getByLabel('Tank amount').fill('12');
    await admin.getByLabel('Reason for the correction').fill('Ticket says 12');
    await admin.screenshot({ path: `${out}/02-invoiced-tank-correction-desktop.png`, fullPage: true });
    await admin.getByRole('button', { name: 'Save correction' }).click();
    await expect(admin.getByText('Load corrected. Stock was adjusted to match.')).toBeVisible({ timeout: 20_000 });
    expect(stock(billed)).toBe(before.stock - 2);
    expect(localSql(`SELECT leftover_gallons||'|'||leftover_disposition||'|'||(leftover_recorded_revision_id=current_revision_id) FROM public.field_loads WHERE id='${billed.load}';`)).toBe('100|to_tote|true');
    await admin.getByRole('button', { name: 'Back to the job' }).click();
    panel = await openJob(admin, billed);
    await finishCorrection(admin, panel);
    expect(filed(billed.passId)).toEqual({ ...before.record, product: 6 });
    expect(invoiceMark(invoice)).toBe(before.invoice);
    expect(localSql(`SELECT status||'|'||invoice_id FROM public.jobs WHERE id='${billed.job}';`)).toBe(`invoiced|${invoice}`);

    // ---- The same invoiced job for the sales rep who made it: nothing to correct, and the tank does not open ----
    const rep = await signIn(browser, 'REP');
    panel = await openJob(rep, billed);
    await expect(panel.getByText(/^Already invoiced\./)).toBeVisible();
    await expect(rep.getByRole('button', { name: /Correct job|Edit pass|missed pass/ })).toHaveCount(0);
    await rep.goto(`/mixer?load=${billed.load}&job=${billed.job}`);
    await expect(rep.getByText(/invoiced/i).first()).toBeVisible({ timeout: 20_000 });
    await expect(rep.getByRole('button', { name: 'Correct load' })).toHaveCount(0);

    // ---- A pass on a closed job: the rep who made the job changes acres, rate and day; the reply is lost ----
    const was = filed(closed.passId);
    expect(was.crew).toBe(`Closed Job Crew ${run}-B`);
    // The ground crew is renamed after the spraying; the record keeps the name it was filed with through the edit below.
    localSql(`UPDATE public.ground_crews SET name=name||' (new name)' WHERE id='${closed.crew}';`);
    const stockWas = stock(closed);
    panel = await openJob(rep, closed);
    await expect(rep.getByRole('button', { name: /Edit pass|missed pass/ })).toHaveCount(0);
    await startCorrection(rep, panel, 'The paper ticket says 32 acres on Dec 7, and South was sprayed');
    await panel.getByRole('button', { name: /^Edit pass North/ }).click();
    let dialog = rep.getByRole('dialog');
    await expect(dialog.getByLabel('Start time (Central)')).toHaveValue('9:00 AM');
    await expect(dialog.getByLabel('Finish time (Central)')).toHaveValue('10:30 AM');
    await dialog.getByLabel('Acres sprayed').fill('32');
    await dialog.getByLabel('Gallons per acre').fill('6');
    await setDay(rep, dialog.getByRole('group', { name: 'Start day' }), '12072026');
    await expect(dialog.getByText(/its prices are taken again for that day/)).toBeVisible();
    await expect(dialog.getByText('The weather at the start was read for the old start time. Check it.')).toBeVisible();
    await shootDialog(rep, out, '03-edit-pass');
    await loseNextReply(rep);
    const flagsRead = rep.waitForRequest(/\/rpc\/get_field_job_tank_flags/);
    await dialog.getByRole('button', { name: 'Save pass' }).click();
    await expect(rep.getByText(/the pass may already be saved/)).toBeVisible();
    // It was saved, but the form cannot know that: it keeps what was typed, and the same request sent again settles it.
    await expect(dialog.getByText(/^The pass in the list changed after this form was opened/)).toBeVisible({ timeout: 20_000 });
    await expect(dialog.getByLabel('Acres sprayed')).toHaveValue('32');
    await flagsRead;
    await dialog.getByRole('button', { name: 'Save pass' }).click();
    await expect(rep.getByText('Pass changed.')).toBeVisible();
    await expect(dialog).toHaveCount(0, { timeout: 20_000 });
    await expect(panel.getByText(new RegExp(`North ${run}-B · Dec 7, 2026 · 9:00 AM–10:30 AM · 32 ac`))).toBeVisible();
    const pass = (columns: string) => localSql(`SELECT ${columns} FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id WHERE r.id='${closed.passId}';`);
    expect(pass(`r.entry_version||'|'||r.start_at||'|'||r.end_at||'|'||r.applied_acres||'|'||r.carrier_rate_gpa`)).toBe('2|2026-12-07 15:00:00+00|2026-12-07 16:30:00+00|32|6');
    // Everything the form did not change is as the crew saved it.
    expect(pass(`r.notes||'|'||r.beginning_tach||'|'||r.end_tach||'|'||r.start_temp_f||'|'||r.start_wind_direction||'|'||r.start_wind_mph||'|'||r.start_weather_time||'|'||r.entry_source||'|'||(r.applicator_id='${people.crew}')`))
      .toBe('windy corner|101.5|103|41|NW|7|09:00:00|phone|true');

    // ---- A missed pass: the reply is lost, the page is reloaded, the same pass is entered again, and it is there once ----
    const choose = async (label: string, option: RegExp) => {
      await dialog.getByRole('button', { name: new RegExp(`${label}$`) }).click();
      await rep.getByRole('listbox').getByRole('option', { name: option }).click();
    };
    const enterMissed = async () => {
      await panel.getByRole('button', { name: 'Add a missed pass' }).click();
      dialog = rep.getByRole('dialog');
      await choose('Field', new RegExp(`South ${run}-B`));
      await choose('Applicator', new RegExp(crewName.replace(/[()]/g, '\\$&')));
      await choose('Tank', new RegExp(`Closed Job Rig ${run}-B`));
      await dialog.getByLabel('Acres sprayed').fill('20');
      await dialog.getByLabel('Gallons per acre').fill('5');
      await setDay(rep, dialog.getByRole('group', { name: 'Start day' }), '12082026');
      await dialog.getByLabel('Start time (Central)').fill('11:15');
      await expect(dialog.getByText('Enter the start time, such as 9:30 AM.')).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Add pass' })).toBeDisabled();
      await dialog.getByLabel('Start time (Central)').fill('11:15 AM');
      await dialog.getByLabel('Finish time (Central)').fill('12:05 PM');
      await dialog.getByRole('checkbox', { name: new RegExp(`Casey ${run}-B`) }).check();
      await expect(dialog.getByText(/^20 ac of this field are closed as not sprayed\./)).toBeVisible();
      await dialog.getByRole('group', { name: 'Weather at the start' }).getByLabel('Wind speed (mph)').fill('8');
      await dialog.getByRole('group', { name: 'Weather at the start' }).getByLabel('Wind direction').fill('S');
      await dialog.getByRole('group', { name: 'Weather at the finish' }).getByLabel('Wind speed (mph)').fill('11');
    };
    await enterMissed();
    await shootDialog(rep, out, '04-missed-pass');
    await loseNextReply(rep);
    await dialog.getByRole('button', { name: 'Add pass' }).click();
    await expect(rep.getByText(/the pass may already be saved/).first()).toBeVisible();
    await expect(dialog.getByText(/^Already in the list on this field and day: pass \d, 20 ac\./)).toBeVisible({ timeout: 20_000 });
    await expect(dialog.getByLabel('Acres sprayed')).toHaveValue('20');
    await rep.reload();
    await expect(panel.getByRole('button', { name: 'Finish correction' })).toBeEnabled({ timeout: 30_000 });
    await enterMissed();
    await dialog.getByRole('button', { name: 'Add pass' }).click();
    await expect(rep.getByText('Pass added.')).toBeVisible();
    await expect(dialog).toHaveCount(0);
    const missed = localSql(`SELECT string_agg(id::text,',') FROM public.job_applied_records WHERE job_id='${closed.job}' AND id<>'${closed.passId}';`);
    expect(missed).toMatch(/^[0-9a-f-]{36}$/);
    await panel.scrollIntoViewIfNeeded();
    for (const [label, size] of [['phone', PHONE], ['desktop', DESKTOP]] as const) {
      await rep.setViewportSize(size);
      await panel.screenshot({ path: `${out}/05-both-passes-${label}.png` });
    }

    // ---- Finish: both records show the new figures; nothing left the warehouse for a pass ----
    await finishCorrection(rep, panel);
    expect(was).toMatchObject({ day: '2026-12-08', acres: 40, gallons: 200, product: 5 });
    // 32 ac x 6 gal and 20 ac x 5 gal, from a 400 gal tank holding 10 gal of product.
    expect(filed(closed.passId)).toEqual({ ...was, day: '2026-12-07', acres: 32, gallons: 192, product: 4.8 });
    expect(filed(missed)).toMatchObject({ day: '2026-12-08', acres: 20, gallons: 100, product: 2.5, corrected: false });
    expect(localSql(`SELECT start_at||'|'||end_at||'|'||start_wind_mph||'|'||start_weather_time||'|'||end_wind_mph||'|'||end_weather_time||'|'||entry_source||'|'||(created_by='${people.rep}')||'|'||(applicator_id='${people.crew}')
      ||'|'||(SELECT string_agg(member_name_snapshot,',') FROM public.job_applied_record_crew WHERE application_record_id=r.id) FROM public.job_applied_records r WHERE id='${missed}';`))
      .toBe(`2026-12-08 17:15:00+00|2026-12-08 18:05:00+00|8|11:15:00|11|12:05:00|office|true|true|Casey ${run}-B`);
    expect(localSql(`SELECT status||'|'||applied_acres FROM public.jobs WHERE id='${closed.job}';`)).toBe('completed|52');
    expect(stock(closed)).toBe(stockWas);

    // ---- Finish waits, and says why, when a planned field is left with nothing; the database refuses the same ----
    panel = await openJob(rep, closed);
    await startCorrection(rep, panel, 'North was not sprayed after all');
    await expect(panel.getByRole('button', { name: 'Finish correction' })).toBeEnabled();
    await panel.getByRole('button', { name: /^Remove pass North/ }).click();
    await rep.getByPlaceholder('Reason (required)').fill('Wrong field');
    await rep.getByRole('alertdialog').or(rep.getByRole('dialog')).getByRole('button', { name: /^Remove/ }).click();
    await expect(panel.getByText(new RegExp(`^North ${run}-B has no sprayed acres\\.`))).toBeVisible({ timeout: 20_000 });
    await expect(panel.getByRole('button', { name: 'Finish correction' })).toBeDisabled();
    await panel.screenshot({ path: `${out}/07-finish-waits-desktop.png` });
    await rep.setViewportSize(PHONE);
    await panel.screenshot({ path: `${out}/07-finish-waits-phone.png` });
    await rep.setViewportSize(DESKTOP);
    const open = localSql(`SELECT id FROM public.field_job_corrections WHERE job_id='${closed.job}' AND closed_at IS NULL;`);
    expect(() => asUser(people.rep, `SELECT public.finish_field_job_correction('${closed.job}','${open}','${randomUUID()}');`)).toThrow(/FIELD_JOB_CLOSE_MISSING_FIELD/);
    await panel.getByRole('button', { name: /^Restore pass North/ }).click();
    await expect(panel.getByText(new RegExp(`^North ${run}-B has no sprayed acres`))).toHaveCount(0, { timeout: 20_000 });
    await finishCorrection(rep, panel);
    await rep.goto('/application-records');
    await rep.getByPlaceholder(/Search/i).first().fill(was.number);
    await expect(rep.getByText(was.number).first()).toBeVisible({ timeout: 20_000 });
    await rep.screenshot({ path: `${out}/06-record-book-desktop.png` });
  } finally {
    try {
      localSql(`UPDATE public.app_settings SET setting_value='${batchSwitch.replaceAll("'", "''")}' WHERE setting_key='field_batch_stock_enabled';`);
    } finally {
      nameApplicator(seededName);
    }
  }
});
