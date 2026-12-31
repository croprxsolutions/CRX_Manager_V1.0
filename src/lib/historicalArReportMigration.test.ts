import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const source = (...parts: string[]) =>
  readFileSync(join(root, ...parts), 'utf8').replace(/\r\n/g, '\n');
const latestCustomerBalanceListingMigration = readdirSync(
  join(root, 'supabase', 'migrations'),
)
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .reverse()
  .map((name) => source('supabase', 'migrations', name))
  .find((sql) =>
    sql.includes(
      'CREATE OR REPLACE FUNCTION public.get_customer_balance_listing(',
    ),
  );

describe('historical AR report migration', () => {
  it('registers a rollback-only business-chain proof for both RPCs', () => {
    const smoke = source(
      'scripts',
      'smoke',
      'smoke-historical-ar-report-cutoffs.sql',
    );
    const registry = source('scripts', 'smoke', 'smoke-specs.json');
    const areas = source('scripts', 'test-areas.json');

    expect(smoke).toContain('public.get_ar_aging(v_cutoff)');
    expect(smoke).toContain('public.get_customer_balance_listing(v_cutoff)');
    expect(smoke).toContain("'[SMOKE]-AR-PAID-'");
    expect(smoke).toContain(
      'v_listing.total_invoiced IS DISTINCT FROM 150.00::numeric',
    );
    expect(smoke).toContain(
      'v_listing.total_paid IS DISTINCT FROM 50.00::numeric',
    );
    expect(smoke).toContain(
      'v_listing.invoice_count IS DISTINCT FROM 2::bigint',
    );
    expect(smoke).toContain('HISTORICAL_BALANCE_RECONSTRUCTION_UNAVAILABLE');
    // KI-95: AR Aging flags the unrebuildable customer instead of failing everyone.
    expect(smoke).toContain(
      "v_ar.unavailable_reason IS DISTINCT FROM 'HISTORICAL_BALANCE_RECONSTRUCTION_UNAVAILABLE'",
    );
    // KI-95: the Customer Balance Listing flags it the same way (20261104120000).
    expect(smoke).toContain(
      "v_listing.unavailable_reason IS DISTINCT FROM 'HISTORICAL_BALANCE_RECONSTRUCTION_UNAVAILABLE'",
    );
    expect(smoke).toContain("RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK'");
    expect(registry).toContain('smoke-historical-ar-report-cutoffs.sql');
    expect(areas).toContain('src/lib/historicalArReportMigration.test.ts');
  });

  it('keeps authorization and reconstruction guards in the latest listing replacement', () => {
    expect(latestCustomerBalanceListingMigration).toBeDefined();
    expect(latestCustomerBalanceListingMigration).toContain(
      'Admin access required for historical customer balance report',
    );
    expect(latestCustomerBalanceListingMigration).toContain(
      'public.assert_customer_balance_reconstructable_as_of',
    );
    expect(latestCustomerBalanceListingMigration).toContain(
      'public.statement_invoice_was_posted_as_of',
    );
    // Reps list ANY customer since 20261013220000 (Mason, 2026-10-13), but still count only the
    // invoices and credits they created or are the salesperson on.
    expect(latestCustomerBalanceListingMigration).not.toContain('assigned_sales_rep = v_actor');
    expect(latestCustomerBalanceListingMigration).toContain(
      'AND (v_is_admin OR ci.created_by = v_actor OR ci.salesman_id = v_actor)',
    );
    expect(latestCustomerBalanceListingMigration).toContain(
      'AND (v_is_admin OR i.created_by = v_actor OR i.salesman_id = v_actor)',
    );
  });
});
