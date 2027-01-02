import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

// Proof: making a contact primary succeeds in the database but the reply is dropped. The screen must treat it as saved.
// The request really reaches the database (route.fetch), then the browser never sees the answer. Invented data only.
const customerId = 'b2a97300-0000-4000-8000-000000004269';
const farm = 'Lost Reply Contact Farm (invented)';
const addName = 'Quinn Added (invented)';
const editName = 'Robin Edited (invented)';

let created = false;

test.afterAll(() => {
  if (!created) return; // never delete a customer this run did not insert
  localSql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    DELETE FROM public.activity_feed WHERE customer_id = '${customerId}';
    DELETE FROM public.customer_contacts WHERE customer_id = '${customerId}';
    DELETE FROM public.customers WHERE id = '${customerId}';
    COMMIT;`);
});

async function openCustomer(page: import('@playwright/test').Page) {
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto(`/customers/${customerId}`);
}

async function dropReplyAfterCommit(page: import('@playwright/test').Page) {
  await page.route('**/rest/v1/rpc/set_primary_customer_contact', async (route) => {
    await route.fetch(); // the database commits the promotion
    await route.abort(); // the browser never sees the reply
  }, { times: 1 });
}

const primaryCount = (name: string) => localSql(`SELECT count(*) || ':' || count(*) FILTER (WHERE is_primary) FROM public.customer_contacts
  WHERE customer_id = '${customerId}' AND name = '${name}';`);
const activityCount = (event: string) => localSql(`SELECT count(*) FROM public.activity_feed
  WHERE customer_id = '${customerId}' AND event_type = '${event}';`);

test('a promotion that commits but loses its reply is shown as saved (add, then edit)', async ({ page }) => {
  test.setTimeout(90_000);
  localSql(`INSERT INTO public.customers (id, farm_name, contact_name, assigned_tier, default_commission_split)
    VALUES ('${customerId}', '${farm}', 'Invented Contact', 1, '{"splits":[]}');`);
  created = true;
  await openCustomer(page);
  const add = page.getByRole('button', { name: 'Add Contact' });
  if (!(await add.isVisible())) await page.getByRole('button', { name: /^Contacts/ }).first().click();

  // Add then promote.
  await add.click();
  const form = page.getByRole('dialog').filter({ hasText: 'Save Contact' });
  await form.getByLabel('Name').fill(addName);
  await form.getByRole('checkbox', { name: 'Primary contact' }).check();
  await dropReplyAfterCommit(page);
  await form.getByRole('button', { name: 'Save Contact' }).click();
  await expect(page.getByText('Contact added')).toBeVisible();
  await expect(page.getByText(/making them primary failed|could not confirm/)).toHaveCount(0);
  await expect(form).toBeHidden();
  expect(primaryCount(addName)).toBe('1:1');
  expect(activityCount('contact_added')).toBe('1');
  await page.screenshot({ path: test.info().outputPath('lost-reply-add-saved.png') });

  // Edit another contact, change a detail and promote it; the first contact stops being primary.
  localSql(`INSERT INTO public.customer_contacts (customer_id, name, is_primary) VALUES ('${customerId}', '${editName}', false);`);
  await page.reload();
  if (!(await add.isVisible())) await page.getByRole('button', { name: /^Contacts/ }).first().click();
  await expect(page.getByText(editName, { exact: true })).toBeVisible();
  // The innermost row that holds this contact's name and an Edit button.
  const row = page.locator('div.p-4').filter({ has: page.getByText(editName, { exact: true }) }).filter({ has: page.getByRole('button', { name: 'Edit', exact: true }) }).last();
  await row.getByRole('button', { name: 'Edit', exact: true }).click();
  const editForm = page.getByRole('dialog').filter({ hasText: 'Save Contact' });
  await editForm.getByLabel('Role').fill('Manager (invented)');
  await editForm.getByRole('checkbox', { name: 'Primary contact' }).check();
  await dropReplyAfterCommit(page);
  await editForm.getByRole('button', { name: 'Save Contact' }).click();
  await expect(page.getByText('Contact updated')).toBeVisible();
  await expect(page.getByText(/making them primary failed|could not confirm/)).toHaveCount(0);
  await expect(editForm).toBeHidden();
  expect(primaryCount(editName)).toBe('1:1');
  expect(localSql(`SELECT role FROM public.customer_contacts WHERE customer_id = '${customerId}' AND name = '${editName}';`)).toBe('Manager (invented)');
  expect(localSql(`SELECT count(*) FROM public.customer_contacts WHERE customer_id = '${customerId}' AND is_primary;`)).toBe('1');
  expect(activityCount('contact_updated')).toBe('1');
  await page.screenshot({ path: test.info().outputPath('lost-reply-edit-saved.png') });
});
