// @vitest-environment node

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const migration = (name: string) => readFileSync(`supabase/migrations/${name}.sql`, 'utf8').replace(/\r\n/g, '\n');
const latest = migration('20270416235000_admin_update_profile_stale_check');
const reverse = readFileSync(
  'scripts/smoke/20270416235000_admin_update_profile_stale_check-reverse.sql',
  'utf8',
).replace(/\r\n/g, '\n');
const md5 = (source: string) => createHash('md5').update(source).digest('hex');

function body(sql: string, name: string) {
  const match = sql.match(new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.${name}\\([\\s\\S]*?\\$function\\$([\\s\\S]*?)\\$function\\$;`));
  if (!match) throw new Error(`Missing ${name}`);
  return match[1];
}

describe('admin_update_profile migration contract', () => {
  const wrapperMigration = migration('20261114200000_bind_records_replay_receipts_batch4d');
  const previousWrapper = body(wrapperMigration, 'admin_update_profile');
  const privateName = '_admin_update_profile_replay_impl_20261015';
  const implMigration = migration('20270405130000_m8_office_role');
  const previousImpl = body(implMigration, privateName);

  it('pins all forward function bodies in the postflight and the reverse preflight', () => {
    for (const name of ['admin_update_profile', privateName, '_stamp_profile_updated_at']) {
      const hash = md5(body(latest, name));
      expect(latest.split('DO $postflight$')[1]).toContain(hash);
      expect(reverse.split('DO $preflight$')[1]?.split('$preflight$;')[0]).toContain(hash);
    }
  });

  it('reverses with the original definitions and grants and removes the timestamp objects', () => {
    const originalWrapper = wrapperMigration.match(/CREATE FUNCTION public\.admin_update_profile\([\s\S]*?TO authenticated, service_role;/)?.[0];
    const originalImpl = implMigration.match(/CREATE OR REPLACE FUNCTION public\._admin_update_profile_replay_impl_20261015\([\s\S]*?\$function\$;/)?.[0];
    expect(originalWrapper).toBeDefined();
    expect(originalImpl).toBeDefined();
    expect(reverse).toContain(originalWrapper);
    expect(reverse).toContain(originalImpl);
    expect(reverse).toMatch(/DROP TRIGGER stamp_profile_updated_at ON public\.profiles;\s*DROP FUNCTION public\._stamp_profile_updated_at\(\);/);
    expect(reverse).toContain('DROP FUNCTION public.admin_update_profile(uuid, text, text, text, boolean, text[], text, timestamptz);');
    for (const source of [previousWrapper, previousImpl]) {
      expect(reverse.split('DO $postflight$')[1]).toContain(md5(source));
    }
  });
});
