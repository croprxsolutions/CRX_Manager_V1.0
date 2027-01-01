import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// A closed tank-stock job with three products, as a sales rep in a real browser. Until 20270507210000 a rep had to save each of the
// job screen's prices before billing it, with Save price or Save all prices. Now the farm pays its own price and the job's is an
// estimate, so there is nothing to save: the bill has the list prices, and the one below cost is marked at once. Neither button can
// show; their lost answers and interruptions are in FieldJobSaveAllPrices.test.tsx. Invented data only; the local login plays the
// rep and is put back, with the batch switch, afterwards.
const email = process.env.LOCAL_TEST_EMAIL!;
const login = email.replaceAll("'", "''");
const asUser = (actor: string, sql: string) => localSql(`BEGIN;
  SELECT set_config('request.jwt.claims','{"sub":"${actor}","role":"authenticated"}',true) \\g /dev/null
  SELECT set_config('request.jwt.claim.sub','${actor}',true) \\g /dev/null
  SET LOCAL ROLE authenticated;
  ${sql}
  COMMIT;`);
const asOwner = (sql: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`);
const setRole = (actor: string, role: string) => asOwner(`UPDATE public.profiles SET role = '${role}' WHERE id = '${actor}';`);

interface Product { id: string; name: string; cents: number; gallons: number }
interface Job { job: string; products: Product[] }

/** 40 ac on one field, sprayed and closed, with three products in the order the bill lists them. List prices $4.00, which is below its cost of $5.00, $12.00 and $8.50; the job screen has $10.00 for each. */
function makeJob(actor: string, tag: string): Job {
  const id = { farm: randomUUID(), field: randomUUID(), rig: randomUUID(), crew: randomUUID(), job: randomUUID(), load: randomUUID() };
  const products = ([['Crop Oil', 400, 4], ['Weedout', 1200, 6], ['Wetter', 850, 2]] as const).map(([name, cents, gallons]) =>
    ({ id: randomUUID(), line: randomUUID(), name: `${name} ${tag}`, cents, gallons }));
  asOwner(`INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${id.farm}','Save All Farm ${tag} (invented)',true,1);
    INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${id.field}','${id.farm}','North ${tag}',40,true,'IA');
    INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup)
      VALUES ${products.map((p) => `('${p.id}','${p.name}','liquid','Gal','Gal','gal',5,${p.cents / 100},13,14,true,false)`).join(',')};
    INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${id.rig}','Save All Rig ${tag}','ground','active');
    INSERT INTO public.ground_crews(id,name,created_by) VALUES ('${id.crew}','Save All Crew ${tag}','${actor}');
    INSERT INTO public.ground_crew_members(crew_id,name,is_active) VALUES ('${id.crew}','Save All Mixer ${tag}',true);`);
  localSql(`INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order)
      VALUES ${products.map((p) => `('${p.id}','Main Warehouse',1000,0,0)`).join(',')};
    UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season)
      VALUES ('${id.job}','SA-${tag}','${id.farm}',current_date,'scheduled','${actor}','${id.rig}',40,6.5,'${actor}',public.compute_season(current_date));
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${id.job}','${id.field}',40,0);
    INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse)
      VALUES ${products.map((p, i) => `('${p.line}','${id.job}','${p.id}',${p.gallons},'gal',${p.gallons / 40},'gal',false,500,1000,${i},'Main Warehouse')`).join(',')};`);
  const inputs = JSON.stringify(products.map((p) => ({ product_id: p.id, amount: p.gallons, unit: 'gal', job_id: id.job, job_chemical_id: p.line })));
  asUser(actor, `SELECT public.confirm_field_load('${id.load}'::uuid,'${id.rig}'::uuid,'Save All Mixer ${tag}',260,248,NULL,NULL,
    ARRAY['${id.job}'::uuid],'${inputs}'::jsonb,'confirm-${id.load}') \\g /dev/null`);
  const rev = localSql(`SELECT current_revision_id FROM public.field_loads WHERE id='${id.load}';`);
  setRole(actor, 'applicator');
  const pass = { field_id: id.field, applicator_id: actor, vehicle_id: id.rig, carrier_rate_gpa: 6.5, start_at: '2026-12-09T15:00:00Z', end_at: '2026-12-09T16:00:00Z',
    segments: [{ load_id: id.load, sprayed_revision_id: rev, observed_revision_id: rev, applied_acres: 40 }] };
  const gauge = { load_id: id.load, observed_revision_id: rev, leftover_gallons: 0, disposition: 'ran_dry' };
  asUser(actor, `SELECT public.save_field_work_pass('${id.job}'::uuid,'${JSON.stringify(pass)}'::jsonb,NULL,NULL,'${JSON.stringify(gauge)}'::jsonb,'pass-${id.field}') \\g /dev/null`);
  asUser(actor, `SELECT public.set_field_job_done('${id.job}'::uuid,true,'done-${id.job}') \\g /dev/null`);
  setRole(actor, 'admin');
  asUser(actor, `SELECT public.close_field_job('${id.job}'::uuid,'close-${id.job}') \\g /dev/null`);
  setRole(actor, 'sales_rep');
  return { job: id.job, products };
}

const choices = ({ job }: Job) => localSql(`SELECT count(*) FROM public.field_job_billing_choices WHERE job_id = '${job}';`);

async function openBilling(page: Page, { job }: Job) {
  await page.goto(`/jobs/${job}?tab=billing`);
  const panel = page.locator('#job-billing');
  await expect(panel.getByRole('button', { name: 'Make invoice', exact: true })).toBeEnabled({ timeout: 30_000 });
  await expect(panel).toHaveAttribute('aria-busy', 'false');
  return panel;
}

test('a rep has no price to save before the bill: it has the list prices, and one below cost is marked', async ({ page }) => {
  test.setTimeout(300_000);
  const out = process.env.WALK_OUT ?? test.info().outputPath();
  mkdirSync(out, { recursive: true });
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${login}';`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  const startRole = localSql(`SELECT role FROM public.profiles WHERE id = '${actor}';`);
  const batchSwitch = localSql(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`);
  // The job is sprayed Dec 9; a later start date in this database would leave nothing to bill.
  expect(localSql(`SELECT COALESCE(NULLIF(setting_value,''),'2026-12-09') <= '2026-12-09' FROM public.app_settings WHERE setting_key='field_billing_start_date';`)).toBe('t');
  const startDate = localSql(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_billing_start_date';`);
  const run = randomUUID().slice(0, 6).toUpperCase();
  try {
    setRole(actor, 'admin');
    // Without a start date no invoice can be made.
    asOwner(`UPDATE public.app_settings SET setting_value='2026-12-05' WHERE setting_key='field_billing_start_date' AND setting_value='';`);
    const made = makeJob(actor, `${run}-A`);
    await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.locator('button[type="submit"]').click();
    await expect(page).not.toHaveURL(/login/);

    const panel = await openBilling(page, made);
    await expect(panel.getByRole('button', { name: /^Save (price|all)/ })).toHaveCount(0);
    await expect(panel.getByText('Before this job can be billed')).toHaveCount(0);
    // 4 gal at $4.00 + 6 at $12.00 + 2 at $8.50 = $16.00 + $72.00 + $17.00, not 12 gal at the job's $10.00.
    await expect(panel.getByText('$105.00').first()).toBeVisible();
    await expect(panel.getByText('Below cost').first()).toBeVisible();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    for (const [name, width] of [['phone', 375], ['tablet', 820], ['desktop', 1440]] as const) {
      await page.setViewportSize({ width, height: 900 });
      await panel.scrollIntoViewIfNeeded();
      await panel.screenshot({ path: `${out}/01-nothing-to-save-${name}.png` });
      const over = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await expect.poll(over, { message: `no sideways scroll at ${width}px` }).toBeLessThanOrEqual(0);
    }
    // Below cost asks for a reason, as any other bill does.
    await panel.getByRole('button', { name: 'Make invoice', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(new RegExp(`below cost for ${made.products[0].name}\\.`))).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(choices(made)).toBe('0');
  } finally {
    setRole(actor, startRole);
    // Nothing was billed here, so a blank start date goes back to blank.
    asOwner(`UPDATE public.app_settings SET setting_value='${startDate}' WHERE setting_key='field_billing_start_date' AND '${startDate}'='';`);
    localSql(`UPDATE public.app_settings SET setting_value='${batchSwitch}' WHERE setting_key='field_batch_stock_enabled';`);
  }
});
