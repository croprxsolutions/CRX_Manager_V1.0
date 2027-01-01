import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  TABLET, asOwner, asPerson, closeJob, fillPass, makeField, makePeople, makeWorld, markDone, mixedDaysAgo, mixTank, onHand, openPhoneJob, readBatchStock,
  retirePeople, savePass, schedule, setBatchStock, windows, type Job, type Person, type Role, type Windows, type World,
} from './field-season-people';
import { localSql } from './local-db';

// What a rig carries in, on the mix form before Confirm: as the mixer sees it when the earlier job is closed or billed, when there is
// nothing to take, when an amount cannot be known and when the read fails. The mixer here was never on the earlier job and did not
// mix its tank. Invented data on the local copy; every step goes through the screen of the person who does it.
const run = randomUUID().slice(0, 4).toUpperCase();
const CARRY_IN = '**/rest/v1/rpc/get_rig_carry_in';
const JOB_LIST = '**/rest/v1/rpc/get_mixable_jobs';
const FIRST_LOAD = 'No earlier load is recorded for this rig. Check the tank before filling.';
const NOT_CHECKED = 'Carry-in could not be checked. Confirm counts the leftover recorded for this rig, which may differ from what is in the tank. Check the tank before filling.';
let people: Record<Role, Person>;
let batchBefore = false;
let w: Windows;
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled' });
/** A picture with `box` in the middle, clear of the header above it and the pinned button below it. */
async function shotOf(box: Locator, name: string) {
  await box.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await shot(box.page(), name);
}
const jobStatus = (job: Job) => localSql(`SELECT status FROM public.jobs WHERE id='${job.id}';`);
const rigId = (name: string) => localSql(`SELECT id FROM public.vehicles WHERE vehicle_name='${name}';`);

test.beforeAll(() => { batchBefore = readBatchStock(); setBatchStock(true); people = makePeople(run); });
test.afterAll(() => { setBatchStock(batchBefore); if (people) retirePeople(people); });
test.beforeEach(({ browser, baseURL }) => { test.setTimeout(420_000); w = windows(browser, people, baseURL!); });
test.afterEach(async () => {
  const info = test.info();
  if (info.status !== info.expectedStatus) for (const [role, page] of w.open) await page.screenshot({ path: info.outputPath(`failed-${role}.png`), fullPage: true }).catch(() => undefined);
  await w.close();
});

/** The mix form for one job, from the job list. A tank shown from before is left first. */
async function openForm(page: Page, job: Job) {
  const back = page.getByRole('button', { name: 'Back to jobs' });
  if (await back.isVisible()) await back.click();
  await page.goto('/mixer');
  await page.getByLabel(`Mix for ${job.number}`).check();
  await page.getByRole('button', { name: /Mix a load for 1 job/ }).click();
  await expect(page.getByRole('heading', { name: 'Confirm load' })).toBeVisible();
}
async function pickRig(page: Page, rig: string) {
  await page.locator('#mixer-load').getByRole('button', { name: /Rig/ }).click();
  await page.getByRole('option', { name: rig, exact: true }).click();
}
/** The mix form for one job, opened from the end of a long job list. The jobs added to the list are only in this page's answer. */
async function openFromLongList(page: Page, job: Job) {
  await page.route(JOB_LIST, async (route) => {
    const response = await route.fetch();
    const jobs = await response.json() as object[];
    const more = Array.from({ length: 30 }, (_, i) => ({ ...jobs[0], job_id: randomUUID(), job_number: `LONG-LIST-${i + 1}` }));
    await route.fulfill({ response, json: [...jobs, ...more] });
  });
  await page.goto('/mixer');
  await page.getByLabel(`Mix for ${job.number}`).check();
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
  expect(await page.evaluate(() => window.scrollY > 2 * window.innerHeight)).toBe(true);
  await page.getByRole('button', { name: /Mix a load for 1 job/ }).click();
  await expect(page.getByRole('heading', { name: 'Confirm load' })).toBeVisible();
}
/** Wholly on screen: below the header and above the pinned button. */
const isClear = (box: Locator) => box.evaluate((el) => {
  const { top, bottom } = el.getBoundingClientRect();
  return top >= document.querySelector('header')!.getBoundingClientRect().bottom && bottom <= document.querySelector('[data-pinned-action]')!.getBoundingClientRect().top;
});
/** The box that names what is carried in. */
const carried = (page: Page, gallons: number) => page.getByRole('status').filter({ hasText: `Already in this rig: ${gallons} gal carried in from its last load.` });
async function showsCarried(page: Page, gallons: number, products: string[]) {
  await expect(carried(page, gallons)).toBeVisible();
  await expect(carried(page, gallons).getByRole('listitem')).toHaveText(products);
}
/** On the tank just saved, still on screen. */
async function recordLeftover(page: Page, choice: 'Ran dry' | 'Carried to next load', gallons?: string) {
  await page.getByRole('button', { name: choice }).click();
  if (gallons) await page.getByLabel('Gallons left').fill(gallons);
  await page.getByRole('button', { name: 'Save leftover' }).click();
  await expect(page.getByText(`Leftover: ${choice}${gallons ? `, ${gallons} gal` : ''}`)).toBeVisible();
}
/** The rep marks the Wetter on a saved job as the customer's own. */
async function customerSupplies(page: Page, farm: World, job: Job) {
  await page.goto(`/jobs/${job.id}`);
  // The editor refuses a save until its label policy has been read.
  await page.waitForLoadState('networkidle');
  // Its line prints the product's id. A reopened job does not always list its products in the order they were saved.
  const line = page.locator('#job-chemicals div.space-y-3 > div.border.rounded-lg').filter({ hasText: `Product ID: ${farm.wet.id}` });
  const source = line.getByLabel('Sourced from', { exact: true });
  await expect(source).toBeEnabled();
  await source.selectOption(localSql('SELECT id FROM public.vendors WHERE is_customer_source;'));
  const reply = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/rpc/save_job'));
  await page.getByRole('button', { name: 'Save Changes' }).click();
  const saved = await reply;
  expect(saved.ok(), await saved.text()).toBe(true);
  expect(localSql(`SELECT string_agg(product_id || ' ' || customer_supplied, ',') FROM public.job_chemicals WHERE job_id='${job.id}' AND customer_supplied;`)).toBe(`${farm.wet.id} true`);
}

const LINES = (farm: World) => [{ product: farm.weed, rate: '0.1875' }, { product: farm.wet, rate: '0.05' }];
/** Of 260 gallons with 4.875 gal of Weedout and 1.3 gal of the customer's own Wetter, 60 are left. */
const LEFT = (farm: World) => [`${farm.weed.name}: 1.125 Gal`, `${farm.wet.name} (customer's own): 0.3 Gal`];
/** A job mixed by the rep and sprayed by its applicator, with 60 gallons staying in the tank, then closed by the office. */
async function closedWithLeftover(farm: World): Promise<Job> {
  const north = makeField(farm, 'North', 20);
  const [rep, phone, admin] = [await w.as('rep'), await w.as('applicator'), await w.as('admin')];
  const job = await schedule(rep, farm, { fields: [[north, 20]], gpa: 10, applicator: people.applicator, lines: LINES(farm) });
  await customerSupplies(rep, farm, job);
  const tank = await mixTank(rep, farm, job, { amounts: [[farm.weed, '4.875'], [farm.wet, '1.3']], mixed: '260', water: '253.825' });
  // The customer's own product takes no CRX stock.
  expect([onHand(farm.weed), onHand(farm.wet)]).toEqual([995.125, 1000]);
  await openPhoneJob(phone, job);
  await fillPass(phone, { plot: north, acres: '20', tank, crew: farm.crew, end: 'Gallons left, staying in the tank', gallonsLeft: '60' });
  await savePass(phone);
  await markDone(phone, job);
  await closeJob(admin, job);
  expect(jobStatus(job)).toBe('completed');
  return job;
}

for (const state of ['closed', 'invoiced'] as const) {
  test(`the earlier job is ${state}: a mixer who was not on it sees the gallons and each product, and the saved tank says the same`, async () => {
    const farm = makeWorld(`${run}-${state === 'closed' ? 1 : 2}`, people.admin);
    const west = makeField(farm, 'West', 26);
    const earlier = await closedWithLeftover(farm);
    const [rep, mixer] = [await w.as('rep'), await w.as('mixer')];
    // Set here, not through the billing tab: this walk is about what the mixer sees once the earlier job is billed.
    if (state === 'invoiced') asOwner(`UPDATE public.jobs SET status = 'invoiced' WHERE id = '${earlier.id}';`);
    expect(jobStatus(earlier)).toBe(state === 'invoiced' ? 'invoiced' : 'completed');
    const next = await schedule(rep, farm, { fields: [[west, 26]], gpa: 10, applicator: people.applicator, lines: LINES(farm) });

    // The job list still leaves the figure out for this mixer; the form does not.
    await mixer.goto('/mixer');
    const listed = mixer.getByRole('listitem').filter({ hasText: `${next.number} · ` });
    await expect(listed).toBeVisible();
    await expect(listed).not.toContainText('carried on the rig');
    await openForm(mixer, next);
    await showsCarried(mixer, 60, LEFT(farm));
    await expect(carried(mixer, 60)).toContainText('Estimated from recorded loads:');
    await expect(carried(mixer, 60)).toContainText('Confirm counts it for you. Enter only what you add now; the recipe below is the full plan.');
    await expect(carried(mixer, 60)).not.toContainText('current mix');
    // Nothing of the earlier job but the products.
    await expect(carried(mixer, 60)).not.toContainText(earlier.number);
    await expect(carried(mixer, 60)).not.toContainText(farm.home.name);
    await shotOf(carried(mixer, 60), `1-carried-${state}`);
    if (state === 'closed') {
      await mixer.setViewportSize({ width: 375, height: 812 });
      await showsCarried(mixer, 60, LEFT(farm));
      expect(await mixer.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await shotOf(carried(mixer, 60), '1-carried-375-wide');
      await mixer.setViewportSize(TABLET);
    }

    // Confirm takes those 60 gallons, and the saved tank lists the same products and amounts.
    const tank = await mixTank(mixer, farm, next, { amounts: [[farm.weed, '3.75'], [farm.wet, '1']], mixed: '200', water: '195.25', carriedIn: 60 });
    await expect(mixer.getByText('60 gal carried in')).toBeVisible();
    const saved = await mixer.getByText(/^Carried-in mix \(estimate\): /).innerText();
    expect(saved.replace('Carried-in mix (estimate): ', '').split(', ').sort()).toEqual(LEFT(farm).sort());
    await shot(mixer, `1-saved-tank-${state}`);
    expect(localSql(`SELECT trim_scale(l.carried_in_gallons) || ' ' || (j.job_id = '${earlier.id}') FROM public.field_loads l JOIN public.field_load_jobs j ON j.load_id = l.carried_in_from_load_id WHERE l.id='${tank}';`)).toBe('60 true');
  });
}

test('two rigs: a rig with no open job is read like any other, and only the picked rig is shown', async () => {
  const farm = makeWorld(`${run}-3`, people.admin);
  const other = { ...farm, rig: `Second rig ${farm.tag}` };
  asOwner(`INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${randomUUID()}','${other.rig}','ground','active');`);
  const west = makeField(farm, 'West', 26);
  await closedWithLeftover(farm);
  const [rep, mixer] = [await w.as('rep'), await w.as('mixer')];
  const next = await schedule(rep, other, { fields: [[west, 26]], gpa: 10, applicator: people.applicator, lines: LINES(farm) });
  expect(localSql(`SELECT string_agg(status, ',') FROM public.jobs WHERE vehicle_id='${rigId(farm.rig)}';`)).toBe('completed');

  await test.step('opened from far down the job list, the form starts at the top and the carry-in is on screen after the rig pick', async () => {
    for (const size of [{ width: 375, height: 812 }, TABLET]) {
      await mixer.setViewportSize(size);
      await openFromLongList(mixer, next);
      expect(await isClear(mixer.getByRole('heading', { name: 'Mixer Tablet' }))).toBe(true);
      await pickRig(mixer, farm.rig);
      await showsCarried(mixer, 60, LEFT(farm));
      // On a phone the products start under the pinned button; the gallons are above it.
      expect(await isClear(size === TABLET ? carried(mixer, 60) : carried(mixer, 60).getByText('Already in this rig:'))).toBe(true);
      await shot(mixer, `3-opened-from-a-long-list-${size.width}-wide`);
      await mixer.getByRole('button', { name: 'Back to jobs' }).click();
      await mixer.unroute(JOB_LIST);
    }
  });

  await openForm(mixer, next);
  await expect(mixer.getByText(FIRST_LOAD)).toBeVisible();
  await pickRig(mixer, farm.rig);
  await showsCarried(mixer, 60, LEFT(farm));
  await expect(mixer.getByText(FIRST_LOAD)).toHaveCount(0);
  await shotOf(carried(mixer, 60), '3-rig-with-no-open-job');
  await pickRig(mixer, other.rig);
  await expect(mixer.getByText(FIRST_LOAD)).toBeVisible();
  await expect(carried(mixer, 60)).toHaveCount(0);

  // The first rig's answer comes late, when the second rig is picked again.
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const slow = rigId(farm.rig);
  await mixer.route(CARRY_IN, async (route) => {
    if ((route.request().postDataJSON() as { p_vehicle_id: string }).p_vehicle_id === slow) await held;
    await route.continue();
  });
  await pickRig(mixer, farm.rig);
  await expect(mixer.getByText('Checking what this rig carries in…')).toBeVisible();
  await expect(mixer.getByText(FIRST_LOAD)).toHaveCount(0);
  await pickRig(mixer, other.rig);
  await expect(mixer.getByText(FIRST_LOAD)).toBeVisible();
  const late = mixer.waitForResponse((r) => r.url().includes('/rpc/get_rig_carry_in') && (r.request().postDataJSON() as { p_vehicle_id: string }).p_vehicle_id === slow);
  release();
  await (await late).finished();
  await mixer.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }));
  await expect(mixer.getByText(FIRST_LOAD)).toBeVisible();
  await expect(carried(mixer, 60)).toHaveCount(0);
  await mixer.unroute(CARRY_IN);
  await pickRig(mixer, farm.rig);
  await showsCarried(mixer, 60, LEFT(farm));
});

test('nothing to take says why: a first load, never recorded, ran dry, already counted; and more left than the tank held', async () => {
  const farm = makeWorld(`${run}-4`, people.admin);
  const north = makeField(farm, 'North', 40);
  const [rep, mixer] = [await w.as('rep'), await w.as('mixer')];
  const job = await schedule(rep, farm, { fields: [[north, 40]], gpa: 10, applicator: people.applicator, lines: [{ product: farm.weed, rate: '0.15' }] });
  await openForm(mixer, job);
  await expect(mixer.getByText(FIRST_LOAD)).toBeVisible();

  await mixTank(rep, farm, job, { amounts: [[farm.weed, '1.5']], mixed: '100', water: '98.5' });
  await openForm(mixer, job);
  const never = mixer.getByText("The last load's leftover was never recorded. Check the tank before filling: Confirm will count 0 gallons carried in.");
  await expect(never).toBeVisible();
  await shotOf(never, '4-never-recorded');

  // The rep's tablet still shows that tank, and the mixer's form is still open: the button reads the rig again.
  await recordLeftover(rep, 'Ran dry');
  await expect(never).toBeVisible();
  await mixer.getByRole('button', { name: 'Check the rig again' }).click();
  await expect(mixer.getByText("No carry-in is recorded from this rig's last load.")).toBeVisible();

  // 150 gallons cannot be left of 100: the product is named, its amount is not.
  await mixTank(rep, farm, job, { amounts: [[farm.weed, '1.5']], mixed: '100', water: '98.5' });
  await recordLeftover(rep, 'Carried to next load', '150');
  await openForm(mixer, job);
  await showsCarried(mixer, 150, [`${farm.weed.name}: amount not known`]);
  await shotOf(carried(mixer, 150), '4-amount-not-known');
  const taker = await mixTank(mixer, farm, job, { amounts: [[farm.weed, '1.5']], mixed: '100', water: '98.5', carriedIn: 150 });
  await expect(mixer.getByText('150 gal carried in')).toBeVisible();

  // The tank that took them carries an earlier time than the one it took them from. No screen can set a tank's time.
  mixedDaysAgo(taker, 1);
  await openForm(mixer, job);
  await expect(mixer.getByText('The last carry-in was already counted on another load. Check what is left in the tank before filling.')).toBeVisible();
  await expect(mixer.getByText(/Already in this rig/)).toHaveCount(0);
});

test('the read fails: the form says so, keeps what was typed, and the button reads it', async () => {
  const farm = makeWorld(`${run}-5`, people.admin);
  const north = makeField(farm, 'North', 40);
  const [rep, mixer] = [await w.as('rep'), await w.as('mixer')];
  const job = await schedule(rep, farm, { fields: [[north, 40]], gpa: 10, applicator: people.applicator, lines: [{ product: farm.weed, rate: '0.15' }] });
  await mixTank(rep, farm, job, { amounts: [[farm.weed, '1.5']], mixed: '100', water: '98.5' });
  await recordLeftover(rep, 'Carried to next load', '40');

  await mixer.route(CARRY_IN, (route) => route.abort('failed'));
  await openForm(mixer, job);
  await expect(mixer.getByText(NOT_CHECKED)).toBeVisible();
  await expect(mixer.getByText(/Already in this rig/)).toHaveCount(0);
  await mixer.getByLabel('Gallons mixed now (not counting carry-in)').fill('123');
  // Mixing can go on without it.
  await expect(mixer.getByRole('button', { name: 'Confirm load' })).toBeEnabled();
  await shotOf(mixer.getByText(NOT_CHECKED), '5-read-failed');
  await mixer.getByRole('button', { name: 'Check the rig again' }).click();
  await expect(mixer.getByText(NOT_CHECKED)).toBeVisible();
  await mixer.unroute(CARRY_IN);
  await mixer.getByRole('button', { name: 'Check the rig again' }).click();
  await showsCarried(mixer, 40, [`${farm.weed.name}: 0.6 Gal`]);
  await expect(mixer.getByText(NOT_CHECKED)).toHaveCount(0);
  await expect(mixer.getByLabel('Gallons mixed now (not counting carry-in)')).toHaveValue('123');
});

test('a sales rep whose Mixer Tablet page is off is turned away, and is let in again when it is back on', async () => {
  const farm = makeWorld(`${run}-6`, people.admin);
  const rep = await w.as('rep');
  const heading = rep.getByRole('heading', { name: 'Mixer Tablet' });
  const read = () => asPerson(people.rep, `SELECT public.get_rig_carry_in('${rigId(farm.rig)}') ->> 'reason';`);
  await rep.goto('/mixer');
  await expect(heading).toBeVisible();
  const before = localSql(`SELECT quote_nullable(denied_pages) FROM public.profiles WHERE id='${people.rep.id}';`);
  asOwner(`UPDATE public.profiles SET denied_pages=ARRAY['mixer'] WHERE id='${people.rep.id}';`);
  try {
    await rep.goto('/mixer');
    await expect(rep).not.toHaveURL(/\/mixer/);
    await expect(heading).toHaveCount(0);
    expect(read).toThrow(/PAGE_ACCESS_DENIED: mixer/);
  } finally {
    asOwner(`UPDATE public.profiles SET denied_pages=${before} WHERE id='${people.rep.id}';`);
  }
  await rep.goto('/mixer');
  await expect(heading).toBeVisible();
  expect(read()).toBe('NO_EARLIER_LOAD');
});
