import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// #3269: a rep bills a finished job on Split Billing. The page shows what the spray record holds, says when a typed number differs, and
// saves what was typed; a field recorded at 0 acres is left off. Invented farms, fields, jobs and people, local database only.
const FLAG = 'per_line_split_billing_enabled';
const ADMIN = `(SELECT id FROM auth.users WHERE email = '${process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''")}')`;
let flagBefore = '';
test.describe.configure({ timeout: 150_000 });
test.beforeAll(() => {
  flagBefore = localSql(`SELECT quote_nullable(setting_value) FROM public.app_settings WHERE setting_key='${FLAG}';`);
  localSql(`INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('${FLAG}', 'true') ON CONFLICT (setting_key) DO UPDATE SET setting_value='true';`);
});
test.afterAll(() => {
  localSql(flagBefore === '' ? `DELETE FROM public.app_settings WHERE setting_key='${FLAG}';`
    : `UPDATE public.app_settings SET setting_value=${flagBefore} WHERE setting_key='${FLAG}';`);
});

function seedRep() {
  const email = `${randomUUID()}@fixture.example.test`;
  localSql(`INSERT INTO auth.users (id, instance_id, email, encrypted_password, aud, role, email_confirmed_at, confirmation_token, recovery_token,
      email_change, email_change_token_new, raw_user_meta_data, created_at, updated_at)
    SELECT gen_random_uuid(), instance_id, '${email}', encrypted_password, aud, role, now(), '', '', '', '', '{"role":"sales_rep"}'::jsonb, now(), now()
    FROM auth.users WHERE id = ${ADMIN};`);
  return email;
}
/** Two farms with a 40-acre field each, both planned in full, 10 gallons planned, `theirs` more of them supplied by the customer. The admin's completion files `smith` and `jones` acres. */
function seedJob(tag: string, smith: number, jones: number, { ours = 10, theirs = 0 } = {}) {
  const [job, c1, c2, f1, f2, product] = Array.from({ length: 6 }, () => randomUUID());
  localSql(`BEGIN;
    SELECT set_config('request.jwt.claims', json_build_object('sub', ${ADMIN}, 'role', 'authenticated')::text, true);
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, assigned_tier) VALUES ('${c1}', 'Smith ${tag} (invented)', 1), ('${c2}', 'Jones ${tag} (invented)', 1);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${f1}', '${c1}', 'Home ${tag}', 40), ('${f2}', '${c2}', 'Creek ${tag}', 40);
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${product}', 'Invented Max ${tag}', 'liquid', 'Gal', 'Gal', 'Gal', 5, 15, 15, 15, 1, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${product}', 'Main Warehouse', 'Gal', 100, 0, 0);
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, stock_path, created_by)
      VALUES ('${job}', 'JOB-${tag}', '${c1}', (now() AT TIME ZONE 'America/Chicago')::date, 'in_progress', 80, 'at_completion', ${ADMIN});
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${f1}', 40, 0), ('${job}', '${f2}', 40, 1);
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied)
      SELECT '${job}', '${product}', x.qty, 'Gal', 1500, 500, x.n, x.n = 1 FROM (VALUES (${ours}, 0), (${theirs}, 1)) AS x(qty, n) WHERE x.qty > 0;
    SET LOCAL session_replication_role = origin;
    SELECT public.complete_job('${job}', jsonb_build_object('acres_confirmed', true, 'expected_job_updated_at', (SELECT updated_at FROM public.jobs WHERE id = '${job}'),
      'sprayed_on', (now() AT TIME ZONE 'America/Chicago')::date, 'field_acres', '[{"field_id":"${f1}","acres_applied":"${smith}"},{"field_id":"${f2}","acres_applied":"${jones}"}]'::jsonb), ${ADMIN}, 'seed-${tag}');
    COMMIT;`);
}
const billed = (tag: string) => localSql(`SELECT string_agg(split_part(c.farm_name, ' ', 1) || ' ' || i.total_amount_cents, ', ' ORDER BY c.farm_name DESC)
  FROM public.invoices i JOIN public.customers c ON c.id = i.customer_id WHERE c.farm_name LIKE '%${tag}%' AND i.deleted_at IS NULL AND i.status = 'draft';`);

const resolveSplit = async (page: Page) => {
  await page.getByRole('button', { name: 'Resolve default split' }).click();
  await expect(page.getByText('Billing Members (default split)')).toBeVisible();
};
async function openSplit(page: Page, tag: string, smith: string, jones: string) {
  await page.goto('/login');
  await page.fill('#email', seedRep());
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto('/split-billing/new');
  await page.getByRole('combobox', { name: 'Source job' }).fill(`JOB-${tag}`);
  await page.getByRole('option', { name: new RegExp(`JOB-${tag}`) }).click();
  for (const [i, name] of ['Home', 'Creek'].entries()) {
    await page.getByRole('combobox', { name: 'Add a field' }).fill(`${name} ${tag}`);
    await page.getByRole('option', { name: new RegExp(`${name} ${tag}`) }).click();
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByLabel('Applied acres').nth(i).fill([smith, jones][i]);
  }
  await resolveSplit(page);
  await page.getByRole('button', { name: 'Flat fee' }).click();
  await page.getByLabel('Description', { exact: true }).fill('Spray fee');
  await page.getByLabel('Amount ($)').fill('100');
}
const save = (page: Page) => page.getByRole('button', { name: /(Re-save|Save) Draft/ });
const warning = (page: Page) => page.getByRole('status').filter({ hasText: 'what was sprayed.' });
const leftOff = (page: Page) => page.getByRole('alertdialog').filter({ hasText: 'Save without billing all of this job?' });
const saved = (page: Page) => page.getByText('Draft split invoice saved.');
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });

test('a rep sees what was sprayed, is told of a different number, and saves either one', async ({ page }) => {
  const tag = randomUUID().slice(0, 8);
  seedJob(tag, 30, 10);
  await openSplit(page, tag, '40', '10');
  await expect(page.getByText('Sprayed: 30 acres')).toBeVisible();
  await expect(page.getByText('Sprayed: 10 acres')).toBeVisible();
  await expect(warning(page).getByRole('listitem')).toHaveText([`Home ${tag} (Smith ${tag} (invented)): 40 acres typed, 30 sprayed.`]);

  // A product line in another unit than the job's: 10 gallons planned, half the acres sprayed, so 5 gallons, which are 40 pints.
  await page.getByRole('button', { name: 'Chemical' }).click();
  await page.getByRole('combobox', { name: 'Product' }).fill(`Invented Max ${tag}`);
  await page.getByRole('option', { name: new RegExp(`Invented Max ${tag}`) }).click();
  await expect(page.getByText('Sprayed: 5 Gal')).toBeVisible();
  const unit = page.getByLabel(/^Rate unit for/);
  await unit.selectOption((await unit.locator('option').allInnerTexts()).find((text) => /^pt/i.test(text))!);
  await expect(page.getByText(/^Sprayed: 40 pt$/i)).toBeVisible();
  await page.getByLabel('Total quantity').fill('80');
  await expect(warning(page).getByRole('listitem')).toHaveCount(2);
  await expect(warning(page)).toContainText(new RegExp(`Invented Max ${tag}: 80 pt typed, 40 pt sprayed\\.`, 'i'));
  await shot(page, 'split-warned');
  await page.getByRole('button', { name: 'Remove line' }).nth(1).click();

  // Without that line the job's product is on no line: the save asks first, and Go back saves nothing.
  await save(page).click();
  await expect(leftOff(page)).toContainText(new RegExp(`Invented Max ${tag} \\(5 gal\\)`, 'i'));
  await shot(page, 'split-left-off');
  await leftOff(page).getByRole('button', { name: 'Go back' }).click();
  await expect(leftOff(page)).toHaveCount(0);
  expect(billed(tag)).toBe('');
  await save(page).click();
  await leftOff(page).getByRole('button', { name: 'Save anyway' }).click();
  await expect(saved(page).first()).toBeVisible();
  expect(billed(tag)).toBe('Smith 8000, Jones 2000');

  await page.getByLabel('Applied acres').first().fill('30');
  await expect(warning(page)).toHaveCount(0);
  await resolveSplit(page);
  await save(page).click();
  await expect.poll(() => billed(tag)).toBe('Smith 7500, Jones 2500');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel('Applied acres').first().fill('40');
  await expect(warning(page)).toBeVisible();
  // The whole field row stays inside its card on a phone.
  const right = async (what: ReturnType<Page['locator']>) => { const box = (await what.boundingBox())!; return box.x + box.width; };
  const row = page.getByRole('button', { name: 'Remove field' }).first();
  expect(await right(row)).toBeLessThanOrEqual(await right(page.getByRole('button', { name: 'Add', exact: true })) + 1);
  await shot(page, 'split-warned-phone');
});

test('a rep leaves off the field recorded at 0 acres', async ({ page }) => {
  const tag = randomUUID().slice(0, 8);
  seedJob(tag, 30, 0);
  await openSplit(page, tag, '30', '40');
  await page.getByRole('button', { name: 'Service', exact: true }).click();
  await page.getByLabel('Total acres (optional)').fill('70');
  await expect(warning(page).getByRole('listitem')).toHaveText([`Creek ${tag} (Jones ${tag} (invented)): 40 acres typed, 0 sprayed. Remove this field; it is not billed.`, 'Service line: 70 acres typed, 30 sprayed.']);
  await shot(page, 'split-zero');
  await page.getByRole('button', { name: 'Remove line' }).nth(1).click();
  await save(page).click();
  await expect(page.getByText(`This job's spray record has 0 acres for Creek ${tag} (Jones ${tag} (invented)), so it is not billed. Remove it from the split, then save again. Nothing was saved.`).first()).toBeVisible();
  expect(billed(tag)).toBe('');

  await page.getByRole('button', { name: 'Service', exact: true }).click();
  await page.getByLabel('Total acres (optional)').fill('70');
  await page.getByRole('button', { name: 'Remove field' }).nth(1).click();
  await expect(page.getByText(`This was typed before Creek ${tag} (Jones ${tag} (invented)) was removed. The growers left now pay all of it.`)).toBeVisible();
  await expect(page.getByText(`70 acres were typed here before Creek ${tag} (Jones ${tag} (invented)) was removed. Enter the acres again.`)).toBeVisible();
  await expect(page.getByText('The source job, fields or acres changed, so the default split is out of date. Press Resolve default split again.')).toBeVisible();
  await expect(warning(page)).toHaveCount(0);
  await shot(page, 'split-removed');
  await resolveSplit(page);
  await expect(page.getByText('100.0000%')).toBeVisible();
  await page.getByRole('button', { name: 'Remove line' }).nth(1).click();
  await save(page).click();
  await leftOff(page).getByRole('button', { name: 'Save anyway' }).click();
  await expect(saved(page).first()).toBeVisible();
  expect(billed(tag)).toBe('Smith 10000');
});

/** Takes the spray fee off and puts the job's product on, in gallons. */
async function onlyProduct(page: Page, tag: string, gallons: string) {
  await page.getByRole('button', { name: 'Remove line' }).click();
  await page.getByRole('button', { name: 'Chemical' }).click();
  await page.getByRole('combobox', { name: 'Product' }).fill(`Invented Max ${tag}`);
  await page.getByRole('option', { name: new RegExp(`Invented Max ${tag}`) }).click();
  const unit = page.getByLabel(/^Rate unit for/);
  await unit.selectOption((await unit.locator('option').allInnerTexts()).find((text) => /^gal/i.test(text))!);
  await page.getByLabel('Total quantity').fill(gallons);
}

test('a product the customer supplied is listed at $0, also with a price typed', async ({ page }) => {
  const tag = randomUUID().slice(0, 8);
  seedJob(tag, 40, 40, { ours: 0, theirs: 10 });
  await openSplit(page, tag, '40', '40');
  await onlyProduct(page, tag, '10');
  await expect(page.getByText(/^The customer supplied 10 Gal of this product for this job\. It is listed at \$0, whatever price is typed\.$/i)).toBeVisible();
  await page.getByLabel('Override price').check();
  await page.getByLabel(/^Unit price/).fill('22.50');
  await shot(page, 'split-customer-supplied');
  await save(page).click();
  await expect(saved(page).first()).toBeVisible();
  await expect(page.getByText(`Invented Max ${tag} (customer supplied)`)).toHaveCount(2);
  await expect(page.getByText(/^typed, for/)).toHaveCount(0);
  await shot(page, 'split-customer-supplied-saved');
  expect(billed(tag)).toBe('Smith 0, Jones 0');
});

test('a product partly ours charges ours only', async ({ page }) => {
  const tag = randomUUID().slice(0, 8);
  seedJob(tag, 40, 40, { ours: 6, theirs: 4 });
  await openSplit(page, tag, '40', '40');
  await onlyProduct(page, tag, '10');
  await expect(page.getByText('Sprayed: 6 Gal')).toBeVisible();
  await save(page).click();
  await expect(page.getByText(new RegExp(`Nothing was saved\\. The customer supplied 4 Gal of the Invented Max ${tag} on this job, and 6 Gal was ours\\. Enter no more than 6 Gal on this split`)).first()).toBeVisible();
  await shot(page, 'split-partly-ours');
  expect(billed(tag)).toBe('');
  await page.getByLabel('Total quantity').fill('6');
  await save(page).click();
  await expect(saved(page).first()).toBeVisible();
  expect(billed(tag)).toBe('Smith 4500, Jones 4500');
});
