import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { batchSwitchBefore, forgetBatchSwitch, rememberBatchSwitch, removeApplicatorPhoneTestRows, restoreLocalAdmin } from './applicator-phone-cleanup';
import { localSql } from './local-db';

// A tank corrected after its finish was recorded: the applicator's phone shows the old finish, still counts it, and lets the
// applicator record it again with an entry. Another tank mixed on the rig since makes "staying in the tank" a refusal that saves
// nothing. Invented data only, named so applicator-phone-cleanup.ts removes it; the local admin login plays both people.
// After a killed run: node scripts/local-app/walkthrough.mjs test applicator-phone-restore.spec.ts
const OLD = "This tank's mix was corrected after its finish was recorded (250 gallons left, moved to a tote). Record its finish again, or answer Load not finished yet.";

test("the phone records a corrected tank's finish again", async ({ page }) => {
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

  const id = { customer: randomUUID(), field: randomUUID(), product: randomUUID(), rig: randomUUID(), crew: randomUUID() };
  const tag = id.customer.slice(0, 6).toUpperCase();
  const jobs = [randomUUID(), randomUUID()].map((job) => ({ job, line: randomUUID(), load: randomUUID(), number: `AP-${job.slice(0, 6).toUpperCase()}` }));
  const [mine, next] = jobs;
  const inputs = ({ job, line }: typeof mine, amount: number) => JSON.stringify([{ product_id: id.product, amount, unit: 'gal', job_id: job, job_chemical_id: line }]);
  const confirm = (tank: typeof mine) => as('admin', `SELECT public.confirm_field_load('${tank.load}'::uuid,'${id.rig}'::uuid,'Phone Test Mixer ${tag}',400,390,NULL,NULL,
    ARRAY['${tank.job}'::uuid],'${inputs(tank, 10)}'::jsonb,'confirm-${tank.load}') \\g /dev/null`);
  const revision = () => localSql(`SELECT current_revision_id FROM public.field_loads WHERE id='${mine.load}';`);
  const finish = () => localSql(`SELECT leftover_disposition || ' ' || trim_scale(leftover_gallons) || (CASE WHEN leftover_recorded_revision_id = current_revision_id THEN ', up to date' ELSE ', out of date' END)
    FROM public.field_loads WHERE id='${mine.load}';`);
  const entries = () => localSql(`SELECT string_agg(trim_scale(applied_acres)::text, ',' ORDER BY applied_acres DESC) FROM public.job_applied_records WHERE job_id='${mine.job}';`);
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
        VALUES ${jobs.map(({ job, number }) => `('${job}','${number}','${id.customer}',current_date,'scheduled','${actor}','${id.rig}',40,10,'${actor}',public.compute_season(current_date))`).join(',')};
      INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ${jobs.map(({ job }) => `('${job}','${id.field}',40,0)`).join(',')};
      INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse)
        VALUES ${jobs.map(({ job, line }) => `('${line}','${job}','${id.product}',10,'gal',0.25,'gal',false,500,1200,0,'Main Warehouse')`).join(',')};`);
    // 100 of 400 gallons sprayed and 250 put in a tote, then another tank is mixed on the rig, then the first is corrected.
    confirm(mine);
    const pass = { field_id: id.field, applicator_id: actor, vehicle_id: id.rig, carrier_rate_gpa: 10, start_at: new Date().toISOString(),
      segments: [{ load_id: mine.load, sprayed_revision_id: revision(), observed_revision_id: revision(), applied_acres: 10 }] };
    const gauge = { load_id: mine.load, observed_revision_id: revision(), leftover_gallons: 250, disposition: 'to_tote' };
    as('applicator', `SELECT public.save_field_work_pass('${mine.job}'::uuid,'${JSON.stringify(pass)}'::jsonb,NULL,NULL,'${JSON.stringify(gauge)}'::jsonb,'pass-${mine.load}') \\g /dev/null`);
    confirm(next);
    as('admin', `SELECT public.correct_field_load('${mine.load}'::uuid,'${revision()}'::uuid,'Scale ticket','${inputs(mine, 11)}'::jsonb,'correct-${mine.load}') \\g /dev/null`);
    expect(finish()).toBe('to_tote 250, out of date');
    as('applicator', '');

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.locator('button[type="submit"]').click();
    await expect(page).not.toHaveURL(/login/);
    await page.goto('/applicator-phone');
    await page.getByRole('button', { name: new RegExp(mine.number) }).click();

    const answer = async (name: string) => {
      await page.getByLabel('When this load finished').click();
      await page.getByRole('option', { name }).click();
    };
    const save = page.getByRole('button', { name: 'Save work entry' });

    // 1. "Staying in the tank" is refused, because another tank was mixed since. Nothing is saved; without a finish it is.
    await startEntry(page, tag, '5');
    await expect(page.getByText(OLD)).toBeVisible();
    await answer('Gallons left, staying in the tank');
    await page.getByLabel('Gallons left', { exact: true }).fill('250');
    await page.screenshot({ path: test.info().outputPath('01-corrected-tank.png'), fullPage: true });
    await save.click();
    await expect(page.getByText(/This rig has mixed another tank since.*Nothing was saved\. Ask the mixer or the office to record this tank's finish/).first()).toBeVisible();
    expect(entries()).toBe('10');
    await answer('Load not finished yet');
    await save.click();
    await expect(page.getByText(/^Work entry saved\./).first()).toBeVisible();
    expect(entries()).toBe('10,5');
    expect(finish()).toBe('to_tote 250, out of date');

    // 2. The old 250 gallons still count: 150 sprayed and 20 more is over the tank, until a new finish takes their place.
    await startEntry(page, tag, '2');
    await answer('Load not finished yet');
    await expect(page.getByRole('alert').filter({ hasText: "This tank's finish was recorded with 250 gallons left." })).toBeVisible();
    await expect(save).toBeDisabled();
    await answer('Gallons left, moved to a tote');
    await page.getByLabel('Gallons left', { exact: true }).fill('230');
    await save.click();
    await expect.poll(entries).toBe('10,5,2');
    expect(finish()).toBe('to_tote 230, up to date');

    // 3. Now it is recorded, also after a reload: only one answer is left.
    await page.reload();
    await page.getByRole('button', { name: new RegExp(mine.number) }).click();
    await startEntry(page, tag, '1');
    await expect(page.getByText("This tank's finish is already recorded. Answer Load not finished yet.", { exact: true })).toBeVisible();
    await page.getByLabel('When this load finished').click();
    await expect(page.getByRole('option', { name: 'Ran dry' })).toBeDisabled();
    await page.screenshot({ path: test.info().outputPath('02-recorded.png'), fullPage: true });
  } finally {
    as('admin', '');
    localSql(`UPDATE public.app_settings SET setting_value='${batchSwitch.replaceAll("'", "''")}' WHERE setting_key='field_batch_stock_enabled';`);
    removeApplicatorPhoneTestRows();
    forgetBatchSwitch();
    expect(localSql(`SELECT count(*) FROM public.jobs WHERE customer_id='${id.customer}';`)).toBe('0');
  }
});

/** Opens the field and answers everything but how the tank finished, for the tank's current mix. */
async function startEntry(page: Page, tag: string, acres: string) {
  await page.getByRole('button', { name: new RegExp(`Phone Test Field ${tag}`) }).click();
  await page.getByLabel('Load and revision 1').click();
  await page.getByRole('option', { name: /mix 2 \(current\)/ }).click();
  await page.getByLabel('Acres for load 1', { exact: true }).fill(acres);
  await page.getByRole('checkbox', { name: 'I sprayed at this rate.' }).check();
  await page.getByRole('button', { name: 'Now' }).first().click();
  await page.getByRole('checkbox', { name: `Phone Test Mixer ${tag}` }).check();
  await page.getByRole('checkbox', { name: 'I confirm the field is finished.' }).check();
}
