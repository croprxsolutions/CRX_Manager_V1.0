import type { Product } from '../types';
import { getQuoteTierPrice, type CalcItem } from './quoteCalc';
import { preferredQuoteNotes } from './quoteNotes';

type ProductLineInput = { actual_rate: number | null; product_id?: string };
type RateFields = { actual_rate: number | null; rate_unit: string | null };
type ProductLineFields = Pick<CalcItem,
  'product_id' | 'notes' | 'price_per_unit' | 'current_cost' | 'suggested_rate' | 'actual_rate' | 'rate_unit' | 'unit_size'
> & { product: Product; price_override: null; price_unit: string | null };

/** The product fields set by the quote picker, before recalculating the line. */
export function assignQuoteProduct<T extends ProductLineInput>(
  item: T, product: Product, tier: number,
): Omit<T, keyof ProductLineFields> & ProductLineFields {
  return {
    ...item,
    product_id: product.id,
    product,
    notes: preferredQuoteNotes(product),
    price_per_unit: getQuoteTierPrice(product, tier),
    price_override: null,
    current_cost: product.current_cost || 0,
    suggested_rate: product.suggested_rate || null,
    // A different product never inherits the old typed rate: blank until the rep enters one (Mason, 2026-12-08).
    actual_rate: product.rate_per_acre ?? (item.product_id === product.id ? item.actual_rate : null),
    rate_unit: product.product_form === 'seed' || product.product_form === 'each'
      ? product.inventory_unit : product.rate_unit || null,
    unit_size: product.inventory_unit || product.unit_size || null,
    price_unit: product.inventory_unit || null,
  };
}

/** The note shown when a line switches to a different product, so the rep sees what happened to its rate. */
export function rateSwitchNote(before: RateFields, after: RateFields): string | undefined {
  if (before.actual_rate == null) return undefined;
  if (after.actual_rate == null) return 'Enter a rate for this product';
  if (after.actual_rate === before.actual_rate && after.rate_unit === before.rate_unit) return undefined;
  const text = (r: RateFields) => `${r.actual_rate} ${r.rate_unit ?? ''}`.trim();
  return `Rate changed from ${text(before)} to ${text(after)}`;
}
