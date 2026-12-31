import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

// Mason, 2026-12-26: completing a job that has product but no planned acres warns the sprayer and still completes.
const WARNING = 'No planned acres on this job, so the full 10 Gal will be billed. Tell the office if you sprayed less.';

test('a phone completion without planned acres warns, completes, and bills the full amount', async ({ page }) => {
  test.setTimeout(120_000);
  const [crew, customer, field, product, quote, planned] = Array.from({ length: 6 }, () => randomUUID());
  const tag = quote.slice(0, 8);
  const email = `no-plan-crew-${tag}@fixture.example.test`;
  const password = randomUUID();
  const fieldName = `Invented No Plan Field ${tag}`;
  const adminEmail = process.env.LOCAL_TEST_EMAIL!.replaceAll("'", "''");
  const office = localSql(`SELECT id FROM public.profiles WHERE email = '${adminEmail}' AND role = 'admin';`);
  expect(office).toMatch(/^[0-9a-f-]{36}$/i);
  const ids = `SELECT id FROM public.jobs WHERE customer_id = '${customer}'`;
  const asOffice = (sql: string) => localSql(`BEGIN; SET LOCAL ROLE authenticated;
    SET LOCAL request.jwt.claims = '{"sub":"${office}","role":"authenticated"}'; ${sql} COMMIT;`);
  const stock = () => Number(localSql(`SELECT quantity_available FROM public.inventory WHERE product_id = '${product}';`));

  try {
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
        confirmation_token, recovery_token, email_change, email_change_token_new, email_change_token_current,
        reauthentication_token, phone_change, phone_change_token, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
      SELECT '${crew}', instance_id, 'authenticated', 'authenticated', '${email}',
        extensions.crypt('${password}', extensions.gen_salt('bf')), now(), '', '', '', '', '', '', '', '',
        '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Invented Applicator ${tag}"}'::jsonb, now(), now()
      FROM auth.users ORDER BY created_at LIMIT 1;
      INSERT INTO auth.identities (id, provider_id, user_id, identity_data, provider, created_at, updated_at)
      SELECT gen_random_uuid(), id::text, id, jsonb_build_object('sub', id, 'email', email, 'email_verified', true),
        'email', now(), now() FROM auth.users WHERE id = '${crew}';
      INSERT INTO public.profiles (id, email, full_name, role, is_active)
        VALUES ('${crew}', '${email}', 'Invented Applicator ${tag}', 'applicator', true);
      INSERT INTO public.profile_public_directory (id, full_name, role, is_active)
        VALUES ('${crew}', 'Invented Applicator ${tag}', 'applicator', true);
      INSERT INTO public.customers (id, farm_name, assigned_tier) VALUES ('${customer}', 'Invented No Plan Farm', 1);
      INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${field}', '${customer}', '${fieldName}', 80);
      INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES ('${field}', '${customer}', 100, true);
      INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        rate_per_acre, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
        VALUES ('${product}', 'Invented No Plan Chemical ${tag}', 'NOPLAN-${tag}', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 1, 5, 15, 15, 15, 1, true);
      INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
        VALUES ('${product}', 'Main Warehouse', 'Gal', 1000, 0, 0);
      INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, total_acres, stock_path)
        VALUES ('${planned}', 'Planned-${tag}', '${customer}', (now() AT TIME ZONE 'America/Chicago')::date, 'in_progress', '${crew}', 80, 'at_completion');
      INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${planned}', '${field}', 80, 0);
      INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents, sort_order)
        VALUES ('${planned}', '${product}', 10, 'Gal', 0.125, 'Gal', 1500, 500, 0);
      INSERT INTO public.quotes (id, customer_id, quote_number, created_by, salesman_id, status, is_planned)
        VALUES ('${quote}', '${customer}', 'NOPLAN-Q-${tag}', '${office}', '${office}', 'draft', true);
      COMMIT;`);
    // The real way such a job is made: a booking section with 10 Gal typed and no rate or acres, scheduled as a job.
    // (The job page refuses to save a priced line without planned acres.)
    const schedule = (section: string) => {
      localSql(`BEGIN; SET LOCAL session_replication_role = replica;
        INSERT INTO public.quote_sections (id, quote_id, section_name, field_id) VALUES ('${section}', '${quote}', 'Pass', '${field}');
        INSERT INTO public.quote_items (quote_id, section_id, product_id, total_units_needed, unit_size, price_unit, price_per_unit, current_cost, rate_unit, sort_order)
          VALUES ('${quote}', '${section}', '${product}', 10, 'Gal', 'Gal', 15, 5, 'Gal', 1); COMMIT;`);
      const job = JSON.parse(asOffice(`SELECT public.create_job_from_quote_section('${quote}', '${section}', '${office}', 'no-plan-schedule-${section}');`)).job_id as string;
      localSql(`BEGIN; SET LOCAL session_replication_role = replica;
        UPDATE public.jobs SET applicator_id = '${crew}', status = 'in_progress' WHERE id = '${job}'; COMMIT;`);
      return { id: job, number: localSql(`SELECT job_number FROM public.jobs WHERE id = '${job}';`) };
    };
    const noPlan = schedule(randomUUID());
    const wholeJob = schedule(randomUUID());
    localSql(`INSERT INTO public.job_location_dispatches (job_id, job_field_id, applicator_id, dispatch_status)
      SELECT job_id, id, '${crew}', 'dispatched' FROM public.job_fields WHERE job_id IN ('${noPlan.id}', '${planned}');`);
    expect(localSql(`SELECT total_acres = 0 FROM public.jobs WHERE id = '${noPlan.id}';`)).toBe('t');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(password);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/login/);
    await page.goto('/field');
    const confirm = page.getByRole('alertdialog', { name: 'Complete this job?' });
    const openConfirm = async (number: string, acres?: string) => {
      const card = page.getByRole('button', { name: new RegExp(number) }).locator('..');
      await card.getByRole('button', { name: 'Complete Job', exact: true }).first().click();
      await expect(card.getByRole('heading', { name: 'Complete Job', exact: true })).toBeVisible();
      if (acres) await card.getByRole('spinbutton', { name: fieldName }).fill(acres);
      await card.getByRole('button', { name: 'Complete Job', exact: true }).last().click();
      await expect(confirm).toBeVisible();
    };

    // A normal job says what it always said.
    await openConfirm(`Planned-${tag}`, '40');
    await expect(confirm).toContainText('Inventory will be deducted');
    await expect(confirm).not.toContainText('No planned acres');
    await expect(confirm.getByRole('button', { name: 'Complete', exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: test.info().outputPath('normal-job.png'), animations: 'disabled' });
    await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();

    // Half the field sprayed on the job without a plan: warned, then completed.
    await openConfirm(noPlan.number, '40');
    await expect(confirm).toContainText(WARNING);
    await expect(confirm).toContainText('Inventory will be deducted');
    await expect(confirm.getByRole('button', { name: 'Complete', exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: test.info().outputPath('no-plan-warning.png'), animations: 'disabled' });
    const sent = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/rpc/complete_job'));
    await confirm.getByRole('button', { name: 'Complete', exact: true }).click();
    const reply = await sent;
    expect(reply.ok(), await reply.text()).toBe(true);
    await expect(page.getByText(new RegExp(`Job ${noPlan.number} completed`))).toBeVisible();

    // What the warning says is what happens: the full 10 Gal leaves stock and reaches the invoice.
    expect(stock()).toBe(990);
    asOffice(`SELECT public.transfer_job_to_invoice('${noPlan.id}', '${office}', 'no-plan-bill-${noPlan.id}');`);
    expect(Number(localSql(`SELECT sum(li.quantity) FROM public.invoice_items li JOIN public.invoices i ON i.id = li.invoice_id
      WHERE i.job_id = '${noPlan.id}' AND li.product_id = '${product}';`))).toBe(10);

    // A whole job without field dispatches sends no acres, and the server refuses it: nothing is billed, so no warning.
    await openConfirm(wholeJob.number);
    await expect(confirm).not.toContainText('No planned acres');
    await confirm.getByRole('button', { name: 'Complete', exact: true }).click();
    await expect(page.getByText(/Every field on this job has 0 acres sprayed/)).toBeVisible();
    expect(stock()).toBe(990);
  } finally {
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM public.invoice_items WHERE invoice_id IN (SELECT id FROM public.invoices WHERE customer_id = '${customer}');
      DELETE FROM public.invoices WHERE customer_id = '${customer}';
      DELETE FROM public.idempotency_keys WHERE idempotency_key LIKE 'no-plan-%' OR (result->>'job_id')::uuid IN (${ids});
      DELETE FROM public.activity_feed WHERE related_entity_id IN (${ids});
      DELETE FROM public.application_record_fields WHERE application_record_id IN
        (SELECT id FROM public.application_records WHERE source_type = 'job' AND source_id IN (${ids}));
      DELETE FROM public.application_records WHERE source_type = 'job' AND source_id IN (${ids});
      DELETE FROM public.job_applied_info WHERE job_id IN (${ids});
      DELETE FROM public.inventory_transactions WHERE product_id = '${product}';
      DELETE FROM public.inventory_holds WHERE product_id = '${product}';
      DELETE FROM public.job_location_dispatches WHERE job_id IN (${ids});
      DELETE FROM public.job_chemicals WHERE job_id IN (${ids});
      DELETE FROM public.job_fields WHERE job_id IN (${ids});
      DELETE FROM public.jobs WHERE customer_id = '${customer}';
      DELETE FROM public.quote_items WHERE quote_id = '${quote}';
      DELETE FROM public.quote_sections WHERE quote_id = '${quote}';
      DELETE FROM public.quotes WHERE id = '${quote}';
      DELETE FROM public.inventory WHERE product_id = '${product}';
      DELETE FROM public.products WHERE id = '${product}';
      DELETE FROM public.field_billing_defaults WHERE field_id = '${field}';
      DELETE FROM public.fields WHERE id = '${field}';
      DELETE FROM public.customers WHERE id = '${customer}';
      DELETE FROM public.profile_public_directory WHERE id = '${crew}';
      DELETE FROM public.profiles WHERE id = '${crew}';
      DELETE FROM auth.sessions WHERE user_id = '${crew}';
      DELETE FROM auth.identities WHERE user_id = '${crew}';
      DELETE FROM auth.users WHERE id = '${crew}';
      COMMIT;`);
  }
});
