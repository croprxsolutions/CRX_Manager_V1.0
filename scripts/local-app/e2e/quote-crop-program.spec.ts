import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { localSql } from './local-db';

const run = randomUUID().slice(0, 8);
const customerId = randomUUID();
const farm = `Program Proof Farm ${run}`;
const programName = `Corn program ${run}`;
const missingProgramName = `Unlinked program ${run}`;
const products = [
  { id: randomUUID(), name: `Liquid Proof ${run}`, form: 'liquid', stock: 'Gal', unit: 'fl oz', rate: 32, pass: 'Pre-emerge' },
  { id: randomUUID(), name: `Dry Proof ${run}`, form: 'dry', stock: 'Lb', unit: 'Dry oz', rate: 4, pass: 'Pre-emerge' },
  { id: randomUUID(), name: `Seed Proof ${run}`, form: 'seed', stock: 'Unit', unit: 'Unit', rate: 0.25, pass: 'Planting' },
];
const staffNote = 'Internal setup reminder';
const growerNote = 'Grower note for proof';
const missingNames = ['Unlinked A', 'Unlinked B', 'Unlinked C', 'Unlinked D', 'Unlinked E'];
const missingRows = missingNames.map((name, index) => ({
  product_id: randomUUID(), product_name: name, rate: 4,
  rate_unit: index === 4 ? 'Dry oz' : 'oz', section_name: 'Unlinked pass',
}));

function sqlText(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

function seed() {
  const rows = products.map((product) => ({
    product_id: product.id, product_name: product.name,
    rate_unit: product.unit, rate: product.rate, section_name: product.pass, notes: staffNote,
  }));
  const template = { crop_type: 'Corn', season: '2027', is_active: true };
  const setting = JSON.stringify([
    { ...template, id: randomUUID(), name: programName, items: [missingRows[0], ...rows] },
    { ...template, id: randomUUID(), name: missingProgramName, items: missingRows },
  ]);
  localSql(`BEGIN;
    INSERT INTO public.unit_conversions (unit, factor_oz, unit_type)
      VALUES ('Dry oz', 1, 'dry') ON CONFLICT (unit) DO NOTHING;
    INSERT INTO public.customers (id, farm_name, contact_name, assigned_tier, default_commission_split)
      VALUES ('${customerId}', '${farm}', 'Invented Contact', 1, '{"splits":[]}');
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size,
      rate_per_acre, rate_unit, quoting_notes, is_active)
      VALUES ${products.map((p) => `('${p.id}', '${p.name}', '${p.form}', '${p.stock}', '${p.stock}',
        ${p.rate}, '${p.unit}', '${growerNote}', true)`).join(', ')};
    SET LOCAL session_replication_role = replica;
    UPDATE public.products SET tier1_price = 7.25, current_cost = 2.25
      WHERE id IN (${products.map((p) => sqlText(p.id)).join(', ')});
    SET LOCAL session_replication_role = origin;
    INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('crop_programs', ${sqlText(setting)})
      ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value;
    COMMIT;`);
}

async function startDraft(page: Page) {
  await page.goto('/quotes/new');
  await page.getByRole('combobox', { name: 'Customer', exact: true }).fill(farm);
  await page.getByRole('option', { name: new RegExp(farm) }).click();
}

const quoteCount = () => localSql(`SELECT count(*) FROM public.quotes WHERE customer_id = '${customerId}'`);
const sections = (page: Page) => page.getByRole('textbox', { name: 'Section name' });
const saveDraft = (page: Page) => page.getByRole('button', { name: 'Save draft', exact: true });

async function openProgram(page: Page, name = programName) {
  await page.getByRole('button', { name: 'Add a crop program', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a crop program' });
  await dialog.getByRole('button', { name: /Crop program/ }).click();
  await page.getByRole('option', { name: new RegExp(name) }).click();
  return dialog;
}

async function confirmProgram(dialog: Locator) {
  await dialog.getByRole('textbox', { name: 'Acres (optional)' }).fill('80');
  await expect(dialog.getByText(/\$145\.00$/)).toHaveCount(3);
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function saveNew(page: Page) {
  const saved = page.waitForResponse((response) => response.url().endsWith('/rpc/save_quote'));
  await saveDraft(page).click();
  const response = await saved;
  expect(response.ok(), await response.text()).toBe(true);
  await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}$/i);
  return page.url().split('/').at(-1)!;
}

function storedLines(quoteId: string) {
  return JSON.parse(localSql(`SELECT coalesce(json_agg(row_to_json(lines)), '[]') FROM (
    SELECT s.section_name, s.confidence, s.timing, s.field_id, s.needed_by_date,
      s.section_notes, s.section_header_notes, s.confidence_set_at_switch_on,
      i.product_id, i.actual_rate, i.rate_unit, i.acres, i.total_units_needed, i.unit_size, i.price_unit,
      i.price_per_unit, i.total_price, i.cost_at_quote_cents, i.profit, i.net_margin, i.notes, i.calc_mode
    FROM public.quote_sections s JOIN public.quote_items i ON s.id = i.section_id
    WHERE s.quote_id = ${sqlText(quoteId)} ORDER BY s.sort_order, i.sort_order
  ) AS lines`));
}

async function addHandLine(page: Page, product: typeof products[number], firstInSection: boolean) {
  await page.getByRole('button', { name: firstInSection ? 'Add one' : 'Add product', exact: true }).last().click();
  await page.getByRole('button', { name: 'Select product', exact: true }).last().click();
  await page.getByPlaceholder(/search by name, SKU, category, or vendor/i).fill(product.name);
  await page.getByRole('dialog', { name: 'Select Product' }).getByRole('button', { name: new RegExp(product.name) }).click();
  await page.getByLabel('Actual rate', { exact: true }).last().fill(String(product.rate));
  const acres = page.getByLabel('Acres', { exact: true }).last();
  // A hand line below another can start at 80 already. Clear the prefill before typing 80 explicitly.
  await acres.fill('');
  await acres.fill('80');
}

test.beforeAll(seed);
test.beforeEach(async ({ page }) => {
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/);
});

test('a crop program previews, saves and prints like hand-entered lines', async ({ page }) => {
  test.setTimeout(120_000);
  const before = Number(quoteCount());
  await startDraft(page);
  const missing = await openProgram(page, missingProgramName);
  for (const name of missingNames) await expect(missing.getByText(`Product no longer active or not found: ${name}`, { exact: false })).toBeVisible();
  await expect(missing.getByRole('button', { name: 'Confirm' })).toBeDisabled();
  await missing.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(sections(page)).toHaveCount(1);
  await expect(sections(page).first()).toHaveValue('Section 1');

  const dialog = await openProgram(page);
  await expect(dialog.getByText('Add acres', { exact: false })).toHaveCount(3);
  await expect(dialog.getByText('staff note, not printed', { exact: false })).toHaveCount(3);
  await confirmProgram(dialog);
  await expect(sections(page)).toHaveCount(2);
  await expect(sections(page).first()).toHaveValue('Pre-emerge');
  await expect(sections(page).last()).toHaveValue('Planting');
  await expect(page.getByRole('radio', { name: 'Just quoting', checked: true })).toHaveCount(2);
  expect(Number(quoteCount())).toBe(before);

  const importedId = await saveNew(page);
  await page.reload();
  await expect(sections(page).last()).toHaveValue('Planting');
  const imported = storedLines(importedId);
  expect(imported).toEqual(products.map((p) => expect.objectContaining({
    section_name: p.pass, confidence: null, timing: null, field_id: null, needed_by_date: null,
    section_notes: null, section_header_notes: null, confidence_set_at_switch_on: false,
    product_id: p.id, actual_rate: p.rate, rate_unit: p.unit, unit_size: p.stock, price_unit: p.stock,
    acres: 80, total_units_needed: 20, price_per_unit: 7.25, total_price: 145, cost_at_quote_cents: 225,
    profit: 100, notes: growerNote, calc_mode: 'rate_acres',
  })));
  expect(localSql(`SELECT count(*) FROM public.inventory_holds WHERE source_id = '${importedId}' AND is_active`)).toBe('0');

  await page.getByRole('button', { name: 'Preview & send', exact: true }).click();
  const preview = page.getByRole('dialog', { name: 'Preview and send' });
  const notes = preview.getByRole('button', { name: 'Notes', exact: true });
  if (await notes.getAttribute('aria-pressed') === 'false') await notes.click();
  await expect(preview.getByRole('img', { name: /Quote .*page 1 of/ })).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'), preview.getByRole('button', { name: 'Download', exact: true }).click(),
  ]);
  const pdfLoad = getDocument({ data: new Uint8Array(readFileSync((await download.path())!)) });
  const pdf = await pdfLoad.promise;
  try {
    const pages = await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => (await pdf.getPage(index + 1)).getTextContent()));
    const text = pages.flatMap((pdfPage) => pdfPage.items.map((item) => 'str' in item ? item.str : '')).join(' ');
    for (const expected of [...products.map((p) => p.name), 'Pre-emerge', 'Planting', growerNote, '$435.00']) {
      expect(text).toContain(expected);
    }
    expect(text).not.toContain(staffNote);
  } finally {
    await pdfLoad.destroy();
  }

  await startDraft(page);
  await sections(page).first().fill('Pre-emerge');
  await addHandLine(page, products[0], true);
  await addHandLine(page, products[1], false);
  await page.getByRole('button', { name: /Add a section/ }).click();
  await sections(page).last().fill('Planting');
  await addHandLine(page, products[2], true);
  const manualId = await saveNew(page);
  expect(storedLines(manualId)).toEqual(imported);
});

const saveEndpoint = '**/rpc/save_quote';

async function dropNextSaveReply(page: Page) {
  // The local database commits, but the browser never receives that reply.
  await page.route(saveEndpoint, async (route) => {
    const response = await route.fetch();
    expect(response.ok(), await response.text()).toBe(true);
    await route.abort('connectionreset');
  }, { times: 1 });
}

test('a failed save keeps the import, and retries and stale editors preserve the saved lines', async ({ page }) => {
  test.setTimeout(120_000);
  const before = Number(quoteCount());
  await startDraft(page);
  const note = page.getByLabel('Note at the bottom of the quote');
  await note.fill(`Before import ${run}`);
  await confirmProgram(await openProgram(page));

  await page.route(saveEndpoint, (route) => route.fulfill({
    status: 400, json: { code: 'P0001', message: 'Invented save refusal' },
  }), { times: 1 });
  await saveDraft(page).click();
  await expect(page.getByText('Invented save refusal', { exact: true })).toBeVisible();
  expect(Number(quoteCount())).toBe(before);
  await expect(note).toHaveValue(`Before import ${run}`);
  await expect(sections(page)).toHaveCount(2);

  await dropNextSaveReply(page);
  await saveDraft(page).click();
  await expect.poll(() => Number(quoteCount())).toBe(before + 1);
  await expect(saveDraft(page)).toBeEnabled();
  await expect(page).toHaveURL(/\/quotes\/new$/);

  const quoteId = await saveNew(page);
  expect(Number(quoteCount())).toBe(before + 1);
  expect(storedLines(quoteId)).toHaveLength(3);
  await expect(note).toHaveValue(`Before import ${run}`);

  const secondEditor = await page.context().newPage();
  await secondEditor.goto(`/quotes/${quoteId}`);
  await secondEditor.getByLabel('Note at the bottom of the quote').fill(`Stale edit ${run}`);

  await confirmProgram(await openProgram(page));
  await dropNextSaveReply(page);
  await saveDraft(page).click();
  await expect.poll(() => storedLines(quoteId)).toHaveLength(6);
  await expect(saveDraft(page)).toBeEnabled();
  await saveDraft(page).click();
  await expect(saveDraft(page)).toBeDisabled();
  expect(storedLines(quoteId)).toHaveLength(6);

  await saveDraft(secondEditor).click();
  await expect(secondEditor.getByRole('alertdialog', { name: 'Reload this quote before saving?' })).toBeVisible();
  expect(storedLines(quoteId)).toHaveLength(6);
  expect(localSql(`SELECT footer_notes FROM public.quotes WHERE id = '${quoteId}'`)).toBe(`Before import ${run}`);
});
