import type { Product } from '../types';
import { getQuoteTierPrice, type CalcItem } from './quoteCalc';
import { preferredQuoteNotes } from './quoteNotes';

type ProductLineInput = { actual_rate: number | null };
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
    actual_rate: product.rate_per_acre ?? item.actual_rate ?? null,
    rate_unit: product.product_form === 'seed' || product.product_form === 'each'
      ? product.inventory_unit : product.rate_unit || null,
    unit_size: product.inventory_unit || product.unit_size || null,
    price_unit: product.inventory_unit || null,
  };
}
