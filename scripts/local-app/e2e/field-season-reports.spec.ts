import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// Season Reports page: season acres and the blend report read the real database functions. Invented data only, in an old
// season nothing else uses: an open batch job with one sprayed load (one product ours and the grower's, one all the
// grower's) and one load nobody sprayed from; a finished job flown by an outside applicator, with a field the crew added;
// and a finished job with Complete Job acres, a pass logged twice, and acres on a blend ticket alone.
const SEASON = 2024;
const EMPTY_SEASON = 2023;
const SUMMARY = '4 product lines from 2 loads; 1 load has no spraying logged';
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

/** Moves only this test's own jobs out of the season: its job numbers, on its invented farms. */
const clearSeason = () => localSql(`BEGIN; SET LOCAL session_replication_role = replica;
  UPDATE public.jobs SET season = 2000 WHERE season = ${SEASON} AND job_number ~ '^(AIR|GROUND|DONE)-[0-9A-F]{6}$'
    AND customer_id IN (SELECT id FROM public.customers WHERE farm_name ~ '^Invented (Farm|Neighbor) [0-9A-F]{6}$'); COMMIT;`);

function makeData() {
  const admin = person('TEST');
  const crew = person('APPLICATOR');
  const id = Object.fromEntries(['farm', 'neighbor', 'north', 'south', 'west', 'east', 'herbicide', 'adjuvant', 'rig', 'ground', 'job', 'crewId', 'line1', 'line2', 'line3',
    'load', 'spareLoad', 'air', 'vendor', 'airJob', 'airPass', 'addedPass', 'doneJob', 'doneRecord', 'twice1', 'twice2', 'overLogged', 'ticket', 'ticketRecord'].map((k) => [k, randomUUID()]));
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
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,total_acres,season,application_service_id,application_service_vendor_id,application_service_bills_customer) VALUES
      ('${id.airJob}','AIR-${tag}','${id.neighbor}',current_date,'completed',80,${SEASON},'${id.air}','${id.vendor}',false),
      ('${id.doneJob}','DONE-${tag}','${id.farm}',current_date,'completed',25,${SEASON},'${id.ground}',NULL,true);
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${id.airJob}','${id.west}',80,0),('${id.doneJob}','${id.north}',25,0),('${id.doneJob}','${id.south}',12,1);
    INSERT INTO public.job_applied_records(id,job_id,application_date) VALUES ('${id.airPass}','${id.airJob}',current_date),('${id.addedPass}','${id.airJob}',current_date),
      ('${id.twice1}','${id.doneJob}',current_date),('${id.twice2}','${id.doneJob}',current_date),('${id.overLogged}','${id.doneJob}',current_date);
    INSERT INTO public.job_applied_record_fields(application_record_id,field_id,applied_acres,extra_field) VALUES ('${id.airPass}','${id.west}',80,false),
      ('${id.addedPass}','${id.east}',10,true),('${id.twice1}','${id.south}',12,false),('${id.twice2}','${id.south}',12,false),('${id.overLogged}','${id.north}',30,false);
    INSERT INTO public.blend_tickets(id,ticket_number,uploaded_by,customer_id,ticket_date,job_id) VALUES ('${id.ticket}','T-${tag}','${admin}','${id.farm}',current_date,'${id.doneJob}');
    INSERT INTO public.application_records(id,record_number,source_type,source_id,customer_id,application_date,total_acres,season) VALUES
      ('${id.doneRecord}','INVENTED-${tag}','job','${id.doneJob}','${id.farm}',current_date,25,${SEASON}),
      ('${id.ticketRecord}','TICKET-${tag}','blend_ticket','${id.ticket}','${id.farm}',current_date,6,${SEASON});
    INSERT INTO public.application_record_fields(application_record_id,field_id,acres,sort_order) VALUES ('${id.doneRecord}','${id.north}',25,0),('${id.ticketRecord}','${id.east}',6,0);
    UPDATE public.application_records SET sprayed_revision = 1, planned_acres = total_acres WHERE id = '${id.doneRecord}';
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
  // The herbicide is ours and the grower's, so the report lists it once for each.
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

/** The numbers in one CSV column, added up. */
const sumOf = (lines: string[], header: string) => {
  const cells = lines.map((line) => line.slice(1, -1).split('","'));
  return cells.slice(1).reduce((sum, row) => sum + Number(row[cells[0].indexOf(header)]), 0);
};
const openBlend = (page: Page) => page.getByRole('tab', { name: 'Blend report' }).click();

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

test('admin: season acres from the menu, what is not in the totals, service filter, CSV, print, empty and failed reads', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page, 'TEST');
  await page.getByRole('button', { name: /Expand Spray Fields/ }).click();
  await page.getByRole('link', { name: 'Season Reports' }).first().click();
  await expect(page.getByRole('heading', { name: 'Season Reports' })).toBeVisible();
  await pickSeason(page, SEASON);
  // By hand: West 80 + the added East 10 + North 25 from Complete Job. The open job's 70.5, 12 + 12 and the ticket's 6 wait.
  await expect(page.getByText('115.00 acres on 3 lines')).toBeVisible();
  const byService = page.locator('#acres-acres-by-service');
  const byGrower = page.locator('#acres-acres-by-grower');
  const waiting = page.locator('#acres-not-in-totals');
  await expect(byService).toContainText(`${air} · ${flyer}90.00 ac`);
  await expect(byService).toContainText(`${ground}25.00 ac`);
  await expect(byGrower).toContainText(`${farm}25.00 ac`);
  await expect(byGrower).toContainText(`${neighbor}80.00 ac`);
  const whoPays = page.locator('#acres-check-who-pays');
  await expect(byGrower).not.toContainText('check who pays');
  await expect(whoPays).toContainText('Crew-added field: check who pays10.00 ac'); // 25 + 80 + 10 = the report's 115
  await expect(waiting).toContainText('100.50 acres are waiting and are not in the totals.');
  await expect(waiting).toContainText(`GROUND-${tag} · ${farm} · North ${tag} · 12/08/2026 · ${ground}40.00 ac`);
  await expect(waiting).toContainText(`GROUND-${tag} · ${farm} · South ${tag} · 12/08/2026 · ${ground}30.50 ac`);
  await expect(waiting).toContainText('May repeat another pass24.00 ac');
  await expect(waiting).toContainText('Filed from a blend ticket6.00 ac');
  // The crew logged 30 on North and the office finished the job with 25: the 25 count, the 30 are listed.
  await expect(waiting).toContainText('30.00 acres logged by the crew are not used: the jobs were finished with fewer acres on those fields.');
  await expect(waiting).toContainText('Finished with fewer acres30.00 ac');
  await expect(waiting).toContainText('finished with 25.00 ac');
  await expect(page.getByRole('row').filter({ hasText: `North ${tag}` })).toContainText('From Complete Job');
  await expect(page.getByRole('row').filter({ hasText: `West ${tag}` })).toContainText('No tank record');
  await noSidewaysScroll(page);
  await shot(page, '01-admin-acres-1440');

  // The office finishes the open job (field-office-close.spec.ts does that through the screen): its acres now count.
  localSql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.jobs SET status = 'completed' WHERE job_number = 'GROUND-${tag}'; COMMIT;`);
  await pickSeason(page, EMPTY_SEASON);
  await expect(page.getByText('No finished acres for this season')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
  await shot(page, '02-admin-acres-empty');
  await pickSeason(page, SEASON);
  await expect(page.getByText('185.50 acres on 6 lines')).toBeVisible();
  await expect(byGrower).toContainText(`${farm}83.30 ac`); // 25 + 40 + 60% of 30.5
  await expect(byGrower).toContainText(`${neighbor}92.20 ac`); // 80 + 40% of 30.5
  await expect(waiting).toContainText('30.00 acres are waiting and are not in the totals.');
  await expect(waiting).not.toContainText(`GROUND-${tag}`);
  await expect(page.getByRole('row').filter({ hasText: `GROUND-${tag}` }).filter({ hasText: `North ${tag}` })).toContainText('8.55 gal (1.5 gal of it customer supplied)');
  const all = await csv(page);
  test.info().annotations.push({ type: 'season-acres-csv', description: all.join('\n') });
  expect(all).toHaveLength(17); // the header, 6 lines, 2 service totals, 2 growers and the added field, the report total, 2 passes, a ticket and the higher crew entry
  expect(sumOf(all, 'Acres')).toBeCloseTo(185.5, 6);
  expect(sumOf(all, 'Acres not counted')).toBeCloseTo(30, 6);
  expect(sumOf(all, 'Crew acres the job was finished with fewer than')).toBeCloseTo(30, 6);
  expect(all.filter((line) => line.startsWith('"Not in totals: may repeat') && line.includes('"Yes"'))).toHaveLength(2);
  expect(all.filter((line) => line.includes(`"INVENTED-${tag}"`))).toHaveLength(1); // the Complete Job line's record number
  expect(all[15]).toContain(`"TICKET-${tag}"`); // the filed record number
  expect(all.filter((line) => line.startsWith('"Grower total"'))).toHaveLength(2);
  expect(all[11]).toMatch(/^"In no grower total".*Crew-added field: check who pays.*"10"/);
  expect(all[12]).toMatch(/^"Report total".*"185\.5"/);
  await shot(page, '03-admin-acres-finished');

  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await expect(page.locator('.crx-print-report')).toContainText('185.50 acres on 6 lines');
  await expect(page.locator('.crx-print-report #print-acres-acres-by-grower')).not.toContainText('check who pays');
  await expect(page.locator('.crx-print-report #print-acres-check-who-pays')).toContainText('10.00 ac');
  await expect(page.locator('.crx-print-report')).toContainText('30.00 acres are waiting and are not in the totals.');
  await shot(page, '04-admin-acres-print');
  await page.pdf({ path: test.info().outputPath('04-admin-acres-print.pdf'), format: 'Letter' });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await page.emulateMedia({ media: null });

  await page.getByRole('button', { name: /All services/ }).click();
  await page.getByRole('option', { name: `${air} · ${flyer}` }).click();
  await expect(page.getByText('90.00 acres on 2 lines')).toBeVisible();
  await expect(waiting).toHaveCount(0); // those passes were the ground service

  await page.route(/rpc\/get_field_season_acres_report/, (route) => route.abort());
  await pickSeason(page, EMPTY_SEASON);
  await expect(page.getByText('Season acres could not be loaded')).toBeVisible();
  await shot(page, '05-admin-acres-failed');
  await page.unroute(/rpc\/get_field_season_acres_report/);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('No finished acres for this service in this season')).toBeVisible(); // the picked service is still picked
});

test('admin: blend report from the menu, sources, CSV, print, empty and failed reads', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page, 'TEST');
  await page.getByRole('button', { name: /Expand Spray Fields/ }).click();
  await page.getByRole('link', { name: 'Season Reports' }).first().click();
  await expect(page.getByRole('heading', { name: 'Season Reports' })).toBeVisible();
  await openBlend(page);
  await pickSeason(page, SEASON);
  await expect(page.getByText(SUMMARY)).toBeVisible();
  const herbicide = page.getByRole('row').filter({ hasText: `Invented Herbicide ${tag}` }).filter({ hasText: `North ${tag}` });
  await expect(herbicide).toHaveCount(2); // ours and the grower's, never one mixed line
  await expect(herbicide.filter({ hasText: 'CRX stock' })).toContainText('14.1');
  await expect(herbicide.filter({ hasText: 'Customer supplied' })).toContainText('3');
  await expect(page.getByText('a pass logged twice shows twice')).toBeVisible();
  await noSidewaysScroll(page);
  await shot(page, '1-admin-blend-1440');
  const lines = await csv(page);
  test.info().annotations.push({ type: 'blend-csv', description: lines.join('\n') });
  expect(lines).toHaveLength(5); // the header and 4 lines
  const cells = lines.map((line) => line.slice(1, -1).split('","'));
  const [product, amount, source] = ['Product', 'Amount', 'Sourced from'].map((header) => cells[0].indexOf(header));
  expect(cells.slice(1).map((c) => [c[product], c[amount], c[source]]).sort()).toEqual([
    [`Invented Adjuvant ${tag}`, '5.9', 'Customer supplied'], [`Invented Herbicide ${tag}`, '14.1', 'CRX stock'],
    [`Invented Herbicide ${tag}`, '2', 'CRX stock'], [`Invented Herbicide ${tag}`, '3', 'Customer supplied'],
  ]);

  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await expect(page.locator('.crx-print-report')).toContainText(SUMMARY);
  await shot(page, '2-admin-blend-print');
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await page.emulateMedia({ media: null });

  await pickSeason(page, EMPTY_SEASON);
  await expect(page.getByText('No field loads found')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
  await shot(page, '3-admin-blend-empty');

  await page.route(/rpc\/get_field_blend_report/, (route) => route.abort());
  await pickSeason(page, SEASON);
  await expect(page.getByText('Blend report could not be loaded')).toBeVisible();
  await shot(page, '4-admin-blend-failed');
  await page.unroute(/rpc\/get_field_blend_report/);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(SUMMARY)).toBeVisible();
});

test('sales rep: phone, tablet and computer widths, dates and refusal', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page, 'REP');
  await page.goto('/field-season-reports');
  await pickSeason(page, SEASON);
  for (const width of [360, 390, 430, 820, 1180, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator('#acres-not-in-totals')).toContainText('May repeat another pass24.00 ac');
    await noSidewaysScroll(page);
    if (width === 390 || width === 820) await shot(page, `5-rep-acres-${width}`);
  }
  await openBlend(page);
  const summary = page.getByText(SUMMARY);
  await expect(summary).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: `Invented Adjuvant ${tag}` })).toContainText(`South ${tag}`);
  await expect(page.getByRole('row').filter({ hasText: `Invented Spare Rig ${tag}` })).toContainText('No spraying logged from this load');
  for (const width of [360, 390, 430, 820, 1180, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(summary).toBeVisible();
    await noSidewaysScroll(page);
    if (width === 390 || width === 820) await shot(page, `5-rep-blend-${width}`);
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
  await shot(page, '6-rep-dates-crossed');
  await typeDate('From', '01012020');
  await typeDate('To', '12312099');
  await expect(summary).toBeVisible();

  // Job Schedule is turned off while the page is open: the database refuses the next read.
  setDeniedPages("ARRAY['jobs']");
  await pickSeason(page, EMPTY_SEASON);
  await expect(page.getByText("Your login can't see this report")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Print' })).toBeDisabled();
  await shot(page, '7-rep-denied');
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
  await shot(page, '8-applicator-blocked');
});
