import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

// #3541: a sales rep can continue past an expired-license warning. #3544: no Dispatch Board page, no dispatch button.
const [rep, applicator, farm, job, field, location] = Array.from({ length: 6 }, randomUUID);
const password = randomUUID();
const email = `rep-${rep}@fixture.example.test`;

test.afterEach(() => {
  localSql(`BEGIN;
    DELETE FROM public.notifications WHERE related_entity_id = '${job}';
    DELETE FROM public.job_location_dispatches WHERE job_id = '${job}';
    DELETE FROM public.job_fields WHERE id = '${location}';
    DELETE FROM public.jobs WHERE id = '${job}';
    DELETE FROM public.fields WHERE id = '${field}';
    DELETE FROM public.activity_feed WHERE customer_id = '${farm}';
    DELETE FROM public.customers WHERE id = '${farm}';
    DELETE FROM public.applicator_licenses WHERE profile_id = '${applicator}';
    DELETE FROM public.idempotency_keys WHERE request_actor_id = '${rep}';
    DELETE FROM public.profile_public_directory WHERE id IN ('${rep}', '${applicator}');
    DELETE FROM public.profiles WHERE id IN ('${rep}', '${applicator}');
    DELETE FROM auth.users WHERE id IN ('${rep}', '${applicator}');
    COMMIT;`);
});

test('A rep continues past an expired-license warning, and loses the dispatch button with the page', async ({ page }) => {
  test.setTimeout(120_000);
  const tag = job.slice(0, 8);
  const fieldName = `Invented Field ${tag}`;
  const person = `Invented Applicator ${tag}`;
  localSql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
      confirmation_token, recovery_token, email_change, email_change_token_new, email_change_token_current,
      reauthentication_token, phone_change, phone_change_token, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    SELECT '${rep}', instance_id, 'authenticated', 'authenticated', '${email}',
      extensions.crypt('${password}', extensions.gen_salt('bf')), now(), '', '', '', '', '', '', '', '',
      '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Invented Rep"}'::jsonb, now(), now()
    FROM auth.users ORDER BY created_at LIMIT 1;
    INSERT INTO auth.identities (id, provider_id, user_id, identity_data, provider, created_at, updated_at)
    SELECT gen_random_uuid(), id::text, id, jsonb_build_object('sub', id, 'email', email, 'email_verified', true),
      'email', now(), now() FROM auth.users WHERE id = '${rep}';
    INSERT INTO auth.users (id, email) VALUES ('${applicator}', '${applicator}@fixture.example.test');
    INSERT INTO public.profiles (id, email, full_name, role, is_active) VALUES
      ('${rep}', '${email}', 'Invented Rep ${tag}', 'sales_rep', true),
      ('${applicator}', '${applicator}@fixture.example.test', '${person}', 'applicator', true);
    INSERT INTO public.profile_public_directory (id, full_name, role, is_active) VALUES
      ('${rep}', 'Invented Rep ${tag}', 'sales_rep', true), ('${applicator}', '${person}', 'applicator', true);
    INSERT INTO public.applicator_licenses (profile_id, license_number, license_type, holder_name, state, expiry_date, is_active)
      VALUES ('${applicator}', 'X-${tag}', 'commercial', '${person}', 'IL', CURRENT_DATE - 10, true);
    INSERT INTO public.customers (id, farm_name) VALUES ('${farm}', 'Invented Warning Farm ${tag}');
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, created_by)
      VALUES ('${job}', 'Local-Warning-${tag}', '${farm}', CURRENT_DATE, 'scheduled', 10, '${rep}');
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${field}', '${farm}', '${fieldName}', 10);
    INSERT INTO public.job_fields (id, job_id, field_id, acres_to_treat) VALUES ('${location}', '${job}', '${field}', 10);
    COMMIT;`);

  await page.goto('/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);

  await page.goto('/dispatch');
  await page.getByRole('button', { name: 'Dispatch Jobs', exact: true }).click();
  await page.getByRole('button', { name: /start dispatch/i }).click();
  const wizard = page.getByRole('dialog', { name: 'Dispatch Jobs wizard' });
  await wizard.getByRole('checkbox', { name: new RegExp(fieldName) }).check();
  await wizard.getByRole('button', { name: 'Next: Assign' }).click();
  await wizard.getByRole('combobox').first().selectOption(`applicator:${applicator}`);
  await wizard.getByRole('button', { name: 'Apply to all' }).click();
  await wizard.getByRole('button', { name: 'Next: Finish' }).click();
  await wizard.getByRole('button', { name: 'Finish Dispatching' }).click();

  const warning = page.getByRole('alertdialog', { name: 'Applicator License Expired' });
  await expect(warning.getByText(new RegExp(`Expired license: ${person} \\(expired \\d{4}-\\d{2}-\\d{2}\\)`))).toBeVisible();
  const saved = () => localSql(`SELECT count(*) FROM public.job_location_dispatches WHERE job_id = '${job}';`);
  expect(saved(), 'nothing is saved before the rep continues').toBe('0');
  await page.screenshot({ path: test.info().outputPath('license-warning.png') });
  await warning.getByRole('button', { name: 'Dispatch Anyway' }).click();
  await expect(page.getByText('Dispatched 1 location (expired license warning confirmed)', { exact: true })).toBeVisible();
  expect(saved()).toBe('1');
  expect(localSql(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id = '${job}' AND performed_by = '${rep}'
    AND description LIKE '%with an EXPIRED license (%) after a license warning';`)).toBe('1');

  // The same rep loses the button on the job when the Dispatch Board page is hidden.
  const button = page.getByRole('button', { name: 'Dispatch Locations', exact: true });
  await page.goto(`/jobs/${job}`);
  await expect(button).toBeVisible();
  localSql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.profiles SET denied_pages = ARRAY['dispatch'] WHERE id = '${rep}'; COMMIT;`);
  await page.reload();
  await expect(page.getByText(`Local-Warning-${tag}`).first()).toBeVisible();
  await expect(button).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('button-hidden.png') });
});
