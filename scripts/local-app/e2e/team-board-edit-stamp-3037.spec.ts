import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// #3037 proof on the real screen: a save whose reply is lost reports saved on retry (one write), and a stale
// save after someone pinned the task is refused with the draft kept. Invented data only.
const noteId = 'c3037000-0000-4000-8000-000000003037';
const title = 'Edit stamp 3037 (invented)';
// The note activity trigger records the acting user: act as the lane's seeded admin.
const asAdmin = () => `SELECT set_config('request.jwt.claims', json_build_object('sub',
  (SELECT id FROM public.profiles WHERE email = '${process.env.LOCAL_TEST_EMAIL}'))::text, false);`;

test.afterAll(() => {
  localSql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    DELETE FROM public.note_activity_log WHERE note_id = '${noteId}';
    DELETE FROM public.team_notes WHERE id = '${noteId}';
    COMMIT;`);
});

async function openEdit(page: Page, current: string) {
  const card = page.getByRole('heading', { level: 4, name: current }).first()
    .locator('xpath=ancestor::*[.//button[@title="Edit"]][1]');
  await card.hover();
  await card.locator('button[title="Edit"]').click();
  return page.getByRole('dialog').filter({ hasText: 'Save Changes' });
}

test('#3037 lost reply then retry is saved once; a stale save after a pin is refused', async ({ page }) => {
  localSql(`${asAdmin()} INSERT INTO public.team_notes (id, title, note_type, priority, created_by)
    VALUES ('${noteId}', '${title}', 'todo', 'low', (SELECT id FROM public.profiles WHERE email = '${process.env.LOCAL_TEST_EMAIL}'));`);
  await page.addLocatorHandler(
    page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /What's new/i }) }),
    async (dialog) => { await dialog.getByRole('button', { name: 'Close' }).click(); },
  );
  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto('/team-board');

  // 1. The save reaches the database, then its reply is lost.
  let form = await openEdit(page, title);
  await form.getByLabel('Title').fill(`${title} v2`);
  await page.route('**/rest/v1/team_notes?*', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await form.getByRole('button', { name: 'Save Changes' }).click();
  await expect(form).toBeVisible();
  await expect.poll(() => localSql(`SELECT title FROM public.team_notes WHERE id = '${noteId}';`)).toBe(`${title} v2`);
  const logged = localSql(`SELECT count(*) FROM public.note_activity_log WHERE note_id = '${noteId}';`);
  const landed = localSql(`SELECT updated_at FROM public.team_notes WHERE id = '${noteId}';`);
  await page.screenshot({ path: test.info().outputPath('3037-lost-reply-form-open.png') });

  // 2. Retry: reported saved, nothing written a second time.
  await form.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText('Note updated')).toBeVisible();
  await expect(form).toBeHidden();
  expect(localSql(`SELECT updated_at FROM public.team_notes WHERE id = '${noteId}';`)).toBe(landed);
  expect(localSql(`SELECT count(*) FROM public.note_activity_log WHERE note_id = '${noteId}';`)).toBe(logged);

  // 3. Someone pins the task while the form is open; the stale save is refused and the draft kept.
  await page.reload();
  form = await openEdit(page, `${title} v2`);
  await form.getByLabel('Title').fill(`${title} v3`);
  localSql(`${asAdmin()} UPDATE public.team_notes SET is_pinned = true WHERE id = '${noteId}';`);
  await form.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText(/This task changed since you opened this form, so this save wrote nothing/)).toBeVisible();
  await expect(form.getByLabel('Title')).toHaveValue(`${title} v3`);
  expect(localSql(`SELECT title FROM public.team_notes WHERE id = '${noteId}';`)).toBe(`${title} v2`);
  await page.screenshot({ path: test.info().outputPath('3037-stale-save-refused.png') });
});
