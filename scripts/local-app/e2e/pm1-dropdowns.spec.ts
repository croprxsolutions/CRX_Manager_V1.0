import { expect, test, type Locator, type Page } from '@playwright/test';

// WP-PM-1 proof: the shared dropdown, on the two pages that use it. Invented data only.
const run = Date.now();
const categories = ['Adjuvant', 'Biological', 'Foliar Fertilizer', 'Herbicide', 'Insecticide', 'Liquid Fertilizer', 'Seed', 'Seed Treatment'];
const vendors = Array.from({ length: 8 }, (_, i) => `Vendor ${i + 1} ${run}`);
const makers = Array.from({ length: 8 }, (_, i) => `Maker ${i + 1} ${run}`);
let batch = 0;
// Burndown (preplant) arrived with 20261229120000_product_crop_use_pairs.sql.
const timings = ['Burndown (preplant)', 'Post-Emergence', 'Post-Emerge Corn', 'Post-Emerge Soybeans', 'Pre-Emerge', 'Pre-Emerge Corn', 'Pre-Emerge Soybean', 'Volunteer Corn', 'Range/Pasture/Turf'];

async function signIn(page: Page) {
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

// The app's own signed-in client, so the rows go through the same permissions as a user.
async function addProducts(page: Page) {
  batch += 1;
  const rows = categories.map((category, i) => ({
    product_name: `Dropdown ${category} ${run} ${batch}`,
    product_form: 'liquid', inventory_unit: 'Gal',
    category,
    vendor: vendors[i],
    manufacturer: makers[i],
    use_timing: category === 'Herbicide' ? 'Pre-Emerge Corn' : null,
  }));
  const id: string = await page.evaluate(async (products) => {
    const path = '/src/lib/db.ts';
    const { supabase } = await import(/* @vite-ignore */ path);
    const { data, error } = await supabase.from('products').insert(products).select('id, category');
    if (error) throw new Error(error.message);
    return data.find((row: { category: string }) => row.category === 'Herbicide').id;
  }, rows);
  return id;
}

const box = (page: Page, label: string) => page.getByRole('combobox', { name: label, exact: true });
const optionTexts = (page: Page) => page.getByRole('listbox').getByRole('option').allInnerTexts();

async function expectFullList(page: Page, input: Locator, saved: string, expected: string[]) {
  await input.click();
  await expect.poll(async () => (await optionTexts(page)).map((text) => text.trim()))
    .toEqual(expect.arrayContaining(expected));
  await expect(page.getByRole('listbox').getByRole('option', { selected: true })).toHaveText(saved);
}

test('product page dropdowns show the full list, mark the saved choice, and save', async ({ page }) => {
  await signIn(page);
  const id = await addProducts(page);
  await page.goto(`/products/${id}`);
  await expect(page.getByLabel(/product name/i)).toHaveValue(`Dropdown Herbicide ${run} ${batch}`);

  const category = box(page, 'Category');
  await expect(category).toHaveValue('Herbicide');
  await expect.poll(() => category.locator('option').allTextContents())
    .toEqual(expect.arrayContaining(categories));

  // A saved product's vendor is locked (WP-PM-15b): the long list is proved on Manufacturer instead.
  await expect(box(page, 'Vendor')).toBeDisabled();
  await expect(box(page, 'Vendor')).toHaveValue(vendors[3]);
  await expectFullList(page, box(page, 'Manufacturer'), makers[3], makers);
  await page.keyboard.press('Tab');

  // Every Herbicide timing is selectable without losing the other selected timings.
  const timing = page.getByRole('group', { name: 'Use Timing' });
  await expect(timing.getByRole('checkbox')).toHaveCount(timings.length);
  await expect(timing.getByRole('checkbox', { name: 'Pre-Emerge Corn' })).toBeChecked();
  for (const option of timings) {
    const checkbox = timing.getByRole('checkbox', { name: option, exact: true });
    await checkbox.check();
    await expect(checkbox).toBeChecked();
  }

  // Typing narrows, Escape cancels the typing, and typed text stays free text.
  const maker = box(page, 'Manufacturer');
  await maker.click();
  await maker.fill(makers[0]);
  await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(maker).toHaveValue(makers[3]);
  await maker.fill(`Typed Maker ${run}`);
  await page.keyboard.press('Tab');
  await expect(maker).toHaveValue(`Typed Maker ${run}`);

  // Keyboard: down to the last option, then Enter.
  await maker.click();
  await page.keyboard.press('ArrowUp');
  const last = await page.getByRole('listbox').getByRole('option').last().innerText();
  const optionCount = await page.getByRole('listbox').getByRole('option').count();
  for (let i = 0; i < optionCount && (await maker.getAttribute('aria-activedescendant')) !== await page.getByRole('listbox').getByRole('option').last().getAttribute('id'); i += 1) {
    await page.keyboard.press('ArrowDown');
  }
  await expect(page.getByRole('listbox').getByRole('option').last()).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(maker).toHaveValue(last.trim());
  await expect(page.getByRole('listbox')).toHaveCount(0);

  await page.screenshot({ path: test.info().outputPath('pm1-product-page.png') });
});

test('the list scrolls by wheel and hovering does not move it', async ({ page }) => {
  await signIn(page);
  const id = await addProducts(page);
  await page.goto(`/products/${id}`);
  const maker = box(page, 'Manufacturer');
  await maker.click();
  const list = page.getByRole('listbox');
  const scrollTop = () => list.evaluate((el) => el.scrollTop);
  await list.evaluate((el) => { el.scrollTop = 0; });

  await page.getByRole('listbox').getByRole('option').nth(1).hover();
  await page.mouse.wheel(0, 120);
  await expect.poll(scrollTop).toBeGreaterThan(0);
  const afterWheel = await scrollTop();

  await page.mouse.move(0, 0);
  const point = await list.evaluate((el) => {
    const listRect = el.getBoundingClientRect();
    const option = Array.from(el.querySelectorAll('[role="option"]')).find((item) => {
      const rect = item.getBoundingClientRect();
      return rect.top >= listRect.top && rect.bottom <= listRect.bottom;
    });
    if (!option) throw new Error('No fully visible option to hover');
    const rect = option.getBoundingClientRect();
    return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
  });
  await page.mouse.move(point.x, point.y);
  expect(await scrollTop()).toBe(afterWheel);
  await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const last = (await page.getByRole('listbox').getByRole('option').last().innerText()).trim();
  await page.getByRole('listbox').getByRole('option').last().click();
  await expect(maker).toHaveValue(last);
  await expect(page.getByRole('listbox')).toHaveCount(0);
});

test('a save after a pick survives a reload', async ({ page }) => {
  await signIn(page);
  const id = await addProducts(page);
  await page.goto(`/products/${id}`);
  const timing = page.getByRole('group', { name: 'Use Timing' });
  await timing.getByRole('checkbox', { name: 'Volunteer Corn' }).check();
  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect(page.getByText(/product (saved|updated)/i).first()).toBeVisible();
  await page.reload();
  await expect(page.getByRole('group', { name: 'Use Timing' }).getByRole('checkbox', { name: 'Volunteer Corn' })).toBeChecked();
});

// No pop-up hosts this dropdown since Brand vs Generic became read-only (#1622); Escape staying inside
// the list is covered by 'stops Escape from reaching the document only while the list is open' in
// src/components/ui/Combobox.test.tsx.
