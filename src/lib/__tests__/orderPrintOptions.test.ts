import { describe, it, expect, vi } from 'vitest';

const db = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../db', () => ({ supabase: { from: db.from } }));

import {
  PRINT_MANUFACTURER_SETTING_KEY,
  DEFAULT_PRINT_MANUFACTURER,
  parsePrintManufacturer,
  serializePrintManufacturer,
  loadManufacturerByProduct,
} from '../orderPrintOptions';

describe('orderPrintOptions', () => {
  it('uses the app_settings key and defaults to ON', () => {
    expect(PRINT_MANUFACTURER_SETTING_KEY).toBe('print_manufacturer_on_orders');
    expect(DEFAULT_PRINT_MANUFACTURER).toBe(true);
  });

  it("only the exact string 'false' turns it off", () => {
    expect(parsePrintManufacturer('false')).toBe(false);
    expect(parsePrintManufacturer('true')).toBe(true);
    expect(parsePrintManufacturer(null)).toBe(true);
    expect(parsePrintManufacturer(undefined)).toBe(true);
    expect(parsePrintManufacturer('')).toBe(true);
    expect(parsePrintManufacturer('junk')).toBe(true);
    expect(parsePrintManufacturer('FALSE')).toBe(true);
  });

  it('serializes to the literal stored string', () => {
    expect(serializePrintManufacturer(true)).toBe('true');
    expect(serializePrintManufacturer(false)).toBe('false');
  });

  it('maps product ids to manufacturer names, skipping blanks, and throws on a failed read', async () => {
    const rows = [
      { id: 'p1', manufacturer: 'Albaugh' },
      { id: 'p2', manufacturer: null },
      { id: 'p3', manufacturer: '  ' },
    ];
    const chain = { select: () => chain, in: () => chain, order: () => chain, range: () => Promise.resolve({ data: rows, error: null, count: rows.length }) };
    db.from.mockReturnValue(chain);
    expect(await loadManufacturerByProduct(['p1', 'p2', 'p3'])).toEqual({ p1: 'Albaugh' });
    expect(db.from).toHaveBeenCalledWith('products');
    expect(await loadManufacturerByProduct([])).toEqual({});

    const bad = { select: () => bad, in: () => bad, order: () => bad, range: () => Promise.resolve({ data: null, error: { message: 'nope' }, count: null }) };
    db.from.mockReturnValue(bad);
    await expect(loadManufacturerByProduct(['p1'])).rejects.toThrow(/Manufacturers could not be loaded/);
  });
});
