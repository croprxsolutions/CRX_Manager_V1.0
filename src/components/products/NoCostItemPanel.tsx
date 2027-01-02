import { useState } from 'react';
import Button from '../ui/Button';
import ReasonModal from '../ui/ReasonModal';
import { useToast } from '../ui/Toast';
import { useIdempotencyKey } from '../../hooks/useIdempotencyKey';
import { assertRpcResult, sanitizeError, supabase } from '../../lib/db';
import type { Product } from '../../types';

/**
 * Admin only (Mason, 2026-12-21). A product whose cost is exactly $0 (for example water) can be marked a
 * "no-cost item" so it can be quoted, ordered and invoiced at a $0 cost. The mark is permanent: its cost stays
 * $0, and while charging for these items is not yet on, it is sold at $0. The database enforces all of this
 * (mark_product_no_cost_item, the products guard and CHECKs); this panel only explains it and asks for the reason.
 * The database also refuses a product that already has history; its message says so in plain words.
 */
export default function NoCostItemPanel({ product, profileId, busy, onMarked }: {
  product: Product;
  profileId: string;
  busy: boolean;
  onMarked: () => void;
}) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const { getKeyFor, resetKeyFor } = useIdempotencyKey('mark_product_no_cost_item', profileId);

  if (product.no_cost_item) {
    return (
      <div className="mb-4 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-secondary" role="status">
        <span className="font-medium text-nav-dark">No-cost item.</span> Its cost and prices stay $0.
        {product.no_cost_item_reason ? <> Reason: {product.no_cost_item_reason}</> : null}
      </div>
    );
  }
  // Only a product whose saved cost is exactly $0 can be marked; anything else shows nothing.
  if (product.current_cost !== 0) return null;
  // Only a product added after no-cost items existed, never priced above $0, can become one (Mason, 2026-12-21).
  if (!product.no_cost_eligible) {
    return (
      <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        This product&apos;s cost is $0, so quotes, orders and invoices refuse it. Only a newly added product can be a
        no-cost item: turn this one off, then add a new product for the no-cost version.
      </div>
    );
  }
  const pricesAreZero = product.tier1_price === 0 && product.tier2_price === 0 && product.tier3_price === 0
    && !product.tier1_price_per_acre && !product.tier2_price_per_acre && !product.tier3_price_per_acre;
  const label = [product.product_name, product.unit_size].filter(Boolean).join(' ');

  const mark = async (reason: string) => {
    // Checked here so the typed reason stays on screen; the database refuses it too.
    // Counted as the database counts: an emoji is one character.
    const length = Array.from(reason).length;
    if (length > 500) {
      toast('error', `Keep the reason to 500 characters or fewer (it is ${length} now).`);
      return;
    }
    const scope = JSON.stringify([product.id, reason]);
    // A refusal carries a database error code: nothing was saved. Anything else may have saved.
    let refused = false;
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc('mark_product_no_cost_item', {
        p_product_id: product.id, p_reason: reason, p_idempotency_key: getKeyFor(scope),
      });
      if (error) {
        refused = Boolean(error.code);
        throw error;
      }
      const result = assertRpcResult<{ product_id?: string; no_cost_item?: boolean }>(data, 'mark_product_no_cost_item');
      if (result.product_id !== product.id || result.no_cost_item !== true) {
        throw new Error('mark_product_no_cost_item returned an unexpected result');
      }
      resetKeyFor(scope);
      toast('success', `${product.product_name} is now a no-cost item`);
      setOpen(false);
      onMarked();
    } catch (error) {
      // The admin may be on another page by now, so the message names the product.
      toast('error', refused
        ? `${label}: ${sanitizeError(error)}`
        : `Could not confirm whether ${label} was marked as a no-cost item. Reload its product page to check before trying again.`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <span>
        This product&apos;s cost is $0, so quotes, orders and invoices refuse it until it is marked a no-cost item.
        {pricesAreZero ? null : ' To mark it, first set all three tier prices to $0.00 and clear any per-acre prices.'}
      </span>
      {pricesAreZero ? (
        <Button variant="secondary" disabled={busy} onClick={() => setOpen(true)}>Mark as no-cost item</Button>
      ) : null}
      <ReasonModal
        open={open}
        onClose={() => { if (!saving) setOpen(false); }}
        onConfirm={(reason) => void mark(reason)}
        title={`Mark ${label} as a no-cost item?`}
        message="This cannot be undone. Its cost stays $0 for good (if it ever has a real cost, add it as a new product), and it is sold at $0 on quotes, orders and invoices, so it earns no commission."
        confirmLabel="Mark permanently"
        variant="warning"
        loading={saving}
        placeholder="Why does it have no cost?"
      />
    </div>
  );
}
