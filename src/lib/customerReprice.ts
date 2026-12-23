import type { Product } from '../types';
import { priceTextInLineUnit, productStockUnit } from './chemCalculator';
import { getStatedTierPriceCents } from './quoteCalc';

export type PricingTier = 1 | 2 | 3;

export function pricingTierOf(value: unknown): PricingTier | null {
  return value === 1 || value === 2 || value === 3 ? value : null;
}

interface PricedLine {
  product_id: string;
  product_name: string;
  unit: string;
  price_per_unit_cents: string;
  customer_supplied: boolean;
}

/**
 * A job's lines when its customer changes. A price that is the last customer's catalog price becomes the
 * new customer's (blank when the new tier is unknown, so the save asks for one), and a blank price fills.
 * Any other price was typed or came from a recipe or quote: it stays, and `kept` names it so it gets checked.
 */
export function repriceForCustomer<T extends PricedLine>(
  rows: T[],
  productFor: (id: string) => Product | undefined,
  from: PricingTier | null,
  to: PricingTier | null,
): { rows: T[]; changed: string[]; kept: string[] } {
  const changed: string[] = [];
  const kept: string[] = [];
  const next = rows.map((row) => {
    const price = row.price_per_unit_cents.trim();
    if (!row.product_id || (row.customer_supplied && (price === '' || Number(price) === 0))) return row;
    const product = productFor(row.product_id);
    const priceAt = (tier: PricingTier | null) => product && tier != null
      ? priceTextInLineUnit(productStockUnit(product), row.unit, getStatedTierPriceCents(product, tier)) : '';
    const oldPrice = priceAt(from);
    const newPrice = priceAt(to);
    const isOldCatalogPrice = oldPrice !== '' && Number(oldPrice) === Number(price);
    if (price !== '' && !isOldCatalogPrice) {
      if (newPrice === '' || Number(newPrice) !== Number(price)) kept.push(row.product_name || 'A chemical line');
      return row;
    }
    if (newPrice === price) return row;
    changed.push(row.product_name || 'A chemical line');
    return { ...row, price_per_unit_cents: newPrice };
  });
  return { rows: next, changed, kept };
}

/** What to tell the user after a customer change, or null when no price needs a look. */
export function repriceMessage({ changed, kept }: { changed: string[]; kept: string[] }): string | null {
  const parts = [
    changed.length > 0 ? `Now at this customer's price: ${changed.join(', ')}.` : '',
    kept.length > 0 ? `Price not changed: ${kept.join(', ')}. Check it is right for this customer.` : '',
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : null;
}
