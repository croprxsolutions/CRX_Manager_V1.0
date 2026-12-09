import { expect, test } from '@playwright/test';
import { removeApplicatorPhoneTestRows, restoreLocalAdmin } from './applicator-phone-cleanup';
import { localSql } from './local-db';

// #3296: run after a killed applicator-phone.spec.ts run, on its own:
//   node scripts/local-app/walkthrough.mjs test applicator-phone-restore.spec.ts
// It puts the local admin's role back and removes the test's invented rows. Nothing else is touched.
test('restore the local admin and remove the applicator phone test rows', () => {
  const email = process.env.LOCAL_TEST_EMAIL!;
  restoreLocalAdmin(email);
  removeApplicatorPhoneTestRows();
  expect(localSql(`SELECT role FROM public.profiles WHERE email = '${email.replaceAll("'", "''")}';`)).toBe('admin');
  expect(localSql(`SELECT count(*) FROM public.jobs WHERE job_number ~ '^AP-[0-9A-F]{6}$';`)).toBe('0');
});
