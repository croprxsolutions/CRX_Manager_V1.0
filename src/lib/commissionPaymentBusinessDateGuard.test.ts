import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const reports = readFileSync('src/pages/Reports.tsx', 'utf8').replace(/\r\n/g, '\n');
const payments = readFileSync('src/pages/CommissionPayments.tsx', 'utf8').replace(/\r\n/g, '\n');
const attributes = readFileSync('.gitattributes', 'utf8').replace(/\r\n/g, '\n');
const historyProver = readFileSync('scripts/smoke/prove-commission-history-as-of.mjs', 'utf8');
const labelRepairProver = readFileSync('scripts/smoke/prove-commission-history-label-repair.mjs', 'utf8');
const snapshotProver = readFileSync('scripts/smoke/prove-commission-report-snapshot-contract.mjs', 'utf8');
const smokeSpecs = JSON.parse(readFileSync('scripts/smoke/smoke-specs.json', 'utf8')) as {
  specs: Record<string, { container_only?: boolean; container_prover?: string }>;
};

describe('commission payment Chicago business-date guard', () => {
  it('generates quick-pay and payment-dialog defaults on the report business calendar', () => {
    const markPaidStart = reports.indexOf('const handleMarkPaid = async');
    const markPaidEnd = reports.indexOf('\n  const ', markPaidStart + 30);
    const markPaid = reports.slice(markPaidStart, markPaidEnd);

    expect(markPaidStart).toBeGreaterThan(-1);
    expect(markPaid).toContain('const today = todayInBusinessTz();');
    expect(markPaid).not.toContain('const today = localToday();');

    expect(payments).toContain("import { todayInBusinessTz } from '../lib/dateUtils';");
    expect(payments).toContain('useState(todayInBusinessTz())');
    expect(payments).toContain('setPayDate(todayInBusinessTz())');
    expect(payments).not.toContain('setPayDate(localToday())');
  });

  it('keeps the applied payment-date migration on LF, so its bytes match what went live', () => {
    expect(attributes.split('\n')).toContain(
      'supabase/migrations/20260914100400_enforce_commission_payment_business_date.sql text eol=lf',
    );
  });

  it('keeps the commission-history chain container-only and its lock probes stable', () => {
    expect(smokeSpecs.specs.commission_history_as_of).toMatchObject({
      container_only: true,
      container_prover: 'prove-commission-history-as-of.mjs',
    });
    expect(historyProver).toContain('SELECT pg_sleep(5);');
    expect(historyProver).toContain('const attempts = expectedToBlock ? 30 : 1;');
    expect(historyProver).toContain("'--label', `${PROOF_LABEL_KEY}=${NAME}`");
  });

  it('isolates timeout cleanup for both generated commission proof wrappers', () => {
    for (const prover of [labelRepairProver, snapshotProver]) {
      expect(prover).toContain('CRX_COMMISSION_PROOF_NAME: NAME');
      expect(prover).toContain("['ps', '-aq', '--filter', `label=${PROOF_LABEL_KEY}=${NAME}`]");
      expect(prover).toContain("spawnSync('docker', ['rm', '-f', ...containerIds]");
      expect(prover).toContain("result?.error?.code === 'ETIMEDOUT'");
      expect(prover).not.toMatch(/docker[^\n]*(prune|rm', '-f', NAME)/);
    }
  });

  it('emits a real newline regex in the generated snapshot proof', () => {
    expect(snapshotProver).toContain('split(/\\\\r?\\\\n/).pop()');
    expect(snapshotProver).not.toContain('split(/\\\\\\\\r?\\\\\\\\n/).pop()');
  });
});
