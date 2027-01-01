/**
 * The notice before spraying names its farms before it is sent (docs/plans/2026-12-29-before-spraying-notice-farms-CONTRACT.md).
 * Invented data on the local test copy. The copy runs no email service and every email request is caught here, so none is sent.
 * Needs 20270507020000. The walk sets the two settings it needs and puts them back.
 *  1. A tank job of Smith: Smith's field is finished, Jones's is open, the crew added West's field with 25 acres left, and Lake is only
 *     on the job's own split, with Jones. Jones and West are told. The job's date moves while the window is open.
 *  2. An ordinary job of Smith on a field of Jones with no split anywhere: a list that cannot be read, a lost answer, and a server
 *     answer without the date. Jones is told once.
 */
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

const login = process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''");
type Email = { to: string; subject: string; html: string; customer_id: string; idempotency_key: string };
let actor = '';
let startRole = '';
let batchSwitch = '';
let template = '';

const owner = (sql: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`);
const asUser = (sql: string) => localSql(`BEGIN;
  SELECT set_config('request.jwt.claims','{"sub":"${actor}","role":"authenticated"}',true) \\g /dev/null
  SELECT set_config('request.jwt.claim.sub','${actor}',true) \\g /dev/null
  SET LOCAL ROLE authenticated;
  ${sql}
  COMMIT;`);
const setRole = (role: string) => owner(`UPDATE public.profiles SET role = '${role}' WHERE id = '${actor}';`);
const setting = (key: string) => localSql(`SELECT quote_literal(setting_value) FROM public.app_settings WHERE setting_key = '${key}';`);
const setSetting = (key: string, quoted: string) => localSql(`UPDATE public.app_settings SET setting_value = ${quoted} WHERE setting_key = '${key}';`);
const TEMPLATE = 'pre_application_notice_template'; // no row on a fresh copy: the app then uses its own words
/** A calendar day in the business's time zone, as the database counts it. */
const dayFrom = (days: number) => localSql(`SELECT ((now() AT TIME ZONE 'America/Chicago')::date + (${days}))::text;`);
const spoken = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

function makeFarms() {
  const tag = randomUUID().slice(0, 8);
  // A farm name with a $ in it is written as it is.
  const farm = (name: string) => ({ id: randomUUID(), name: `Invented ${name} ${tag}`, email: `pre-${name.slice(0, 5).toLowerCase()}-${tag}@fixture.example.test` });
  const c = { tag, smith: farm('Smith'), jones: farm("Jones $& Sons"), west: farm('West'), lake: farm('Lake') };
  owner(`INSERT INTO public.customers (id, farm_name, is_active, assigned_tier, email) VALUES
    ${[c.smith, c.jones, c.west, c.lake].map((f) => `('${f.id}', '${f.name}', true, 1, '${f.email}')`).join(', ')};`);
  return c;
}
type Farm = ReturnType<typeof makeFarms>['smith'];
/** payers: the field's split in Field Setup since January, in equal shares; none: no split at all. */
function makeField(name: string, of: Farm, acres: number, payers: Farm[]) {
  const id = randomUUID();
  const version = randomUUID();
  const share = payers.length ? 100 / payers.length : 0;
  owner(`INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES ('${id}', '${of.id}', '${name}', ${acres}, true, 'IA');
    ${payers.length === 0 ? '' : `INSERT INTO public.field_billing_split_versions (id, field_id, version_number, effective_from) VALUES ('${version}', '${id}', 1, '2026-01-01');
    INSERT INTO public.field_billing_split_payers (version_id, customer_id, product_share_micro_pct, application_share_micro_pct) VALUES
      ${payers.map((p) => `('${version}', '${p.id}', ${share * 1_000_000}, ${share * 1_000_000})`).join(', ')};
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES
      ${payers.map((p, i) => `('${id}', '${p.id}', ${share}, ${i === 0})`).join(', ')};`}`);
  return id;
}

function makeTankJob() {
  const c = makeFarms();
  const [job, product, rig, line, load, crew] = Array.from({ length: 6 }, () => randomUUID());
  const number = `PRE-T-${c.tag}`;
  // West also pays for part of Smith's field, so the crew may add West's own field to the job.
  const north = makeField(`Invented North ${c.tag}`, c.smith, 25, [c.smith, c.west]);
  const south = makeField(`Invented South ${c.tag}`, c.jones, 10, [c.jones]);
  const extra = makeField(`Invented Extra ${c.tag}`, c.west, 35, [c.west]);
  const planned = dayFrom(-3);
  owner(`INSERT INTO public.products (id, product_name, product_form, unit_size, inventory_unit, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, is_active, is_rup)
      VALUES ('${product}', 'Invented Pre Product ${c.tag}', 'liquid', 'Gal', 'Gal', 'gal', 5, 12, 13, 14, true, false);
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES ('${rig}', 'Invented Pre Rig ${c.tag}', 'ground', 'active');
    INSERT INTO public.ground_crews (id, name, created_by) VALUES ('${crew}', 'Invented Pre Crew ${c.tag}', '${actor}');
    INSERT INTO public.ground_crew_members (crew_id, name, is_active) VALUES ('${crew}', 'Invented Mixer ${c.tag}', true);`);
  localSql(`INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${product}', 'Main Warehouse', 1000, 0, 0);
    UPDATE public.app_settings SET setting_value = 'true' WHERE setting_key = 'field_batch_stock_enabled';
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, vehicle_id, total_acres, carrier_rate_gpa, created_by, season)
      VALUES ('${job}', '${number}', '${c.smith.id}', '${planned}', 'scheduled', '${actor}', '${rig}', 35, 10, '${actor}', public.compute_season('${planned}'));
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${north}', 25, 0), ('${job}', '${south}', 10, 1);
    INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES ('${job}', '${south}', '${c.lake.id}', 60, true), ('${job}', '${south}', '${c.jones.id}', 40, false);
    INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit, customer_supplied, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse)
      VALUES ('${line}', '${job}', '${product}', 3.5, 'gal', 0.1, 'gal', false, 500, 1200, 0, 'Main Warehouse');`);
  expect(localSql(`SELECT stock_path FROM public.jobs WHERE id = '${job}';`)).toBe('batch');
  const inputs = JSON.stringify([{ product_id: product, amount: 4, unit: 'gal', job_id: job, job_chemical_id: line }]);
  asUser(`SELECT public.confirm_field_load('${load}'::uuid, '${rig}'::uuid, 'Invented Mixer ${c.tag}', 400, 396, NULL, NULL,
    ARRAY['${job}'::uuid], '${inputs}'::jsonb, 'confirm-${load}') \\g /dev/null`);
  const rev = localSql(`SELECT current_revision_id FROM public.field_loads WHERE id = '${load}';`);
  const pass = (key: string, field: string, acres: number, hoursAgo: number, more: Record<string, unknown> = {}) => {
    const at = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const body = JSON.stringify({ field_id: field, applicator_id: actor, vehicle_id: rig, carrier_rate_gpa: 10, start_at: at(hoursAgo), end_at: at(hoursAgo - 1),
      segments: [{ load_id: load, sprayed_revision_id: rev, observed_revision_id: rev, applied_acres: acres }], ...more });
    asUser(`SELECT public.save_field_work_pass('${job}'::uuid, '${body}'::jsonb, NULL, NULL, NULL, '${key}-${job}') \\g /dev/null`);
  };
  setRole('applicator');
  try {
    pass('north', north, 25, 6);
    pass('extra', extra, 10, 4, { acres_left: 25, resume_note: 'Too wet by the creek' });
  } finally {
    setRole('admin');
  }
  return { ...c, job, number, planned };
}

function makeOrdinaryJob() {
  const c = makeFarms();
  const job = randomUUID();
  const number = `PRE-O-${c.tag}`;
  const planned = dayFrom(2);
  const field = makeField(`Invented Field ${c.tag}`, c.jones, 40, []);
  localSql(`UPDATE public.app_settings SET setting_value = 'false' WHERE setting_key = 'field_batch_stock_enabled';
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, created_by, season)
      VALUES ('${job}', '${number}', '${c.smith.id}', '${planned}', 'scheduled', 40, '${actor}', public.compute_season('${planned}'));
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${field}', 40, 0);`);
  expect(localSql(`SELECT stock_path FROM public.jobs WHERE id = '${job}';`)).toBe('at_completion');
  return { ...c, job, number, planned };
}

/** Each notice line of the job: farm, status, and whether its saved text names that farm. */
const log = (job: string) => localSql(`SELECT string_agg(cu.farm_name || ':' || n.status || ':' || (position(cu.farm_name in n.message) > 0), ',' ORDER BY cu.farm_name, n.status)
  FROM public.job_notifications n JOIN public.customers cu ON cu.id = n.customer_id WHERE n.job_id = '${job}' AND n.notification_type = 'pre';`);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replaceAll('&amp;', '&').replace(/\s+/g, ' ');

/** Answers as send-email does: a key it has already sent gives no second email. */
async function openApp(page: Page): Promise<Email[]> {
  const caught: Email[] = [];
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  await page.route('**/functions/v1/send-email', async (route) => {
    let deduplicated = false;
    if (route.request().method() === 'POST') {
      const email = route.request().postDataJSON() as Email;
      deduplicated = caught.some((earlier) => earlier.idempotency_key === email.idempotency_key);
      if (!deduplicated) caught.push(email);
    }
    return route.fulfill({ json: { success: true, deduplicated }, headers });
  });
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  return caught;
}
const theButton = (page: Page) => page.getByRole('button', { name: /^(Re-s|S)end Pre-Notification$/ });
const ask = (page: Page) => page.getByRole('alertdialog');
const go = (page: Page) => ask(page).getByRole('button', { name: /^(Send Pre-Notification|Re-send Anyway)$/ });
const CHANGED = "Nothing was sent yet: the farms or the job's date changed. Check the new list.";

test.beforeAll(() => {
  [actor, startRole] = localSql(`SELECT id || '|' || role FROM public.profiles WHERE email = '${login}';`).split('|');
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  batchSwitch = setting('field_batch_stock_enabled');
  template = setting(TEMPLATE);
  expect(batchSwitch).not.toBe('');
  if (!template) localSql(`INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('${TEMPLATE}', '');`);
  setSetting(TEMPLATE, `'${JSON.stringify({ subject: 'Upcoming application for {{customer}}', body: 'Hello {{customer}},\n\nJob {{job_number}} is planned for {{job_date}}.' })}'`);
  setRole('admin');
});
test.afterAll(() => {
  if (startRole) setRole(startRole);
  if (batchSwitch) setSetting('field_batch_stock_enabled', batchSwitch);
  if (template) setSetting(TEMPLATE, template);
  else localSql(`DELETE FROM public.app_settings WHERE setting_key = '${TEMPLATE}';`);
});

test('a tank job: only the farms with acres still to spray are named and told, with the day the job has at Send', async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeTankJob();
  const caught = await openApp(page);
  await page.goto(`/jobs/${c.job}`);

  const farms = `This emails 2 farms with acres still to spray on job ${c.number}: ${c.jones.name}, ${c.west.name}.`;
  for (const width of [360, 820, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await theButton(page).click();
    await expect(ask(page)).toContainText(`${farms} Job date: ${spoken(c.planned)}.`);
    await go(page).click({ trial: true }); // nothing lies over it
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no sideways scroll at ${width}`).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`prenotice-window-${width}.png`) });
    if (width !== 1440) await ask(page).getByRole('button', { name: 'Cancel' }).click();
  }
  await expect(ask(page)).toContainText(`${spoken(c.planned)} has passed. Check the day before sending.`);
  await expect(ask(page)).toContainText(`${c.lake.name} is on this job's saved split but is not on this list. Check who should pay for the remaining fields before sending.`);
  await expect(ask(page)).not.toContainText(c.smith.name); // its field is finished

  const moved = dayFrom(3);
  owner(`UPDATE public.jobs SET job_date = '${moved}' WHERE id = '${c.job}';`);
  await go(page).click();
  await expect(ask(page)).toContainText(`${CHANGED} ${farms} Job date: ${spoken(moved)}.`);
  await expect(ask(page)).not.toContainText('has passed');
  expect(caught).toHaveLength(0);
  expect(log(c.job)).toBe('');

  await go(page).click();
  await expect(page.getByText('Pre-notification sent to 2 customer(s).').first()).toBeVisible();
  expect(caught.map((email) => [email.to, email.customer_id, email.subject])).toEqual([c.jones, c.west].map((f) => [f.email, f.id, `Upcoming application for ${f.name}`]));
  for (const [i, farm] of [c.jones, c.west].entries()) {
    expect(text(caught[i].html)).toContain(`Hello ${farm.name}, `);
    expect(text(caught[i].html)).toContain(`Job ${c.number} is planned for ${moved}.`);
  }
  expect(log(c.job)).toBe(`${c.jones.name}:sent:true,${c.west.name}:sent:true`);

  // Told before; West has lost its email since.
  owner(`UPDATE public.customers SET email = NULL WHERE id = '${c.west.id}';`);
  await theButton(page).click();
  await expect(ask(page)).toContainText(`This emails 1 farm with acres still to spray on job ${c.number}: ${c.jones.name}.`);
  await expect(ask(page)).toContainText(`Told before, and told again now: ${c.jones.name}. No email on file, so only recorded: ${c.west.name}.`);
  await page.screenshot({ path: test.info().outputPath('prenotice-window-again.png') });
  await ask(page).getByRole('button', { name: 'Cancel' }).click();
  expect(caught).toHaveLength(2);
});

test("an ordinary job on another farm's field: that farm is told once, whatever fails on the way", async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeOrdinaryJob();
  const caught = await openApp(page);
  await page.goto(`/jobs/${c.job}`);
  const preview = '**/rest/v1/rpc/preview_job_pre_notice';
  const record = '**/rest/v1/rpc/record_job_pre_notifications';

  // A database that does not give the list yet.
  await page.route(preview, (route) => route.fulfill({ status: 404, json: { code: 'PGRST202', message: 'Could not find the function' } }));
  await theButton(page).click();
  await expect(page.getByText("We couldn't check who would be told, so nothing was sent. Try again.").first()).toBeVisible();
  await expect(ask(page)).toHaveCount(0);
  await page.unroute(preview);

  // Saved, but the server's answer has no date, as before the database part.
  await theButton(page).click();
  await expect(ask(page)).toContainText(`This emails 1 farm with acres still to spray on job ${c.number}: ${c.jones.name}. Job date: ${spoken(c.planned)}.`);
  await page.route(record, async (route) => {
    const answer = await route.fetch();
    const { job_date: _date, ...rest } = await answer.json() as Record<string, unknown>;
    await route.fulfill({ response: answer, json: rest });
  });
  await go(page).click();
  await expect(ask(page)).toContainText(CHANGED);
  await expect(ask(page)).not.toContainText('marked Failed'); // this page knows that nothing left
  expect(caught).toHaveLength(0);
  expect(log(c.job)).toBe(`${c.jones.name}:failed:false`);
  await page.unroute(record);

  // Saved, but the answer never arrives: the next press finishes the same try.
  await page.route(record, async (route) => { await route.fetch(); await route.abort(); });
  await go(page).click();
  await expect.poll(() => log(c.job)).toBe(`${c.jones.name}:failed:false,${c.jones.name}:failed:false`);
  await expect(theButton(page)).toBeEnabled();
  expect(caught).toHaveLength(0);
  await page.unroute(record);
  await theButton(page).click();
  await expect(ask(page)).toContainText(`The last try from this page did not finish. This finishes it for ${c.jones.name};`);
  await go(page).click();
  await expect(page.getByText('Pre-notification sent to 1 customer(s).').first()).toBeVisible();
  expect(caught.map((email) => email.to)).toEqual([c.jones.email]);
  expect(text(caught[0].html)).toContain(`Job ${c.number} is planned for ${c.planned}.`);
  expect(log(c.job)).toBe(`${c.jones.name}:failed:false,${c.jones.name}:sent:true`);
});
