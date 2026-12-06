import { expect, test } from '@playwright/test';
import { localSql } from './local-db';

// #2980 proof: a phone stored as only spaces clears in one save. Uses the local test admin only.
const email = () => process.env.LOCAL_TEST_EMAIL!.replace(/'/g, "''");
const phoneSql = () => `SELECT coalesce(p.phone, '<null>') FROM public.profiles p JOIN auth.users u ON u.id = p.id WHERE u.email = '${email()}';`;
let original: string | null = null;

test.afterAll(() => {
  if (original === null) return;
  const value = original === '<null>' ? 'NULL' : `'${original.replace(/'/g, "''")}'`;
  localSql(`UPDATE public.profiles SET phone = ${value} WHERE id = (SELECT id FROM auth.users WHERE email = '${email()}');`);
});

test('#2980 clearing a spaces-only phone saves and stores no phone', async ({ page }) => {
  original = localSql(phoneSql());
  localSql(`UPDATE public.profiles SET phone = '   ' WHERE id = (SELECT id FROM auth.users WHERE email = '${email()}');`);

  await page.goto('/login');
  await page.fill('#email', process.env.LOCAL_TEST_EMAIL!);
  await page.fill('#password', process.env.LOCAL_TEST_PASSWORD!);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/login/);

  await page.goto('/settings');
  const fullName = localSql(`SELECT full_name FROM public.profiles WHERE id = (SELECT id FROM auth.users WHERE email = '${email()}');`);
  await page.getByRole('button', { name: `Edit ${fullName}` }).first().click();
  const dialog = page.getByRole('dialog').filter({ hasText: 'Save Changes' });
  const phone = dialog.getByLabel('Phone');
  // The admin sees a blank phone; Save stores exactly that.
  await expect(phone).toHaveValue('');
  const save = dialog.getByRole('button', { name: 'Save Changes' });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText('User updated successfully')).toBeVisible();
  expect(localSql(phoneSql())).toBe('<null>');
  await page.screenshot({ path: test.info().outputPath('2980-phone-cleared.png') });

  // A real phone opens unchanged: Save stays off until something is edited.
  localSql(`UPDATE public.profiles SET phone = '555-0100' WHERE id = (SELECT id FROM auth.users WHERE email = '${email()}');`);
  await page.reload();
  await page.getByRole('button', { name: `Edit ${fullName}` }).first().click();
  await expect(phone).toHaveValue('555-0100');
  await expect(save).toBeDisabled();
});
