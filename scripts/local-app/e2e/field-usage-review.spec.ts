import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { localSql } from './local-db';

// Field 2.5 lite screens, seen in a real browser: the office compares planned and actual product, chooses the amount on a
// flagged product, confirms a no-charge product, corrects a tank and finishes the correction; a sales rep sees no Restore or
// Keep the database would refuse, and nothing to change once invoiced; a water-only tank is named before Close; an
// applicator reads the tank log. Phone and computer widths. Invented data only; the local login plays each role and is put
// back, with the batch switch, afterwards.
const email = process.env.LOCAL_TEST_EMAIL!;
const login = email.replaceAll("'", "''");
const PHONE = { width: 375, height: 812 };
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

interface Job { job: string; number: string; load: string; weed: string; wet: string; weedName: string; wetName: string; passId: string }

/** A batch job on one 40 ac field. Plan: Weedout 0.15 gal/ac = 6 gal (label maximum 0.1), Wetter 0.05 gal/ac = 2 gal with
 *  no price, on the job or listed. One 400 gal tank took 8 gal of Weedout and 2 of Wetter. `spray` logs the 40 ac pass and marks the job done. */
function makeJob(actor: string, tag: string, spray: boolean): Job {
  const id = { customer: randomUUID(), field: randomUUID(), weed: randomUUID(), wet: randomUUID(), rig: randomUUID(), job: randomUUID(),
    weedLine: randomUUID(), wetLine: randomUUID(), load: randomUUID(), crew: randomUUID() };
  const number = `UR-${tag}`;
  const weedName = `Weedout ${tag}`;
  const wetName = `Wetter ${tag}`;
  asOwner(`INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${id.customer}','Usage Test Farm ${tag} (invented)',true,1);
    INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${id.field}','${id.customer}','Usage Field ${tag}',40,true,'IA');
    INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup,max_label_rate,max_label_rate_unit)
      VALUES ('${id.weed}','${weedName}','liquid','Gal','Gal','gal',5,12,13,14,true,false,0.1,'gal'),
             ('${id.wet}','${wetName}','liquid','Gal','Gal','gal',5,0,0,0,true,false,NULL,NULL);
    INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${id.rig}','Usage Test Rig ${tag}','ground','active');
    INSERT INTO public.ground_crews(id,name,created_by) VALUES ('${id.crew}','Usage Test Crew ${tag}','${actor}');
    INSERT INTO public.ground_crew_members(crew_id,name,is_active) VALUES ('${id.crew}','Usage Test Mixer ${tag}',true);`);
  localSql(`INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order)
      VALUES ('${id.weed}','Main Warehouse',1000,0,0),('${id.wet}','Main Warehouse',1000,0,0);
    UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season)
      VALUES ('${id.job}','${number}','${id.customer}',current_date,'scheduled','${actor}','${id.rig}',40,6.5,'${actor}',public.compute_season(current_date));
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${id.job}','${id.field}',40,0);
    INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse)
      VALUES ('${id.weedLine}','${id.job}','${id.weed}',6,'gal',0.15,'gal',false,500,1200,0,'Main Warehouse'),
             ('${id.wetLine}','${id.job}','${id.wet}',2,'gal',0.05,'gal',false,500,0,1,'Main Warehouse');`);
  const inputs = JSON.stringify([
    { product_id: id.weed, amount: 8, unit: 'gal', job_id: id.job, job_chemical_id: id.weedLine },
    { product_id: id.wet, amount: 2, unit: 'gal', job_id: id.job, job_chemical_id: id.wetLine }]);
  asUser(actor, `SELECT public.confirm_field_load('${id.load}'::uuid,'${id.rig}'::uuid,'Usage Test Mixer ${tag}',400,390,NULL,NULL,
    ARRAY['${id.job}'::uuid],'${inputs}'::jsonb,'confirm-${id.load}') \\g /dev/null`);
  if (spray) {
    const rev = localSql(`SELECT current_revision_id FROM public.field_loads WHERE id='${id.load}';`);
    const body = { field_id: id.field, applicator_id: actor, vehicle_id: id.rig, carrier_rate_gpa: 6.5,
      start_at: new Date(Date.UTC(2026, 11, 8, 15)).toISOString(), end_at: new Date(Date.UTC(2026, 11, 8, 16)).toISOString(),
      segments: [{ load_id: id.load, sprayed_revision_id: rev, observed_revision_id: rev, applied_acres: 40 }] };
    const gauge = JSON.stringify({ load_id: id.load, observed_revision_id: rev, leftover_gallons: 0, disposition: 'ran_dry' });
    setRole(actor, 'applicator');
    asUser(actor, `SELECT public.save_field_work_pass('${id.job}'::uuid,'${JSON.stringify(body)}'::jsonb,NULL,NULL,'${gauge}'::jsonb,'pass-${id.job}') \\g /dev/null`);
    asUser(actor, `SELECT public.set_field_job_done('${id.job}'::uuid,true,'done-${id.job}') \\g /dev/null`);
    setRole(actor, 'admin');
  }
  const passId = localSql(`SELECT id FROM public.job_applied_records WHERE job_id='${id.job}';`);
  return { job: id.job, number, load: id.load, weed: id.weed, wet: id.wet, weedName, wetName, passId };
}

const closeJob = (actor: string, j: Job) => asUser(actor, `SELECT public.close_field_job('${j.job}'::uuid,'close-${j.job}') \\g /dev/null`);
const correctTank = (actor: string, j: Job, weed: number, wet: number, reason: string) => {
  asUser(actor, `SELECT public.correct_field_load('${j.load}'::uuid,(SELECT current_revision_id FROM public.field_loads WHERE id='${j.load}'),'${reason}',
    (SELECT jsonb_agg(jsonb_build_object('saved_input_id',i.id,'product_id',i.product_id,'amount',CASE i.product_id WHEN '${j.weed}' THEN ${weed} WHEN '${j.wet}' THEN ${wet} END,'unit','gal'))
       FROM public.field_load_inputs i WHERE i.revision_id=(SELECT current_revision_id FROM public.field_loads WHERE id='${j.load}')),'fix-${randomUUID()}') \\g /dev/null`);
};
const usage = (actor: string, j: Job) => JSON.parse(asUser(actor, `SELECT public.get_field_job_usage('${j.job}'::uuid);`)) as {
  products: { product_id: string; billable: number | null; flagged: boolean }[]; ready_reasons: { code: string }[] };
const billable = (actor: string, j: Job, product: string) => usage(actor, j).products.find((p) => p.product_id === product)?.billable;

const review = (page: Page) => page.locator('section', { has: page.getByRole('heading', { name: 'Field work review' }) });
async function openJob(page: Page, j: Job): Promise<Locator> {
  await page.goto(`/jobs/${j.job}`);
  const panel = review(page);
  await expect(panel.getByRole('heading', { name: 'Planned and actual product' })).toBeVisible({ timeout: 30_000 });
  return panel;
}
/** The page never scrolls sideways, at any width the app supports; returns to the size it had. */
async function noSidewaysScroll(page: Page, where: string) {
  const before = page.viewportSize()!;
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    const over = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    // Soft, so one run shows every view that is too wide.
    await expect.soft.poll(over, { message: `${where} at ${width}px` }).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize(before);
}
/** The same view at both widths. */
async function shoot(page: Page, target: Locator, out: string, name: string) {
  for (const [label, size] of [['desktop', DESKTOP], ['phone', PHONE]] as const) {
    await page.setViewportSize(size);
    await target.scrollIntoViewIfNeeded();
    await target.screenshot({ path: `${out}/${name}-${label}.png` });
  }
  await page.setViewportSize(DESKTOP);
}

test('the office reviews usage and corrects a job; a rep and an applicator see only what they may do', async ({ page }) => {
  test.setTimeout(600_000);
  const out = process.env.WALK_OUT ?? test.info().outputPath();
  mkdirSync(out, { recursive: true });
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${login}';`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  const startRole = localSql(`SELECT role FROM public.profiles WHERE id = '${actor}';`);
  const batchSwitch = localSql(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`);
  // Not a sales rep: another rep's job is asked about first, which other-rep-job-warning.spec.ts walks through.
  const someoneElse = localSql(`SELECT id FROM public.profiles WHERE id <> '${actor}' AND role IS DISTINCT FROM 'sales_rep' ORDER BY id LIMIT 1;`);
  expect(someoneElse).toMatch(/^[0-9a-f-]{36}$/);
  const run = randomUUID().slice(0, 6).toUpperCase();
  try {
    setRole(actor, 'admin');
    const main = makeJob(actor, `${run}-A`, true);
    const others = makeJob(actor, `${run}-B`, true);
    const water = makeJob(actor, `${run}-C`, true);
    const loader = makeJob(actor, `${run}-D`, false);

    await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
    await page.setViewportSize(DESKTOP);
    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.locator('button[type="submit"]').click();
    await expect(page).not.toHaveURL(/login/);

    // ---- Admin, before close: a warning about the plan and the label, neither of them a blocker ----
    let panel = await openJob(page, main);
    // The usage table; the Billing part below it names the products again.
    const row = (name: string) => panel.getByRole('row', { name: new RegExp(name) }).first();
    await expect(row(main.weedName)).toContainText('6 Gal');
    await expect(row(main.weedName)).toContainText('8 Gal');
    await expect(row(main.weedName)).toContainText('+33.3%');
    await expect(row(main.weedName)).toContainText('Choose after closing');
    await expect(panel.getByText(`${main.weedName}: over the label maximum on 1 pass`)).toBeVisible();
    await expect(panel.getByText(/^Label maximum 0\.1 gal per acre\. Sprayed: pass 1 at 0\.13 gal per acre\.$/)).toBeVisible();
    await expect(panel.getByText('35% of this tank was neither sprayed nor recorded as left over.')).toBeVisible();
    // The tank ran dry but the acres do not use it up: the rate the record counts, and what it was if it all went on (a warning).
    await expect(panel.getByText(`${main.weedName}, pass 1: as entered now, the pass comes to 0.13 gal per acre. If the whole tank went on its acres it was 0.2.`)).toBeVisible();
    await expect(panel.getByText(`${main.wetName}, pass 1: as entered now, the pass comes to 0.0325 gal per acre. If the whole tank went on its acres it was 0.05.`)).toBeVisible();
    await expect(panel.getByText('Check the gallons per acre.')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Close job' })).toBeEnabled();
    await shoot(page, panel, out, '01-admin-before-close');
    await noSidewaysScroll(page, 'open job');

    // ---- Admin, closed: what still stops billing, the amount to bill, and the no-charge confirmation ----
    // Someone else closes it while a note is being typed: the panel shows it, and the page asks for a reload and keeps the note to copy.
    const note = page.getByPlaceholder('Job notes...');
    await note.fill('Typed and not saved');
    closeJob(actor, main);
    await panel.getByRole('button', { name: 'Refresh' }).click();
    await expect(panel.getByText('Closed', { exact: true })).toBeVisible();
    const bar = page.getByRole('alert').filter({ hasText: 'This job changed while you had it open. Copy anything you typed, then reload.' });
    await expect(bar).toBeVisible();
    for (const name of [/^Save Changes/, 'Cancel Job', /-Notification$/]) await expect(page.getByRole('button', { name })).toHaveCount(0);
    await expect(note).toHaveValue('Typed and not saved');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(() => navigator.clipboard.writeText('something else'));
    await note.scrollIntoViewIfNeeded();
    const at = (await note.boundingBox())!;
    await page.mouse.click(at.x + 40, at.y + 18, { clickCount: 3 });
    await page.keyboard.press('Control+C');
    expect((await page.evaluate(() => navigator.clipboard.readText())).trim()).toBe('Typed and not saved');
    await shoot(page, bar, out, '02a-changed-elsewhere');
    page.once('dialog', (leave) => { void leave.accept(); });
    await bar.getByRole('button', { name: 'Reload' }).click();
    await expect(page.getByText('completed', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
    await expect(bar).toHaveCount(0);
    panel = await openJob(page, main);
    await expect(panel.getByText('Before this job can be billed')).toBeVisible();
    await expect(panel.getByText(`${main.weedName}: choose the amount to bill.`)).toBeVisible();
    await expect(panel.getByText(`${main.wetName}: no price. Set one, or confirm that there is no charge.`)).toBeVisible();
    await shoot(page, panel, out, '02-admin-closed-not-ready');
    await noSidewaysScroll(page, 'closed job');

    await panel.getByRole('button', { name: `Choose the amount to bill for ${main.weedName}` }).click();
    let dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog.getByText('Choose the amount to bill.')).toBeVisible();
    const choose = async (option: RegExp) => {
      await dialog.getByRole('button', { name: /\bBill\b/ }).click();
      await page.getByRole('option', { name: option }).click();
    };
    await choose(/Type an amount/);
    await dialog.getByRole('textbox', { name: /^Amount/ }).fill('6.25');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog.getByText('A typed amount needs a reason.')).toBeVisible();
    await page.screenshot({ path: `${out}/03-choose-amount-desktop.png` });
    await page.setViewportSize(PHONE);
    await page.screenshot({ path: `${out}/03-choose-amount-phone.png` });
    await page.setViewportSize(DESKTOP);
    await dialog.getByRole('textbox', { name: /^Reason/ }).fill('Rinse water, agreed with the crew');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Amount to bill saved.')).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(row(main.weedName)).toContainText('6.25 Gal');
    expect(Number(billable(actor, main, main.weed))).toBe(6.25);

    await panel.getByRole('button', { name: `Confirm no charge: ${main.wetName}` }).click();
    await page.getByPlaceholder('Reason (required)').fill('Included in the spray price');
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm no charge' }).click();
    await expect(page.getByText('No charge confirmed.')).toBeVisible();
    await expect(panel.getByText('Before this job can be billed')).toHaveCount(0);
    expect(usage(actor, main).ready_reasons).toEqual([]);
    await shoot(page, panel, out, '04-admin-ready-to-bill');

    // ---- Admin corrects the tank: Correct job, the label note, the tablet, the leftover again, Finish ----
    const recordId = localSql(`SELECT id FROM public.application_records WHERE job_applied_record_id='${main.passId}';`);
    const recordNumber = localSql(`SELECT record_number FROM public.application_records WHERE id='${recordId}';`);
    const enterLot = (key: string) => asUser(actor, `SELECT public.set_application_record_lots('${recordId}'::uuid,
      '[{"product_id":"${main.weed}","lot_number":"LOT-${run}","quantity_from_lot":1,"unit":"gal"}]'::jsonb,'${actor}'::uuid,'{}'::jsonb,'lot-${key}-${main.job}',
      (public.get_application_record_lot_state('${recordId}'::uuid)->>'version')) \\g /dev/null`);
    enterLot('first');
    await panel.getByRole('button', { name: 'Correct job' }).click();
    await page.getByPlaceholder('Reason (required)').fill('Loader typed 8, the scale says 6.1');
    await page.getByRole('button', { name: 'Start correction' }).click();
    await expect(page.getByText('Correction started.')).toBeVisible();
    await expect(panel.getByText('Being corrected', { exact: true })).toBeVisible();
    await expect(panel.getByText('A correction is open. Finish it first.')).toBeVisible();

    await panel.getByRole('button', { name: `Add a label note for ${main.weedName}` }).click();
    await page.getByRole('dialog').getByRole('textbox', { name: /Note/ }).fill('Loader typing mistake, being corrected');
    await page.getByRole('button', { name: 'Save note' }).click();
    await expect(page.getByText('Label note saved.')).toBeVisible();
    await expect(panel.getByText('Noted', { exact: true })).toBeVisible();
    await shoot(page, panel, out, '05-admin-correction-open');
    await noSidewaysScroll(page, 'open correction');

    const code = `Tank ${main.load.slice(0, 6).toUpperCase()}`;
    await panel.getByRole('link', { name: `Correct ${code}` }).click();
    await expect(page.getByText(new RegExp(`^${code} on Usage Test Rig`))).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Correct load' }).click();
    const weedRow = await page.getByLabel('Tank amount').evaluateAll((els) => els.findIndex((e) => (e as HTMLInputElement).value === '8'));
    expect(weedRow).toBeGreaterThanOrEqual(0);
    await page.getByLabel('Tank amount').nth(weedRow).fill('6.1');
    await page.getByLabel('Reason for the correction').fill('Typed 8, really 6.1');
    await page.getByRole('button', { name: 'Save correction' }).click();
    await expect(page.getByText('Load corrected. Stock was adjusted to match.')).toBeVisible({ timeout: 20_000 });

    // On a closed job the recorded leftover follows the correction, so the tablet does not ask for it again.
    await expect(page.getByText(/^Leftover: Ran dry/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Record leftover again' })).toHaveCount(0);
    for (const [label, size] of [['phone', PHONE], ['desktop', DESKTOP]] as const) {
      await page.setViewportSize(size);
      await page.screenshot({ path: `${out}/06-tank-corrected-${label}.png`, fullPage: true });
    }
    await page.getByRole('button', { name: 'Back to the job' }).click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${main.job}`));
    panel = review(page);

    await expect(panel.getByRole('button', { name: 'Finish correction' })).toBeEnabled({ timeout: 30_000 });
    await panel.getByRole('button', { name: 'Finish correction' }).click();
    await expect(page.getByText('Finish this correction?')).toBeVisible();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Finish correction' }).click();
    await expect(page.getByText('Correction finished.')).toBeVisible();
    // 6.1 is within 5% of the plan: no choice is needed any more and the plan bills.
    await expect(row(main.weedName)).toContainText('+1.7%');
    expect(Number(billable(actor, main, main.weed))).toBe(6);
    await expect(panel.getByText('Usage changed', { exact: true })).toBeVisible();
    await expect(panel.getByText(`Amount to bill: ${main.weedName} 6.25 Gal → 6 Gal.`)).toBeVisible();
    const noLot = panel.getByText(new RegExp(`^${recordNumber}: no lot for `));
    await expect(noLot).toContainText(main.weedName);
    await expect(noLot).toContainText(main.wetName);
    await expect(panel.getByRole('button', { name: 'Correct job' })).toBeVisible();
    await shoot(page, panel, out, '07-admin-correction-finished');
    // One lot entered again: the reminder stays for the product that still has none.
    enterLot('again');
    panel = await openJob(page, main);
    await expect(panel.getByText(`${recordNumber}: no lot for ${main.wetName}`, { exact: true })).toBeVisible();

    // ---- Sales rep on someone else's job: may correct it, but is not offered what the database refuses ----
    asUser(actor, `SELECT public.close_field_job('${others.job}'::uuid,'close-${others.job}') \\g /dev/null`);
    asOwner(`UPDATE public.jobs SET created_by='${someoneElse}' WHERE id='${others.job}';
      UPDATE public.job_applied_records SET created_by='${someoneElse}' WHERE id='${others.passId}';`);
    setRole(actor, 'sales_rep');
    panel = await openJob(page, others);
    await panel.getByRole('button', { name: 'Correct job' }).click();
    await page.getByPlaceholder('Reason (required)').fill('Pass logged on the wrong job');
    await page.getByRole('button', { name: 'Start correction' }).click();
    await expect(page.getByText('Correction started.')).toBeVisible();
    // The banner is the reloaded, editable view: only there does a missing button mean anything.
    await expect(panel.getByText(/Only an admin can correct a tank/)).toBeVisible();
    await expect(panel.getByRole('button', { name: /^Remove pass/ })).toHaveCount(0);
    await expect(panel.getByRole('link', { name: /^Correct Tank/ })).toHaveCount(0);
    const review1 = (decision: string, reason: string) => {
      const version = localSql(`SELECT entry_version FROM public.job_applied_records WHERE id='${others.passId}';`);
      return asUser(actor, `SELECT public.review_field_work_pass('${others.passId}'::uuid,'${decision}',${reason},${version},'rev-${randomUUID()}') \\g /dev/null`);
    };
    expect(() => review1('removed', "'Rep tries'")).toThrow(/FIELD_WORK_REMOVE_ROLE/);
    setRole(actor, 'admin');
    review1('removed', "'Logged on the wrong job'");
    setRole(actor, 'sales_rep');
    panel = await openJob(page, others);
    await expect(panel.getByText('Removed: Logged on the wrong job')).toBeVisible();
    await expect(panel.getByRole('button', { name: /^(Restore|Keep|Undo keep on) pass/ })).toHaveCount(0);
    expect(() => review1('clear', 'NULL')).toThrow(/FIELD_WORK_RESTORE_ROLE/);
    await shoot(page, panel, out, '08-rep-no-restore');
    setRole(actor, 'admin');
    panel = await openJob(page, others);
    await expect(panel.getByRole('button', { name: /^Restore pass/ })).toBeVisible();

    // ---- Invoiced (marked directly: its real billing is walked in field-job-billing.spec.ts): a rep reads, only an admin may correct ----
    asOwner(`UPDATE public.jobs SET status='invoiced' WHERE id='${main.job}';`);
    setRole(actor, 'sales_rep');
    panel = await openJob(page, main);
    await expect(panel.getByText('This job is already on an invoice.')).toBeVisible();
    await expect(panel.getByRole('button', { name: /Correct job|Choose the amount|Confirm no charge/ })).toHaveCount(0);
    await shoot(page, panel, out, '09-rep-invoiced');
    setRole(actor, 'admin');
    panel = await openJob(page, main);
    await expect(panel.getByRole('button', { name: 'Correct job' })).toBeVisible();

    // ---- A water-only tank is named before Close, which the database would refuse ----
    correctTank(actor, water, 0, 0, 'Nothing was added');
    panel = await openJob(page, water);
    await expect(panel.getByText(/^Tank [0-9A-F]{6}, mixed .* holds only water\./)).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Close job' })).toBeDisabled();
    expect(() => closeJob(actor, water)).toThrow(/FIELD_JOB_CLOSE_/);
    await shoot(page, panel, out, '10-water-only-tank');

    // ---- Applicator, the tank log on the tablet ----
    setRole(actor, 'applicator');
    await page.goto('/mixer');
    const listed = page.getByRole('listitem').filter({ hasText: `${loader.number} · ` });
    await expect(listed).toBeVisible({ timeout: 20_000 });
    await listed.getByRole('button', { name: 'All loads' }).click();
    dialog = page.getByRole('dialog');
    // The two products can be listed in either order.
    await expect(dialog.getByText(`${loader.weedName} 8 gal`)).toBeVisible();
    await expect(dialog.getByText(`${loader.wetName} 2 gal`)).toBeVisible();
    await expect(dialog.getByText('Leftover not recorded')).toBeVisible();
    for (const [label, size] of [['phone', PHONE], ['tablet', { width: 820, height: 1180 }], ['desktop', DESKTOP]] as const) {
      await page.setViewportSize(size);
      await page.screenshot({ path: `${out}/11-applicator-tank-log-${label}.png` });
    }
    await noSidewaysScroll(page, 'tank log');
    await dialog.getByRole('button', { name: `Open Tank ${loader.load.slice(0, 6).toUpperCase()}` }).click();
    await page.getByRole('button', { name: 'Ran dry' }).click();
    await page.getByRole('button', { name: 'Save leftover' }).click();
    await expect(page.getByText(/^Leftover: Ran dry/)).toBeVisible({ timeout: 20_000 });
    expect(localSql(`SELECT leftover_disposition FROM public.field_loads WHERE id='${loader.load}';`)).toBe('ran_dry');
    // Correcting an open job's tank leaves its leftover out of date, so the tablet offers it again until it is saved.
    await page.getByRole('button', { name: 'Correct load' }).click();
    await page.getByLabel('Tank amount').first().fill('7');
    await page.getByLabel('Reason for the correction').fill('Read the scale wrong');
    await page.getByRole('button', { name: 'Save correction' }).click();
    await expect(page.getByText('Load corrected. Stock was adjusted to match.')).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Record leftover again' }).click();
    for (const [label, size] of [['phone', PHONE], ['desktop', DESKTOP]] as const) {
      await page.setViewportSize(size);
      await page.screenshot({ path: `${out}/12-leftover-again-${label}.png`, fullPage: true });
    }
    await page.getByRole('button', { name: 'Ran dry' }).click();
    await page.getByRole('button', { name: 'Save leftover' }).click();
    await expect(page.getByRole('button', { name: 'Save leftover' })).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Record leftover again' })).toHaveCount(0);
    expect(localSql(`SELECT leftover_recorded_revision_id = current_revision_id FROM public.field_loads WHERE id='${loader.load}';`)).toBe('t');
    await page.goto(`/jobs/${water.job}`);
    await expect(page.getByRole('heading', { name: water.number })).toBeVisible({ timeout: 20_000 });
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { name: 'Field work review' })).toHaveCount(0);
  } finally {
    setRole(actor, startRole);
    localSql(`UPDATE public.app_settings SET setting_value='${batchSwitch.replaceAll("'", "''")}' WHERE setting_key='field_batch_stock_enabled';`);
  }
});
