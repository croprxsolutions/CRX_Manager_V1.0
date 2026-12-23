import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canChangeBlendTicket } from './myRecords';

const lf = (path: string) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const migrations = 'supabase/migrations';
const name = readdirSync(migrations).find(file => file.endsWith('_blend_ticket_owner.sql'));
if (!name) throw new Error('Blend ticket owner migration is missing');
const migration = lf(join(migrations, name));
const reverse = lf('scripts/smoke/blend-ticket-owner-reverse.sql');
const receipts = lf(join(migrations, '20261114200000_bind_records_replay_receipts_batch4d.sql'));
const PRIOR: Record<string, string> = {
  batch_approve_blend_tickets: receipts,
  batch_reject_blend_tickets: receipts,
  save_blend_ticket: receipts,
  save_blend_ticket_fields: receipts,
  create_application_record_from_blend_ticket: lf(join(migrations, '20270413210000_field_loads_and_stock.sql')),
  set_blend_ticket_product_quote_price: lf(join(migrations, '20261020210000_blend_ticket_pricing_guards.sql')),
  update_blend_ticket_billing_status: lf(join(migrations, '20261102180000_bind_money_replay_receipts_batch4a.sql')),
};

/** One function's whole CREATE statement, by line, with CREATE and CREATE OR REPLACE read as the same. */
function definition(sql: string, fn: string): string[] {
  const start = sql.search(new RegExp(`CREATE (OR REPLACE )?FUNCTION public\\.${fn}\\(`));
  const end = sql.indexOf('$function$;', sql.indexOf('AS $function$', start) + 13);
  if (start < 0 || end < 0) throw new Error(`${fn} is missing`);
  return sql.slice(start, end).replace(/^CREATE FUNCTION/, 'CREATE OR REPLACE FUNCTION').split('\n');
}

describe('blend ticket owner migration', () => {
  // Text checks only; scripts/smoke/prove-blend-ticket-owner-real-schema.mjs runs the cases on the real schema.
  it.each(Object.keys(PRIOR))('%s: adds the page and owner steps, drops only its own salesperson check; the reverse file restores it exactly', fn => {
    const before = definition(PRIOR[fn], fn);
    const after = definition(migration, fn);
    expect(definition(reverse, fn)).toEqual(before);

    const left = [...before];
    const added: string[] = [];
    for (const line of after) {
      const at = left.indexOf(line);
      if (at < 0) added.push(line.trim()); else left.splice(at, 1);
    }
    const code = added.filter(line => line && !line.startsWith('--'));
    expect(code.filter(line => line.includes('_require_blend_tickets_page()'))).toHaveLength(1);
    // The five wrappers also ask after the write; filing and price pick read the locked ticket itself.
    const wrapper = code.some(line => line.startsWith('IF'));
    expect(code.filter(line => line.includes('_require_own_blend_tickets('))).toHaveLength(wrapper ? 2 : 1);
    expect(code.filter(line => !line.includes('PERFORM public._require_')).sort()).toEqual(
      wrapper ? ['END IF;', 'END IF;', 'IF v_replay IS NULL THEN', 'IF v_replay IS NULL THEN'] : [],
    );
    const dropped = left.filter(line => line.trim() && !line.trim().startsWith('--')).join('\n');
    if (dropped) expect(dropped.split('\n').map(line => line.trim())).toMatchSnapshot();
    expect(Boolean(dropped)).toBe(['create_application_record_from_blend_ticket', 'set_blend_ticket_product_quote_price'].includes(fn));

    const text = after.join('\n');
    expect(text.indexOf('_require_blend_tickets_page()')).toBeLessThan(text.indexOf('check_idempotency'));
    if (wrapper) {
      expect(text.indexOf('_require_own_blend_tickets(')).toBeLessThan(text.indexOf('v_result := public._'));
      expect(text.lastIndexOf('_require_own_blend_tickets(')).toBeGreaterThan(text.indexOf('v_result := public._'));
    }
  });

  it('gives app users the rule and none of the private steps', () => {
    expect(migration).toContain('GRANT EXECUTE ON FUNCTION public.can_change_blend_ticket(uuid, uuid) TO authenticated, service_role;');
    expect(migration).toContain('GRANT EXECUTE ON FUNCTION public.can_change_blend_ticket_photo(text, boolean) TO authenticated, service_role;');
    expect(migration.match(/^GRANT /gm)).toHaveLength(2);
    for (const fn of ['_require_blend_tickets_page()', '_require_own_blend_tickets(uuid[])', '_guard_blend_ticket_uploader()', '_guard_blend_ticket_line_owner()']) {
      expect(migration).toContain(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated, service_role;`);
    }
  });
});

it.each(['blend_ticket_products', 'blend_ticket_fields'])('asks the rule again under the lock for a direct change to %s', table => {
  expect(migration).toContain(`CREATE TRIGGER ${table}_guard_owner\n  BEFORE INSERT OR UPDATE OR DELETE ON public.${table}\n  FOR EACH ROW WHEN (current_user = 'authenticated')`);
  expect(reverse).toContain(`DROP TRIGGER ${table}_guard_owner ON public.${table};`);
});

it('puts stored photos under the rule for adding, replacing and deleting, and leaves reading alone', () => {
  const created = [...migration.matchAll(/^CREATE POLICY (blend_ticket_images_\w+) ON storage\.objects\n[^;]*;/gm)];
  expect(created.map(match => match[1])).toEqual(['blend_ticket_images_insert', 'blend_ticket_images_update', 'blend_ticket_images_delete']);
  for (const [text] of created) {
    expect(text).toContain("bucket_id = 'blend-ticket-images'");
    expect(text).toContain('public.can_change_blend_ticket_photo(name, ');
  }
  expect(migration).not.toContain('blend_ticket_images_select');
});

describe('canChangeBlendTicket', () => {
  const rep = { id: 'rep', role: 'sales_rep' };
  it.each([
    ['an admin, any ticket', { uploaded_by: 'other', salesman_id: 'other' }, 'sales_rep', { id: 'a', role: 'admin' }, true],
    ['their own', { uploaded_by: 'rep', salesman_id: null }, 'sales_rep', rep, true],
    ['one that names them', { uploaded_by: 'other', salesman_id: 'rep' }, 'sales_rep', rep, true],
    ['entered by them, naming another', { uploaded_by: 'rep', salesman_id: 'other' }, 'sales_rep', rep, false],
    ['entered by an admin', { uploaded_by: 'boss', salesman_id: null }, 'admin', rep, true],
    ['entered by an admin, naming another', { uploaded_by: 'boss', salesman_id: 'other' }, 'admin', rep, false],
    ['entered by another rep', { uploaded_by: 'other', salesman_id: null }, 'sales_rep', rep, false],
    ['entered by a former rep, now a driver', { uploaded_by: 'other', salesman_id: null }, 'driver', rep, false],
    ['entered by someone whose role did not load', { uploaded_by: 'other', salesman_id: null }, undefined, rep, true],
  ])('%s', (_name, ticket, enteredByRole, user, expected) => {
    expect(canChangeBlendTicket(ticket, enteredByRole, user)).toBe(expected);
  });
});
