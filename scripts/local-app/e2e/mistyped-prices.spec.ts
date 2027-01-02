import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

// A price the app cannot read stops the save with a message; an empty box and a typed 0 still save as $0.
const NOT_A_PRICE = 'Enter a positive amount, such as $125.00.';

async function signIn(page: Page) {
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

test.beforeEach(() => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(100_000);
});

test('a recipe refuses a price with two points, and still takes a blank, a 0 and a real price', async ({ page }) => {
  const product = randomUUID();
  const tag = product.slice(0, 8);
  const chem = `Invented Chem ${tag}`;
  const recipe = `Recipe ${tag}`;
  const stored = () => localSql(`SELECT coalesce(string_agg(i.price_per_unit_cents::text, ','), 'none')
    FROM public.blend_recipes r JOIN public.blend_recipe_items i ON i.recipe_id = r.id WHERE r.name = '${recipe}';`);
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.products (id, product_name, category, product_form, inventory_unit, unit_size, rate_unit, current_cost,
      tier1_price, tier2_price, tier3_price, is_active)
      VALUES ('${product}', '${chem}', 'Herbicide', 'liquid', 'Gal', 'Gal', 'fl oz', 20, 40, 40, 40, true);
    COMMIT;`);
  await signIn(page);
  await page.goto('/recipes');
  await page.getByRole('button', { name: /New Recipe/ }).first().click();
  await page.getByPlaceholder(/Corn Pre-Emerge Standard/).fill(recipe);
  await page.getByRole('button', { name: /Add Product/ }).click();
  await page.getByRole('combobox', { name: 'Product 1', exact: true }).selectOption(product);
  await page.getByRole('combobox', { name: `Unit for ${chem}` }).selectOption('Gal');
  await page.getByPlaceholder('Qty').fill('1');
  const price = page.getByPlaceholder('$/unit');
  await price.fill('12.3.4');
  await page.getByRole('button', { name: 'Create Recipe' }).click();
  await expect(page.getByText(`${chem} price: ${NOT_A_PRICE}`)).toBeVisible();
  await expect(price).toHaveValue('12.3.4');
  await page.screenshot({ path: test.info().outputPath('recipe-price-refused.png') });
  expect(stored()).toBe('none');

  await price.fill('12.34');
  await page.getByRole('button', { name: 'Create Recipe' }).click();
  await expect.poll(stored).toBe('1234');

  for (const [typed, cents] of [['', '0'], ['12.34', '1234'], ['0', '0']]) {
    await page.getByRole('button', { name: new RegExp(recipe) }).first().click();
    await expect(page.getByRole('combobox', { name: 'Product 1', exact: true })).toHaveValue(product);
    await page.getByPlaceholder('$/unit').fill(typed);
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect.poll(stored).toBe(cents);
    await expect(page.getByRole('button', { name: 'Save Changes' })).toHaveCount(0);
  }
});

test('a service refuses a mistyped rate, cost and customer rate, and still takes a real 0', async ({ page }) => {
  const admin = localSql("SELECT id FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;");
  const service = randomUUID();
  const customer = randomUUID();
  const tag = service.slice(0, 8);
  const stored = () => localSql(`SELECT default_rate_per_acre_cents || ' ' || cost_per_acre_cents FROM public.application_services WHERE id = '${service}';`);
  const customerRates = () => localSql(`SELECT coalesce(string_agg(rate_per_acre_cents::text, ','), 'none')
    FROM public.customer_application_rates WHERE application_service_id = '${service}';`);
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, assigned_tier) VALUES ('${customer}', 'Invented Farm ${tag}', 1);
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active, created_by)
      VALUES ('${service}', 'Invented Spraying ${tag}', 900, 300, true, '${admin}');
    COMMIT;`);
  await signIn(page);
  await page.goto(`/application-services/${service}`);
  const rate = page.getByLabel('Default Rate / Acre ($)');
  const cost = page.getByLabel('Cost / Acre ($)');
  const save = page.getByRole('button', { name: 'Save Changes' });
  await expect(rate).toHaveValue('9.00');
  await rate.fill('1e5');
  await save.click();
  await expect(page.getByText(`Default rate: ${NOT_A_PRICE}`)).toBeVisible();
  await rate.fill('9.50');
  await cost.fill('3-');
  await save.click();
  await expect(page.getByText(`Cost per acre: ${NOT_A_PRICE}`)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('service-cost-refused.png') });
  expect(stored()).toBe('900 300');
  await cost.fill('0');
  await save.click();
  await expect.poll(stored).toBe('950 0');

  await page.getByPlaceholder('Search customer...').fill(tag);
  await page.getByText(`Invented Farm ${tag}`).first().click();
  const customerRate = page.getByLabel('Customer rate per acre ($)');
  await customerRate.fill('   ');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  expect(customerRates()).toBe('none');
  await customerRate.fill('1e5');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText(`Rate: ${NOT_A_PRICE}`, { exact: true })).toBeVisible();
  expect(customerRates()).toBe('none');
  await customerRate.fill('8.25');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect.poll(customerRates).toBe('825');
});

// Real keys over the old amount, one at a time: taking keys back turned -500 into $500,500.
async function typeOver(page: Page, box: Locator, text: string) {
  await box.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(text);
}

test('a mistyped credit limit stops the save, and a blank and a real amount still save', async ({ page }) => {
  const customer = randomUUID();
  const tag = customer.slice(0, 8);
  const stored = () => localSql(`SELECT credit_limit_cents FROM public.customers WHERE id = '${customer}';`);
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, assigned_tier, credit_limit_cents) VALUES ('${customer}', 'Invented Farm ${tag}', 1, 50000);
    COMMIT;`);
  await signIn(page);
  await page.goto(`/customers/${customer}`);
  const limit = page.getByLabel('Credit limit', { exact: true });
  const save = page.getByRole('button', { name: 'Save Changes' });
  await expect(limit).toHaveValue('500');
  for (const typed of ['-500', '12-', '1e5']) {
    await typeOver(page, limit, typed);
    await save.click();
    await expect(page.getByText(`Credit limit: ${NOT_A_PRICE}`).first()).toBeVisible();
    await expect(limit).toHaveValue(typed);
    expect(stored()).toBe('50000');
  }
  await page.screenshot({ path: test.info().outputPath('credit-limit-refused.png') });
  await typeOver(page, limit, '750.50');
  await save.click();
  await expect.poll(stored).toBe('75050');
  await expect(limit).toHaveValue('750.5');
  await limit.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await save.click();
  await expect.poll(stored).toBe('0');
});

test('a mistyped chemical price stops a field invoice save, and a real price still saves', async ({ page }) => {
  const admin = `(SELECT id FROM auth.users WHERE email = '${process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''")}')`;
  const [customer, field, product] = Array.from({ length: 3 }, () => randomUUID());
  const tag = product.slice(0, 8);
  const chem = `Invented Mix ${tag}`;
  localSql(`BEGIN;
    SELECT set_config('request.jwt.claims', json_build_object('sub', ${admin}, 'role', 'authenticated')::text, true), set_config('request.jwt.claim.sub', ${admin}::text, true);
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, assigned_tier) VALUES ('${customer}', 'Invented Farm ${tag}', 1);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${field}', '${customer}', 'Field ${tag}', 40);
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES ('${field}', '${customer}', 100, true);
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${product}', '${chem}', 'liquid', 'Gal', 'Gal', 'oz', 5, 30, 27, 24, 1, true);
    SET LOCAL session_replication_role = origin;
    SELECT public.save_field_app_invoice(NULL, jsonb_build_object('invoice_date', (now() AT TIME ZONE 'America/Chicago')::date, 'salesman_id', ${admin}),
      '[{"field_id":"${field}","map_number":1,"total_acres":40,"planted_acres":40,"applied_acres":40,"sort_order":0}]'::jsonb,
      '[{"description":"${chem}","product_id":"${product}","rate_per_acre":16,"rate_unit":"oz","unit_size":"Gal","cost_cents":500,"sort_order":0,"manual_override":false}]'::jsonb, ${admin}, NULL, 'seed-${tag}');
    COMMIT;`);
  const invoice = localSql(`SELECT id FROM public.invoices WHERE customer_id = '${customer}' AND deleted_at IS NULL;`).trim();
  const total = () => localSql(`SELECT total_amount_cents FROM public.invoices WHERE id = '${invoice}';`).trim();
  expect(total()).toBe('15000');
  await signIn(page);
  await page.goto(`/invoices/field-app/${invoice}`);
  await page.getByRole('button', { name: /^Chemicals/ }).or(page.getByRole('tab', { name: /^Chemicals/ })).first().click();
  const price = page.getByLabel(`Unit price for ${chem}`);
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(price).toHaveValue('30.00');
  for (const [typed, note] of [['-12.50', "Can't be negative"], ['1e55', 'Numbers only'], ['12.3.4', 'Numbers only']]) {
    await typeOver(page, price, typed);
    await save.click();
    await expect(page.getByText(`Price for ${chem}: ${note}`).first()).toBeVisible();
    await expect(price).toHaveValue(typed);
  }
  await page.screenshot({ path: test.info().outputPath('chemical-price-refused.png'), fullPage: true });
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.getByText(`Price for ${chem}: Numbers only`).nth(1)).toBeVisible();
  expect(total()).toBe('15000');
  await typeOver(page, price, '12.50');
  await save.click();
  await expect.poll(total).toBe('6250');
});
