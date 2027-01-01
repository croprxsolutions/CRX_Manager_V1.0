/**
 * The two emails a grower gets after spraying name the day the field was sprayed, never the day it was planned (Mason,
 * 2026-12-26), and each grower's own last day (2026-12-29). Invented data on the local test copy; every email request is caught here
 * and none is sent.
 *  1. A field-work job planned for Dec 1: grower A sprayed Dec 6 and 7, grower B Dec 8, and a pass on Dec 10 taken out. The notice
 *     from the job page and from B's invoice, and the proof, which shows each grower only their own field.
 *  2. An ordinary job planned for Dec 1 and completed as sprayed on Dec 3.
 */
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

const PLANNED = '2026-12-01';
const login = process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''");
type Email = { to: string; subject: string; html: string; customer_id: string; resource_type?: string; resource_id?: string };

const asUser = (actor: string, sql: string) => localSql(`BEGIN;
  SELECT set_config('request.jwt.claims','{"sub":"${actor}","role":"authenticated"}',true) \\g /dev/null
  SELECT set_config('request.jwt.claim.sub','${actor}',true) \\g /dev/null
  SET LOCAL ROLE authenticated;
  ${sql}
  COMMIT;`);
const setRole = (actor: string, role: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica;
  UPDATE public.profiles SET role = '${role}' WHERE id = '${actor}'; COMMIT;`);

function makeJob(actor: string, kind: 'batch' | 'at_completion') {
  const [job, growerA, growerB, north, south, product, rig, line, load, crew, invoice, invoiceB, group] = Array.from({ length: 13 }, () => randomUUID());
  const tag = job.slice(0, 8);
  const c = { job, growerA, growerB, north, south, product, rig, line, load, invoice, invoiceB, group, tag, number: `DAY-${tag}`,
    emailA: `grower-a-${tag}@fixture.example.test`, emailB: `grower-b-${tag}@fixture.example.test` };
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, assigned_tier, email) VALUES
      ('${growerA}', 'Invented Farm A ${tag}', true, 1, '${c.emailA}'), ('${growerB}', 'Invented Farm B ${tag}', true, 1, '${c.emailB}');
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES
      ('${north}', '${growerA}', 'Invented North ${tag}', 25, true, 'IA'), ('${south}', '${growerB}', 'Invented South ${tag}', 10, true, 'IA');
    INSERT INTO public.products (id, product_name, product_form, unit_size, inventory_unit, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, is_active, is_rup)
      VALUES ('${product}', 'Invented Day Product ${tag}', 'liquid', 'Gal', 'Gal', 'gal', 5, 12, 13, 14, true, false);
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES ('${rig}', 'Invented Day Rig ${tag}', 'ground', 'active');
    INSERT INTO public.ground_crews (id, name, created_by) VALUES ('${crew}', 'Invented Day Crew ${tag}', '${actor}');
    INSERT INTO public.ground_crew_members (crew_id, name, is_active) VALUES ('${crew}', 'Invented Mixer ${tag}', true);
    COMMIT;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${product}', 'Main Warehouse', 1000, 0, 0);
    UPDATE public.app_settings SET setting_value = '${kind === 'batch'}' WHERE setting_key = 'field_batch_stock_enabled';
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, vehicle_id, total_acres, carrier_rate_gpa, created_by, season)
      VALUES ('${job}', '${c.number}', '${growerA}', '${PLANNED}', 'scheduled', '${actor}', '${rig}', 35, 10, '${actor}', public.compute_season('${PLANNED}'));
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${north}', 25, 0), ('${job}', '${south}', 10, 1);
    INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES
      ('${job}', '${north}', '${growerA}', 100, true), ('${job}', '${south}', '${growerB}', 100, true);
    INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit, customer_supplied, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse)
      VALUES ('${line}', '${job}', '${product}', 3.5, 'gal', 0.1, 'gal', false, 500, 1200, 0, 'Main Warehouse');`);
  expect(localSql(`SELECT stock_path FROM public.jobs WHERE id = '${job}';`)).toBe(kind);
  return c;
}
type Case = ReturnType<typeof makeJob>;

/** Two draft field invoices of the job, one group: A's is opened by the page that sends the proof, B's by the invoice page. */
const addInvoice = (c: Case) => localSql(`BEGIN; SET LOCAL session_replication_role = replica;
  INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, invoice_date, season, status, job_id, total_amount_cents, created_by, invoice_group_id)
    VALUES ('${c.invoice}', 'DAY-INV-${c.tag}', '${c.growerA}', 'field_application', '2026-12-12', public.compute_season('2026-12-12'), 'draft', '${c.job}', 0, '${actor}', '${c.group}'),
      ('${c.invoiceB}', 'DAY-INV-B-${c.tag}', '${c.growerB}', 'field_application', '2026-12-12', public.compute_season('2026-12-12'), 'draft', '${c.job}', 0, '${actor}', '${c.group}');
  INSERT INTO public.field_app_locations (invoice_id, invoice_group_id, field_id, applied_acres, sort_order) VALUES ('${c.invoice}', '${c.group}', '${c.north}', 20, 0);
  COMMIT;`);

/** Like the email service, it refuses a proof that names another customer's invoice. */
async function openApp(page: Page, c: Case): Promise<Email[]> {
  const caught: Email[] = [];
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  await page.route('**/functions/v1/send-email', async (route) => {
    if (route.request().method() === 'POST') {
      const email = route.request().postDataJSON() as Email;
      if (email.resource_type === 'invoice' && email.resource_id !== (email.customer_id === c.growerA ? c.invoice : c.invoiceB)) {
        return route.fulfill({ status: 400, json: { success: false, error: 'Invoice resource does not match the server-derived notification invoice' }, headers });
      }
      caught.push(email);
    }
    return route.fulfill({ json: { success: true }, headers });
  });
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  return caught;
}

/** The email is caught before the page has marked it, so leaving the page or counting lines waits for the last marking. */
const allMarked = (c: Case, lines: number) => expect.poll(() => localSql(`SELECT count(*) FROM public.job_notifications WHERE job_id = '${c.job}' AND status = 'sent';`)).toBe(String(lines));
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const daysIn = (html: string) => [...new Set(text(html).match(/2026-12-\d\d/g) ?? [])].sort();
const show = (name: string, email: Email) => console.warn(`EMAIL ${name} | to ${email.to} | ${email.subject} | ${text(email.html).slice(0, 700)}`);

async function sendFromJob(page: Page, c: Case, says = c.number) {
  await page.goto(`/jobs/${c.job}`);
  await page.getByRole('button', { name: /Post-Notification/ }).click();
  await expect(page.getByRole('alertdialog')).toContainText(says);
  await page.getByRole('alertdialog').getByRole('button').last().click();
}

async function openProof(page: Page, c: Case) {
  await page.goto(`/invoices/field-app/${c.invoice}`);
  await page.getByRole('button', { name: /^(Re-s|S)end Proof$/ }).click();
  return page.getByRole('dialog', { name: /Your Field Was Sprayed/ });
}

let actor = '';
let startRole = '';
let batchSwitch = '';
test.beforeAll(() => {
  [actor, startRole] = localSql(`SELECT id || '|' || role FROM public.profiles WHERE email = '${login}';`).split('|');
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  batchSwitch = localSql(`SELECT setting_value FROM public.app_settings WHERE setting_key = 'field_batch_stock_enabled';`);
});
test.afterAll(() => {
  setRole(actor, startRole);
  localSql(`UPDATE public.app_settings SET setting_value = '${batchSwitch}' WHERE setting_key = 'field_batch_stock_enabled';`);
});

test('a field-work job: both emails name the last day sprayed, and a pass taken out does not count', async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeJob(actor, 'batch');
  const inputs = JSON.stringify([{ product_id: c.product, amount: 4, unit: 'gal', job_id: c.job, job_chemical_id: c.line }]);
  asUser(actor, `SELECT public.confirm_field_load('${c.load}'::uuid, '${c.rig}'::uuid, 'Invented Mixer ${c.tag}', 400, 396, NULL, NULL,
    ARRAY['${c.job}'::uuid], '${inputs}'::jsonb, 'confirm-${c.load}') \\g /dev/null`);
  const rev = localSql(`SELECT current_revision_id FROM public.field_loads WHERE id = '${c.load}';`);
  const pass = (day: number, field: string, acres: number, last = false) => {
    const body = JSON.stringify({ field_id: field, applicator_id: actor, vehicle_id: c.rig, carrier_rate_gpa: 10,
      start_at: `2026-12-${String(day).padStart(2, '0')}T15:00:00Z`, end_at: `2026-12-${String(day).padStart(2, '0')}T16:00:00Z`,
      segments: [{ load_id: c.load, sprayed_revision_id: rev, observed_revision_id: rev, applied_acres: acres }] });
    const gauge = last ? `'${JSON.stringify({ load_id: c.load, observed_revision_id: rev, leftover_gallons: 0, disposition: 'ran_dry' })}'::jsonb` : 'NULL';
    asUser(actor, `SELECT public.save_field_work_pass('${c.job}'::uuid, '${body}'::jsonb, NULL, NULL, ${gauge}, 'pass-${day}-${c.job}') \\g /dev/null`);
  };
  setRole(actor, 'applicator');
  try {
    pass(6, c.north, 10);
    pass(7, c.north, 10);
    pass(8, c.south, 10);
    pass(10, c.north, 5, true);
    asUser(actor, `SELECT public.set_field_job_done('${c.job}'::uuid, true, 'done-${c.job}') \\g /dev/null`);
  } finally {
    setRole(actor, 'admin');
  }
  const [wrong, version] = localSql(`SELECT id || '|' || entry_version FROM public.job_applied_records
    WHERE job_id = '${c.job}' AND (start_at AT TIME ZONE 'America/Chicago')::date = '2026-12-10';`).split('|');
  asUser(actor, `SELECT public.review_field_work_pass('${wrong}'::uuid, 'removed', 'saved by mistake', ${version}, 'remove-${c.job}') \\g /dev/null`);
  asUser(actor, `SELECT public.close_field_job('${c.job}'::uuid, 'close-${c.job}') \\g /dev/null`);
  expect(localSql(`SELECT string_agg(application_date::text, ',' ORDER BY application_date) FROM public.application_records WHERE source_id = '${c.job}';`))
    .toBe('2026-12-06,2026-12-07,2026-12-08');
  addInvoice(c);

  const caught = await openApp(page, c);
  const ownDays = () => {
    expect(daysIn(caught.find((email) => email.to === c.emailA)!.html)).toEqual(['2026-12-07']);
    expect(daysIn(caught.find((email) => email.to === c.emailB)!.html)).toEqual(['2026-12-08']);
  };
  const list = `This emails 2 farms sprayed on job ${c.number}, the whole job: Invented Farm A ${c.tag} (sprayed Dec 7), Invented Farm B ${c.tag} (sprayed Dec 8).`;
  await sendFromJob(page, c, list);
  await expect.poll(() => caught.length).toBe(2);
  for (const email of caught) show('field-work job page', email);
  ownDays();
  await allMarked(c, 2);

  caught.length = 0;
  await page.goto(`/field-invoices/${c.invoiceB}`);
  await page.getByRole('region', { name: 'Spraying notice' }).getByRole('button', { name: 'Send spraying notice again' }).click();
  const window = page.getByRole('alertdialog');
  await expect(window).toContainText(list);
  await window.screenshot({ path: test.info().outputPath('field-work-invoice-window.png') });
  await window.getByRole('button', { name: 'Send spraying notice again' }).click();
  await expect.poll(() => caught.length).toBe(2);
  for (const email of caught) show('field-work invoice', email);
  ownDays();
  await allMarked(c, 4);
  expect(localSql(`SELECT count(*) FROM public.job_notifications n JOIN public.customers cu ON cu.id = n.customer_id WHERE n.job_id = '${c.job}' AND n.status = 'sent'
    AND n.message LIKE '%' || cu.farm_name || '%' AND n.message LIKE '%' || CASE cu.id WHEN '${c.growerA}' THEN '2026-12-07' ELSE '2026-12-08' END || '%';`)).toBe('4');

  caught.length = 0;
  const preview = await openProof(page, c);
  await expect(preview).toContainText('2026-12-08');
  await expect(preview).not.toContainText(PLANNED);
  await preview.screenshot({ path: test.info().outputPath('field-work-proof-preview.png') });
  await preview.getByRole('button', { name: /^(Re-s|S)end Proof$/ }).click();
  await expect.poll(() => caught.length).toBe(2);
  for (const email of caught) show('field-work proof', email);
  ownDays();
  await allMarked(c, 6);
  // Each farm sees its own field only.
  for (const [to, own, other] of [[c.emailA, 'North', 'South'], [c.emailB, 'South', 'North']]) {
    const proof = text(caught.find((email) => email.to === to)!.html);
    expect(proof).toContain(`Invented ${own} ${c.tag}`);
    expect(proof).not.toContain(`Invented ${other} ${c.tag}`);
  }
});

test('an ordinary job: both emails name its filed day, and a failed read sends nothing', async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeJob(actor, 'at_completion');
  asUser(actor, `SELECT public.start_job('${c.job}'::uuid, '${actor}'::uuid, 'start-${c.job}') \\g /dev/null
    SELECT public.complete_job('${c.job}'::uuid, '{"field_acres":[{"field_id":"${c.north}","acres_applied":"25"},{"field_id":"${c.south}","acres_applied":"10"}],
      "sprayed_on":"2026-12-03"}'::jsonb, '${actor}'::uuid, 'complete-${c.job}') \\g /dev/null`);
  addInvoice(c);

  const caught = await openApp(page, c);
  await page.route('**/rest/v1/application_records?*', (route) => route.fulfill({ status: 400, json: { message: 'invented outage' } }));
  await page.route('**/rest/v1/rpc/preview_job_post_notice', (route) => route.fulfill({ status: 400, json: { message: 'invented outage' } }));
  await page.goto(`/jobs/${c.job}`);
  await page.getByRole('button', { name: /Post-Notification/ }).click();
  await expect(page.getByText("We couldn't check who would be told, so nothing was sent. Try again.").first()).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  const refused = await openProof(page, c);
  await expect(page.getByText(/Could not read the day this job was sprayed, so nothing was sent/).first()).toBeVisible();
  await expect(refused).toHaveCount(0);
  expect(caught).toHaveLength(0);
  expect(localSql(`SELECT count(*) FROM public.job_notifications WHERE job_id = '${c.job}';`)).toBe('0');
  await page.unroute('**/rest/v1/application_records?*');
  await page.unroute('**/rest/v1/rpc/preview_job_post_notice');

  await sendFromJob(page, c);
  await expect.poll(() => caught.length).toBe(2);
  await allMarked(c, 2);
  const proof = await openProof(page, c);
  await expect(proof).toContainText('2026-12-03');
  await proof.getByRole('button', { name: /^(Re-s|S)end Proof$/ }).click();
  await expect.poll(() => caught.length).toBe(4);
  await allMarked(c, 4);
  for (const email of caught) {
    show('ordinary job', email);
    expect(daysIn(email.html)).toEqual(['2026-12-03']);
  }
});
