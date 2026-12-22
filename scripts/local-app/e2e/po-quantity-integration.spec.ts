import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { deleteLocalProducts, localSql } from './local-db';
import { IS_SCREEN_WALK } from '../target.mjs';

let seededProduct: string | undefined;

test.afterEach(() => {
  if (!seededProduct) return;
  // The test creates a unique product per run. Deleting its draft cascades to the line and import intent.
  localSql(`DELETE FROM public.purchase_orders p
    WHERE p.status = 'draft' AND p.vendor = 'Invented vendor'
      AND EXISTS (SELECT 1 FROM public.purchase_order_items i
        WHERE i.purchase_order_id = p.id AND i.product_id = '${seededProduct}');`);
  deleteLocalProducts([seededProduct]);
  seededProduct = undefined;
});

async function setup(page: Page) {
  test.skip(!IS_SCREEN_WALK, 'Requires the isolated walkthrough.');
  const productId = randomUUID();
  const product = `Invented item ${productId.slice(0, 8)}`;
  localSql(`INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, unit_size, is_active)
    VALUES ('${productId}', '${product}', 'Herbicide', 'liquid', 'Gal', 'Gal', true);`);
  seededProduct = productId;
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  return { productId, product };
}

async function leaveIncomplete(box: Locator) {
  await box.focus();
  await box.press('End');
  await box.press('e');
  await expect(box).toHaveValue('');
  const hasBadInput = () => box.evaluate((input: HTMLInputElement) => input.validity.badInput);
  expect(await hasBadInput()).toBe(true);
  await box.blur();
  expect(await hasBadInput()).toBe(false);
  await expect(box).toHaveValue('');
}

async function saveDraft(page: Page, submit: Locator) {
  const saving = page.waitForResponse(response => response.url().endsWith('/rpc/save_purchase_order'));
  await submit.click();
  const response = await saving;
  expect(response.ok()).toBe(true);
  const { po_id: poId } = await response.json();
  expect(poId).toMatch(/^[a-f0-9-]{36}$/i);
  return poId as string;
}

async function verifyCorrection(page: Page, poId: string, productId: string, product: string) {
  expect(localSql(`SELECT count(*) FROM public.purchase_order_items i JOIN public.purchase_orders p ON p.id = i.purchase_order_id
    WHERE p.id = '${poId}' AND p.status = 'draft' AND i.product_id = '${productId}'
      AND i.quantity_ordered = 0.09 AND i.quantity_received = 0 AND i.unit_cost_cents = 1000
      AND NOT EXISTS (SELECT 1 FROM public.receiving_records WHERE purchase_order_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM public.inventory_transactions WHERE product_id = i.product_id AND transaction_type = 'received');`)).toBe('1');
  await page.goto('/purchase-orders/' + poId);
  const cells = page.getByRole('row').filter({ hasText: product }).getByRole('cell');
  await expect(cells.nth(1)).toHaveText(/^0\.09\b/);
  await expect(cells.nth(2)).toHaveText('0');
}

test('purchase import refuses an unfinished quantity, then saves only the corrected decimal', async ({ page }) => {
  const { productId, product } = await setup(page);
  await page.route('**/functions/v1/process-document', route => route.fulfill({ json: {
    success: true,
    parsed_data: {
      vendor_name: 'Invented vendor', invoice_number: productId, invoice_date: '2026-10-01',
      items: [{ product_name: 'Supplier alias XYZ', quantity: 2, unit_size: 'Gal' }],
    },
  } }));
  await page.goto('/purchase-orders');
  await page.getByRole('button', { name: 'Import from PDF' }).click();
  await page.locator('#po-pdf-upload').setInputFiles({
    name: 'invented.png', mimeType: 'image/png', buffer: await page.screenshot({ clip: { x: 1, y: 1, width: 40, height: 40 } }),
  });
  await page.getByRole('button', { name: /Process 1 file/ }).click();
  // Explicitly match the supplier alias so this quantity test can wait for a slow catalog (#4168).
  await page.getByRole('button', { name: 'Select Product', exact: true }).click();
  await page.getByPlaceholder('Search by name, SKU, or vendor...').fill(product);
  await page.getByRole('button', { name: new RegExp(product) }).click();
  const box = page.getByRole('spinbutton', { name: /Quantity for Supplier alias XYZ/ });
  await expect(box).toHaveValue('2');
  await page.getByLabel('Unit cost for ' + product).fill('10.00');
  const submit = page.getByRole('button', { name: /^Import \d+ PO/ });
  await expect(submit).toBeEnabled();
  await leaveIncomplete(box);
  await expect(box).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Enter a quantity greater than zero or remove this line.')).toBeVisible();
  await expect(submit).toBeDisabled();
  // Starting blank, typing "e" can leave the DOM value unchanged and skip React's change event.
  await leaveIncomplete(box);
  await box.pressSequentially('0.09');
  await box.blur();
  await expect(box).toHaveValue('0.09');
  await expect(box).toHaveAttribute('aria-invalid', 'false');
  await expect(submit).toBeEnabled();
  await verifyCorrection(page, await saveDraft(page, submit), productId, product);
});

for (const mode of ['new', 'edit']) {
  test(`${mode} PO saves the corrected quantity after leaving an incomplete number`, async ({ page }) => {
    const { productId, product } = await setup(page);
    await page.goto('/purchase-orders/new');
    await page.getByLabel('Vendor', { exact: true }).fill('Invented vendor');
    await page.getByRole('button', { name: 'Select Product' }).click();
    await page.getByLabel('Search products').fill(product);
    await page.getByRole('button', { name: new RegExp(product) }).click();
    await page.getByLabel('Unit cost for ' + product).fill('10.00');
    let box = page.getByLabel('Quantity for ' + product);
    await box.fill('2');
    let submit = page.getByRole('button', { name: 'Save as Draft' });
    let originalId: string | undefined;
    if (mode === 'edit') {
      originalId = await saveDraft(page, submit);
      await page.goto('/purchase-orders/' + originalId);
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      const dialog = page.getByRole('dialog');
      box = dialog.getByLabel('Quantity for ' + product);
      submit = dialog.getByRole('button', { name: 'Save Changes' });
    }

    await expect(box).toHaveValue('2');
    let saves = 0;
    page.on('request', req => { if (req.url().endsWith('/rpc/save_purchase_order')) saves++; });
    if (mode === 'new') {
      await page.getByRole('button', { name: 'Add Item' }).click();
      const extra = page.getByLabel('Quantity for line', { exact: true });
      const hint = page.getByText('Enter a complete quantity above zero.').last();
      await leaveIncomplete(extra);
      await expect(hint).toBeVisible();
      for (const action of [submit, page.getByRole('button', { name: 'Submit PO' })]) {
        await action.click();
        const error = page.getByText('Finish the quantity for line 2 or remove the line.');
        await expect(error.first()).toBeVisible();
        expect(saves).toBe(0);
        await expect(error.first()).toBeHidden();
      }
      await extra.pressSequentially('1');
      await extra.press('Backspace');
      await extra.blur();
      await expect(hint).toBeHidden();
      await expect(extra).toHaveValue('');
      await page.getByRole('button', { name: 'Remove line item' }).last().click();
    }
    await leaveIncomplete(box);
    await leaveIncomplete(box);
    await submit.click();
    await expect(page.getByText(mode === 'edit'
      ? 'Enter a quantity for every purchase order line.'
      : `Finish the quantity for "${product}".`, { exact: true })).toBeVisible();
    await expect(box).toHaveValue('');
    expect(saves).toBe(0);
    await box.pressSequentially('0.09');
    await box.blur();
    await expect(box).toHaveValue('0.09');
    const poId = await saveDraft(page, submit);
    expect(saves).toBe(1);
    if (originalId) expect(poId).toBe(originalId);
    await verifyCorrection(page, poId, productId, product);
  });
}
