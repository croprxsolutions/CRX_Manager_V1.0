import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

function readMigration(file: string): string {
  return readFileSync(resolve('supabase/migrations', file), 'utf8').replaceAll('\r', '');
}

const candidate = readMigration('20270415110000_customer_writes_office_and_page_access.sql');
const previous = {
  _require_page_access: '20270228210000_purchasing_plan_requires_inventory_page.sql',
  save_customer: '20261013220000_reps_work_any_customer.sql',
  guard_customer_rep_edit_20261013: '20261111100000_tiers_credit_limits_admin_only.sql',
  soft_delete_customer_document: '20270228160000_idempotency_keys_printable_only.sql',
  log_customer_fact: '20261013220000_reps_work_any_customer.sql',
  review_customer_fact: '20261114200000_bind_records_replay_receipts_batch4d.sql',
  supersede_customer_fact: '20261114200000_bind_records_replay_receipts_batch4d.sql',
};

function body(sql: string, name: keyof typeof previous): string {
  const declaration = new RegExp('^CREATE (?:OR REPLACE )?FUNCTION public\\.' + name + '\\(', 'm');
  const definition = sql.split(declaration)[1];
  return definition.split('$function$')[1];
}

describe('customer write migration contract', () => {
  it('pins the exact prior bodies of the replaced functions', () => {
    for (const [name, file] of Object.entries(previous)) {
      const prior = body(readMigration(file), name as keyof typeof previous);
      const digest = createHash('md5').update(prior).digest('hex');
      expect(candidate.split('$preflight$')[1]).toContain(digest);
    }
  });

  it('keeps the report and inventory authorization logic from the preceding migration', () => {
    const name = '_require_page_access';
    const unchanged = (source: string) => source.slice(source.indexOf("  -- The caller's own active profile:"))
      .replace(/^\s*--.*$/gm, '');
    expect(unchanged(body(candidate, name))).toBe(unchanged(body(readMigration(previous[name]), name)));
  });

  it('checks Customers access ahead of replay', () => {
    expect(body(candidate, 'save_customer')).toContain("AND role IN ('admin', 'sales_rep', 'office');");
    expect(body(candidate, '_require_page_access')).toContain('IF NOT public._can_write_customers()');
    for (const [name, receiptLookup] of [
      ['save_customer', 'v_existing := check_idempotency'],
      ['soft_delete_customer_document', 'v_replay := public.check_idempotency_intent'],
      ['log_customer_fact', 'v_existing := public.check_idempotency'],
      ['review_customer_fact', 'v_replay := public.check_idempotency_intent'],
      ['supersede_customer_fact', 'v_replay := public.check_idempotency_intent'],
    ] as const) {
      const source = body(candidate, name);
      const pageCheck = "PERFORM public._require_page_access('customers');";
      expect(source).toContain(pageCheck);
      expect(source.indexOf(pageCheck)).toBeLessThan(source.indexOf(receiptLookup));
    }
  });

  it('pins and postchecks every changed write policy and preserves read and interaction policies', () => {
    const preflight = candidate.split('$preflight$')[1];
    const postflight = candidate.split('$postflight$')[1];
    const policies = [...candidate.matchAll(/^ALTER POLICY (\w+) ON public\.(\w+)([\s\S]+?);/gm)];
    expect(policies).toHaveLength(11);
    for (const [, name, table, policy] of policies) {
      const command = name.endsWith('_update') ? 'UPDATE' : 'INSERT';
      const prefix = "'" + table + "', '" + name + "', '";
      expect(preflight).toMatch(new RegExp(prefix + "[0-9a-f]{32}'"));
      expect(postflight).toContain(prefix + command + "'");
      const [using, check] = policy.split('WITH CHECK');
      expect(check).toContain('public._can_write_customers()');
      if (command === 'UPDATE') expect(using).toContain('public._can_write_customers()');
    }
    expect(candidate).not.toMatch(/ALTER POLICY (?:\w+_select|customer_interactions_\w+)\b/);
  });
});

