import type { Product } from '../types';
import { chemUnitSizes, priceTextInLineUnit, productStockUnit } from './chemCalculator';
import { getStatedTierPriceCents } from './quoteCalc';

export type PricingTier = 1 | 2 | 3;

export function pricingTierOf(value: unknown): PricingTier | null {
  return value === 1 || value === 2 || value === 3 ? value : null;
}

/** The catalog price for a line counted in `unit`: only in the stock unit's own measure, whatever name it goes by ("oz" and "Dry oz" on a dry product). */
export function catalogPriceText(product: Product | undefined, unit: string, tier: PricingTier | null): string {
  if (!product || tier == null) return '';
  const cents = getStatedTierPriceCents(product, tier);
  const stockUnit = productStockUnit(product);
  const sizes = chemUnitSizes(unit, stockUnit, product.product_form);
  return cents != null && sizes && sizes.from === sizes.to ? cents.toString() : priceTextInLineUnit(stockUnit, unit, cents);
}

interface PricedLine {
  product_id: string;
  product_name: string;
  unit: string;
  price_per_unit_cents: string;
  /** Text in the price box that is not a dollar amount. It is the person's to fix, so no price replaces it. */
  price_unreadable?: string;
  /** The screen itself filled this price from the catalog. Equal numbers prove nothing about where one came from. */
  price_from_catalog?: true;
  customer_supplied: boolean;
}

export interface Repriced<T> { rows: T[]; changed: string[]; cleared: string[]; kept: string[] }

/**
 * A job's lines when its customer changes. Only a price the screen filled from the catalog moves to the new
 * customer's tier (blank when that tier is unknown, so the save asks for one), and a blank price fills.
 * A price that was typed, came with a recipe or quote, or was saved before is never replaced: `kept` names it
 * so it gets checked, unless it already is the new customer's catalog price.
 */
export function repriceForCustomer<T extends PricedLine>(
  rows: T[],
  productFor: (id: string) => Product | undefined,
  to: PricingTier | null,
): Repriced<T> {
  const changed: string[] = [];
  const cleared: string[] = [];
  const kept: string[] = [];
  const next = rows.map((row) => {
    const price = row.price_per_unit_cents.trim();
    const name = row.product_name || 'A chemical line';
    if (row.price_unreadable !== undefined) {
      kept.push(name);
      return row;
    }
    if (!row.product_id || (row.customer_supplied && (price === '' || Number(price) === 0))) return row;
    const newPrice = catalogPriceText(productFor(row.product_id), row.unit, to);
    if (price !== '' && !row.price_from_catalog) {
      if (newPrice === '' || Number(newPrice) !== Number(price)) kept.push(name);
      return row;
    }
    if (newPrice === price) return row;
    (newPrice === '' ? cleared : changed).push(name);
    return { ...row, price_per_unit_cents: newPrice, price_from_catalog: newPrice === '' ? undefined : true as const };
  });
  return { rows: next, changed, cleared, kept };
}

/** What to tell the user after a customer change, or null when no price needs a look. */
export function repriceMessage({ changed, cleared, kept }: Omit<Repriced<unknown>, 'rows'>): string | null {
  const parts = [
    changed.length > 0 ? `Now at this customer's price: ${changed.join(', ')}.` : '',
    cleared.length > 0 ? `No catalog price for this customer: ${cleared.join(', ')}. Enter one.` : '',
    kept.length > 0 ? `Price not changed: ${kept.join(', ')}. Check it is right for this customer.` : '',
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : null;
}
