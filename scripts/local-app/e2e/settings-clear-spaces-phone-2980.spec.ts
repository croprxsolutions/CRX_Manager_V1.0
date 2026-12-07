import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

// #2980 proof: a phone stored as only spaces clears in one save. Uses the local test admin only.
const email = () => process.env.LOCAL_TEST_EMAIL!.replace(/'/g, "''");
const me = () => `(SELECT id FROM auth.users WHERE email = '${email()}')`;
// quote_nullable gives a ready SQL literal: NULL, or the quoted value.
const phoneSql = () => `SELECT quote_nullable(phone) FROM public.profiles WHERE id = ${me()};`;
let original: string | null = null;

test.afterAll(() => {
  if (original !== null) localSql(`UPDATE public.profiles SET phone = ${original} WHERE id = ${me()};`);
});

test('#2980 clearing a spaces-only phone saves and stores no phone', async ({ page }) => {
  const saved = localSql(phoneSql());
  // No row means no test admin profile: stop here with one clear failure and nothing to restore (#3172).
  expect(saved, 'local test admin has a profile row').not.toBe('');
  original = saved;
  localSql(`UPDATE public.profiles SET phone = '   ' WHERE id = ${me()};`);

  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);

  await page.goto('/settings');
  const editMe = page.getByRole('row').filter({ hasText: process.env.LOCAL_TEST_EMAIL! }).getByRole('button', { name: /^Edit / });
  await editMe.click();
  const dialog = page.getByRole('dialog').filter({ hasText: 'Save Changes' });
  const phone = dialog.getByLabel('Phone');
  const save = dialog.getByRole('button', { name: 'Save Changes' });
  // The admin sees a blank phone; Save stores exactly that, even if spaces are typed back in.
  await expect(phone).toHaveValue('');
  await expect(save).toBeEnabled();
  await phone.fill('  ');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText('User updated successfully')).toBeVisible();
  expect(localSql(phoneSql())).toBe('NULL');
  await page.screenshot({ path: test.info().outputPath('2980-phone-cleared.png') });

  // A real phone opens unchanged: Save stays off until something is edited.
  localSql(`UPDATE public.profiles SET phone = '555-0100' WHERE id = ${me()};`);
  await page.reload();
  await editMe.click();
  await expect(phone).toHaveValue('555-0100');
  await expect(save).toBeDisabled();
});
