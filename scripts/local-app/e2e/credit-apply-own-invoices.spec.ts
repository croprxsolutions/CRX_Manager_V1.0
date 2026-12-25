import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

/** Apply credit: a sales rep sees and can use it only under their own name (20270430010200). Invented data only. */
test('a sales rep applies credits only on their own invoices, and an admin on any', async ({ page, browser, baseURL }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(150_000);
  const [rep, otherRep, farm, own, typed, ownMemo, otherMemo] = Array.from({ length: 7 }, () => randomUUID());
  const tag = own.slice(0, 8);
  const email = (id: string) => `${id}@fixture.example.test`;
  const seededEmail = process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''");
  const admin = localSql(`SELECT id FROM public.profiles WHERE email = '${seededEmail}' AND role = 'admin';`);
  expect(admin).toMatch(/^[0-9a-f-]{36}$/);

  const user = (id: string) => `INSERT INTO auth.users (id, instance_id, email, encrypted_password, aud, role, email_confirmed_at,
      confirmation_token, recovery_token, email_change, email_change_token_new, raw_user_meta_data, created_at, updated_at)
    SELECT '${id}', instance_id, '${email(id)}', encrypted_password, aud, role, now(), '', '', '', '',
      '{"role":"sales_rep"}'::jsonb, now(), now() FROM auth.users WHERE id = '${admin}';`;
  const invoice = (id: string, number: string, type: string, cents: number, createdBy: string, salesman: string) => `
    ('${id}', '${number}-${tag}', '${farm}', '${type}', 'posted', CURRENT_DATE, CURRENT_DATE + 30, ${cents}, '${createdBy}', '${salesman}', '${admin}', now())`;
  localSql(`BEGIN; ${user(rep)} ${user(otherRep)}
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${farm}', 'Invented Credit Farm ${tag}', true);
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date,
      total_amount_cents, created_by, salesman_id, posted_by, posted_at) VALUES
      ${invoice(own, 'OWN', 'misc_charge', 30000, admin, rep)}, ${invoice(typed, 'TYPED', 'misc_charge', 30000, rep, otherRep)},
      ${invoice(ownMemo, 'CREDIT-OWN', 'credit_memo', -10000, admin, rep)}, ${invoice(otherMemo, 'CREDIT-OTHER', 'credit_memo', -10000, rep, otherRep)};
    COMMIT;`);
  const setSalesman = (id: string, salesman: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.invoices SET salesman_id = '${salesman}' WHERE id = '${id}'; COMMIT;`);
  const applied = (id: string) => localSql(`SELECT credit_applied_cents FROM public.invoices WHERE id = '${id}';`);

  const signIn = async (target: Page, address: string) => {
    await target.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
    await target.goto('/login');
    await target.locator('#email').fill(address);
    await target.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await target.getByRole('button', { name: /sign in/i }).click();
    await expect(target).not.toHaveURL(/login/);
  };
  const open = async (target: Page, id: string, number: string) => {
    await target.goto(`/invoices/${id}`);
    await expect(target.getByRole('heading', { name: new RegExp(`${number}-${tag}`) }).first()).toBeVisible();
  };
  const applyButton = (target: Page) => target.getByRole('button', { name: 'Apply credit…' });

  const adminContext = await browser.newContext({ baseURL });
  try {
    await signIn(page, email(rep));

    // Typed by this rep, but another rep is the salesperson: readable, no Apply credit anywhere.
    await open(page, typed, 'TYPED');
    await expect(page.getByRole('button', { name: 'Print…' })).toBeVisible();
    await expect(applyButton(page)).toHaveCount(0);
    const more = page.getByRole('button', { name: 'More actions' });
    if (await more.count()) {
      await more.click();
      await expect(page.getByRole('menuitem', { name: /apply credit/i })).toHaveCount(0);
    }

    // Their own: offered, and only the credit under their own name is listed.
    await open(page, own, 'OWN');
    await applyButton(page).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(`CREDIT-OWN-${tag}`);
    await expect(dialog).not.toContainText(`CREDIT-OTHER-${tag}`);
    await page.screenshot({ path: test.info().outputPath('rep-own-invoice.png') });

    // The invoice goes to another rep while the window is open: refused in plain words, nothing applied.
    setSalesman(own, otherRep);
    await dialog.getByRole('button', { name: 'Apply Credit' }).click();
    await expect(page.getByText('You can only change or post invoices under your own name').first()).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('rep-refused.png') });
    expect(applied(own)).toBe('0');

    // Back under their name: it applies.
    setSalesman(own, rep);
    await open(page, own, 'OWN');
    await applyButton(page).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Apply Credit' }).click();
    await expect(page.getByText('Applied $100.00 credit to this invoice').first()).toBeVisible();
    expect(applied(own)).toBe('10000');

    // An admin applies another rep's credit on another rep's invoice.
    const adminPage = await adminContext.newPage();
    await signIn(adminPage, process.env.LOCAL_TEST_EMAIL!);
    await open(adminPage, typed, 'TYPED');
    await adminPage.getByRole('button', { name: 'More actions' }).click();
    await adminPage.getByRole('menuitem', { name: /apply credit/i }).click();
    await adminPage.getByRole('dialog').getByRole('button', { name: 'Apply Credit' }).click();
    await expect(adminPage.getByText('Applied $100.00 credit to this invoice').first()).toBeVisible();
    expect(applied(typed)).toBe('10000');
  } finally {
    await adminContext.close();
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM public.credit_memo_applications WHERE target_invoice_id IN ('${own}', '${typed}');
      DELETE FROM public.invoices WHERE customer_id = '${farm}';
      DELETE FROM public.customers WHERE id = '${farm}';
      DELETE FROM public.profiles WHERE id IN ('${rep}', '${otherRep}');
      DELETE FROM auth.users WHERE id IN ('${rep}', '${otherRep}');
      COMMIT;`);
  }
});
