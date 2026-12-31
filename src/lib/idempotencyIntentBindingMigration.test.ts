import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
const invoiceDetail = readFileSync('src/pages/InvoiceDetail.tsx', 'utf8').replace(/\r\n/g, '\n');
const quickDeliveryModal = readFileSync('src/components/deliveries/QuickDeliveryModal.tsx', 'utf8').replace(/\r\n/g, '\n');

describe('payload-bound idempotency migration', () => {
  it('validates every save_invoice result before reporting success', () => {
    // STRENGTHENED 2026-09-03 (Codex HIGH, F1). This previously pinned the literal
    // "if (isNew) {\n  const savedId = assertRpcResult<string>(data, 'save_invoice');",
    // which only proved the CREATE arm was validated. save_invoice RETURNS the invoice
    // id for edits as well, so an EDIT with a null reply fell through the unvalidated
    // else arm, retired its idempotency key and reported "saved" — exactly the F1
    // failure mode this file exists to prevent. The old pin was satisfied by the buggy
    // shape, so it is replaced by the stronger property rather than relaxed:
    // the reply must be validated UNCONDITIONALLY, and before the key is retired.
    expect(invoiceDetail).toContain("const savedId = assertRpcResult<string>(data, 'save_invoice');");
    expect(invoiceDetail).not.toContain('if (isNew && data)');
    // The assert must not be nested inside an isNew-only branch.
    expect(invoiceDetail).not.toMatch(/if \(isNew\)\s*\{\s*\n\s*const savedId = assertRpcResult/);

    const assertAt = invoiceDetail.indexOf("const savedId = assertRpcResult<string>(data, 'save_invoice');");
    expect(assertAt).toBeGreaterThan(-1);
    // The save-path reset must follow the assert (the earlier reset in the
    // committed-receipt recovery branch is intentionally before it and is not this one).
    //
    // RESIDUAL, stated rather than assumed away: this proves a reset EXISTS after the
    // assert — NOT that none precedes it. Exactly one earlier reset is expected today
    // (the recovery branch), so the count is pinned; a NEW early reset on the save path
    // would otherwise slip through silently.
    const resetAfter = invoiceDetail.indexOf('saveIdem.resetKey();', assertAt);
    expect(resetAfter).toBeGreaterThan(assertAt);
    expect(
      (invoiceDetail.match(/saveIdem\.resetKey\(\);/g) ?? []).length,
      'unexpected saveIdem.resetKey() count — a new early reset on the save path would be invisible to the positional check above',
    ).toBe(2);
  });

  it('resets quick-delivery form state on both success and reconciliation', () => {
    const mismatchStart = quickDeliveryModal.indexOf("getIdempotencyMismatchResult(error, 'create_quick_delivery')");
    const mismatchEnd = quickDeliveryModal.indexOf('throw error;', mismatchStart);
    expect(quickDeliveryModal.slice(mismatchStart, mismatchEnd)).toContain('resetForm();');
    expect((quickDeliveryModal.match(/resetForm\(\);/g) ?? [])).toHaveLength(2);
  });
});
