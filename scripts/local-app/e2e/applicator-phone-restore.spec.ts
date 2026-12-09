import { expect, test } from '@playwright/test';
import { removeApplicatorPhoneTestRows, restoreLocalAdmin } from './applicator-phone-cleanup';
import { localSql } from './local-db';

// #3296: run after a killed applicator-phone.spec.ts run, on its own:
//   node scripts/local-app/walkthrough.mjs test applicator-phone-restore.spec.ts
// It puts the local admin's role back, turns the local batch switch back off (its default) and removes the test's
// invented rows. Nothing else is touched.
test('restore the local admin and remove the applicator phone test rows', () => {
  const email = process.env.LOCAL_TEST_EMAIL!;
  restoreLocalAdmin(email);
  removeApplicatorPhoneTestRows();
  localSql(`UPDATE public.app_settings SET setting_value='false' WHERE setting_key='field_batch_stock_enabled';`);
  expect(localSql(`SELECT role FROM public.profiles WHERE email = '${email.replaceAll("'", "''")}';`)).toBe('admin');
  // Counts only the invented farms, as the cleanup does; any other local job is left alone.
  expect(localSql(`SELECT count(*) FROM public.customers WHERE farm_name ~ '^Phone Test Farm [0-9A-F]{6} \\(invented\\)$';`)).toBe('0');
  expect(localSql(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`)).toBe('false');
});
