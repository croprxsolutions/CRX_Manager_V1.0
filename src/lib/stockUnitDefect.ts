import type { ProductForm } from '../types';
import { centsTimesQuantity } from './money';
import { chemUnitSizes, exactRatioText, fieldAppPricedQuantity, gridDecimal, isPositive, zeroAmountDefect } from './chemCalculator';
import { normalizeRateUnit } from './labelGuardrails';

/** Whether the invoice can turn `unit` into the stock unit. It folds the spelling of the job's unit only, never the product's. */
function invoiceConverts(unit: string, stock: string, form: ProductForm | null): boolean {
  const folded = normalizeRateUnit(unit);
  const named = folded === 'oz' && /^(fl|fluid)/i.test(unit.trim()) ? 'fl oz' : folded ?? unit.trim();
  return named.toLowerCase() === stock.toLowerCase() || fieldAppPricedQuantity(1, named, stock, form) != null;
}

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
  if ((form == null || chemUnitSizes(unit, stock, form)) && invoiceConverts(unit, stock, form)) return null;
  if (unit.trim().toLowerCase() === stock.toLowerCase()) {
    return `the invoice cannot read its product's Inventory Unit, ${stock}. Set that on the product to one from the list first`;
  }
  return `its Unit is ${unit}, which cannot be converted to ${stock}, the unit it is sold in, so it could not be invoiced. Set the Unit to ${stock}`;
}

interface InvoiceLineText { unit?: string | null; quantity: string; price_per_unit_cents?: string }

/** The line as the invoice counts it: its amount in the stock unit at 4 decimals and its price there in whole cents, or null. */
function invoicedLine(row: InvoiceLineText, stockUnit: string | null | undefined, form?: ProductForm | null) {
  const quantity = gridDecimal(row.quantity);
  const sizes = chemUnitSizes(row.unit, stockUnit, form) ?? (form ? null : chemUnitSizes(row.unit, stockUnit, 'liquid')); // as the database reads a missing form
  if (!sizes || !isPositive(quantity)) return null;
  const sold = exactRatioText(quantity, sizes.from, { coefficient: BigInt(sizes.to), scale: 0 }) ?? '';
  const price = Number(row.price_per_unit_cents);
  const from = BigInt(sizes.from);
  const soldPrice = Number.isSafeInteger(price) && price > 0 ? (2n * BigInt(price) * BigInt(sizes.to) + from) / (2n * from) : null;
  return { quantity, sizes, sold, price, soldPrice };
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
  row: InvoiceLineText,
  stockUnit: string | null | undefined,
  form?: ProductForm | null,
): string | null {
  const line = invoicedLine(row, stockUnit, form);
  if (!line) return null;
  const { quantity, sizes, sold, price, soldPrice } = line;
  // Already in the stock unit, only a line saved earlier with more decimals than the invoice keeps can round here.
  if (sizes.from === sizes.to && quantity.scale <= 4) return null;
  if (Number(sold) === 0) return `its quantity is under 0.0001 ${stockUnit}, too small for the invoice to record`;
  if (soldPrice == null) return null;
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

/** Each customer's billable acres: every field's acres times that customer's share of it. By customer id, as the invoice orders them. */
export function billedOwnerAcres(
  fields: readonly { field_id: string; acres_to_treat: string }[],
  shares: readonly { field_id: string; customer_id: string; split_pct: string }[],
): number[] {
  const acresOf = new Map(fields.map((field) => [field.field_id, Number(field.acres_to_treat)]));
  const owners = new Map<string, number>();
  for (const share of shares) {
    const billed = (acresOf.get(share.field_id) ?? 0) * Number(share.split_pct) / 100;
    if (share.customer_id && billed > 0) owners.set(share.customer_id, (owners.get(share.customer_id) ?? 0) + billed);
  }
  return [...owners].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, acres]) => acres);
}

/**
 * True when the invoice could not split this line between the job's owners. It gives each owner a share of the
 * amount in steps of 0.0001 by acres (largest remainder, _job_transfer_split_qty), then at least one cent, and
 * refuses the whole job when an owner would get no amount, even at $0, or no cent: $0.01 cannot be split between two.
 * Its 50 cent limit on each owner's share is left to the invoice; the line's own limit is checked above.
 */
export function ownersCannotSplit(
  row: InvoiceLineText & { customer_supplied?: boolean }, stockUnit: string | null | undefined,
  form: ProductForm | null, ownerAcres: readonly number[],
): boolean {
  if (row.customer_supplied || ownerAcres.length < 2) return false;
  const line = invoicedLine(row, stockUnit, form);
  if (!line || Number(line.sold) === 0) return false;
  const steps = Math.round(Number(line.sold) * 10000);
  const total = ownerAcres.reduce((sum, acres) => sum + acres, 0);
  const shares = ownerAcres.map((acres) => (steps * acres) / total);
  const whole = shares.map((share) => Math.floor(share + 1e-9));
  const left = steps - whole.reduce((sum, amount) => sum + amount, 0);
  const rest = shares.map((share, index) => Math.round((share - whole[index]) * 1e9)); // equal remainders tie, and the earlier owner wins
  const next = shares.map((_, index) => index).sort((a, b) => rest[b] - rest[a] || a - b).slice(0, Math.max(0, left));
  if (whole.some((amount, index) => amount === 0 && !next.includes(index))) return true;
  const billed = centsTimesQuantity(Number(line.soldPrice ?? 0n), line.sold);
  return billed > 0 && billed < ownerAcres.length;
}
