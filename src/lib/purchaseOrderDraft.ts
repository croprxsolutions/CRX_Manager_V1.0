import type { POItemDraft, Product } from '../types';
import { wholeItemMessage } from './units';
import { parsePurchaseOrderUnitCostDollars } from './purchaseOrderMoney';
import { MONEY_PRECISION_MESSAGE } from './parseCents';

// Only fields sent to save identify a retry. A blank row or cost formatting change is harmless.
export function purchaseOrderDraftIdentity(
  vendor: string, expectedDate: string, notes: string, poId: string | null, items: POItemDraft[],
) {
  const lines = items.filter(item => item.product_id).map(item => JSON.stringify([
    item.product_id, Number(item.quantity_ordered),
    parsePurchaseOrderUnitCostDollars(item.unit_cost) ?? item.unit_cost, item.unit_size || '',
  ]));
  return JSON.stringify([vendor, expectedDate, notes, poId, lines.sort()]);
}

export function restoreIncompleteQuantity(input: HTMLInputElement, quantity: string | number) {
  // A browser can retain "2e" even when .value is already blank.
  if (input.validity.badInput) input.value = String(quantity);
}

/** Clears unfinished text on leaving, but keeps the box marked so the line is not skipped as blank. */
export function flagUnfinishedQuantity(input: HTMLInputElement, quantity: string | number) {
  if (input.validity.badInput) input.setCustomValidity('Finish the quantity.');
  restoreIncompleteQuantity(input, quantity);
}

export function isUnfinishedQuantity(input: HTMLInputElement | undefined) {
  return !!input && (input.validity.badInput || input.validity.customError);
}

export function validatePurchaseOrderItems(
  items: POItemDraft[],
  products: Product[],
  inputs: NodeListOf<HTMLInputElement> | undefined,
): { validItems: POItemDraft[] } | { error: string } {
  // New PO has one number input per row, in line order.
  const unfinished = (index: number) => inputs?.[index]?.validity.badInput || inputs?.[index]?.validity.customError;
  const startedItems = items.filter((item, index) =>
    item.product_id || item.quantity_ordered || item.unit_cost.trim() || item.unit_size.trim() || unfinished(index),
  );
  for (const item of startedItems) {
    const index = items.indexOf(item);
    const product = products.find((candidate) => candidate.id === item.product_id);
    const line = product?.product_name ? `"${product.product_name}"` : `line ${index + 1}`;
    if (unfinished(index)) {
      const action = items.length > 1 ? ' or remove the line' : '';
      return { error: `Finish the quantity for ${line}${action}.` };
    }
    if (!item.product_id) {
      return { error: `Choose a product for ${line}.` };
    }
    const quantity = Number(item.quantity_ordered);
    if (!Number.isFinite(quantity) || quantity <= 0) {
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
