import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql as sql } from './local-db';

// Issue 3230 (docs/plans/2026-12-24-application-service-screens-CONTRACT.md): the office screens for application
// services against the real schema, as an admin and as a sales rep on their own and on another rep's job.
const [customer, rig, otherRig, vendor, service, plainService] = Array.from({ length: 6 }, () => randomUUID());
const run = rig.slice(0, 8);
const names = {
  customer: `Invented Service Farm ${run}`,
  rig: `Invented Rig ${run}`,
  otherRig: `Invented Spare Rig ${run}`,
  vendor: `Invented Air Company ${run}`,
  service: `Invented Y-Drop ${run}`,
  plainService: `Invented Terragator ${run}`,
};
const jobIds = `SELECT id FROM public.jobs WHERE customer_id = '${customer}'`;
const OWNER_ONLY = 'Only the sales rep who made this job, or an admin, can change its application service.';
const JOB_SAVE = '/rpc/save_job';
let rep = '';

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}
const asAdmin = (page: Page) => signIn(page, process.env.LOCAL_TEST_EMAIL!, process.env.LOCAL_TEST_PASSWORD!);
const asRep = (page: Page) => signIn(page, process.env.LOCAL_REP_EMAIL!, process.env.LOCAL_REP_PASSWORD!);

const select = (page: Page, label: string) => page.locator(`div:has(> label:text-is("${label}")) select`).first();
const vehicle = (page: Page) => select(page, 'Vehicle');
const picker = (page: Page) => select(page, 'Application Service');
const carrierRate = (page: Page) => page.getByPlaceholder('e.g. 15').first();
const savedRow = (job: string) => sql(`SELECT concat_ws('|', coalesce(vehicle_id::text, 'none'), coalesce(carrier_rate_gpa::float8::text, 'none'),
  coalesce(application_service_id::text, 'none'), coalesce(application_service_bills_customer::text, 'none'), coalesce(application_service_vendor_id::text, 'none'))
  FROM public.jobs WHERE id = '${job}';`);

async function openNewJob(page: Page) {
  await page.goto(`/jobs/new?customer_id=${customer}`);
  await expect(page.getByRole('heading', { name: /New Job/ })).toBeVisible();
  await expect(picker(page).locator(`option[value="${service}"]`)).toHaveCount(1);
  await expect(vehicle(page).locator(`option[value="${rig}"]`)).toHaveCount(1);
}

/** Saves, pressing again only when the screen says it sent nothing because the label policy was still loading. */
async function save(page: Page, name: RegExp): Promise<string> {
  const response = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(JOB_SAVE), { timeout: 60_000 });
  const notYet = page.getByText('Checking the label-rate policy — try Save again in a moment.', { exact: true }).first();
  const refused = () => Promise.race([
    response.then(() => false),
    notYet.waitFor({ state: 'visible', timeout: 2000 }).then(() => true, () => false),
  ]);
  await page.getByRole('button', { name }).click();
  while (await refused()) {
    await notYet.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name }).click();
  }
  const saved = await response;
  expect(saved.status(), await saved.text()).toBe(200);
  await expect(page).toHaveURL(/\/jobs\/[0-9a-f-]{36}$/);
  // The page reloads the saved job before it can be edited again.
  await expect(page.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
  return page.url().split('/').at(-1)!;
}

test.describe.configure({ mode: 'serial' });
test.beforeEach(() => { test.setTimeout(120_000); });

test.beforeAll(() => {
  rep = sql(`SELECT id FROM public.profiles WHERE email = '${process.env.LOCAL_REP_EMAIL!}';`);
  expect(rep).toMatch(/^[0-9a-f-]{36}$/i);
  sql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, assigned_tier, assigned_sales_rep) VALUES ('${customer}', '${names.customer}', 1, '${rep}');
    INSERT INTO public.vendors (id, name) VALUES ('${vendor}', '${names.vendor}');
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES
      ('${rig}', '${names.rig}', 'ground', 'active'), ('${otherRig}', '${names.otherRig}', 'ground', 'active');
    INSERT INTO public.application_services (id, name, vehicle_id, default_rate_per_acre_cents) VALUES
      ('${service}', '${names.service}', '${rig}', 700), ('${plainService}', '${names.plainService}', NULL, 900);
    COMMIT;`);
});

test.afterAll(() => {
  // Invented test rows only, in the local test database.
  sql(`BEGIN; SET LOCAL session_replication_role = replica;
    DELETE FROM public.activity_feed WHERE related_entity_id IN (${jobIds}) OR related_entity_id = '${service}'
      OR description LIKE '%${run}%' OR description IN (SELECT 'Job ' || job_number || ' updated' FROM public.jobs WHERE customer_id = '${customer}');
    DELETE FROM public.idempotency_keys k WHERE k.result->>'service_id' = '${service}'
      OR EXISTS (SELECT 1 FROM (${jobIds}) j WHERE k.result::text LIKE '%' || j.id || '%');
    DELETE FROM public.job_applied_info WHERE job_id IN (${jobIds});
    DELETE FROM public.jobs WHERE customer_id = '${customer}';
    DELETE FROM public.application_services WHERE id IN ('${service}', '${plainService}');
    DELETE FROM public.vehicles WHERE id IN ('${rig}', '${otherRig}');
    DELETE FROM public.vendors WHERE id = '${vendor}';
    DELETE FROM public.customers WHERE id = '${customer}';
    COMMIT;`);
});

test('admin: the vehicle page saves a normal carrier rate', async ({ page }) => {
  await asAdmin(page);
  await page.goto(`/vehicles/${rig}`);
  const rate = page.getByLabel('Normal carrier rate (gal/acre)');
  await expect(rate).toHaveValue('');
  await rate.fill('0');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText('Normal carrier rate must be blank, or a number from 0.001 to 1,000,000.')).toBeVisible();
  await rate.fill('15');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText('Vehicle saved', { exact: true })).toBeVisible();
  await page.reload();
  await expect(rate).toHaveValue('15');
  await page.screenshot({ path: test.info().outputPath('vehicle.png'), fullPage: true });
  expect(sql(`SELECT default_carrier_gpa::float8 FROM public.vehicles WHERE id = '${rig}';`)).toBe('15');
});

test('admin: the service page locks the billing answer and saves the outside company', async ({ page }) => {
  await asAdmin(page);
  await page.goto(`/application-services/${service}`);
  const billed = page.getByRole('checkbox', { name: 'CRX bills the customer for this service' });
  await expect(billed).toBeChecked();
  await expect(billed).toBeDisabled();
  await expect(page.getByText(/^Locked on for now: every invoice still charges the service fee/)).toBeVisible();
  const company = page.getByLabel('Outside company', { exact: true });
  await expect(company).toBeEnabled();
  // The protected Customer row is a stock source: the database refuses it, so it is not offered.
  const customerRow = sql('SELECT id FROM public.vendors WHERE is_customer_source;');
  expect(customerRow).toMatch(/^[0-9a-f-]{36}$/i);
  await expect(company.locator(`option[value="${customerRow}"]`)).toHaveCount(0);

  await company.selectOption(vendor);
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText('Service saved', { exact: true })).toBeVisible();
  await page.reload();
  await expect(company).toHaveValue(vendor);
  await page.screenshot({ path: test.info().outputPath('service.png'), fullPage: true });
  const row = () => sql(`SELECT concat_ws('|', bills_customer, coalesce(outside_vendor_id::text, 'none')) FROM public.application_services WHERE id = '${service}';`);
  expect(row()).toBe(`t|${vendor}`);

  // Cleared, it stays cleared through a reload; then back, for the jobs below.
  await company.selectOption('');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect.poll(row).toBe('t|none');
  await page.reload();
  await expect(company).toBeEnabled();
  await expect(company).toHaveValue('');
  await company.selectOption(vendor);
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect.poll(row).toBe(`t|${vendor}`);

  await page.goto('/application-services');
  await expect(page.getByRole('row').filter({ hasText: names.service })).toContainText(names.vendor);
});

test('admin: a cleared vehicle and carrier rate stay cleared, and the screen says when saving fills the vehicle', async ({ page }) => {
  await asAdmin(page);
  await openNewJob(page);
  await picker(page).selectOption(service);
  await expect(vehicle(page)).toHaveValue(rig);
  await expect(carrierRate(page)).toHaveValue('15');
  await expect(page.getByText('Billed by CRX: Yes')).toBeVisible();
  await expect(page.getByText(`Outside company: ${names.vendor}`)).toBeVisible();

  await vehicle(page).selectOption('');
  await expect(carrierRate(page)).toHaveValue('');
  const willFill = page.getByText(`Saving will put ${names.rig} on this job, because it goes with this service. To leave Vehicle empty, save first, then clear it and save again.`);
  await expect(willFill).toBeVisible();
  await page.locator('#job-details').screenshot({ path: test.info().outputPath('will-fill.png') });

  const job = await save(page, /^Save Job/);
  // The database filled the vehicle, exactly as the note said, and copied the service's answers.
  expect(savedRow(job)).toBe(`${rig}|none|${service}|true|${vendor}`);
  await expect(vehicle(page)).toHaveValue(rig);

  // Clearing it again now sticks, through the save and a reload.
  await vehicle(page).selectOption('');
  await expect(willFill).toHaveCount(0);
  await save(page, /^Save Changes$/);
  await page.reload();
  await expect(picker(page)).toHaveValue(service);
  await expect(vehicle(page)).toHaveValue('');
  expect(savedRow(job)).toBe(`none|none|${service}|true|${vendor}`);

  // A rate, then cleared: stays cleared through the save.
  await vehicle(page).selectOption(rig);
  await expect(carrierRate(page)).toHaveValue('15');
  await save(page, /^Save Changes$/);
  expect(savedRow(job)).toBe(`${rig}|15|${service}|true|${vendor}`);
  await carrierRate(page).fill('');
  await save(page, /^Save Changes$/);
  await page.reload();
  await expect(vehicle(page)).toHaveValue(rig);
  await expect(carrierRate(page)).toHaveValue('');
  expect(savedRow(job)).toBe(`${rig}|none|${service}|true|${vendor}`);
});

test('admin: a failed look-up is an error with Try again, and a late reply refills nothing, and the job still saves', async ({ page }) => {
  await asAdmin(page);
  await openNewJob(page);
  const isRigLookup = (url: URL) => url.pathname.endsWith('/rest/v1/application_services')
    && url.searchParams.get('select')?.replaceAll(' ', '') === 'is_active,vehicle:vehicles(id,vehicle_name,vehicle_type,category,capacity_gallons,capacity_unit,status)';
  const failure = page.getByText(/^Couldn't check which vehicle goes with this service/);

  await page.route(isRigLookup, (route) => route.abort());
  await picker(page).selectOption(service);
  await expect(failure).toBeVisible({ timeout: 30_000 });
  await expect(vehicle(page)).toHaveValue('');
  await page.locator('#job-details').screenshot({ path: test.info().outputPath('lookup-failed.png') });
  await page.unroute(isRigLookup);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(vehicle(page)).toHaveValue(rig);
  await expect(carrierRate(page)).toHaveValue('15');
  await expect(failure).toHaveCount(0);

  // Hold the next look-up, clear the rate by hand, then let the reply land.
  const { promise: gate, resolve: release } = Promise.withResolvers<void>();
  await picker(page).selectOption(plainService);
  await expect(vehicle(page)).toHaveValue('');
  await page.route(isRigLookup, async (route) => { await gate; await route.continue(); });
  await carrierRate(page).fill('9');
  await picker(page).selectOption(service);
  await carrierRate(page).fill('');
  release();
  await expect(vehicle(page)).toHaveValue(rig);
  await expect(page.getByRole('button', { name: /^Save Job/ })).toBeEnabled();
  await expect(carrierRate(page)).toHaveValue('');
  await page.unroute(isRigLookup);

  // Saving while the look-up is still failed: the job saves, and the database adds the vehicle as the note says.
  await page.route(isRigLookup, (route) => route.abort());
  await openNewJob(page);
  await picker(page).selectOption(service);
  await expect(failure).toBeVisible({ timeout: 30_000 });
  const job = await save(page, /^Save Job/);
  expect(savedRow(job)).toBe(`${rig}|none|${service}|true|${vendor}`);
  await expect(vehicle(page)).toHaveValue(rig);
});

test('admin: a vehicle retired while the page was open is not filled in, and gets a warning when picked', async ({ page }) => {
  await asAdmin(page);
  await openNewJob(page);
  sql(`UPDATE public.vehicles SET status = 'inactive' WHERE id = '${rig}';`);
  try {
    await picker(page).selectOption(service);
    await expect(page.getByText(`Outside company: ${names.vendor}`)).toBeVisible();
    await expect(page.getByRole('button', { name: /^Save Job/ })).toBeEnabled();
    await expect(vehicle(page)).toHaveValue('');
    await expect(page.getByText(/^Saving will put/)).toHaveCount(0);

    // The page's own list is older, so it still offers the vehicle.
    await vehicle(page).selectOption(rig);
    const warning = page.getByText(`${names.rig} is not active right now. Pick another vehicle, or save with it if that is right.`);
    await expect(warning).toBeVisible();
    await page.locator('#job-details').screenshot({ path: test.info().outputPath('retired.png') });
    await vehicle(page).selectOption('');
    await expect(warning).toHaveCount(0);
    const job = await save(page, /^Save Job/);
    expect(savedRow(job)).toBe(`none|none|${service}|true|${vendor}`);
  } finally {
    sql(`UPDATE public.vehicles SET status = 'active' WHERE id = '${rig}';`);
  }
});

test('admin: a vehicle put back in use while the page was open is filled in from its service, with its rate', async ({ page }) => {
  await asAdmin(page);
  sql(`UPDATE public.vehicles SET status = 'inactive' WHERE id = '${rig}';`);
  try {
    await page.goto(`/jobs/new?customer_id=${customer}`);
    await expect(picker(page).locator(`option[value="${service}"]`)).toHaveCount(1);
    await expect(vehicle(page).locator(`option[value="${otherRig}"]`)).toHaveCount(1);
    await expect(vehicle(page).locator(`option[value="${rig}"]`)).toHaveCount(0);
  } finally {
    sql(`UPDATE public.vehicles SET status = 'active' WHERE id = '${rig}';`);
  }
  await picker(page).selectOption(service);
  await expect(vehicle(page)).toHaveValue(rig);
  await expect(carrierRate(page)).toHaveValue('15');
  const job = await save(page, /^Save Job/);
  expect(savedRow(job)).toBe(`${rig}|15|${service}|true|${vendor}`);
});

test('sales rep: changes the service on their own job, and sees it locked with a reason on another rep\'s job', async ({ page }) => {
  // The admin's job from the test above, still on the first service.
  const othersJob = sql(`SELECT id FROM public.jobs WHERE customer_id = '${customer}' AND created_by <> '${rep}' ORDER BY created_at LIMIT 1;`);
  await asRep(page);
  await openNewJob(page);
  await expect(picker(page)).toBeEnabled();
  await picker(page).selectOption(plainService);
  const own = await save(page, /^Save Job/);
  expect(sql(`SELECT created_by FROM public.jobs WHERE id = '${own}';`)).toBe(rep);
  expect(savedRow(own)).toBe(`none|none|${plainService}|true|none`);
  await expect(picker(page)).toBeEnabled();
  await expect(page.getByText(OWNER_ONLY)).toHaveCount(0);
  await picker(page).selectOption(service);
  await expect(vehicle(page)).toHaveValue(rig);
  await expect(carrierRate(page)).toHaveValue('15');
  await expect(page.getByText(`Outside company: ${names.vendor}`)).toBeVisible();
  await save(page, /^Save Changes$/);
  expect(savedRow(own)).toBe(`${rig}|15|${service}|true|${vendor}`);

  await page.goto(`/jobs/${othersJob}`);
  await expect(picker(page)).toHaveValue(service);
  await expect(picker(page)).toBeDisabled();
  await expect(page.getByText(OWNER_ONLY)).toBeVisible();
  await page.locator('#job-details').screenshot({ path: test.info().outputPath('other-rep.png') });
  // The rest of the job still saves for the rep, and the service stays.
  await vehicle(page).selectOption(otherRig);
  await save(page, /^Save Changes$/);
  expect(savedRow(othersJob)).toBe(`${otherRig}|none|${service}|true|${vendor}`);
});

test('admin: a new job fills in the customer\'s default service, and leaves it out once it is switched off (#2908)', async ({ page }) => {
  const asOwner = (change: string) => sql(`BEGIN; SET LOCAL session_replication_role = replica; ${change} COMMIT;`);
  asOwner(`UPDATE public.customers SET default_application_service_id = '${plainService}' WHERE id = '${customer}';`);
  const pickCustomer = async () => {
    await page.goto('/jobs/new');
    await expect(picker(page).locator(`option[value="${service}"]`)).toHaveCount(1);
    await select(page, 'Customer *').selectOption(customer);
  };
  await asAdmin(page);
  await pickCustomer();
  await expect(picker(page)).toHaveValue(plainService);

  asOwner(`UPDATE public.application_services SET is_active = false WHERE id = '${plainService}';`);
  await pickCustomer();
  await expect(picker(page)).toHaveValue('');
  await expect(picker(page).locator('option:checked')).toHaveText('No service fee');
  await page.locator('#job-details').screenshot({ path: test.info().outputPath('default-switched-off.png') });
  const job = await save(page, /^Save Job/);
  expect(sql(`SELECT coalesce(application_service_id::text, 'none') FROM public.jobs WHERE id = '${job}';`)).toBe('none');
});
