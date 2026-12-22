import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// #2717 proof: the inline Watchdog banner on each screen that shows it, and Reconcile during a recheck. Invented data only.
const [customer, field, job, invoice, fieldInvoice, stock] = Array.from({ length: 6 }, () => randomUUID());
const [invoiceFlag, secondFlag, fieldFlag, replacementFlag] = Array.from({ length: 4 }, () => randomUUID());
const tag = job.slice(0, 6);
const dismissRpc = '**/rest/v1/rpc/dismiss_watchdog_flag';
const invoiceFlagSql = (id: string, invoiceId: string, message: string) => `INSERT INTO public.watchdog_flags
  (id, flag_type, severity, entity_type, entity_id, invoice_id, message)
  VALUES ('${id}', 'double_bill', 'warning', 'invoice', '${invoiceId}', '${invoiceId}', '${message}');`;
const saved = (flagWhere: string) => localSql(`SELECT count(*) || ':' || coalesce(string_agg(d.resolution, ','), '')
  FROM public.watchdog_flag_dismissals d JOIN public.watchdog_flags f ON f.id = d.flag_id WHERE ${flagWhere};`);
const choose = async (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();

test.beforeAll(() => {
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${customer}', 'Invented Watchdog Farm ${tag}', true);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${field}', '${customer}', 'Invented Watchdog Field', 40);
    INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, total_acres, applied_acres)
      VALUES ('${job}', 'WD-${tag}', '${customer}', 'completed', current_date, 40, 80);
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${field}', 40, 0);
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
      SELECT v.id::uuid, v.number, '${customer}', v.kind, 'draft', current_date, current_date + 30, 10000, a.id
      FROM (VALUES ('${invoice}', 'WD-C-${tag}', 'misc_charge'), ('${fieldInvoice}', 'WD-F-${tag}', 'field_application')) v(id, number, kind)
      CROSS JOIN (SELECT id FROM public.profiles WHERE role = 'admin' ORDER BY created_at LIMIT 1) a;
    INSERT INTO public.inventory (id, product_id, location, quantity_available)
      SELECT '${stock}', id, 'Invented Dock ${tag}', -5 FROM public.products WHERE inventory_unit IS NOT NULL ORDER BY created_at LIMIT 1;
    ${invoiceFlagSql(invoiceFlag, invoice, `Invented invoice flag ${tag}`)}
    ${invoiceFlagSql(secondFlag, invoice, `Invented second flag ${tag}`)}
    ${invoiceFlagSql(fieldFlag, fieldInvoice, `Invented field flag ${tag}`)}
    COMMIT;`);
});

test.afterAll(() => {
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    DELETE FROM public.activity_feed WHERE related_entity_type = 'watchdog_flag' AND related_entity_id IN (SELECT id
      FROM public.watchdog_flags WHERE job_id = '${job}' OR invoice_id IN ('${invoice}', '${fieldInvoice}'));
    DELETE FROM public.watchdog_flag_dismissals WHERE flag_id IN (SELECT id FROM public.watchdog_flags
      WHERE job_id = '${job}' OR invoice_id IN ('${invoice}', '${fieldInvoice}'));
    DELETE FROM public.watchdog_flags WHERE job_id = '${job}' OR invoice_id IN ('${invoice}', '${fieldInvoice}');
    DELETE FROM public.invoices WHERE id IN ('${invoice}', '${fieldInvoice}');
    DELETE FROM public.inventory_transactions WHERE to_location = 'Invented Dock ${tag}';
    DELETE FROM public.inventory WHERE id = '${stock}';
    DELETE FROM public.job_fields WHERE job_id = '${job}';
    DELETE FROM public.jobs WHERE id = '${job}';
    DELETE FROM public.fields WHERE id = '${field}';
    DELETE FROM public.customers WHERE id = '${customer}';
    COMMIT;`);
});

test.beforeEach(async ({ page }) => {
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
});

test('job: a saved dismissal with a lost reply settles on the first choice', async ({ page }) => {
  await page.goto(`/jobs/${job}`);
  const flag = page.getByText(new RegExp(`Job WD-${tag} applied acres`));
  await expect(flag).toBeVisible({ timeout: 20_000 });
  await choose(page, 'Dismiss');
  await page.route(dismissRpc, async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await choose(page, 'Looks fine');
  await expect(page.getByText('Could not confirm the flag was dismissed. Try again.')).toBeVisible();
  await expect(flag).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('job-lost-reply.png') });
  await choose(page, 'Needs fix');
  await expect(page.getByText('Your first choice, "Looks fine", was already saved for this flag.')).toBeVisible();
  await expect(flag).toBeHidden();
  expect(saved(`f.job_id = '${job}'`)).toBe('1:looks_fine');
  await page.reload();
  await expect(page.getByText(`WD-${tag}`).first()).toBeVisible({ timeout: 20_000 });
  await expect(flag).toBeHidden();
});

test('invoice: choices close during a hung save, and a late save says so', async ({ page }) => {
  await page.goto(`/invoices/${invoice}`);
  const flag = page.getByText(`Invented second flag ${tag}`);
  await expect(flag).toBeVisible({ timeout: 20_000 });
  const item = page.locator('div.bg-amber-50').filter({ has: flag });
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  await page.route(dismissRpc, async (route) => { await held; await route.continue(); }, { times: 1 });
  await item.getByRole('button', { name: 'Dismiss' }).click();
  await item.getByRole('button', { name: 'Looks fine' }).click();
  await item.getByRole('button', { name: 'Cancel' }).click();
  await expect(item.getByText('Your choice is still being saved…')).toBeVisible();
  release();
  await expect(page.getByText('The flag you closed was dismissed. Closing the choices did not undo it.')).toBeVisible();
  await expect(flag).toBeHidden();
  expect(saved(`f.id = '${secondFlag}'`)).toBe('1:looks_fine');
});

test('invoice: a dismissal that never reached the server is retried once', async ({ page }) => {
  await page.goto(`/invoices/${invoice}`);
  const flag = page.getByText(`Invented invoice flag ${tag}`);
  await expect(flag).toBeVisible({ timeout: 20_000 });
  const item = page.locator('div.bg-amber-50').filter({ has: flag });
  await item.getByRole('button', { name: 'Dismiss' }).click();
  await page.route(dismissRpc, (route) => route.abort(), { times: 1 });
  await item.getByRole('button', { name: 'Needs fix' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Could not confirm the flag was dismissed. Try again.')).toBeVisible();
  await expect(item.getByRole('button', { name: 'Needs fix' })).toBeFocused();
  expect(saved(`f.id = '${invoiceFlag}'`)).toBe('0:');
  await page.keyboard.press('Enter');
  await expect(flag).toBeHidden();
  expect(saved(`f.id = '${invoiceFlag}'`)).toBe('1:needs_fix');
});

test('field invoice: a flag replaced by a recheck shows its replacement', async ({ page }) => {
  await page.goto(`/invoices/field-app/${fieldInvoice}`);
  await expect(page.getByText(`Invented field flag ${tag}`)).toBeVisible({ timeout: 20_000 });
  localSql(`DELETE FROM public.watchdog_flags WHERE id = '${fieldFlag}';
    ${invoiceFlagSql(replacementFlag, fieldInvoice, `Rechecked field flag ${tag}`)}`);
  await choose(page, 'Dismiss');
  await choose(page, 'Looks fine');
  await expect(page.getByText(/so it was not dismissed/)).toBeVisible();
  await expect(page.getByText(`Rechecked field flag ${tag}`)).toBeVisible();
  await expect(page.getByText(`Invented field flag ${tag}`)).toBeHidden();
  await page.screenshot({ path: test.info().outputPath('field-replaced.png') });
  await choose(page, 'Dismiss');
  await choose(page, 'Looks fine');
  await expect(page.getByText(`Rechecked field flag ${tag}`)).toBeHidden();
  expect(saved(`f.id = '${replacementFlag}'`)).toBe('1:looks_fine');
});

test('cleanup: the server refuses a changed balance, and Reconcile waits for a recheck', async ({ page }) => {
  let sent = 0;
  page.on('request', (request) => { if (request.url().endsWith('/rpc/reconcile_negative_inventory')) sent += 1; });
  const onHand = () => localSql(`SELECT trim_scale(quantity_available) FROM public.inventory WHERE id = '${stock}';`);
  await page.goto('/integrity?tab=cleanup');
  const row = page.getByRole('row').filter({ hasText: `Invented Dock ${tag}` });
  await expect(row).toContainText('-5', { timeout: 20_000 });
  await row.getByRole('spinbutton').fill('0');
  await row.getByRole('textbox').fill('Invented count');
  const reconcile = row.getByRole('button', { name: 'Reconcile' });

  localSql(`UPDATE public.inventory SET quantity_available = -3 WHERE id = '${stock}';`);
  await reconcile.click();
  await expect(page.getByText(/Stock changed since you opened this \(now -3\)/)).toBeVisible();
  await expect(row).toContainText('-3');
  await expect(reconcile).not.toHaveAttribute('aria-disabled');
  expect([sent, onHand()]).toEqual([1, '-3']);

  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  await page.route('**/rest/v1/inventory?*', async (route) => { await held; await route.continue(); });
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(reconcile).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByText(/Stock changed since you opened this/)).toBeHidden(); // that message covers the button
  await reconcile.click({ force: true });
  await expect(page.getByText('The stock is being rechecked. When it finishes, check the new balance before you reconcile.')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('cleanup-recheck.png') });
  expect([sent, onHand()]).toEqual([1, '-3']);
  // The read never answers: after 10 seconds staff can press again, and the held read is let go later.
  await expect(page.getByText(/The recheck is taking a long time/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Refresh again' })).toBeEnabled();
  await page.screenshot({ path: test.info().outputPath('cleanup-hung.png') });
  release();
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible();
  await expect(reconcile).not.toHaveAttribute('aria-disabled');
  await reconcile.click();
  await expect(row).toHaveCount(0);
  expect([sent, onHand()]).toEqual([2, '0']);
});
