import { expect, test, type Download, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

// Proof: an admin sets, rejects, clears and bulk-edits MSRP; it shows in history and the internal exports.
const name = `MSRP Proof ${Date.now()} (invented)`;

async function signIn(page: Page) {
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

const storedMsrp = (page: Page, id: string) => page.evaluate(async (productId) => {
  const { supabase } = await import(/* @vite-ignore */ '/src/lib/db.ts');
  const { data, error } = await supabase.from('products').select('msrp_cents').eq('id', productId).single();
  if (error) throw new Error(error.message);
  return data.msrp_cents as number | null;
}, id);

async function keep(download: Download) {
  const file = test.info().outputPath(download.suggestedFilename());
  await download.saveAs(file);
  return file;
}

test('MSRP edits, history, internal exports and setup workbook round trip', async ({ page }) => {
  await signIn(page);
  const id = await page.evaluate(async (productName) => {
    const { supabase } = await import(/* @vite-ignore */ '/src/lib/db.ts');
    const { data, error } = await supabase.from('products')
      .insert({ product_name: productName, product_form: 'liquid', inventory_unit: 'Gal', is_active: true })
      .select('id').single();
    if (error || !data) throw new Error(error?.message ?? 'insert failed');
    return data.id as string;
  }, name);

  // Product page: invalid is refused, a value saves and survives a reload.
  await page.goto(`/products/${id}`);
  const msrp = page.getByLabel('MSRP per Gal');
  await expect(msrp).toHaveValue('');
  await msrp.fill('12.345');
  await expect(page.getByRole('alert').filter({ hasText: 'Enter an MSRP' })).toBeVisible();
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(msrp).toBeFocused();
  expect(await storedMsrp(page, id)).toBeNull();
  await page.screenshot({ path: test.info().outputPath('1-invalid.png'), fullPage: true });

  await msrp.fill('12.50');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText('Product updated')).toBeVisible();
  await page.reload();
  await expect(msrp).toHaveValue('12.50');
  expect(await storedMsrp(page, id)).toBe(1250);
  const history = page.getByRole('list', { name: 'Product changes, newest first' });
  await expect(history.locator('p').filter({ hasText: /MSRP: .*blank.* → \$12\.50/ })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('2-saved.png'), fullPage: true });

  // Internal CSV and PDF carry the MSRP column.
  await page.goto('/products');
  await page.getByPlaceholder('Search products...').filter({ visible: true }).fill(name);
  await expect(page.getByText(name).filter({ visible: true }).first()).toBeVisible();
  const internal = page.getByRole('button', { name: 'Internal (cost + margin)' });
  await page.getByRole('button', { name: /^Download/ }).first().click();
  let started = page.waitForEvent('download');
  await internal.nth(1).click();
  const csv = readFileSync(await keep(await started), 'utf8').split('\n');
  expect(csv[0]).toContain('MSRP');
  expect(csv.find((line) => line.includes(name))).toContain('$12.50');
  await page.getByRole('button', { name: /^Download/ }).first().click();
  started = page.waitForEvent('download');
  await internal.nth(0).click();
  const pdfFile = await keep(await started);
  const pdf = await getDocument({ data: new Uint8Array(readFileSync(pdfFile)) }).promise;
  const text = (await (await pdf.getPage(1)).getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join(' ');
  expect(text).toContain('MSRP');
  expect(text).toContain('$12.50');

  // Pricing workbook: read-only MSRP column.
  started = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Pricing .xlsx' }).click();
  const pricing = new ExcelJS.Workbook();
  await pricing.xlsx.readFile(await keep(await started));
  const sheet = pricing.worksheets[0];
  const headers = (sheet.getRow(1).values as unknown[]).map(String);
  const msrpCol = headers.indexOf('msrp (read-only)');
  expect(msrpCol).toBeGreaterThan(0);
  let pricingValue = '';
  sheet.eachRow((row) => { if (String(row.values).includes(name)) pricingValue = String(row.getCell(msrpCol).value); });
  expect(pricingValue).toBe('$12.50');

  // Setup workbook round trip: change only MSRP to 15.
  await page.getByRole('button', { name: 'Setup Workbook' }).click();
  started = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download setup workbook' }).click();
  const setupFile = await keep(await started);
  const setup = new ExcelJS.Workbook();
  await setup.xlsx.readFile(setupFile);
  const setupSheet = setup.getWorksheet('Setup')!;
  const setupHeaders = (setupSheet.getRow(1).values as unknown[]).map(String);
  const setupMsrpCol = setupHeaders.indexOf('msrp');
  expect(setupMsrpCol).toBeGreaterThan(0);
  setupSheet.eachRow((row) => {
    if (String(row.values).includes(name)) {
      expect(String(row.getCell(setupMsrpCol).value)).toBe('12.50');
      row.getCell(setupMsrpCol).value = '15';
    }
  });
  const edited = test.info().outputPath('setup-edited.xlsx');
  await setup.xlsx.writeFile(edited);
  await page.getByLabel('Setup workbook file').setInputFiles(edited);
  const preview = page.getByRole('region', { name: 'Setup tab preview' });
  await expect(preview.getByRole('cell', { name: 'MSRP', exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('3-setup-preview.png'), fullPage: true });
  await preview.getByRole('button', { name: /Confirm Setup tab/ }).click();
  await expect.poll(() => storedMsrp(page, id)).toBe(1500);

  // Clearing on the product page stores blank.
  await page.goto(`/products/${id}`);
  await expect(msrp).toHaveValue('15.00');
  await msrp.fill('');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText('Product updated')).toBeVisible();
  expect(await storedMsrp(page, id)).toBeNull();
  await page.reload();
  await expect(msrp).toHaveValue('');
  await page.screenshot({ path: test.info().outputPath('4-cleared.png'), fullPage: true });

  // Another admin's MSRP change after this page loaded is not overwritten.
  await page.evaluate(async (productId) => {
    const { supabase } = await import(/* @vite-ignore */ '/src/lib/db.ts');
    const { error } = await supabase.from('products').update({ msrp_cents: 999 }).eq('id', productId);
    if (error) throw new Error(error.message);
  }, id);
  await msrp.fill('20');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText(/changed after this page loaded/)).toBeVisible();
  expect(await storedMsrp(page, id)).toBe(999);
  await page.screenshot({ path: test.info().outputPath('5-stale-refused.png'), fullPage: true });
});
