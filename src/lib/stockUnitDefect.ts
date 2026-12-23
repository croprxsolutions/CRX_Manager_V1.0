import type { ProductForm } from '../types';
import { centsTimesQuantity } from './money';
import { chemUnitSizes, exactRatioText, fieldAppPricedQuantity, gridDecimal, isPositive, zeroAmountDefect } from './chemCalculator';

/**
 * Why a line counted in `unit` could never be invoiced, or null. The invoice bills in the product's
 * stock unit and refuses a line it cannot convert to it. A product with no form still converts the
 * way the database does without one.
 */
export function stockUnitDefect(
  unit: string, product: { inventory_unit?: string | null } | undefined, form: ProductForm | null,
): string | null {
  if (!product || !unit.trim()) return null;
  const stock = product.inventory_unit?.trim();
  if (!stock) return "its product has no Inventory Unit, so it could not be invoiced. Set the product's Inventory Unit first";
  if (chemUnitSizes(unit, stock, form)) return null;
  if (form == null && fieldAppPricedQuantity(1, unit, stock, null) != null) return null;
  return `its Unit is ${unit}, which cannot be converted to ${stock}, the unit it is sold in, so it could not be invoiced. Set the Unit to ${stock}`;
}

/**
 * The invoice first turns the amount into the stock unit at 4 decimals and the price into whole cents per
 * stock unit (_job_transfer_line_price), then refuses a line that comes to no quantity or to $0.00, or that
 * this moves by more than 50 cents. Half an ounce at 1 cent an ounce is 1 cent here and nothing there, and
 * 100 Gal at $27.01 is $2,700.00 as 400 qt at $6.75. Say so while the line can still be fixed. The invoice also
 * limits how far this moves the booked cost. That takes a product costing over $10,000 per stock unit, and saying
 * so here would show a rep the cost, so only the invoice checks it.
 */
export function invoiceRoundingDefect(
  row: { unit?: string | null; quantity: string; price_per_unit_cents?: string },
  stockUnit: string | null | undefined,
  form?: ProductForm | null,
): string | null {
  const quantity = gridDecimal(row.quantity);
  const sizes = chemUnitSizes(row.unit, stockUnit, form);
  if (!sizes || sizes.from === sizes.to || !isPositive(quantity)) return null;
  const sold = exactRatioText(quantity, sizes.from, { coefficient: BigInt(sizes.to), scale: 0 }) ?? '';
  if (Number(sold) === 0) return `its quantity is under 0.0001 ${stockUnit}, too small for the invoice to record`;
  const price = Number(row.price_per_unit_cents);
  if (!Number.isSafeInteger(price) || price <= 0) return null;
  const from = BigInt(sizes.from);
  const soldPrice = (2n * BigInt(price) * BigInt(sizes.to) + from) / (2n * from);
  if (soldPrice === 0n || zeroAmountDefect(soldPrice.toString(), sold)) {
    return `the invoice bills it as ${sold} ${stockUnit}, which comes to $0.00, and it cannot bill that`;
  }
  // Against the exact amount, as the database compares it: rounded first, 50.01 cents would pass as 50.
  const billed = centsTimesQuantity(Number(soldPrice), sold);
  if (!Number.isSafeInteger(billed)) return null;
  const one = 10n ** BigInt(quantity.scale);
  const moved = BigInt(billed) * one - BigInt(price) * quantity.coefficient;
  return (moved < 0n ? -moved : moved) > 50n * one
    ? `the invoice bills it per ${stockUnit} in whole cents, which would change this line by more than $0.50. Set the Unit to ${stockUnit} and price it per ${stockUnit}`
    : null;
}
