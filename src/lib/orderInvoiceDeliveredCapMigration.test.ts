import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(
  'supabase/migrations/20261029160000_cap_order_invoices_at_delivered.sql',
  'utf8',
).replace(/\r\n/g, '\n');
const sanitizer = readFileSync('src/lib/errorSanitizer.ts', 'utf8').replace(/\r\n/g, '\n');

describe('20261029160000 order invoice delivered cap', () => {
  it('reports malformed invoice lines separately from over-delivery', () => {
    expect(sql).toContain('ORDER_INVOICE_LINE_INVALID: a non-product line requires a charge type');
    expect(sql).toContain("RAISE EXCEPTION 'ORDER_INVOICE_EXCEEDS_DELIVERED: %', v_reason");
    expect(sanitizer).toContain('/^ORDER_INVOICE_LINE_INVALID\\b/');
    expect(sanitizer).toContain('/^ORDER_INVOICE_EXCEEDS_DELIVERED\\b/');
  });
});
