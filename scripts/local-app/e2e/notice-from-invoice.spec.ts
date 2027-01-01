/**
 * The after-spraying notice sent from a job's invoice (Mason, 2026-12-29), by a sales rep whose Job Schedule page is off.
 * docs/plans/2026-12-29-notice-from-invoice-CONTRACT.md. Invented data on the local test copy. The copy runs no email service, and
 * every email request is caught here, so none is sent. What the email service itself refuses is not shown by this walk.
 */
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

const login = process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''");
const SPRAYED = '2026-12-03';
type Email = { to: string; html: string; idempotency_key: string };
let actor = '';
let startRole = '';
let startDenied = '';
let batchSwitch = '';

const asUser = (sql: string) => localSql(`BEGIN;
  SELECT set_config('request.jwt.claims','{"sub":"${actor}","role":"authenticated"}',true) \\g /dev/null
  SELECT set_config('request.jwt.claim.sub','${actor}',true) \\g /dev/null
  SET LOCAL ROLE authenticated;
  ${sql}
  COMMIT;`);
const owner = (sql: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`);
const person = (role: string, denied: string) => owner(`UPDATE public.profiles SET role = '${role}', denied_pages = ${denied} WHERE id = '${actor}';`);
const rep = (off = ['jobs']) => person('sales_rep', `ARRAY[${off.map((page) => `'${page}'`).join(',')}]::text[]`);
const admin = () => person('admin', 'ARRAY[]::text[]');

/** An ordinary job with two growers, completed as sprayed on Dec 3, and one draft invoice for each of them. */
function makeJob(acresB = '10') {
  const [job, growerA, growerB, north, south, product, rig, line, invoiceA, invoiceB] = Array.from({ length: 10 }, () => randomUUID());
  const tag = job.slice(0, 8);
  const c = { job, growerA, invoiceA, invoiceB, number: `NFI-${tag}`, farmA: `Invented Farm A ${tag}`, farmB: `Invented Farm B ${tag}`,
    emailA: `nfi-a-${tag}@fixture.example.test`, emailB: `nfi-b-${tag}@fixture.example.test` };
  admin();
  owner(`INSERT INTO public.customers (id, farm_name, is_active, assigned_tier, email) VALUES
      ('${growerA}', '${c.farmA}', true, 1, '${c.emailA}'), ('${growerB}', '${c.farmB}', true, 1, '${c.emailB}');
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES
      ('${north}', '${growerA}', 'Invented North ${tag}', 25, true, 'IA'), ('${south}', '${growerB}', 'Invented South ${tag}', 10, true, 'IA');
    INSERT INTO public.products (id, product_name, product_form, unit_size, inventory_unit, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, is_active, is_rup)
      VALUES ('${product}', 'Invented Notice Product ${tag}', 'liquid', 'Gal', 'Gal', 'gal', 5, 12, 13, 14, true, false);
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES ('${rig}', 'Invented Notice Rig ${tag}', 'ground', 'active');`);
  localSql(`INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${product}', 'Main Warehouse', 1000, 0, 0);
    UPDATE public.app_settings SET setting_value = 'false' WHERE setting_key = 'field_batch_stock_enabled';
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, vehicle_id, total_acres, carrier_rate_gpa, created_by, season)
      VALUES ('${job}', '${c.number}', '${growerA}', '2026-12-01', 'scheduled', '${actor}', '${rig}', 35, 10, '${actor}', public.compute_season('2026-12-01'));
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${north}', 25, 0), ('${job}', '${south}', 10, 1);
    INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES
      ('${job}', '${north}', '${growerA}', 100, true), ('${job}', '${south}', '${growerB}', 100, true);
    INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit, customer_supplied, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse)
      VALUES ('${line}', '${job}', '${product}', 3.5, 'gal', 0.1, 'gal', false, 500, 1200, 0, 'Main Warehouse');`);
  asUser(`SELECT public.start_job('${job}'::uuid, '${actor}'::uuid, 'start-${job}') \\g /dev/null
    SELECT public.complete_job('${job}'::uuid, '{"field_acres":[{"field_id":"${north}","acres_applied":"25"},{"field_id":"${south}","acres_applied":"${acresB}"}],
      "sprayed_on":"${SPRAYED}"}'::jsonb, '${actor}'::uuid, 'complete-${job}') \\g /dev/null`);
  const bill = (id: string, grower: string, letter: string) => `('${id}', 'NFI-${letter}-${tag}', '${grower}', 'field_application', '2026-12-12', public.compute_season('2026-12-12'), 'draft', '${job}', 0, '${actor}', '${actor}')`;
  owner(`INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, invoice_date, season, status, job_id, total_amount_cents, created_by, salesman_id)
    VALUES ${bill(invoiceA, growerA, 'A')}, ${bill(invoiceB, growerB, 'B')};`);
  return c;
}
type Case = ReturnType<typeof makeJob>;
const log = (c: Case) => localSql(`SELECT string_agg(cu.farm_name || ':' || n.status, ',' ORDER BY cu.farm_name, n.created_at) FROM public.job_notifications n
  JOIN public.customers cu ON cu.id = n.customer_id WHERE n.job_id = '${c.job}' AND n.notification_type = 'post';`);
const invoiceNow = (c: Case) => localSql(`SELECT md5(row_to_json(i)::text) || i.invoice_number || i.status || i.total_amount_cents FROM public.invoices i WHERE i.id = '${c.invoiceA}';`);

/**
 * Answers as send-email does: a key it has already sent gives no second email. answers: what it says to one address instead. went: that
 * email is out all the same. The list holds every request that was not refused, also a repeated one.
 */
type Answer = { status: number; json: Record<string, unknown>; went?: true };
const PENDING: Answer = { status: 409, json: { success: false, needs_reconciliation: true, error: 'An earlier send of this email has not been confirmed and may have reached the customer.' } };
const NO_INVOICE: Answer = { status: 409, json: { error: 'Could not resolve the recipient invoice send gate' } };
const OTHER_ADDRESS: Answer = { status: 403, json: { error: 'Recipient does not match customer email on file' } };
async function openApp(page: Page, answers: Record<string, Answer> = {}): Promise<Email[]> {
  const caught: Email[] = [];
  await page.route('**/functions/v1/send-email', async (route) => {
    let deduplicated = false;
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (route.request().method() === 'POST') {
      const email = route.request().postDataJSON() as Email;
      const other = answers[email.to];
      if (other?.went) caught.push(email);
      if (other) return route.fulfill({ status: other.status, json: other.json, headers });
      deduplicated = caught.some((earlier) => earlier.idempotency_key === email.idempotency_key);
      caught.push(email);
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
const openInvoice = async (page: Page, id: string) => {
  await page.goto(`/field-invoices/${id}`);
  await expect(page.getByRole('heading', { level: 1, name: /NFI-/ })).toBeVisible(); // the app's top bar has a level-1 heading too
};
/** The card's own button, not the window's. */
const send = (page: Page) => page.getByRole('region', { name: 'Spraying notice' }).getByRole('button', { name: /^Send spraying notice/ });
const ask = (page: Page) => page.getByRole('alertdialog');
const go = (page: Page) => ask(page).getByRole('button', { name: /^Send spraying notice/ }).click();
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test.beforeAll(() => {
  [actor, startRole] = localSql(`SELECT id || '|' || role FROM public.profiles WHERE email = '${login}';`).split('|');
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  startDenied = localSql(`SELECT quote_nullable(denied_pages) FROM public.profiles WHERE id = '${actor}';`);
  batchSwitch = localSql(`SELECT setting_value FROM public.app_settings WHERE setting_key = 'field_batch_stock_enabled';`);
});
test.afterAll(() => {
  person(startRole, `${startDenied}::text[]`);
  localSql(`UPDATE public.app_settings SET setting_value = '${batchSwitch}' WHERE setting_key = 'field_batch_stock_enabled';`);
});

test('a rep with Job Schedule off tells both growers from one invoice, and the job page then offers a re-send', async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeJob();
  rep();
  const caught = await openApp(page);
  await page.goto(`/jobs/${c.job}`);
  await expect(page).not.toHaveURL(new RegExp(c.job));

  await openInvoice(page, c.invoiceA);
  await expect(page.getByText(`No spraying notice has been sent for job ${c.number} yet.`)).toBeVisible();
  for (const width of [360, 820, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await send(page).scrollIntoViewIfNeeded();
    await expect(send(page)).toBeVisible();
    // The app's buttons are 44 px on a phone and 40 px from 768 px up.
    expect((await send(page).boundingBox())!.height).toBeGreaterThanOrEqual(width === 360 ? 44 : 40);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no sideways scroll at ${width}`).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`invoice-notice-${width}.png`), fullPage: true });
  }
  const before = invoiceNow(c);
  await send(page).click();
  await expect(ask(page)).toContainText(`This emails 2 farms sprayed on job ${c.number}, the whole job: ${c.farmA} (sprayed Dec 3), ${c.farmB} (sprayed Dec 3).`);
  await expect(ask(page)).toContainText('This does not email the invoice.');
  await page.screenshot({ path: test.info().outputPath('invoice-notice-window.png') });
  await go(page);
  await expect(page.getByText('Post-notification sent to 2 customer(s).').first()).toBeVisible();
  expect(caught.map((email) => email.to).sort()).toEqual([c.emailA, c.emailB].sort());
  for (const email of caught) {
    expect(text(email.html)).toContain(SPRAYED);
    expect(text(email.html)).not.toContain('2026-12-01');
  }
  expect(log(c)).toBe(`${c.farmA}:sent,${c.farmB}:sent`);
  expect(invoiceNow(c)).toBe(before);
  await expect(ask(page)).toHaveCount(0);
  await expect(send(page)).toHaveText('Send spraying notice again');

  admin();
  await page.goto(`/jobs/${c.job}`);
  await page.getByRole('button', { name: 'Re-send Post-Notification' }).click();
  await expect(ask(page)).toContainText('This job already has post-notifications sent to 2 customers.');
  expect(caught).toHaveLength(2);
});

test('a notice sent from the job page is seen on an invoice that was already open, at the button and at Send', async ({ page, context }) => {
  test.setTimeout(180_000);
  const c = makeJob();
  const caught = await openApp(page);
  await openInvoice(page, c.invoiceB);
  await send(page).click();
  await expect(ask(page)).toBeVisible();

  const jobPage = await context.newPage();
  const fromJob: Email[] = [];
  await jobPage.route('**/functions/v1/send-email', async (route) => {
    if (route.request().method() === 'POST') fromJob.push(route.request().postDataJSON() as Email);
    await route.fulfill({ json: { success: true }, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
  });
  await jobPage.goto(`/jobs/${c.job}`);
  await jobPage.getByRole('button', { name: 'Send Post-Notification' }).click();
  await ask(jobPage).getByRole('button', { name: 'Send Post-Notification' }).click();
  await expect.poll(() => log(c)).toBe(`${c.farmA}:sent,${c.farmB}:sent`);
  expect(fromJob).toHaveLength(2);

  await go(page);
  await expect(ask(page)).toContainText('Nothing was sent yet: something changed while this window was open.');
  await expect(ask(page)).toContainText(new RegExp(`Already told: .*${c.farmA}`)); // saved in the same moment, so in either order
  expect(caught).toHaveLength(0);
  await ask(page).getByRole('button', { name: 'Cancel' }).click();
});

test('a lost answer and a failed marking are finished by the next press, with the same keys and no second list', async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeJob();
  rep();
  const caught = await openApp(page);
  await openInvoice(page, c.invoiceA);
  const record = '**/rest/v1/rpc/record_job_post_notifications';
  await page.route(record, async (route) => { await route.fetch(); await route.abort(); }); // saved, but the answer never arrives
  await send(page).click();
  await go(page);
  await expect.poll(() => log(c)).toBe(`${c.farmA}:failed,${c.farmB}:failed`);
  await expect(ask(page)).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Spraying notice' }).getByText('Failed')).toHaveCount(2); // read again after the lost answer
  expect(caught).toHaveLength(0);
  await page.unroute(record);

  const mark = '**/rest/v1/rpc/confirm_job_notification_sent';
  await page.route(mark, (route) => route.abort());
  await send(page).click();
  await expect(ask(page)).toContainText('The last try from this page did not finish.');
  await go(page);
  await expect(page.getByText(`The email went out to ${c.farmA}, ${c.farmB} but could not be recorded as sent. Press Send again on this page to record it`, { exact: false }).first()).toBeVisible({ timeout: 30_000 });
  expect(caught).toHaveLength(2);
  expect(log(c)).toBe(`${c.farmA}:failed,${c.farmB}:failed`);
  await page.unroute(mark);

  // A corrected address does not stand in the way: this press only records.
  owner(`UPDATE public.customers SET email = 'new-${c.emailA}' WHERE id = '${c.growerA}';`);
  await send(page).click();
  await expect(ask(page)).toContainText('The last email went out but was not recorded. This only records it; nobody is emailed again.');
  await go(page);
  await expect.poll(() => log(c)).toBe(`${c.farmA}:sent,${c.farmB}:sent`);
  await expect(page.getByText(/2 had already been emailed by the earlier try and got no second one/).first()).toBeVisible();
  expect(caught).toHaveLength(2);
});

test('the day sprayed is corrected after a lost answer: the next press is a new try with the new day, and warns about the old one', async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeJob();
  rep();
  const caught = await openApp(page);
  await openInvoice(page, c.invoiceA);
  const record = '**/rest/v1/rpc/record_job_post_notifications';
  await page.route(record, async (route) => { await route.fetch(); await route.abort(); });
  await send(page).click();
  await go(page);
  await expect.poll(() => log(c)).toBe(`${c.farmA}:failed,${c.farmB}:failed`);
  await page.unroute(record);
  owner(`UPDATE public.application_records SET application_date = '2026-12-04' WHERE source_id = '${c.job}';`);
  await send(page).click();
  await expect(ask(page)).toContainText(`${c.farmA} (sprayed Dec 4), ${c.farmB} (sprayed Dec 4)`);
  // Both lines were saved in the same moment, so in either order.
  await expect(ask(page)).toContainText(new RegExp(`An earlier try to (${c.farmA}, ${c.farmB}|${c.farmB}, ${c.farmA}) is marked Failed, but its email may have gone out\\.`));
  await expect(ask(page)).not.toContainText('did not finish');
  expect(caught).toHaveLength(0);
  await go(page);
  await expect(page.getByText('Post-notification sent to 2 customer(s).').first()).toBeVisible();
  expect(caught.map((email) => text(email.html).includes('2026-12-04'))).toEqual([true, true]);
});

test('what the email service does not send is named: no clear answer, no invoice, another address', async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeJob();
  rep();
  const answers: Record<string, Answer> = { [c.emailA]: PENDING, [c.emailB]: NO_INVOICE };
  const caught = await openApp(page, answers);
  await openInvoice(page, c.invoiceA);
  await send(page).click();
  await go(page);
  await expect(page.getByText(`0 sent. The email service would not send to ${c.farmB}. Call them, or fix it and press Send again on this page. We could not confirm the email to ${c.farmA}. It may have gone out.`, { exact: false }).first()).toBeVisible();
  expect(log(c)).toBe(`${c.farmA}:failed,${c.farmB}:failed`);

  answers[c.emailB] = OTHER_ADDRESS;
  delete answers[c.emailA];
  await send(page).click();
  await expect(ask(page)).toContainText('If you changed an email address, reload the page first.');
  await go(page);
  await expect(page.getByText(`1 sent. The email service would not send to ${c.farmB}.`, { exact: false }).first()).toBeVisible();
  expect(caught.map((email) => email.to)).toEqual([c.emailA]);
  expect(log(c)).toBe(`${c.farmA}:sent,${c.farmB}:failed`);

  await openInvoice(page, c.invoiceA);
  await send(page).click();
  await expect(ask(page)).toContainText(`Already told: ${c.farmA}`);
  await expect(ask(page)).toContainText(`An earlier try to ${c.farmB} is marked Failed, but its email may have gone out.`);
  await ask(page).getByRole('button', { name: 'Cancel' }).click();
});

test('an email that went out without an answer, with another farm refused: the same key gets no second email, and a farm that was told is left alone', async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeJob();
  rep();
  const answers: Record<string, Answer> = { [c.emailA]: { ...PENDING, went: true }, [c.emailB]: NO_INVOICE };
  const caught = await openApp(page, answers);
  await openInvoice(page, c.invoiceA);
  await send(page).click();
  await go(page);
  await expect(page.getByText(`We could not confirm the email to ${c.farmA}.`, { exact: false }).first()).toBeVisible();
  expect(caught.map((email) => email.to)).toEqual([c.emailA]);

  delete answers[c.emailA];
  await send(page).click();
  await go(page);
  await expect(page.getByText('0 sent. 1 had already been emailed by the earlier try and got no second one.', { exact: false }).first()).toBeVisible();
  expect(caught.map((email) => email.to)).toEqual([c.emailA, c.emailA]);
  expect(caught[1].idempotency_key).toBe(caught[0].idempotency_key);
  expect(log(c)).toBe(`${c.farmA}:sent,${c.farmB}:failed`);
  // Its line keeps the neutral text: the exact email is not known here.
  expect(localSql(`SELECT message FROM public.job_notifications WHERE job_id = '${c.job}' AND customer_id = '${c.growerA}';`)).toContain(`Spraying notice for job ${c.number}. Each farm's own text is saved`);

  delete answers[c.emailB];
  await send(page).click();
  await go(page);
  await expect(page.getByText('Post-notification sent to 1 customer(s).', { exact: false }).first()).toBeVisible();
  expect(caught.map((email) => email.to)).toEqual([c.emailA, c.emailA, c.emailB]);
  expect(log(c)).toBe(`${c.farmA}:sent,${c.farmB}:sent`);
});

test('the list changes between the look and Send: nothing goes out until the new list is confirmed', async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeJob();
  rep();
  const caught = await openApp(page);
  await openInvoice(page, c.invoiceA);

  // A database that does not give the list yet.
  const preview = '**/rest/v1/rpc/preview_job_post_notice';
  await page.route(preview, (route) => route.fulfill({ status: 404, json: { code: 'PGRST202', message: 'Could not find the function' } }));
  await send(page).click();
  await expect(page.getByText("We couldn't check who would be told, so nothing was sent. Try again.").first()).toBeVisible();
  await expect(ask(page)).toHaveCount(0);
  await page.unroute(preview);

  await send(page).click();
  await expect(ask(page)).toContainText(`${c.farmB} (sprayed Dec 3)`);
  owner(`UPDATE public.application_records SET application_date = '2026-12-04' WHERE source_id = '${c.job}';`);
  await go(page);
  await expect(ask(page)).toContainText('Nothing was sent yet: the farms or their spray days changed. Check the new list.');
  await expect(ask(page)).toContainText(`${c.farmA} (sprayed Dec 4), ${c.farmB} (sprayed Dec 4)`);
  owner(`UPDATE public.customers SET email = NULL WHERE farm_name = '${c.farmB}';`);
  await go(page);
  await expect(ask(page)).toContainText(`No email on file, so only recorded: ${c.farmB} (sprayed Dec 4).`);
  await page.screenshot({ path: test.info().outputPath('invoice-notice-new-list.png') });
  expect(log(c)).toBe('');
  expect(caught).toHaveLength(0);
  await go(page);
  await expect(page.getByText('Post-notification sent to 1 customer(s). 1 had no email on file', { exact: false }).first()).toBeVisible();
  expect(caught.map((email) => email.to)).toEqual([c.emailA]);
  expect(text(caught[0].html)).toContain('2026-12-04');
});

test('a job sprayed at 0 acres on every field tells nobody', async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeJob();
  owner(`UPDATE public.application_record_fields SET acres = 0 WHERE application_record_id IN (SELECT id FROM public.application_records WHERE source_id = '${c.job}');`);
  rep();
  const caught = await openApp(page);
  await openInvoice(page, c.invoiceA);
  await send(page).click(); // read at the button, so no window opens
  await expect(page.getByText('No customer on this job had acres sprayed on its spray record. Nothing was sent.', { exact: false }).first()).toBeVisible();
  expect(log(c)).toBe('');
  expect(caught).toHaveLength(0);
});

test('who and what is left out: 0 acres, a correction, a cancelled invoice, a blend ticket, a job ended unsprayed', async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeJob('0');
  rep();
  const caught = await openApp(page);
  await openInvoice(page, c.invoiceB);
  owner(`UPDATE public.application_records SET being_corrected = true WHERE source_id = '${c.job}';`);
  await send(page).click(); // read at the button, so no window opens
  await expect(page.getByText("Nothing was sent. This job's spray record is being corrected.", { exact: false }).first()).toBeVisible();
  expect(log(c)).toBe('');
  owner(`UPDATE public.application_records SET being_corrected = false WHERE source_id = '${c.job}';`);
  await send(page).click();
  // B is billed on this invoice, but sprayed at 0 acres: said, not refused.
  await expect(ask(page)).toContainText(`The farm billed on this invoice, ${c.farmB}, is not on this list. Check who should be told before you send.`);
  await go(page);
  await expect.poll(() => log(c)).toBe(`${c.farmA}:sent`);
  expect(caught.map((email) => email.to)).toEqual([c.emailA]);

  await send(page).click();
  await expect(ask(page)).toBeVisible();
  owner(`UPDATE public.invoices SET status = 'cancelled' WHERE id = '${c.invoiceB}';`);
  await go(page);
  await expect(page.getByText(/This invoice or its job changed\. Reload the page/)).toBeVisible();
  expect(caught).toHaveLength(1);
  const card = page.getByRole('heading', { name: 'Spraying notice' });
  await openInvoice(page, c.invoiceB);
  await expect(card).toHaveCount(0);

  await openInvoice(page, c.invoiceA);
  await expect(card).toBeVisible();
  owner(`UPDATE public.jobs SET field_ended_unsprayed_at = now() WHERE id = '${c.job}';`);
  await openInvoice(page, c.invoiceA);
  await expect(page.getByText('Checking previous notices…')).toHaveCount(0);
  await expect(card).toHaveCount(0);
  owner(`UPDATE public.jobs SET field_ended_unsprayed_at = NULL WHERE id = '${c.job}';
    UPDATE public.invoices SET job_id = NULL, blend_ticket_id = gen_random_uuid() WHERE id = '${c.invoiceA}';`);
  await openInvoice(page, c.invoiceA);
  await expect(card).toHaveCount(0);
});

test('both pages switched off after the invoice was opened: refused, and no email', async ({ page }) => {
  test.setTimeout(180_000);
  const c = makeJob();
  rep();
  const caught = await openApp(page);
  await openInvoice(page, c.invoiceA);
  await send(page).click();
  await expect(ask(page)).toContainText(c.farmA); // the list is read, so the refusal comes at Send
  rep(['jobs', 'field-invoices']);
  await go(page);
  const refused = page.getByText(/You do not have access to this page/);
  await expect(refused.first()).toBeVisible();
  await expect(ask(page)).toHaveCount(0);
  await expect(refused).toHaveCount(0, { timeout: 15_000 }); // the message has gone, so the next one is new
  await send(page).click(); // and at the button
  await expect(refused.first()).toBeVisible();
  await expect(ask(page)).toHaveCount(0);
  expect(log(c)).toBe('');
  expect(caught).toHaveLength(0);
});
