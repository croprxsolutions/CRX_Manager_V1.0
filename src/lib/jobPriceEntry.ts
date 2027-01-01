import type { Product, ProductForm } from '../types';
import { chemUnitSizes, productStockUnit } from './chemCalculator';
import { MONEY_PRECISION_MESSAGE, readDollarEntry } from './parseCents';
import { getStatedTierPriceCents } from './quoteCalc';

/** The money on a job's chemical line. Whole-cent text is the only value that is totalled, saved or put in a recipe. */
export interface JobLineMoney {
  product_id: string;
  cost_per_unit_cents: string;
  price_per_unit_cents: string;
  customer_supplied: boolean;
  /** What is in the box while it cannot be read as dollars and cents. Its cents are blank meanwhile. Never saved. */
  cost_unreadable?: string;
  price_unreadable?: string;
}

export type JobMoneyKey = 'cost_per_unit_cents' | 'price_per_unit_cents';

export const isJobMoneyKey = (key: string): key is JobMoneyKey =>
  key === 'cost_per_unit_cents' || key === 'price_per_unit_cents';

/** Drops what could not be read, for a line whose unit or product changed. */
export const NO_UNREADABLE_MONEY = { cost_unreadable: undefined, price_unreadable: undefined } as const;

/** Typed dollars as whole-cent text: blank stays blank (missing, never $0), and null when it cannot be read as dollars and cents. */
export function centsTextFromDollars(typed: string): string | null {
  if (typed.trim() === '') return '';
  const { cents } = readDollarEntry(typed);
  return cents === null ? null : cents.toString();
}

/** Whole-cent text as dollars with two decimals ("2700" is "27.00"); anything else is blank. */
export function dollarsTextFromCents(centsText: string): string {
  const match = /^(-?)(\d+)$/.exec(centsText.trim());
  if (!match) return '';
  const digits = match[2].replace(/^0+(?=\d)/, '').padStart(3, '0');
  return `${match[1]}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/** What typing in a money box does to the line: whole cents, or no cents and the text kept until it is fixed. */
export function jobMoneyEdit(key: JobMoneyKey, typed: string): Partial<JobLineMoney> {
  const cents = centsTextFromDollars(typed);
  const unreadable = cents === null ? typed : undefined;
  return key === 'cost_per_unit_cents'
    ? { cost_per_unit_cents: cents ?? '', cost_unreadable: unreadable }
    : { price_per_unit_cents: cents ?? '', price_unreadable: unreadable };
}

/** Why a line with an unreadable amount cannot be saved or put in a recipe, as the end of "because …", or null. */
export function unreadableMoneyDefect(row: Pick<JobLineMoney, 'cost_unreadable' | 'price_unreadable'>): string | null {
  const side = row.price_unreadable !== undefined ? 'price' : row.cost_unreadable !== undefined ? 'cost' : null;
  // The caller ends the sentence.
  return side && `its ${side} cannot be read as dollars and cents. ${MONEY_PRECISION_MESSAGE.replace(/\.$/, '')}`;
}

/** Whether a job total cannot be stated: a line's amount is unreadable, or missing on a line that bills. */
export function jobTotalUnknown(rows: JobLineMoney[], key: JobMoneyKey): boolean {
  return rows.some((row) => {
    if (!row.product_id) return false;
    const unreadable = key === 'cost_per_unit_cents' ? row.cost_unreadable : row.price_unreadable;
    return unreadable !== undefined || (!row.customer_supplied && row[key].trim() === '');
  });
}

export interface OffCatalogPrice { side: 'above' | 'below'; catalogCents: number; stockUnit: string }

/**
 * A price 10 or more times above or below the product's catalog price, compared exactly per stock unit, which is
 * what a dollar amount typed as cents (or the other way round) looks like. Null when there is nothing to compare.
 */
export function offCatalogPrice(
  row: { unit: string; price_per_unit_cents: string; customer_supplied: boolean },
  product: Product | undefined,
  form: ProductForm | null,
  tier: 1 | 2 | 3,
): OffCatalogPrice | null {
  if (row.customer_supplied || !product || !/^\d+$/.test(row.price_per_unit_cents)) return null;
  const catalogCents = getStatedTierPriceCents(product, tier);
  const stockUnit = productStockUnit(product);
  const sizes = chemUnitSizes(row.unit, stockUnit, form);
  if (!catalogCents || catalogCents < 0 || !sizes) return null;
  const price = BigInt(row.price_per_unit_cents) * BigInt(sizes.to);
  const catalog = BigInt(catalogCents) * BigInt(sizes.from);
  if (price >= 10n * catalog) return { side: 'above', catalogCents, stockUnit };
  return 10n * price <= catalog ? { side: 'below', catalogCents, stockUnit } : null;
}
