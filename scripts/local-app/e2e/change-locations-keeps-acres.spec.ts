import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

// Change Locations on a saved field application invoice: fields already on it keep their applied acres, planted acres
// and wind, a field turned off since stays on, and the bill follows the acres actually sprayed. Invented data only.
const login = process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''");

test('adding a field through Change Locations keeps the acres already billed', async ({ page }) => {
  test.setTimeout(180_000);
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${login}';`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  const tag = randomUUID().slice(0, 6).toUpperCase();
  const id = { customer: randomUUID(), alder: randomUUID(), birch: randomUUID(), creek: randomUUID(), old: randomUUID(), product: randomUUID() };
  const name = (field: string) => `${field} ${tag}`;
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${id.customer}','Locations Test Farm ${tag} (invented)',true,1);
    INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state,crop_type) VALUES
      ('${id.alder}','${id.customer}','${name('Alder')}',20,true,'IL','corn'),
      ('${id.birch}','${id.customer}','${name('Birch')}',80,true,'IL','corn'),
      ('${id.creek}','${id.customer}','${name('Creek')}',60,true,'IL','corn'),
      ('${id.old}','${id.customer}','${name('Old')}',90,false,'IL','corn');
    INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup)
      VALUES ('${id.product}','Locations Test Product ${tag}','liquid','Gal','Gal','gal',5,12,13,14,true,false);
    COMMIT;`);

  const locations = JSON.stringify([
    { field_id: id.birch, map_number: 1, total_acres: 80, planted_acres: 78.5, applied_acres: 31.5, crop_type: 'corn', wind_direction: 'NW', sort_order: 0 },
    { field_id: id.creek, map_number: 2, total_acres: 60, planted_acres: 55, applied_acres: 18.5, crop_type: 'corn', wind_direction: 'S', sort_order: 1 },
  ]);
  const chemicals = JSON.stringify([
    { product_id: id.product, description: `Locations Test Product ${tag}`, quantity: 50, unit_size: 'Gal', unit_price_cents: 1200, sort_order: 0, rate_per_acre: 1, rate_unit: 'gal', manual_override: false },
  ]);
  const invoice = localSql(`BEGIN;
    SELECT set_config('request.jwt.claims','{"sub":"${actor}","role":"authenticated"}',true) \\g /dev/null
    SELECT set_config('request.jwt.claim.sub','${actor}',true) \\g /dev/null
    SET LOCAL ROLE authenticated;
    SELECT public.save_field_app_invoice(NULL, jsonb_build_object('invoice_date', current_date, 'salesman_id', '${actor}'),
      '${locations}'::jsonb, '${chemicals}'::jsonb, '${actor}'::uuid, NULL, 'locations-${tag}') -> 'invoice_ids' ->> 0;
    COMMIT;`);
  expect(invoice).toMatch(/^[0-9a-f-]{36}$/);
  localSql(`UPDATE public.fields SET is_active = false WHERE id = '${id.creek}';`);
  const total = () => localSql(`SELECT total_amount_cents FROM public.invoices WHERE id = '${invoice}';`);
  expect(total()).toBe('60000'); // 50 sprayed acres at 1 gal and $12.00

  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/, { timeout: 30_000 });

  await page.goto(`/invoices/field-app/${invoice}`);
  const acres = (field: string) => page.getByRole('row').filter({ hasText: name(field) }).getByRole('spinbutton');
  await expect(acres('Birch')).toHaveValue('31.5');
  await expect(acres('Creek')).toHaveValue('18.5');

  await page.getByRole('button', { name: 'Change Locations' }).click();
  const dialog = page.getByRole('dialog', { name: 'Select Locations' });
  await dialog.getByPlaceholder('Search fields...').fill(tag);
  const listed = (field: string) => dialog.getByRole('row').filter({ hasText: name(field) });
  await expect(listed('Creek').getByRole('checkbox')).toBeChecked(); // turned off, but on this invoice
  await expect(listed('Old')).toHaveCount(0); // turned off and not on it
  await listed('Alder').click();
  await page.screenshot({ path: test.info().outputPath('1-select-locations.png') });
  await dialog.getByRole('button', { name: /^Select/ }).click();
  await expect(dialog).toBeHidden();

  await expect(acres('Birch')).toHaveValue('31.5');
  await expect(acres('Creek')).toHaveValue('18.5');
  await expect(acres('Alder')).toHaveValue('20');
  await page.screenshot({ path: test.info().outputPath('2-after-select.png'), fullPage: true });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(total, { timeout: 30_000 }).toBe('84000'); // 70 acres; the full fields would be 160

  await page.reload();
  await expect(acres('Birch')).toHaveValue('31.5');
  await expect(acres('Creek')).toHaveValue('18.5');
  await expect(acres('Alder')).toHaveValue('20');
  await page.screenshot({ path: test.info().outputPath('3-after-reload.png'), fullPage: true });
  expect(localSql(`SELECT string_agg(concat_ws(' ', f.field_name, l.map_number, l.applied_acres::float, coalesce(l.planted_acres::float::text, '-'),
      coalesce(l.wind_direction, '-')), ', ' ORDER BY l.sort_order)
    FROM public.field_app_locations l JOIN public.fields f ON f.id = l.field_id WHERE l.invoice_id = '${invoice}';`))
    .toBe(`${name('Birch')} 1 31.5 78.5 NW, ${name('Creek')} 2 18.5 55 S, ${name('Alder')} 3 20 - -`);
});
