import { randomUUID } from 'node:crypto';
import { expect, test, type Browser } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

// #4309: an admin's edit of a prepay credit never puts back prepay applied while the form was open. Office is refused by the
// database. Prepay is really applied with the Office user's sign-in, through the database function. Invented data; the rows stay.
async function signIn(browser: Browser, baseURL: string, role: 'TEST' | 'OFFICE') {
  const page = await (await browser.newContext({ baseURL })).newPage();
  let seen = { origin: '', headers: {} as Record<string, string> };
  page.on('request', (request) => {
    const { apikey, authorization } = request.headers();
    if (/\/rest\/v1\//.test(request.url()) && authorization?.startsWith('Bearer ey')) seen = { origin: new URL(request.url()).origin, headers: { apikey, authorization } };
  });
  await page.goto('/login');
  await page.locator('#email').fill(process.env[`LOCAL_${role}_EMAIL`]!);
  await page.locator('#password').fill(process.env[`LOCAL_${role}_PASSWORD`]!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.waitForLoadState('networkidle');
  const call = (name: string, data: Record<string, unknown>) => page.request.post(`${seen.origin}/rest/v1/rpc/${name}`, { headers: seen.headers, data });
  return { page, call };
}

test('an edit of a prepay credit never puts back prepay that was used meanwhile', async ({ browser, baseURL }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(150_000);
  const who = (role: string) => localSql(`SELECT id FROM public.profiles WHERE email = '${process.env[`LOCAL_${role}_EMAIL`]!.replaceAll("'", "''")}';`);
  const [admin, office] = [who('TEST'), who('OFFICE')];
  const [farm, invoice, credit] = Array.from({ length: 3 }, () => randomUUID());
  const tag = farm.replaceAll('-', '').slice(0, 16).toUpperCase();
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, prepay_balance_cents) VALUES ('${farm}', 'Invented Edit Farm ${tag}', true, 50000);
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by, salesman_id, posted_by, posted_at)
      VALUES ('${invoice}', 'EDIT-${tag}', '${farm}', 'misc_charge', 'posted', CURRENT_DATE, CURRENT_DATE + 30, 40000, '${admin}', '${admin}', '${admin}', now());
    INSERT INTO public.prepay_credits (id, customer_id, season, original_amount_cents, balance_cents, payment_method, created_by, source_type, reference_number)
      VALUES ('${credit}', '${farm}', '2027', 50000, 50000, 'manual', '${admin}', 'manual', 'REF-${tag}');
    COMMIT;`);
  // Balance, original amount, applied, customer balance, note.
  const state = () => localSql(`SELECT c.balance_cents || ' | ' || c.original_amount_cents || ' | '
    || (SELECT COALESCE(sum(applied_amount_cents), 0) FROM public.prepay_applications WHERE prepay_credit_id = c.id) || ' | '
    || (SELECT prepay_balance_cents FROM public.customers WHERE id = c.customer_id) || ' | ' || COALESCE(c.notes, '') FROM public.prepay_credits c WHERE c.id = '${credit}';`);
  const lastEdit = () => localSql(`SELECT (old_values->>'balance_cents') || ' to ' || (new_values->>'balance_cents') FROM public.financial_audit_log
    WHERE operation_type = 'prepay_edited' AND entity_id = '${credit}' ORDER BY created_at DESC, id DESC LIMIT 1;`);

  const asOffice = await signIn(browser, baseURL!, 'OFFICE');
  const apply = async (cents: number) => {
    const reply = await asOffice.call('apply_prepay_to_invoice', { p_prepay_credit_id: credit, p_invoice_id: invoice, p_amount_cents: cents, p_performed_by: office, p_idempotency_key: `edit-${randomUUID()}` });
    expect(reply.ok(), await reply.text()).toBe(true);
  };
  const { page } = await signIn(browser, baseURL!, 'TEST');
  const dialog = page.getByRole('dialog', { name: 'Edit Prepay Credit' });
  const save = dialog.getByRole('button', { name: 'Save Changes' });
  const balance = dialog.getByLabel('Balance ($)');
  const openEdit = async () => { await page.getByTitle('Edit credit').click(); await expect(dialog).toBeVisible(); };
  await page.goto(`/prepay?tab=manager&customer=${farm}`);
  await page.getByRole('button', { name: new RegExp(`Invented Edit Farm ${tag}`) }).click();

  // Prepay is applied while the form is open, and only the note is saved.
  await openEdit();
  await expect(balance).toHaveValue('500.00');
  await apply(10000);
  await dialog.getByLabel('Notes').fill('call Friday');
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(state()).toBe('40000 | 50000 | 10000 | 40000 | call Friday');
  expect(lastEdit()).toBe('40000 to 40000');

  // The same while the balance is changed: refused, the current balance is shown, the note typed is kept.
  await openEdit();
  await expect(balance).toHaveValue('400.00');
  await apply(5000);
  await balance.fill('390.00');
  await dialog.getByLabel('Notes').fill('mistyped');
  await save.click();
  await expect(balance).toHaveValue('350.00');
  await expect(dialog.getByLabel('Notes')).toHaveValue('mistyped');
  await expect(page.getByText('the balance is now $350.00, not $400.00', { exact: false }).first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('balance-moved.png') });
  expect(state()).toBe('35000 | 50000 | 15000 | 35000 | call Friday');

  // Entered again from the current balance: stored.
  await balance.fill('340.00');
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(state()).toBe('34000 | 49000 | 15000 | 34000 | mistyped');
  expect(lastEdit()).toBe('35000 to 34000');

  const refused = await asOffice.call('edit_prepay_credit', { p_credit_id: credit, p_notes: 'office', p_performed_by: office, p_idempotency_key: `edit-${randomUUID()}` });
  expect(refused.ok()).toBe(false);
  expect(await refused.text()).toMatch(/admin/i);
  expect(state()).toBe('34000 | 49000 | 15000 | 34000 | mistyped');
  await page.context().close();
  await asOffice.page.context().close();
});
