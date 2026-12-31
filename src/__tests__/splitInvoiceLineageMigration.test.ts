/**
 * Migration 20261021150000: guard_invoice_terminal_order admits a governed split invoice that names
 * a field owner other than the order's customer: inside create_split_invoices_from_order's claim,
 * for a customer the order's field split bills, or afterwards under its own provenance row. Every
 * other order invoice for another customer is still INVOICE_ORDER_CUSTOMER_LINEAGE_INVALID.
 *
 * Static contract over the file; the behaviour proof is
 * scripts/smoke/prove-split-invoice-cross-customer-lineage-real-schema.mjs (container: a four-customer
 * split created, replayed, posted and voided, seven refusals, four mutations).
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

describe('20261021150000 split invoice cross-customer lineage', () => {
  it('registers its rollback chain as container-only with its prover', () => {
    const specs = JSON.parse(read('scripts/smoke/smoke-specs.json')) as { specs: Record<string, { chain: string; container_only?: boolean; container_prover?: string; covers: string[] }> };
    const spec = specs.specs.split_invoice_cross_customer_lineage;
    expect(spec.chain).toBe('smoke-split-invoice-cross-customer-lineage.sql');
    expect(spec.container_only).toBe(true);
    expect(spec.container_prover).toBe('prove-split-invoice-cross-customer-lineage-real-schema.mjs');
    expect(spec.covers).toEqual(expect.arrayContaining(['guard_invoice_terminal_order', 'create_split_invoices_from_order', 'post_invoice_group', 'void_invoice_group', 'create_invoice_from_order']));
  });
});
