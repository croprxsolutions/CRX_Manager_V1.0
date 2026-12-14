import type { Product } from '../types';
import { getQuoteTierPrice, type CalcItem, type CalcMode } from './quoteCalc';
import { preferredQuoteNotes } from './quoteNotes';

type ProductLineInput = {
  actual_rate: number | null; rate_unit?: string | null; notes?: string | null; product_id?: string; calc_mode?: CalcMode; total_units_needed?: number | null;
  price_override?: number | null; price_unit?: string | null;
};
type RateFields = { actual_rate: number | null; rate_unit: string | null };
type ProductLineFields = Pick<CalcItem,
  'product_id' | 'notes' | 'price_per_unit' | 'current_cost' | 'suggested_rate' | 'actual_rate' | 'rate_unit' | 'unit_size'
> & { product: Product; price_override: number | null; price_unit: string | null };

/** What the rep typed on a line before its first product pick, kept over the catalog's (Sol, #3815).
 *  A typed price keeps its unit; a switch to another product keeps none of it. */
function typedBeforeFirstPick(item: ProductLineInput) {
  if (item.product_id) return { price: null, priceUnit: null, notes: null };
  const price = item.price_override ?? null;
  return { price, priceUnit: price != null ? item.price_unit || null : null, notes: item.notes || null };
}

/** Apply catalog fields to a first assignment or a different product before recalculating. */
export function assignQuoteProduct<T extends ProductLineInput>(
  item: T, product: Product, tier: number,
): Omit<T, keyof ProductLineFields> & ProductLineFields {
  const typed = typedBeforeFirstPick(item);
  return {
    ...item,
    product_id: product.id,
    product,
    notes: typed.notes ?? preferredQuoteNotes(product),
    price_per_unit: typed.price ?? getQuoteTierPrice(product, tier),
    price_override: typed.price,
    current_cost: product.current_cost || 0,
    suggested_rate: product.suggested_rate || null,
    actual_rate: product.rate_per_acre ?? (item.product_id ? null : item.actual_rate),
    rate_unit: product.product_form === 'seed' || product.product_form === 'each'
      ? product.inventory_unit : product.rate_unit || null,
    unit_size: product.inventory_unit || product.unit_size || null,
    price_unit: typed.priceUnit ?? (product.inventory_unit || null),
    // A typed quantity was counted in the old product's stock unit, so a replacement works its quantity
    // out from its own rate and the line's acres instead (Mason, 2026-12-12; #3563).
    ...(item.product_id && item.calc_mode === 'units_direct'
      ? { calc_mode: 'rate_acres' as const, total_units_needed: null } : {}),
  };
}

/** The note shown when a line switches to a different product, so the rep sees what happened to its rate
 *  and, when the old product had a typed quantity, that the quantity was cleared. */
export function rateSwitchNote(before: RateFields, after: RateFields, typedQuantity = false): string | undefined {
  const text = (r: RateFields) => `${r.actual_rate} ${r.rate_unit ?? ''}`.trim();
  if (after.actual_rate == null) return `${typedQuantity ? 'Typed quantity cleared. ' : ''}Enter a rate for this product`;
  if (typedQuantity) return `Typed quantity cleared. Quantity now uses ${text(after)} per acre`;
  if (before.actual_rate == null) return undefined;
  if (after.actual_rate === before.actual_rate && after.rate_unit === before.rate_unit) return undefined;
  return `Rate changed from ${text(before)} to ${text(after)}`;
}
