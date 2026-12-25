import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { sanitizeError } from './errorSanitizer';

const migration = (file: string) => readFileSync(join(process.cwd(), 'supabase', 'migrations', file), 'utf8')
  .replace(/\r\n/g, '\n');
const sql = migration('20270417085000_retire_cycle_counted_stock_row.sql');

function functionBody(source: string, name: string): string {
  const start = source.search(new RegExp(`^CREATE (?:OR REPLACE )?FUNCTION (?:public\\.${name}|"public"\\."${name}")\\(`, 'm'));
  const match = source.slice(start).match(/\n\s*AS (\$\w*\$)([\s\S]*?)\1;/);
  if (start < 0 || !match) throw new Error(`Missing function body for ${name}`);
  return match[2];
}
const reverseName = '_reverse_completed_cycle_count_impl';

describe('retiring stock rows with cycle count history (#2954)', () => {
  it('refuses reversal before posting any stock and passes the two refusal messages through to the UI', () => {
    const body = functionBody(sql, reverseName);
    expect(body).toMatch(/cci\.is_counted\s+AND cci\.variance <> 0 AND cci\.inventory_id IS NULL[\s\S]+RAISE EXCEPTION 'This count cannot be reversed[\s\S]+UPDATE inventory/);
    const messages = [...sql.matchAll(/RAISE EXCEPTION '(This stock row is on an open cycle count\.[^']+|This count cannot be reversed[^']+)';/g)];
    expect(messages).toHaveLength(3);
    for (const [, message] of messages) {
      expect(sanitizeError({ code: 'P0001', message })).toBe(message);
    }
  });
});
