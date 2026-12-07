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
  const wrapper = body(latest, 'admin_update_profile');

  it('pins the prior replay wrapper and the latest Office-compatible implementation', () => {
    for (const source of [previousWrapper, previousImpl]) {
      expect(latest).toContain(md5(source));
    }
    expect(body(latest, privateName)).toBe(previousImpl.replace(
      'phone = COALESCE(new_phone, phone),',
      "phone = CASE WHEN new_phone IS NULL THEN phone ELSE NULLIF(btrim(new_phone, E' \\t\\n\\r\\f' || chr(11)), '') END,",
    ));
  });

  it('keeps the old request identity and checks retries before comparing the locked row', () => {
    const oldFingerprint = previousWrapper.match(/jsonb_build_object\(([^\n]+)\)\)/)?.[1];
    const fingerprint = wrapper.match(/v_request := jsonb_build_object\(([\s\S]*?)\);/)?.[1].replace(/\s+/g, ' ').trim();
    expect(fingerprint).toBe(oldFingerprint);
    expect(latest).toContain('p_expected_updated_at timestamptz DEFAULT NULL');
    expect(wrapper).toMatch(/IF p_expected_updated_at IS NOT NULL THEN\s+--[^\n]+\s+v_request := v_request \|\|/);
    const steps = ['require_admin()', 'public.is_admin() IS NOT TRUE', 'check_idempotency_intent(', 'RETURN (v_replay', 'FOR NO KEY UPDATE', "'User not found'",
      'v_updated_at IS DISTINCT FROM p_expected_updated_at', 'PROFILE_CHANGED_SINCE_LOADED', privateName, '_bind_replay_receipt_20261015'];
    const positions = steps.map((step) => wrapper.indexOf(step));
    expect(positions.every((position, index) => position >= 0 && (index === 0 || position > positions[index - 1]))).toBe(true);
  });

  it('advances the version for every profile write and keeps a single public call shape', () => {
    expect(latest).toContain('BEFORE UPDATE ON public.profiles');
    expect(body(latest, '_stamp_profile_updated_at')).toContain("greatest(clock_timestamp(), OLD.updated_at + interval '1 microsecond')");
    expect(latest).toContain('DROP FUNCTION public.admin_update_profile(uuid, text, text, text, boolean, text[], text);');
    expect(latest.match(/CREATE FUNCTION public\.admin_update_profile\(/g)).toHaveLength(1);
    expect(latest).toMatch(/REVOKE ALL ON FUNCTION public\.admin_update_profile[^;]+FROM PUBLIC, anon;/);
  });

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
