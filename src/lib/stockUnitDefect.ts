import type { ProductForm } from '../types';
import { chemUnitSizes, fieldAppPricedQuantity } from './chemCalculator';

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
