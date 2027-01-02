import type { InventoryPositionRow } from '../types';

export interface ProductInventoryPosition {
  available: number;
  prebooked: number;
  onOrder: number;
}

export function inventoryPositionByProduct(
  rows: InventoryPositionRow[],
  options?: { location?: string },
): Record<string, ProductInventoryPosition> {
  const map: Record<string, ProductInventoryPosition> = {};

  for (const row of rows) {
    const current = map[row.product_id] ?? { available: 0, prebooked: 0, onOrder: 0 };
    if (!options?.location || row.location === options.location) {
      current.available += Number(row.quantity_available);
      current.prebooked += Number(row.quantity_prebooked);
    }
    current.onOrder = Math.max(current.onOrder, Number(row.quantity_on_order));
    map[row.product_id] = current;
  }

  return map;
}

/** The two figures New Order shows for a product; no stock row reads 0. Net = on order + on floor - promised to orders. */
export interface ProductStock { onFloor: number; net: number }

export function stockFigures(position: ProductInventoryPosition | undefined): ProductStock {
  if (!position) return { onFloor: 0, net: 0 };
  // Whole hundredths, so float sums cannot leave a crumb; + 0 turns -0 into 0.
  const net = Math.round((position.onOrder + position.available - position.prebooked) * 100) / 100 + 0;
  return { onFloor: position.available, net };
}

export const netColor = (net: number) => (net > 0 ? 'text-emerald-700' : net < 0 ? 'text-red-600' : 'text-secondary');
