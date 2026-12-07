import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

// #3206: the office sees a field job's tank mismatch flags (open and closed), and only an admin can accept one.
test('tank mismatch flags list on the job, Accept is admin-only and is recorded', async ({ page }) => {
  test.setTimeout(120_000);
  const email = process.env.LOCAL_TEST_EMAIL!;
  const actor = localSql(`SELECT id FROM public.profiles WHERE email = '${email.replaceAll("'", "''")}' AND role = 'admin';`);
  expect(actor).toMatch(/^[0-9a-f-]{36}$/i);
  const [vehicle, customer, field, job, load, revision, record] = Array.from({ length: 7 }, () => randomUUID());
  const suffix = job.slice(0, 8);
  const shots = test.info().outputPath();

  try {
    // 100 gal left the tank, 11.5 ac x 10 gpa = 115 gal sprayed: 15% over, past the 10% allowance.
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES ('${vehicle}', 'Invented Sprayer ${suffix}', 'ground', 'active');
      INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${customer}', 'Invented Tank Farm ${suffix}', true);
      INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES ('${field}', '${customer}', 'Invented Field ${suffix}', 11.5, true, 'IA');
      INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, vehicle_id, total_acres, carrier_rate_gpa, created_by, season, stock_path)
        VALUES ('${job}', 'TANK-${suffix}', '${customer}', current_date, 'in_progress', '${vehicle}', 11.5, 10, '${actor}', 2026, 'batch');
      INSERT INTO public.field_loads (id, vehicle_id, mixed_by_name, confirmed_by, finished_gallons, leftover_gallons, leftover_disposition, confirmation_fingerprint)
        VALUES ('${load}', '${vehicle}', 'Invented Mixer', '${actor}', 100, 0, 'ran_dry', 'invented');
      INSERT INTO public.field_load_revisions (id, load_id, revision_number, kind, performed_by) VALUES ('${revision}', '${load}', 1, 'confirm', '${actor}');
      INSERT INTO public.job_applied_records (id, job_id, application_date, applied_acres, carrier_rate_gpa, created_by)
        VALUES ('${record}', '${job}', current_date, 11.5, 10, '${actor}');
      WITH f AS (INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres) VALUES ('${record}', '${field}', 11.5) RETURNING id)
      INSERT INTO public.job_applied_record_segments (record_field_id, load_id, sprayed_revision_id, applied_acres) SELECT id, '${load}', '${revision}', 11.5 FROM f;
      COMMIT;`);

    await page.goto('/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/login/);

    const flags = page.locator('#job-applied');
    const accept = flags.getByRole('button', { name: /^Accept mismatch for / });

    // Admin, open job: the flag and its numbers, with Accept.
    await page.goto(`/jobs/${job}`);
    await expect(flags.getByText('Tank mismatch flags')).toBeVisible();
    await expect(flags.getByText('Sprayed 15% more than left the tank (over the 10% allowance).')).toBeVisible();
    await expect(flags.getByText(`Invented Sprayer ${suffix}`, { exact: false })).toBeVisible();
    await expect(flags.getByText('Needs review')).toBeVisible();
    await expect(accept).toBeVisible();
    await flags.screenshot({ path: `${shots}/1-admin-open-job.png` });

    // Sales rep (office, not admin): sees the flag, no Accept.
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.profiles SET role = 'sales_rep' WHERE id = '${actor}'; COMMIT;`);
    await page.reload();
    await expect(flags.getByText('Sprayed 15% more than left the tank (over the 10% allowance).')).toBeVisible();
    await expect(accept).toHaveCount(0);
    await flags.screenshot({ path: `${shots}/2-sales-rep-no-accept.png` });

    // Admin again, job closed: the flag still shows; accept it.
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.profiles SET role = 'admin' WHERE id = '${actor}';
      UPDATE public.jobs SET status = 'completed', completed_at = now() WHERE id = '${job}'; COMMIT;`);
    await page.reload();
    await expect(accept).toBeVisible();
    await accept.click();
    await expect(page.getByText('Accept this tank mismatch?')).toBeVisible();
    const accepted = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/rpc/accept_field_tank_mismatch'));
    await page.getByRole('button', { name: 'Accept mismatch', exact: true }).click();
    expect((await accepted).ok()).toBe(true);
    await expect(flags.getByText(/^Accepted /)).toBeVisible();
    await expect(accept).toHaveCount(0);
    expect(localSql(`SELECT count(*) || ':' || bool_and(accepted_by = '${actor}') FROM public.field_tank_mismatch_acceptances WHERE job_id = '${job}' AND load_id = '${load}';`)).toBe('1:true');
    await page.reload();
    await expect(flags.getByText(/^Accepted /)).toBeVisible();
    await flags.screenshot({ path: `${shots}/3-admin-closed-job-accepted.png` });

    // A regular (non-batch) job: the reader refuses it, and the page shows no panel and no error.
    localSql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.jobs SET stock_path = 'at_completion' WHERE id = '${job}'; COMMIT;`);
    await page.reload();
    await expect(page.getByRole('heading', { name: `TANK-${suffix}` })).toBeVisible();
    await expect(flags.getByText('Tank mismatch flags')).toHaveCount(0);
    await expect(page.getByText(/Tank flags could not load/)).toHaveCount(0);
  } finally {
    localSql(`BEGIN;
      SET LOCAL session_replication_role = replica;
      UPDATE public.profiles SET role = 'admin' WHERE id = '${actor}';
      DELETE FROM public.idempotency_keys WHERE operation = 'accept_field_tank_mismatch' AND result->>'job_id' = '${job}';
      DELETE FROM public.field_tank_mismatch_acceptances WHERE job_id = '${job}';
      DELETE FROM public.job_applied_record_segments WHERE load_id = '${load}';
      DELETE FROM public.job_applied_records WHERE id = '${record}';
      DELETE FROM public.field_load_revisions WHERE id = '${revision}';
      DELETE FROM public.field_loads WHERE id = '${load}';
      DELETE FROM public.jobs WHERE id = '${job}';
      DELETE FROM public.job_applied_record_fields WHERE application_record_id = '${record}';
      DELETE FROM public.fields WHERE id = '${field}';
      DELETE FROM public.customers WHERE id = '${customer}';
      DELETE FROM public.vehicles WHERE id = '${vehicle}';
      COMMIT;`);
  }
});
