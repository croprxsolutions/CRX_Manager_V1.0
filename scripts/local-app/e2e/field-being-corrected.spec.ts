import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Locator } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { localSql } from './local-db';

// Field 2.5 "Being corrected" mark, seen in a real browser: while a correction is open on a closed batch job, every
// screen and export that lists its filed spray record shows the mark, at phone (375x812) and desktop (1280x900) width,
// and the ordinary control job shows none. A cleared lot is still found by Lot Trace. Each check records what it saw;
// a failed check is kept (and fails the run at the end) rather than stopping the walk. Invented data only; the local
// login plays the applicator for the crew's saves and is put back, with the batch switch, afterwards.
const email = process.env.LOCAL_TEST_EMAIL!;
const login = email.replaceAll("'", "''");
const PHONE = { width: 375, height: 812 };
const DESKTOP = { width: 1280, height: 900 };
const MARK = 'Being corrected';

const asUser = (actor: string, sql: string) => localSql(`BEGIN;
  SELECT set_config('request.jwt.claims','{"sub":"${actor}","role":"authenticated"}',true) \\g /dev/null
  SELECT set_config('request.jwt.claim.sub','${actor}',true) \\g /dev/null
  SET LOCAL ROLE authenticated;
  ${sql}
  COMMIT;`);
const setRole = (actor: string, role: string) => localSql(`BEGIN; SET LOCAL session_replication_role = replica;
  UPDATE public.profiles SET role = '${role}' WHERE id = '${actor}'; COMMIT;`);

interface Job { job: string; jobNumber: string; customer: string; farm: string; field: string; fieldName: string; product: string;
  rig: string; load: string; recordId: string; recordNumber: string; passId: string; passBody: Record<string, unknown>; rev: string }

/** A closed batch job: one 40 ac field, one confirmed 400 gal tank, one pass filed on 8 Dec 2026, one spray record. */
function makeJob(actor: string, tag: string, vehicleType: 'air' | 'ground'): Job {
  const id = { customer: randomUUID(), field: randomUUID(), product: randomUUID(), rig: randomUUID(), job: randomUUID(),
    line: randomUUID(), load: randomUUID(), crew: randomUUID() };
  const farm = `Mark Test Farm ${tag} (invented)`;
  const fieldName = `Mark Field ${tag}`;
  const jobNumber = `BC-${tag}`;
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${id.customer}','${farm}',true,1);
    INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${id.field}','${id.customer}','${fieldName}',40,true,'IA');
    INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup,epa_registration)
      VALUES ('${id.product}','Mark Test Product ${tag}','liquid','Gal','Gal','gal',5,12,13,14,true,false,'90000-${tag.slice(-4).replace(/\D/g, '7')}');
    INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${id.rig}','Mark Test Rig ${tag}','${vehicleType}','active');
    INSERT INTO public.ground_crews(id,name,created_by) VALUES ('${id.crew}','Mark Test Crew ${tag}','${actor}');
    INSERT INTO public.ground_crew_members(crew_id,name,is_active) VALUES ('${id.crew}','Mark Test Mixer ${tag}',true);
    SET LOCAL session_replication_role = origin; COMMIT;
    INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order) VALUES ('${id.product}','Main Warehouse',1000,0,0);
    UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season)
      VALUES ('${id.job}','${jobNumber}','${id.customer}',current_date,'scheduled','${actor}','${id.rig}',40,6.5,'${actor}',public.compute_season(current_date));
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${id.job}','${id.field}',40,0);
    INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse)
      VALUES ('${id.line}','${id.job}','${id.product}',6,'gal',0.15,'gal',false,500,1200,0,'Main Warehouse');`);
  expect(localSql(`SELECT stock_path FROM public.jobs WHERE id='${id.job}';`)).toBe('batch');
  const inputs = JSON.stringify([{ product_id: id.product, amount: 6, unit: 'gal', job_id: id.job, job_chemical_id: id.line }]);
  asUser(actor, `SELECT public.confirm_field_load('${id.load}'::uuid,'${id.rig}'::uuid,'Mark Test Mixer ${tag}',400,390,NULL,NULL,
    ARRAY['${id.job}'::uuid],'${inputs}'::jsonb,'confirm-${id.load}') \\g /dev/null`);
  const rev = localSql(`SELECT current_revision_id FROM public.field_loads WHERE id='${id.load}';`);
  const passBody = { field_id: id.field, applicator_id: actor, vehicle_id: id.rig, carrier_rate_gpa: 6.5,
    start_at: new Date(Date.UTC(2026, 11, 8, 15)).toISOString(), end_at: new Date(Date.UTC(2026, 11, 8, 16)).toISOString(),
    segments: [{ load_id: id.load, sprayed_revision_id: rev, observed_revision_id: rev, applied_acres: 40 }] };
  const gauge = `'${JSON.stringify({ load_id: id.load, observed_revision_id: rev, leftover_gallons: 0, disposition: 'ran_dry' })}'::jsonb`;
  setRole(actor, 'applicator');
  asUser(actor, `SELECT public.save_field_work_pass('${id.job}'::uuid,'${JSON.stringify(passBody)}'::jsonb,NULL,NULL,${gauge},'pass-${id.job}') \\g /dev/null`);
  asUser(actor, `SELECT public.set_field_job_done('${id.job}'::uuid,true,'done-${id.job}') \\g /dev/null`);
  setRole(actor, 'admin');
  asUser(actor, `SELECT public.close_field_job('${id.job}'::uuid,'close-${id.job}') \\g /dev/null`);
  expect(localSql(`SELECT status FROM public.jobs WHERE id='${id.job}';`)).toBe('completed');
  const passId = localSql(`SELECT id FROM public.job_applied_records WHERE job_id='${id.job}';`);
  const recordId = localSql(`SELECT id FROM public.application_records WHERE job_applied_record_id='${passId}';`);
  const recordNumber = localSql(`SELECT record_number FROM public.application_records WHERE id='${recordId}';`);
  return { job: id.job, jobNumber, customer: id.customer, farm, field: id.field, fieldName, product: id.product, rig: id.rig,
    load: id.load, recordId, recordNumber, passId, passBody, rev };
}

const addLot = (actor: string, j: Job, lot: string) => asUser(actor, `SELECT public.set_application_record_lots('${j.recordId}'::uuid,
  '[{"product_id":"${j.product}","lot_number":"${lot}","quantity_from_lot":1,"unit":"gal"}]'::jsonb,'${actor}'::uuid,'{}'::jsonb,'lot-${j.job}',
  (public.get_application_record_lot_state('${j.recordId}'::uuid)->>'version')) \\g /dev/null`);
const startCorrection = (actor: string, j: Job, reason: string) => asUser(actor, `SELECT public.start_field_job_correction('${j.job}'::uuid,'${reason}','start-${randomUUID()}') \\g /dev/null`);
const openCorrection = (j: Job) => localSql(`SELECT id FROM public.field_job_corrections WHERE job_id='${j.job}' AND closed_at IS NULL;`);
const finishCorrection = (actor: string, j: Job) => asUser(actor, `SELECT public.finish_field_job_correction('${j.job}'::uuid,'${openCorrection(j)}'::uuid,'finish-${randomUUID()}') \\g /dev/null`);

async function pdfText(path: string) {
  const loading = getDocument({ data: new Uint8Array(readFileSync(path)) });
  try {
    const pdf = await loading.promise;
    const pages: string[] = [];
    for (let n = 1; n <= pdf.numPages; n += 1) {
      const content = await (await pdf.getPage(n)).getTextContent();
      pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
    }
    return pages.join('\n').replace(/\s+/g, ' ');
  } finally {
    await loading.destroy();
  }
}

test('a record whose job has an open correction shows "Being corrected" on every screen and export; the control never does', async ({ page }) => {
  test.setTimeout(900_000);
  const out = process.env.WALK_OUT ?? test.info().outputPath();
  mkdirSync(out, { recursive: true });
  const seen: Array<{ item: string; width: string; ok: boolean; saw: string; file?: string }> = [];
  const failures: string[] = [];
  const file = (name: string) => `${out}/${name}`;
  const note = (item: string, width: string, ok: boolean, saw: string, f?: string) => {
    seen.push({ item, width, ok, saw, file: f });
    if (!ok) failures.push(`${item} @${width}: ${saw}`);
    console.warn(`OBS ${ok ? 'PASS' : 'FAIL'} | ${item} | ${width} | ${saw}${f ? ` | ${f}` : ''}`);
  };
  /** One check. A thrown error is recorded as a failure with its reason, and the walk goes on. */
  const check = async (item: string, width: string, shotName: string | null, body: () => Promise<string>) => {
    try {
      note(item, width, true, await body(), shotName ?? undefined);
    } catch (err) {
      const reason = String((err as Error).message).split('\n').slice(0, 4).join(' ').slice(0, 400);
      if (shotName) await page.screenshot({ path: file(`FAIL-${shotName}`) }).catch(() => undefined);
      note(item, width, false, reason, shotName ? `FAIL-${shotName}` : undefined);
    }
  };

  const startRole = localSql(`SELECT role FROM public.profiles WHERE email = '${login}';`);
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${login}';`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/);
  setRole(actor, 'admin');
  const batchSwitch = localSql(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`);
  // The local copy's people directory (what the logbook's Applicator picker reads) lists every login as an inactive
  // driver, so the admin is listed for this walk and put back afterwards.
  const directoryBefore = localSql(`SELECT role || '|' || is_active::text || '|' || full_name FROM public.profile_public_directory WHERE id = '${actor}';`);
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.profile_public_directory SET role = 'admin', is_active = true, full_name = 'Test Admin (invented)' WHERE id = '${actor}'; COMMIT;`);
  const run = randomUUID().slice(0, 6).toUpperCase();
  const jobs: Job[] = [];
  try {
    // ---- Seed: A under correction, B the control, C a job whose lot a correction cleared, D another job on A's field ----
    const A = makeJob(actor, `${run}-A`, 'air');
    const B = makeJob(actor, `${run}-B`, 'air');
    const C = makeJob(actor, `${run}-C`, 'ground');
    jobs.push(A, B, C);
    // Posted Applications lists records that carry an invoice, and batch jobs cannot be invoiced yet: link A and B to the
    // payment fixture's invoice directly (put back in the finally block).
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.application_records SET invoice_id = 'c0ca1000-0000-4000-8000-000000000011' WHERE id IN ('${A.recordId}','${B.recordId}'); COMMIT;`);
    const lotA = `LOT-LIVE-${run}`;
    const lotC = `LOT-CLR-${run}`;
    addLot(actor, A, lotA);
    addLot(actor, C, lotC);
    expect(localSql(`SELECT count(*) FROM public.application_record_lots WHERE application_record_id IN ('${A.recordId}','${C.recordId}');`)).toBe('2');
    // C: correct a note on its pass, so Finish clears the lot; then a second correction is left open on it.
    // The office saves it (the pass names the real crew applicator, a separate invented login).
    const crewApplicator = localSql(`SELECT id FROM public.profiles WHERE role = 'applicator' AND is_active ORDER BY id LIMIT 1;`);
    startCorrection(actor, C, 'Proof: note fixed');
    const version = localSql(`SELECT entry_version FROM public.job_applied_records WHERE id='${C.passId}';`);
    asUser(actor, `SELECT public.save_field_work_pass('${C.job}'::uuid,'${JSON.stringify({ ...C.passBody, applicator_id: crewApplicator, notes: 'Wind note typed in the correction' })}'::jsonb,'${C.passId}'::uuid,${version},NULL,'edit-${C.job}') \\g /dev/null`);
    finishCorrection(actor, C);
    expect(localSql(`SELECT count(*) FROM public.application_record_lots WHERE application_record_id='${C.recordId}';`)).toBe('0');
    expect(localSql(`SELECT being_corrected FROM public.application_records WHERE id='${C.recordId}';`)).toBe('f');
    // D: an ordinary scheduled job on A's field, for the applicator sheet's earlier-applications list.
    const dId = randomUUID(); const dLine = randomUUID();
    const dNumber = `BC-${run}-D`;
    localSql(`BEGIN;
      INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season)
        VALUES ('${dId}','${dNumber}','${A.customer}',current_date,'scheduled','${actor}','${A.rig}',40,6.5,'${actor}',public.compute_season(current_date));
      INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${dId}','${A.field}',40,0);
      INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse)
        VALUES ('${dLine}','${dId}','${A.product}',6,'gal',0.15,'gal',false,500,1200,0,'Main Warehouse'); COMMIT;`);
    // Open the corrections that stay open for the whole walk: A (the record under test) and C (its lot is cleared).
    startCorrection(actor, A, 'Proof: wrong rate typed');
    startCorrection(actor, C, 'Proof: second look');
    expect(localSql(`SELECT string_agg(being_corrected::text, ',' ORDER BY record_number) FROM public.application_records WHERE id IN ('${A.recordId}','${B.recordId}','${C.recordId}');`).split(',').sort().join(','))
      .toBe('false,true,true');

    await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.locator('button[type="submit"]').click();
    await expect(page).not.toHaveURL(/login/);

    /** The record number's own wrapper (number + mark), the visible one: hidden phone/desktop duplicates are skipped. */
    const wrapper = (no: string): Locator => page.locator('span.inline-flex:visible').filter({ has: page.getByText(no, { exact: true }) }).first();
    /** Scrolls down to a row and leaves every table at its left edge: the mark must show without a sideways scroll. */
    const scrollDownTo = (target: Locator) => target.evaluate((el) => {
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      for (let box = el.parentElement; box; box = box.parentElement) box.scrollLeft = 0;
    });
    /** Mark on A's record (and none on the control's, when it is listed). Scrolls it into view and checks it is inside the screen. */
    const seeMark = async (width: string, shotName: string, controls: string[] = []) => {
      const vp = page.viewportSize()!;
      const w = wrapper(A.recordNumber);
      await expect(w, `record ${A.recordNumber} listed`).toBeVisible({ timeout: 30_000 });
      await scrollDownTo(w);
      const badge = w.getByText(MARK, { exact: true });
      await expect(badge, `"${MARK}" beside ${A.recordNumber}`).toBeVisible();
      const box = (await badge.boundingBox())!;
      const inside = box.x >= 0 && box.x + box.width <= vp.width && box.y >= 0 && box.y + box.height <= vp.height;
      const parts = [`${A.recordNumber} -> "${(await w.innerText()).replace(/\s+/g, ' ')}"`];
      for (const c of controls) {
        const cw = wrapper(c);
        await expect(cw, `control ${c} listed`).toBeVisible();
        const text = (await cw.innerText()).replace(/\s+/g, ' ');
        expect(text.toLowerCase(), `control ${c} must not carry the mark`).not.toContain(MARK.toLowerCase());
        parts.push(`control ${c} -> "${text}" (no mark)`);
      }
      await page.screenshot({ path: file(shotName) });
      expect(inside, `badge inside the ${vp.width}px screen after scrolling to it: x=${box.x} w=${box.width} (screen ${vp.width}x${vp.height}); text ${parts[0]}`).toBe(true);
      return parts.join('; ');
    };
    const dates = async () => {
      await page.getByLabel('Report start date').fill('2026-01-01');
      await page.getByLabel('Report end date').fill('2026-12-31');
    };

    for (const [width, size] of [['phone', PHONE], ['desktop', DESKTOP]] as const) {
      await page.setViewportSize(size);
      const w = width;

      await check('01 Application Records list', w, `01-record-book-${w}.png`, async () => {
        await page.goto('/application-records');
        return seeMark(w, `01-record-book-${w}.png`, [B.recordNumber]);
      });

      await page.goto('/reports');
      await page.getByRole('button', { name: 'Application Logbook' }).click();
      const logbooks: Array<[string, string, string | null, string | null]> = [
        ['By Customer', '02-logbook-customer', 'Select customer', A.farm],
        ['By Field', '03-logbook-field', 'Select field', `${A.fieldName} — ${A.farm}`],
        ['By Applicator', '04-logbook-applicator', 'Select applicator', actor],
        ['FAA Aerial', '05-logbook-faa', null, null],
      ];
      for (const [tab, shot, label, option] of logbooks) {
        await check(`${shot.slice(0, 2)} Logbook ${tab}`, w, `${shot}-${w}.png`, async () => {
          await page.goto('/reports');
          await page.getByRole('button', { name: 'Application Logbook' }).click();
          await page.getByRole('button', { name: tab, exact: true }).click();
          await dates();
          if (label) await page.getByLabel(label).selectOption(tab === 'By Applicator' ? { value: option! } : { label: option! });
          return seeMark(w, `${shot}-${w}.png`, tab === 'FAA Aerial' ? [B.recordNumber] : []);
        });
      }

      await check('06 Field dashboard applications list', w, `06-field-dashboard-${w}.png`, async () => {
        await page.goto(`/fields/${A.field}/dashboard`);
        await page.locator('#field-applications').scrollIntoViewIfNeeded();
        const list = await page.locator('#field-applications ul:visible, #field-applications table:visible').count();
        const text = await seeMark(w, `06-field-dashboard-${w}.png`);
        return `${text}; visible layout: ${w === 'phone' ? 'phone list' : 'table'} (${list} visible)`;
      });

      await check('07a Lot Trace, live lot', w, `07a-lot-trace-live-${w}.png`, async () => {
        await page.goto('/lot-trace');
        await page.locator('#lot-trace-input').fill(lotA);
        await page.getByRole('button', { name: 'Trace lot' }).click();
        return seeMark(w, `07a-lot-trace-live-${w}.png`);
      });

      await check('07b Lot Trace, cleared lot', w, `07b-lot-trace-cleared-${w}.png`, async () => {
        await page.goto('/lot-trace');
        await page.locator('#lot-trace-input').fill(lotC);
        await page.getByRole('button', { name: 'Trace lot' }).click();
        const row = wrapper(C.recordNumber);
        await expect(row).toBeVisible({ timeout: 30_000 });
        await scrollDownTo(row);
        const text = (await row.innerText()).replace(/\s+/g, ' ');
        await page.screenshot({ path: file(`07b-lot-trace-cleared-${w}.png`) });
        expect(text.toLowerCase()).toContain('cleared by a correction');
        const badge = row.getByText('Cleared by a correction');
        const box = (await badge.boundingBox())!;
        expect(box.x + box.width, `"Cleared by a correction" inside the ${page.viewportSize()!.width}px screen`).toBeLessThanOrEqual(page.viewportSize()!.width);
        return `${C.recordNumber} -> "${text}"`;
      });

      await check('08 Reports > Posted Applications', w, `08-posted-applications-${w}.png`, async () => {
        await page.goto('/reports');
        await page.getByRole('button', { name: 'Operational' }).click();
        await page.getByRole('button', { name: 'Posted Applications' }).click();
        await page.locator('input[type="date"]').nth(0).fill('2026-01-01');
        await page.locator('input[type="date"]').nth(1).fill('2026-12-31');
        return seeMark(w, `08-posted-applications-${w}.png`, [B.recordNumber]);
      });
    }

    // ================= Exports (desktop width) =================
    await page.setViewportSize(DESKTOP);
    /** Runs a click, waits up to `ms` for `count` downloads, saves each as `<stem>-N.<ext>`; returns their saved paths. */
    const downloads = async (stem: string, click: () => Promise<void>, count: number, ms = 20_000): Promise<string[]> => {
      const got: Array<Promise<string>> = [];
      const listener = (d: import('@playwright/test').Download) => {
        const ext = d.suggestedFilename().split('.').pop();
        const path = file(`${stem}${count > 1 ? `-${got.length + 1}` : ''}.${ext}`);
        got.push(d.saveAs(path).then(() => path));
      };
      page.on('download', listener);
      try {
        await click();
        const deadline = Date.now() + ms;
        while (got.length < count && Date.now() < deadline) await page.waitForTimeout(250);
        await page.waitForTimeout(count === 0 ? ms : 500);
        return await Promise.all(got);
      } finally {
        page.off('download', listener);
      }
    };
    const csvRows = (path: string) => readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean);
    const csvCheck = (path: string, no: string, control?: string) => {
      const rows = csvRows(path);
      const header = rows[0];
      expect(header, 'a "Correction status" column').toContain('Correction status');
      const mine = rows.find((r) => r.includes(no));
      expect(mine, `row for ${no}`).toBeTruthy();
      expect(mine).toContain(MARK);
      let ctl = '';
      if (control) {
        const c = rows.find((r) => r.includes(control));
        expect(c, `control row ${control}`).toBeTruthy();
        expect(c).not.toContain(MARK);
        ctl = `; control row has no mark`;
      }
      return `header "${header}"; row "${mine}"${ctl}`;
    };

    await check('09 Application Records CSV', 'desktop', null, async () => {
      await page.goto('/application-records');
      await expect(wrapper(A.recordNumber)).toBeVisible({ timeout: 30_000 });
      const [path] = await downloads('09-application-records', () => page.getByRole('button', { name: 'Export CSV' }).click(), 1);
      return `${path.split('/').pop()}: ${csvCheck(path, A.recordNumber, B.recordNumber)}`;
    });

    for (const [tab, stem, label, option] of [
      ['By Customer', '10-logbook-customer', 'Select customer', A.farm],
      ['By Field', '11-logbook-field', 'Select field', `${A.fieldName} — ${A.farm}`],
      ['By Applicator', '12-logbook-applicator', 'Select applicator', actor],
      ['FAA Aerial', '13-logbook-faa', null, null],
    ] as const) {
      await check(`${stem.slice(0, 2)} Logbook ${tab} CSV + PDF`, 'desktop', null, async () => {
        await page.goto('/reports');
        await page.getByRole('button', { name: 'Application Logbook' }).click();
        await page.getByRole('button', { name: tab, exact: true }).click();
        await dates();
        if (label) await page.getByLabel(label).selectOption(tab === 'By Applicator' ? { value: option } : { label: option });
        await expect(wrapper(A.recordNumber)).toBeVisible({ timeout: 30_000 });
        const [csv] = await downloads(`${stem}-csv`, () => page.getByRole('button', { name: 'CSV', exact: true }).click(), 1);
        const csvSaw = csvCheck(csv, A.recordNumber, tab === 'FAA Aerial' ? B.recordNumber : undefined);
        await expect(wrapper(A.recordNumber)).toBeVisible({ timeout: 30_000 });
        const [pdf] = await downloads(`${stem}-pdf`, () => page.getByRole('button', { name: 'PDF', exact: true }).click(), 1);
        const text = await pdfText(pdf);
        const marked = `${A.recordNumber} (being corrected)`;
        expect(text, `PDF marks the record number as "${marked}"`).toContain(marked);
        if (tab === 'FAA Aerial') expect(text).not.toContain(`${B.recordNumber} (being corrected)`);
        return `CSV ${csv.split('/').pop()}: ${csvSaw}; PDF ${pdf.split('/').pop()} contains "${marked}"`;
      });
    }

    await check('14 Field dashboard CSV', 'desktop', null, async () => {
      await page.goto(`/fields/${A.field}/dashboard`);
      await expect(wrapper(A.recordNumber)).toBeVisible({ timeout: 30_000 });
      const [path] = await downloads('14-field-dashboard', () => page.getByRole('button', { name: 'Export CSV' }).click(), 1);
      return `${path.split('/').pop()}: ${csvCheck(path, A.recordNumber)}`;
    });

    await check('14b Posted Applications Export CSV button (the contract lists no export here)', 'desktop', null, async () => {
      await page.goto('/reports');
      await page.getByRole('button', { name: 'Operational' }).click();
      await page.getByRole('button', { name: 'Posted Applications' }).click();
      await page.locator('input[type="date"]').nth(0).fill('2026-01-01');
      await page.locator('input[type="date"]').nth(1).fill('2026-12-31');
      await expect(wrapper(A.recordNumber)).toBeVisible({ timeout: 30_000 });
      const got = await downloads('14b-posted-applications', () => page.getByRole('button', { name: 'Export CSV' }).click(), 1, 8000);
      if (got.length === 0) return 'Export CSV pressed: no file came down';
      const rows = csvRows(got[0]);
      return `${got[0].split('/').pop()}: header "${rows[0]}"; ${rows.length - 1} rows; rows naming ${A.recordNumber}: ${rows.filter((r) => r.includes(A.recordNumber)).length}`;
    });

    // ---- Jobs list: customer spray report, applicator sheets, Chemical Summary ----
    const jobsList = async () => {
      await page.goto('/jobs');
      const filter = page.getByRole('textbox', { name: 'Filter by job number' });
      await filter.fill(`BC-${run}`);
      await filter.press('Enter');
      await expect(page.locator('tbody tr').filter({ hasText: A.jobNumber })).toHaveCount(1, { timeout: 30_000 });
    };
    const row = (j: { jobNumber: string }) => page.locator('tbody tr').filter({ has: page.getByRole('button', { name: j.jobNumber, exact: true }) });
    const refused = async (stem: string, click: () => Promise<void>, wantText: RegExp) => {
      // Watch for a file the whole time, but look for the message at once: a toast does not stay up.
      const files: string[] = [];
      const listener = (d: import('@playwright/test').Download) => { files.push(d.suggestedFilename()); };
      page.on('download', listener);
      try {
        await click();
        await expect(page.getByText(wantText).first(), 'the plain refusal message').toBeVisible({ timeout: 15_000 });
        await page.screenshot({ path: file(`${stem}.png`) });
        const said = (await page.getByText(wantText).first().innerText()).replace(/\s+/g, ' ');
        await page.waitForTimeout(3000);
        expect(files, 'no file downloaded').toHaveLength(0);
        return said;
      } finally {
        page.off('download', listener);
      }
    };

    await check('15 Customer spray report, Jobs list row', 'desktop', '15-spray-report-row-refused.png', async () => {
      await jobsList();
      const said = await refused('15-spray-report-row-refused', () => row(A).getByRole('button', { name: `Print chemical application report for job ${A.jobNumber}` }).click(), /A correction is open/);
      return `refused, no file: "${said}"`;
    });
    await check('16 Customer spray report, Job page', 'desktop', '16-spray-report-jobpage-refused.png', async () => {
      await page.goto(`/jobs/${A.job}`);
      await expect(page.getByRole('heading', { name: A.jobNumber })).toBeVisible({ timeout: 30_000 });
      const said = await refused('16-spray-report-jobpage-refused', () => page.getByRole('button', { name: 'Chem Report', exact: true }).click(), /A correction is open/);
      return `refused, no file: "${said}"`;
    });

    const sheet = async (stem: string, job: { jobNumber: string }, previous: 'yes' | 'no', click: () => Promise<void>) => {
      await jobsList();
      await row(job).getByRole('checkbox').check();
      // The dialog reads the saved print choices as it opens and then resets to them, so choose only after that.
      const saved = page.waitForResponse((r) => r.url().includes('/rest/v1/app_settings') && r.url().includes('setting_key'));
      await page.getByRole('button', { name: 'Applicator Sheets', exact: true }).click();
      await saved;
      const dialog = page.getByRole('dialog', { name: 'Print Applicator Field Sheet' });
      await expect(dialog.getByRole('button', { name: 'Print', exact: true })).toBeEnabled();
      await dialog.getByLabel('Show previous applications on these fields', { exact: false }).selectOption(previous);
      await dialog.getByLabel('Show company banner/header', { exact: false }).selectOption('no');
      await dialog.getByLabel('Print safety sheet', { exact: false }).selectOption('no');
      await expect(dialog.getByLabel('Show previous applications on these fields', { exact: false })).toHaveValue(previous);
      return { dialog, go: click };
    };
    await check('17 Bulk print: applicator sheet for the job under correction', 'desktop', '17-bulk-sheet-A-refused.png', async () => {
      const { dialog } = await sheet('17', A, 'no', async () => undefined);
      const said = await refused('17-bulk-sheet-A-refused', () => dialog.getByRole('button', { name: 'Print', exact: true }).click(), /correction is open/i);
      return `refused, no file: "${said}"`;
    });

    await check('18 Applicator sheet for ANOTHER job on the same field (earlier applications)', 'desktop', null, async () => {
      const { dialog } = await sheet('18', { jobNumber: dNumber }, 'yes', async () => undefined);
      const [pdf] = await downloads('18-applicator-sheet-D', () => dialog.getByRole('button', { name: 'Print', exact: true }).click(), 1, 30_000);
      const text = await pdfText(pdf);
      writeFileSync(file('18-applicator-sheet-D.txt'), text);
      expect(text, 'earlier applications say "Spray record being corrected"').toContain('Spray record being corrected');
      const history = text.slice(text.indexOf('Previous applications'), text.indexOf('Record As-Applied'));
      expect(history, 'no rates in the earlier-applications list').not.toMatch(/gal|\/ac/);
      const at = text.indexOf('Spray record being corrected');
      return `${pdf.split('/').pop()}: "...${text.slice(Math.max(0, at - 80), at + 60)}..."`;
    });

    await check('19 Chemical Summary PDF + CSV (A and control B selected)', 'desktop', '19-chemical-summary-toast.png', async () => {
      await jobsList();
      await row(A).getByRole('checkbox').check();
      await row(B).getByRole('checkbox').check();
      const files = await downloads('19-chemical-summary', () => page.getByRole('button', { name: 'Chemical Summary Report', exact: true }).click(), 2, 40_000);
      const toast = page.getByText(/excluded/i).first();
      await expect(toast).toBeVisible({ timeout: 10_000 });
      const toastText = (await toast.innerText()).replace(/\s+/g, ' ');
      await page.screenshot({ path: file('19-chemical-summary-toast.png') });
      const pdf = files.find((f) => f.endsWith('.pdf'))!;
      const csv = files.find((f) => f.endsWith('.csv'))!;
      expect(pdf && csv, `a PDF and a CSV (got ${files.join(', ')})`).toBeTruthy();
      const text = await pdfText(pdf);
      writeFileSync(file('19-chemical-summary.txt'), text);
      const csvText = readFileSync(csv, 'utf8');
      expect(text, 'PDF names the left-out job').toContain(A.jobNumber);
      expect(text, 'PDF gives the reason').toMatch(/correction/i);
      expect(text, 'PDF still counts the control job').toContain(`Mark Test Product ${run}-B`);
      expect(text, 'the job under correction adds no product to the totals').not.toContain(`Mark Test Product ${run}-A`);
      const at = text.search(/correction/i);
      return `screen: "${toastText}"; PDF ${pdf.split('/').pop()}: "...${text.slice(Math.max(0, at - 100), at + 80)}..."; CSV ${csv.split('/').pop()}: ${csvText.split(/\r?\n/).filter((l) => /correction|excluded/i.test(l)).join(' | ')}`;
    });

    // ================= Finish the correction: the mark goes =================
    finishCorrection(actor, A);
    expect(localSql(`SELECT being_corrected FROM public.application_records WHERE id='${A.recordId}';`)).toBe('f');
    await page.setViewportSize(PHONE);
    const gone = async (item: string, url: string, shotName: string, scrollTo?: string) => check(item, 'phone', shotName, async () => {
      await page.goto(url);
      const w = wrapper(A.recordNumber);
      await expect(w).toBeVisible({ timeout: 30_000 });
      if (scrollTo) await page.locator(scrollTo).scrollIntoViewIfNeeded();
      await w.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center' }));
      const text = (await w.innerText()).replace(/\s+/g, ' ');
      await page.screenshot({ path: file(shotName) });
      expect(text.toLowerCase()).not.toContain(MARK.toLowerCase());
      return `${A.recordNumber} -> "${text}" (mark gone)`;
    });
    await gone('20 After Finish: Application Records list', '/application-records', '20-record-book-after-finish-phone.png');
    await gone('21 After Finish: Field dashboard phone list', `/fields/${A.field}/dashboard`, '21-field-dashboard-after-finish-phone.png', '#field-applications');
  } finally {
    // Leave nothing open: the second correction on C, then the role and switch back to what they were.
    try { if (jobs[2] && openCorrection(jobs[2])) finishCorrection(actor, jobs[2]); } catch { /* best effort */ }
    try { if (jobs[0] && openCorrection(jobs[0])) finishCorrection(actor, jobs[0]); } catch { /* best effort */ }
    try {
      if (jobs.length > 0) localSql(`BEGIN; SET LOCAL session_replication_role = replica;
        UPDATE public.application_records SET invoice_id = NULL WHERE id IN (${jobs.slice(0, 2).map((j) => `'${j.recordId}'`).join(',')}); COMMIT;`);
    } catch { /* best effort */ }
    const [dRole, dActive, dName] = directoryBefore.split('|');
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.profile_public_directory SET role = '${dRole}', is_active = ${dActive}, full_name = '${dName.replaceAll("'", "''")}' WHERE id = '${actor}'; COMMIT;`);
    setRole(actor, startRole);
    localSql(`UPDATE public.app_settings SET setting_value='${batchSwitch.replaceAll("'", "''")}' WHERE setting_key='field_batch_stock_enabled';`);
    writeFileSync(file('observations.json'), JSON.stringify(seen, null, 2));
  }
  expect(failures, `checks that did not hold:\n${failures.join('\n')}`).toEqual([]);

});
