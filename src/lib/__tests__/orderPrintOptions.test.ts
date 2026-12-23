import { describe, it, expect, vi } from 'vitest';

const db = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../db', () => ({ supabase: { from: db.from } }));

import {
  PRINT_MANUFACTURER_SETTING_KEY,
  DEFAULT_PRINT_MANUFACTURER,
  parsePrintManufacturer,
  serializePrintManufacturer,
  loadManufacturerByProduct,
  loadPrintManufacturer,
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

  it('tells a failed settings read apart from a missing row; both print with the column', async () => {
    const single = (result: unknown) => {
      const c = { select: () => c, eq: () => c, maybeSingle: () => Promise.resolve(result) };
      return c;
    };
    db.from.mockReturnValue(single({ data: null, error: null }));
    expect(await loadPrintManufacturer()).toEqual({ showManufacturer: true, readFailed: false });
    // Every active profile reads this key since 20270502200000, so a rep, driver, applicator or office user gets the
    // real 'false' here; only a missing row (none saved yet) falls back to ON.
    db.from.mockReturnValue(single({ data: { setting_value: 'false' }, error: null }));
    expect(await loadPrintManufacturer()).toEqual({ showManufacturer: false, readFailed: false });
    db.from.mockReturnValue(single({ data: null, error: { message: 'offline' } }));
    expect(await loadPrintManufacturer()).toEqual({ showManufacturer: true, readFailed: true });
    db.from.mockImplementation(() => { throw new Error('network'); });
    expect(await loadPrintManufacturer()).toEqual({ showManufacturer: true, readFailed: true });
    db.from.mockReset();
  });
});
