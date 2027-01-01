import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// Split Billing took a tank-stock job and then refused the save with a code. It now says at once that the job is not billed there,
// and takes an ordinary job as before. Invented data only, removed afterwards.
const email = process.env.LOCAL_TEST_EMAIL!;
const login = email.replaceAll("'", "''");
const asOwner = (sql: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`);

async function pick(page: Page, box: string, text: string) {
  await page.getByRole('combobox', { name: box }).fill(text);
  await page.getByRole('option', { name: new RegExp(text) }).click();
}

test('Split Billing does not take a tank-stock job, and says so at once', async ({ page }) => {
  test.setTimeout(180_000);
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${login}';`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  const before = localSql(`SELECT quote_nullable(setting_value) FROM public.app_settings WHERE setting_key = 'per_line_split_billing_enabled';`);
  const setSplitBilling = (value: string) => asOwner(`INSERT INTO public.app_settings(setting_key,setting_value) VALUES ('per_line_split_billing_enabled',${value})
    ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value;`);
  const id = { customer: randomUUID(), field: randomUUID(), closedTank: randomUUID(), closedPlain: randomUUID() };
  const tag = id.closedTank.slice(0, 6).toUpperCase();
  const number = { closedTank: `TD-${tag}-CLOSED`, closedPlain: `TD-${tag}-DONE` };
  const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

  try {
    setSplitBilling(`'true'`);
    const job = (key: 'closedTank' | 'closedPlain', path: string) =>
      `('${id[key]}','${number[key]}','${id.customer}',current_date,'completed','${actor}',40,'${actor}',public.compute_season(current_date),'${path}')`;
    asOwner(`INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${id.customer}','Dead End Farm ${tag} (invented)',true,1);
      INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${id.field}','${id.customer}','Dead End Field ${tag}',40,true,'IA');
      INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,total_acres,created_by,season,stock_path) VALUES
        ${job('closedTank', 'batch')},${job('closedPlain', 'at_completion')};
      INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${id.closedTank}','${id.field}',40,0),('${id.closedPlain}','${id.field}',40,0);`);

    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.locator('button[type="submit"]').click();
    await expect(page).not.toHaveURL(/login/);

    await page.goto('/split-billing/new');
    await pick(page, 'Source job', number.closedTank);
    await expect(page.getByText(`Job ${number.closedTank} takes its stock from the tank, so it is not billed here`)).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Source job' })).toHaveValue('');
    await shot('01-split-billing');
    await page.getByRole('link', { name: `Open job ${number.closedTank}` }).click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${id.closedTank}`));

    // An older screen, or a list that does not say, can still pick it: the refused save then speaks plainly and saves nothing.
    await page.route('**/rest/v1/jobs?*', async (route) => {
      const reply = await route.fetch();
      await route.fulfill({ response: reply, body: (await reply.text()).replaceAll('"stock_path":"batch"', '"stock_path":"at_completion"') });
    });
    await page.goto('/split-billing/new');
    await pick(page, 'Source job', number.closedTank);
    await pick(page, 'Add a field', `Dead End Field ${tag}`);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByLabel('Applied acres').fill('40');
    await page.getByRole('button', { name: /Resolve default split/ }).click();
    await expect(page.getByText(/Default split resolved/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Flat fee' }).click();
    await page.getByLabel('Description', { exact: true }).fill('Invented fee');
    await page.getByLabel('Amount ($)').fill('10.00');
    await page.getByRole('button', { name: /^Save/ }).first().click();
    await expect(page.getByText(/so it is not billed here/).first()).toBeVisible();
    await expect(page.getByText(/BATCH_JOB/)).toHaveCount(0);
    await shot('02-split-billing-refused');
    expect(localSql(`SELECT count(*) FROM public.invoices WHERE customer_id = '${id.customer}';`)).toBe('0');
    await page.unroute('**/rest/v1/jobs?*');

    await page.goto('/split-billing/new');
    await pick(page, 'Source job', number.closedPlain);
    await expect(page.getByRole('combobox', { name: 'Source job' })).toHaveValue(new RegExp(number.closedPlain));
    await expect(page.getByText(/so it is not billed here/)).toHaveCount(0);

    setSplitBilling(`'false'`);
    await page.goto('/split-billing/new');
    await expect(page.getByText(/This feature is turned off, and there is no switch for it in the app/)).toBeVisible();
  } finally {
    if (before) setSplitBilling(before);
    else asOwner(`DELETE FROM public.app_settings WHERE setting_key = 'per_line_split_billing_enabled';`);
    const jobs = `('${id.closedTank}','${id.closedPlain}')`;
    asOwner(`DELETE FROM public.job_fields WHERE job_id IN ${jobs}; DELETE FROM public.jobs WHERE id IN ${jobs};
      DELETE FROM public.fields WHERE id = '${id.field}'; DELETE FROM public.customers WHERE id = '${id.customer}';`);
  }
});
