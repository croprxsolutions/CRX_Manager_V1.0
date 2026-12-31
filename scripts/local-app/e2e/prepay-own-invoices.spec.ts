import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

/** Applying prepay: a sales rep only on their own invoices; Office and admin on any (20270504170000). Invented data only. */
test('a sales rep applies prepay only to their own invoices, and Office and an admin to any', async ({ browser, baseURL }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(150_000);
  const [rep, otherRep, office, farm, own, other, credit] = Array.from({ length: 7 }, () => randomUUID());
  const tag = own.slice(0, 8);
  const email = (id: string) => `${id}@fixture.example.test`;
  const seededEmail = process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''");
  const admin = localSql(`SELECT id FROM public.profiles WHERE email = '${seededEmail}' AND role = 'admin';`);
  expect(admin).toMatch(/^[0-9a-f-]{36}$/);

  const user = (id: string, role: string) => `INSERT INTO auth.users (id, instance_id, email, encrypted_password, aud, role, email_confirmed_at,
      confirmation_token, recovery_token, email_change, email_change_token_new, raw_user_meta_data, created_at, updated_at)
    SELECT '${id}', instance_id, '${email(id)}', encrypted_password, aud, role, now(), '', '', '', '',
      '{"role":"${role}"}'::jsonb, now(), now() FROM auth.users WHERE id = '${admin}';`;
  const invoice = (id: string, number: string, salesman: string) => `
    ('${id}', '${number}-${tag}', '${farm}', 'misc_charge', 'posted', CURRENT_DATE, CURRENT_DATE + 30, 30000, '${salesman}', '${salesman}', '${admin}', now())`;
  localSql(`BEGIN; ${user(rep, 'sales_rep')} ${user(otherRep, 'sales_rep')} ${user(office, 'office')}
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, prepay_balance_cents) VALUES ('${farm}', 'Invented Prepay Farm ${tag}', true, 50000);
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date,
      total_amount_cents, created_by, salesman_id, posted_by, posted_at) VALUES ${invoice(own, 'OWN', rep)}, ${invoice(other, 'OTHER', otherRep)};
    INSERT INTO public.prepay_credits (id, customer_id, season, original_amount_cents, balance_cents, payment_method, created_by, source_type)
      VALUES ('${credit}', '${farm}', '2027', 50000, 50000, 'check', '${admin}', 'check');
    COMMIT;`);
  const state = () => localSql(`SELECT (SELECT string_agg(prepay_applied_cents::text, ',' ORDER BY invoice_number DESC) FROM public.invoices WHERE customer_id = '${farm}')
    || ' | ' || (SELECT balance_cents FROM public.prepay_credits WHERE id = '${credit}');`);

  /** Signs in on the real login page, then sends the request with that browser's own session, as the app does. */
  const signIn = async (address: string) => {
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    let headers: Record<string, string> = {};
    let origin = '';
    page.on('request', (request) => {
      if (!request.url().includes('/rest/v1/') || !request.headers().apikey) return;
      origin = new URL(request.url()).origin;
      headers = { apikey: request.headers().apikey, authorization: request.headers().authorization, 'content-type': 'application/json' };
    });
    await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
    await page.goto('/login');
    await page.locator('#email').fill(address);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/login/);
    await expect.poll(() => headers.authorization ?? '').toMatch(/^Bearer ey/);
    const call = async (name: string, data: Record<string, unknown>) => {
      const reply = await page.request.post(`${origin}/rest/v1/rpc/${name}`, { headers, data });
      return { ok: reply.ok(), text: await reply.text() };
    };
    return { context, page, call };
  };
  const single = (uid: string, target: string, cents: number) => ({
    p_prepay_credit_id: credit, p_invoice_id: target, p_amount_cents: cents, p_performed_by: uid, p_idempotency_key: `prepay-own-${tag}-${randomUUID()}`,
  });
  const batch = (uid: string, cents: number) => ({
    p_allocations: [own, other].map((id) => ({ prepay_credit_id: credit, invoice_id: id, amount_cents: cents })), p_performed_by: uid, p_idempotency_key: `prepay-own-${tag}-${randomUUID()}`,
  });
  const opened: Array<{ context: { close: () => Promise<void> }; page: Page }> = [];
  try {
    const asRep = await signIn(email(rep));
    opened.push(asRep);
    const refused = await asRep.call('apply_prepay_to_invoice', single(rep, other, 1000));
    expect(refused.ok).toBe(false);
    expect(refused.text).toContain('INVOICE_SCOPE_DENIED');
    expect((await asRep.call('batch_apply_prepayments', batch(rep, 1000))).ok).toBe(false);
    expect(state()).toBe('0,0 | 50000');
    expect((await asRep.call('apply_prepay_to_invoice', single(rep, own, 1000))).ok).toBe(true);
    expect(state()).toBe('1000,0 | 49000'); // the invoice numbers sort OWN, OTHER

    const asOffice = await signIn(email(office));
    opened.push(asOffice);
    expect((await asOffice.call('apply_prepay_to_invoice', single(office, other, 2000))).ok).toBe(true);
    expect((await asOffice.call('batch_apply_prepayments', batch(office, 500))).ok).toBe(true);
    expect(state()).toBe('1500,2500 | 46000');

    const asAdmin = await signIn(process.env.LOCAL_TEST_EMAIL!);
    opened.push(asAdmin);
    expect((await asAdmin.call('apply_prepay_to_invoice', single(admin, other, 1000))).ok).toBe(true);
    expect((await asAdmin.call('batch_apply_prepayments', batch(admin, 500))).ok).toBe(true);
    expect(state()).toBe('2000,4000 | 44000');
    await asAdmin.page.goto(`/invoices/${other}`);
    await expect(asAdmin.page.getByRole('heading', { name: new RegExp(`OTHER-${tag}`) }).first()).toBeVisible();
    await expect(asAdmin.page.getByText('$260.00').first()).toBeVisible();
  } finally {
    for (const { context } of opened) await context.close();
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM public.idempotency_keys WHERE idempotency_key LIKE 'prepay-own-${tag}-%';
      DELETE FROM public.financial_audit_log WHERE new_values->>'prepay_credit_id' = '${credit}';
      DELETE FROM public.activity_feed WHERE customer_id = '${farm}';
      DELETE FROM public.prepay_applications WHERE prepay_credit_id = '${credit}';
      DELETE FROM public.prepay_credits WHERE id = '${credit}';
      DELETE FROM public.invoices WHERE customer_id = '${farm}';
      DELETE FROM public.customers WHERE id = '${farm}';
      DELETE FROM public.profile_public_directory WHERE id IN ('${rep}', '${otherRep}', '${office}');
      DELETE FROM public.profiles WHERE id IN ('${rep}', '${otherRep}', '${office}');
      DELETE FROM auth.users WHERE id IN ('${rep}', '${otherRep}', '${office}');
      COMMIT;`);
    expect(localSql(`SELECT (SELECT count(*) FROM public.idempotency_keys WHERE idempotency_key LIKE 'prepay-own-${tag}-%')
      + (SELECT count(*) FROM public.financial_audit_log WHERE new_values->>'prepay_credit_id' = '${credit}');`)).toBe('0');
  }
});
