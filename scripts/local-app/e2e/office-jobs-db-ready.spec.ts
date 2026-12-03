import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

// Slice 2 office jobs screen on the DB 2.1 schema (20270413210000): the two read RPCs the screen calls answer with the
// names it expects, and Job Detail still opens, saves and reloads a regular (at-completion) job with its chemical line.
// Source vendors are batch-only (save_job refuses them on at-completion jobs), and the batch switch is off.
test('office jobs screen works on the DB 2.1 schema', async ({ page }) => {
  const email = process.env.LOCAL_TEST_EMAIL!;
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${email.replaceAll("'", "''")}' AND role = 'admin';`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/i);
  const customerVendor = localSql('SELECT id FROM public.vendors WHERE is_customer_source;');
  expect(customerVendor).toMatch(/^[0-9a-f-]{36}$/i);
  const product = localSql('SELECT id FROM public.products ORDER BY created_at LIMIT 1;');
  expect(product).toMatch(/^[0-9a-f-]{36}$/i);
  const [customer, field, job] = [randomUUID(), randomUUID(), randomUUID()];
  const jobNumber = `OJ-${job.slice(0, 6)}`;
  const note = `Invented office jobs note ${job.slice(0, 8)}`;

  let auth: { origin: string; headers: Record<string, string> } | undefined;
  const failures: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!auth && url.pathname.startsWith('/rest/v1/')) {
      const { apikey, authorization } = request.headers();
      if (authorization) auth = { origin: url.origin, headers: { apikey, authorization, 'content-type': 'application/json' } };
    }
  });
  page.on('response', (response) => {
    if (new URL(response.url()).pathname.startsWith('/rest/v1/') && response.status() >= 400) {
      failures.push(`${response.status()} ${new URL(response.url()).pathname}`);
    }
  });

  try {
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      INSERT INTO public.customers (id, farm_name) VALUES ('${customer}', 'Invented Office Jobs Farm');
      INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, total_acres)
        VALUES ('${job}', '${jobNumber}', '${customer}', 'scheduled', current_date, 40);
      INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${field}', '${customer}', 'Invented Office Jobs Field', 40);
      INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${field}', 40, 0);
      INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents,
                                        cost_per_unit_cents, sort_order)
        VALUES ('${job}', '${product}', 40, 'gal', 1, 'gal', 2500, 1500, 0);
      COMMIT;`);

    await page.addLocatorHandler(page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /what's new/i }) }),
      async dialog => { await dialog.getByRole('button', { name: /close|got it/i }).first().click(); });
    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/login/);

    auth = undefined; // only a request made after sign-in carries the office session's token
    await page.goto(`/jobs/${job}`);
    await expect(page.getByText(jobNumber).first()).toBeVisible({ timeout: 20_000 });
    expect(auth?.headers.authorization).toMatch(/^Bearer /);
    expect(auth!.headers.authorization).not.toBe(`Bearer ${auth!.headers.apikey}`); // a user token, not the public key

    // The RPC names and shapes src/lib/jobSourcedFrom.ts reads, asked with the signed-in office token.
    const stockPath = await page.request.post(`${auth!.origin}/rest/v1/rpc/get_new_job_stock_path`, { headers: auth!.headers, data: {} });
    expect(`${stockPath.status()} ${await stockPath.text()}`).toBe('200 "at_completion"');
    const vendors = await page.request.post(`${auth!.origin}/rest/v1/rpc/get_field_vendor_names`, {
      headers: auth!.headers, data: { p_vendor_ids: [customerVendor] },
    });
    expect(vendors.status()).toBe(200);
    expect(await vendors.json()).toEqual([{ id: customerVendor, name: 'Customer', archived: false }]);

    // Save and reload through the screen.
    await page.getByPlaceholder('Job notes...').fill(note);
    const saved = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/rpc/save_job'));
    await page.getByRole('button', { name: 'Save Changes' }).click();
    const saveResponse = await saved;
    expect(`${saveResponse.status()} ${saveResponse.ok() ? '' : await saveResponse.text()}`).toBe('200 ');
    await expect.poll(() => localSql(`SELECT notes FROM public.jobs WHERE id = '${job}';`), { timeout: 20_000 }).toBe(note);
    await page.reload();
    await expect(page.getByPlaceholder('Job notes...')).toHaveValue(note, { timeout: 20_000 });
    expect(localSql(`SELECT count(*) FROM public.job_chemicals WHERE job_id = '${job}' AND source_vendor_id IS NULL AND price_per_unit_cents = 2500;`)).toBe('1');
    expect(localSql(`SELECT stock_path FROM public.jobs WHERE id = '${job}';`)).toBe('at_completion');
    expect(failures).toEqual([]);
  } finally {
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM public.job_chemicals WHERE job_id = '${job}';
      DELETE FROM public.job_fields WHERE job_id = '${job}';
      DELETE FROM public.jobs WHERE id = '${job}';
      DELETE FROM public.fields WHERE id = '${field}';
      DELETE FROM public.customers WHERE id = '${customer}';
      COMMIT;`);
  }
});
