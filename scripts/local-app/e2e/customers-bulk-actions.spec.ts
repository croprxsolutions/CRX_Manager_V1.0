// Customers bulk actions on the local test database, with single replies failed on purpose:
// #4090: a failed open-invoice check deactivates nobody, and the same question retries it.
// #4089: an out-of-date list offers no bulk actions until a reload succeeds.
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

const run = randomUUID().slice(0, 8);
const customer = (name: string) => ({ id: randomUUID(), farm: `${name} Farm ${run}` });
const check = customer('Invoice Check');
const refused = customer('Refused Assign');
const saved = customer('Saved Assign');
const repId = randomUUID();
const repName = `Bulk Proof Rep ${run}`;

test.beforeAll(() => {
  localSql(`BEGIN;
    INSERT INTO public.customers (id, farm_name, contact_name, assigned_tier, default_commission_split)
      VALUES ${[check, refused, saved].map((c) => `('${c.id}', '${c.farm}', 'Invented Contact', 1, '{"splits":[]}')`).join(', ')};
    SET LOCAL session_replication_role = replica;
    INSERT INTO auth.users (id, instance_id, email, encrypted_password, aud, role, email_confirmed_at,
      confirmation_token, recovery_token, email_change_token_new, email_change, created_at, updated_at)
      SELECT '${repId}', instance_id, 'bulk-rep-${run}@fixture.example.test', encrypted_password, aud, role, now(), '', '', '', '', now(), now()
      FROM auth.users WHERE email = '${process.env.LOCAL_TEST_EMAIL!}';
    -- Triggers back on: the assignment box reads the name list they fill.
    SET LOCAL session_replication_role = origin;
    INSERT INTO public.profiles (id, email, full_name, role, is_active)
      VALUES ('${repId}', 'bulk-rep-${run}@fixture.example.test', '${repName}', 'sales_rep', true);
    COMMIT;`);
});

const active = (id: string) => localSql(`SELECT is_active FROM public.customers WHERE id = '${id}'`);
const owner = (id: string) => localSql(`SELECT coalesce(assigned_sales_rep::text, 'none') FROM public.customers WHERE id = '${id}'`);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const shot = async (page: Page, name: string) =>
  test.info().attach(name, { body: await page.screenshot(), contentType: 'image/png' });

async function openAndSelect(page: Page, farm: string) {
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto(`/customers?q=${encodeURIComponent(farm)}`);
  await expect(page.getByText(farm)).toBeVisible();
  await button(page, 'Select All').click();
}

test('a failed open-invoice check deactivates nobody; trying again does', async ({ page }) => {
  let updates = 0;
  page.on('request', (request) => { if (request.method() === 'PATCH' && request.url().includes('/rest/v1/customers')) updates += 1; });
  await openAndSelect(page, check.farm);
  await page.route('**/rest/v1/invoices?*', (route) => route.fulfill({ status: 500, json: { message: 'invented outage' } }), { times: 1 });
  await button(page, 'Deactivate').click();
  await button(page, 'Deactivate 1 customer').click();
  await expect(page.getByText(/Could not check for open invoices, so nothing was deactivated/)).toBeVisible();
  await expect(button(page, 'Deactivate 1 customer')).toBeEnabled();
  // Readable over the open question, once its fade-in is done.
  await expect.poll(() => page.getByText(/Could not check for open invoices/).evaluate((el) => {
    for (let node: Element | null = el; node; node = node.parentElement) if (getComputedStyle(node).opacity !== '1') return false;
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })).toBe(true);
  await shot(page, 'invoice-check-failed');
  expect(updates).toBe(0);
  expect(active(check.id)).toBe('t');

  await button(page, 'Deactivate 1 customer').click();
  await expect(page.getByText('Deactivated 1 customer(s)')).toBeVisible();
  expect(updates).toBe(1);
  expect(active(check.id)).toBe('f');
});

for (const outcome of [
  { name: 'refused', target: refused, message: /Nothing was assigned; the selection was cleared/ },
  { name: 'saved', target: saved, message: /Assignment was saved, but the customer list could not refresh/ },
]) {
  test(`a ${outcome.name} assignment whose refresh failed leaves bulk actions off until a reload`, async ({ page }) => {
    let assignments = 0;
    page.on('request', (request) => { if (request.url().endsWith('/rpc/assign_customers_sales_rep') && request.method() === 'POST') assignments += 1; });
    await openAndSelect(page, outcome.target.farm);
    // The customer was turned off by someone else after this list loaded, so the server refuses the set.
    if (outcome.name === 'refused') localSql(`UPDATE public.customers SET is_active = false WHERE id = '${outcome.target.id}'`);
    await button(page, 'Assign sales rep').click();
    await page.getByLabel('Sales representative', { exact: true }).selectOption({ label: repName });
    let outage = true;
    await page.route('**/rest/v1/customers?*', (route) =>
      outage && route.request().method() === 'GET' ? route.fulfill({ status: 500, json: { message: 'invented outage' } }) : route.fallback());
    await button(page, 'Assign customers').click();
    await expect(page.getByText(outcome.message)).toBeVisible();

    const noBulk = async () => {
      await expect(page.locator('table input[type="checkbox"]')).toHaveCount(0);
      for (const name of ['Select All', 'Deactivate', 'Assign sales rep', 'Export CSV']) await expect(button(page, name)).toHaveCount(0);
    };
    await expect(page.getByText(outcome.target.farm)).toBeVisible();
    await noBulk();
    await shot(page, `${outcome.name}-reload-needed`);
    await button(page, 'Reload customers').click();
    await expect(button(page, 'Try again')).toBeVisible();
    await noBulk();

    outage = false;
    await button(page, 'Try again').click();
    if (outcome.name === 'refused') {
      await expect(button(page, 'Clear filters')).toBeVisible();
      await expect(page.getByText(outcome.target.farm)).toHaveCount(0);
      expect(owner(outcome.target.id)).toBe('none');
    } else {
      await button(page, 'Select All').click();
      await expect(button(page, 'Deactivate')).toBeVisible();
      expect(owner(outcome.target.id)).toBe(repId);
    }
    await expect(button(page, 'Reload customers')).toHaveCount(0);
    expect(assignments).toBe(1);
  });
}
