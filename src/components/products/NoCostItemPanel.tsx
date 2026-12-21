import { useState } from 'react';
import Button from '../ui/Button';
import Modal from '../ui/Modal';
import { useToast } from '../ui/Toast';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { assertRpcResult, sanitizeError, supabase } from '../../lib/db';
import type { Product } from '../../types';

/**
 * Admin only (Mason, 2026-12-21). A product whose cost is exactly $0 (for example water) can be marked a
 * "no-cost item" so it can be quoted, ordered and invoiced at a $0 cost. The mark is permanent: its cost stays
 * $0, and while charging for these items is not yet on, its lines are sold at $0. The database enforces all of
 * this (mark_product_no_cost_item); this panel only explains it and asks for the reason.
 */
export default function NoCostItemPanel({ product, profileId, busy, onMarked }: {
  product: Product;
  profileId: string;
  busy: boolean;
  onMarked: () => void;
}) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const { getKey, resetKey } = useIdempotencyKey('mark_product_no_cost_item', profileId,
    JSON.stringify([product.id, reason.trim()]));

  if (product.no_cost_item) {
    return (
      <div className="mb-4 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-secondary" role="status">
        <span className="font-medium text-nav-dark">No-cost item.</span> Its cost stays $0 and it is sold at $0.
        {product.no_cost_item_reason ? <> Reason: {product.no_cost_item_reason}</> : null}
      </div>
    );
  }
  // Only a product whose saved cost is exactly $0 can be marked; anything else shows nothing.
  if (product.current_cost !== 0) return null;

  const mark = async () => {
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc('mark_product_no_cost_item', {
        p_product_id: product.id, p_reason: reason.trim(), p_idempotency_key: getKey(),
      });
      if (error) throw error;
      assertRpcResult<{ no_cost_item: boolean }>(data, 'mark_product_no_cost_item');
      resetKey();
      toast('success', `${product.product_name} is now a no-cost item`);
      setOpen(false);
      onMarked();
    } catch (error) {
      toast('error', sanitizeError(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <span>This product&apos;s cost is $0, so quotes, orders and invoices refuse it until it is marked a no-cost item.</span>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => setOpen(true)}>Mark as no-cost item</Button>
      <Modal
        open={open}
        onClose={() => { if (!saving) setOpen(false); }}
        closeDisabled={saving}
        title="Mark as no-cost item"
        subtitle={product.product_name}
        footer={(
          <div className="flex justify-end gap-2">
            <Button variant="secondary" disabled={saving} onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={saving || reason.trim() === ''} onClick={() => void mark()}>
              {saving ? 'Marking…' : 'Mark permanently'}
            </Button>
          </div>
        )}
      >
        <div className="space-y-3 text-sm text-secondary">
          <p>This cannot be undone. Once marked:</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>its cost stays $0 for good. If it ever has a real cost, add it as a new product;</li>
            <li>it is sold at $0 on quotes, orders and invoices, and earns no commission.</li>
          </ul>
          <label htmlFor="no-cost-item-reason" className="block font-medium text-nav-dark">Why does it have no cost?</label>
          <textarea
            id="no-cost-item-reason"
            value={reason}
            maxLength={500}
            rows={2}
            onChange={(event) => setReason(event.target.value)}
            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:border-crx-green focus:outline-none focus:ring-2 focus:ring-crx-green/20"
          />
        </div>
      </Modal>
    </div>
  );
}
