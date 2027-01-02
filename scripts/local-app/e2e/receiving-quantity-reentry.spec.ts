import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { localSql } from './local-db';
import { IS_SCREEN_WALK } from '../target.mjs';

// Invented orders only, in the isolated walkthrough database.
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
    INSERT INTO public.purchase_orders (id, po_number, vendor, status, created_by) VALUES ('${po}', 'LOCAL-${tag}', 'Invented Vendor', 'submitted', '${admin}');
    INSERT INTO public.purchase_order_items (purchase_order_id, product_id, quantity_ordered, quantity_received, unit_cost, unit_size) VALUES
      ('${po}', '${alpha}', 10, 0, 1, 'Gal'), ('${po}', '${bravo}', 10, 0, 1, 'Gal');
    COMMIT;`);
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  const calls: string[] = [];
  page.on('request', (request) => {
    const name = /\/rpc\/(receive_po_items\w*|match_quick_receive_items)$/.exec(request.url())?.[1];
    if (name && request.method() === 'POST') calls.push(name);
  });
  // Received on the line, receipts, and stock, for one product.
  const received = (product: string) => localSql(`SELECT concat_ws('|', trim_scale(i.quantity_received),
      (SELECT trim_scale(sum(quantity_received)) FROM public.receiving_records WHERE po_item_id = i.id),
      (SELECT trim_scale(sum(quantity_available)) FROM public.inventory WHERE product_id = i.product_id))
    FROM public.purchase_order_items i WHERE i.purchase_order_id = '${po}' AND i.product_id = '${product}';`);
  return { po, tag, calls, alpha: () => received(alpha), bravo: () => received(bravo) };
}

async function leaveUnfinished(box: Locator) {
  await box.focus();
  await box.press('End');
  await box.press('e');
  expect(await box.evaluate((input: HTMLInputElement) => input.validity.badInput)).toBe(true);
  await box.blur();
  expect(await box.evaluate((input: HTMLInputElement) => input.validity.badInput)).toBe(false);
  await expect(box).toHaveValue('');
}

test('Receive Items refuses an unfinished quantity, then receives only the corrected decimal', async ({ page }) => {
  const { po, tag, calls, alpha, bravo } = await seedOrder(page);
  await page.goto(`/purchase-orders/${po}`);
  await page.getByRole('button', { name: 'Receive Items', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const first = dialog.getByLabel(`Quantity for Alpha ${tag}`);
  const second = dialog.getByLabel(`Quantity for Bravo ${tag}`);
  await second.fill('2');
  await first.fill('3');
  await leaveUnfinished(first);
  await leaveUnfinished(first);
  await expect(dialog.getByText('Enter a complete quantity, or 0 to skip.').first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('receive-refused.png') });
  await dialog.getByRole('button', { name: /^Review/ }).click();
  await expect(page.getByText(new RegExp(`Check quantity for alpha ${tag}`, 'i')).first()).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Confirm & Receive' })).toHaveCount(0);
  expect(calls).toEqual([]);

  await first.pressSequentially('0.5');
  await dialog.getByRole('button', { name: 'Review (2 items)' }).click();
  await expect(dialog.getByRole('row', { name: new RegExp(`Alpha ${tag} 0\\.5 `) })).toBeVisible();
  await dialog.getByRole('button', { name: 'Confirm & Receive' }).click();
  await expect(dialog).toHaveCount(0);
  expect(calls).toEqual(['receive_po_items_with_excess_notice']);
  expect(alpha()).toBe('0.5|0.5|0.5');
  expect(bravo()).toBe('2|2|2');
});

test('Receive Items skips a line corrected to zero', async ({ page }) => {
  const { po, tag, alpha, bravo } = await seedOrder(page);
  await page.goto(`/purchase-orders/${po}`);
  await page.getByRole('button', { name: 'Receive Items', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(`Quantity for Bravo ${tag}`).fill('2');
  const first = dialog.getByLabel(`Quantity for Alpha ${tag}`);
  await leaveUnfinished(first);
  await first.pressSequentially('0');
  await dialog.getByRole('button', { name: 'Review (1 item)' }).click();
  await dialog.getByRole('button', { name: 'Confirm & Receive' }).click();
  await expect(dialog).toHaveCount(0);
  expect(bravo()).toBe('2|2|2');
  // Nothing received, no receipt, no stock (a missing row is left out).
  expect(alpha()).toMatch(/^0(\|0)*$/);
});

for (const start of ['', '3']) {
  test(`Quick Receive matches and receives only the corrected quantity (started ${start || 'blank'})`, async ({ page }) => {
    const { tag, calls, alpha } = await seedOrder(page);
    await page.goto('/receiving?tab=quick');
    await page.getByRole('button', { name: /^Add (First )?Product$/ }).first().click();
    await page.getByRole('button', { name: 'Select Product' }).click();
    await page.getByPlaceholder('Search by name, SKU, or vendor...').fill(`Alpha ${tag}`);
    await page.getByRole('button', { name: new RegExp(`Alpha ${tag}`) }).click();
    const box = page.getByRole('spinbutton', { name: 'Quantity received' });
    if (start) await box.fill(start);
    await leaveUnfinished(box);
    await leaveUnfinished(box);
    await expect(page.getByText('Enter a complete quantity above zero.')).toBeVisible();
    const review = page.getByRole('button', { name: /^Review & Match/ });
    await review.click();
    await expect(page.getByText(`Finish the quantity for "Alpha ${tag}" or remove the line.`).first()).toBeVisible();
    await box.pressSequentially('0');
    await review.click();
    await expect(page.getByText(`Enter a quantity greater than zero for "Alpha ${tag}".`).first()).toBeVisible();
    expect(calls).toEqual([]);

    await leaveUnfinished(box);
    await box.pressSequentially('0.5');
    await review.click();
    const confirm = page.getByRole('button', { name: /^Confirm/ });
    await expect(confirm).toBeEnabled();
    await expect(page.getByText(/0\.5/).first()).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('quick-review.png') });
    await confirm.click();
    await expect.poll(alpha).toBe('0.5|0.5|0.5');
    await expect.poll(() => calls).toEqual(['match_quick_receive_items', 'receive_po_items']);
  });
}
