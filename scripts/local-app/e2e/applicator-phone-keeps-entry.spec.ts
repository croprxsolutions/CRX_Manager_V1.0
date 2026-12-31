import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { batchSwitchBefore, forgetBatchSwitch, rememberBatchSwitch, removeApplicatorPhoneTestRows, restoreLocalAdmin } from './applicator-phone-cleanup';
import { localSql } from './local-db';

// Reload loads keeps a tank that is still offered. A save that reaches the database but whose answer is lost is kept on the
// phone through a page reload, and sending it again records nothing twice. Invented data only, named so
// applicator-phone-cleanup.ts removes it; the local admin login plays both people.
// After a killed run: node scripts/local-app/walkthrough.mjs test applicator-phone-restore.spec.ts
test('the phone keeps an entry through Reload loads and a lost answer', async ({ page }) => {
  test.setTimeout(180_000);
  const email = process.env.LOCAL_TEST_EMAIL!;
  const login = email.replaceAll("'", "''");
  restoreLocalAdmin(email);
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${login}' AND role = 'admin';`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  const as = (role: string, sql: string) => {
    localSql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.profiles SET role = '${role}' WHERE id = '${actor}'; COMMIT;`);
    if (sql) localSql(`BEGIN; SELECT set_config('request.jwt.claims','{"sub":"${actor}","role":"authenticated"}',true) \\g /dev/null
      SELECT set_config('request.jwt.claim.sub','${actor}',true) \\g /dev/null
      SET LOCAL ROLE authenticated; ${sql}
      COMMIT;`);
  };

  const id = { customer: randomUUID(), field: randomUUID(), product: randomUUID(), rig: randomUUID(), crew: randomUUID(), job: randomUUID(), line: randomUUID(), load: randomUUID() };
  const tag = id.customer.slice(0, 6).toUpperCase();
  const number = `AP-${id.job.slice(0, 6).toUpperCase()}`;
  const entries = () => localSql(`SELECT string_agg(trim_scale(applied_acres)::text, ',' ORDER BY applied_acres DESC) FROM public.job_applied_records WHERE job_id='${id.job}';`);
  // A killed run's value wins over the one it left on.
  const batchSwitch = batchSwitchBefore() ?? localSql(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`);
  rememberBatchSwitch(batchSwitch);
  try {
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${id.customer}','Phone Test Farm ${tag} (invented)',true,1);
      INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${id.field}','${id.customer}','Phone Test Field ${tag}',40,true,'IA');
      INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup)
        VALUES ('${id.product}','Phone Test Product ${tag}','liquid','Gal','Gal','gal',5,12,13,14,true,false);
      INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${id.rig}','Phone Test Rig ${tag}','ground','active');
      INSERT INTO public.ground_crews(id,name,created_by) VALUES ('${id.crew}','Phone Test Crew ${tag}','${actor}');
      INSERT INTO public.ground_crew_members(crew_id,name,is_active) VALUES ('${id.crew}','Phone Test Mixer ${tag}',true);
      SET LOCAL session_replication_role = origin; COMMIT;
      INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order) VALUES ('${id.product}','Main Warehouse',1000,0,0);
      UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';
      INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season)
        VALUES ('${id.job}','${number}','${id.customer}',current_date,'scheduled','${actor}','${id.rig}',40,10,'${actor}',public.compute_season(current_date));
      INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${id.job}','${id.field}',40,0);
      INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse)
        VALUES ('${id.line}','${id.job}','${id.product}',10,'gal',0.25,'gal',false,500,1200,0,'Main Warehouse');`);
    const inputs = JSON.stringify([{ product_id: id.product, amount: 10, unit: 'gal', job_id: id.job, job_chemical_id: id.line }]);
    as('admin', `SELECT public.confirm_field_load('${id.load}'::uuid,'${id.rig}'::uuid,'Phone Test Mixer ${tag}',400,390,NULL,NULL,
      ARRAY['${id.job}'::uuid],'${inputs}'::jsonb,'confirm-${id.load}') \\g /dev/null`);
    as('applicator', '');

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.locator('button[type="submit"]').click();
    await expect(page).not.toHaveURL(/login/);
    await page.goto('/applicator-phone');
    await page.getByRole('button', { name: new RegExp(number) }).click();

    const save = page.getByRole('button', { name: 'Save work entry' });
    const acres = page.getByLabel('Acres for load 1', { exact: true });
    const load = page.getByLabel('Load and revision 1');
    const notice = page.getByText('This entry may already be saved.', { exact: true });

    // 1. Reload loads keeps the tank, acres and finish.
    await startEntry(page, tag, '5');
    // Everything below is already true before the tap, so wait for the fresh list first: its answer, then the loading state's end.
    let releaseList = () => {};
    const listHeld = new Promise<void>((resolve) => { releaseList = resolve; });
    await page.route('**/rest/v1/rpc/get_job_field_loads', async (route) => { await listHeld; await route.continue(); }, { times: 1 });
    const freshList = page.waitForResponse('**/rest/v1/rpc/get_job_field_loads');
    await page.getByRole('button', { name: 'Reload loads' }).click();
    await expect(acres).toBeDisabled();
    releaseList();
    expect((await freshList).ok()).toBe(true);
    await expect(acres).toBeEnabled();
    await expect(save).toBeEnabled();
    await expect(load).toContainText(`Phone Test Rig ${tag}`);
    await expect(acres).toHaveValue('5');
    await expect(page.getByLabel('When this load finished')).toContainText('Load not finished yet');

    // 2. The database saves the entry, but the phone never gets the answer.
    const keysSent: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().includes('/rpc/save_field_work_pass')) keysSent.push(request.postDataJSON().p_idempotency_key);
    });
    await page.route('**/rest/v1/rpc/save_field_work_pass', async (route) => {
      await route.fetch();
      await route.abort('failed');
    }, { times: 1 });
    await save.click();
    await expect(notice).toBeVisible();
    await expect.poll(entries).toBe('5');
    expect(keysSent).toHaveLength(1);
    expect(await keysKept(page)).toEqual([keysSent[0]]);

    // 3. After a reload it still says so, and sending it again records nothing twice.
    await page.reload();
    await page.getByRole('button', { name: new RegExp(number) }).click();
    await page.getByRole('button', { name: new RegExp(`Phone Test Field ${tag}`) }).click();
    await expect(notice).toBeVisible();
    // Locked as sent: the answers show, and there is nothing to change.
    await expect(page.getByRole('region', { name: 'Entry as sent' })).toContainText(`Phone Test Rig ${tag}`);
    await expect(acres).toHaveCount(0);
    expect(await keysKept(page)).toEqual([keysSent[0]]);
    await page.screenshot({ path: test.info().outputPath('01-may-be-saved.png'), fullPage: true });
    await page.getByRole('button', { name: 'Send again' }).click();
    await expect(page.getByText(/^Work entry saved\./).first()).toBeVisible();
    expect(entries()).toBe('5');
    expect(keysSent).toEqual([keysSent[0], keysSent[0]]);
    expect(await keysKept(page)).toEqual([]);

    // 4. Nothing is kept after that.
    await page.getByRole('button', { name: new RegExp(`Phone Test Field ${tag}`) }).click();
    await expect(page.getByRole('heading', { name: "Today's work entry" })).toBeVisible();
    await expect(acres).toHaveValue('');
    await expect(notice).toHaveCount(0);
  } finally {
    as('admin', '');
    localSql(`UPDATE public.app_settings SET setting_value='${batchSwitch.replaceAll("'", "''")}' WHERE setting_key='field_batch_stock_enabled';`);
    removeApplicatorPhoneTestRows();
    forgetBatchSwitch();
    expect(localSql(`SELECT count(*) FROM public.jobs WHERE customer_id='${id.customer}';`)).toBe('0');
  }
});

/** The retry keys of the unanswered requests the phone is holding, across fields. */
function keysKept(page: Page): Promise<string[]> {
  return page.evaluate(() => Object.keys(localStorage).filter((slot) => slot.startsWith('crx_field_unanswered:'))
    .map((slot) => (JSON.parse(localStorage.getItem(slot)!) as { key: string }).key));
}

/** Opens the field and answers everything, for the tank that is not finished yet. */
async function startEntry(page: Page, tag: string, acres: string) {
  await page.getByRole('button', { name: new RegExp(`Phone Test Field ${tag}`) }).click();
  await page.getByLabel('Load and revision 1').click();
  await page.getByRole('option', { name: new RegExp(`Phone Test Rig ${tag}`) }).click();
  await page.getByLabel('Acres for load 1', { exact: true }).fill(acres);
  await page.getByRole('checkbox', { name: 'I sprayed at this rate.' }).check();
  await page.getByRole('button', { name: 'Now' }).first().click();
  await page.getByRole('checkbox', { name: `Phone Test Mixer ${tag}` }).check();
  await page.getByLabel('When this load finished').click();
  await page.getByRole('option', { name: 'Load not finished yet' }).click();
  await page.getByRole('checkbox', { name: 'I confirm the field is finished.' }).check();
}
