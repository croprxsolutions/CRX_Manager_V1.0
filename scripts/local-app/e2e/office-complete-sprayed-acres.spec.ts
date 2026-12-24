/**
 * #3269: completing a spray job from its own page files, draws stock and bills the acres sprayed, not the acres planned.
 * Invented data on the local test copy. Product 32 fl oz/ac at $27.00/Gal, spraying $8.00/ac.
 *  1. 30 of 80 acres logged, taken with one tap: 7.5 Gal, $202.50 + $240.00 = $442.50 (the plan would bill 20 Gal, $1,180.00).
 *  2. Two growers, unequal acres typed over the suggestion: each is billed for their own field.
 *  3. An assigned applicator, who cannot read the jobs row, gets the same boxes.
 *  4. A pass corrected while the form is open stops the completion; a lost reply then a second try files it once.
 */
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

const complete = { name: 'Complete Job', exact: true };

function makeCase() {
  const [customer, neighbor, service, job, north, south, product, pass, crew] = Array.from({ length: 9 }, () => randomUUID());
  return { customer, neighbor, service, job, north, south, product, pass, crew, jobNumber: `SPRAYED-${job.slice(0, 8)}`, crewEmail: `sprayed-crew-${job.slice(0, 8)}@fixture.example.test`, crewPassword: randomUUID() };
}
type Case = ReturnType<typeof makeCase>;

function insertJob(c: Case, opts: { status: string; twoGrowers?: boolean; applicator?: boolean; loggedAcres?: number }) {
  const planned = opts.twoGrowers ? 40 : 80;
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, assigned_tier) VALUES ('${c.customer}', 'Invented North Farm', 1), ('${c.neighbor}', 'Invented South Farm', 1);
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, bills_customer)
      VALUES ('${c.service}', 'Invented spraying ${c.jobNumber}', 800, 0, true);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
      rate_per_acre, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${c.product}', 'Invented Sprayed Chemical', '${c.jobNumber}', 'liquid', 'Gal', 'Gal', 'fl oz', 'Gal', 32, 10, 27, 27, 27, 1, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${c.product}', 'Main Warehouse', 'Gal', 1000, 0, 0);
    ${opts.applicator ? `INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
      confirmation_token, recovery_token, email_change, email_change_token_new, email_change_token_current,
      reauthentication_token, phone_change, phone_change_token, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    SELECT '${c.crew}', instance_id, 'authenticated', 'authenticated', '${c.crewEmail}',
      extensions.crypt('${c.crewPassword}', extensions.gen_salt('bf')), now(), '', '', '', '', '', '', '', '',
      '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Invented Applicator"}'::jsonb, now(), now()
    FROM auth.users ORDER BY created_at LIMIT 1;
    INSERT INTO auth.identities (id, provider_id, user_id, identity_data, provider, created_at, updated_at)
    SELECT gen_random_uuid(), id::text, id, jsonb_build_object('sub', id, 'email', email, 'email_verified', true),
      'email', now(), now() FROM auth.users WHERE id = '${c.crew}';
    INSERT INTO public.profiles (id, email, full_name, role, is_active) VALUES ('${c.crew}', '${c.crewEmail}', 'Invented Applicator', 'applicator', true);
    INSERT INTO public.profile_public_directory (id, full_name, role, is_active) VALUES ('${c.crew}', 'Invented Applicator', 'applicator', true);` : ''}
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, season, status, total_acres, stock_path, application_service_id,
      application_service_bills_customer, applicator_id)
      VALUES ('${c.job}', '${c.jobNumber}', '${c.customer}', (now() AT TIME ZONE 'America/Chicago')::date,
        public.compute_season(CURRENT_DATE), '${opts.status}', 80, 'at_completion', '${c.service}', true, ${opts.applicator ? `'${c.crew}'` : 'NULL'});
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${c.north}', '${c.customer}', 'Invented North', ${planned})
      ${opts.twoGrowers ? `, ('${c.south}', '${c.neighbor}', 'Invented South', 40)` : ''};
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${c.job}', '${c.north}', ${planned}, 0)
      ${opts.twoGrowers ? `, ('${c.job}', '${c.south}', 40, 1)` : ''};
    INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary)
      VALUES ('${c.job}', '${c.north}', '${c.customer}', 100, true)${opts.twoGrowers ? `, ('${c.job}', '${c.south}', '${c.neighbor}', 100, true)` : ''};
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied)
      VALUES ('${c.job}', '${c.product}', 20, 'Gal', 32, 'fl oz', 2700, 1000, 0, false);
    INSERT INTO public.job_applied_records (id, job_id, application_date, applied_acres) VALUES ('${c.pass}', '${c.job}', (now() AT TIME ZONE 'America/Chicago')::date - 1, ${opts.loggedAcres ?? 30});
    INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres) VALUES ('${c.pass}', '${c.north}', ${opts.loggedAcres ?? 30});
    INSERT INTO public.job_applied_info (job_id, actual_start_time) SELECT id, now() FROM public.jobs WHERE id = '${c.job}' AND status = 'in_progress';
    COMMIT;`);
}

function removeJob(c: Case) {
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    DELETE FROM public.idempotency_keys WHERE result->>'job_id' = '${c.job}' OR result::text LIKE '%${c.job}%';
    DELETE FROM public.activity_feed WHERE related_entity_id = '${c.job}' OR description LIKE '%${c.jobNumber}%';
    DELETE FROM public.invoice_shares WHERE invoice_id IN (SELECT id FROM public.invoices WHERE job_id = '${c.job}');
    DELETE FROM public.invoice_items WHERE invoice_id IN (SELECT id FROM public.invoices WHERE job_id = '${c.job}');
    DELETE FROM public.invoices WHERE job_id = '${c.job}';
    DELETE FROM public.application_record_fields WHERE application_record_id IN (SELECT id FROM public.application_records WHERE source_type = 'job' AND source_id = '${c.job}');
    DELETE FROM public.application_records WHERE source_type = 'job' AND source_id = '${c.job}';
    DELETE FROM public.job_applied_record_fields WHERE application_record_id = '${c.pass}';
    DELETE FROM public.job_applied_records WHERE job_id = '${c.job}';
    DELETE FROM public.job_applied_info WHERE job_id = '${c.job}';
    DELETE FROM public.job_product_epa WHERE job_id = '${c.job}';
    DELETE FROM public.job_epa_sprayed WHERE job_id = '${c.job}';
    DELETE FROM public.inventory_transactions WHERE product_id = '${c.product}';
    DELETE FROM public.job_chemicals WHERE job_id = '${c.job}';
    DELETE FROM public.job_field_shares WHERE job_id = '${c.job}';
    DELETE FROM public.job_fields WHERE job_id = '${c.job}';
    DELETE FROM public.jobs WHERE id = '${c.job}';
    DELETE FROM public.inventory WHERE product_id = '${c.product}';
    DELETE FROM public.products WHERE id = '${c.product}';
    DELETE FROM public.application_services WHERE id = '${c.service}';
    DELETE FROM public.fields WHERE id IN ('${c.north}', '${c.south}');
    DELETE FROM public.customers WHERE id IN ('${c.customer}', '${c.neighbor}');
    DELETE FROM public.profile_public_directory WHERE id = '${c.crew}';
    DELETE FROM public.profiles WHERE id = '${c.crew}';
    DELETE FROM auth.sessions WHERE user_id = '${c.crew}';
    DELETE FROM auth.identities WHERE user_id = '${c.crew}';
    DELETE FROM auth.users WHERE id = '${c.crew}';
    COMMIT;`);
}

async function openCompletion(page: Page, c: Case, email: string, password: string) {
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.goto('/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto(`/jobs/${c.job}`);
  await expect(page.getByText(c.jobNumber).first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', complete).click();
  return page.getByRole('dialog', complete);
}

async function confirmAndSend(page: Page, listed: string) {
  await page.getByRole('dialog', complete).getByRole('button', complete).click();
  const confirm = page.getByRole('alertdialog', complete);
  await expect(confirm).toContainText(listed);
  await page.screenshot({ path: test.info().outputPath('confirm.png') });
  const reply = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/rpc/complete_job'));
  await confirm.getByRole('button', complete).click();
  const response = await reply;
  expect(response.status(), await response.text()).toBe(200);
}

const filed = (c: Case) => JSON.parse(localSql(`SELECT jsonb_build_object(
  'fields', (SELECT jsonb_object_agg(f.field_name, arf.acres) FROM public.application_records ar
    JOIN public.application_record_fields arf ON arf.application_record_id = ar.id JOIN public.fields f ON f.id = arf.field_id
    WHERE ar.source_type = 'job' AND ar.source_id = '${c.job}'),
  'gallons', 1000 - (SELECT quantity_available FROM public.inventory WHERE product_id = '${c.product}'));`));

async function invoiceTotals(page: Page, c: Case) {
  await expect(page.getByRole('dialog', complete)).toHaveCount(0);
  await page.getByRole('button', { name: 'Transfer to Invoice' }).click();
  const reply = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/rpc/transfer_job_to_invoice'));
  await page.getByRole('alertdialog').getByRole('button', { name: 'Transfer to Invoice' }).click();
  const response = await reply;
  expect(response.status(), await response.text()).toBe(200);
  await expect(page).toHaveURL(/invoice/, { timeout: 20_000 });
  // Every grower's draft carries the day sprayed (the spray record's), not the planned day.
  expect(localSql(`SELECT count(*) FROM public.invoices i WHERE i.job_id = '${c.job}' AND i.application_date IS DISTINCT FROM
    (SELECT ar.application_date FROM public.application_records ar WHERE ar.source_type = 'job' AND ar.source_id = '${c.job}');`)).toBe('0');
  return JSON.parse(localSql(`SELECT jsonb_object_agg(cu.farm_name, i.total_amount_cents) FROM public.invoices i
    JOIN public.customers cu ON cu.id = i.customer_id WHERE i.job_id = '${c.job}' AND i.deleted_at IS NULL;`));
}

test('30 of 80 logged acres are filed, drawn and billed as 30', async ({ page }) => {
  test.setTimeout(90_000);
  const c = makeCase();
  try {
    insertJob(c, { status: 'scheduled' });
    const form = await openCompletion(page, c, process.env.LOCAL_TEST_EMAIL!, process.env.LOCAL_TEST_PASSWORD!);
    await expect(form.getByLabel(/Invented North/)).toHaveValue('');
    await form.getByRole('button', { name: 'Use logged acres' }).click();
    await expect(form.getByLabel(/Invented North/)).toHaveValue('30');
    await page.screenshot({ path: test.info().outputPath('form.png') });
    await confirmAndSend(page, 'Invented North: 30. Total 30 of 80 planned acres.');
    // Sprayed yesterday, recorded today: the legal record keeps yesterday.
    expect(localSql(`SELECT application_date = (now() AT TIME ZONE 'America/Chicago')::date - 1 FROM public.application_records
      WHERE source_type = 'job' AND source_id = '${c.job}';`)).toBe('t');
    expect(filed(c)).toEqual({ fields: { 'Invented North': 30 }, gallons: 7.5 });
    expect(await invoiceTotals(page, c)).toEqual({ 'Invented North Farm': 44_250 });
  } finally {
    removeJob(c);
  }
});

test('two growers are each billed for the acres typed for their own field', async ({ page }) => {
  test.setTimeout(90_000);
  const c = makeCase();
  try {
    insertJob(c, { status: 'in_progress', twoGrowers: true });
    const form = await openCompletion(page, c, process.env.LOCAL_TEST_EMAIL!, process.env.LOCAL_TEST_PASSWORD!);
    await expect(form.getByLabel(/Invented North/)).toHaveValue('');
    await form.getByRole('button', { name: 'Use logged acres' }).click();
    await expect(form.getByLabel(/Invented North/)).toHaveValue('30');
    await expect(form.getByLabel(/Invented South/)).toHaveValue('');
    await form.getByRole('button', complete).click();
    await expect(form.getByRole('alert')).toContainText('Invented South');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await form.getByLabel(/Invented North/).fill('10');
    await form.getByLabel(/Invented South/).fill('20');
    await confirmAndSend(page, 'Invented North: 10; Invented South: 20. Total 30 of 80 planned acres.');
    expect(filed(c)).toEqual({ fields: { 'Invented North': 10, 'Invented South': 20 }, gallons: 7.5 });
    // 2.5 Gal x $27 + 10 ac x $8, and 5 Gal x $27 + 20 ac x $8.
    expect(await invoiceTotals(page, c)).toEqual({ 'Invented North Farm': 14_750, 'Invented South Farm': 29_500 });
  } finally {
    removeJob(c);
  }
});

test('a grower whose field was not sprayed gets no bill', async ({ page }) => {
  test.setTimeout(90_000);
  const c = makeCase();
  try {
    insertJob(c, { status: 'in_progress', twoGrowers: true });
    const form = await openCompletion(page, c, process.env.LOCAL_TEST_EMAIL!, process.env.LOCAL_TEST_PASSWORD!);
    await expect(form.getByLabel(/Invented North/)).toHaveValue('');
    await form.getByRole('button', { name: 'Use logged acres' }).click();
    await expect(form.getByLabel(/Invented North/)).toHaveValue('30');
    await form.getByLabel(/Invented South/).fill('0');
    await confirmAndSend(page, 'Invented North: 30; Invented South: 0. Total 30 of 80 planned acres.');
    expect(await invoiceTotals(page, c)).toEqual({ 'Invented North Farm': 44_250 });
  } finally {
    removeJob(c);
  }
});

test('two fields with the same name are told apart by their farm', async ({ page }) => {
  const c = makeCase();
  try {
    insertJob(c, { status: 'in_progress', twoGrowers: true });
    localSql(`UPDATE public.fields SET field_name = 'Invented Home' WHERE id IN ('${c.north}', '${c.south}');`);
    const form = await openCompletion(page, c, process.env.LOCAL_TEST_EMAIL!, process.env.LOCAL_TEST_PASSWORD!);
    await form.getByRole('button', { name: 'Use logged acres' }).click();
    await expect(form.getByLabel(/Invented Home \(Invented North Farm\)/)).toHaveValue('30');
    await expect(form.getByLabel(/Invented Home \(Invented South Farm\)/)).toHaveValue('');
    await page.screenshot({ path: test.info().outputPath('same-name.png') });
  } finally {
    removeJob(c);
  }
});

test('an assigned applicator completes from the job page with the acres sprayed', async ({ page }) => {
  test.setTimeout(90_000);
  const c = makeCase();
  try {
    insertJob(c, { status: 'in_progress', applicator: true });
    await page.setViewportSize({ width: 390, height: 844 });
    const form = await openCompletion(page, c, c.crewEmail, c.crewPassword);
    await expect(form.getByLabel(/Invented North/)).toHaveValue('');
    await form.getByRole('button', { name: 'Use logged acres' }).click();
    await expect(form.getByLabel(/Invented North/)).toHaveValue('30');
    await page.screenshot({ path: test.info().outputPath('phone.png') });
    await form.getByLabel(/Invented North/).fill('25.5');
    await confirmAndSend(page, 'Invented North: 25.5. Total 25.5 of 80 planned acres.');
    expect(filed(c)).toEqual({ fields: { 'Invented North': 25.5 }, gallons: 6.375 });
  } finally {
    removeJob(c);
  }
});

test('a corrected pass stops the completion, and a lost reply is not filed twice', async ({ page }) => {
  test.setTimeout(90_000);
  const c = makeCase();
  try {
    insertJob(c, { status: 'in_progress' });
    const form = await openCompletion(page, c, process.env.LOCAL_TEST_EMAIL!, process.env.LOCAL_TEST_PASSWORD!);
    const acres = form.getByLabel(/Invented North/);
    await form.getByRole('button', { name: 'Use logged acres' }).click();
    await expect(acres).toHaveValue('30');
    localSql(`UPDATE public.job_applied_record_fields SET applied_acres = 40 WHERE application_record_id = '${c.pass}';`);
    const send = async () => {
      await form.getByRole('button', complete).click();
      await page.getByRole('alertdialog', complete).getByRole('button', complete).click();
    };
    await send();
    await expect(page.getByText(/changed while the form was open/)).toBeVisible();
    await expect(acres).toHaveValue('');
    await form.getByRole('button', { name: 'Use logged acres' }).click();
    await expect(acres).toHaveValue('40');
    expect(localSql(`SELECT status FROM public.jobs WHERE id = '${c.job}';`)).toBe('in_progress');

    // The server commits; the page never hears back.
    const keys: string[] = [];
    let lose = true;
    await page.route(/\/rpc\/complete_job$/, async (route) => {
      keys.push(route.request().postDataJSON().p_idempotency_key);
      if (!lose) return route.continue();
      lose = false;
      expect((await route.fetch()).status()).toBe(200);
      return route.abort('connectionreset');
    });
    await send();
    await expect.poll(() => localSql(`SELECT status FROM public.jobs WHERE id = '${c.job}';`)).toBe('completed');
    await expect(form.getByText(/may already be completed/)).toBeVisible();
    await expect(acres).toHaveValue('40');
    await expect(acres).toBeDisabled();
    await send();
    await expect(form).toHaveCount(0);
    expect(new Set(keys).size).toBe(1);
    expect(keys).toHaveLength(2);
    expect(filed(c)).toEqual({ fields: { 'Invented North': 40 }, gallons: 10 });
    expect(localSql(`SELECT count(*) FROM public.application_records WHERE source_type = 'job' AND source_id = '${c.job}';`)).toBe('1');
  } finally {
    removeJob(c);
  }
});
