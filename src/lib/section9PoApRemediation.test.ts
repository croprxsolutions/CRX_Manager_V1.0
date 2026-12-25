import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const source = (...parts: string[]) =>
  readFileSync(join(root, ...parts), 'utf8').replace(/\r\n/g, '\n');

const migration = source(
  'supabase',
  'migrations',
  '20260726190515_section9_po_ap_high_remediation.sql',
);

describe('Section 9 PO/AP HIGH remediation contracts', () => {
  it('fails closed instead of claiming unsupported historical AP', () => {
    expect(migration).toContain(
      "clock_timestamp() AT TIME ZONE 'America/Chicago'",
    );
    expect(migration).toContain('HISTORICAL_AP_UNAVAILABLE');
    expect(migration).toContain('vb.bill_date <= p_as_of_date');

    const page = source('src', 'pages', 'AccountsPayable.tsx');
    expect(page).toContain('Current AP only.');
    expect(page).toContain('Exact historical AP is unavailable');
    // Still no as-of date argument: the page is read in pages (Goal 4), with the
    // server's own Chicago business date.
    expect(page).toContain(".rpc('get_ap_aging', undefined, { count: 'exact' })");
    expect(page).not.toContain('requestAsOfDate');
    expect(page).not.toContain('chicagoBusinessToday');
    expect(page).toContain('Server-determined Chicago business date');
    expect(migration).toContain(
      "DEFAULT ((clock_timestamp() AT TIME ZONE 'America/Chicago')::date)",
    );
    expect(page).not.toContain('type="date"');
  });

  it('keeps permanent rollback and two-session prevention proofs registered', () => {
    const registry = source('scripts', 'smoke', 'smoke-specs.json');
    const sweep = source(
      'scripts',
      'db-invariant-sweeps',
      'predicates',
      'section9-po-ap-controls.sql',
    );
    const concurrency = source(
      'scripts',
      'smoke',
      'prove-section9-po-ap-concurrency.mjs',
    );

    expect(registry).toContain('smoke-section9-po-ap-high-remediation.sql');
    expect(sweep).toContain('vendors:browser-mutation-privilege');
    expect(sweep).toContain('vendor_bills:browser-mutation-privilege');
    expect(sweep).toContain('vendor_bills:deleted-vendor:');
    expect(sweep).toContain('vendor_bills:invalid-po:');
    expect(sweep).toContain(
      'public.create_vendor_bill(uuid,uuid,text,date,date,text,bigint,bigint,text,text,boolean,text)',
    );
    expect(sweep).toContain(
      'public._section9_create_vendor_bill_cumulative_impl(uuid,uuid,text,date,date,text,bigint,bigint,text,text)',
    );
    expect(sweep).toContain(
      'public.update_vendor_bill(uuid,bigint,bigint,date,date,text,text,boolean,text)',
    );
    expect(sweep).toContain(
      'public._section9_update_vendor_bill_intent_impl_20260831(uuid,bigint,bigint,date,date,text,text)',
    );
    expect(sweep).toContain(
      'public._section9_create_vendor_bill_intent_impl_20260826(uuid,uuid,text,date,date,text,bigint,bigint,text,text)',
    );
    expect(sweep).toContain(
      'public._section9_update_vendor_bill_intent_impl_20260826(uuid,bigint,bigint,date,date,text,text)',
    );
    expect(sweep).toContain(
      "transaction_timestamp() AT TIME ZONE ''America/Chicago''",
    );
    expect(sweep).toMatch(
      /FULL JOIN \(\s*SELECT product_id, quantity_on_order\s*FROM public\.inventory\s*WHERE location = 'Main Warehouse'\s*\) i/,
    );
    expect(concurrency).toContain('SECTION9_PO_AP_CONCURRENCY_PASS');
    expect(concurrency).toContain('VENDOR_HAS_UNPAID_BILLS');
    expect(concurrency).toContain('VENDOR_NOT_FOUND');
    expect(concurrency).toContain(
      '20260510120000_vendor_master_data_rpcs.sql',
    );
    expect(concurrency).toContain("'--network', 'none'");
    expect(concurrency).toContain('SQL exited before marker');

    const cycleCountSmoke = source(
      'scripts',
      'smoke',
      'smoke-cycle-count-concurrency-guards.sql',
    );
    expect(cycleCountSmoke).toContain(
      "'public.complete_cycle_count(uuid,uuid,text,bigint)'::regprocedure",
    );
    expect(cycleCountSmoke).toContain('v_item_revision');

    const areas = source('scripts', 'test-areas.json');
    const lifecycle = areas.slice(
      areas.indexOf('"lifecycle"'),
      areas.indexOf('"pricing"'),
    );
    expect(lifecycle).toContain('src/lib/section9PoApRemediation.test.ts');
    expect(lifecycle).toContain('section9-po-ap-controls');
  });
});
