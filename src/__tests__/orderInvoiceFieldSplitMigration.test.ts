/**
 * Migration 20261022021000: create_invoice_from_order refuses an order split across fields
 * (ORDER_HAS_FIELD_SPLIT), inside its idempotency layer and AFTER the replay lookup, so an exact
 * retry of an invoice created before the split still returns its id. The order's lines are locked
 * before the test, so no allocation can commit between the test and the invoice insert.
 *
 * Static contract over the file; the behaviour proof is
 * scripts/smoke/prove-order-invoice-refuses-field-split-real-schema.mjs (container, with a
 * two-connection race and placement mutations).
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sanitizeError } from '../lib/errorSanitizer';

const read = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

describe('20261022021000 order invoice refuses a field split', () => {
  it('registers its rollback chain as container-only with its prover', () => {
    const specs = JSON.parse(read('scripts/smoke/smoke-specs.json')) as { specs: Record<string, { chain: string; container_only?: boolean; container_prover?: string; covers: string[] }> };
    const spec = specs.specs.order_invoice_refuses_field_split;
    expect(spec.chain).toBe('smoke-order-invoice-refuses-field-split.sql');
    expect(spec.container_only).toBe(true);
    expect(spec.container_prover).toBe('prove-order-invoice-refuses-field-split-real-schema.mjs');
    expect(spec.covers).toEqual(expect.arrayContaining(['create_invoice_from_order', 'create_split_invoices_from_order']));
  });

  it('shows split-invoice errors on the Order page in plain words', () => {
    // OrderDetail's Create Invoice runs through runCriticalAction, which toasts sanitizeError(err).
    const page = read('src/pages/OrderDetail.tsx');
    const start = page.indexOf('const handleCreateInvoice = async () => {');
    const end = page.indexOf('sentryTag:', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = page.slice(start, end);
    expect(handler).toContain('await runCriticalAction({');
    const call = handler.indexOf("supabase.rpc('create_split_invoices_from_order', {");
    expect(call).toBeGreaterThan(-1);
    expect(handler).not.toContain("supabase.rpc('create_invoice_from_order', {");
    // The refusal is thrown to runCriticalAction, not swallowed.
    expect(handler.indexOf('if (error) throw error;', call)).toBeGreaterThan(call);
    expect(read('src/lib/criticalAction.ts')).toContain("toast('error', sanitizeError(err));");
    const shown = sanitizeError('ORDER_HAS_FIELD_SPLIT: this order is split across fields; bill it per field owner through create_split_invoices_from_order');
    expect(shown).toContain('Nothing was billed');
    expect(shown).not.toMatch(/ORDER_HAS_FIELD_SPLIT|create_split_invoices_from_order/);
  });
});
