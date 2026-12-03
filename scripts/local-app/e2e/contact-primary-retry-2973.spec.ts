import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

// #2973 proof: a failed "make primary" after the contact saved does not create a duplicate on retry. Invented data only.
const customerId = 'b2a97300-0000-4000-8000-000000002973';
const farm = 'BH2 Contact Retry Farm (invented)';
const contactName = 'Pat Retry (invented)';

let created = false;

test.afterAll(() => {
  if (!created) return; // never delete a customer this run did not insert
  // The save logs activity against the customer; lift triggers only for these invented rows, like deleteLocalProducts.
  localSql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    DELETE FROM public.activity_feed WHERE customer_id = '${customerId}';
    DELETE FROM public.customer_contacts WHERE customer_id = '${customerId}';
    DELETE FROM public.customers WHERE id = '${customerId}';
    COMMIT;`);
});

test('#2973 retrying a failed primary promotion keeps one contact and makes it primary', async ({ page }) => {
  localSql(`INSERT INTO public.customers (id, farm_name, contact_name, assigned_tier, default_commission_split)
    VALUES ('${customerId}', '${farm}', 'Invented Contact', 1, '{"splits":[]}');`);
  created = true;
  await page.addLocatorHandler(
    page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /What's new/i }) }),
    async (dialog) => { await dialog.getByRole('button', { name: 'Close' }).click(); },
  );
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);

  await page.goto(`/customers/${customerId}`);
  const add = page.getByRole('button', { name: 'Add Contact' });
  if (!(await add.isVisible())) await page.getByRole('button', { name: /^Contacts/ }).first().click();
  await add.click();
  const form = page.getByRole('dialog').filter({ hasText: 'Save Contact' });
  await form.getByLabel('Name').fill(contactName);
  await form.getByRole('checkbox', { name: 'Primary contact' }).check();

  // First promotion fails after the contact row was inserted.
  await page.route('**/rest/v1/rpc/set_primary_customer_contact', (route) => route.abort(), { times: 1 });
  await form.getByRole('button', { name: 'Save Contact' }).click();
  await expect(page.getByText(/Contact saved, but making them primary failed/)).toBeVisible();
  await expect(form).toContainText('Edit');
  await page.screenshot({ path: test.info().outputPath('bh2-2973-saved-not-primary.png') });

  await form.getByRole('button', { name: 'Save Contact' }).click();
  await expect(page.getByText('Contact added')).toBeVisible();
  await expect(form).toBeHidden();
  expect(localSql(`SELECT count(*) || ':' || count(*) FILTER (WHERE is_primary) FROM public.customer_contacts
    WHERE customer_id = '${customerId}' AND name = '${contactName}';`)).toBe('1:1');
  await page.screenshot({ path: test.info().outputPath('bh2-2973-one-primary.png') });
});
