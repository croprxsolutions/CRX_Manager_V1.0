/**
 * Order printing: whether the order summary and pick list PDFs carry a Manufacturer column (T1.5, Mason 20 Dec).
 *
 * Stored in app_settings under 'print_manufacturer_on_orders' as 'true' | 'false'. The shipped default is ON:
 * only the exact string 'false' turns it off, so a missing, blank or malformed row prints the column.
 * Invoices and quotes are not affected.
 */
import { supabase } from './db';
import { fetchAllRowsForIds } from './pagedRead';

export const PRINT_MANUFACTURER_SETTING_KEY = 'print_manufacturer_on_orders';

/** The shipped default: ON. */
export const DEFAULT_PRINT_MANUFACTURER = true;

export function parsePrintManufacturer(raw: string | null | undefined): boolean {
  return raw !== 'false';
}

export function serializePrintManufacturer(enabled: boolean): string {
  return enabled ? 'true' : 'false';
}

/** The Settings value for one-click and bulk prints. A failed read falls back to the default (ON). */
export async function loadPrintManufacturer(): Promise<boolean> {
  try {
    const { data } = await supabase
      .from('app_settings')
      .select('setting_value')
      .eq('setting_key', PRINT_MANUFACTURER_SETTING_KEY)
      .maybeSingle();
    return parsePrintManufacturer((data as { setting_value?: string } | null)?.setting_value);
  } catch {
    return DEFAULT_PRINT_MANUFACTURER;
  }
}

/** products.manufacturer by product id; blank names are left out so their cells print empty. */
export async function loadManufacturerByProduct(productIds: string[]): Promise<Record<string, string>> {
  if (productIds.length === 0) return {};
  const res = await fetchAllRowsForIds<{ id: string; manufacturer: string | null }, string>(productIds, (idChunk, from, to) => supabase
    .from('products').select('id, manufacturer', { count: 'exact' }).in('id', idChunk)
    .order('id').range(from, to));
  // A PDF with silently blank manufacturers would look complete, so a failed read stops the print.
  if (res.error) throw new Error(`Manufacturers could not be loaded: ${res.error.message}`);
  const map: Record<string, string> = {};
  for (const row of res.data ?? []) {
    const name = row.manufacturer?.trim();
    if (name) map[row.id] = name;
  }
  return map;
}
