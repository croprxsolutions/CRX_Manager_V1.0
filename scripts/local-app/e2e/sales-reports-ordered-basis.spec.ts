import { readFileSync } from 'node:fs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, test, type Download, type Page } from '@playwright/test';
import { deleteLocalProducts, localSql } from './local-db';

// Sales Reports counts what was ordered, never ties a line to one invoice and never adds units together;
// Chemical History, Purchases shows cents. Invented data only, read through the real report functions.
const id = (n: number) => `5a1e5000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SPRAY = { id: id(1), name: 'Basis Spray (invented)' };
const DRY = { id: id(2), name: 'Basis Dry (invented)' };
const PARTS = { id: id(11), name: 'Basis Parts Farm (invented)' };
const PAYER_60 = { id: id(12), name: 'Basis Payer Sixty (invented)' };
const PAYER_40 = { id: id(13), name: 'Basis Payer Forty (invented)' };
const MIXED = { id: id(14), name: 'Basis Mixed Farm (invented)' };
const farms = [PARTS, PAYER_60, PAYER_40, MIXED];
const list = (values: string[]) => values.map((v) => `'${v}'`).join(',');

// Invented posted rows are written with triggers off, like walkthrough-payment-fixtures.sql.
const asFixture = (sql: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`);
const remove = () => asFixture(`
  DELETE FROM public.receiving_records WHERE purchase_order_id IN ('${id(51)}', '${id(53)}');
  DELETE FROM public.invoice_items WHERE invoice_id IN ('${id(41)}', '${id(42)}');
  DELETE FROM public.invoices WHERE id IN ('${id(41)}', '${id(42)}');
  DELETE FROM public.order_item_shares WHERE order_item_id = '${id(32)}';
  DELETE FROM public.order_items WHERE order_id IN (${list([21, 22, 23].map(id))});
  DELETE FROM public.orders WHERE id IN (${list([21, 22, 23].map(id))});
  DELETE FROM public.purchase_order_items WHERE purchase_order_id IN ('${id(51)}', '${id(53)}');
  DELETE FROM public.purchase_orders WHERE id IN ('${id(51)}', '${id(53)}');
  DELETE FROM public.customers WHERE id IN (${list(farms.map((f) => f.id))});`);
const removeProducts = () => {
  if (localSql(`SELECT count(*) FROM public.products WHERE id IN ('${SPRAY.id}', '${DRY.id}');`) !== '0') deleteLocalProducts([SPRAY.id, DRY.id]);
};

/** One posted bill for part of the 80 gal order. */
const bill = (invoice: number, item: number, number: string, gallons: number, cents: number, minute: number) => asFixture(`
  INSERT INTO public.invoices (id, invoice_number, customer_id, order_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_at, created_by, posted_by, posted_at)
    SELECT '${id(invoice)}', '${number}', '${PARTS.id}', '${id(21)}', 'chemical_sale', 'posted', CURRENT_DATE, CURRENT_DATE + 30, ${cents}, now() + interval '${minute} minutes', p.id, p.id, now()
      FROM public.profiles p WHERE p.role = 'admin' ORDER BY p.created_at LIMIT 1;
  INSERT INTO public.invoice_items (id, invoice_id, order_item_id, product_id, description, quantity, unit_price_cents, extended_cents, unit_size)
    VALUES ('${id(item)}', '${id(invoice)}', '${id(31)}', '${SPRAY.id}', '${SPRAY.name}', ${gallons}, 819, ${cents}, 'gal');`);

async function signIn(page: Page) {
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

async function saved(page: Page, button: 'CSV' | 'PDF' | 'Export CSV') {
  const waiting = page.waitForEvent('download');
  await page.getByRole('button', { name: button, exact: true }).click();
  const download: Download = await waiting;
  const path = test.info().outputPath(download.suggestedFilename());
  await download.saveAs(path);
  if (button !== 'PDF') return readFileSync(path, 'utf8');
  const loading = getDocument({ data: new Uint8Array(readFileSync(path)) });
  const pdf = await loading.promise;
  const pages = await Promise.all(Array.from({ length: pdf.numPages }, async (_, i) => (await (await pdf.getPage(i + 1)).getTextContent())
    .items.map((item) => ('str' in item ? item.str : '')).join(' ')));
  await loading.destroy();
  return pages.join(' ').replace(/\s+/g, ' ');
}

const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
const units = (page: Page) => page.getByText('Units Ordered', { exact: true }).first().locator('..');

test.beforeAll(() => {
  remove();
  removeProducts();
  asFixture(`
    INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, container_unit, container_type, container_size, unit_size, is_active)
      VALUES ('${SPRAY.id}', '${SPRAY.name}', 'Herbicide', 'liquid', 'Gal', 'Gal', 'Jug', 1, 'gal', true),
             ('${DRY.id}', '${DRY.name}', 'Herbicide', 'dry', 'Lb', 'Lb', 'Bag', 1, 'lb', true);
    INSERT INTO public.customers (id, farm_name, is_active) VALUES ${farms.map((f) => `('${f.id}', '${f.name}', true)`).join(',')};
    INSERT INTO public.orders (id, order_number, customer_id, total_price, season)
      VALUES ('${id(21)}', 'BASIS-80', '${PARTS.id}', 655.20, 2027), ('${id(22)}', 'BASIS-SHARED', '${PAYER_60.id}', 163.80, 2027),
             ('${id(23)}', 'BASIS-MIXED', '${MIXED.id}', 820.72, 2027);
    INSERT INTO public.order_items (id, order_id, product_id, product_name, price_per_unit, cost_per_unit, total_units_needed, unit_size, total_price)
      VALUES ('${id(31)}', '${id(21)}', '${SPRAY.id}', '${SPRAY.name}', 8.19, 7.20, 80, 'gal', 655.20),
             ('${id(32)}', '${id(22)}', '${SPRAY.id}', '${SPRAY.name}', 8.19, 7.20, 20, 'gal', 163.80),
             ('${id(33)}', '${id(23)}', '${SPRAY.id}', '${SPRAY.name}', 8.19, 7.20, 88, 'gal', 720.72),
             ('${id(34)}', '${id(23)}', '${DRY.id}', '${DRY.name}', 2, 1, 50, 'lb', 100);
    INSERT INTO public.order_item_shares (order_item_id, customer_id, split_percentage) VALUES ('${id(32)}', '${PAYER_40.id}', 40);
    INSERT INTO public.purchase_orders (id, po_number, vendor, created_by, submitted_date)
      SELECT v.id::uuid, v.po, 'Basis Vendor (invented)', p.id, v.submitted::date
        FROM (VALUES ('${id(51)}', 'BASIS-PO', '2026-12-15'), ('${id(53)}', 'BASIS-PO-2', '2026-12-18')) AS v(id, po, submitted)
        CROSS JOIN (SELECT id FROM public.profiles WHERE role = 'admin' ORDER BY created_at LIMIT 1) AS p;
    INSERT INTO public.purchase_order_items (id, purchase_order_id, product_id, product_name, quantity_ordered, quantity_received, unit_cost, unit_size)
      VALUES ('${id(52)}', '${id(51)}', '${SPRAY.id}', '${SPRAY.name}', 25, 25, 7.20, 'gal'),
             ('${id(54)}', '${id(53)}', '${SPRAY.id}', '${SPRAY.name}', 10, 10, 7.20, 'gal'),
             ('${id(55)}', '${id(51)}', '${SPRAY.id}', '${SPRAY.name}', 5, 5, 7.50, 'gal');
    INSERT INTO public.receiving_records (purchase_order_id, po_item_id, product_id, quantity_received, received_by, received_at, condition)
      SELECT v.po::uuid, v.item::uuid, '${SPRAY.id}', v.qty, p.id, v.at::timestamptz, 'good'
        FROM (VALUES ('${id(51)}', '${id(52)}', 25, '2027-01-05 12:00-06'), ('${id(53)}', '${id(54)}', 10, '2026-12-20 12:00-06'), ('${id(51)}', '${id(55)}', 5, '2027-01-12 12:00-06')) AS v(po, item, qty, at)
        CROSS JOIN (SELECT id FROM public.profiles WHERE role = 'admin' ORDER BY created_at LIMIT 1) AS p;`);
  bill(41, 61, 'BASIS-INV-60', 60, 49140, 1);
});
test.afterAll(() => { remove(); removeProducts(); });

test('a part-delivered order, then a fully delivered one, shows its order and never one bill for all 80 gal', async ({ page }) => {
  await signIn(page);
  for (const stage of ['60 billed', 'then 20 billed'] as const) {
    if (stage === 'then 20 billed') bill(42, 62, 'BASIS-INV-20', 20, 16380, 2);
    await page.goto('/sales-reports');
    await page.getByPlaceholder('Search sales...').fill('BASIS-80');
    const row = page.getByRole('row').filter({ hasText: 'BASIS-80' });
    await expect(row).toContainText('$655.20');
    await expect(page.getByText(/whether or not it has been delivered or billed/)).toBeVisible();
    await expect(page.getByRole('columnheader', { name: /Invoice/ })).toHaveCount(0);
    const csv = await saved(page, 'CSV');
    const pdf = await saved(page, 'PDF');
    for (const text of [await page.locator('main').innerText(), csv, pdf]) {
      expect(text).toContain('BASIS-80');
      expect(text).not.toContain('BASIS-INV');
    }
    expect(pdf).toContain('Ordered amounts: the full quantity and price on each order');
    await shot(page, `detail-${stage.replaceAll(' ', '-')}`);
  }
  // The link opens the billed report, which has each bill's own amount.
  await page.getByRole('link', { name: 'Chemical History' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'BASIS-INV-60' })).toContainText('$491.40');
  await expect(page.getByRole('row').filter({ hasText: 'BASIS-INV-20' })).toContainText('$163.80');
  await shot(page, 'chemical-history-billed');
});

test('a 60/40 sale of 20 gal is 12 and 8, and Customer View shows a payer only theirs, without cost', async ({ page }) => {
  await signIn(page);
  await page.goto('/sales-reports');
  await page.getByPlaceholder('Search sales...').fill('BASIS-SHARED');
  await expect(page.getByRole('row').filter({ hasText: PAYER_60.name })).toContainText('12gal');
  await expect(page.getByRole('row').filter({ hasText: PAYER_40.name })).toContainText('8gal');
  await expect(units(page)).toContainText('20 gal');

  await page.getByRole('button', { name: 'Customer View' }).click();
  await page.getByLabel('Customer', { exact: true }).fill(PAYER_40.name);
  await page.getByRole('button', { name: PAYER_40.name }).click();
  await expect(units(page)).toContainText('8 gal');
  await expect(page.getByRole('link', { name: 'Chemical History' })).toHaveCount(0);
  const outputs = [await page.getByRole('table').innerText(), await saved(page, 'CSV'), await saved(page, 'PDF')];
  for (const text of outputs) {
    expect(text).toContain('BASIS-SHARED');
    expect(text).not.toMatch(/Cost|Profit|Margin|Invoice #/);
  }
  await shot(page, 'customer-view-payer');
});

test('88 gal and 50 lb stay apart on the customer, month and rep tabs and in downloads', async ({ page }) => {
  await signIn(page);
  await page.goto('/sales-reports?tab=by_customer');
  const row = page.getByRole('row').filter({ hasText: MIXED.name });
  await expect(row).toContainText('88 gal · 50 lb');
  await expect(row).toContainText('$820.72');
  await page.getByPlaceholder('Search...', { exact: true }).fill(MIXED.name);
  await expect(units(page)).toContainText('88 gal · 50 lb');
  const csv = await saved(page, 'CSV');
  const pdf = await saved(page, 'PDF');
  expect(csv).toContain('"88 gal; 50 lb"');
  expect(pdf).toContain('88 gal · 50 lb');
  for (const text of [csv, pdf]) expect(text).not.toContain('138');
  await shot(page, 'by-customer-mixed');
  for (const tab of ['By Product', 'By Month', 'By Sales Rep']) {
    await page.getByRole('button', { name: tab, exact: true }).click();
    await expect(units(page)).toContainText(/gal · .*lb/);
    await expect(page.locator('main')).not.toContainText('Unavailable');
  }
});

test('Purchases shows 25 gal at $7.20 for $180.00, by submitted date, with a sortable received date', async ({ page }) => {
  await signIn(page);
  await page.goto('/reports?report=chemical_history');
  await page.getByRole('button', { name: 'Purchases', exact: true }).click();
  const product = page.getByPlaceholder(/product/i).first();
  await product.fill('Basis Spray');
  await page.getByText(SPRAY.name).first().click();
  await page.getByLabel('Start Date').fill('2026-12-01');
  await page.getByLabel('End Date').fill('2027-01-31');
  const rows = page.getByRole('row').filter({ hasText: 'BASIS-PO' });
  const row = rows.filter({ hasText: '25 gal' });
  await expect(row).toContainText('12/15/2026');
  await expect(row).toContainText('1/5/2027');
  await expect(row).not.toContainText('1/12/2027');
  // A second line of the same product on the same order keeps its own date.
  await expect(rows.filter({ hasText: '5 gal' }).filter({ hasText: '$7.50' })).toContainText('1/12/2027');
  await expect(row).toContainText('$7.20');
  await expect(row).toContainText('$180.00');
  expect(await saved(page, 'Export CSV')).toContain('"$7.20","$180.00"');
  await page.getByRole('button', { name: /^Sort by Received/ }).click();
  await expect(rows.first()).toContainText('12/20/2026');
  await page.getByRole('button', { name: /^Sort by Received/ }).click();
  await expect(rows.first()).toContainText('1/12/2027');
  await shot(page, 'purchases');
});
