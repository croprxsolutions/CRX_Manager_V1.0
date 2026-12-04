import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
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

const retireName = '_retire_inventory_item_replay_impl_20261015';
const reverseName = '_reverse_completed_cycle_count_impl';
const triggerName = 'bump_cycle_count_item_revision';
const hash = (body: string) => createHash('md5').update(body).digest('hex');

describe('retiring stock rows with cycle count history (#2954)', () => {
  it('pins the source and replacement bodies and verifies the original function attributes', () => {
    const baseline = brotliDecompressSync(readFileSync(join(process.cwd(), 'supabase', 'baselines',
      '20260727174805_public_schema.sql.br'))).toString('utf8').replace(/\r\n/g, '\n');
    const functions = [
      [retireName, migration('20270113100000_stock_checks_negative_onorder_chicago.sql'), 'uuid,uuid,text'],
      [reverseName, baseline, 'uuid,uuid,text'],
      [triggerName, migration('20260831235900_serialize_gauntlet_write_boundaries.sql'), ''],
    ];
    for (const [name, source, args] of functions) {
      const oldHash = hash(functionBody(source, name));
      const newHash = hash(functionBody(sql, name));
      expect(sql).toContain(`('public.${name}(${args})', '${oldHash}', '${newHash}')`);
      expect(newHash).not.toBe(oldHash);
    }
    expect(sql).toContain("WHERE (to_jsonb(p) - 'prosrc') IS DISTINCT FROM a.attrs");
    expect(sql).not.toMatch(/\b(?:DROP FUNCTION|GRANT EXECUTE|REVOKE)\b/i);
  });

  it('requires one matching validated foreign key before setting the nullable link to null on delete', () => {
    expect(sql).toContain('AND NOT attnotnull AND NOT attisdropped');
    expect(sql).toContain('AND conkey = ARRAY[v_link_column] AND confkey = ARRAY[v_stock_id]');
    expect(sql).toContain('IF v_fk_count <> 1 OR v_expected_fk IS DISTINCT FROM true THEN');
    expect(sql).toMatch(/DROP CONSTRAINT %I,\s+ADD CONSTRAINT %I FOREIGN KEY \(inventory_id\) REFERENCES public\.inventory\(id\) ON DELETE SET NULL/);
    expect(sql).toContain("AND confdeltype = 'n' AND convalidated");
  });

  it('refuses an open count after locking stock and before writing the retirement ledger', () => {
    const body = functionBody(sql, retireName);
    expect(body).toMatch(/check_idempotency[\s\S]+FOR UPDATE NOWAIT[\s\S]+cci\.inventory_id = p_inventory_id AND cc\.status = 'in_progress'[\s\S]+FOR UPDATE NOWAIT[\s\S]+INSERT INTO inventory_transactions[\s\S]+DELETE FROM inventory/);
  });

  it('limits the immutability exception to a closed line whose deleted stock link is its only change', () => {
    const body = functionBody(sql, triggerName);
    expect(body).toMatch(/pg_trigger_depth\(\) > 1[\s\S]+OLD\.inventory_id IS NOT NULL AND NEW\.inventory_id IS NULL/);
    expect(body).toContain("(to_jsonb(NEW) - 'inventory_id') = (to_jsonb(OLD) - 'inventory_id')");
    expect(body).toMatch(/NOT EXISTS \(SELECT 1 FROM public\.inventory WHERE id = OLD\.inventory_id\)[\s\S]+v_status IN \('completed', 'cancelled'\) THEN RETURN NEW;[\s\S]+FOR UPDATE/);
    expect(body).toContain("RAISE EXCEPTION 'CYCLE_COUNT_NOT_IN_PROGRESS'");
  });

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
