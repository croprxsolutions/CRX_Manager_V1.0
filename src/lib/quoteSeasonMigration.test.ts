import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const dir = 'supabase/migrations/';
const candidate = '20270430140000_quote_season_on_save.sql';
const original = '20270426170000_quote_sales_rep.sql';
const names = ['_save_quote_below_cost_impl_20260810', '_duplicate_quote_below_cost_impl_20260810',
  '_create_quote_from_template_replay_impl_20261015'];
const rule = "public.compute_season((now() AT TIME ZONE 'America/Chicago')::date)";
const read = (file: string) => readFileSync(file, 'utf8').replaceAll('\r', '');
const body = (sql: string, name: string) => {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  const rest = sql.slice(start);
  return rest.split('$function$')[1];
};
const current = () => read(dir + (existsSync(dir + candidate) ? candidate : original));
const md5 = (s: string) => createHash('md5').update(s).digest('hex');

describe('#2819 quote seasons', () => {
  for (const name of names) {
    it(`${name} assigns a season only in its INSERT`, () => {
      const sql = body(current(), name);
      const insert = /INSERT INTO quotes\s*\(([\s\S]*?)RETURNING id/.exec(sql)![0];
      expect(insert).toMatch(/\bseason\b/);
      expect(insert).toContain(rule);
      expect(sql).not.toMatch(/SET\s+season\s*=|\n\s+season\s*=/i);
    });
  }
  it('preserves all old bytes except the season column and value; reverse restores exact bodies', () => {
    const next = read(dir + candidate);
    const reverse = read('scripts/smoke/quote-season-on-save-reverse.sql');
    for (const name of names) {
      const oldBody = body(read(dir + original), name);
      const newBody = body(next, name);
      expect(newBody.replaceAll(', season', '').replaceAll(`, ${rule}`, '')).toBe(oldBody);
      expect(body(reverse, name)).toBe(oldBody);
      expect(next).toContain(md5(oldBody));
      expect(next).toContain(md5(newBody));
    }
  });
  it('has no newer pre-candidate definition of the three writers', () => {
    for (const file of readdirSync(dir).filter(f => f > original && f < candidate)) {
      for (const name of names) expect(read(dir + file)).not.toMatch(new RegExp(`CREATE(?: OR REPLACE)? FUNCTION public\\.${name}\\(`, 'i'));
    }
  });
  it('backfills only NULL seasons using creation business day and keeps an ID backup', () => {
    const sql = read(dir + '20270430140100_quote_season_backfill.sql');
    expect(sql).toContain("public.compute_season((created_at AT TIME ZONE 'America/Chicago')::date)");
    expect(sql).toMatch(/WHERE season IS NULL/);
    expect(sql).toContain('CREATE TEMP TABLE quote_season_backfill_tx ON COMMIT DROP');
    expect(sql).toContain('RAISE NOTICE');
    expect(sql).toContain('QUOTE_SEASON_BACKFILL_POSTFLIGHT');
    const undo = read('scripts/smoke/quote-season-backfill-reverse.sql');
    expect(undo).toMatch(/SET season = NULL/);
    expect(undo).toContain('q.id = b.quote_id');
  });
});
