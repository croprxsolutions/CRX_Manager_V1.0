import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const migrations = 'supabase/migrations';
const migration = readdirSync(join(root, migrations)).find((name) => name.endsWith('_scope_app_settings_browser_reads.sql'));
if (!migration) throw new Error('Settings access migration is missing');
const policy = read(join(migrations, migration)).replaceAll('\r\n', '\n');
const policyKeys = new Set([...policy.matchAll(/'([a-z][a-z0-9_]+)'/g)].map((match) => match[1]));

// Read only by one part of the admin Settings page, so no staff role needs it. A read anywhere else fails below.
const adminOnlyReads: Record<string, string> = { field_billing_start_date: 'components/settings/FieldBillingStartDate.tsx' };
// Reads every setting there is, an admin-only one too, so only the admin Settings page may.
const wholeTableReads = ['pages/SettingsPage.tsx'];

describe('staff settings access', () => {
  it('includes the settings read by ordinary browser workflows', () => {
    const paths = readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })
      .filter((path) => /\.(ts|tsx)$/.test(path) && !/\.(test|spec)\./.test(path));
    const sources = paths.map((path) => read(join('src', path))).join('\n');
    const sharedCompany = read('supabase/functions/_shared/pdf/companyInfo.ts');
    const keys = [
      ...[...sources.matchAll(/\.eq\(\s*'setting_key'\s*,\s*'([a-z_]+)'/g)].map((match) => match[1]),
      ...[...sources.matchAll(/readAppSetting\(\s*'([a-z_]+)'/g)].map((match) => match[1]),
      ...[...sources.matchAll(/const (?:LABEL_RATE_GUARDRAIL_MODE|APPLICATOR_PRINT_OPTIONS|SPLIT_BILLING_SETTING)_KEY\s*=\s*'([a-z_]+)'/g)].map((match) => match[1]),
      ...[...sharedCompany.matchAll(/^\s*(company_[a-z_]+): '[a-z]+'/gm)].map((match) => match[1]),
    ];
    expect(keys.length).toBeGreaterThan(10);
    for (const key of keys.filter((name) => !(name in adminOnlyReads))) expect(policyKeys, key).toContain(key);
  });

  it('reads an admin-only setting nowhere but its part of the Settings page', () => {
    const files = readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })
      .filter((path) => /\.(ts|tsx)$/.test(path) && !/\.(test|spec)\./.test(path));
    const using = (pattern: RegExp) => files.filter((path) => pattern.test(read(join('src', path)))).map((path) => path.replaceAll('\\', '/'));
    for (const [key, file] of Object.entries(adminOnlyReads)) {
      expect(using(new RegExp(`['"\`]${key}['"\`]`))).toEqual([file]);
      expect(using(new RegExp(`import .*/${file.split('/').pop()!.replace('.tsx', '')}'`))).toEqual(['pages/SettingsPage.tsx']);
    }
  });

  it('reads settings without naming them only where the whole table may be read', () => {
    const files = readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })
      .filter((path) => /\.(ts|tsx)$/.test(path) && !/\.(test|spec)\./.test(path));
    // A chain on the table that names no key, neither to filter by nor to write.
    const unnamed = files.filter((path) => [...read(join('src', path)).matchAll(/from\(\s*['"`]app_settings['"`]\s*\)([^;]*)/g)]
      .some(([, chain]) => !/\.(?:eq|in)\(\s*['"`]setting_key['"`]|\bsetting_key:/.test(chain)));
    expect(unnamed.map((path) => path.replaceAll('\\', '/'))).toEqual(wholeTableReads);
  });

  it('requires active profiles and preserves the three legitimate access groups', () => {
    expect(policy).toMatch(/\(SELECT public\.is_active_profile\(\)\)/);
    expect(policy).toMatch(/\(SELECT public\.is_admin\(\)\)/);
    expect(policy).toMatch(/public\.is_sales_rep\(\).*public\.is_driver\(\).*public\.is_applicator\(\).*\n\s+AND setting_key IN \('company_name', 'company_phone', 'company_email', 'company_address'\)/);
    expect(policy).toMatch(/public\.is_sales_rep\(\).*public\.is_applicator\(\).*\n\s+AND setting_key IN \('label_rate_guardrail_mode'/);
    expect(policy).not.toContain("'entity_recipient'");
  });
});
