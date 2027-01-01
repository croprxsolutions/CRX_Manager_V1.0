import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeDeniedPages, PAGE_PERMISSIONS } from './pagePermissions';

// Text checks only; scripts/smoke/prove-field-page-locks-real-schema.mjs runs the cases on the real schema.
const read = (file: string) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const migration = read('supabase/migrations/20270505160000_page_off_locks_job_extras.sql');
const app = read('src/lib/pagePermissions.ts');
const sendEmail = read('supabase/functions/send-email/index.ts');
const known: string[] = /NOT p_pages <@ ARRAY\[([^\]]+)\]/.exec(migration)?.[1].match(/[a-z-]+/g) ?? [];

describe('page off locks migration', () => {
  it('asks only about pages that exist in Page Access', () => {
    expect(known).toEqual(['jobs', 'application-records', 'field-invoices']);
    for (const key of known) expect(PAGE_PERMISSIONS.map((page) => page.key)).toContain(key);
  });

  // The other names the app has for its pages; the ones for these three pages must be the same switch in the database.
  const list = /LEGACY_PAGE_KEYS\b[^=]*=\s*new Map(?:<[^>]*>)?\(\[([\s\S]*?)\]\s*\);/.exec(app)?.[1].replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '') ?? 'the list was not found';
  const entry = /\[\s*(['"`])([^'"`]+)\1\s*,\s*(['"`])([^'"`]+)\3\s*,?\s*\]/g;
  const aliases = [...list.matchAll(entry)].map(([, , alias, , page]) => ({ alias, page }));
  const ours = aliases.filter(({ page }) => known.includes(page));

  it('reads every entry in the list of other page names, as the app itself reads them', () => {
    expect(aliases.length).toBeGreaterThan(0);
    expect(list.replace(entry, '').replace(/[\s,]/g, '')).toBe(''); // What is left is an entry this test cannot read.
    for (const { alias, page } of aliases) expect(normalizeDeniedPages([alias])).toEqual([page]);
  });

  if (ours.length === 0) {
    it('NO OTHER NAME APPLIES YET: Season Reports, which the database already counts as Job Schedule, is not on this branch', () => {
      expect(migration).toContain("WHEN 'jobs' THEN ARRAY['jobs', 'field-season-reports']");
      // It comes with commit 595a250067, page and name together. The page without the name would be a switch the database ignores.
      expect(PAGE_PERMISSIONS.map((page) => page.key)).not.toContain('field-season-reports');
      expect(app).not.toContain('field-season-reports');
    });
  } else {
    it.each(ours)('counts $alias as the same switch as $page', ({ alias, page }) => {
      expect(migration).toContain(`WHEN '${page}' THEN ARRAY['${page}', '${alias}']`);
    });
  }

  it('the notice email asks for the same pages as the notice itself', () => {
    expect(migration).toContain("PERFORM public.require_my_page(ARRAY['jobs']);");
    expect(migration).toContain("PERFORM public.require_my_page(ARRAY['jobs', 'field-invoices']);");
    expect(sendEmail).toContain('pre_application_notice: ["jobs"],');
    expect(sendEmail).toContain('post_application_notice: ["jobs", "field-invoices"],');
  });

  it.each(['set_application_record_lots', 'confirm_job_notification_sent', 'record_job_pre_notifications', 'record_job_post_notifications'])(
    '%s checks the page before it looks up a saved answer', (name) => {
      const start = migration.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
      const body = migration.slice(start, migration.indexOf('$function$;', start));
      const gate = body.indexOf('PERFORM public.require_my_page(');
      expect(start).toBeGreaterThan(-1);
      expect(gate).toBeGreaterThan(-1);
      expect(gate).toBeLessThan(body.indexOf('public.check_idempotency_intent('));
      expect(gate).toBeLessThan(body.indexOf(`public._${name}_replay_impl_20261015(`));
      // And after the function's own role check, so a person without the role keeps that message.
      expect(body.indexOf('INSUFFICIENT_ROLE')).toBeGreaterThan(-1);
      expect(body.indexOf('INSUFFICIENT_ROLE')).toBeLessThan(gate);
      const lookup = body.indexOf('FROM public.job_notifications');
      if (name === 'confirm_job_notification_sent') expect(body.indexOf('INSUFFICIENT_ROLE')).toBeLessThan(lookup);
    });
});
