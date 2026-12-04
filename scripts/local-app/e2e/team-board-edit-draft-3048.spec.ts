import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSql } from './local-db';

// #3048 proof on the real screen: a pasted Entity ID in another accepted spelling is saved in standard form, an
// invalid one is refused without a write, and a task deleted while its edit form is open keeps the typed draft.
// Invented data only.
// A fresh task per run, so overlapping runs never collide on the insert or clean up each other's task.
const noteId = randomUUID();
const title = `Edit draft 3048 ${noteId.slice(0, 8)} (invented)`;
const linkId = '3048abcd-0000-4000-8000-00000000beef';
const asAdmin = () => `SELECT set_config('request.jwt.claims', json_build_object('sub',
  (SELECT id FROM public.profiles WHERE email = '${process.env.LOCAL_TEST_EMAIL}'))::text, false);`;
const stored = (column: string) => localSql(`SELECT ${column} FROM public.team_notes WHERE id = '${noteId}';`);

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

test('#3048 Entity ID is normalized or refused; a deleted task keeps the edit draft', async ({ page }) => {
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

  // 1. An invalid Entity ID is refused before anything is sent; the form and draft stay.
  let form = await openEdit(page, title);
  await form.locator('select').filter({ has: page.locator('option[value="customer"]') }).selectOption('customer');
  await form.getByPlaceholder('Paste entity UUID').fill('not-an-id');
  const before = stored('updated_at');
  await form.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText(/That Entity ID is not a valid record ID/)).toBeVisible();
  await expect(form.getByPlaceholder('Paste entity UUID')).toHaveValue('not-an-id');
  expect(stored('updated_at')).toBe(before);
  expect(stored("coalesce(linked_entity_id::text, 'none')")).toBe('none');

  // 2. The same ID in braces, capitals and without hyphens saves in standard form.
  await form.getByPlaceholder('Paste entity UUID').fill(`{${linkId.replaceAll('-', '').toUpperCase()}}`);
  await form.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText('Note updated')).toBeVisible();
  await expect(form).toBeHidden();
  expect(stored('linked_entity_id')).toBe(linkId);
  await page.screenshot({ path: test.info().outputPath('3048-link-id-normalized.png') });

  // 3. Someone deletes the task while the form is open: the save writes nothing and the draft stays visible.
  await page.reload();
  form = await openEdit(page, title);
  await form.getByLabel('Title').fill(`${title} draft to keep`);
  localSql(`${asAdmin()} UPDATE public.team_notes SET deleted_at = now() WHERE id = '${noteId}';`);
  await form.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText(/This task was deleted by someone else. Your edits are still here to copy/)).toBeVisible();
  await expect(form).toBeVisible();
  await expect(form.getByLabel('Title')).toHaveValue(`${title} draft to keep`);
  expect(stored('title')).toBe(title);
  await page.screenshot({ path: test.info().outputPath('3048-deleted-task-draft-kept.png') });
});
