import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

// The reply to a new ticket is lost, the ticket is not there yet, and the first save lands afterwards.
// The invented rows stay in this checkout's own practice database.
test('a blend ticket whose first save lands late is made once', async ({ page }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  const customer = randomUUID();
  const tag = customer.slice(0, 8);
  localSql(`INSERT INTO public.customers (id, farm_name, assigned_tier) VALUES ('${customer}', 'Invented Farm ${tag}', 1);`);
  const tickets = () => localSql(`SELECT count(*) FROM public.blend_tickets WHERE customer_id = '${customer}';`);

  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto('/blend-tickets');
  await page.getByRole('button', { name: 'Create Manual' }).first().click();
  await page.getByPlaceholder('Select Customer').fill(tag);
  await page.getByRole('option', { name: `Invented Farm ${tag}` }).click();

  let landLate = async () => {};
  await page.route('**/rest/v1/rpc/create_blend_ticket', async (route) => {
    const request = route.request();
    landLate = async () => {
      const reply = await page.request.post(request.url(), { headers: await request.allHeaders(), data: request.postData()! });
      expect(reply.ok()).toBe(true);
    };
    await route.abort('connectionreset');
  }, { times: 1 });
  await page.getByRole('button', { name: 'Create Ticket' }).click();
  const button = page.getByRole('button', { name: /^(Create|Retry Same) Ticket$/ });
  await expect(page.getByText(/Failed to fetch|Failed to create ticket|outcome is uncertain/i).first()).toBeVisible();
  await expect(button).toBeEnabled();
  await page.screenshot({ path: test.info().outputPath('reply-lost.png'), fullPage: true });
  expect(tickets()).toBe('0');

  await landLate();
  expect(tickets()).toBe('1');
  await button.click();
  await expect(button).toHaveCount(0);
  expect(tickets()).toBe('1');
});
