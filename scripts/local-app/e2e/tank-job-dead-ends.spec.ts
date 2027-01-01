import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// The dead ends a person met on a tank-stock job: My Day offered Complete Job (the database refuses it) with a wrong reason and
// no way to the work entry page, the tank pages had no menu link, and Split Billing took the job and then refused the save with a
// code. Ordinary jobs keep their buttons. Invented data only, removed afterwards; the local login plays each role and is put back.
const email = process.env.LOCAL_TEST_EMAIL!;
const login = email.replaceAll("'", "''");
const asOwner = (sql: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`);

async function pick(page: Page, box: string, text: string) {
  await page.getByRole('combobox', { name: box }).fill(text);
  await page.getByRole('option', { name: new RegExp(text) }).click();
}

test('a tank-stock job leads crew and office to where it is worked and billed', async ({ page }) => {
  test.setTimeout(180_000);
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${login}';`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  const startRole = localSql(`SELECT role FROM public.profiles WHERE id = '${actor}';`);
  const setRole = (role: string) => asOwner(`UPDATE public.profiles SET role = '${role}' WHERE id = '${actor}';`);
  const settings = ['field_batch_stock_enabled', 'per_line_split_billing_enabled'] as const;
  const before = settings.map((key) => localSql(`SELECT quote_nullable(setting_value) FROM public.app_settings WHERE setting_key = '${key}';`));
  const set = (key: typeof settings[number], value: string) => asOwner(`INSERT INTO public.app_settings(setting_key,setting_value) VALUES ('${key}',${value})
    ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value;`);
  const id = { customer: randomUUID(), field: randomUUID(), tank: randomUUID(), plain: randomUUID(), closedTank: randomUUID(), closedPlain: randomUUID() };
  const tag = id.tank.slice(0, 6).toUpperCase();
  const number = { tank: `TD-${tag}-OPEN`, plain: `TD-${tag}-PLAIN`, closedTank: `TD-${tag}-CLOSED`, closedPlain: `TD-${tag}-DONE` };
  const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });
  const menu = page.getByRole('navigation', { name: 'Main navigation' });
  const card = (job: string) => page.getByRole('button', { name: new RegExp(job) }).locator('..');

  // Open tank jobs another spec left behind would show the menu links too soon: out of sight for this test, then put back.
  const setAside = localSql(`SELECT string_agg(quote_literal(id), ',') FROM public.jobs
    WHERE stock_path = 'batch' AND status IN ('scheduled','in_progress') AND deleted_at IS NULL;`);

  try {
    set('field_batch_stock_enabled', `'false'`);
    set('per_line_split_billing_enabled', `'true'`);
    const job = (key: 'tank' | 'plain' | 'closedTank' | 'closedPlain', status: string, path: string) =>
      `('${id[key]}','${number[key]}','${id.customer}',current_date,'${status}','${actor}',40,'${actor}',public.compute_season(current_date),'${path}')`;
    asOwner(`INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${id.customer}','Dead End Farm ${tag} (invented)',true,1);
      INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${id.field}','${id.customer}','Dead End Field ${tag}',40,true,'IA');
      INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,total_acres,created_by,season,stock_path) VALUES
        ${job('plain', 'in_progress', 'at_completion')},${job('closedTank', 'completed', 'batch')},${job('closedPlain', 'completed', 'at_completion')};
      INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${id.plain}','${id.field}',40,0),('${id.closedTank}','${id.field}',40,0),('${id.closedPlain}','${id.field}',40,0);`);
    if (setAside) asOwner(`UPDATE public.jobs SET deleted_at = now() WHERE id IN (${setAside});`);

    // ---- Crew: no tank work, no menu links; the ordinary job keeps Complete Job ----
    setRole('applicator');
    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.locator('button[type="submit"]').click();
    await expect(page).not.toHaveURL(/login/);
    await page.goto('/field');
    await expect(card(number.plain).getByRole('button', { name: 'Complete Job' })).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    await expect(menu.getByRole('link', { name: 'My Field Work' })).toHaveCount(0);

    // ---- A tank-stock job is open: its card and the menu lead to the tank pages ----
    asOwner(`INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,total_acres,created_by,season,stock_path) VALUES ${job('tank', 'in_progress', 'batch')};
      INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${id.tank}','${id.field}',40,0);`);
    // The app was already open: a minute later, coming back to the window shows the link, without a reload.
    await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 61_000; window.dispatchEvent(new Event('focus')); });
    await expect(menu.getByRole('link', { name: 'My Field Work' })).toBeVisible();
    // Without the answer that marks it as a tank job: the refusal then gives the true reason and mends the card.
    await page.route('**/rest/v1/rpc/get_field_job_work', (route) => route.abort());
    await page.reload();
    await card(number.tank).getByRole('button', { name: 'Complete Job' }).first().click();
    await card(number.tank).getByRole('spinbutton').first().waitFor();
    await card(number.tank).getByRole('button', { name: 'Complete Job' }).last().click();
    await page.unroute('**/rest/v1/rpc/get_field_job_work');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Complete', exact: true }).click();
    await expect(page.getByText(/This job takes its stock from the tank, so it is not completed here/).first()).toBeVisible();
    await expect(page.getByText(/split with another/)).toHaveCount(0);
    await shot('01-refusal-true-reason');
    expect(localSql(`SELECT status FROM public.jobs WHERE id = '${id.tank}';`)).toBe('in_progress');

    await page.reload();
    await expect(card(number.tank).getByRole('link', { name: 'Record Field Work' })).toBeVisible();
    await expect(card(number.tank).getByRole('button', { name: 'Complete Job' })).toHaveCount(0);
    await expect(card(number.plain).getByRole('button', { name: 'Complete Job' })).toBeVisible();
    await expect(menu.getByRole('link', { name: 'My Field Work' })).toBeVisible();
    await expect(menu.getByRole('link', { name: 'Mixer Tablet' })).toBeVisible();
    await shot('02-my-day');
    await page.setViewportSize({ width: 375, height: 812 });
    await shot('03-my-day-phone');
    await card(number.tank).getByRole('link', { name: 'Record Field Work' }).click();
    await expect(page).toHaveURL(new RegExp(`/applicator-phone\\?job=${id.tank}`));
    await expect(page.getByRole('heading', { name: number.tank })).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp(`Dead End Field ${tag}`) })).toBeVisible();
    await shot('04-work-entry-page-phone');
    await page.setViewportSize({ width: 1280, height: 900 });
    await menu.getByRole('link', { name: 'Mixer Tablet' }).click();
    await expect(page.getByLabel(`Mix for ${number.tank}`)).toBeVisible();

    // ---- Office: Split Billing says at once where the tank-stock job is billed, and takes the ordinary one ----
    setRole('admin');
    await page.goto('/split-billing/new');
    await pick(page, 'Source job', number.closedTank);
    await expect(page.getByText(`Job ${number.closedTank} takes its stock from the tank, so it is not billed here`)).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Source job' })).toHaveValue('');
    await shot('05-split-billing');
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
    await shot('06-split-billing-refused');
    expect(localSql(`SELECT count(*) FROM public.invoices WHERE customer_id = '${id.customer}';`)).toBe('0');
    await page.unroute('**/rest/v1/jobs?*');

    await page.goto('/split-billing/new');
    await pick(page, 'Source job', number.closedPlain);
    await expect(page.getByRole('combobox', { name: 'Source job' })).toHaveValue(new RegExp(number.closedPlain));
    await expect(page.getByText(/so it is not billed here/)).toHaveCount(0);

    set('per_line_split_billing_enabled', `'false'`);
    await page.goto('/split-billing/new');
    await expect(page.getByText(/This feature is turned off, and there is no switch for it in the app/)).toBeVisible();
  } finally {
    setRole(startRole);
    if (setAside) asOwner(`UPDATE public.jobs SET deleted_at = NULL WHERE id IN (${setAside});`);
    settings.forEach((key, i) => { if (before[i]) set(key, before[i]); else asOwner(`DELETE FROM public.app_settings WHERE setting_key = '${key}';`); });
    const jobs = `('${id.tank}','${id.plain}','${id.closedTank}','${id.closedPlain}')`;
    asOwner(`DELETE FROM public.job_fields WHERE job_id IN ${jobs}; DELETE FROM public.jobs WHERE id IN ${jobs};
      DELETE FROM public.fields WHERE id = '${id.field}'; DELETE FROM public.customers WHERE id = '${id.customer}';`);
  }
});
