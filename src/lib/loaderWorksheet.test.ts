import { describe, it, expect } from 'vitest';
import { previewAmountText } from './loaderWeights';
import {
  computeLoaderWorksheet,
  isOverOnePercent,
  loaderProductTotals,
  isGallonCapacityUnit,
  MAX_LOADS,
  type LoaderWorksheetInput,
} from './loaderWorksheet';

/** Sum a product's amount across every load (the loader-facing invariant). */
function sumProductAcrossLoads(ws: ReturnType<typeof computeLoaderWorksheet>, name: string): number {
  return Math.round(
    ws.loads.reduce((s, load) => {
      const lp = load.products.find((p) => p.product_name === name);
      return s + (lp ? lp.amount : 0);
    }, 0) * 10000,
  ) / 10000;
}

describe('computeLoaderWorksheet — guard states (Invalid until valid inputs)', () => {
  const products = [{ product_name: 'Roundup', total_quantity: 100, unit: 'gal' }];

  it('is invalid (no crash, no number) when carrier rate is missing', () => {
    const ws = computeLoaderWorksheet({ total_acres: 100, carrier_rate_gpa: null, tank_capacity: 500, products });
    expect(ws.valid).toBe(false);
    expect(ws.loads_count).toBe(0);
    expect(ws.loads).toHaveLength(0);
    expect(ws.invalid_reason).toMatch(/carrier rate/i);
  });

  it('is invalid when carrier rate is zero', () => {
    const ws = computeLoaderWorksheet({ total_acres: 100, carrier_rate_gpa: 0, tank_capacity: 500, products });
    expect(ws.valid).toBe(false);
    expect(ws.loads_count).toBe(0);
  });

  it('is invalid when tank capacity is missing', () => {
    const ws = computeLoaderWorksheet({ total_acres: 100, carrier_rate_gpa: 15, tank_capacity: null, products });
    expect(ws.valid).toBe(false);
    expect(ws.invalid_reason).toMatch(/capacity/i);
  });

  it('is invalid when tank capacity is zero (never divides by zero)', () => {
    const ws = computeLoaderWorksheet({ total_acres: 100, carrier_rate_gpa: 15, tank_capacity: 0, products });
    expect(ws.valid).toBe(false);
    expect(ws.loads_count).toBe(0);
    expect(Number.isNaN(ws.loads_count)).toBe(false);
  });

  it('is invalid when there are no acres', () => {
    const ws = computeLoaderWorksheet({ total_acres: 0, carrier_rate_gpa: 15, tank_capacity: 500, products });
    expect(ws.valid).toBe(false);
    expect(ws.invalid_reason).toMatch(/acres/i);
  });

  it('caps an unrealistic loads count (tiny capacity) instead of allocating thousands of columns', () => {
    // 1500 gal spray / 0.1 gal tank = 15,000 loads — must be rejected, not built.
    const ws = computeLoaderWorksheet({ total_acres: 100, carrier_rate_gpa: 15, tank_capacity: 0.1, products });
    expect(ws.valid).toBe(false);
    expect(ws.loads).toHaveLength(0);
    expect(ws.invalid_reason).toMatch(/loads/i);
  });

  it('stays valid right at the MAX_LOADS ceiling', () => {
    // capacity sized so loads == MAX_LOADS exactly (sprayVolume = MAX_LOADS × 1 gal).
    const ws = computeLoaderWorksheet({ total_acres: MAX_LOADS, carrier_rate_gpa: 1, tank_capacity: 1, products });
    expect(ws.loads_count).toBe(MAX_LOADS);
    expect(ws.valid).toBe(true);
  });
});

describe('computeLoaderWorksheet — loads count + partial last load', () => {
  it('computes a full + partial last load (1500 gal / 500 tank = 3 loads, even)', () => {
    // 100 ac × 15 gpa = 1500 gal; 1500 / 500 = exactly 3 full loads, no partial.
    const ws = computeLoaderWorksheet({
      total_acres: 100,
      carrier_rate_gpa: 15,
      tank_capacity: 500,
      products: [{ product_name: 'Roundup', total_quantity: 120, unit: 'gal' }],
    });
    expect(ws.valid).toBe(true);
    expect(ws.spray_volume).toBe(1500);
    expect(ws.loads_count).toBe(3);
    expect(ws.partial_load_volume).toBe(0); // divides evenly => no partial
    expect(ws.loads.every((l) => l.volume === 500)).toBe(true);
    expect(ws.loads.some((l) => l.is_partial)).toBe(false);
  });

  it('flags a PARTIAL last load when the volume does not divide evenly', () => {
    // 100 ac × 16 gpa = 1600 gal; 1600 / 500 = 4 loads (3 full @500 + 1 partial @100).
    const ws = computeLoaderWorksheet({
      total_acres: 100,
      carrier_rate_gpa: 16,
      tank_capacity: 500,
      products: [{ product_name: 'Roundup', total_quantity: 160, unit: 'gal' }],
    });
    expect(ws.spray_volume).toBe(1600);
    expect(ws.loads_count).toBe(4);
    expect(ws.partial_load_volume).toBe(100);
    // First 3 loads are full (500), last is partial (100).
    expect(ws.loads.slice(0, 3).every((l) => l.volume === 500 && !l.is_partial)).toBe(true);
    const last = ws.loads[3];
    expect(last.volume).toBe(100);
    expect(last.is_partial).toBe(true);
  });

  it('handles a SINGLE load when the whole job fits one tank', () => {
    // 20 ac × 15 gpa = 300 gal < 500 tank => 1 load, partial (300 < 500).
    const ws = computeLoaderWorksheet({
      total_acres: 20,
      carrier_rate_gpa: 15,
      tank_capacity: 500,
      products: [{ product_name: 'Roundup', total_quantity: 40, unit: 'gal' }],
    });
    expect(ws.loads_count).toBe(1);
    expect(ws.spray_volume).toBe(300);
    expect(ws.partial_load_volume).toBe(300);
    expect(ws.loads).toHaveLength(1);
    // The single load holds the WHOLE product total.
    expect(ws.loads[0].products[0].amount).toBe(40);
  });

  it('treats an exactly-one-tank job as a single FULL (non-partial) load', () => {
    // 500 gal spray, 500 tank => exactly 1 full load.
    const ws = computeLoaderWorksheet({
      total_acres: 50,
      carrier_rate_gpa: 10,
      tank_capacity: 500,
      products: [{ product_name: 'Roundup', total_quantity: 50, unit: 'gal' }],
    });
    expect(ws.loads_count).toBe(1);
    expect(ws.partial_load_volume).toBe(0);
    expect(ws.loads[0].is_partial).toBe(false);
    expect(ws.loads[0].volume).toBe(500);
  });
});

describe('computeLoaderWorksheet — per-load split sums EXACTLY to the product total', () => {
  it('sum of per-load amounts === product total (even division)', () => {
    const ws = computeLoaderWorksheet({
      total_acres: 100,
      carrier_rate_gpa: 15,
      tank_capacity: 500,
      products: [{ product_name: 'Roundup', total_quantity: 120, unit: 'gal' }],
    });
    // 3 even loads => 40 each.
    ws.loads.forEach((l) => expect(l.products[0].amount).toBe(40));
    expect(sumProductAcrossLoads(ws, 'Roundup')).toBe(120);
  });

  it('sum of per-load amounts === product total WITH a partial last load (residual)', () => {
    // 1600 gal / 500 = 4 loads (500,500,500,100). Product total 160 gal of Roundup.
    // Full loads: 160 × 500/1600 = 50 each (×3 = 150); last load residual = 10.
    const ws = computeLoaderWorksheet({
      total_acres: 100,
      carrier_rate_gpa: 16,
      tank_capacity: 500,
      products: [{ product_name: 'Roundup', total_quantity: 160, unit: 'gal' }],
    });
    expect(ws.loads[0].products[0].amount).toBe(50);
    expect(ws.loads[1].products[0].amount).toBe(50);
    expect(ws.loads[2].products[0].amount).toBe(50);
    expect(ws.loads[3].products[0].amount).toBe(10); // partial-load residual
    expect(sumProductAcrossLoads(ws, 'Roundup')).toBe(160);
  });

  it('handles an ODD total with a residual that does not divide cleanly', () => {
    // 1500 gal / 700 tank = 3 loads (700,700,100). Product total = 100 units.
    // Loads: 100×700/1500 = 46.6667 (×2 = 93.3334); last = 100 − 93.3334 = 6.6666.
    const ws = computeLoaderWorksheet({
      total_acres: 100,
      carrier_rate_gpa: 15,
      tank_capacity: 700,
      products: [{ product_name: 'Atrazine', total_quantity: 100, unit: 'lb' }],
    });
    expect(ws.loads_count).toBe(3);
    expect(ws.loads[2].is_partial).toBe(true);
    // Critical invariant: the column sums to EXACTLY the product total (no drift).
    expect(sumProductAcrossLoads(ws, 'Atrazine')).toBe(100);
  });

  it('splits MULTIPLE products independently, each summing to its own total', () => {
    const input: LoaderWorksheetInput = {
      total_acres: 100,
      carrier_rate_gpa: 16,
      tank_capacity: 500,
      products: [
        { product_name: 'Roundup', total_quantity: 160, unit: 'gal' },
        { product_name: 'AMS', total_quantity: 320, unit: 'lb' },
        { product_name: 'Surfactant', total_quantity: 16, unit: 'oz' },
      ],
    };
    const ws = computeLoaderWorksheet(input);
    expect(ws.loads_count).toBe(4);
    expect(sumProductAcrossLoads(ws, 'Roundup')).toBe(160);
    expect(sumProductAcrossLoads(ws, 'AMS')).toBe(320);
    expect(sumProductAcrossLoads(ws, 'Surfactant')).toBe(16);
    // Each load lists every product.
    ws.loads.forEach((l) => expect(l.products).toHaveLength(3));
  });

  it('keeps DUPLICATE product lines index-aligned and independently split', () => {
    // Two lines of the SAME product name but different totals — load.products must
    // stay 1:1 with input.products by INDEX (a name lookup would collapse them).
    const ws = computeLoaderWorksheet({
      total_acres: 100,
      carrier_rate_gpa: 15, // 1500 gal / 500 = 3 even loads
      tank_capacity: 500,
      products: [
        { product_name: 'Roundup', total_quantity: 120, unit: 'gal' }, // index 0 => 40/40/40
        { product_name: 'Roundup', total_quantity: 60, unit: 'oz' },  // index 1 => 20/20/20
      ],
    });
    // Every load carries BOTH lines, in order.
    ws.loads.forEach((l) => {
      expect(l.products).toHaveLength(2);
      expect(l.products[0].amount).toBe(40);
      expect(l.products[1].amount).toBe(20);
    });
    // Each line sums to its OWN total via index, not a name collapse.
    const line0 = ws.loads.reduce((s, l) => s + l.products[0].amount, 0);
    const line1 = ws.loads.reduce((s, l) => s + l.products[1].amount, 0);
    expect(line0).toBe(120);
    expect(line1).toBe(60);
  });

  it('never OVER- or UNDER-applies on a many-loads + tiny-total rounding edge', () => {
    // Many valid loads + a very small product total: the rounded full-load shares
    // must NOT sum above the saved total (would tell the loader to over-apply) and
    // must NOT go negative. The running cap keeps the column sum exactly == total.
    const cases = [
      { total: 0.011, cap: 1.05 }, // Codex's example
      { total: 0.0198, cap: 1.0 },
      { total: 0.0001, cap: 1.2 },
    ];
    for (const { total, cap } of cases) {
      const ws = computeLoaderWorksheet({
        total_acres: 200,
        carrier_rate_gpa: 1, // 200 gal spray
        tank_capacity: cap,
        products: [{ product_name: 'Micro', total_quantity: total, unit: 'oz' }],
      });
      if (!ws.valid) { expect(ws.loads).toHaveLength(0); continue; }
      ws.loads.forEach((l) => l.products.forEach((pp) => expect(pp.amount).toBeGreaterThanOrEqual(0)));
      expect(sumProductAcrossLoads(ws, 'Micro')).toBeLessThanOrEqual(total);
      // And it should still account for (essentially) the whole total — within a
      // single 4dp rounding step.
      expect(sumProductAcrossLoads(ws, 'Micro')).toBeGreaterThanOrEqual(total - 0.0001);
    }
  });

  it('handles a zero-total product without polluting the split', () => {
    const ws = computeLoaderWorksheet({
      total_acres: 100,
      carrier_rate_gpa: 15,
      tank_capacity: 500,
      products: [
        { product_name: 'Roundup', total_quantity: 120, unit: 'gal' },
        { product_name: 'Blank', total_quantity: null, unit: null },
      ],
    });
    expect(sumProductAcrossLoads(ws, 'Roundup')).toBe(120);
    expect(sumProductAcrossLoads(ws, 'Blank')).toBe(0);
  });
});

describe('computeLoaderWorksheet — load balance modes + per-load acres overrides', () => {
  it('matches the ChemMan full-loads/remainder reference case', () => {
    const ws = computeLoaderWorksheet({
      total_acres: 344.67,
      carrier_rate_gpa: 15,
      tank_capacity: 2000,
      mode: 'full_loads_remainder',
      products: [{ product_name: 'AMS', total_quantity: 689.34, unit: 'lb' }],
    });

    expect(ws.valid).toBe(true);
    expect(ws.loads_count).toBe(3);
    expect(ws.loads.map((load) => Math.round((load.volume / 15) * 100) / 100)).toEqual([133.33, 133.33, 78]);
    expect(ws.loads[2].is_partial).toBe(true);
    expect(sumProductAcrossLoads(ws, 'AMS')).toBe(689.34);
    // Last load takes the exact 4dp residual after the two full loads.
    expect(ws.loads[2].products[0].amount).toBe(156.0066);
  });

  it('recomputes load volumes and product amounts from a per-load acres override', () => {
    const ws = computeLoaderWorksheet({
      total_acres: 100,
      carrier_rate_gpa: 15,
      tank_capacity: 500,
      products: [{ product_name: 'Roundup', total_quantity: 120, unit: 'gal' }],
      perLoadAcresOverride: [33.3, 33.3, 33.4],
    });

    expect(ws.valid).toBe(true);
    expect(ws.loads.map((load) => load.volume)).toEqual([499.5, 499.5, 501]);
    expect(ws.loads.map((load) => load.products[0].amount)).toEqual([39.96, 39.96, 40.08]);
    expect(sumProductAcrossLoads(ws, 'Roundup')).toBe(120);
  });

  it('rejects a manual load that exceeds the tank capacity', () => {
    const ws = computeLoaderWorksheet({
      total_acres: 100,
      carrier_rate_gpa: 15,
      tank_capacity: 500,
      products: [],
      perLoadAcresOverride: [20, 30, 50],
    });

    expect(ws.valid).toBe(false);
    expect(ws.invalid_reason).toBe('Load 3 needs 750 gal — tank holds 500 gal.');
  });

  it('rejects a per-load acres override whose length or total does not match the plan', () => {
    const wrongLength = computeLoaderWorksheet({
      total_acres: 100,
      carrier_rate_gpa: 15,
      tank_capacity: 500,
      products: [],
      perLoadAcresOverride: [50, 50],
    });
    expect(wrongLength.valid).toBe(false);
    expect(wrongLength.invalid_reason).toMatch(/all 3 loads/i);

    const wrongTotal = computeLoaderWorksheet({
      total_acres: 100,
      carrier_rate_gpa: 15,
      tank_capacity: 500,
      products: [],
      perLoadAcresOverride: [20, 30, 40],
    });
    expect(wrongTotal.valid).toBe(false);
    expect(wrongTotal.invalid_reason).toMatch(/must total/i);
  });

  it('keeps explicit proportional mode identical to the default regression output', () => {
    const input: LoaderWorksheetInput = {
      total_acres: 100,
      carrier_rate_gpa: 16,
      tank_capacity: 500,
      products: [{ product_name: 'Roundup', total_quantity: 160, unit: 'gal' }],
    };

    expect(computeLoaderWorksheet({ ...input, mode: 'proportional' })).toEqual(computeLoaderWorksheet(input));
  });
});

describe('isGallonCapacityUnit', () => {
  it('treats gallon units (and blank/default) as gallons', () => {
    for (const u of ['gal', 'Gallon', 'GALLONS', 'gl', '', null, undefined, '  gal  ']) {
      expect(isGallonCapacityUnit(u)).toBe(true);
    }
  });
  it('rejects dry/weight units (lbs/tons/etc.) — capacity can not seed gallon loads', () => {
    for (const u of ['lb', 'lbs', 'pounds', 'ton', 'tons', 'kg', 'liter']) {
      expect(isGallonCapacityUnit(u)).toBe(false);
    }
  });
});

describe('loaderProductTotals', () => {
  it('returns each product total = its job quantity', () => {
    const ws = computeLoaderWorksheet({
      total_acres: 100,
      carrier_rate_gpa: 16,
      tank_capacity: 500,
      products: [
        { product_name: 'Roundup', total_quantity: 160, unit: 'gal' },
        { product_name: 'AMS', total_quantity: 320, unit: 'lb' },
      ],
    });
    const totals = loaderProductTotals(ws);
    expect(totals.find((t) => t.product_name === 'Roundup')?.total).toBe(160);
    expect(totals.find((t) => t.product_name === 'AMS')?.total).toBe(320);
  });

  it('is empty for an invalid worksheet', () => {
    const ws = computeLoaderWorksheet({ total_acres: 0, carrier_rate_gpa: 15, tank_capacity: 500, products: [] });
    expect(loaderProductTotals(ws)).toHaveLength(0);
  });
});

describe('small amounts totalled in gallons', () => {
  const amounts = (total: number, over: object = {}) => computeLoaderWorksheet({
    total_acres: 101, carrier_rate_gpa: 10, tank_capacity: 500, products: [{ product_name: 'Trace', total_quantity: total, unit: 'gal' }], ...over,
  }).loads.map((load) => load.products[0].amount);

  it('STOCK: with many small loads the leftover is spread, so no load is refused', () => {
    // 4 fl oz/ac on 200 ac is 6.25 Gal over 40 tanks of 10 gal: 0.15625 each. One load must not take all of it.
    const plan = computeLoaderWorksheet({ total_acres: 200, carrier_rate_gpa: 2, tank_capacity: 10,
      products: [{ product_name: 'P', total_quantity: 6.25, unit: 'gal' }] });
    const amounts = plan.loads.map((load) => load.products[0].amount);
    expect(amounts).toHaveLength(40);
    expect(new Set(amounts)).toEqual(new Set([0.1562, 0.1563]));
    expect(Math.round(amounts.reduce((sum, amount) => sum + amount, 0) * 10000)).toBe(62500);
    expect(previewAmountText(plan, 0, plan.loads[0])).toBe('0.1562');
    // Rounding up used the total early here, so the load before the last was short too.
    const long = computeLoaderWorksheet({ total_acres: 230.4589, carrier_rate_gpa: 20, tank_capacity: 100,
      products: [{ product_name: 'P', total_quantity: 0.4501, unit: 'gal' }] });
    expect(long.loads).toHaveLength(47);
    expect(previewAmountText(long, 0, long.loads[0])).toMatch(/^0\.009/);
    expect(Math.round(long.loads.reduce((sum, load) => sum + load.products[0].amount, 0) * 10000)).toBe(4501);
  });

  it('STOCK: a small last load gets its own share, and the largest load takes what rounding left over', () => {
    // 1 fl oz/ac: 0.7891 gal over 500, 500 and 10 gal of spray. The leftover (0.0079) would be 1.1% too much.
    expect(amounts(0.7891)).toEqual([0.3907, 0.3906, 0.0078]);
  });

  it('works the same on acres typed per load', () => {
    expect(amounts(0.7891, { perLoadAcresOverride: [50, 50, 1] })).toEqual([0.3907, 0.3906, 0.0078]);
  });

  it('STOCK: puts what is left where it moves a load least, so a printable split is not refused', () => {
    // On the largest load the extra 0.0001 would be 2.8% off; on the second it is under 1%.
    const plan = computeLoaderWorksheet({ total_acres: 20.3, carrier_rate_gpa: 10, tank_capacity: 52, perLoadAcresOverride: [5.155, 5.149, 5.049, 4.947],
      products: [{ product_name: 'Tiny', total_quantity: 0.0203, unit: 'Gal' }] });
    expect(plan.loads.map((load) => load.products[0].amount)).toEqual([0.0052, 0.0052, 0.005, 0.0049]);
    expect(plan.loads.map((load) => previewAmountText(plan, 0, load))).toEqual(['0.0052', '0.0052', '0.005', '0.0049']);
  });
  it('STOCK: an earlier load cut short is evened out too, also when the last load has no acres', () => {
    // Four loads of 0.00505 round up to 0.0051, so the fourth was left 0.0049. Two at 0.0050 and two at 0.0051 fit.
    const plan = computeLoaderWorksheet({ total_acres: 40.1, carrier_rate_gpa: 1, tank_capacity: 10.025, perLoadAcresOverride: [10.025, 10.025, 10.025, 10.025],
      products: [{ product_name: 'Tiny', total_quantity: 0.0202, unit: 'Gal' }] });
    const uneven = computeLoaderWorksheet({ total_acres: 40.1, carrier_rate_gpa: 1, tank_capacity: 10, perLoadAcresOverride: [10.025, 10.025, 10.025, 10.025, 0],
      products: [{ product_name: 'Tiny', total_quantity: 0.0202, unit: 'Gal' }] });
    for (const split of [plan, uneven]) {
      const given = split.loads.slice(0, 4).map((load) => load.products[0].amount);
      expect([...given].sort()).toEqual([0.005, 0.005, 0.0051, 0.0051]);
      expect(previewAmountText(split, 0, split.loads[0])).toMatch(/^0\.005/);
    }
    expect(uneven.loads[4].products[0].amount).toBe(0);
  });
  it('STOCK: refuses a tiny total only when no split of it keeps every load within 1%', () => {
    // Two full loads and a partial one, for every size of the last load.
    const splits = (total: number, exact: number[]) => {
      const parts = Math.round(total * 10000);
      const fits = (count: number, load: number) => !isOverOnePercent(count / 10000, exact[load]);
      const nearby = (load: number) => {
        const middle = Math.round(exact[load] * 10000);
        return [-3, -2, -1, 0, 1, 2, 3].map((step) => middle + step).filter((count) => count >= 0 && fits(count, load));
      };
      return nearby(0).some((first) => nearby(1).some((second) => fits(parts - first - second, 2)));
    };
    for (const total of [0.0725, 0.0157, 0.0303]) {
      let printed = 0;
      for (let lastAcres = 0.5; lastAcres < 100; lastAcres += 0.5) {
        const plan = computeLoaderWorksheet({ total_acres: 200 + lastAcres, carrier_rate_gpa: 10, tank_capacity: 1000,
          products: [{ product_name: 'Tiny', total_quantity: total, unit: 'Gal' }] });
        const exact = plan.loads.map((load) => total * (load.volume / plan.spray_volume));
        const refused = previewAmountText(plan, 0, plan.loads[0]) === 'Too small per load';
        expect({ total, lastAcres, refused }).toEqual({ total, lastAcres, refused: !splits(total, exact) });
        if (!refused) printed += 1;
      }
      expect(printed).toBeGreaterThan(50);
    }
  });
  it('leaves an ordinary split alone', () => {
    expect(amounts(101)).toEqual([50, 50, 1]);
  });
});
