import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { forgetBatchSwitch, rememberBatchSwitch, removeApplicatorPhoneTestRows, restoreLocalAdmin } from './applicator-phone-cleanup';
import { localSql } from './local-db';

// Mason 2026-12-26: a tank job shows for everyone sent to it. The first applicator owns an 80-acre job; the office sends the
// second to one 30-acre field. The second records their own acres under their own name, and the first works as before.
// Invented data only, removed afterwards; the local admin login plays the first applicator and is put back. After a killed
// run: node scripts/local-app/walkthrough.mjs test applicator-phone-restore.spec.ts
const code = () => randomUUID().slice(0, 6).toUpperCase();

async function signIn(browser: Browser, email: string, password: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await page.goto('/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.locator('button[type="submit"]').click();
  await expect(page).not.toHaveURL(/login/);
  return page;
}

/** Records acres on the open field from the job's only tank. */
async function recordAcres(page: Page, acres: string) {
  await expect(page.getByRole('heading', { name: "Today's work entry" })).toBeVisible();
  await page.getByLabel('Load and revision 1').click();
  await page.getByRole('option', { name: /Tank/ }).click();
  await page.getByLabel('Acres for load 1', { exact: true }).fill(acres);
  await page.getByRole('checkbox', { name: 'I sprayed at this rate.' }).check();
  await page.getByRole('button', { name: 'Now' }).first().click();
  await page.getByRole('checkbox', { name: /Phone Test Mixer/ }).check();
  await page.getByLabel('When this load finished').click();
  await page.getByRole('option', { name: 'Load not finished yet' }).click();
  await page.getByLabel('Wind speed (mph)').fill('6');
  await page.getByRole('button', { name: 'Save work entry' }).click();
  await expect(page.getByText('Work entry saved.')).toBeVisible();
}

test('a second applicator sent to one field records it under their own name', async ({ browser }) => {
  test.setTimeout(240_000);
  const email = process.env.LOCAL_TEST_EMAIL!;
  const secondEmail = process.env.LOCAL_APPLICATOR_EMAIL!;
  restoreLocalAdmin(email);
  const personId = (login: string) => localSql(`SELECT id FROM public.profiles WHERE email = '${login.replaceAll("'", "''")}';`);
  const first = personId(email);
  const second = personId(secondEmail);
  for (const person of [first, second]) expect(person).toMatch(/^[0-9a-f-]{36}$/);
  const setRole = (role: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.profiles SET role = '${role}' WHERE id = '${first}'; COMMIT;`);
  const asAdmin = (sql: string) => localSql(`BEGIN;
    SELECT set_config('request.jwt.claims','{"sub":"${first}","role":"authenticated"}',true);
    SELECT set_config('request.jwt.claim.sub','${first}',true);
    SET LOCAL ROLE authenticated; ${sql} COMMIT;`);

  const id = { customer: randomUUID(), firstField: randomUUID(), secondField: randomUUID(), sentJobField: randomUUID(), product: randomUUID(), rig: randomUUID(),
    shared: randomUUID(), secondsOwn: randomUUID(), line: randomUUID(), load: randomUUID(), crew: randomUUID() };
  const tag = code();
  const shared = `AP-${tag}`;
  const secondsOwn = `AP-${code()}`;
  const firstField = `Phone Test Field ${code()}`;
  const secondField = `Phone Test Field ${code()}`;
  const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
  const batchSwitch = localSql(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`);
  rememberBatchSwitch(batchSwitch);
  try {
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${id.customer}','Phone Test Farm ${tag} (invented)',true,1);
      INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES
        ('${id.firstField}','${id.customer}','${firstField}',50,true,'IA'),('${id.secondField}','${id.customer}','${secondField}',30,true,'IA');
      INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup)
        VALUES ('${id.product}','Phone Test Product ${tag}','liquid','Gal','Gal','gal',5,12,13,14,true,false);
      INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${id.rig}','Phone Test Rig ${tag}','ground','active');
      INSERT INTO public.ground_crews(id,name,created_by) VALUES ('${id.crew}','Phone Test Crew ${tag}','${first}');
      INSERT INTO public.ground_crew_members(crew_id,name,is_active) VALUES ('${id.crew}','Phone Test Mixer ${tag}',true);
      SET LOCAL session_replication_role = origin; COMMIT;
      INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order) VALUES ('${id.product}','Main Warehouse',1000,0,0);
      UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';
      INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season) VALUES
        ('${id.shared}','${shared}','${id.customer}',current_date,'scheduled','${first}','${id.rig}',80,5,'${first}',2026),
        ('${id.secondsOwn}','${secondsOwn}','${id.customer}',current_date,'scheduled','${second}','${id.rig}',50,5,'${first}',2026);
      INSERT INTO public.job_fields(id,job_id,field_id,acres_to_treat,sort_order) VALUES (gen_random_uuid(),'${id.shared}','${id.firstField}',50,0),
        ('${id.sentJobField}','${id.shared}','${id.secondField}',30,1),(gen_random_uuid(),'${id.secondsOwn}','${id.firstField}',50,0);
      INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse)
        VALUES ('${id.line}','${id.shared}','${id.product}',10,'gal',0.125,'gal',false,500,1200,0,'Main Warehouse');`);
    const inputs = JSON.stringify([{ product_id: id.product, amount: 10, unit: 'gal', job_id: id.shared, job_chemical_id: id.line }]);
    asAdmin(`SELECT public.confirm_field_load('${id.load}'::uuid,'${id.rig}'::uuid,'Phone Test Mixer ${tag}',400,390,NULL,NULL,
      ARRAY['${id.shared}'::uuid],'${inputs}'::jsonb,'confirm-${id.load}')::text;`);

    // Before the office sends them, the second applicator has only their own job.
    const secondPhone = await signIn(browser, secondEmail, process.env.LOCAL_APPLICATOR_PASSWORD!);
    await secondPhone.goto('/applicator-phone');
    await expect(secondPhone.getByRole('button', { name: new RegExp(secondsOwn) })).toBeVisible();
    await expect(secondPhone.getByRole('button', { name: new RegExp(shared) })).toHaveCount(0);

    // The office sends them to one field, through the Dispatch Board's own save.
    const assignment = JSON.stringify([{ job_field_id: id.sentJobField, applicator_id: second }]);
    asAdmin(`SELECT public.dispatch_job_locations('${assignment}'::jsonb,'${first}'::uuid,'dispatch-${id.shared}',true)::text;`);
    expect(localSql(`SELECT applicator_id::text || '|' || dispatch_status FROM public.job_location_dispatches WHERE job_field_id='${id.sentJobField}';`)).toBe(`${second}|dispatched`);

    // An admin's page does not fill up with other people's jobs.
    const office = await signIn(browser, email, process.env.LOCAL_TEST_PASSWORD!);
    await office.goto('/applicator-phone');
    await expect(office.getByRole('button', { name: new RegExp(shared) })).toBeVisible();
    await expect(office.getByRole('button', { name: new RegExp(secondsOwn) })).toHaveCount(0);
    await office.context().close();
    setRole('applicator');

    // The second: the job is on their list, a link opens it, only their field takes an entry, and it is filed under them.
    await secondPhone.goto('/applicator-phone');
    await expect(secondPhone.getByRole('button', { name: new RegExp(shared) })).toBeVisible();
    await secondPhone.goto(`/applicator-phone?job=${id.shared}`);
    await expect(secondPhone.getByRole('heading', { name: shared })).toBeVisible();
    await expect(secondPhone.getByText('Not sent to you, so you cannot record here. Ask the office if you sprayed it.')).toBeVisible();
    await expect(secondPhone.getByRole('button', { name: new RegExp(firstField) })).toHaveCount(0);
    await expect(secondPhone.getByRole('button', { name: 'Job done' })).toHaveCount(0);
    await expect(secondPhone.getByText(/Its applicator or the office marks the whole job done/)).toBeVisible();
    await shot(secondPhone, '01-second-applicator-job');
    await secondPhone.getByRole('button', { name: new RegExp(secondField) }).click();
    await recordAcres(secondPhone, '30');
    const filed = (field: string) => localSql(`SELECT r.applicator_id::text || '|' || f.applied_acres::text FROM public.job_applied_records r
      JOIN public.job_applied_record_fields f ON f.application_record_id=r.id WHERE r.job_id='${id.shared}' AND f.field_id='${field}';`);
    expect(filed(id.secondField)).toBe(`${second}|30`);

    // The first: the same job as before, every field and Job done.
    const firstPhone = await signIn(browser, email, process.env.LOCAL_TEST_PASSWORD!);
    await firstPhone.goto('/applicator-phone');
    await expect(firstPhone.getByRole('button', { name: new RegExp(secondsOwn) })).toHaveCount(0);
    await firstPhone.getByRole('button', { name: new RegExp(shared) }).click();
    await expect(firstPhone.getByRole('button', { name: new RegExp(secondField) })).toBeVisible();
    await expect(firstPhone.getByText(/Not sent to you/)).toHaveCount(0);
    await shot(firstPhone, '02-first-applicator-job');
    await firstPhone.getByRole('button', { name: new RegExp(firstField) }).click();
    await recordAcres(firstPhone, '50');
    expect(filed(id.firstField)).toBe(`${first}|50`);

    // The second's assignment is finished: the job leaves their list, and their own job stays.
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.job_location_dispatches SET dispatch_status='completed', updated_at=now() WHERE job_field_id='${id.sentJobField}'; COMMIT;`);
    await secondPhone.goto('/applicator-phone');
    await expect(secondPhone.getByRole('button', { name: new RegExp(secondsOwn) })).toBeVisible();
    await expect(secondPhone.getByRole('button', { name: new RegExp(shared) })).toHaveCount(0);

    await firstPhone.getByRole('button', { name: 'Job done' }).click();
    await expect(firstPhone.getByText(`${shared} marked ready for review.`)).toBeVisible();
  } finally {
    setRole('admin');
    localSql(`UPDATE public.app_settings SET setting_value='${batchSwitch.replaceAll("'", "''")}' WHERE setting_key='field_batch_stock_enabled';`);
    removeApplicatorPhoneTestRows();
    forgetBatchSwitch();
    expect(localSql(`SELECT count(*) FROM public.jobs WHERE id IN ('${id.shared}','${id.secondsOwn}');`)).toBe('0');
  }
});
