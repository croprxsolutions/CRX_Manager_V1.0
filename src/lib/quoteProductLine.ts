import type { Product } from '../types';
import { getQuoteTierPrice, type CalcItem, type CalcMode } from './quoteCalc';
import { preferredQuoteNotes } from './quoteNotes';

type ProductLineInput = {
  actual_rate: number | null; product_id?: string; calc_mode?: CalcMode; total_units_needed?: number | null;
  notes?: string | null; rate_unit?: string | null;
};
type RateFields = { actual_rate: number | null; rate_unit: string | null };
type ProductLineFields = Pick<CalcItem,
  'product_id' | 'notes' | 'price_per_unit' | 'current_cost' | 'suggested_rate' | 'actual_rate' | 'rate_unit' | 'unit_size'
> & { product: Product; price_override: null; price_unit: string | null };

function catalogRateUnit(product: Product): string | null {
  return product.product_form === 'seed' || product.product_form === 'each'
    ? product.inventory_unit : product.rate_unit || null;
}

/** A first pick onto a line that already holds a typed rate in a unit other than the product's own:
 *  the rep chooses which rate to keep (#3889). */
export function typedRateUnitConflict(item: ProductLineInput, product: Product): { typed: string; catalog: string; unit: string } | null {
  const catalog = catalogRateUnit(product);
  const typedUnit = item.rate_unit?.trim();
  if (item.product_id || item.actual_rate == null || !typedUnit || !catalog) return null;
  if (typedUnit.toLowerCase() === catalog.toLowerCase()) return null;
  return {
    typed: `${item.actual_rate} ${typedUnit}`, unit: catalog,
    catalog: product.rate_per_acre != null ? `${product.rate_per_acre} ${catalog}` : `${catalog} (enter a rate)`,
  };
}

/** Apply catalog fields to a first assignment or a different product before recalculating.
 *  A first pick keeps a typed note and typed rate (template or copied lines, #3889) unless
 *  `useCatalogRate` says the rep chose the product's rate instead. */
export function assignQuoteProduct<T extends ProductLineInput>(
  item: T, product: Product, tier: number, useCatalogRate = false,
): Omit<T, keyof ProductLineFields> & ProductLineFields {
  const first = !item.product_id;
  const keepRate = first && !useCatalogRate && item.actual_rate != null;
  return {
    ...item,
    product_id: product.id,
    product,
    notes: first && item.notes?.trim() ? item.notes : preferredQuoteNotes(product),
    price_per_unit: getQuoteTierPrice(product, tier),
    price_override: null,
    current_cost: product.current_cost || 0,
    suggested_rate: product.suggested_rate || null,
    actual_rate: keepRate ? item.actual_rate : product.rate_per_acre ?? null,
    rate_unit: keepRate && item.rate_unit?.trim() ? item.rate_unit : catalogRateUnit(product),
    unit_size: product.inventory_unit || product.unit_size || null,
    price_unit: product.inventory_unit || null,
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
