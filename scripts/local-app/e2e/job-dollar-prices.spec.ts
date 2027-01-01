import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { localSql as sql } from './local-db';

// Issue 4516 (docs/plans/2026-12-22-spray-job-line-pricing-CONTRACT.md, "Dollars (PR B)"): a chemical price typed in
// dollars reaches the job as whole cents, from a picked product and from a recipe. It is an estimate: the invoice is at the farm's own price.
const email = process.env.LOCAL_TEST_EMAIL!;
const [customer, farmField, product] = [randomUUID(), randomUUID(), randomUUID()];
const run = product.slice(0, 8);
const productName = `Invented Dollar Herbicide ${run}`;
const fieldName = `Invented Dollar Field ${run}`;
const recipeName = `Invented Dollar Recipe ${run}`;
const jobIds = `SELECT id FROM public.jobs WHERE customer_id = '${customer}'`;
let actor = '';
let startRole = 'admin';

function setRole(role: string) {
  sql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.profiles SET role = '${role}' WHERE id = '${actor}';
    UPDATE public.profile_public_directory SET role = '${role}' WHERE id = '${actor}';
    COMMIT;`);
  expect(sql(`SELECT role FROM public.profiles WHERE id = '${actor}';`)).toBe(role);
}
const row = (page: Page) => page.locator('#job-chemicals div.space-y-3 > div.border.rounded-lg').first();
const box = (page: Page, label: string) => row(page).locator(`div:has(> label:text-is("${label}")) input`);
const price = (page: Page) => page.getByLabel(/^Price \$\//);
const stock = () => Number(sql(`SELECT quantity_available FROM public.inventory WHERE product_id = '${product}';`));

async function pdfText(path: string) {
  const load = getDocument({ data: new Uint8Array(readFileSync(path)) });
  const pdf = await load.promise;
  try {
    const pages = await Promise.all(Array.from({ length: pdf.numPages }, async (_, i) => (await pdf.getPage(i + 1)).getTextContent()));
    return pages.flatMap((pg) => pg.items.map((item) => ('str' in item ? item.str : ''))).filter((x) => x.trim()).join(' | ').replace(/ {2,}/g, ' ');
  } finally {
    await load.destroy();
  }
}

async function signIn(page: Page) {
  await page.goto('/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

async function newJob(page: Page) {
  await signIn(page);
  await page.goto(`/jobs/new?customer_id=${customer}`);
  await expect(page.getByRole('heading', { name: /New Job/ })).toBeVisible();
  await page.getByRole('button', { name: 'Add Field' }).click();
  await page.getByPlaceholder('Select field...').fill(fieldName);
  await page.getByRole('option', { name: fieldName }).click();
  await expect(page.locator('div:has(> label:text-is("Acres")) input').first()).toHaveValue('80');
}

async function saveJob(page: Page): Promise<string> {
  // One listener for the one save, however slow. Save is pressed again only when the screen says it sent nothing yet.
  const response = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/rpc/save_job'), { timeout: 60_000 });
  const notYet = page.getByText('Checking the label-rate policy — try Save again in a moment.', { exact: true }).first();
  const refused = () => Promise.race([
    response.then(() => false),
    notYet.waitFor({ state: 'visible', timeout: 2000 }).then(() => true, () => false),
  ]);
  await page.getByRole('button', { name: /^Save Job/ }).click();
  while (await refused()) {
    await notYet.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: /^Save Job/ }).click();
  }
  const saved = await response;
  expect(saved.status(), await saved.text()).toBe(200);
  await expect(page).toHaveURL(/\/jobs\/[0-9a-f-]{36}$/);
  return page.url().split('/').at(-1)!;
}

/** Reopens the job and checks it against 20 gallons at $27.00, then completes and bills it at the farm's own $30.00. */
async function completeAndBill(page: Page, job: string, shot: string) {
  await page.reload();
  await expect(price(page)).toHaveValue('27.00');
  await expect(box(page, 'Total Applied')).toHaveValue('20');
  await expect(page.getByText('Total Price: $540.00', { exact: true })).toBeVisible();
  await page.locator('#job-chemicals').screenshot({ path: test.info().outputPath(`${shot}-job.png`) });
  expect(sql(`SELECT concat_ws('|', c.quantity::float8, c.unit, c.price_per_unit_cents, j.total_price_cents)
    FROM public.job_chemicals c JOIN public.jobs j ON j.id = c.job_id WHERE j.id = '${job}';`)).toBe('20|Gal|2700|54000');

  const before = stock();
  const complete = { name: 'Complete Job', exact: true };
  await page.getByRole('button', complete).click();
  await page.getByRole('dialog', complete).getByRole('button', complete).click();
  const completed = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/rpc/complete_job'));
  await page.getByRole('alertdialog', complete).getByRole('button', complete).click();
  expect((await completed).status(), await (await completed).text()).toBe(200);
  expect(before - stock()).toBe(20);

  const transfer = { name: 'Transfer to Invoice', exact: true };
  await page.getByRole('button', transfer).click();
  await page.getByRole('alertdialog', transfer).getByRole('button', transfer).click();
  await expect(page).toHaveURL(/\/field-invoices\/[0-9a-f-]{36}$/);
  const invoice = page.url().split('/').at(-1)!;
  // By hand: 32 fl oz x 80 acres = 2,560 fl oz = 20 gallons; 20 x $30.00 = $600.00.
  expect(sql(`SELECT concat_ws('|', l.quantity::float8, l.unit_size, l.unit_price_cents, l.extended_cents, i.total_amount_cents)
    FROM public.invoice_items l JOIN public.invoices i ON i.id = l.invoice_id WHERE i.id = '${invoice}';`)).toBe('20|Gal|3000|60000|60000');
  await expect(page.getByText('$600.00').first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath(`${shot}-invoice.png`), fullPage: true });
}

test.describe.configure({ mode: 'serial' });
test.beforeEach(() => { test.setTimeout(120_000); });

test.beforeAll(() => {
  actor = sql(`SELECT id FROM public.profiles WHERE email = '${email.replaceAll("'", "''")}';`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/i);
  startRole = sql(`SELECT role FROM public.profiles WHERE id = '${actor}';`);
  // These jobs take their stock at completion: the batch switch stays as the test copy has it.
  expect(sql(`SELECT setting_value FROM public.app_settings WHERE setting_key = 'field_batch_stock_enabled';`)).toBe('false');
  // The catalog says $30.00, so $27.00 on the job can only be the typed or recipe price, and $30.00 on the invoice only the farm's own.
  sql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, assigned_tier, assigned_sales_rep) VALUES ('${customer}', 'Invented Dollar Farm ${run}', 1, '${actor}');
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${farmField}', '${customer}', '${fieldName}', 80);
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, rate_per_acre, current_cost, tier1_price)
      VALUES ('${product}', '${productName}', 'liquid', 'Gal', 'Gal', 'fl oz', 32, 19.37, 30);
    INSERT INTO public.inventory (product_id, location, quantity_available) VALUES ('${product}', 'Main Warehouse', 1000);
    COMMIT;`);
});

test.afterAll(() => {
  setRole(startRole);
  // Invented test rows only, in the local test database.
  sql(`BEGIN; SET LOCAL session_replication_role = replica;
    DELETE FROM public.invoice_items WHERE invoice_id IN (SELECT id FROM public.invoices WHERE customer_id = '${customer}');
    DELETE FROM public.invoices WHERE customer_id = '${customer}';
    DELETE FROM public.application_record_fields WHERE application_record_id IN (SELECT id FROM public.application_records WHERE customer_id = '${customer}');
    DELETE FROM public.application_records WHERE customer_id = '${customer}';
    DELETE FROM public.inventory_transactions WHERE product_id = '${product}';
    DELETE FROM public.inventory WHERE product_id = '${product}';
    DELETE FROM public.activity_feed WHERE related_entity_id IN (${jobIds});
    DELETE FROM public.idempotency_keys WHERE result->>'job_id' IN (SELECT id::text FROM (${jobIds}) j);
    DELETE FROM public.job_applied_info WHERE job_id IN (${jobIds});
    DELETE FROM public.job_field_shares WHERE job_id IN (${jobIds});
    DELETE FROM public.job_chemicals WHERE job_id IN (${jobIds});
    DELETE FROM public.job_fields WHERE job_id IN (${jobIds});
    DELETE FROM public.jobs WHERE customer_id = '${customer}';
    DELETE FROM public.blend_recipe_items WHERE product_id = '${product}';
    DELETE FROM public.blend_recipes WHERE name = '${recipeName}';
    DELETE FROM public.product_change_history WHERE product_id = '${product}';
    DELETE FROM public.products WHERE id = '${product}';
    DELETE FROM public.fields WHERE id = '${farmField}';
    DELETE FROM public.customers WHERE id = '${customer}';
    COMMIT;`);
});

test('admin: $27.00 typed on a gallon product is saved, reopened and stocked, billed at the catalog $30.00, then kept as a recipe', async ({ page }) => {
  setRole('admin');
  await newJob(page);
  await page.getByRole('button', { name: 'Add Chemical' }).click();
  await expect(price(page)).toBeDisabled();
  await expect(page.getByLabel(/^Cost \$\//)).toHaveCount(1); // only an admin has this box
  await row(page).getByPlaceholder('Select product...').fill(productName);
  await page.getByRole('option', { name: productName }).first().click();
  await expect(page.getByLabel('Price $/Gal', { exact: true })).toHaveValue('30.00');
  await expect(box(page, 'Total Applied')).toHaveValue('20');
  await expect(page.getByText('Total Price: $600.00', { exact: true })).toBeVisible();

  // Text that is not a dollar amount never leaves the screen.
  const sent: string[] = [];
  page.on('request', (r) => { if (/\/rpc\/(save_job|save_blend_recipe)$/.test(new URL(r.url()).pathname)) sent.push(r.url()); });
  for (const typed of ['27.005', '-27', 'abc', '12e', '-']) {
    await price(page).fill(typed);
    await price(page).blur();
    await expect(price(page)).toHaveValue(typed);
    await expect(page.getByText('Enter an amount with no more than two decimal places.', { exact: true })).toBeVisible();
    await expect(page.getByText(/^Total Price: unknown/)).toBeVisible();
  }
  await page.locator('#job-chemicals').screenshot({ path: test.info().outputPath('unreadable.png') });
  await page.getByRole('button', { name: /^Save Job/ }).click();
  await expect(page.getByText(/cannot be saved because its price cannot be read as dollars and cents/).last()).toBeVisible();
  await price(page).fill('');
  await expect(page.getByText(/^Total Price: unknown/)).toBeVisible();

  // The old habit of typing cents is pointed out, and does not block.
  await price(page).fill('2700');
  await expect(page.getByText(/10 or more times above the catalog price of \$30\.00\/Gal/)).toBeVisible();
  await page.locator('#job-chemicals').screenshot({ path: test.info().outputPath('ten-times.png') });
  expect(sent).toEqual([]);

  await price(page).fill('');
  await price(page).pressSequentially('$27.00');
  await price(page).blur();
  await expect(price(page)).toHaveValue('27.00');
  await expect(page.getByText('Total Price: $540.00', { exact: true })).toBeVisible();
  const job = await saveJob(page);

  await page.reload();
  await expect(price(page)).toHaveValue('27.00');
  await page.getByRole('button', { name: 'Save as Recipe' }).click();
  await page.getByPlaceholder(/Corn Pre-Emerge/).fill(recipeName);
  await page.getByRole('button', { name: 'Save Recipe', exact: true }).click();
  await expect.poll(() => sql(`SELECT concat_ws('|', i.rate_per_acre::float8, i.unit, i.price_per_unit_cents) FROM public.blend_recipes r
    JOIN public.blend_recipe_items i ON i.recipe_id = r.id WHERE r.name = '${recipeName}';`)).toBe('32|Gal|2700');
  await completeAndBill(page, job, 'typed');
});

for (const role of ['admin', 'sales_rep']) {
  test(`${role}: the same line loaded from the recipe is the same $540.00 on the job, and bills the same`, async ({ page }) => {
    setRole(role);
    await newJob(page);
    await page.getByRole('button', { name: 'Select Recipe' }).click();
    await page.getByLabel('Select recipe', { exact: true }).selectOption({ label: recipeName });
    await page.getByRole('button', { name: 'Load Recipe' }).click();
    await expect(price(page)).toHaveValue('27.00');
    await expect(page.getByLabel(/^Cost \$\//)).toHaveCount(role === 'admin' ? 1 : 0);
    // A recipe does not store its rate's unit, so the person picks it.
    await row(page).locator('div:has(> label:text-is("Rate Unit")) select').selectOption('fl oz');
    await expect(box(page, 'Total Applied')).toHaveValue('20');
    await expect(page.getByText('Total Price: $540.00', { exact: true })).toBeVisible();
    await completeAndBill(page, await saveJob(page), `recipe-${role}`);
  });
}

test('crew: the field sheet and loader worksheet show 20 Gal, and no price or cost', async ({ page }) => {
  setRole('admin');
  const job = randomUUID();
  const jobNumber = `DP-${run}`;
  sql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, applicator_id, total_acres, total_price_cents, total_cost_cents,
      carrier_rate_gpa, loader_tank_capacity) VALUES ('${job}', '${jobNumber}', '${customer}', 'scheduled', current_date, '${actor}', 80, 54000, 38740, 15, 1200);
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${farmField}', 80, 0);
    INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES ('${job}', '${farmField}', '${customer}', 100, true);
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents, sort_order, driver)
      VALUES ('${job}', '${product}', 20, 'Gal', 32, 'fl oz', 2700, 1937, 0, 'rate');
    COMMIT;`);
  const papers = async () => {
    await page.goto(`/jobs/${job}`);
    await expect(page.getByText(jobNumber).first()).toBeVisible();
    await expect(box(page, 'Total Applied')).toHaveValue('20');
    const text: Record<string, string> = {};
    const download = async (name: string, press: () => Promise<void>) => {
      const [file] = await Promise.all([page.waitForEvent('download'), press()]);
      await file.saveAs(test.info().outputPath(file.suggestedFilename()));
      text[name] = await pdfText((await file.path())!);
    };
    await download('field sheet', async () => {
      await page.getByRole('button', { name: 'Field Sheet', exact: true }).click();
      await page.getByRole('dialog', { name: 'Print Applicator Field Sheet' }).getByRole('button', { name: /^Print/ }).click();
    });
    await download('loader worksheet', () => page.getByRole('button', { name: 'Loader', exact: true }).click());
    return text;
  };

  setRole('applicator');
  await signIn(page);
  const crew = await papers();
  await expect(page.getByText(/(Price|Cost) \$\/|Total (Price|Cost)/)).toHaveCount(0);
  // The field sheet writes the total as "20 Gal"; the loader worksheet puts the unit beside the product and 20 in both the load and batch columns.
  expect(crew['field sheet']).toContain(`${productName} | — | 32 fl oz/ac | 20 Gal`);
  expect(crew['loader worksheet']).toMatch(new RegExp(`${productName} \\(Gal\\) \\| 20 \\| (?:[^|]* \\| )?20 \\|`));
  for (const [name, text] of Object.entries(crew)) {
    expect(text, name).toContain(productName);
    expect(text, name).not.toMatch(/\$|\bprice\b|\bcost\b|27\.00|\b2700\b|540\.00|\b54000\b|19\.37|\b1937\b|387\.4/i);
  }
});
