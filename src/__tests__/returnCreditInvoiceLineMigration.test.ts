/**
 * Contract for 20270409110000_return_credit_invoice_line (A2). The behaviour is proven on the real schema by
 * scripts/smoke/prove-return-credit-invoice-line-real-schema.mjs; this pins the shape the proof relies on.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('20270409110000 a return credits the exact posted invoice line', () => {


  it('Sol r4 #16: a failed preview read is kept as unknown on the Returns screen', () => {
    const page = readFileSync('src/pages/Returns.tsx', 'utf8');
    expect(page).toContain('sourcesResult.error ? null');
    expect(page).toContain('Credit preview unavailable');
  });
});
