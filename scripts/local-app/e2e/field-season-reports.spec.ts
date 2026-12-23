import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// Season Reports page: season acres and the blend report read the real database functions. Invented data only, in an
// old season nothing else uses: a batch job on a CRX service (one field split 60/40 between two growers, one load with a
// customer-supplied product, one load nobody sprayed from) and an older-style job flown by an outside applicator.
const SEASON = 2024;
const EMPTY_SEASON = 2023;
const tag = randomUUID().slice(0, 6).toUpperCase();
const farm = `Invented Farm ${tag}`;
const neighbor = `Invented Neighbor ${tag}`;
const ground = `Invented Ground ${tag}`;
const air = `Invented Air ${tag}`;
const flyer = `Invented Flyers ${tag}`;
const person = (key: string) => localSql(`SELECT id FROM public.profiles WHERE email = '${process.env[`LOCAL_${key}_EMAIL`]!.replaceAll("'", "''")}';`);
let batchSwitch = '';
let rep = '';
let repDenied = 'NULL';

function asUser(actor: string, sql: string) {
  localSql(`BEGIN;
    SELECT set_config('request.jwt.claims','{"sub":"${actor}","role":"authenticated"}',true) \\g /dev/null
    SELECT set_config('request.jwt.claim.sub','${actor}',true) \\g /dev/null
    SET LOCAL ROLE authenticated;
    ${sql}
    COMMIT;`);
}

/** Sets the rep's turned-off pages (a SQL array), as an admin: only an admin may change page access. */
function setDeniedPages(pages: string) {
  localSql(`BEGIN; SELECT set_config('request.jwt.claim.sub','${person('TEST')}',true) \\g /dev/null
    UPDATE public.profiles SET denied_pages = ${pages} WHERE id = '${rep}'; COMMIT;`);
}

/** Moves only this test's own invented jobs out of the season, by their job numbers. */
const clearSeason = () => localSql(`BEGIN; SET LOCAL session_replication_role = replica;
  UPDATE public.jobs SET season = 2000 WHERE season = ${SEASON} AND job_number ~ '^(AIR|GROUND|DONE)-[0-9A-F]{6}$'; COMMIT;`);

function makeData() {
  const admin = person('TEST');
  const crew = person('APPLICATOR');
  const id = Object.fromEntries(['farm', 'neighbor', 'north', 'south', 'west', 'herbicide', 'adjuvant', 'rig', 'ground', 'air', 'vendor', 'job', 'airJob', 'east', 'addedPass', 'doneJob', 'doneRecord',
    'crewId', 'line1', 'line2', 'line3', 'load', 'spareLoad', 'airPass'].map((k) => [k, randomUUID()]));
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${id.farm}','${farm}',true,1),('${id.neighbor}','${neighbor}',true,1);
    INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${id.north}','${id.farm}','North ${tag}',40,true,'IA'),
      ('${id.south}','${id.farm}','South ${tag}',30.5,true,'IA'),('${id.west}','${id.neighbor}','West ${tag}',80,true,'IA'),
      ('${id.east}','${id.farm}','East ${tag}',10,true,'IA');
    INSERT INTO public.field_billing_defaults(field_id,customer_id,split_pct,is_primary) VALUES ('${id.north}','${id.farm}',100,true),
      ('${id.south}','${id.farm}',60,true),('${id.south}','${id.neighbor}',40,false),('${id.west}','${id.neighbor}',100,true);
    INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup)
      VALUES ('${id.herbicide}','Invented Herbicide ${tag}','liquid','Gal','Gal','gal',5,12,13,14,true,false),
        ('${id.adjuvant}','Invented Adjuvant ${tag}','liquid','Gal','Gal','gal',5,12,13,14,true,false);
    INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${id.rig}','Invented Rig ${tag}','ground','active');
    INSERT INTO public.ground_crews(id,name,created_by) VALUES ('${id.crewId}','Invented Crew ${tag}','${admin}');
    INSERT INTO public.ground_crew_members(crew_id,name,is_active) VALUES ('${id.crewId}','Invented Mixer ${tag}',true);
    INSERT INTO public.vendors(id,name) VALUES ('${id.vendor}','${flyer}');
    INSERT INTO public.application_services(id,name,default_rate_per_acre_cents,bills_customer,outside_vendor_id)
      VALUES ('${id.ground}','${ground}',800,true,NULL),('${id.air}','${air}',1200,false,'${id.vendor}');
    INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order) VALUES ('${id.herbicide}','Main Warehouse',1000,0,0);
    COMMIT;
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,total_acres,season,application_service_id)
      VALUES ('${id.airJob}','AIR-${tag}','${id.neighbor}',current_date,'scheduled',80,${SEASON},'${id.air}');
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${id.airJob}','${id.west}',80,0);
    INSERT INTO public.job_applied_records(id,job_id,application_date) VALUES ('${id.airPass}','${id.airJob}',current_date);
    INSERT INTO public.job_applied_record_fields(application_record_id,field_id,applied_acres) VALUES ('${id.airPass}','${id.west}',80);
    BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.job_applied_records(id,job_id,application_date) VALUES ('${id.addedPass}','${id.airJob}',current_date);
    INSERT INTO public.job_applied_record_fields(application_record_id,field_id,applied_acres,extra_field,extra_added_under_customer_id)
      VALUES ('${id.addedPass}','${id.east}',10,true,'${id.farm}');
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,total_acres,season,application_service_id)
      VALUES ('${id.doneJob}','DONE-${tag}','${id.farm}',current_date,'completed',25,${SEASON},'${id.ground}');
    INSERT INTO public.application_records(id,record_number,source_type,source_id,customer_id,application_date,total_acres,season)
      VALUES ('${id.doneRecord}','INVENTED-${tag}','job','${id.doneJob}','${id.farm}',current_date,25,${SEASON});
    INSERT INTO public.application_record_fields(application_record_id,field_id,acres,sort_order) VALUES ('${id.doneRecord}','${id.north}',25,0);
    COMMIT;
    UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season,application_service_id)
      VALUES ('${id.job}','GROUND-${tag}','${id.farm}',current_date,'scheduled','${crew}','${id.rig}',70.5,5,'${admin}',${SEASON},'${id.ground}');
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${id.job}','${id.north}',40,0),('${id.job}','${id.south}',30.5,1);
    INSERT INTO public.job_field_shares(job_id,field_id,customer_id,split_pct,is_primary) VALUES ('${id.job}','${id.north}','${id.farm}',100,true),
      ('${id.job}','${id.south}','${id.farm}',60,true),('${id.job}','${id.south}','${id.neighbor}',40,false) ON CONFLICT DO NOTHING;
    INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse,source_vendor_id)
      VALUES ('${id.line1}','${id.job}','${id.herbicide}',14.1,'gal',0.2,'gal',500,1200,0,'Main Warehouse',NULL),
        ('${id.line3}','${id.job}','${id.herbicide}',3,'gal',0.04,'gal',0,0,2,NULL,(SELECT id FROM public.vendors WHERE is_customer_source)),
        ('${id.line2}','${id.job}','${id.adjuvant}',7.05,'gal',0.1,'gal',0,0,1,NULL,(SELECT id FROM public.vendors WHERE is_customer_source));`);
  expect(localSql(`SELECT stock_path FROM public.jobs WHERE id='${id.job}';`)).toBe('batch');
  const confirm = (load: string, gallons: number, carrier: number, inputs: object[]) => asUser(admin, `SELECT public.confirm_field_load('${load}'::uuid,'${id.rig}'::uuid,
    'Invented Mixer ${tag}',${gallons},${carrier},NULL,NULL,ARRAY['${id.job}'::uuid],'${JSON.stringify(inputs)}'::jsonb,'confirm-${load}') \\g /dev/null`);
  const herbicide = (amount: number) => ({ product_id: id.herbicide, amount, unit: 'gal', job_id: id.job, job_chemical_id: id.line1 });
  // The herbicide is ours and the grower's, so the season report gets it as one mixed line.
  confirm(id.load, 400, 377, [herbicide(14.1), { ...herbicide(3), job_chemical_id: id.line3 }, { product_id: id.adjuvant, amount: 5.9, unit: 'gal', job_id: id.job, job_chemical_id: id.line2 }]);
  const rev = localSql(`SELECT current_revision_id FROM public.field_loads WHERE id='${id.load}';`);
  [[id.north, 40, 15], [id.south, 30.5, 17]].forEach(([field, acres, hour]) => {
    const body = JSON.stringify({ field_id: field, applicator_id: crew, vehicle_id: id.rig, carrier_rate_gpa: 5,
      start_at: new Date(Date.UTC(2026, 11, 8, Number(hour))).toISOString(), end_at: new Date(Date.UTC(2026, 11, 8, Number(hour) + 1)).toISOString(),
      segments: [{ load_id: id.load, sprayed_revision_id: rev, observed_revision_id: rev, applied_acres: acres }] });
    asUser(crew, `SELECT public.save_field_work_pass('${id.job}'::uuid,'${body}'::jsonb,NULL,NULL,NULL,'${field}-${id.job}') \\g /dev/null`);
  });
  const spareRig = randomUUID();
  localSql(`INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${spareRig}','Invented Spare Rig ${tag}','ground','active');`);
  asUser(admin, `SELECT public.confirm_field_load('${id.spareLoad}'::uuid,'${spareRig}'::uuid,'Invented Mixer ${tag}',100,98,NULL,NULL,
    ARRAY['${id.job}'::uuid],'${JSON.stringify([herbicide(2)])}'::jsonb,'confirm-${id.spareLoad}') \\g /dev/null`);
}

async function signIn(page: Page, key: 'TEST' | 'REP' | 'APPLICATOR') {
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.goto('/login');
  await page.locator('#email').fill(process.env[`LOCAL_${key}_EMAIL`]!);
  await page.locator('#password').fill(process.env[`LOCAL_${key}_PASSWORD`]!);
  await page.locator('button[type="submit"]').click();
  await expect(page).not.toHaveURL(/login/);
}

async function pickSeason(page: Page, season: number) {
  await page.getByRole('button', { name: /Season/ }).filter({ hasText: /^\D*\d{4}\D*$/ }).first().click();
  await page.getByRole('option', { name: String(season), exact: true }).click();
}

async function csv(page: Page) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download CSV' }).click();
  const file = await download;
  const path = test.info().outputPath(file.suggestedFilename());
  await file.saveAs(path);
  const [table, notes] = readFileSync(path, 'utf8').replace(/^\uFEFF/, '').split(/\n(?:"",?)+\n/); // a blank line, then the notes
  expect(notes).toContain('How to read these numbers');
  return table.split('\n');
}

const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
/** Nothing may push the page itself sideways; a wide table scrolls inside its own box. */
const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test.beforeAll(() => {
  batchSwitch = localSql(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`);
  rep = person('REP');
  repDenied = localSql(`SELECT quote_nullable(denied_pages::text) FROM public.profiles WHERE id = '${rep}';`);
  setDeniedPages("'{}'");
  clearSeason();
  makeData();
});
test.afterAll(() => {
  localSql(`UPDATE public.app_settings SET setting_value='${batchSwitch.replaceAll("'", "''")}' WHERE setting_key='field_batch_stock_enabled';`);
  setDeniedPages(`${repDenied}::text[]`);
  clearSeason();
});

test('admin: season acres by service and grower, service filter, CSV, print, empty and failed reads', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page, 'TEST');
  await page.getByRole('button', { name: /Expand Spray Fields/ }).click();
  await page.getByRole('link', { name: 'Season Reports' }).first().click();
  await expect(page.getByRole('heading', { name: 'Season Reports' })).toBeVisible();
  await pickSeason(page, SEASON);
  await expect(page.getByText('160.50 acres on 5 lines')).toBeVisible();
  const byService = page.locator('#acres-acres-by-service');
  const byGrower = page.locator('#acres-acres-by-grower');
  await expect(byService).toContainText(`${air} · ${flyer}90.00 ac`);
  await expect(byService).toContainText(`${ground}70.50 ac`);
  await expect(byGrower).toContainText(`${farm}58.30 ac`); // 40 + 60% of 30.5
  await expect(byGrower).toContainText('Crew-added field: check who pays10.00 ac'); // in no grower's total
  await expect(byGrower).toContainText(`${neighbor}92.20 ac`); // 80 + 40% of 30.5
  await expect(page.locator('#acres-not-counted')).toContainText('25.00 acres on 1 finished job are not in this report');
  await expect(page.locator('#acres-not-counted')).toContainText(`DONE-${tag} · North ${tag} · ${ground}`);
  await expect(page.getByRole('row').filter({ hasText: `East ${tag}` })).toContainText('Crew-added field: check who pays');
  await expect(page.getByRole('row').filter({ hasText: `West ${tag}` })).toContainText('No tank record');
  await expect(page.getByRole('row').filter({ hasText: `North ${tag}` })).toContainText('(customer supplied)');
  await expect(page.getByRole('row').filter({ hasText: `North ${tag}` })).toContainText('8.55 gal (1.5 gal of it customer supplied)');
  await noSidewaysScroll(page);
  await shot(page, '1-admin-acres-1440');
  const all = await csv(page);
  test.info().annotations.push({ type: 'season-acres-csv', description: all.join('\n') });
  expect(all).toHaveLength(13); // the header, 5 lines, 2 service totals, 2 grower totals, the added field, the report total and the job not counted
  const acresColumn = all[0].slice(1, -1).split('","').indexOf('Acres');
  expect(all.slice(1).reduce((sum, line) => sum + Number(line.slice(1, -1).split('","')[acresColumn]), 0)).toBeCloseTo(160.5, 6);
  expect(all[11]).toMatch(/^"Report total".*"160\.5"/);
  expect(all[12]).toMatch(new RegExp(`^"Not counted.*DONE-${tag}.*"25"$`));

  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await expect(page.locator('.crx-print-report')).toContainText('160.50 acres on 5 lines');
  await expect(page.locator('.crx-print-report')).toContainText('25.00 acres on 1 finished job are not in this report');
  await shot(page, '2-admin-acres-print');
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await page.emulateMedia({ media: null });

  await page.getByRole('button', { name: /All services/ }).click();
  await page.getByRole('option', { name: `${air} · ${flyer}` }).click();
  await expect(page.getByText('90.00 acres on 2 lines')).toBeVisible();
  await expect(page.locator('#acres-not-counted')).toHaveCount(0); // that job was the ground service
  expect(await csv(page)).toHaveLength(7);

  await pickSeason(page, EMPTY_SEASON);
  await expect(page.getByText('No acres for this service in this season')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
  await shot(page, '3-admin-acres-empty');

  await page.route(/rpc\/get_field_season_acres_report/, (route) => route.abort());
  await pickSeason(page, SEASON);
  await expect(page.getByText('Season acres could not be loaded')).toBeVisible();
  await shot(page, '4-admin-acres-failed');
  await page.unroute(/rpc\/get_field_season_acres_report/);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('90.00 acres on 2 lines')).toBeVisible(); // the picked service is still picked
});

test('sales rep: both reports on phone, tablet and computer widths; blend sources, dates and refusal', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page, 'REP');
  await page.goto('/field-season-reports');
  await pickSeason(page, SEASON);
  await expect(page.getByText('160.50 acres on 5 lines')).toBeVisible();
  await expect(page.locator('#acres-not-counted')).toContainText(`DONE-${tag} · North ${tag} · ${ground}`);
  for (const width of [360, 390, 430, 820, 1180, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByText('160.50 acres on 5 lines')).toBeVisible();
    await noSidewaysScroll(page);
    if (width === 390 || width === 820) await shot(page, `5-rep-acres-${width}`);
  }
  await page.getByRole('tab', { name: 'Blend report' }).click();
  const summary = page.getByText('4 product lines from 2 loads; 1 load has no spraying logged');
  await expect(summary).toBeVisible();
  const adjuvant = page.getByRole('row').filter({ hasText: `Invented Adjuvant ${tag}` });
  await expect(adjuvant).toContainText('Customer supplied');
  await expect(adjuvant).toContainText('5.9');
  await expect(adjuvant).toContainText(`South ${tag}`);
  await expect(page.getByRole('row').filter({ hasText: `Invented Spare Rig ${tag}` })).toContainText('No spraying logged');
  const lines = await csv(page);
  test.info().annotations.push({ type: 'blend-csv', description: lines.join('\n') });
  expect(lines).toHaveLength(5);
  expect(lines.join('\n')).toContain('"CRX stock"');
  for (const width of [360, 390, 430, 820, 1180, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(summary).toBeVisible();
    await noSidewaysScroll(page);
    if (width === 390 || width === 1440) await shot(page, `6-rep-blend-${width}`);
  }
  // Dates: typed crossed, the page says so and holds the read; a later From alone finds nothing.
  const typeDate = async (label: string, digits: string) => {
    await page.getByRole('group', { name: label }).getByRole('spinbutton').first().click();
    await page.keyboard.type(digits);
  };
  await typeDate('From', '12312099');
  await expect(page.getByText('Try a wider date range.')).toBeVisible();
  await typeDate('To', '01012020');
  await expect(page.getByText('To must be on or after From.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
  await shot(page, '6-rep-blend-dates-crossed');
  await typeDate('From', '01012020');
  await typeDate('To', '12312099');
  await expect(summary).toBeVisible();

  await pickSeason(page, EMPTY_SEASON);
  await expect(page.getByText('No field loads found')).toBeVisible();
  await shot(page, '7-rep-blend-empty');

  await page.route(/rpc\/get_field_blend_report/, (route) => route.abort());
  await pickSeason(page, SEASON);
  await expect(page.getByText('Blend report could not be loaded')).toBeVisible();
  await shot(page, '8-rep-blend-failed');
  await page.unroute(/rpc\/get_field_blend_report/);

  // Job Schedule is turned off while the page is open: the database refuses the next read.
  setDeniedPages("ARRAY['jobs']");
  await pickSeason(page, EMPTY_SEASON);
  await expect(page.getByText("Your login can't see this report")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Print' })).toBeDisabled();
  await shot(page, '9-rep-denied');
  // On the next visit the page itself is closed (src/routeBaseline.json covers the menu link).
  await page.goto('/field-season-reports');
  await expect(page).not.toHaveURL(/field-season-reports/);
});

test('applicator: no menu link and no page', async ({ page }) => {
  await signIn(page, 'APPLICATOR');
  await page.goto('/field-season-reports');
  await expect(page).not.toHaveURL(/field-season-reports/);
  await expect(page.getByRole('link', { name: 'Season Reports' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Season Reports' })).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  await shot(page, '10-applicator-blocked');
});
