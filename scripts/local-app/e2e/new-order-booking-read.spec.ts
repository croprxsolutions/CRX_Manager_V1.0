import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// The New Order page's booking read (src/lib/openBookings.ts), run by the real page code against the real
// database, as an admin and as a sales rep: only products with something left to draw count as booked.
const run = Date.now();
const customerId = randomUUID();
const open = randomUUID();
const products = { undrawn: randomUUID(), drawnOut: randomUUID(), crumbLeft: randomUUID() };

test.beforeAll(() => {
  const jobId = randomUUID();
  const quote = (id: string, status: string, deleted: string) => {
    const section = randomUUID();
    const line = (product: string, units: number) => `INSERT INTO public.quote_items (quote_id, section_id, product_id, total_units_needed)
      VALUES ('${id}', '${section}', '${product}', ${units});`;
    return `INSERT INTO public.quotes (id, quote_number, customer_id, created_by, tier, status, deleted_at)
        SELECT '${id}', 'QT-BR-${run}-${status}${deleted === 'NULL' ? '' : '-deleted'}', '${customerId}', id, 1, '${status}', ${deleted}
        FROM public.profiles WHERE email = '${process.env.LOCAL_TEST_EMAIL}';
      INSERT INTO public.quote_sections (id, quote_id, section_name) VALUES ('${section}', '${id}', 'Invented');
      ${line(products.undrawn, 10)} ${line(products.drawnOut, 6)} ${line(products.drawnOut, 4.3)} ${line(products.crumbLeft, 10)}`;
  };
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, assigned_tier, default_commission_split)
      VALUES ('${customerId}', 'Booking Read Farm ${run} (invented)', 1, '{"splits":[]}');
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, is_active) VALUES
      ${Object.entries(products).map(([name, id]) => `('${id}', 'Booking Read ${name} ${run} (invented)', 'liquid', 'Gal', 'Gal', true)`).join(', ')};
    ${quote(open, 'sent', 'NULL')} ${quote(randomUUID(), 'draft', 'NULL')} ${quote(randomUUID(), 'sent', 'now()')}
    INSERT INTO public.jobs (id, job_number, customer_id, job_date) VALUES ('${jobId}', 'JOB-BR-${run}', '${customerId}', current_date);
    INSERT INTO public.quote_product_draws (quote_id, product_id, quantity_drawn) VALUES
      ('${open}', '${products.drawnOut}', 4.1), ('${open}', '${products.crumbLeft}', 9.99);
    INSERT INTO public.job_product_draws (job_id, quote_id, product_id, quantity_drawn) VALUES ('${jobId}', '${open}', '${products.drawnOut}', 6.2);
    COMMIT;`);
});

async function readBookings(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.fill('#email', email);
  await page.fill('#password', password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  const answer = page.waitForResponse((r) => r.url().includes('/rest/v1/quotes?') && r.url().includes(customerId));
  const bookings = page.evaluate(async (id) => {
    const module = '/src/lib/openBookings.ts';
    return (await import(/* @vite-ignore */ module)).fetchOpenBookings(id, true);
  }, customerId);
  expect((await answer).status()).toBe(200);
  return bookings;
}

for (const role of ['admin', 'sales rep'] as const) {
  test(`${role}: a booking counts only the products with something left to draw`, async ({ page }) => {
    const key = role === 'admin' ? 'TEST' : 'REP';
    const bookings = await readBookings(page, process.env[`LOCAL_${key}_EMAIL`]!, process.env[`LOCAL_${key}_PASSWORD`]!);
    expect(bookings).toHaveLength(1);
    expect(bookings[0].quote_number).toBe(`QT-BR-${run}-sent`);
    expect([...bookings[0].product_ids].sort()).toEqual([products.undrawn, products.crumbLeft].sort());
  });
}
