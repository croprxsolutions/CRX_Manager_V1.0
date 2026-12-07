import { expect, test } from '@playwright/test';

test('a batch turned off together shows its turn-off date and reactivates together', async ({ page }) => {
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);

  const names = await page.evaluate(async () => {
    const { supabase } = await import(/* @vite-ignore */ '/src/lib/db.ts');
    const suffix = Date.now().toString(36);
    const made: string[] = [];
    for (const label of ['A', 'B']) {
      const row = await supabase.from('products')
        .insert({ product_name: `Seasonal ${label} ${suffix} (invented)`, product_form: 'liquid', inventory_unit: 'Gal' })
        .select('product_name').single();
      if (row.error || !row.data) throw new Error(row.error?.message ?? 'product seed failed');
      made.push(row.data.product_name);
    }
    return made;
  });
  const today = await page.evaluate(() => new Date().toLocaleDateString('en-US', { timeZone: 'America/Chicago' }));

  await page.goto('/products');
  // Active list: no Turned off column.
  await expect(page.getByRole('columnheader', { name: /Turned off/ })).toHaveCount(0);
  for (const name of names) await page.locator('tr').filter({ hasText: name }).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Deactivate' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Deactivate' }).click();
  await expect(page.getByText('Deactivated 2 product(s)')).toBeVisible();

  await page.getByRole('combobox', { name: 'Filter by status' }).selectOption('inactive');
  await expect(page.getByRole('columnheader', { name: /Turned off/ })).toBeVisible();
  for (const name of names) {
    await expect(page.locator('tr').filter({ hasText: name })).toContainText(today);
  }
  await page.screenshot({ path: test.info().outputPath('turned-off-column.png'), fullPage: true });

  for (const name of names) await page.locator('tr').filter({ hasText: name }).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Reactivate' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reactivate' }).click();
  await expect(page.getByText('Reactivated 2 product(s)')).toBeVisible();
  await page.getByRole('combobox', { name: 'Filter by status' }).selectOption('active');
  for (const name of names) await expect(page.locator('tr').filter({ hasText: name })).toBeVisible();
});
