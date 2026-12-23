import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

// #4013, in a real browser against the real save function: the lot editor refuses a row that needs a lot number and
// changes nothing, saves once the number is there, ignores an untouched new row, and deletes only with the trash button.
// Invented data, removed at the end.
const email = process.env.LOCAL_TEST_EMAIL!;

test('a lot row without a lot number is refused, never dropped', async ({ page }) => {
  test.setTimeout(180_000);
  const run = randomUUID().slice(0, 6).toUpperCase();
  const id = { customer: randomUUID(), productA: randomUUID(), productB: randomUUID(), record: randomUUID(), source: randomUUID() };
  const recordNumber = `LOT-${run}`;
  const productA = `Lot Test Herbicide ${run}`;
  const productB = `Lot Test Adjuvant ${run}`;
  const savedLot = `SAVED-${run}`;
  const lots = () => localSql(`SELECT COALESCE(string_agg(lot_number || ':' || COALESCE(quantity_from_lot::text, '-') || ':' || COALESCE(unit, '-'), ',' ORDER BY lot_number), 'none')
    FROM public.application_record_lots WHERE application_record_id='${id.record}';`);
  const productData = JSON.stringify([[id.productA, productA], [id.productB, productB]].map(([product_id, product_name]) => (
    { product_id, product_name, quantity: 10, unit: 'gal', rate_per_acre: null, rate_unit: null, epa_registration: null, is_rup: false })));

  try {
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${id.customer}','Lot Test Farm ${run} (invented)',true,1);
      INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup)
        VALUES ('${id.productA}','${productA}','liquid','Gal','Gal','gal',5,12,13,14,true,false),
               ('${id.productB}','${productB}','liquid','Gal','Gal','gal',5,12,13,14,true,false);
      INSERT INTO public.application_records(id,record_number,source_type,source_id,customer_id,application_date,season,product_data)
        VALUES ('${id.record}','${recordNumber}','job','${id.source}','${id.customer}',current_date,public.compute_season(current_date),'${productData}'::jsonb);
      INSERT INTO public.application_record_lots(application_record_id,product_id,lot_number) VALUES ('${id.record}','${id.productA}','${savedLot}');
      COMMIT;`);
    expect(lots()).toBe(`${savedLot}:-:-`);

    await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.locator('button[type="submit"]').click();
    await expect(page).not.toHaveURL(/login/);

    let saves = 0;
    page.on('request', (r) => { if (r.url().includes('/rpc/set_application_record_lots')) saves += 1; });
    const dialog = page.getByRole('dialog');
    const openEditor = async () => {
      await page.goto('/application-records');
      await page.getByPlaceholder('Search records...').fill(recordNumber);
      await page.getByRole('button', { name: 'Lots', exact: true }).filter({ visible: true }).click();
      await expect(dialog.getByRole('button', { name: 'Add lot' })).toHaveCount(2);
    };
    const numberA = dialog.getByLabel(`Lot number for ${productA}`);
    const numberB = dialog.getByLabel(`Lot number for ${productB}`);
    const quantityB = dialog.getByLabel(`Quantity from lot for ${productB}`);
    const save = dialog.getByRole('button', { name: 'Save lots' });

    // A saved lot with no quantity has its number cleared, and a new row gets only a quantity: both refused, both named.
    await openEditor();
    await numberA.fill('');
    await dialog.getByRole('button', { name: 'Add lot' }).nth(1).click();
    await quantityB.fill('2.5');
    await save.click();
    const message = page.getByRole('alert').filter({ hasText: productA });
    await expect(message).toContainText(productB);
    await expect(numberA).toHaveAttribute('aria-invalid', 'true');
    await expect(numberB).toHaveAttribute('aria-invalid', 'true');
    await expect(quantityB).toHaveValue('2.5');
    await page.screenshot({ path: test.info().outputPath('refused.png') });
    expect(saves).toBe(0);
    expect(lots()).toBe(`${savedLot}:-:-`);

    // Fill in both numbers, add a row nobody touches, and save once.
    await numberA.fill(savedLot);
    await expect(numberA).not.toHaveAttribute('aria-invalid', 'true');
    await numberB.fill(`NEW-${run}`);

    // A half-typed quantity shows on screen but reads as empty: refused, not saved without it.
    await quantityB.fill('');
    await quantityB.pressSequentially('1e');
    await save.click();
    await expect(page.getByRole('alert').filter({ hasText: 'not a complete number' })).toBeVisible();
    expect(saves).toBe(0);
    expect(lots()).toBe(`${savedLot}:-:-`);
    await quantityB.press('Backspace');
    await quantityB.press('Backspace');
    await quantityB.fill('2.5');

    await dialog.getByRole('button', { name: 'Add lot' }).nth(0).click();
    await save.click();
    await expect(dialog).toHaveCount(0);
    expect(saves).toBe(1);
    expect(lots()).toBe(`NEW-${run}:2.5:-,${savedLot}:-:-`);

    // A recall search finds the application by the lot that was typed in after the refusal.
    await page.goto('/lot-trace');
    await page.locator('#lot-trace-input').fill(`NEW-${run}`);
    await page.locator('#lot-trace-input').press('Enter');
    await expect(page.getByText(recordNumber).filter({ visible: true }).first()).toBeVisible();

    // The trash button still deletes on purpose.
    await openEditor();
    await expect(numberA).toHaveValue(savedLot);
    await dialog.getByRole('button', { name: `Remove lot 1 for ${productA}` }).click();
    await save.click();
    await expect(dialog).toHaveCount(0);
    expect(lots()).toBe(`NEW-${run}:2.5:-`);
  } finally {
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM public.application_record_lots WHERE application_record_id='${id.record}';
      DELETE FROM public.application_records WHERE id='${id.record}';
      DELETE FROM public.products WHERE id IN ('${id.productA}','${id.productB}');
      DELETE FROM public.customers WHERE id='${id.customer}'; COMMIT;`);
  }
});
