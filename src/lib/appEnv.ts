/**
 * Which environment this build runs in, from one build-time variable.
 * VITE_APP_ENV=staging on the Vercel staging environment, dev on the Dev branch's build; the Vite
 * dev server counts as local; unset or "production" is production, which shows no banner. Two safety
 * nets: an unknown value shows the staging banner rather than nothing, and a build pointed at the
 * staging, CRX Dev or a local database is that environment even if the variable is missing
 * (e.g. `npm run preview`).
 */
export type AppEnv = 'production' | 'staging' | 'dev' | 'local';

const STAGING_SUPABASE_HOST = 'fsnjredpmakbmhwowjjt.supabase.co';
const DEV_SUPABASE_HOST = 'duqbejgonfvkqdkyzupk.supabase.co';
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

function supabaseHost(url: string | undefined): string {
  try {
    return new URL(url ?? '').hostname.replace(/\.$/, '');
  } catch {
    return '';
  }
}

// True only when the build's database is positively the staging project (test data only).
// A localhost URL proves nothing (it could forward anywhere), so LOCAL never claims test data.
export function isStagingDatabase(url: string | undefined): boolean {
  return supabaseHost(url) === STAGING_SUPABASE_HOST;
}

// True only when the build's database is positively the CRX Dev project (the Dev branch's own database).
export function isDevDatabase(url: string | undefined): boolean {
  return supabaseHost(url) === DEV_SUPABASE_HOST;
}

export function appEnv(
  raw: string | undefined = import.meta.env.VITE_APP_ENV,
  dev: boolean = import.meta.env.DEV,
  supabaseUrl: string | undefined = import.meta.env.VITE_SUPABASE_URL,
): AppEnv {
  const value = raw?.trim().toLowerCase();
  if (value === 'staging' || value === 'dev' || value === 'local') return value;
  if (value && value !== 'production') return 'staging';
  const host = supabaseHost(supabaseUrl);
  if (dev || LOCAL_HOSTS.has(host)) return 'local';
  if (host === DEV_SUPABASE_HOST) return 'dev';
  return host === STAGING_SUPABASE_HOST ? 'staging' : 'production';
}

export function envTitlePrefix(env: AppEnv): string {
  return env === 'production' ? '' : `${env.toUpperCase()} · `;
}
