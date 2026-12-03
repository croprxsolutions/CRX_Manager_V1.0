import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// #2617 screen part, walked on the local test copy with invented data: the admin approves a below-cost quote
// line, the cost changes while the prompt is open, the database refuses the retry, and the screen shows the
// new list again; approving that list saves, and the approval log holds only the second reason.
const run = Date.now();
const productId = randomUUID();
const customerId = randomUUID();
const productName = `Below Cost Retry ${run} (invented)`;
const farm = `Below Cost Retry Farm ${run}`;

async function signIn(page: Page) {
  await page.addLocatorHandler(
    page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /What's new/i }) }),
    async (dialog) => { await dialog.getByRole('button', { name: 'Close' }).click(); },
  );
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

// Products start pricing-free; cost and price are set as the database owner with triggers lifted, like app.mjs seed.
function setCost(cost: string, id = productId) {
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.products SET current_cost = ${cost}, tier1_price = 15.00 WHERE id = '${id}';
    COMMIT;`);
}

async function approve(page: Page, reason: string) {
  const dialog = page.getByRole('dialog').filter({ hasText: 'Approve a below-cost price?' });
  // The dialog clears its reason on open, then moves focus inside itself: typing before that could be wiped.
  await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement)), { timeout: 10_000 }).toBe(true);
  await dialog.getByLabel('Approval reason (required)').fill(reason);
  await dialog.getByRole('button', { name: 'Approve and Retry' }).click();
}

test('an approved below-cost retry is refused and re-shown when the cost changed (#2617)', async ({ page }) => {
  test.setTimeout(120_000);
  localSql(`BEGIN;
    INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, container_unit, container_type,
      container_size, unit_size, is_active)
      VALUES ('${productId}', '${productName}', 'Herbicide', 'liquid', 'Gal', 'Gal', 'Jug', 1, 'Gal', true);
    INSERT INTO public.customers (id, farm_name, contact_name, assigned_tier, default_commission_split)
      VALUES ('${customerId}', '${farm}', 'Invented Contact', 1, '{"splits":[]}');
    COMMIT;`);
  setCost('12.25');

  const reasons: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/rpc/save_quote') && request.method() === 'POST') {
      const sections = (request.postDataJSON()?.p_sections ?? []) as Array<{ below_cost_reason?: string }>;
      reasons.push(sections.map((section) => section.below_cost_reason ?? '').join(','));
    }
  });

  await signIn(page);
  await page.goto('/quotes/new');
  await page.getByRole('combobox', { name: 'Customer', exact: true }).fill(farm);
  await page.getByRole('option', { name: new RegExp(farm, 'i') }).click();
  await page.getByRole('button', { name: 'Add one', exact: true }).click();
  await page.getByRole('button', { name: 'Select product', exact: true }).last().click();
  await page.getByPlaceholder(/search by name, SKU, category, or vendor/i).fill(productName);
  await page.getByRole('button', { name: productName }).last().click();
  await page.getByLabel('Quantity', { exact: true }).fill('2');
  await page.getByLabel('Price per unit', { exact: true }).fill('10.50');
  await page.getByLabel('Price per unit', { exact: true }).blur();
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();

  // 1. The first save is refused and the prompt shows the line at cost $12.25.
  const dialog = page.getByRole('dialog').filter({ hasText: 'Approve a below-cost price?' });
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByText('$12.25', { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('1-first-prompt-cost-12.25.png'), fullPage: true });

  // 2. The cost changes while the prompt is open; the approval of the old list is refused and the new list shown.
  setCost('13.00');
  await approve(page, 'walkthrough first look');
  await expect(page.getByText(/changed since you approved/)).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByText('$13.00', { exact: true })).toBeVisible();
  await expect(dialog.getByLabel('Approval reason (required)')).toHaveValue('');
  await page.screenshot({ path: test.info().outputPath('2-reshown-cost-13.00.png'), fullPage: true });
  expect(localSql(`SELECT count(*) FROM public.below_cost_approvals WHERE product_id = '${productId}'`)).toBe('0');

  // 3. Approving the list now shown saves the quote.
  await approve(page, 'walkthrough second look');
  await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}/i, { timeout: 20_000 });
  await page.screenshot({ path: test.info().outputPath('3-saved.png'), fullPage: true });

  // What the screen sent: no reason, then each typed reason bound to the list it was typed against.
  expect(reasons).toHaveLength(3);
  expect(reasons[0]).toBe('');
  expect(reasons[1]).toMatch(/^walkthrough first look \[shown:[0-9a-f]{32}\]$/);
  expect(reasons[2]).toMatch(/^walkthrough second look \[shown:[0-9a-f]{32}\]$/);
  expect(reasons[2].slice(-41)).not.toBe(reasons[1].slice(-41));

  // The approval log holds the second reason only, without the marker, at the cost the admin saw last.
  const rows = localSql(`SELECT reason || '|' || unit_price_cents || '|' || locked_unit_cost_cents
    FROM public.below_cost_approvals WHERE product_id = '${productId}' ORDER BY created_at`);
  expect(rows.split('\n')).toEqual(['walkthrough second look|1050|1300']);

  // Reopening the saved quote shows the line at the approved price.
  await page.reload();
  await expect(page.getByLabel('Price per unit', { exact: true })).toHaveValue(/^10\.50?$/, { timeout: 20_000 });
});

test('a new order approval is bound to the list shown and kept out of the notes, after a Go back (#2742)', async ({ page }) => {
  test.setTimeout(120_000);
  const orderProductId = randomUUID();
  const orderProduct = `Below Cost Order ${run} (invented)`;
  localSql(`BEGIN;
    INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, container_unit, container_type,
      container_size, unit_size, is_active)
      VALUES ('${orderProductId}', '${orderProduct}', 'Herbicide', 'liquid', 'Gal', 'Gal', 'Jug', 1, 'Gal', true);
    INSERT INTO public.customers (id, farm_name, contact_name, assigned_tier, default_commission_split)
      SELECT '${customerId}', '${farm}', 'Invented Contact', 1, '{"splits":[]}'
      WHERE NOT EXISTS (SELECT 1 FROM public.customers WHERE id = '${customerId}');
    SET LOCAL session_replication_role = replica;
    UPDATE public.products SET current_cost = 12.25, tier1_price = 15.00 WHERE id = '${orderProductId}';
    COMMIT;`);

  const sent: Array<{ key: string; notes: string; reason: string }> = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/rpc/create_direct_order_with_credit_notice') && request.method() === 'POST') {
      const body = request.postDataJSON() ?? {};
      sent.push({ key: String(body.p_idempotency_key ?? ''), notes: String(body.p_notes ?? ''), reason: String(body.p_below_cost_reason ?? '') });
    }
  });

  await signIn(page);
  await page.goto(`/orders/new?customer_id=${customerId}`);
  await page.getByText('Select product...').first().click();
  await page.getByPlaceholder('Search products...').fill(orderProduct);
  await page.getByRole('dialog', { name: 'Select Product' }).getByText(orderProduct, { exact: true }).click();
  await page.locator('input[type="number"]').first().fill('2');
  await page.getByLabel('Price per unit', { exact: true }).fill('10.50');
  await page.getByLabel('Price per unit', { exact: true }).blur();
  await page.getByPlaceholder('Additional notes...').fill('Gate 12');

  // 1. Going back from the prompt saves nothing.
  const dialog = page.getByRole('dialog').filter({ hasText: 'Approve a below-cost price?' });
  await page.getByRole('button', { name: 'Create Order', exact: true }).click();
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await dialog.getByRole('button', { name: 'Go back' }).click();
  await expect(dialog).toBeHidden();

  // 2. The next try prompts again at $12.25; the cost changes while it is open, so the approval is refused
  // and the new list is shown.
  await page.getByRole('button', { name: 'Create Order', exact: true }).click();
  await expect(dialog.getByText('$12.25', { exact: true })).toBeVisible({ timeout: 20_000 });
  setCost('13.00', orderProductId);
  await approve(page, 'walkthrough order first look');
  await expect(page.getByText(/changed since you approved/)).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByText('$13.00', { exact: true })).toBeVisible();
  expect(localSql(`SELECT count(*) FROM public.below_cost_approvals WHERE product_id = '${orderProductId}'`)).toBe('0');

  // 3. Approving the list now shown saves the order.
  await approve(page, 'walkthrough order approval');
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}/i, { timeout: 20_000 });
  await page.screenshot({ path: test.info().outputPath('4-new-order-saved.png'), fullPage: true });

  // What the screen sent: the notes as typed every time, and each reason in its own argument, bound to the list
  // it was typed against.
  expect(sent.map((entry) => entry.notes)).toEqual(['Gate 12', 'Gate 12', 'Gate 12', 'Gate 12']);
  expect(sent[0].reason).toBe('');
  expect(sent[1].reason).toBe('');
  expect(sent[2].reason).toMatch(/^walkthrough order first look \[shown:[0-9a-f]{32}\]$/);
  expect(sent[3].reason).toMatch(/^walkthrough order approval \[shown:[0-9a-f]{32}\]$/);
  expect(sent[3].reason.slice(-41)).not.toBe(sent[2].reason.slice(-41));
  expect(new Set(sent.map((entry) => entry.key)).size).toBe(1);

  // The saved notes, which sales reps can read, hold no approval line or fingerprint; the approval log holds
  // the second reason only, without the marker.
  const orderId = page.url().match(/\/orders\/([0-9a-f-]{36})/i)![1];
  const notes = localSql(`SELECT notes FROM public.orders WHERE id = '${orderId}'`);
  expect(notes).toBe('Gate 12');
  expect(localSql(`SELECT reason FROM public.below_cost_approvals WHERE product_id = '${orderProductId}'`))
    .toBe('walkthrough order approval');
});
