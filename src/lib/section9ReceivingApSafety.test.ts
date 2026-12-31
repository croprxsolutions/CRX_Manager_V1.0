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
  '20260831160000_harden_receiving_reversal_and_ap_reporting.sql',
);
const cumulativeBillMigration = source(
  'supabase',
  'migrations',
  '20260831161000_require_cumulative_po_bill_confirmation.sql',
);
const commissionBalanceMigration = source(
  'supabase',
  'migrations',
  '20260831162000_fail_closed_historical_commission_balance.sql',
);

describe('Section 9 receiving reversal and AP reporting safety', () => {
  it('binds each reversal receipt to the authenticated actor and exact target', () => {
    expect(migration).toContain('check_idempotency_intent(');
    expect(migration).toContain("'record_id', p_record_id");
    expect(migration).toContain("'reason', v_reason");
    expect(migration).toContain('request_fingerprint = v_fingerprint');
    expect(migration).toContain('request_actor_id = v_actor');

    const panel = source('src', 'components', 'receiving', 'ReceivingLogPanel.tsx');
    expect(panel).toContain('getKeyFor(intentScope)');
    expect(panel).toContain('resetKeyFor(intentScope)');
    expect(panel).toContain('getIdempotencyBindingRejection(error)');
    expect(panel).toContain('JSON.stringify({ recordId: id, reason })');
    expect(panel).toContain('const completedScopes: string[] = []');
    const completedScope = panel.indexOf('completedScopes.push(intentScope)');
    const batchRetirement = panel.indexOf('for (const intentScope of completedScopes)');
    expect(completedScope).toBeGreaterThan(-1);
    expect(batchRetirement).toBeGreaterThan(completedScope);
    expect(panel).not.toContain('const idemKey = reverseRecIdem.getKey();');
  });

  it('ages AP from due date with a separate 1-30 bucket and calendar month', () => {
    expect(migration).toContain('days_1_30 bigint');
    expect(migration).toContain('(p_as_of_date - vb.due_date) BETWEEN 1 AND 30');
    expect(migration).toContain('due_date BETWEEN v_today AND v_month_end');
    expect(migration).toContain('vp.payment_date BETWEEN date_trunc');
    const agingStart = migration.indexOf('CREATE FUNCTION public.get_ap_aging(');
    const agingEnd = migration.indexOf('CREATE OR REPLACE FUNCTION public.get_ap_dashboard_summary', agingStart);
    expect(agingStart).toBeGreaterThan(-1);
    expect(agingEnd).toBeGreaterThan(agingStart);
    expect(migration.slice(agingStart, agingEnd)).not.toContain('clock_timestamp()');

    const page = source('src', 'pages', 'AccountsPayable.tsx');
    expect(page).toContain("key: 'days_1_30'");
    expect(page).toContain("header: '1-30 Days Past Due'");
  });

  it('requires a logged reason above the cumulative PO billing threshold', () => {
    const vendorLock = cumulativeBillMigration.indexOf('FROM public.vendors v');
    const poLock = cumulativeBillMigration.indexOf('FROM public.purchase_orders po');
    expect(vendorLock).toBeGreaterThan(-1);
    expect(poLock).toBeGreaterThan(vendorLock);
    expect(cumulativeBillMigration.slice(vendorLock, poLock)).toContain('FOR UPDATE');
    expect(cumulativeBillMigration).toContain(
      "vb.deleted_at IS NULL\n      AND vb.status <> 'voided'",
    );
    expect(cumulativeBillMigration).toContain(
      'v_cumulative_total * 100 > v_po_total * 105',
    );
    expect(cumulativeBillMigration).toContain(
      'v_po_total <= 0 OR v_cumulative_total * 100 > v_po_total * 105',
    );
    expect(cumulativeBillMigration).toContain(
      'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.vendor_bills',
    );
    for (const privilege of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
      expect(cumulativeBillMigration).toContain(
        `has_table_privilege('authenticated', 'public.vendor_bills', '${privilege}')`,
      );
    }
    expect(cumulativeBillMigration).toContain(
      'PO_CUMULATIVE_BILLING_CONFIRMATION_REQUIRED',
    );
    expect(cumulativeBillMigration).toContain(
      'PO_CUMULATIVE_BILLING_REASON_REQUIRED',
    );
    expect(cumulativeBillMigration).toContain(
      'COALESCE(p_confirm_po_overage, false) IS NOT TRUE',
    );
    expect(cumulativeBillMigration).toContain(
      "'po_cumulative_billing_overage_confirmed'",
    );

    const page = source('src', 'pages', 'NewVendorBill.tsx');
    expect(page).toContain('Confirm PO billing overage');
    expect(page).toContain('p_confirm_po_overage: confirmPoOverage');
    expect(page).toContain('p_po_overage_reason: poOverageReason');
  });

  it('refuses unsupported historical commission balance cutoffs', () => {
    expect(commissionBalanceMigration).toContain(
      'HISTORICAL_COMMISSION_BALANCE_UNAVAILABLE',
    );
    expect(commissionBalanceMigration).toContain(
      "transaction_timestamp() AT TIME ZONE 'America/Chicago'",
    );
    expect(commissionBalanceMigration).toContain(
      "CASE WHEN cm.status <> 'cancelled' THEN cm.commission_amount ELSE 0 END",
    );

    // The CLIENT half moved on. This suite used to pin the fail-closed stopgap:
    // Reports.tsx called get_commission_balance_report with today only, disabled the
    // date controls, and footnoted that dated history did not exist yet. PR #592
    // replaced all of that on main with a real ledger-backed report
    // (20260903150100), so those pins now describe a screen that is gone. The
    // migration assertions above still hold — that file is on disk and unedited —
    // and what the screen must guarantee is re-pinned here against the design that
    // actually shipped, rather than deleted.
    const reports = source('src', 'pages', 'Reports.tsx');
    // 1. The requested cutoff can never exceed the business day. The RPC's own
    //    future-date guard is Chicago-based, so an end date past today would fail
    //    the report outright rather than show more.
    expect(reports).toContain(
      "const asOf = endDate && endDate < businessToday ? endDate : businessToday;",
    );
    expect(reports).toContain(
      "supabase.rpc('get_commission_history_report', { p_as_of_date: asOf })",
    );
    // 2. The screen must never show a number under a cutoff the SERVER did not
    //    confirm. The payload's as_of_date is checked against what was asked for,
    //    and the displayed date comes from that confirmation.
    expect(reports).toContain('report.as_of_date !== asOf');
    expect(reports).toContain('setCommissionAsOfDate(asOf);');
    // 3. The stopgap's own claims must not come back. Both were false statements
    //    about the database by the time they were removed.
    expect(reports).not.toContain('until immutable payout history exists');
    expect(reports).not.toContain('Commission Balance is current-state only on this screen.');
    // 4. Export must be blocked until a confirmed cutoff exists, or a CSV could be
    //    written under a date the report never actually answered for.
    expect(reports).toContain('if (!commissionExportReady) {');
    expect(reports).toContain('commissionAsOfDate === commissionRequestedAsOf');
  });
});
