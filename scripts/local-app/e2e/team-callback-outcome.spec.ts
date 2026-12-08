import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

// Team Board callback outcome on the real screen: one save logs the call in customer history, completes the
// task and schedules one new task for the same customer. Invented data only.
const noteId = 'cb000000-0000-4000-8000-00000000cb01';
const title = 'Call back about spring order (invented)';
const me = `(SELECT id FROM public.profiles WHERE email = '${process.env.LOCAL_TEST_EMAIL}')`;
const customer = `(SELECT id FROM public.customers ORDER BY created_at LIMIT 1)`;
// The note activity trigger records the acting user: act as the lane's seeded admin.
const asAdmin = () => `SELECT set_config('request.jwt.claims', json_build_object('sub', ${me})::text, false);`;

const setMyRole = (role: 'admin' | 'office') => localSql(`BEGIN; SET LOCAL session_replication_role = replica;
  UPDATE public.profiles SET role = '${role}' WHERE email = '${process.env.LOCAL_TEST_EMAIL}'; COMMIT;`);

test.afterEach(() => {
  setMyRole('admin');
  localSql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    DELETE FROM public.activity_feed WHERE related_entity_type = 'customer_interaction'
      AND related_entity_id IN (SELECT id FROM public.customer_interactions WHERE callback_note_id = '${noteId}');
    DELETE FROM public.customer_interactions WHERE callback_note_id = '${noteId}';
    DELETE FROM public.note_activity_log WHERE note_id IN (SELECT id FROM public.team_notes WHERE title = '${title}');
    DELETE FROM public.notifications WHERE related_entity_id IN (SELECT id FROM public.team_notes WHERE title = '${title}');
    DELETE FROM public.team_notes WHERE title = '${title}';
    COMMIT;`);
});

for (const role of ['admin', 'office'] as const) test(`${role}: logging a callback outcome completes the task, writes history and schedules the next task`, async ({ page }) => {
  const today = localSql(`SELECT (now() AT TIME ZONE 'America/Chicago')::date;`);
  const next = localSql(`SELECT ((now() AT TIME ZONE 'America/Chicago')::date + 2)::text;`);
  localSql(`${asAdmin()} INSERT INTO public.team_notes
    (id, title, note_type, priority, created_by, assigned_to, due_date, linked_entity_type, linked_entity_id)
    VALUES ('${noteId}', '${title}', 'todo', 'high', ${me}, ${me}, '${today}', 'customer', ${customer});`);
  setMyRole(role);

  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);
  await page.goto('/team-board');

  await page.getByRole('heading', { level: 4, name: title }).first().click();
  await page.getByRole('button', { name: 'Log callback outcome' }).click();
  const form = page.getByRole('dialog').filter({ hasText: 'Record callback outcome' });
  const farm = localSql(`SELECT farm_name FROM public.customers WHERE id = ${customer};`);
  await expect(form.getByText(`Call is filed under ${farm}.`)).toBeVisible();
  await form.getByLabel('Outcome').selectOption('left_voicemail');
  await form.getByLabel('Call notes (optional)').fill('Invented callback note');
  await form.getByLabel('Next follow-up date (optional)').fill(next);
  await page.screenshot({ path: test.info().outputPath(`callback-outcome-form-${role}.png`) });
  await form.getByRole('button', { name: 'Save outcome' }).click();
  await expect(page.getByText('Outcome saved and follow-up scheduled')).toBeVisible();
  await expect(form).toBeHidden();

  // Saved in the database: one call linked to the task, task completed, one new open task for the same customer.
  expect(localSql(`SELECT (customer_id = ${customer}) || '|' || outcome || '|' || interaction_type || '|' || direction
    || '|' || summary FROM public.customer_interactions WHERE callback_note_id = '${noteId}';`))
    .toBe(`true|left_voicemail|call|outbound|Invented callback note\nNext follow-up scheduled for ${next}.`);
  expect(localSql(`SELECT is_completed FROM public.team_notes WHERE id = '${noteId}';`)).toBe('t');
  expect(localSql(`SELECT count(*) || '|' || min(due_date)::text || '|' || bool_and(linked_entity_id = ${customer})
    FROM public.team_notes WHERE title = '${title}' AND id <> '${noteId}' AND NOT is_completed AND deleted_at IS NULL;`))
    .toBe(`1|${next}|true`);

  // The next task stays with the person who held this one (Office included, Mason 2026-12-08).
  expect(localSql(`SELECT assigned_to = ${me} FROM public.team_notes WHERE title = '${title}' AND id <> '${noteId}';`)).toBe('t');

  // After a reload the board shows the new open task, and it offers the button for the next call.
  await page.reload();
  await page.getByRole('heading', { level: 4, name: title }).first().click();
  await expect(page.getByRole('button', { name: 'Log callback outcome' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath(`callback-outcome-after-reload-${role}.png`), fullPage: true });
});
