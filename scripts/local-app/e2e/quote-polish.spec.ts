import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// PR 9: category filter and "Show more" in the product picker, and the notes printed above and below a section.
const run = randomUUID().slice(0, 8);
const customerId = randomUUID();
const farm = `Polish Farm ${run}`;
const fertilizers = Array.from({ length: 55 }, (_, i) => ({ id: randomUUID(), name: `Polish ${run} Fert ${String(i + 1).padStart(2, '0')}`, category: i % 2 ? 'Liquid Fertilizer' : 'Foliar Fertilizer' }));
const herbicide = { id: randomUUID(), name: `Polish ${run} Herb`, category: 'Herbicide' };
const all = [...fertilizers, herbicide];
const maker = `Maker ${run}`;

function seed() {
  localSql(`BEGIN;
    INSERT INTO public.customers (id, farm_name, contact_name, assigned_tier, default_commission_split)
      VALUES ('${customerId}', '${farm}', 'Invented Contact', 1, '{"splits":[]}');
    INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, unit_size, rate_per_acre, rate_unit, quoting_notes, is_active)
      VALUES ${all.map((p) => `('${p.id}', '${p.name}', '${p.category}', 'liquid', 'Gal', 'Gal', 1, 'Gal', 'Default grower note', true)`).join(', ')};
    SET LOCAL session_replication_role = replica;
    UPDATE public.products SET tier1_price = 7.25, tier2_price = 6.55, manufacturer = '${maker}', current_cost = 2.25 WHERE id IN (${all.map((p) => `'${p.id}'`).join(', ')});
    SET LOCAL session_replication_role = origin;
    COMMIT;`);
}

async function signIn(page: Page) {
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

const sectionNotes = (quoteId: string) => localSql(`SELECT coalesce(section_notes, '<null>') FROM public.quote_sections WHERE quote_id = '${quoteId}'`);
const headerNotes = (quoteId: string) => localSql(`SELECT coalesce(section_header_notes, '<null>') FROM public.quote_sections WHERE quote_id = '${quoteId}'`);

test.beforeAll(seed);
test.beforeEach(async ({ page }) => signIn(page));

test('crop programs keep the selected manufacturer, search, extra rows and scroll after a pick', async ({ page }) => {
  await page.goto('/crop-programs');
  await page.getByRole('button', { name: /New Program|Create First Program/ }).first().click();
  await page.getByRole('button', { name: 'Add products' }).click();
  const dialog = page.getByRole('dialog', { name: 'Select Product' });
  await dialog.getByRole('button', { name: /manufacturer/i }).click();
  await page.getByRole('option', { name: maker, exact: true }).click();
  const search = dialog.getByLabel('Search products');
  await search.fill('Polish');
  await dialog.getByRole('button', { name: 'Show 50 more (6 left)' }).click();
  const row = dialog.getByRole('button', { name: new RegExp(herbicide.name) });
  await expect(row).toContainText('Tier 2 $6.55');
  await row.scrollIntoViewIfNeeded();
  const position = () => row.evaluate((el) => el.parentElement!.scrollTop);
  const before = await position();
  expect(before).toBeGreaterThan(0);
  await row.click();
  await expect(search).toHaveValue('Polish');
  await expect(row).toBeInViewport();
  expect(await position()).toBe(before);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByLabel(/^Rate for /)).toHaveCount(1);
});

test('picker filters by category and shows 50 at a time; section notes above and below the products', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('/quotes/new');
  await page.getByRole('combobox', { name: 'Customer', exact: true }).fill(farm);
  await page.getByRole('option', { name: new RegExp(`^${farm}`) }).click();
  await page.getByRole('button', { name: 'Add one', exact: true }).click();
  await page.getByRole('button', { name: 'Select product', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Select Product' });
  await dialog.getByPlaceholder(/search by name, SKU, category, or vendor/i).fill(`Polish ${run}`);
  const rows = dialog.getByRole('button', { name: new RegExp(`^Polish ${run}`) });
  await expect(rows).toHaveCount(50);
  await dialog.getByRole('button', { name: 'Show 50 more (6 left)' }).click();
  await expect(rows).toHaveCount(56);
  const toggle = (name: string) => dialog.getByRole('group', { name: 'Product category' }).getByRole('button', { name, exact: true });
  await toggle('Foliar Fertilizer').click();
  await expect(rows).toHaveCount(28);
  await toggle('Liquid Fertilizer').click();
  await expect(rows).toHaveCount(27);
  await toggle('Herbicide').click();
  await expect(toggle('Herbicide')).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveCount(1);
  await toggle('Fertilizer').click();
  await expect(rows).toHaveCount(50);
  await test.info().attach('picker-fertilizer', { body: await page.screenshot(), contentType: 'image/png' });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth), `picker overflow at ${width}px`).toBeLessThanOrEqual(0);
    if (width === 390) await test.info().attach('picker-390px', { body: await page.screenshot(), contentType: 'image/png' });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await toggle('Herbicide').click();
  await expect(rows.first()).toContainText(maker);
  await expect(rows.first()).toContainText('Tier 2 $6.55');
  await rows.first().click();
  await expect(dialog).toBeHidden();

  // The picked product's default note shows; E9's blank-note behavior is proven in QuoteBuilder.test.tsx.
  await expect(page.getByText('Note: Default grower note')).toBeVisible();
  await page.getByLabel('Acres', { exact: true }).fill('80');
  const saved = page.waitForResponse((r) => r.url().endsWith('/rpc/save_quote'));
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}$/i);
  const quoteId = page.url().split('/').at(-1)!;

  // Creating the saved quote reloads the editor, but the rep is still on the same quote.
  await page.getByRole('button', { name: new RegExp(`^Polish ${run}`) }).click();
  await expect(dialog.getByRole('textbox', { name: 'Search products' })).toHaveValue(`Polish ${run}`);
  await expect(toggle('Herbicide')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // B5: a note printed below the section (older quotes, rollover, templates) gets a box.
  localSql(`UPDATE public.quote_sections SET section_notes = 'Old rollover note' WHERE quote_id = '${quoteId}'`);
  await page.reload();
  const below = page.getByRole('textbox', { name: 'Note printed below this section' });
  await expect(below).toHaveValue('Old rollover note');
  await below.fill('');
  await expect(below).toBeVisible();
  await below.fill('Edited below note');
  await test.info().attach('below-section-note', { body: await page.screenshot(), contentType: 'image/png' });
  let resave = page.waitForResponse((r) => r.url().endsWith('/rpc/save_quote'));
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  expect((await resave).ok()).toBe(true);
  await expect.poll(() => sectionNotes(quoteId)).toBe('Edited below note');

  await page.getByRole('button', { name: 'Remove the note printed below this section' }).click();
  await expect(below).toHaveCount(0);
  resave = page.waitForResponse((r) => r.url().endsWith('/rpc/save_quote'));
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  expect((await resave).ok()).toBe(true);
  await expect.poll(() => sectionNotes(quoteId)).toBe('<null>');

  // Mason 2026-12-12: add a note above and a note below the products; each box sits where it prints.
  await page.getByRole('button', { name: 'Add note above products', exact: true }).click();
  const above = page.getByRole('textbox', { name: 'Note printed above this section' });
  await expect(above).toBeFocused();
  await above.fill('Apply before 10am');
  await page.getByRole('button', { name: 'Add note below products', exact: true }).click();
  await below.fill('Keep from freezing');
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator(width === 390 ? 'article[id^="quote-line-"]' : 'tr[id^="quote-line-"]')).toBeVisible();
    const [aboveBox, acresBox, belowBox] = await Promise.all([above, page.getByLabel('Acres', { exact: true }), below].map((l) => l.boundingBox()));
    expect(aboveBox!.y, `above note over the products at ${width}px`).toBeLessThan(acresBox!.y);
    expect(belowBox!.y, `below note under the products at ${width}px`).toBeGreaterThan(acresBox!.y);
    await above.scrollIntoViewIfNeeded();
    await test.info().attach(`section-notes-${width}px`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  resave = page.waitForResponse((r) => r.url().endsWith('/rpc/save_quote'));
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  expect((await resave).ok()).toBe(true);
  await expect.poll(() => headerNotes(quoteId)).toBe('Apply before 10am');
  await expect.poll(() => sectionNotes(quoteId)).toBe('Keep from freezing');

  // Clear keeps the box open; Remove closes it. Both save as no note and stay gone after a reload.
  await page.getByRole('button', { name: 'Clear the note printed above this section' }).click();
  await expect(above).toHaveValue('');
  await expect(above).toBeVisible();
  await page.getByRole('button', { name: 'Remove the note printed below this section' }).click();
  await expect(below).toHaveCount(0);
  resave = page.waitForResponse((r) => r.url().endsWith('/rpc/save_quote'));
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  expect((await resave).ok()).toBe(true);
  await expect.poll(() => headerNotes(quoteId)).toBe('<null>');
  await expect.poll(() => sectionNotes(quoteId)).toBe('<null>');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Add note above products', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add note below products', exact: true })).toBeVisible();
  await expect(above).toHaveCount(0);
  await expect(below).toHaveCount(0);

  await page.getByRole('button', { name: 'Preview & send', exact: true }).click();
  const preview = page.getByRole('dialog').filter({ hasText: 'Columns on the PDF' });
  const column = preview.getByRole('button', { name: 'Manufacturer', exact: true });
  await expect(column).toHaveAttribute('aria-pressed', 'false');
  await column.click();
  await expect(column).toHaveAttribute('aria-pressed', 'true');
  await expect(preview.getByRole('img', { name: /Quote .*page 1 of/ })).toBeVisible();
  const [file] = await Promise.all([page.waitForEvent('download'), preview.getByRole('button', { name: 'Download', exact: true }).click()]);
  const bytes = readFileSync((await file.path())!);
  await test.info().attach('manufacturer.pdf', { body: bytes, contentType: 'application/pdf' });
  const task = getDocument({ data: new Uint8Array(bytes) });
  try {
    const pdf = await task.promise;
    const items = (await (await pdf.getPage(1)).getTextContent()).items;
    const text = items.map((item) => 'str' in item ? item.str : '').join(' ');
    expect(text).toContain(maker);
    expect(text).not.toContain('$6.55');
  } finally {
    await task.destroy();
  }
  await preview.getByRole('button', { name: 'Mark as presented', exact: true }).click();
  await page.getByRole('alertdialog', { name: /just quoting/ }).getByRole('button', { name: 'Mark as presented' }).click();
  await expect(page.getByText('Presented', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Presented', { exact: true })).toBeVisible();
  await expect(page.getByText('Booked', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/This quote is booked/i)).toHaveCount(0);
  const number = localSql(`SELECT quote_number FROM public.quotes WHERE id = '${quoteId}'`);
  const paths = ['/quotes', `/customers/${customerId}`];
  const row = page.locator('tr').filter({ hasText: number });
  for (const path of paths) {
    await page.goto(path);
    await expect(row).toContainText('Presented');
  }
  await page.goto(`/quotes/${quoteId}`);
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Cancel quote' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel quote' }).click();
  await expect(page.getByText('Cancelled', { exact: true }).first()).toBeVisible();
  for (const path of paths) {
    await page.goto(path);
    await expect(page.getByRole('button', { name: /Show cancelled/ })).toBeVisible();
    const cancelled = page.getByText(number, { exact: true });
    await expect(cancelled).toHaveCount(0);
    await page.getByRole('button', { name: /Show cancelled/ }).click();
    await expect(cancelled).toBeVisible();
    await page.getByRole('button', { name: /Hide cancelled/ }).click();
    await expect(cancelled).toHaveCount(0);
  }
});
