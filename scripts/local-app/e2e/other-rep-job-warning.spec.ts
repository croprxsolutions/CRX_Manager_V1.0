import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { localSql } from './local-db';

// "This is Rep A's job" (Mason, 2026-12-25): a sales rep who changes another rep's spray job or its tank is told whose it
// is, and can go ahead anyway. Against the local database as signed-in reps. Invented data only.
const tag = randomUUID().slice(0, 6);
const id = (name: string) => `md5('other-rep-${tag}-${name}')::uuid`;
const uuid = (name: string) => localSql(`SELECT ${id(name)}`);
const [repA, repB, repC, crew] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const [load, closedLoad, billLoad] = [randomUUID(), randomUUID(), randomUUID()];
const mail = (user: string) => `${user}@fixture.example.test`;

const shot = (page: Page, info: TestInfo, name: string) => page.screenshot({ path: info.outputPath(`${name}.png`), animations: 'disabled' });
const question = (page: Page) => page.getByRole('alertdialog');
const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
const notes = (job: string) => localSql(`SELECT coalesce(notes, '') || ' ' || status FROM public.jobs WHERE id = ${id(job)}`);

async function signIn(page: Page, email: string) {
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.goto('/login');
  await page.fill('#email', email);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}
async function openJob(page: Page, job: string, number: string) {
  await page.goto(`/jobs/${uuid(job)}`);
  await expect(page.getByRole('heading', { name: `OR-${tag}-${number}` })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Save Changes' })).toBeEnabled({ timeout: 20_000 });
}
const noteBox = (page: Page) => page.getByPlaceholder(/notes/i).first();

test.beforeAll(() => {
  const admin = localSql(`SELECT id FROM public.profiles WHERE email = '${process.env.LOCAL_TEST_EMAIL!}' AND role = 'admin';`);
  const user = (who: string, name: string, role = 'sales_rep') => `INSERT INTO auth.users (id, instance_id, email, encrypted_password, aud, role, email_confirmed_at,
      confirmation_token, recovery_token, email_change, email_change_token_new, raw_user_meta_data, created_at, updated_at)
    SELECT '${who}', instance_id, '${mail(who)}', encrypted_password, aud, role, now(), '', '', '', '',
      '{"role":"${role}"}'::jsonb, now(), now() FROM auth.users WHERE id = '${admin}';
    UPDATE public.profiles SET full_name = '${name}', role = '${role}' WHERE id = '${who}';`;
  const job = (key: string, number: string, by: string, path: string, quote = 'NULL') =>
    `(${id(key)}, 'OR-${tag}-${number}', ${id('cust')}, 'scheduled', current_date, 40, '${path}', '${by}', ${quote}, 'Saved')`;
  const jobs = ['a', 'booked', 'mine', 'office', 'ta', 'tb', 'tc', 'closed', 'bill'];
  localSql(`BEGIN; SET LOCAL request.jwt.claim.sub = '${admin}';
    ${user(repA, `Rep A ${tag}`)} ${user(repB, `Rep B ${tag}`)} ${user(repC, `Rep C ${tag}`)} ${user(crew, `Sprayer ${tag}`, 'applicator')}
    UPDATE public.profiles SET role = role WHERE id = '${admin}';
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, account_number, assigned_tier) VALUES (${id('cust')}, 'Invented Rep Farm ${tag}', 'OR-${tag}', 1);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES (${id('f1')}, ${id('cust')}, 'North 40 ${tag}', 40);
    INSERT INTO public.products (id, product_name, product_form, unit_size, inventory_unit, current_cost, tier1_price) VALUES (${id('herb')}, 'Herbicide ${tag}', 'liquid', 'Gal', 'Gal', 5, 12);
    INSERT INTO public.inventory (product_id, location, quantity_available) VALUES (${id('herb')}, 'Main Warehouse', 500);
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES (${id('rig')}, 'Rep Rig ${tag}', 'ground', 'active');
    INSERT INTO public.ground_crews (id, name) VALUES (${id('crew')}, 'Rep Crew ${tag}');
    INSERT INTO public.ground_crew_members (crew_id, name) VALUES (${id('crew')}, 'Pat ${tag}');
    INSERT INTO public.quotes (id, quote_number, customer_id, created_by, salesman_id, tier, status) VALUES (${id('q')}, 'ORQ-${tag}', ${id('cust')}, '${repB}', '${repA}', 1, 'accepted');
    INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, total_acres, stock_path, created_by, quote_id, notes) VALUES
      ${job('a', '1', repA, 'at_completion')}, ${job('booked', '2', repB, 'at_completion', id('q'))}, ${job('mine', '3', repB, 'at_completion')},
      ${job('office', '4', admin, 'at_completion')}, ${job('ta', '5', repA, 'batch')}, ${job('tb', '6', repB, 'batch')}, ${job('tc', '7', repC, 'batch')}, ${job('closed', '8', repA, 'batch')}, ${job('bill', '9', repA, 'batch')};
    UPDATE public.jobs SET applicator_id = '${crew}', vehicle_id = ${id('rig')}, season = public.compute_season(current_date) WHERE id IN (${id('closed')}, ${id('bill')});
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ${jobs.map((key) => `(${id(key)}, ${id('f1')}, 40, 0)`).join(', ')};
    INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES ${jobs.map((key) => `(${id(key)}, ${id('f1')}, ${id('cust')}, 100, true)`).join(', ')};
    INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit, sort_order, warehouse) VALUES
      ${['ta', 'tb', 'tc', 'closed', 'bill'].map((key) => `(${id(`l-${key}`)}, ${id(key)}, ${id('herb')}, 10, 'gal', 0.25, 'gal/ac', 0, 'Main Warehouse')`).join(', ')};
    UPDATE public.job_chemicals SET cost_per_unit_cents = 500, price_per_unit_cents = 1200 WHERE job_id = ${id('bill')};
    UPDATE public.app_settings SET setting_value = '2026-12-05' WHERE setting_key = 'field_billing_start_date' AND setting_value = '';
    COMMIT;`);
});

const as = (user: string, sql: string) => localSql(`BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${user}","role":"authenticated"}', true) \\g /dev/null
  SET LOCAL ROLE authenticated; ${sql} \\g /dev/null
  COMMIT;`);
/** Rep A's batch job: a 10 gal tank is mixed, its 40 acres are sprayed, and Rep A closes it. */
function sprayAndClose(key: string, tank: string) {
  const line = `jsonb_build_array(jsonb_build_object('product_id', ${id('herb')}, 'amount', 10, 'unit', 'gal', 'job_id', ${id(key)}, 'job_chemical_id', ${id(`l-${key}`)}))`;
  as(repA, `SELECT public.confirm_field_load('${tank}', ${id('rig')}, 'Pat ${tag}', 400, 390, NULL, NULL, ARRAY[${id(key)}], ${line}, 'confirm-${tank}')`);
  const revision = localSql(`SELECT current_revision_id FROM public.field_loads WHERE id = '${tank}'`);
  const pass = JSON.stringify({ field_id: uuid('f1'), applicator_id: crew, vehicle_id: uuid('rig'), carrier_rate_gpa: 10, start_at: '2026-12-08T15:00:00Z', end_at: '2026-12-08T16:00:00Z',
    segments: [{ load_id: tank, sprayed_revision_id: revision, observed_revision_id: revision, applied_acres: 40 }] });
  const gauge = JSON.stringify({ load_id: tank, observed_revision_id: revision, leftover_gallons: 0, disposition: 'ran_dry' });
  as(crew, `SELECT public.save_field_work_pass(${id(key)}, '${pass}'::jsonb, NULL, NULL, '${gauge}'::jsonb, 'pass-${tank}')`);
  as(repA, `SELECT public.close_field_job(${id(key)}, 'close-${tank}')`);
}

test("the job page says whose job it is and asks once, and the rep's save goes through", async ({ page }, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, mail(repB));
  await openJob(page, 'a', '1');
  await expect(page.getByText(`This is Rep A ${tag}'s job. You can still change it. Only its rep, its applicator, the office or an admin can start or complete it.`)).toBeVisible();
  await shot(page, info, '01-job-strip-desktop');
  await noteBox(page).fill('Typed by Rep B');
  await press(page, 'Save Changes');
  await expect(question(page)).toContainText(`This is Rep A ${tag}'s job. Go ahead anyway?`);
  await shot(page, info, '02-job-question-desktop');
  await press(page, 'Go back');
  await expect(noteBox(page)).toHaveValue('Typed by Rep B');
  expect(notes('a')).toBe('Saved scheduled');
  await page.setViewportSize({ width: 820, height: 1180 });
  await press(page, 'Save Changes');
  await shot(page, info, '03-job-question-tablet');
  await fits(page);
  await press(page, 'Go ahead');
  await expect.poll(() => notes('a'), { timeout: 20_000 }).toBe('Typed by Rep B scheduled');
  await expect(page.getByRole('button', { name: 'Save Changes' })).toBeEnabled({ timeout: 20_000 });
  await noteBox(page).fill('Second save');
  await press(page, 'Save Changes');
  await expect.poll(() => notes('a'), { timeout: 20_000 }).toBe('Second save scheduled');
  await expect(question(page)).toHaveCount(0);

  // The booking's rep owns the job, though Rep B scheduled it. Cancel asks first, then its own question decides.
  await openJob(page, 'booked', '2');
  await expect(page.getByText(`This is Rep A ${tag}'s job.`)).toBeVisible();
  await shot(page, info, '04-booking-job-strip-tablet');
  await page.setViewportSize({ width: 390, height: 844 });
  await fits(page);
  await shot(page, info, '04-booking-job-strip-phone');
  await page.setViewportSize({ width: 820, height: 1180 });
  await press(page, 'Cancel Job');
  await press(page, 'Go ahead');
  await expect(question(page)).toContainText('This action cannot be undone');
  await question(page).getByRole('button', { name: 'Cancel Job' }).click();
  await expect.poll(() => notes('booked'), { timeout: 20_000 }).toBe('Saved cancelled');
  await expect(page.getByText(`This is Rep A ${tag}'s job.`, { exact: true })).toBeVisible({ timeout: 20_000 });

  // Rep B's own job and an office-made job: nothing shown, nothing asked.
  for (const [job, number] of [['mine', '3'], ['office', '4']]) {
    await openJob(page, job, number);
    await page.waitForLoadState('networkidle');
    await expect(page.getByText(/^This is .* job\./)).toHaveCount(0);
    await noteBox(page).fill('No question');
    await press(page, 'Save Changes');
    await expect.poll(() => notes(job), { timeout: 20_000 }).toBe('No question scheduled');
  }
});

test('a failed owner read never stops a save, and an admin is never asked', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000);
  await signIn(page, mail(repB));
  await page.route(/\/rest\/v1\/jobs\?.*salesman_id/, (route) => route.abort());
  await openJob(page, 'a', '1');
  await noteBox(page).fill('Owner unread');
  await press(page, 'Save Changes');
  await expect.poll(() => notes('a'), { timeout: 20_000 }).toBe('Owner unread scheduled');
  const context = await browser.newContext({ baseURL });
  const admin = await context.newPage();
  await signIn(admin, process.env.LOCAL_TEST_EMAIL!);
  await openJob(admin, 'a', '1');
  await admin.waitForLoadState('networkidle');
  await expect(admin.getByText(`This is Rep A ${tag}'s job`)).toHaveCount(0);
  await noteBox(admin).fill('By the admin');
  await press(admin, 'Save Changes');
  await expect.poll(() => notes('a'), { timeout: 20_000 }).toBe('By the admin scheduled');
  await context.close();
});

test('the mixer asks once for the tank, and not again on a retry, a correction or the leftover', async ({ page }, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 820, height: 1180 });
  await signIn(page, mail(repB));
  await page.goto('/mixer');
  for (const number of ['5', '6', '7']) await page.getByLabel(`Mix for OR-${tag}-${number}`).check();
  await page.getByRole('button', { name: /Mix a load/ }).click();
  await expect(page.getByLabel(/Gallons mixed now/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(`This tank has jobs that belong to Rep A ${tag} and Rep C ${tag}.`)).toBeVisible();
  for (const [label, option] of [['Rig', `Rep Rig ${tag}`], ['Mixed by', `Pat ${tag}`]]) {
    await page.getByRole('button', { name: new RegExp(label) }).first().click();
    await page.getByRole('option', { name: option }).click();
  }
  await page.getByLabel(/Gallons mixed now/).fill('300');
  await page.getByLabel('Water gallons').fill('270');
  for (const box of await page.getByLabel('Tank amount').all()) await box.fill('10');
  // A product that is on the tank already asks its own question first (Mason, 2026-12-26). Whose job it is comes at Confirm load, alone.
  await press(page, 'Add a product');
  await page.getByRole('combobox', { name: 'Product' }).last().fill(`Herbicide ${tag}`);
  await page.getByRole('option', { name: `Herbicide ${tag}` }).click();
  await expect(question(page)).toHaveCount(1);
  await expect(question(page)).toContainText('Already on this tank: 10 gal and 10 gal and 10 gal. Add more, or fix one of those rows?');
  await expect(question(page)).not.toContainText('belong to');
  await shot(page, info, '04-mixer-already-on-tank');
  await question(page).getByRole('button', { name: /^Go to row 1:/ }).click();
  await expect(question(page)).toHaveCount(0);
  await expect(page.getByLabel('Tank amount')).toHaveCount(3);
  await press(page, 'Confirm load');
  await expect(question(page)).toContainText(`This tank has jobs that belong to Rep A ${tag} and Rep C ${tag}. A job that has not started yet starts now. A field where one farm was picked to pay for all of it then bills by Field Setup, or to its owner. Go ahead anyway?`);
  await shot(page, info, '05-mixer-question-tablet');
  await fits(page);
  await press(page, 'Go back');
  await expect(page.getByLabel(/Gallons mixed now/)).toHaveValue('300');
  const loads = () => localSql(`SELECT count(DISTINCT load_id) FROM public.field_load_jobs WHERE job_id = ${id('ta')}`);
  expect(loads()).toBe('0');

  // The first save reaches the database, but its reply is lost. The retry sends the same request without asking.
  const sent: string[] = [];
  await page.route('**/rest/v1/rpc/confirm_field_load', async (route) => {
    sent.push(route.request().postData() ?? '');
    if (sent.length > 1) return route.continue();
    expect((await route.fetch()).ok()).toBe(true);
    return route.abort('connectionreset');
  });
  await press(page, 'Confirm load');
  await press(page, 'Go ahead');
  await expect(page.getByText(/Tap Confirm load again/).first()).toBeVisible({ timeout: 20_000 });
  await press(page, 'Confirm load');
  await expect(page.getByText(/Mark the tank/)).toBeVisible({ timeout: 20_000 });
  await expect(question(page)).toHaveCount(0);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toBe(sent[0]);
  expect(loads()).toBe('1');

  await press(page, 'Correct load');
  await expect(page.getByRole('button', { name: 'Save correction' })).toBeVisible({ timeout: 20_000 });
  await press(page, 'Cancel correction');
  await press(page, 'To a tote');
  await page.getByLabel('Gallons left').fill('5');
  await press(page, 'Save leftover');
  await expect(page.getByText(/Leftover: To a tote, 5 gal/)).toBeVisible({ timeout: 20_000 });
});

test('a tank opened later asks before Correct load, and the correction is saved', async ({ page }, info) => {
  test.setTimeout(120_000);
  const line = `jsonb_build_array(jsonb_build_object('product_id', ${id('herb')}, 'amount', 10, 'unit', 'gal', 'job_id', ${id('ta')}, 'job_chemical_id', ${id('l-ta')}))`;
  localSql(`BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${repA}","role":"authenticated"}', true) \\g /dev/null
    SET LOCAL ROLE authenticated;
    SELECT public.confirm_field_load('${load}', ${id('rig')}, 'Pat ${tag}', 300, 290, NULL, NULL, ARRAY[${id('ta')}], ${line}, 'confirm-${load}') \\g /dev/null
    COMMIT;`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, mail(repB));
  await page.goto(`/mixer?load=${load}`);
  await expect(page.getByText(`This tank has a job that belongs to Rep A ${tag}.`)).toBeVisible({ timeout: 20_000 });
  await shot(page, info, '06-mixer-tank-strip-desktop');
  await press(page, 'Correct load');
  await expect(question(page)).toContainText(`This tank has a job that belongs to Rep A ${tag}. Go ahead anyway?`);
  await shot(page, info, '07-mixer-correct-question-desktop');
  for (const [width, height] of [[1180, 820], [820, 1180], [390, 844], [360, 800]]) {
    await page.setViewportSize({ width, height });
    await fits(page);
    await shot(page, info, `07-mixer-correct-question-${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await press(page, 'Go ahead');
  await page.getByLabel('Tank amount').first().fill('12');
  await page.getByLabel('Reason for the correction').fill('Meter was off');
  await press(page, 'Save correction');
  await expect(page.getByText('Load corrected. Stock was adjusted to match.').first()).toBeVisible({ timeout: 20_000 });
  expect(localSql(`SELECT i.input_amount::numeric(10,1) FROM public.field_load_inputs i JOIN public.field_loads l ON l.current_revision_id = i.revision_id WHERE l.id = '${load}'`)).toBe('12.0');
});

test('Mass Edit and Delete say how many jobs are other reps\'', async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, mail(repB));
  await page.goto('/jobs');
  await page.getByPlaceholder(/search/i).first().fill(`OR-${tag}`);
  await expect(page.getByText(`OR-${tag}-1`).first()).toBeVisible({ timeout: 20_000 });
  for (const number of ['1', '3', '4']) await page.getByRole('row').filter({ hasText: `OR-${tag}-${number}` }).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Mass Edit' }).click();
  await expect(page.getByText(`1 of these 3 jobs belongs to another rep (Rep A ${tag}).`)).toBeVisible({ timeout: 20_000 });
  await shot(page, info, '08-mass-edit-desktop');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Delete Jobs' }).click();
  await expect(page.getByText(`1 of these 3 jobs belongs to another rep (Rep A ${tag}).`)).toBeVisible({ timeout: 20_000 });
  await shot(page, info, '09-delete-desktop');
});

test('a closed job asks before Correct job is saved, over its own form, and once for the visit', async ({ page }, info) => {
  test.setTimeout(180_000);
  sprayAndClose('closed', closedLoad);
  const corrections = () => localSql(`SELECT coalesce(string_agg(reason || ' ' || (closed_at IS NOT NULL), ','), 'none') FROM public.field_job_corrections WHERE job_id = ${id('closed')}`);

  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, mail(repB));
  await page.goto(`/jobs/${uuid('closed')}`);
  await expect(page.getByText(`This is Rep A ${tag}'s job.`, { exact: true })).toBeVisible({ timeout: 20_000 });
  await press(page, 'Correct job');
  const form = page.getByRole('dialog');
  const reason = form.getByRole('textbox');
  await reason.fill('Wrong acres');
  await press(page, 'Start correction');
  await expect(question(page)).toContainText(`This is Rep A ${tag}'s job. Go ahead anyway?`);
  await shot(page, info, '10-closed-job-question-desktop');
  // The question is on top of the form: Tab goes round its two buttons, and Escape closes it alone.
  const reached = new Set<string>();
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab');
    reached.add(await page.evaluate(() => (document.activeElement?.closest('[role="alertdialog"]') ? document.activeElement.textContent ?? '' : 'outside')));
  }
  expect([...reached].sort()).toEqual(['Go ahead', 'Go back']);
  await page.keyboard.press('Escape');
  await expect(question(page)).toHaveCount(0);
  await expect(reason).toHaveValue('Wrong acres');
  await expect(reason).toBeEnabled();
  expect(corrections()).toBe('none');
  await press(page, 'Start correction');
  for (const [width, height] of [[820, 1180], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await fits(page);
    await shot(page, info, `10-closed-job-question-${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await press(page, 'Go ahead');
  await expect(page.getByText('Being corrected', { exact: true })).toBeVisible({ timeout: 20_000 });
  expect(corrections()).toBe('Wrong acres false');
  await expect(form).toHaveCount(0);
  await press(page, 'Finish correction');
  await question(page).getByRole('button', { name: 'Finish correction' }).click();
  await expect.poll(corrections, { timeout: 20_000 }).toBe('Wrong acres true');
});

test("billing another rep's job asks before Make invoices, and makes one bill", async ({ page }, info) => {
  test.setTimeout(180_000);
  sprayAndClose('bill', billLoad);
  // Rep A saved the price, so making the invoice is the first change Rep B can make here.
  as(repA, `SELECT public.choose_field_job_billing(p_job_id => ${id('bill')}, p_state => public.preview_field_job_invoices(${id('bill')})->>'state', p_kind => 'price',
    p_target_id => ${id('herb')}, p_value => '1200', p_reason => NULL, p_source => 'job', p_idempotency_key => 'price-${billLoad}')`);
  const bills = () => localSql(`SELECT count(*) FROM public.invoices WHERE job_id = ${id('bill')} AND status = 'unposted' AND deleted_at IS NULL`);
  const sent: string[] = [];
  page.on('request', (request) => { if (request.url().endsWith('/rpc/invoice_field_job')) sent.push(request.postData() ?? ''); });
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, mail(repB));
  await page.goto(`/jobs/${uuid('bill')}?tab=billing`);
  await expect(page.getByText(`This is Rep A ${tag}'s job.`, { exact: true })).toBeVisible({ timeout: 20_000 });
  const billing = page.locator('#job-billing');
  const confirm = page.getByRole('dialog');
  const make = confirm.getByRole('button', { name: 'Make invoice', exact: true });
  await billing.getByRole('button', { name: 'Make invoice', exact: true }).click({ timeout: 30_000 });
  await make.click();
  await expect(question(page)).toContainText(`This is Rep A ${tag}'s job. Go ahead anyway?`);
  await shot(page, info, '11-billing-question-desktop');
  await press(page, 'Go back');
  await expect(question(page)).toHaveCount(0);
  await expect(make).toBeEnabled();
  expect(sent).toHaveLength(0);
  expect(bills()).toBe('0');
  await make.click();
  for (const [width, height] of [[820, 1180], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await fits(page);
    await shot(page, info, `11-billing-question-${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await press(page, 'Go ahead');
  await expect(confirm).toHaveCount(0, { timeout: 20_000 });
  await expect(billing.getByRole('button', { name: 'Send back' })).toBeVisible({ timeout: 20_000 });
  expect(sent).toHaveLength(1);
  expect(bills()).toBe('1');
  // Asked once for the visit: sending it back is not asked about again.
  await billing.getByRole('button', { name: 'Send back' }).click();
  await confirm.getByLabel(/Reason/).fill('Wrong price');
  await confirm.getByRole('button', { name: 'Send back' }).click();
  await expect.poll(bills, { timeout: 20_000 }).toBe('0');
  await expect(question(page)).toHaveCount(0);
});
