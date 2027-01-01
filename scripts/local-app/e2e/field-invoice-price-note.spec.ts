import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

// A field invoice made by hand for two farms. The list price goes up after it was saved. Saving only a note looks the prices up again, and the page
// says for both farms what changed. A second save changes nothing and adds no note. Invented farms, field and product, local database only.
const ADMIN = `(SELECT id FROM auth.users WHERE email = '${process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''")}')`;
test.describe.configure({ timeout: 120_000 });

test('saving a note says which farm\'s price changed', async ({ page }) => {
  const tag = randomUUID().slice(0, 8);
  const [home, north, field, product] = Array.from({ length: 4 }, () => randomUUID());
  localSql(`BEGIN;
    SELECT set_config('request.jwt.claims', json_build_object('sub', ${ADMIN}, 'role', 'authenticated')::text, true), set_config('request.jwt.claim.sub', ${ADMIN}::text, true);
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, assigned_tier) VALUES ('${home}', 'Home ${tag} (invented)', 1), ('${north}', 'North ${tag} (invented)', 3);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${field}', '${home}', 'Shared ${tag}', 40);
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES ('${field}', '${home}', 50, true), ('${field}', '${north}', 50, false);
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${product}', 'Invented Mix ${tag}', 'liquid', 'Gal', 'Gal', 'oz', 5, 30, 27, 24, 1, true);
    SET LOCAL session_replication_role = origin;
    SELECT public.save_field_app_invoice(NULL, jsonb_build_object('invoice_date', (now() AT TIME ZONE 'America/Chicago')::date, 'salesman_id', ${ADMIN}),
      '[{"field_id":"${field}","map_number":1,"total_acres":40,"planted_acres":40,"applied_acres":40,"sort_order":0}]'::jsonb,
      '[{"description":"Invented Mix ${tag}","product_id":"${product}","rate_per_acre":16,"rate_unit":"oz","unit_size":"Gal","cost_cents":500,"sort_order":0,"manual_override":false}]'::jsonb, ${ADMIN}, NULL, 'seed-${tag}');
    SET LOCAL session_replication_role = replica;
    UPDATE public.products SET tier3_price = 26 WHERE id = '${product}';
    COMMIT;`);
  const invoice = localSql(`SELECT id FROM public.invoices WHERE customer_id = '${home}' AND deleted_at IS NULL;`).trim();
  const totals = () => localSql(`SELECT string_agg(split_part(c.farm_name, ' ', 1) || ' ' || i.total_amount_cents, ', ' ORDER BY c.farm_name) FROM public.invoices i JOIN public.customers c ON c.id = i.customer_id WHERE c.id IN ('${home}', '${north}') AND i.deleted_at IS NULL;`).trim();
  expect(totals()).toBe(`Home 7500, North 6000`);

  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto(`/invoices/field-app/${invoice}`);
  await expect(page.getByText(/part of a/i).first()).toBeVisible();
  const note = page.getByText(/saving looked the prices up again/);
  const save = async (text: string) => { await page.getByPlaceholder('Printed at top of invoice').fill(text); await page.getByRole('button', { name: 'Save', exact: true }).click(); await expect(page.getByText(/Invoice saved/).first()).toBeVisible(); };

  await save('Only a note');
  await expect(note).toHaveCount(1);
  await expect(note).toContainText(`Invented Mix ${tag} for North ${tag} (invented) was $24.00 per Gal and is now $26.00 per Gal.`);
  await expect(note).not.toContainText('Home');
  expect(totals()).toBe(`Home 7500, North 6500`);
  await page.screenshot({ path: test.info().outputPath('price-note.png'), fullPage: true });

  await expect(page.getByText(/Invoice saved/)).toHaveCount(0, { timeout: 20_000 });
  await save('Another note');
  await expect(note).toHaveCount(1); // the same one: nothing changed this time
  expect(totals()).toBe(`Home 7500, North 6500`);

  // One typed price is for both farms: the box says so, a typed price below cost is refused without sending anyone to it, and the save names both farms.
  await page.getByRole('button', { name: /^Chemicals/ }).or(page.getByRole('tab', { name: /^Chemicals/ })).first().click();
  const price = page.getByTitle(/^(Tier preview|Manual price override)/).first();
  await price.fill('4');
  await expect(page.getByText('For every farm on this invoice')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(`The price of Invented Mix ${tag} is below cost. If it was typed, it is for every farm on that line`).first()).toBeVisible();
  expect(totals()).toBe(`Home 7500, North 6500`);
  await price.fill('34');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const typed = page.getByText(/a typed price is for every farm on the invoice/);
  await expect(typed).toContainText(`for Home ${tag} (invented) was $30.00 per Gal and is now $34.00 per Gal`);
  await expect(typed).toContainText(`for North ${tag} (invented) was $26.00 per Gal and is now $34.00 per Gal`);
  expect(totals()).toBe(`Home 8500, North 8500`);
  await page.screenshot({ path: test.info().outputPath('typed-price-note.png'), fullPage: true });
});
