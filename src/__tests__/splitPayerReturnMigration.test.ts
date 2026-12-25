/**
 * Contract for 20261021155000_split_payer_return_credit: a field owner billed through a split can
 * return its billed share and receive its own return credit, and no payer can return another payer's
 * share. The container proof (scripts/smoke/prove-split-payer-return-credit-real-schema.mjs) runs the
 * behaviour; this checks the chain stays registered with its prover and still fails loudly.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

describe('20261021155000 split-payer return credit', () => {
  it('is registered as a container-only chain with its prover', () => {
    const specs = JSON.parse(read('scripts/smoke/smoke-specs.json')).specs as Record<string, {
      chain: string; container_only?: boolean; container_prover?: string; covers: string[];
    }>;
    const spec = specs.split_payer_return_credit;
    expect(spec.chain).toBe('smoke-split-payer-return-credit.sql');
    expect(spec.container_only).toBe(true);
    expect(spec.container_prover).toBe('prove-split-payer-return-credit-real-schema.mjs');
    expect(spec.covers).toEqual(expect.arrayContaining(['create_return', 'receive_return', 'issue_return_credit', 'guard_invoice_terminal_order']));
    const chain = read('scripts/smoke/smoke-split-payer-return-credit.sql');
    expect(chain).toContain("RAISE EXCEPTION 'SMOKE_FAIL: a split payer''s return was refused: %', v_err;");
    expect(chain).toContain("RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';");
  });
});
