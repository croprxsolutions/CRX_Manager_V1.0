import { describe, it, expect } from 'vitest';
import { appEnv, envTitlePrefix, isDevDatabase, isStagingDatabase } from './appEnv';

const LIVE = 'https://rhyzpcqhnizqbxphqdkr.supabase.co';
const STAGING = 'https://fsnjredpmakbmhwowjjt.supabase.co';
const DEV = 'https://duqbejgonfvkqdkyzupk.supabase.co';

describe('appEnv', () => {
  it('reads staging and local from VITE_APP_ENV', () => {
    expect(appEnv('staging', false, LIVE)).toBe('staging');
    expect(appEnv('local', false, LIVE)).toBe('local');
    expect(appEnv('Staging ', false, LIVE)).toBe('staging');
  });

  it('reads dev from VITE_APP_ENV, and from the CRX Dev database when the variable is missing', () => {
    expect(appEnv('dev', false, DEV)).toBe('dev');
    expect(appEnv('Dev ', false, LIVE)).toBe('dev');
    expect(appEnv('', false, DEV)).toBe('dev');
    expect(appEnv('production', false, DEV)).toBe('dev');
  });

  it('treats the Vite dev server as local unless told otherwise', () => {
    expect(appEnv('', true, LIVE)).toBe('local');
    expect(appEnv('staging', true, LIVE)).toBe('staging');
  });

  it('is production only when unset or "production" and not on the staging database', () => {
    expect(appEnv('', false, LIVE)).toBe('production');
    expect(appEnv('', false, LIVE)).toBe('production');
    expect(appEnv('production', false, LIVE)).toBe('production');
    expect(appEnv('', false, undefined)).toBe('production');
  });

  it('fails loud: a misspelt value or a build on the staging database shows the staging banner', () => {
    expect(appEnv('stagin', false, LIVE)).toBe('staging');
    expect(appEnv('', false, STAGING)).toBe('staging');
    expect(appEnv('production', false, STAGING)).toBe('staging');
    expect(appEnv('', false, 'http://127.0.0.1:54321')).toBe('local');
    expect(appEnv('production', false, 'http://localhost:54321')).toBe('local');
  });
});

describe('isStagingDatabase', () => {
  it('is true only for the staging project, by exact host', () => {
    expect(isStagingDatabase(STAGING)).toBe(true);
    expect(isStagingDatabase('https://fsnjredpmakbmhwowjjt.supabase.co.')).toBe(true);
    expect(isStagingDatabase('http://127.0.0.1:56321')).toBe(false);
    expect(isStagingDatabase('http://localhost:54321')).toBe(false);
    expect(isStagingDatabase(LIVE)).toBe(false);
    expect(isStagingDatabase('https://fsnjredpmakbmhwowjjt.supabase.co.evil.example')).toBe(false);
    expect(isStagingDatabase(undefined)).toBe(false);
    expect(isStagingDatabase('not a url')).toBe(false);
  });
});

describe('isDevDatabase', () => {
  it('is true only for the CRX Dev project, by exact host', () => {
    expect(isDevDatabase(DEV)).toBe(true);
    for (const url of [LIVE, STAGING, `${DEV}.evil.example`, undefined]) expect(isDevDatabase(url)).toBe(false);
  });
});

describe('envTitlePrefix', () => {
  it('prefixes every tab but production', () => {
    expect(envTitlePrefix('staging')).toBe('STAGING · ');
    expect(envTitlePrefix('dev')).toBe('DEV · ');
    expect(envTitlePrefix('local')).toBe('LOCAL · ');
    expect(envTitlePrefix('production')).toBe('');
  });
});
