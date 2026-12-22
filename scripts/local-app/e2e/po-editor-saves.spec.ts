import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { localSql } from './local-db';
import { IS_SCREEN_WALK } from '../target.mjs';

// Invented orders only: each test makes its own products and order in the isolated walkthrough database.
async function seedOrder(page: Page) {
  test.skip(!IS_SCREEN_WALK, 'Requires the isolated walkthrough.');
  test.setTimeout(120_000);
  const [po, alpha, bravo] = Array.from({ length: 3 }, randomUUID);
  const tag = po.slice(0, 8);
  const admin = localSql(`SELECT id FROM public.profiles WHERE email = '${process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''")}';`);
  localSql(`BEGIN;
    INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, unit_size, is_active) VALUES
      ('${alpha}', 'Alpha ${tag}', 'Herbicide', 'liquid', 'Gal', 'Gal', true),
      ('${bravo}', 'Bravo ${tag}', 'Herbicide', 'liquid', 'Gal', 'Gal', true);
    INSERT INTO public.purchase_orders (id, po_number, vendor, status, total_cost, created_by) VALUES ('${po}', 'LOCAL-${tag}', 'Invented Vendor', 'draft', 60, '${admin}');
    INSERT INTO public.purchase_order_items (purchase_order_id, product_id, quantity_ordered, quantity_received, unit_cost, unit_size) VALUES
      ('${po}', '${alpha}', 2, 0, 10, 'Gal'), ('${po}', '${bravo}', 2, 0, 20, 'Gal');
    COMMIT;`);
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto(`/purchase-orders/${po}`);
  const cost = (product: string) => localSql(`SELECT unit_cost_cents FROM public.purchase_order_items
    WHERE purchase_order_id = '${po}' AND product_id = '${product}';`);
  return {
    po, tag,
    costs: () => [cost(alpha), cost(bravo)],
    order: () => localSql(`SELECT concat_ws('|', status, total_cost_cents, notes) FROM public.purchase_orders WHERE id = '${po}';`),
  };
}

/** Holds matching requests until released, so the screen can be checked while one is pending. */
async function hold(page: Page, url: string, method = 'POST') {
  const held: Route[] = [];
  let holding = true;
  await page.route(url, async (route) => {
    if (holding && route.request().method() === method) held.push(route);
    else await route.continue();
  });
  return { held, release: async () => { holding = false; await Promise.all(held.splice(0).map((route) => route.continue())); } };
}

async function leaveUnfinished(box: Locator) {
  await box.focus();
  await box.press('End');
  await box.press('e');
  await box.blur();
}

test('Correct Unit Cost saves every line or none, and says how many', async ({ page }) => {
  const { tag, costs, order } = await seedOrder(page);
  let saves = 0;
  page.on('request', (request) => { if (request.url().endsWith('/rpc/set_purchase_order_item_costs')) saves++; });
  await page.getByRole('button', { name: 'Correct Unit Cost' }).click();
  const dialog = page.getByRole('dialog');
  const alpha = dialog.getByLabel(`Unit cost for Alpha ${tag}`);
  const bravo = dialog.getByLabel(`Unit cost for Bravo ${tag}`);
  await alpha.fill('11.25');
  await bravo.fill('2e');
  await dialog.getByRole('button', { name: 'Save Cost' }).click();
  await expect(page.getByText(new RegExp(`Nothing was saved. Check the unit cost for "Bravo ${tag}"`)).first()).toBeVisible();
  await expect(bravo).toBeFocused();
  await expect(dialog.getByText('Finish this cost.')).toHaveCount(1);
  await expect(alpha).toHaveValue('11.25');
  await expect(bravo).toHaveValue('2e');
  await page.screenshot({ path: test.info().outputPath('cost-refused.png') });
  expect(saves).toBe(0);
  expect(costs()).toEqual(['1000', '2000']);

  await bravo.fill('21.50');
  await dialog.getByRole('button', { name: 'Save Cost' }).click();
  await expect(page.getByText('Unit cost saved for 2 lines').first()).toBeVisible();
  await expect(dialog).toHaveCount(0);
  expect(saves).toBe(1);
  expect(costs()).toEqual(['1125', '2150']);
  expect(order()).toBe('draft|6550');
  await page.reload();
  await expect(page.getByRole('row', { name: new RegExp(`Bravo ${tag} .*\\$21\\.50`) }).first()).toBeVisible();
});

test('Edit PO locks while saving, reopens from the saved order, and keeps a corrected cost alone', async ({ page }) => {
  const { tag, costs, order } = await seedOrder(page);
  const save = await hold(page, '**/rpc/save_purchase_order');
  const edit = page.getByRole('button', { name: 'Edit', exact: true });
  await edit.click();
  const dialog = page.getByRole('dialog');
  const cost = dialog.getByLabel(`Unit cost for Bravo ${tag}`);
  const notes = dialog.getByPlaceholder('Notes (printed on the PO PDF)');
  await leaveUnfinished(cost);
  await expect(cost).toHaveValue('');
  await dialog.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText(/Enter a unit cost for "/).first()).toBeVisible();
  expect(save.held).toHaveLength(0);
  await cost.pressSequentially('15');
  await notes.fill('First note');
  await dialog.getByRole('button', { name: 'Save Changes' }).click();
  await expect.poll(() => save.held.length).toBe(1);
  await expect(notes).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();

  const read = await hold(page, '**/rest/v1/purchase_orders?*', 'GET');
  await save.release();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => read.held.length).toBeGreaterThan(0);
  await expect(edit).toBeDisabled();
  await read.release();
  await expect(edit).toBeEnabled();
  await edit.click();
  await expect(notes).toHaveValue('First note');
  await expect(cost).toHaveValue('15');
  expect(costs()).toEqual(['1000', '1500']);
  expect(order()).toBe('draft|5000|First note');
});

test('Edit PO clears the cost when a line switches product', async ({ page }) => {
  const { po, tag, order } = await seedOrder(page);
  localSql(`INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, unit_size, is_active)
    VALUES ('${randomUUID()}', 'Delta ${tag}', 'Herbicide', 'liquid', 'Gal', 'Gal', true);`);
  let saves = 0;
  page.on('request', (request) => { if (request.url().endsWith('/rpc/save_purchase_order')) saves++; });
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: `Alpha ${tag}` }).click();
  await dialog.getByPlaceholder('Search products...').fill(`Delta ${tag}`);
  await dialog.getByRole('button', { name: new RegExp(`Delta ${tag}`) }).click();
  const cost = dialog.getByLabel(`Unit cost for Delta ${tag}, line 1`);
  await expect(cost).toHaveValue('');
  await dialog.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText(`Enter a unit cost for "Delta ${tag}" (line 1).`).first()).toBeVisible();
  expect(saves).toBe(0);
  await cost.fill('7.25');
  await dialog.getByRole('button', { name: 'Save Changes' }).click();
  await expect(dialog).toHaveCount(0);
  expect(saves).toBe(1);
  expect(localSql(`SELECT string_agg(split_part(p.product_name, ' ', 1) || ' ' || i.unit_cost_cents, ', ' ORDER BY p.product_name)
    FROM public.purchase_order_items i JOIN public.products p ON p.id = i.product_id WHERE i.purchase_order_id = '${po}';`)).toBe('Bravo 2000, Delta 725');
  expect(order()).toMatch(/^draft\|5450/);
});

test('Edit PO product search shows only the latest answer', async ({ page }) => {
  const { tag } = await seedOrder(page);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const slow = await hold(page, '**/rest/v1/products?*Alpha*', 'GET');
  await dialog.getByRole('button', { name: `Alpha ${tag}` }).click();
  const search = dialog.getByPlaceholder('Search products...');
  await search.fill(`Alpha ${tag}`);
  await expect.poll(() => slow.held.length).toBe(1);
  await search.fill(`Bravo ${tag}`);
  const results = dialog.locator('.absolute').getByRole('button');
  await expect(results).toHaveCount(1);
  const late = page.waitForResponse((response) => /rest\/v1\/products\?.*Alpha/.test(response.url()));
  await slow.release();
  await late;
  await expect(results).toHaveCount(1);
  await expect(results).toContainText(`Bravo ${tag}`);
});

test('Cancel PO forgets an abandoned reason, and Submit stays locked until the status shows', async ({ page }) => {
  const { order } = await seedOrder(page);
  const cancel = page.getByRole('button', { name: 'Cancel PO' });
  await cancel.click();
  const reason = page.getByRole('dialog').getByPlaceholder(/Duplicate order/);
  await reason.fill('Wrong vendor');
  await page.getByRole('button', { name: 'Keep PO' }).click();
  await cancel.click();
  await expect(reason).toHaveValue('');
  await page.keyboard.press('Escape');

  const read = await hold(page, '**/rest/v1/purchase_orders?*', 'GET');
  const submit = page.getByRole('button', { name: 'Submit PO' });
  await submit.click();
  await expect(page.getByText(/submitted$/).first()).toBeVisible();
  await expect.poll(() => read.held.length).toBeGreaterThan(0);
  for (const button of [submit, cancel, page.getByRole('button', { name: 'Edit', exact: true })]) await expect(button).toBeDisabled();
  await read.release();
  await expect(submit).toHaveCount(0);
  await expect(cancel).toBeEnabled();
  expect(order()).toMatch(/^submitted\|/);
});
