import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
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

test('purchase import refuses an unfinished quantity, then saves only the corrected decimal', async ({ page }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the isolated walkthrough.');
  const productId = randomUUID();
  const product = `Invented item ${productId.slice(0, 8)}`;
  localSql(`INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, unit_size, is_active)
    VALUES ('${productId}', '${product}', 'Herbicide', 'liquid', 'Gal', 'Gal', true);`);
  seededProduct = productId;
  await page.route('**/functions/v1/process-document', route => route.fulfill({ json: {
    success: true,
    parsed_data: {
      vendor_name: 'Invented vendor', invoice_number: productId, invoice_date: '2026-10-01',
      items: [{ product_name: product, quantity: 2, unit_size: 'Gal' }],
    },
  } }));
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto('/purchase-orders');
  await page.getByRole('button', { name: 'Import from PDF' }).click();
  await page.locator('#po-pdf-upload').setInputFiles({
    name: 'invented.png', mimeType: 'image/png', buffer: await page.screenshot({ clip: { x: 1, y: 1, width: 40, height: 40 } }),
  });
  await page.getByRole('button', { name: /Process 1 file/ }).click();
  const box = page.getByRole('spinbutton', { name: /Quantity for Invented item/ });
  await expect(box).toHaveValue('2');
  await page.getByLabel('Unit cost for ' + product).fill('10.00');
  const submit = page.getByRole('button', { name: /^Import \d+ PO/ });
  await expect(submit).toBeEnabled();
  await box.focus();
  await box.press('End');
  await box.press('e');
  await expect(box).toHaveValue('');
  const hasBadInput = () => box.evaluate((input: HTMLInputElement) => input.validity.badInput);
  expect(await hasBadInput()).toBe(true);
  await box.blur();
  expect(await hasBadInput()).toBe(false);
  await expect(box).toHaveValue('');
  await expect(box).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Enter a quantity greater than zero or remove this line.')).toBeVisible();
  await expect(submit).toBeDisabled();
  // Starting blank, typing "e" can leave the DOM value unchanged and skip React's change event.
  await box.press('e');
  expect(await hasBadInput()).toBe(true);
  await box.blur();
  expect(await hasBadInput()).toBe(false);
  await box.pressSequentially('0.09');
  await box.blur();
  await expect(box).toHaveValue('0.09');
  await expect(box).toHaveAttribute('aria-invalid', 'false');
  await expect(submit).toBeEnabled();

  const saving = page.waitForResponse(response => response.url().endsWith('/rpc/save_purchase_order'));
  await submit.click();
  const response = await saving;
  expect(response.ok()).toBe(true);
  const { po_id: poId } = await response.json();
  expect(poId).toMatch(/^[a-f0-9-]{36}$/i);
  expect(localSql(`SELECT count(*) FROM public.purchase_order_items i JOIN public.purchase_orders p ON p.id = i.purchase_order_id
    WHERE p.id = '${poId}' AND p.status = 'draft' AND i.product_id = '${productId}'
      AND i.quantity_ordered = 0.09 AND i.quantity_received = 0 AND i.unit_cost_cents = 1000
      AND NOT EXISTS (SELECT 1 FROM public.receiving_records WHERE purchase_order_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM public.inventory_transactions WHERE product_id = i.product_id AND transaction_type = 'received');`)).toBe('1');
  await page.goto('/purchase-orders/' + poId);
  const cells = page.getByRole('row').filter({ hasText: product }).getByRole('cell');
  await expect(cells.nth(1)).toHaveText(/^0\.09\b/);
  await expect(cells.nth(2)).toHaveText('0');
});
