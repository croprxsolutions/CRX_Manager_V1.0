import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';
import { IS_SCREEN_WALK } from '../target.mjs';
import { localSql } from './local-db';

// #3922: nothing typed while a loader worksheet or its load acres save may be lost, and keyboard focus comes back.
const TABLE = '**/rest/v1/job_loader_worksheets?*';

/** Holds matching requests until released. */
async function hold(page: Page, method: string) {
  const held: Route[] = [];
  let holding = true;
  await page.route(TABLE, async (route) => {
    if (holding && route.request().method() === method) held.push(route);
    else await route.fallback();
  });
  return { held, release: async () => { holding = false; await Promise.all(held.splice(0).map((route) => route.continue())); } };
}

test('loader worksheet saves lock the editor and the load acres until the saved rows show', async ({ page }) => {
  test.skip(!IS_SCREEN_WALK, 'Requires the checkout-owned walkthrough lane.');
  test.setTimeout(90_000);
  const [customer, field, job, sheet] = Array.from({ length: 4 }, randomUUID);
  const saved = (column: string) => localSql(`SELECT ${column} FROM public.job_loader_worksheets WHERE id = '${sheet}';`);
  localSql(`BEGIN;
    INSERT INTO public.customers (id, farm_name) VALUES ('${customer}', 'Invented Loader Farm');
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${field}', '${customer}', 'Invented Loader Field', 10);
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres)
      VALUES ('${job}', 'LOADER-${job.slice(0, 8)}', '${customer}', CURRENT_DATE, 'scheduled', 10);
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${field}', 10, 0);
    INSERT INTO public.job_loader_worksheets (id, job_id, capacity_gal, carrier_rate_gpa, load_balance_mode, comment, is_selected)
      VALUES ('${sheet}', '${job}', 100, 15, 'proportional', 'First note', true);
    COMMIT;`);

  await page.goto('/login');
  await page.locator('#email').fill(process.env.LOCAL_TEST_EMAIL!);
  await page.locator('#password').fill(process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto(`/jobs/${job}`);

  const edit = page.getByRole('button', { name: /^Edit loader worksheet/ });
  const comment = page.locator('label', { hasText: 'Loader comment' }).getByRole('textbox');
  const saveSheet = page.getByRole('button', { name: 'Save worksheet' });
  const load1 = page.getByLabel('Load 1 acres');
  const load2 = page.getByLabel('Load 2 acres');
  const saveAcres = page.getByRole('button', { name: 'Save load acres' });
  await expect(load1).toHaveValue(/^6\.66/);

  // Saving the worksheet: the editor and the load acres are locked, then the saved text shows.
  await edit.click();
  await comment.fill('Second note');
  const save = await hold(page, 'PATCH');
  await saveSheet.click();
  await expect.poll(() => save.held.length).toBe(1);
  await expect(comment).toBeDisabled();
  await expect(load1).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Close worksheet editor' })).toBeDisabled();
  await page.keyboard.type(' typed too late');
  await expect(comment).toHaveValue('Second note');
  const read = await hold(page, 'GET');
  await save.release();
  await expect(comment).toHaveCount(0);
  await expect.poll(() => read.held.length).toBe(1);
  await expect(edit).toBeDisabled();
  await read.release();
  await expect(edit).toBeEnabled();
  await expect(edit).toBeFocused();
  expect(saved('comment')).toBe('Second note');

  // Saving the load acres: the boxes are locked, then show what was saved.
  await load1.fill('6');
  await load2.fill('4');
  const acres = await hold(page, 'PATCH');
  await saveAcres.click();
  await expect.poll(() => acres.held.length).toBe(1);
  await expect(load1).toBeDisabled();
  await acres.release();
  await expect(saveAcres).toBeEnabled();
  await expect(saveAcres).toBeFocused();
  await expect(load1).toHaveValue('6');
  expect(saved('per_load_acres::text')).toMatch(/6.*4/);

  // The save works but its reply is lost: the text stays, and closing then reopening shows what was saved.
  await edit.click();
  await expect(comment).toHaveValue('Second note');
  await comment.fill('Third note');
  let dropped = 0;
  await page.route(TABLE, async (route) => {
    if (route.request().method() !== 'PATCH' || dropped > 0) return route.fallback();
    dropped++;
    await route.fetch();
    await route.abort();
  });
  await saveSheet.click();
  await expect(page.getByText(/Could not save the loader worksheet/).first()).toBeVisible();
  await expect(saveSheet).toBeEnabled();
  await expect(saveSheet).toBeFocused();
  await expect(comment).toHaveValue('Third note');
  expect(saved('comment')).toBe('Third note');
  await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
  await expect(edit).toBeFocused();
  await edit.click();
  await expect(comment).toHaveValue('Third note');

  // No connection at all: the plan, the text and unsaved acres stay, marked as possibly out of date, until Check again.
  await load1.fill('7');
  await comment.fill('Fourth note');
  await page.route(TABLE, (route) => route.abort());
  await saveSheet.click();
  const retry = page.getByRole('button', { name: 'Check again' });
  // The database client retries a read for several seconds before it gives up.
  await expect(retry).toBeEnabled({ timeout: 20_000 });
  await expect(page.getByText(/worksheets shown may be out of date/)).toBeVisible();
  await expect(page.getByText('Selected worksheet loads')).toBeVisible();
  await expect(page.getByText('Load acres not saved yet')).toBeVisible();
  await expect(load1).toHaveValue('7');
  await expect(comment).toHaveValue('Fourth note');
  await page.unroute(TABLE);
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(load1).toHaveValue('7');
  await expect(comment).toHaveValue('Fourth note');
  await saveSheet.click();
  await expect(edit).toBeEnabled();
  expect(saved('comment')).toBe('Fourth note');

  // Marking a load done fails while someone types acres: the box stays open and keeps the keyboard.
  const done = await hold(page, 'PATCH');
  await page.getByRole('button', { name: 'Mark done' }).first().click();
  await expect.poll(() => done.held.length).toBe(1);
  await load1.click();
  await load1.fill('');
  await load1.pressSequentially('8');
  await Promise.all(done.held.splice(0).map((route) => route.abort()));
  await expect(page.getByText(/Could not update the completed load/).first()).toBeVisible();
  await load1.pressSequentially('.5');
  await expect(saveAcres).toBeEnabled();
  await expect(load1).toBeFocused();
  await expect(load1).toHaveValue('8.5');
  await done.release();
  await page.reload();
  await expect(load1).toHaveValue('6');
});
