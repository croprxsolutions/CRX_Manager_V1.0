import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

test('a job on three fields of two farms shows on each field and for each farm', async ({ page }) => {
  const email = process.env.LOCAL_TEST_EMAIL!;
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${email.replaceAll("'", "''")}' AND role = 'admin';`).trim();
  expect(actor).toMatch(/^[0-9a-f-]{36}$/i);
  const [customer, neighbor, record, source, ...fields] = Array.from({ length: 7 }, randomUUID);
  const tag = record.slice(0, 8);
  const acres = [40, 25.5, 10];
  const name = (i: number) => `Invented F${i + 1} ${tag}`;
  try {
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      INSERT INTO public.customers (id, farm_name) VALUES ('${customer}', 'Invented Logbook Farm ${tag}'), ('${neighbor}', 'Invented Neighbor ${tag}');
      ${fields.map((f, i) => `INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES ('${f}', '${i === 2 ? neighbor : customer}', '${name(i)}', 100, true);`).join('\n')}
      INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, field_id, applicator_id,
          application_date, product_data, total_acres, total_volume, total_volume_unit, season, created_by)
        VALUES ('${record}', 'INVENTED-${tag}', 'job', '${source}', '${customer}', '${fields[0]}', '${actor}',
          current_date - 1, '[{"product_name":"Invented product","quantity":75.5,"unit":"Gal"}]', 75.5, 750, 'gal', public.current_season(), '${actor}');
      ${fields.map((f, i) => `INSERT INTO public.application_record_fields (application_record_id, field_id, acres, sort_order) VALUES ('${record}', '${f}', ${acres[i]}, ${i + 1});`).join('\n')}
      COMMIT;`);

    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/login/);
    await page.goto('/reports');
    await page.getByRole('button', { name: 'Application Logbook', exact: true }).click();

    await page.getByRole('button', { name: 'By Field', exact: true }).click();
    await page.getByRole('button', { name: 'Last 30d', exact: true }).click();
    const line = page.getByRole('row').filter({ hasText: `INVENTED-${tag}` });
    for (const [i, field] of fields.entries()) {
      await page.getByLabel('Select field').selectOption(field);
      await expect(line).toHaveCount(1);
      await expect(line.getByRole('cell', { name: name(i), exact: true })).toBeVisible();
      await expect(line.getByRole('cell', { name: String(acres[i]), exact: true })).toBeVisible();
    }
    await expect(page.getByRole('columnheader', { name: 'Volume (whole record)' })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('by-field.png'), fullPage: true });

    await page.getByRole('button', { name: 'By Customer', exact: true }).click();
    // Each farm's list shows only its own part of the record (Mason, 2027-01-01).
    for (const [farm, ...own] of [
      [customer, `Invented Logbook Farm ${tag}`, [0, 1].map((i) => `${name(i)} (${acres[i]} ac)`).join(', '), '65.5', '650.6623 gal'],
      [neighbor, `Invented Neighbor ${tag}`, name(2), '10', '99.3377 gal'],
    ]) {
      await page.getByLabel('Select customer').selectOption(farm);
      await expect(line).toHaveCount(1);
      for (const cell of own) await expect(line.getByRole('cell', { name: cell, exact: true })).toBeVisible();
    }
    await expect(page.getByText('On a spray shared with another farm')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('by-customer.png'), fullPage: true });

    // The Record Book finds it under the neighbor too, and names both farms and every field.
    await page.goto('/application-records');
    await page.getByLabel('Filter by customer').selectOption(neighbor);
    await expect(line.getByRole('cell', { name: `Invented Logbook Farm ${tag}, Invented Neighbor ${tag}`, exact: true })).toBeVisible();
    await expect(line.getByRole('cell', { name: [0, 1, 2].map(name).join(', '), exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('record-book.png'), fullPage: true });

    await page.goto(`/fields/${fields[1]}/dashboard`);
    await expect(page.getByText(`INVENTED-${tag}`).locator('visible=true')).toBeVisible();
    await expect(line.getByRole('cell', { name: '25.5', exact: true })).toBeVisible();
    await expect(page.locator('dl').filter({ hasText: 'Acres Treated' })).toContainText('25.5');
    await page.screenshot({ path: test.info().outputPath('field-dashboard.png'), fullPage: true });
  } finally {
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      DELETE FROM public.application_record_fields WHERE application_record_id = '${record}';
      DELETE FROM public.application_records WHERE id = '${record}';
      DELETE FROM public.fields WHERE customer_id IN ('${customer}', '${neighbor}');
      DELETE FROM public.customers WHERE id IN ('${customer}', '${neighbor}');
      COMMIT;`);
  }
});
