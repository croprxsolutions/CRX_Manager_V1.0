import type { Product } from '../types';
import type { CostSuggestion } from './poVendorSuggestion';
import { wholeItemMessage } from './units';
import { parsePurchaseOrderUnitCostDollars } from './purchaseOrderMoney';
import { MONEY_PRECISION_MESSAGE } from './parseCents';

export interface POItemDraft {
  key: string;
  product_id: string;
  quantity_ordered: string;
  unit_cost: string;
  unit_size: string;
  /** True once unit_cost came from an admin's costed catalog or an admin's typing. */
  costFromAdmin?: boolean;
  /** The user typed this line's unit cost, so no suggestion replaces it. */
  costEdited?: boolean;
  // The preferred vendor's last cost, applied while the PO is for that vendor.
  suggestion?: CostSuggestion;
}

export function validatePurchaseOrderItems(
  items: POItemDraft[],
  products: Product[],
  inputs: NodeListOf<HTMLInputElement> | undefined,
): { validItems: POItemDraft[] } | { error: string } {
  const startedItems = items.filter((item, index) =>
    item.product_id || item.quantity_ordered || item.unit_cost.trim() || item.unit_size.trim() || inputs?.[index]?.validity.badInput,
  );
  for (const item of startedItems) {
    const index = items.indexOf(item);
    const product = products.find((candidate) => candidate.id === item.product_id);
    const line = product?.product_name ? `"${product.product_name}"` : `line ${index + 1}`;
    if (!item.product_id) {
      return { error: `Choose a product for ${line}.` };
    }
    const quantity = Number(item.quantity_ordered);
    if (inputs?.[index]?.validity.badInput || !Number.isFinite(quantity) || quantity <= 0) {
      return { error: `Enter a quantity greater than zero for ${line}.` };
    }
    const unit = product?.inventory_unit?.trim() || product?.unit_size?.trim() || '';
    const message = wholeItemMessage(product?.product_name || 'This product', unit, quantity);
    if (message) return { error: message };
  }
  return { validItems: startedItems };
}

export function reviewPurchaseOrderCosts(
  lines: POItemDraft[],
  draft: POItemDraft[],
  products: Product[],
): { error?: string; warning?: string } {
  if (lines.some((item) => !item.costFromAdmin)) {
    return { error: 'Unit costs are still loading. Check each unit cost, then save again.' };
  }
  const invalid = lines.find((item) => parsePurchaseOrderUnitCostDollars(item.unit_cost) === null);
  if (invalid) {
    const productName = products.find((product) => product.id === invalid.product_id)?.product_name;
    const line = productName ? `"${productName}"` : `line ${draft.indexOf(invalid) + 1}`;
    return {
      error: invalid.unit_cost.trim() === ''
        ? `Enter a unit cost for ${line} (type 0 if it is free).`
        : `Check the unit cost for ${line}: it must be a dollar amount of zero or more. ${MONEY_PRECISION_MESSAGE}`,
    };
  }
  const zeroCost = lines.find((item) => Number(item.unit_cost) === 0);
  if (!zeroCost) return {};
  const product = products.find((candidate) => candidate.id === zeroCost.product_id);
  return { warning: `"${product?.product_name || 'An item'}" has $0 unit cost. Check that this is intentional.` };
}
