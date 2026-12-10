/**
 * Taha's 2026-12-09 audit, both fixes on the local test copy (invented data, office admin):
 *  1. (#3242) a job planned at 100 ac / 200 Gal, finished through the real complete_job with 80 ac sprayed, prints
 *     80 ac / 160 Gal on the Chemical Application Report, the Chemical Summary and the applicator sheet.
 *  2. (#3150) the season acres report credits the field's payer (grower B), not the job's customer (grower A).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { localSql } from './local-db';

const PRODUCT = 'c0ca1000-0000-4000-8000-000000000002'; // seed.sql: Test Herbicide (invented), liquid, Gal
const run = randomUUID().slice(0, 8);
const ids = { job: randomUUID(), growerA: randomUUID(), growerB: randomUUID(), field: randomUUID(), pass: randomUUID() };
const jobNumber = `SPRAY-PROOF-${run}`;
const growerB = `Invented Payer Farm ${run}`;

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

async function signIn(page: Page) {
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
}

test.beforeAll(() => {
  const admin = localSql(`SELECT id FROM auth.users WHERE email = '${process.env.LOCAL_TEST_EMAIL}';`);
  expect(admin).toMatch(/^[0-9a-f-]{36}$/);
  localSql(`BEGIN;
    INSERT INTO public.customers (id, farm_name) VALUES ('${ids.growerA}', 'Invented Job Farm ${run}'), ('${ids.growerB}', '${growerB}');
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${ids.field}', '${ids.growerB}', 'Payer Field ${run}', 100);
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES ('${ids.field}', '${ids.growerB}', 100, true);
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, season, status, total_acres)
      VALUES ('${ids.job}', '${jobNumber}', '${ids.growerA}', CURRENT_DATE, public.compute_season(CURRENT_DATE), 'in_progress', 100);
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${ids.job}', '${ids.field}', 100, 0);
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, customer_supplied)
      VALUES ('${ids.job}', '${PRODUCT}', 200, 'Gal', 2, 'Gal', true);
    COMMIT;`);
  // The phone's partial completion, through the real RPC as the signed-in admin: 80 of 100 acres sprayed.
  localSql(`BEGIN;
    SELECT set_config('request.jwt.claims', '{"sub":"${admin}","role":"authenticated"}', true);
    SELECT set_config('request.jwt.claim.sub', '${admin}', true);
    SET LOCAL ROLE authenticated;
    SELECT public.complete_job('${ids.job}'::uuid,
      '{"field_acres":[{"field_id":"${ids.field}","acres_applied":"80"}],"wind_speed":"5","wind_direction":"N","temperature":"70","humidity":"40"}'::jsonb,
      '${admin}'::uuid, 'spray-proof-${run}');
    COMMIT;`);
  // A crew pass on the payer's field for the season acres report.
  localSql(`INSERT INTO public.job_applied_records (id, job_id, application_date) VALUES ('${ids.pass}', '${ids.job}', CURRENT_DATE);
    INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres) VALUES ('${ids.pass}', '${ids.field}', 80);`);
});

test('partial spray prints the sprayed figures; season acres credit the payer', async ({ page }) => {
  expect(localSql(`SELECT ar.sprayed_revision || '|' || (SELECT sum(acres) FROM public.application_record_fields WHERE application_record_id = ar.id)
    || '|' || (ar.product_data->0->>'quantity') FROM public.application_records ar WHERE ar.source_type = 'job' AND ar.source_id = '${ids.job}';`))
    .toMatch(/^1\|80(\.0+)?\|160(\.0+)?$/);
  await signIn(page);
  await page.goto('/jobs');
  const filter = page.getByRole('textbox', { name: 'Filter by job number' });
  await filter.fill(jobNumber);
  await filter.press('Enter');
  const row = page.locator('tbody tr').filter({ has: page.getByRole('button', { name: jobNumber, exact: true }) });
  await expect(row).toHaveCount(1);

  const save = async (click: () => Promise<void>, name: string) => {
    const download = page.waitForEvent('download', { timeout: 60_000, predicate: (d) => d.suggestedFilename().toLowerCase().endsWith('.pdf') });
    await click();
    const path = test.info().outputPath(name);
    await (await download).saveAs(path);
    return pdfText(path);
  };

  const report = await save(() => row.getByRole('button', { name: `Print chemical application report for job ${jobNumber}` }).click(), 'chemical-application-report.pdf');
  test.info().annotations.push({ type: 'chemical-application-report', description: report.slice(0, 1500) });
  expect(report).toMatch(/Total acres: 80\b/);
  expect(report).toMatch(/\b160(\.0+)? ?Gal/i);
  expect(report).not.toMatch(/\b200(\.0+)? ?Gal/i);

  await row.getByRole('checkbox').check();
  const summary = await save(() => page.getByRole('button', { name: 'Chemical Summary Report', exact: true }).click(), 'chemical-summary.pdf');
  test.info().annotations.push({ type: 'chemical-summary', description: summary.slice(0, 1500) });
  expect(summary).toMatch(/\b160(\.0+)? ?Gal/i);
  expect(summary).not.toMatch(/\b200(\.0+)? ?Gal/i);

  await page.getByRole('button', { name: 'Applicator Sheets', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Print Applicator Field Sheet' });
  const sheet = await save(async () => {
    for (const label of ['Show previous applications on these fields', 'Show company banner/header', 'Print safety sheet']) {
      await dialog.getByLabel(label, { exact: false }).selectOption('no');
    }
    await dialog.getByRole('button', { name: 'Print', exact: true }).click();
  }, 'applicator-sheet.pdf');
  test.info().annotations.push({ type: 'applicator-sheet', description: sheet.slice(0, 1500) });
  // This sheet format prints the rate, not a total; its acres and the billing split must follow the spray.
  expect(sheet).toMatch(/Total acres: 80\b/);
  expect(sheet).toMatch(new RegExp(`Billing Splits Customer Acres % of Job Phone ${growerB} 80 100%`));

  // Season acres report as the signed-in admin (authenticated role, the admin's id), as the app's call runs.
  const seasonRows = JSON.parse(localSql(`BEGIN;
    SELECT set_config('request.jwt.claims', '{"sub":"' || (SELECT id FROM auth.users WHERE email = '${process.env.LOCAL_TEST_EMAIL}') || '","role":"authenticated"}', true);
    SELECT set_config('request.jwt.claim.sub', (SELECT id::text FROM auth.users WHERE email = '${process.env.LOCAL_TEST_EMAIL}'), true);
    SET LOCAL ROLE authenticated;
    SELECT COALESCE(jsonb_agg(e), '[]') FROM jsonb_array_elements(public.get_field_season_acres_report(
      (SELECT season FROM public.jobs WHERE id = '${ids.job}'))->'rows') e WHERE e->>'job_id' = '${ids.job}';
    COMMIT;`).split('\n').find((line) => line.startsWith('['))!);
  test.info().annotations.push({ type: 'season-acres-rows', description: JSON.stringify(seasonRows) });
  expect(seasonRows.map((r: { grower_name: string; acres: number }) => `${r.grower_name}|${Number(r.acres)}`)).toEqual([`${growerB}|80`]);
});
