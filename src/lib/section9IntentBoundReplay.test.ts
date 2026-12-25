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
  '20260831233000_bind_section9_replays_to_intent.sql',
);

describe('Section 9 actor-and-intent replay binding', () => {
  it('enforces and audits cumulative PO billing on bill edits', () => {
    expect(migration).toContain('vb.id <> p_bill_id');
    expect(migration).toContain('v_cumulative_total_cents * 100 > v_po_total_cents * 105');
    expect(migration).toContain('COALESCE(p_confirm_po_overage, false) IS NOT TRUE');
    expect(migration).toContain('PO_CUMULATIVE_BILLING_REASON_REQUIRED');
    expect(migration).toContain("'po_cumulative_billing_overage_confirmed'");

    const page = source('src', 'pages', 'VendorBillDetail.tsx');
    expect(page).toContain('p_confirm_po_overage: confirmPoOverage');
    expect(page).toContain('p_po_overage_reason: poOverageReason');
    expect(page).toContain('RpcErrorCodes.PO_CUMULATIVE_BILLING_CONFIRMATION_REQUIRED');
    expect(page).toContain('Confirm PO billing overage');
  });

  it('retires proven-stale scoped keys and durably reconciles uncertain requests', () => {
    const newVendorBill = source('src', 'pages', 'NewVendorBill.tsx');
    const vendorBill = source('src', 'pages', 'VendorBillDetail.tsx');
    const purchaseOrder = source('src', 'pages', 'PurchaseOrderDetail.tsx');
    const quickReceive = source('src', 'components', 'receiving', 'QuickReceivePanel.tsx');
    const receivingHub = source('src', 'components', 'receiving', 'ReceivingHubPanel.tsx');
    const inventoryPage = source('src', 'pages', 'InventoryPage.tsx');

    for (const page of [vendorBill, purchaseOrder, inventoryPage]) {
      expect(page).toContain('getIdempotencyBindingRejection');
    }

    for (const page of [quickReceive, receivingHub, purchaseOrder]) {
      expect(page).toContain('receiveIntent.classifyFailure(error)');
      expect(page).toContain('receiveIntent.resolveIntent()');
    }
    expect(inventoryPage).toContain('receivePoIntent.classifyFailure(error)');
    expect(inventoryPage).toContain('receivePoIntent.resolveIntent()');
    expect(newVendorBill).toContain('createBillIntent.classifyFailure(error)');
    expect(newVendorBill).toContain('createBillIntent.resolveIntent()');
    expect(vendorBill).toContain('paymentIntent.classifyFailure(err)');
    expect(vendorBill).toContain('paymentIntent.resolveIntent()');

    expect(purchaseOrder).toContain('reverseIdem.resetKey()');
    // adjust_inventory binds the actor and payload server-side as of migration
    // 20260911120000 (applied 2026-09-20); the browser's own protection moved
    // from a per-payload key scope to the durable record that binds the key and
    // payload together. The RPC must consume that frozen request, not form
    // state; this is not a reduction back to a bare getKey(). Retirement still
    // needs its payload-scoped key because it replays on the key alone and has
    // no durable request record.
    expect(inventoryPage).toContain('const request = await adjustIntent.beginIntent({');
    expect(inventoryPage).toContain('const idemKey = adjustIntent.getIdempotencyKey();');
    expect(inventoryPage).toContain('p_inventory_id: request.inventoryId');
    expect(inventoryPage).toContain('p_delta: request.delta');
    expect(inventoryPage).toContain('p_reason: request.note as string');
    expect(inventoryPage).not.toContain('p_inventory_id: selectedId');
    expect(inventoryPage).not.toContain('p_delta: qty');
    expect(inventoryPage).not.toContain('p_reason: adjustNote');
    expect(inventoryPage).toContain('adjustIntent.classifyFailure(error)');
    expect(inventoryPage).toContain('await adjustIntent.resolveIntent();');
    // Replay-binding batch 2 (20261016140000): only an intent or actor refusal retires the key.
    expect(inventoryPage).toContain("if (bindingRejection === 'intent' || bindingRejection === 'actor') retireIdem.resetKeyFor(scope);");
    expect(inventoryPage).not.toContain('if (getIdempotencyBindingRejection(error)) retireIdem.resetKeyFor(scope);');
    expect(vendorBill).toContain('editIdem.resetKey();');
    expect(vendorBill).toContain('voidIdem.resetKeyFor(voidBillScope);');
  });

  it('extends the rollback-only Section 9 smoke with changed-batch and changed-edit proofs', () => {
    const smoke = source('scripts', 'smoke', 'smoke-section9-po-ap-high-remediation.sql');
    expect(smoke).toContain('changed receive batch replayed a prior success');
    expect(smoke).toContain('changed vendor-bill edit replayed a prior success');
    expect(smoke).toContain('NULL and empty payment terms shared an intent fingerprint');
    expect(smoke).toContain('changed damaged notification replayed a prior success');
    expect(smoke).toContain('exact damaged notification replay duplicated alerts');
    expect(smoke.match(/IDEMPOTENCY_INTENT_MISMATCH/g)?.length).toBeGreaterThanOrEqual(2);
    expect(smoke).toContain('SMOKE_PASS_ROLLBACK');
  });

  it('keeps the overlapping AP medium guards at the same governed boundary', () => {
    expect(migration).toContain("'Vendor bill amount differs from PO'");
    expect(migration).toContain('WHERE id = p_vendor_bill_id AND deleted_at IS NULL FOR UPDATE;');

    const smoke = source('scripts', 'smoke', 'smoke-section9-po-ap-high-remediation.sql');
    for (const marker of [
      'update accepted due date before bill date',
      'paid a soft-deleted vendor bill',
      'voided a soft-deleted vendor bill',
    ]) expect(smoke).toContain(marker);
  });
});
