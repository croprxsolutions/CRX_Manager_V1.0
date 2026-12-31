import { describe, it, expect } from 'vitest';
import {
  unitHasCharacterSaveJobRefuses,
  fmt4,
  exactDecimalSum,
  sumAcres,
  sumAcresExact,
  applyChemEdit,
  recomputeChemRowForAcres,
  toGallonOrLbEquivalent,
  fieldAppPricedQuantity,
  baseUnitOfRate,
  applyChemUnitEdit,
  zeroAmountDefect,
  chemUnitSizes,
  chemLineEntryDefect,
  chemLineCostNotice,
  productStockUnit,
  priceTextInLineUnit,
  chemLineBillingHazard,
  chemUnitUnspecifiedSides,
  rateDenominatorIsUnrecognized,
  chemQuantityTolerance,
  chemQuantityDisagreesWithRate,
  chemQuantityExpectedButZero,
  type ChemCalcRow,
} from './chemCalculator';
import { invoiceRoundingDefect } from './stockUnitDefect';
import { chemHazardText } from './chemHazardText';
import { stockUnitDefect } from './stockUnitDefect';
import { normalizeRateUnit } from './labelGuardrails';

const row = (over: Partial<ChemCalcRow> = {}): ChemCalcRow => ({
  quantity: '0',
  rate_per_acre: '',
  ...over,
});

describe('chemCalculator — fmt4 / sumAcres', () => {
  it('fmt4 rounds to 4 dp and stringifies', () => {
    expect(fmt4(2 / 3)).toBe('0.6667');
    expect(fmt4(100)).toBe('100');
  });
  it('sumAcres sums parseable acres and ignores blanks', () => {
    expect(sumAcres([{ acres_to_treat: '40' }, { acres_to_treat: '60' }, { acres_to_treat: '' }])).toBe(100);
  });
  it('sumAcres matches PostgreSQL numeric addition for the field values sent in the payload', () => {
    expect(sumAcres([{ acres_to_treat: '0.1' }, { acres_to_treat: '0.2' }])).toBe(0.3);
  });
  it('sumAcresExact preserves the sign while summing canonical field values exactly', () => {
    expect(sumAcresExact([{ acres_to_treat: '-0.3' }, { acres_to_treat: '0.2' }])).toBe('-0.1');
  });
  it('exactDecimalSum exposes the exact scaled-integer result for quantity display', () => {
    expect(exactDecimalSum([0.1, 0.2])).toEqual({ coefficient: 3n, scale: 1 });
    expect(exactDecimalSum([-0.3, 0.2])).toEqual({ coefficient: -1n, scale: 1 });
    expect(exactDecimalSum([Number.POSITIVE_INFINITY])).toBeNull();
  });
});

describe('chemCalculator — applyChemEdit (normal flow, fields already selected)', () => {
  it('editing the rate fills the quantity and sets driver=rate', () => {
    const r = applyChemEdit(row({ rate_per_acre: '1' }), 'rate_per_acre', '1', 100);
    expect(r.quantity).toBe('100');
    expect(r.driver).toBe('rate');
  });
  it('typing a total quantity back-solves the rate and sets driver=qty', () => {
    const r = applyChemEdit(row({ quantity: '150' }), 'quantity', '150', 100);
    expect(r.rate_per_acre).toBe('1.5');
    expect(r.driver).toBe('qty');
  });
  it('a blank value leaves the row alone (flat/quantity-only line)', () => {
    const r = applyChemEdit(row({ rate_per_acre: '' }), 'rate_per_acre', '', 100);
    expect(r.driver).toBeUndefined();
  });
});

describe('chemCalculator — Codex r15: rate/total entered BEFORE fields (acres === 0)', () => {
  it('a rate entered with no acres records driver=rate WITHOUT computing quantity yet', () => {
    const r = applyChemEdit(row({ rate_per_acre: '1' }), 'rate_per_acre', '1', 0);
    expect(r.driver).toBe('rate');
    expect(r.quantity).toBe('0'); // not computed yet — deferred until acres exist
  });

  it('adding fields later fills the deferred quantity from the held rate', () => {
    // 1) user enters rate 1 pt/ac before any field is selected
    const afterRate = applyChemEdit(row({ rate_per_acre: '1' }), 'rate_per_acre', '1', 0);
    // 2) user adds 100 acres of fields → acreage recompute runs
    const afterFields = recomputeChemRowForAcres(afterRate, 100);
    expect(afterFields.quantity).toBe('100'); // the rate entry is NOT dropped → no underbill
    expect(afterFields.rate_per_acre).toBe('1');
  });

  it('a total quantity entered with no acres records driver=qty and back-solves the rate once acres exist', () => {
    const afterQty = applyChemEdit(row({ quantity: '250' }), 'quantity', '250', 0);
    expect(afterQty.driver).toBe('qty');
    const afterFields = recomputeChemRowForAcres(afterQty, 100);
    expect(afterFields.rate_per_acre).toBe('2.5');
    expect(afterFields.quantity).toBe('250'); // held — never silently rewritten
  });
});

describe('chemCalculator — recomputeChemRowForAcres', () => {
  it('rate-driven line: quantity follows an acreage change', () => {
    const r = recomputeChemRowForAcres(row({ rate_per_acre: '2', quantity: '100', driver: 'rate' }), 80);
    expect(r.quantity).toBe('160');
  });
  it('quantity-driven line: HOLDS the quantity, refigures the rate', () => {
    const r = recomputeChemRowForAcres(row({ rate_per_acre: '2', quantity: '100', driver: 'qty' }), 50);
    expect(r.quantity).toBe('100'); // held
    expect(r.rate_per_acre).toBe('2'); // 100 / 50
  });
  it('untouched / RELOADED line (no driver) is left exactly as saved', () => {
    const saved = row({ rate_per_acre: '1', quantity: '42', driver: undefined });
    const r = recomputeChemRowForAcres(saved, 999);
    expect(r).toEqual(saved);
  });
});

describe('chemCalculator — Codex r16: removing the last field (acres → 0)', () => {
  it('rate-driven line clears its derived quantity to 0 (no stale billable amount)', () => {
    // user had rate 2 over 100 acres → quantity 200, then removes all fields → acres 0
    const before = row({ rate_per_acre: '2', quantity: '200', driver: 'rate' });
    const after = recomputeChemRowForAcres(before, 0);
    expect(after.quantity).toBe('0'); // not stale 200
    expect(after.rate_per_acre).toBe('2'); // the rate the user set is kept
  });

  it('quantity-driven line HOLDS its typed total and does not divide by zero', () => {
    const before = row({ rate_per_acre: '2.5', quantity: '250', driver: 'qty' });
    const after = recomputeChemRowForAcres(before, 0);
    expect(after.quantity).toBe('250'); // explicit total held
    expect(after.rate_per_acre).toBe('2.5'); // not rewritten to Infinity/NaN
  });

  it('no-driver line is untouched at acres 0', () => {
    const saved = row({ rate_per_acre: '1', quantity: '42', driver: undefined });
    expect(recomputeChemRowForAcres(saved, 0)).toEqual(saved);
  });
});

describe('chemCalculator — toGallonOrLbEquivalent (ChemMan parity #1)', () => {
  it('converts liquid units to gallons', () => {
    expect(toGallonOrLbEquivalent(4, 'qt')).toEqual({ value: 1, unit: 'gal' });
    expect(toGallonOrLbEquivalent(8, 'pt')).toEqual({ value: 1, unit: 'gal' });
    expect(toGallonOrLbEquivalent(128, 'fl oz')).toEqual({ value: 1, unit: 'gal' });
    expect(toGallonOrLbEquivalent(3, 'GL')).toEqual({ value: 3, unit: 'gal' });
  });

  it('converts dry units to pounds', () => {
    expect(toGallonOrLbEquivalent(16, 'oz')).toEqual({ value: 1, unit: 'lb' });
    expect(toGallonOrLbEquivalent(5, 'lb')).toEqual({ value: 5, unit: 'lb' });
    expect(toGallonOrLbEquivalent(1, 'ton')).toEqual({ value: 2000, unit: 'lb' });
  });

  it('is case- and whitespace-insensitive', () => {
    expect(toGallonOrLbEquivalent(8, '  Pt ')).toEqual({ value: 1, unit: 'gal' });
  });

  it('returns null for blank/zero quantity or an unknown unit', () => {
    expect(toGallonOrLbEquivalent(0, 'gal')).toBeNull();
    expect(toGallonOrLbEquivalent(10, '')).toBeNull();
    expect(toGallonOrLbEquivalent(10, null)).toBeNull();
    expect(toGallonOrLbEquivalent(10, 'widgets')).toBeNull();
  });
});

// #25 fix: when product_form is supplied the gal/lb choice comes from the FORM,
// not the unit text, so the on-screen preview EQUALS the saved/printed value the
// server computes via convert_to_gl_lb(total_applied, rate_unit, product_form).
//
//   convert_to_gl_lb rules (migration 20260219200000):
//     dry    → LB:  oz = q/16,  lb = q
//     liquid → GL:  oz = q/128, pt = q/8, qt = q/4, gal = q
//
// `serverGlLb` below is a literal re-statement of those SQL rules; each test
// asserts the CLIENT helper returns exactly what the SERVER would — so agreement
// is proven against the rules, not coincidental.
describe('chemCalculator — toGallonOrLbEquivalent branches on product_form (server parity, #25)', () => {
  it.each(['oz', 'ounce', 'ounces', 'Dry oz'])('rounds a dry %s decimal tie like PostgreSQL numeric', (unit) => {
    expect(toGallonOrLbEquivalent(0.0024, unit, 'dry')).toEqual({ value: 0.0002, unit: 'lb' });
    expect(toGallonOrLbEquivalent(-0.0024, unit, 'dry')).toEqual({ value: -0.0002, unit: 'lb' });
    expect(0.0023999999999999994).not.toBe(0.0024);
    expect(toGallonOrLbEquivalent(0.0023999999999999994, unit, 'dry')).toEqual({ value: 0.0001, unit: 'lb' });
  });

  it.each([
    [0.0192, 'oz', 'liquid', 0.0002, 'gal'],
    [-0.0192, 'oz', 'liquid', -0.0002, 'gal'],
    [0.0012, 'pt', 'liquid', 0.0002, 'gal'],
    [0.0006, 'qt', 'liquid', 0.0002, 'gal'],
    [0.00015, 'lb', 'dry', 0.0002, 'lb'],
    [7.5e-8, 'ton', 'dry', 0.0002, 'lb'],
    [0.0024, 'oz', undefined, 0.0002, 'lb'],
    [0.0192, 'fl oz', undefined, 0.0002, 'gal'],
  ] as const)('rounds %s %s (%s) using SQL-observed decimal expectations', (quantity, unit, form, value, equivalentUnit) => {
    expect(toGallonOrLbEquivalent(quantity, unit, form)).toEqual({ value, unit: equivalentUnit });
  });

  it('preserves negative zero for tiny negative equivalents', () => {
    expect(toGallonOrLbEquivalent(-0.00001, 'oz', 'dry')?.value).toBe(-0);
  });

  /** Ordinary reference cases from convert_to_gl_lb (20261229160000).
   *  Binary arithmetic here is not an oracle for rounding ties; those use SQL-observed literals above. */
  function serverGlLb(q: number, unit: string, form: 'liquid' | 'dry'): { value: number; unit: 'gal' | 'lb' } | null {
    const u = unit.replace(/^ +| +$/g, '').toUpperCase(); // SQL btrim strips spaces only, never tabs or line breaks
    if (form === 'dry') {
      const f = (u === 'OZ' || u === 'DRY OZ' || u === 'OUNCE' || u === 'OUNCES') ? 1 / 16
        : (u === 'LB' || u === 'LBS' || u === 'POUND' || u === 'POUNDS') ? 1
        : (u === 'TON' || u === 'TONS') ? 2000 : null;
      return f === null ? null : { value: Math.round(q * f * 10000) / 10000, unit: 'lb' };
    }
    // Liquid: fl-oz spellings = q/128; gallons (GL/GAL/GALLON/GALLONS) = q.
    // An unrecognized liquid unit returns NULL (server) / null (client) — never a guess.
    const f = (u === 'OZ' || u === 'FL OZ' || u === 'FLOZ' || u === 'FLUID OUNCE') ? 1 / 128
      : u === 'PT' ? 1 / 8 : u === 'QT' ? 1 / 4
      : (u === 'GL' || u === 'GAL' || u === 'GALLON' || u === 'GALLONS') ? 1 : null;
    return f === null ? null : { value: Math.round(q * f * 10000) / 10000, unit: 'gal' };
  }

  it('LIQUID + bare oz (the field-app default) → GALLONS, matching the server (NOT pounds)', () => {
    // 80 oz of a liquid product: server says 80/128 = 0.625 GL. The OLD unit-only
    // helper wrongly hit the pounds table (80/16 = 5 LB) — the bug this fixes.
    expect(toGallonOrLbEquivalent(80, 'oz', 'liquid')).toEqual({ value: 0.625, unit: 'gal' });
    expect(toGallonOrLbEquivalent(80, 'oz')).toEqual({ value: 5, unit: 'lb' }); // legacy/no-form path (unchanged)
    expect(toGallonOrLbEquivalent(80, 'oz', 'liquid')).toEqual(serverGlLb(80, 'oz', 'liquid'));
  });

  it('DRY + Dry oz → POUNDS (16 Dry oz = 1 lb), equal to the server; Dry oz on a liquid stays a dash (RT-2)', () => {
    expect(toGallonOrLbEquivalent(16, 'Dry oz', 'dry')).toEqual({ value: 1, unit: 'lb' });
    expect(toGallonOrLbEquivalent(4.8, 'DRY OZ', 'dry')).toEqual(serverGlLb(4.8, 'DRY OZ', 'dry'));
    expect(toGallonOrLbEquivalent(16, 'Dry oz')).toBeNull(); // no form: the server reads it as liquid, so no figure
    expect(toGallonOrLbEquivalent(16, 'Dry oz', 'liquid')).toBeNull();
    expect(serverGlLb(16, 'Dry oz', 'liquid')).toBeNull();
  });

  // RT-2 step 2 will move Autumn Super 51 WDG and Cimarron Plus (dry, stock 'Dry oz') from rate 'oz' to 'Dry oz'.
  // Job billing must not move: the line keeps its stock unit, the hazard guard sees equal units, and the
  // priced quantity is the applied ounces both before and after (SQL field_app_priced_quantity agrees: oz == dry oz == 1).
  it('RT-2: a dry Dry-oz-stock product bills the same on an oz rate and on a Dry oz rate', () => {
    for (const rate of ['oz', 'Dry oz']) {
      expect(chemUnitSizes(rate, 'Dry oz', 'dry')).toEqual({ from: 1, to: 1 });
      expect(fieldAppPricedQuantity(30, rate, 'Dry oz', 'dry')).toBe(30);
    }
    expect(chemLineBillingHazard({ quantity: '30', rate_per_acre: '0.3', rate_unit: 'Dry oz/ac', unit: 'Dry oz' }, 100, 'dry').hazard).toBe(false);
  });

  it('unit cleaning matches the server btrim: edge spaces are stripped, a tab or line break is not', () => {
    expect(toGallonOrLbEquivalent(16, '\tlb\n', 'dry')).toBeNull();
    expect(serverGlLb(16, '\tlb\n', 'dry')).toBeNull();
    expect(toGallonOrLbEquivalent(4, '\tqt', 'liquid')).toBeNull();
    expect(serverGlLb(4, '\tqt', 'liquid')).toBeNull();
    expect(toGallonOrLbEquivalent(16, '  lb  ', 'dry')).toEqual(serverGlLb(16, '  lb  ', 'dry'));
    expect(toGallonOrLbEquivalent(4, '  qt  ', 'liquid')).toEqual({ value: 1, unit: 'gal' });
    expect(toGallonOrLbEquivalent(4, '  qt  ', 'liquid')).toEqual(serverGlLb(4, '  qt  ', 'liquid'));
    // field_app_priced_quantity uses the same btrim, so the priced preview follows the same rule.
    expect(fieldAppPricedQuantity(4, '  qt  ', 'Gal', 'liquid')).toBe(1);
    expect(fieldAppPricedQuantity(4, '\tqt', 'Gal', 'liquid')).toBeNull();
  });

  it('LIQUID qt / pt / gal → GALLONS, equal to the server', () => {
    for (const [q, u] of [[4, 'qt'], [8, 'pt'], [3, 'GL'], [128, 'oz']] as [number, string][]) {
      expect(toGallonOrLbEquivalent(q, u, 'liquid')).toEqual(serverGlLb(q, u, 'liquid'));
    }
  });

  // FIX 3 (Wave 2a remediation): every gallon SPELLING the field app emits must
  // read as 1:1 gallons — NOT 1/128. The old server matched only the literal 'GL',
  // so 'GAL'/'gal'/'Gallon' fell through and showed ~128x too small. Both client and
  // server now accept GL/GAL/GALLON/GALLONS (case-folded).
  it('LIQUID gallon aliases {GAL, gal, Gallon, GALLON, GALLONS} → 1:1 gallons (server == client)', () => {
    for (const u of ['GAL', 'gal', 'Gallon', 'GALLON', 'GALLONS']) {
      expect(toGallonOrLbEquivalent(10, u, 'liquid')).toEqual({ value: 10, unit: 'gal' });
      expect(toGallonOrLbEquivalent(10, u, 'liquid')).toEqual(serverGlLb(10, u, 'liquid'));
    }
  });

  it('an UNRECOGNIZED liquid unit → null (was a silent /128 guess on the server)', () => {
    expect(toGallonOrLbEquivalent(10, 'widgets', 'liquid')).toBeNull();
    expect(toGallonOrLbEquivalent(10, 'widgets', 'liquid')).toEqual(serverGlLb(10, 'widgets', 'liquid'));
  });

  // FIX 3 regression guard (Codex re-review): NULL-on-unknown must NOT drop the
  // valid fluid-ounce spellings the field app emits, nor the dry pound/ton spellings.
  it('LIQUID fluid-ounce spellings {fl oz, floz, fluid ounce} → q/128 gallons (server == client)', () => {
    for (const u of ['fl oz', 'floz', 'fluid ounce']) {
      expect(toGallonOrLbEquivalent(128, u, 'liquid')).toEqual({ value: 1, unit: 'gal' });
      expect(toGallonOrLbEquivalent(128, u, 'liquid')).toEqual(serverGlLb(128, u, 'liquid'));
    }
  });

  it('DRY pound/ton spellings {lbs, pound, ton} match the server', () => {
    expect(toGallonOrLbEquivalent(10, 'lbs', 'dry')).toEqual(serverGlLb(10, 'lbs', 'dry'));   // 10 LB
    expect(toGallonOrLbEquivalent(10, 'pound', 'dry')).toEqual(serverGlLb(10, 'pound', 'dry')); // 10 LB
    expect(toGallonOrLbEquivalent(2, 'ton', 'dry')).toEqual({ value: 4000, unit: 'lb' });     // 2*2000
    expect(toGallonOrLbEquivalent(2, 'ton', 'dry')).toEqual(serverGlLb(2, 'ton', 'dry'));
  });

  it('DRY oz / lb → POUNDS, equal to the server (keeps the existing dry-oz case)', () => {
    expect(toGallonOrLbEquivalent(80, 'oz', 'dry')).toEqual({ value: 5, unit: 'lb' }); // 80/16 = 5 LB
    expect(toGallonOrLbEquivalent(80, 'oz', 'dry')).toEqual(serverGlLb(80, 'oz', 'dry'));
    expect(toGallonOrLbEquivalent(5, 'lb', 'dry')).toEqual(serverGlLb(5, 'lb', 'dry'));
  });

  it('a unit that does not belong to the product form → null (never a guessed number)', () => {
    expect(toGallonOrLbEquivalent(10, 'lb', 'liquid')).toBeNull(); // pounds on a liquid product
    expect(toGallonOrLbEquivalent(10, 'qt', 'dry')).toBeNull();    // quarts on a dry product
  });

  // FIX 1 (Wave 2b) call-site regression: the JobDetail Chemicals-tab gal/lb PREVIEW
  // (JobDetail.tsx ~2639) previously called toGallonOrLbEquivalent(qty, unit) WITHOUT
  // the product's form, so a LIQUID line in bare 'oz' took the legacy unit-only branch
  // and was mis-classified as POUNDS (oz = 1/16 lb) — disagreeing with the saved /
  // invoiced value (server convert_to_gl_lb treats liquid oz as FLUID ounces = 1/128
  // gal). The fix resolves product_form from allProducts and passes it. This mirrors
  // that exact call-site resolution to lock in the gallons (not pounds) classification.
  it('JobDetail preview call site: liquid product in bare oz resolves to GALLONS, not pounds', () => {
    const allProducts = [
      { id: 'p-liquid', product_form: 'liquid' as const },
      { id: 'p-dry', product_form: 'dry' as const },
      { id: 'p-unknown', product_form: null },
    ];
    const resolveForm = (productId: string) => {
      const f = allProducts.find((p) => p.id === productId)?.product_form ?? null;
      return f === 'liquid' || f === 'dry' ? f : null;
    };
    // 80 oz of a LIQUID product → 0.625 gal (NOT 5 lb) — the bug FIX 1 closes.
    expect(toGallonOrLbEquivalent(80, 'oz', resolveForm('p-liquid'))).toEqual({ value: 0.625, unit: 'gal' });
    expect(toGallonOrLbEquivalent(80, 'oz', resolveForm('p-liquid'))).toEqual(serverGlLb(80, 'oz', 'liquid'));
    // A DRY product in oz still reads as pounds (unchanged).
    expect(toGallonOrLbEquivalent(80, 'oz', resolveForm('p-dry'))).toEqual({ value: 5, unit: 'lb' });
    // An unknown-form product falls back to the legacy unit-only inference.
    expect(toGallonOrLbEquivalent(80, 'oz', resolveForm('p-unknown'))).toEqual({ value: 5, unit: 'lb' });
  });
});

describe('chemCalculator — baseUnitOfRate (strip the per-acre suffix)', () => {
  it('strips /ac, /acre, /a', () => {
    expect(baseUnitOfRate('pt/ac')).toBe('pt');
    expect(baseUnitOfRate('PT/ACRE')).toBe('pt');
    expect(baseUnitOfRate('gal/a')).toBe('gal');
  });
  it('strips a spelled-out per acre', () => {
    expect(baseUnitOfRate('pt per acre')).toBe('pt');
  });
  it('a bare unit with no suffix is returned lowercased', () => {
    expect(baseUnitOfRate('GAL')).toBe('gal');
  });
  it('blank in → blank out', () => {
    expect(baseUnitOfRate('')).toBe('');
    expect(baseUnitOfRate(null)).toBe('');
    expect(baseUnitOfRate(undefined)).toBe('');
  });
});

describe('chemCalculator — priceTextInLineUnit', () => {
  it('MONEY: fills the stated price only for a line billed in the stock unit, whatever the rate unit', () => {
    expect(priceTextInLineUnit('oz', 'oz', 100)).toBe('100');
    expect(priceTextInLineUnit('GAL', 'gal', 1280)).toBe('1280');
    expect(priceTextInLineUnit('GAL', 'gal', 0)).toBe('0');
    // Spellings of the same unit are the same unit.
    expect(priceTextInLineUnit('gallon', 'gal', 1280)).toBe('1280');
    expect(priceTextInLineUnit('pounds', 'lb', 450)).toBe('450');
  });
  it('MONEY: blank for any other line unit (no rounded conversion), no unit, or no price', () => {
    // 64¢/GAL per oz would round to 1¢/oz and bill 128 oz at $1.28 instead of $0.64.
    expect(priceTextInLineUnit('GAL', 'oz', 64)).toBe('');
    expect(priceTextInLineUnit('GAL', 'oz', 1280)).toBe('');
    expect(priceTextInLineUnit('GAL', '', 1280)).toBe('');
    expect(priceTextInLineUnit('GAL', 'gal', null)).toBe('');
  });
  it('keeps a stated $0 price in any line unit (zero converts exactly)', () => {
    expect(priceTextInLineUnit('GAL', 'oz', 0)).toBe('0');
    expect(priceTextInLineUnit('GAL', '', 0)).toBe('');
  });
});

describe('chemCalculator — fieldAppPricedQuantity (PARKED-010 field-app billing unit fix)', () => {
  it('keeps matching seed and each units and refuses cross-unit guesses', () => {
    expect(fieldAppPricedQuantity(50, ' lb ', 'Lb', 'seed')).toBe(50);
    expect(fieldAppPricedQuantity(7, 'Ea', 'Ea', 'each')).toBe(7);
    expect(fieldAppPricedQuantity(16, 'oz', 'Lb', 'seed')).toBeNull();
    expect(fieldAppPricedQuantity(5, 'Unit', 'Ea', 'each')).toBeNull();
  });
  it('converts oz → gallons for a liquid product (÷128)', () =>
    expect(fieldAppPricedQuantity(3200, 'oz', 'Gal', 'liquid')).toBe(25));
  it('converts qt → gallons for a liquid product (÷4)', () =>
    expect(fieldAppPricedQuantity(100, 'qt', 'Gal', 'liquid')).toBe(25));
  it('converts oz → quarts for a liquid product (÷32)', () =>
    expect(fieldAppPricedQuantity(100, 'oz', 'Qt', 'liquid')).toBe(3.125));
  it('converts dry oz → pounds for a dry product (÷16)', () =>
    expect(fieldAppPricedQuantity(3200, 'Dry oz', 'Lb', 'dry')).toBe(200));
  it('is identity when the rate unit already equals the sold unit (never breaks a correct line)', () => {
    expect(fieldAppPricedQuantity(100, 'oz', 'Oz', 'liquid')).toBe(100);
    expect(fieldAppPricedQuantity(600, 'MG', 'MG', 'dry')).toBe(600);
  });
  it('is case-insensitive on the unit text', () =>
    expect(fieldAppPricedQuantity(128, 'OZ', 'gAlLoN', 'liquid')).toBe(1));
  it('returns null when the units genuinely do not convert (caller must block, not mis-bill)', () => {
    expect(fieldAppPricedQuantity(195, 'oz', 'Unit', null)).toBeNull();
    expect(fieldAppPricedQuantity(50, 'oz', 'Ea', null)).toBeNull();
  });
  it('returns null for a non-finite quantity', () =>
    expect(fieldAppPricedQuantity(NaN, 'oz', 'Gal', 'liquid')).toBeNull());

  it('pricing the converted qty fixes the ~128× overcharge (16 oz/ac × 100 ac @ $32.10/gal)', () => {
    const appliedOz = 16 * 100;                 // 1,600 oz applied
    const pricePerGalCents = 3210;              // $32.10 / gal
    const pricedQty = fieldAppPricedQuantity(appliedOz, 'oz', 'Gal', 'liquid');
    expect(pricedQty).toBe(12.5);               // 1,600 oz = 12.5 gal
    const extendedCents = Math.round((pricedQty as number) * pricePerGalCents);
    expect(extendedCents).toBe(40125);          // $401.25 (was 1600 × 3210 = $51,360)
  });
});

describe('seed and each equivalents', () => {
  it('never invents a gallon or pound equivalent', () => {
    for (const form of ['seed', 'each'] as const) {
      expect(toGallonOrLbEquivalent(16, 'oz', form)).toBeNull();
      expect(toGallonOrLbEquivalent(16, 'lb', form)).toBeNull();
      expect(toGallonOrLbEquivalent(16, 'gal', form)).toBeNull();
    }
    expect(toGallonOrLbEquivalent(128, 'oz', 'liquid')).toEqual({ value: 1, unit: 'gal' });
    expect(toGallonOrLbEquivalent(16, 'oz', 'dry')).toEqual({ value: 1, unit: 'lb' });
  });
});

describe('chemCalculator — chemLineBillingHazard (production fail-closed guard)', () => {
  // The live defect: 'Dry oz' is absent from DRY_TO_POUNDS, so reconcile bails to its
  // safe fallback and leaves the price per POUND while the quantity counts OUNCES.
  it('catches the live Dry oz/Lb 16x over-bill and reports the exact ratio', () => {
    const h = chemLineBillingHazard(
      { quantity: '3200', rate_per_acre: '32', rate_unit: 'Dry oz/ac', unit: 'Lb' },
      100,
      'dry',
    );
    expect(h.hazard).toBe(true);
    expect(h.quantityUnit).toBe('dry oz');
    expect(h.priceUnit).toBe('lb');
    expect(h.billedRatio).toBe(16);
    // Proves the money: 3,200 x $1.50 = $4,800 against a true 200 lb x $1.50 = $300.
    expect(Math.round(3200 * 150)).toBe(480000);
    expect(Math.round((3200 / (h.billedRatio as number)) * 150)).toBe(30000);
  });

  it('catches the liquid pt/Gal 8x case too', () => {
    const h = chemLineBillingHazard(
      { quantity: '240', rate_per_acre: '1.5', rate_unit: 'pt/ac', unit: 'GAL' },
      160,
      'liquid',
    );
    expect(h.hazard).toBe(true);
    expect(h.billedRatio).toBe(8);
  });

  describe('the carried-proof tolerance is acreage-bounded, never value-relative (CodeRabbit Major, 2026-08-24)', () => {
    // rate 12,800 oz/ac × 1,000 ac = 12,800,000 oz = exactly 100,000 gal carried.
    const bigRow = (quantity: string) =>
      ({ quantity, rate_per_acre: '12800', rate_unit: 'oz/ac', unit: 'Gal' });

    it('no longer waves through a 0.05 gap at a carried 100,000 — the old relative epsilon did', () => {
      // Old tolerance: max(1e-4, 100000 × 1e-6) = 0.1 → 100000.05 passed the proof.
      // New tolerance: max(1e-4, fieldAppPricedQuantity(0.00005 × 1000, oz→gal)) ≈ 0.00039.
      const h = chemLineBillingHazard(bigRow('100000.05'), 1000, 'liquid');
      expect(h.hazard).toBe(true);
    });

    it('still accepts the exact carried figure at the same scale', () => {
      expect(chemLineBillingHazard(bigRow('100000'), 1000, 'liquid').hazard).toBe(false);
    });

    it("still accepts a gap inside the rate's own 4-dp rounding error over the acreage", () => {
      // 0.00005 oz/ac × 1,000 ac = 0.05 oz = 0.000390625 gal of legitimate slack.
      expect(chemLineBillingHazard(bigRow('100000.0003'), 1000, 'liquid').hazard).toBe(false);
    });

    it('the 0.1-unit ceiling stops the acreage term from being caller-sized (server round 24 parity)', () => {
      // 0.0016 oz/ac × 10,000,000 claimed acres = 16,000 oz = 125 gal carried. Uncapped,
      // the acreage slack would be 500 oz ≈ 3.9 gal — a caller-sized allowance. Capped
      // (0.1 oz, converted ≈ 0.00078 gal), a half-gallon gap is refused.
      const row = (quantity: string) =>
        ({ quantity, rate_per_acre: '0.0016', rate_unit: 'oz/ac', unit: 'Gal' });
      expect(chemLineBillingHazard(row('125.5'), 10_000_000, 'liquid').hazard).toBe(true);
      expect(chemLineBillingHazard(row('125.0005'), 10_000_000, 'liquid').hazard).toBe(false);
    });

    it('keeps the flat 4-dp floor at ordinary scale', () => {
      // 128 oz/ac × 100 ac = 12,800 oz = 100 gal; acreage slack (0.005 oz ≈ 0.000039 gal)
      // is below the floor, so max(1e-4, …) = 1e-4 governs.
      const row = (quantity: string) =>
        ({ quantity, rate_per_acre: '128', rate_unit: 'oz/ac', unit: 'Gal' });
      // Values sit clear of the 1e-4 boundary itself — a gap of exactly 1e-4 is a
      // float-representation coin flip, not a behavior worth pinning.
      expect(chemLineBillingHazard(row('100.00005'), 100, 'liquid').hazard).toBe(false);
      expect(chemLineBillingHazard(row('100.0003'), 100, 'liquid').hazard).toBe(true);
    });
  });

  it('does NOT flag an aligned row (the common, correct case)', () => {
    expect(chemLineBillingHazard(
      { quantity: '240', rate_per_acre: '1.5', rate_unit: 'pt/ac', unit: 'pt' }, 160, 'liquid',
    ).hazard).toBe(false);
  });

  it('does NOT flag a quantity already carried into the price unit', () => {
    // 1.5 pt/ac x 100 ac = 150 pt = 18.75 gal — hand-converted correctly.
    expect(chemLineBillingHazard(
      { quantity: '18.75', rate_per_acre: '1.5', rate_unit: 'pt/ac', unit: 'Gal' }, 100, 'liquid',
    ).hazard).toBe(false);
  });

  it('does NOT flag a blank unit (a separate, pre-existing condition)', () => {
    expect(chemLineBillingHazard(
      { quantity: '240', rate_per_acre: '1.5', rate_unit: 'pt/ac', unit: '' }, 160, 'liquid',
    ).hazard).toBe(false);
  });

  describe('VOLUME PRICED AS WEIGHT — the units-are-equal fast path was a hole (Codex P2)', () => {
    // normalizeRateUnit folds 'fl oz' into 'oz' (mirroring the live SQL normalize_rate_unit),
    // so a DRY line rated in fl oz/ac and priced per oz compared EQUAL and exited "safe" —
    // pricing a volume as though it were a weight. Product rate units are unvalidated free
    // text from the CSV import, so this shape is reachable.
    const DRY_FL_OZ = { quantity: '100', rate_per_acre: '1', rate_unit: 'fl oz/ac', unit: 'oz' };

    it('proves the collapse that caused it: both spellings normalize to the same token', () => {
      expect(normalizeRateUnit(baseUnitOfRate('fl oz/ac'))).toBe('oz');
      expect(normalizeRateUnit('oz')).toBe('oz');
    });

    it('FLAGS a dry product measured in fl oz but priced per oz', () => {
      const h = chemLineBillingHazard(DRY_FL_OZ, 100, 'dry');
      expect(h.hazard).toBe(true);
      // No ratio is claimed: volume→weight needs a density this app does not store.
      expect(h.billedRatio).toBeNull();
    });

    it('reports the RAW spellings, so the message is readable', () => {
      // Reporting the normalized units would read "measured in oz but priced per oz".
      const h = chemLineBillingHazard(DRY_FL_OZ, 100, 'dry');
      expect(h.quantityUnit).toBe('fl oz');
      expect(h.priceUnit).toBe('oz');
    });

    it('leaves a LIQUID product alone — there, bare oz really does mean fluid ounces', () => {
      expect(chemLineBillingHazard(DRY_FL_OZ, 100, 'liquid').hazard).toBe(false);
      // and with the form unknown, nothing about volume-vs-weight is claimed either.
      expect(chemLineBillingHazard(DRY_FL_OZ, 100, null).hazard).toBe(false);
    });

    it('leaves a dry product alone when both sides are a DRY ounce', () => {
      expect(chemLineBillingHazard(
        { quantity: '100', rate_per_acre: '1', rate_unit: 'oz/ac', unit: 'oz' }, 100, 'dry',
      ).hazard).toBe(false);
    });

    it('does not fire on a blank or zero quantity — a fresh row is not born warning', () => {
      for (const q of ['', '0']) {
        expect(chemLineBillingHazard({ ...DRY_FL_OZ, quantity: q }, 100, 'dry').hazard).toBe(false);
      }
    });
  });

  describe('FLUID OUNCE ON A DRY PRODUCT — refused outright, on either side, however spelled', () => {
    // Aligns this guard with the predicate in migration 20260820120000 (PR #446), which
    // reached this shape over three review rounds. A client guard that is MORE LENIENT than
    // the SQL doing the billing is worse than no client guard: the operator passes the
    // browser, then hits a hard save refusal with nothing on screen explaining it — and
    // because performSave re-sends the whole grid, one such line makes the entire job
    // unsaveable, memo included.
    const dry = (rate_unit: string, unit: string) =>
      chemLineBillingHazard({ quantity: '100', rate_per_acre: '1', rate_unit, unit }, 100, 'dry');

    it('refuses a dry line when BOTH sides are fluid ounces (this assertion was inverted)', () => {
      // Self-consistent, so the old exclusive-or test read it as safe. But
      // fieldAppPricedQuantity's dry branch sizes 'fl oz' as null — unpriceable — so the
      // totals were being derived from a volume on a product billed by weight.
      expect(dry('fl oz/ac', 'fl oz').hazard).toBe(true);
      expect(dry('fl oz/ac', 'fl oz').billedRatio).toBeNull();
    });

    it('refuses the CONVERSION path the exclusive-or never even reached', () => {
      // 'fl oz' normalizes to 'oz' before the converter sees it, which then sizes it 1 and
      // converts 16:1 into pounds — turning a volume into a weight with nothing proven.
      expect(dry('fl oz/ac', 'lb').hazard).toBe(true);
    });

    it('catches the PERIOD spellings that a literal list missed', () => {
      // normalizeRateUnit has no SYNONYMS arm for these, so both sides normalize to the same
      // token and the line sailed past both the spelling list and the equality fast path.
      for (const spelling of ['fl. oz', 'fl.oz', 'Fl. Oz.', 'fl . oz']) {
        expect(dry(`${spelling}/ac`, spelling).hazard).toBe(true);
        expect(dry(`${spelling}/ac`, 'lb').hazard).toBe(true);
      }
    });

    it('catches the long and plural spellings too', () => {
      // Both sides carry the SAME spelling deliberately, so the units-are-equal exit would
      // wave the line through and only the fluid rule can refuse it. Written against 'lb'
      // instead, these would pass on the ordinary unit-mismatch rule even with the fluid
      // helper broken — a test that goes green for the wrong reason pins nothing.
      for (const spelling of ['fluid oz', 'fl ounces', 'fl ozs', 'fluid ounce', 'FLUID OUNCES', 'floz']) {
        expect(dry(`${spelling}/ac`, spelling).hazard).toBe(true);
      }
    });

    it('does NOT fire on a bare oz — on a dry product that is a legitimate dry ounce', () => {
      // The rule must stay narrow. Refusing bare 'oz' would block ordinary dry jobs.
      expect(dry('oz/ac', 'oz').hazard).toBe(false);
      expect(dry('dry oz/ac', 'oz').hazard).toBe(false);
    });

    it('does not OVER-match — the regex is anchored, so a longer word is not a fluid ounce', () => {
      // Both sides identical, so the units-are-equal exit is the only thing that can save
      // these. If the anchored regex ever loosened to a substring test, the fluid rule would
      // fire first and refuse them — which is what these pin.
      for (const spelling of ['flour oz', 'oz fl', 'fluid', 'oz', 'gal fl oz']) {
        expect(dry(`${spelling}/ac`, spelling).hazard).toBe(false);
      }
    });

    it('leaves LIQUID and unknown-form products untouched', () => {
      // On a liquid product 'oz' IS 'fl oz' — the live unit_conversions table records both
      // at factor 1 — so this rule must not move a single liquid line.
      for (const form of ['liquid', null] as const) {
        expect(chemLineBillingHazard(
          { quantity: '100', rate_per_acre: '1', rate_unit: 'fl oz/ac', unit: 'fl oz' }, 100, form,
        ).hazard).toBe(false);
      }
    });
  });

  it('DOES flag a quantity matching neither reading — unprovable is not safe', () => {
    // This assertion used to be inverted, and that inversion WAS the bypass: any row whose
    // quantity drifted from rate x acres escaped the guard entirely. Fail closed instead.
    // The deliberate cost is a false positive on a hand-entered third-unit quantity, which
    // the operator clears by making the units agree.
    expect(chemLineBillingHazard(
      { quantity: '77', rate_per_acre: '1.5', rate_unit: 'pt/ac', unit: 'Gal' }, 160, 'liquid',
    ).hazard).toBe(true);
  });

  it('SURVIVES AN ACREAGE CHANGE — the everyday off switch the guard used to have', () => {
    // The live shape: 32 Dry oz/ac priced per Lb, saved over 100 acres as 3,200.
    const row = { quantity: '3200', rate_per_acre: '32', rate_unit: 'Dry oz/ac', unit: 'Lb' };
    expect(chemLineBillingHazard(row, 100, 'dry').hazard).toBe(true);

    // A reloaded row deliberately KEEPS its saved quantity when the acreage moves (the
    // driver is not persisted, so it must not be re-derived). The quantity therefore stops
    // equalling rate x acres — which is exactly when the old guard fell silent, on the very
    // row that was mislabelled to begin with.
    const afterAcreageChange = chemLineBillingHazard(row, 200, 'dry');
    expect(afterAcreageChange.hazard).toBe(true);
    // And the ratio stays truthful: 3,200 oz is 200 lb, so the bill is still 16x.
    expect(afterAcreageChange.billedRatio).toBe(16);
  });

  it('tolerates the 4-dp rounding fmt4 applies to a stored quantity', () => {
    // 1.7 oz/ac x 137 ac = 232.9 exactly; fmt4 can store 232.9001 without hiding the hazard.
    expect(chemLineBillingHazard(
      { quantity: '232.9001', rate_per_acre: '1.7', rate_unit: 'oz/ac', unit: 'Gal' }, 137, 'liquid',
    ).hazard).toBe(true);
  });

  it('is driver-independent — a reloaded row carries no driver and must still be caught', () => {
    // Every row loaded from the database has driver === undefined; a driver-gated
    // check would miss all of them. This row simply has no driver field at all.
    expect(chemLineBillingHazard(
      { quantity: '3200', rate_per_acre: '32', rate_unit: 'Dry oz/ac', unit: 'Lb' }, 100, 'dry',
    ).hazard).toBe(true);
  });

  it('never throws on an inherited-property rate unit (CSV import writes rate_unit unvalidated)', () => {
    for (const evil of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty']) {
      expect(() => chemLineBillingHazard(
        { quantity: '10', rate_per_acre: '1', rate_unit: evil, unit: 'Gal' }, 10, 'liquid',
      )).not.toThrow();
    }
  });

  it('STILL flags when acres are unknown or the rate is absent — no proof, no pass', () => {
    // Also previously inverted. A missing rate or acreage means the safety proof cannot be
    // computed; that is a reason to keep the warning up, not to drop it. Both of these are
    // the live 16x shape with one input missing.
    expect(chemLineBillingHazard(
      { quantity: '3200', rate_per_acre: '32', rate_unit: 'Dry oz/ac', unit: 'Lb' }, 0, 'dry',
    ).hazard).toBe(true);
    expect(chemLineBillingHazard(
      { quantity: '3200', rate_per_acre: '', rate_unit: 'Dry oz/ac', unit: 'Lb' }, 100, 'dry',
    ).hazard).toBe(true);
  });

  it('stays silent on an empty or zero quantity, so a fresh row is not born warning', () => {
    for (const q of ['', '0']) {
      expect(chemLineBillingHazard(
        { quantity: q, rate_per_acre: '', rate_unit: 'Dry oz/ac', unit: 'Lb' }, 0, 'dry',
      ).hazard).toBe(false);
    }
  });

  it('still flags when the form is unknown and no ratio can be computed', () => {
    const h = chemLineBillingHazard(
      { quantity: '3200', rate_per_acre: '32', rate_unit: 'Dry oz/ac', unit: 'Lb' }, 100, null,
    );
    expect(h.hazard).toBe(true);      // fail closed
    expect(h.billedRatio).toBeNull(); // 'dry oz' is not a liquid unit — ratio unknowable
  });
});

describe('chemCalculator — rateDenominatorIsUnrecognized (the original divergence)', () => {
  it('flags a NON-acre denominator, and baseUnitOfRate keeps it whole instead of truncating it (KI-16)', () => {
    for (const u of ['oz/cwt', 'fl oz/100 gal', 'L/ha', 'oz/1000 sq ft', 'pt/ton', 'oz/cwt/ac', 'oz per acre/ac']) {
      expect(rateDenominatorIsUnrecognized(u)).toBe(true);
      expect(baseUnitOfRate(u)).toBe(u.toLowerCase());
      // Whole, it matches no bare unit, so no hazard or quantity check treats it as per-acre 'oz'.
      expect(normalizeRateUnit(baseUnitOfRate(u))).not.toBe('oz');
      // The row-defect check refuses it; the price-mismatch check does not add advice to type 'oz/cwt/ac'.
      expect(chemLineBillingHazard({ quantity: '200', rate_per_acre: '2', rate_unit: u, unit: 'oz' }, 100, 'liquid').hazard).toBe(false);
    }
  });

  it('judges the denominator the way the database does: invisible characters and separators folded first (KI-16)', () => {
    const ZWSP = String.fromCharCode(0x200b);
    for (const u of [`oz p${ZWSP}er cwt`, 'oz_per_cwt', 'oz.per.cwt']) {
      expect(rateDenominatorIsUnrecognized(u)).toBe(true);
    }
    for (const u of [`pt/a${ZWSP}c`, 'gal-per-acre', 'oz', 'pt/ac', '']) {
      expect(rateDenominatorIsUnrecognized(u)).toBe(false);
    }
    // An invisible-only unit is blank, as the server's normalize_rate_unit now reads it.
    expect(chemUnitUnspecifiedSides(ZWSP, 'oz')).toEqual({ stockBlank: false, rateBlank: true });
    expect(chemUnitUnspecifiedSides('oz/ac', ZWSP)).toEqual({ stockBlank: true, rateBlank: false });
  });

  it('baseUnitOfRate still strips one per-acre suffix and folds invisible characters', () => {
    const ZWSP = String.fromCharCode(0x200b);
    const NBSP = String.fromCharCode(0x00a0);
    expect(baseUnitOfRate('pt/ac')).toBe('pt');
    expect(baseUnitOfRate('GAL per acre')).toBe('gal');
    expect(baseUnitOfRate(`oz${ZWSP}/ac`)).toBe('oz');
    expect(baseUnitOfRate(`${NBSP}Dry oz${NBSP}`)).toBe('dry oz');
  });

  it('accepts every per-acre spelling the app actually uses', () => {
    for (const u of ['pt/ac', 'oz/acre', 'gal/a', 'lb/acres', 'GAL per acre', 'Dry oz/ac']) {
      expect(rateDenominatorIsUnrecognized(u)).toBe(false);
    }
  });

  it('accepts a bare unit and a blank', () => {
    for (const u of ['oz', 'Dry oz', 'GAL', '', '   ', null, undefined]) {
      expect(rateDenominatorIsUnrecognized(u)).toBe(false);
    }
  });

  describe('STACKED denominators — subtractive, mirroring the server round-8/11 rule (Codex Medium, 2026-08-25)', () => {
    it("flags a stacked denominator hiding behind a trailing '/ac'", () => {
      // The old ends-with test passed these; baseUnitOfRate then kept only 'oz',
      // billing a per-hundredweight rate as per-acre — the server's worst round-8 bug.
      for (const u of ['oz/cwt/ac', 'fl oz/100 gal/acre', 'lb/ton/a']) {
        expect(rateDenominatorIsUnrecognized(u)).toBe(true);
      }
    });

    it('flags the spelled-out stacked form too', () => {
      expect(rateDenominatorIsUnrecognized('oz per cwt per acre')).toBe(true);
    });

    it("strips exactly ONE suffix — 'oz per acre/ac' keeps its second denominator (round 11)", () => {
      expect(rateDenominatorIsUnrecognized('oz per acre/ac')).toBe(true);
    });

    it("leaves the pure denominator-only strings to the blank-unit rule, not this one", () => {
      // 'per acre' names no unit at all — chemUnitUnspecifiedSides owns that refusal,
      // with a message about blankness rather than a wrong-denominator message.
      for (const u of ['per acre', 'per-acre', ' per ac']) {
        expect(rateDenominatorIsUnrecognized(u)).toBe(false);
        expect(chemUnitUnspecifiedSides(u, 'oz')?.rateBlank).toBe(true);
      }
    });

    it("does not misread 'per' inside a word", () => {
      expect(rateDenominatorIsUnrecognized('supersack/ac')).toBe(false);
    });
  });
});

describe('chemCalculator — a RELOADED row is never rewritten (Codex P1 revert)', () => {
  // An earlier pass inferred driver === 'rate' from `quantity == rate x acres` and let an
  // acreage change re-derive the quantity. That is unsound: applyChemEdit back-solves
  // rate_per_acre when the user TYPES a quantity, so a hand-entered total satisfies the
  // same equality by construction. These pin the safe behaviour so it cannot regress.
  it('a hand-entered quantity produces the very equality the heuristic relied on', () => {
    // updateChemRow writes the typed value into the row FIRST, then calls applyChemEdit on
    // it — applyChemEdit only back-solves the other side. Mirror that here.
    const typed = applyChemEdit(row({ rate_per_acre: '', quantity: '150' }), 'quantity', '150', 100);
    expect(typed.driver).toBe('qty');
    expect(typed.rate_per_acre).toBe('1.5');
    // 1.5 x 100 === 150 exactly — indistinguishable from a rate-driven row once reloaded.
    expect(parseFloat(typed.rate_per_acre) * 100).toBe(parseFloat(typed.quantity));
  });

  it('leaves a driverless row exactly as saved when the acreage changes', () => {
    const reloaded = row({ quantity: '150', rate_per_acre: '1.5' });  // no driver, as loaded
    expect(recomputeChemRowForAcres(reloaded, 200).quantity).toBe('150');
    expect(recomputeChemRowForAcres(reloaded, 50).quantity).toBe('150');
  });
});

describe('chemCalculator — F06: a RELOADED row that carries its stored driver follows that side', () => {
  // The two histories in the KNOWN_ISSUES F06 table. Both save as rate 1.5 / quantity 150
  // over 100 acres; only the persisted driver tells them apart once reloaded.
  it("driver 'rate' (typed 1.5 pt/ac): the quantity follows the acreage", () => {
    const reloaded = row({ quantity: '150', rate_per_acre: '1.5', driver: 'rate' });
    expect(recomputeChemRowForAcres(reloaded, 200)).toMatchObject({ rate_per_acre: '1.5', quantity: '300' });
    expect(recomputeChemRowForAcres(reloaded, 50)).toMatchObject({ rate_per_acre: '1.5', quantity: '75' });
  });
  it("driver 'qty' (typed 150 pt total): the total is held and the rate follows", () => {
    const reloaded = row({ quantity: '150', rate_per_acre: '1.5', driver: 'qty' });
    expect(recomputeChemRowForAcres(reloaded, 200)).toMatchObject({ rate_per_acre: '0.75', quantity: '150' });
    expect(recomputeChemRowForAcres(reloaded, 50)).toMatchObject({ rate_per_acre: '3', quantity: '150' });
  });
  it('a reloaded rate-driven line lands within the server tolerance at ANY acreage', () => {
    const reloaded = row({ quantity: '10', rate_per_acre: '0.0561', driver: 'rate' });
    for (const acres of [1, 178.31, 999.5, 5000]) {
      const next = recomputeChemRowForAcres(reloaded, acres);
      expect(chemQuantityDisagreesWithRate(
        { ...next, rate_unit: 'pt/ac', unit: 'pt' },
        String(acres),
      )).toBeNull();
    }
  });
});

describe('chemCalculator — F06: chemQuantityDisagreesWithRate mirrors CHEM_QUANTITY_NOT_DERIVED', () => {
  const line = (over: Partial<{ quantity: string; rate_per_acre: string; rate_unit: string; unit: string }> = {}) => ({
    quantity: '150', rate_per_acre: '1.5', rate_unit: 'pt/ac', unit: 'pt', ...over,
  });

  it('pins the tolerance to the server rule GREATEST(0.0001, LEAST(0.00005 x acres, 0.1))', () => {
    expect(chemQuantityTolerance(0)).toBe(0.0001);
    expect(chemQuantityTolerance(1)).toBe(0.0001);            // 0.00005 < 0.0001 -> floor
    expect(chemQuantityTolerance(2)).toBe(0.0001);            // 0.0001 exactly
    expect(chemQuantityTolerance(178.31)).toBeCloseTo(0.0089155, 10);
    expect(chemQuantityTolerance(2000)).toBe(0.1);            // the knee
    expect(chemQuantityTolerance(1e12)).toBe(0.1);            // capped, never caller-sized
  });

  it('the F06 shape: a stale reloaded line at doubled acreage is named, with the expected quantity', () => {
    expect(chemQuantityDisagreesWithRate(line(), '200')).toBe(300);
  });

  it('a line whose quantity agrees with rate x acres is silent', () => {
    expect(chemQuantityDisagreesWithRate(line(), '100')).toBeNull();
  });

  it("the gate's round-23 example — quantity typed, rate stored to 4 dp — is accepted", () => {
    // 178.31 acres, operator typed 10, the UI stores rate fmt4(10 / 178.31) = 0.0561, and
    // 0.0561 x 178.31 = 10.003191: off by 0.0032, inside 0.00005 x 178.31 = 0.0089.
    expect(chemQuantityDisagreesWithRate(line({ quantity: '10', rate_per_acre: '0.0561' }), '178.31')).toBeNull();
  });

  it('is exactly as strict as the SQL at the boundary', () => {
    // 100 acres -> tolerance 0.005. Expected 150.
    expect(chemQuantityDisagreesWithRate(line({ quantity: '150.005' }), '100')).toBeNull();
    expect(chemQuantityDisagreesWithRate(line({ quantity: '150.0051' }), '100')).toBe(150);
  });

  it('enforces the SQL absolute tolerance cap in the production predicate', () => {
    // At 3,000 acres the acreage-scaled term is 0.15, but SQL caps it at 0.1.
    expect(chemQuantityDisagreesWithRate(
      line({ quantity: '3000.1', rate_per_acre: '1' }),
      '3000',
    )).toBeNull();
    expect(chemQuantityDisagreesWithRate(
      line({ quantity: '3000.1001', rate_per_acre: '1' }),
      '3000',
    )).toBe(3000);
  });

  it('uses exact decimal arithmetic at the 0.0001 SQL boundary', () => {
    // PostgreSQL numeric sees 0.1001 - (0.0501 x 2) as exactly -0.0001, so the
    // inclusive <= tolerance comparison accepts it. Binary float overshoots the
    // boundary by ~2.86e-18 and must not make the browser refuse a valid save.
    expect(chemQuantityDisagreesWithRate(line({ quantity: '0.1001', rate_per_acre: '0.0501' }), '2')).toBeNull();

    // One ten-thousandth farther away is outside the same tolerance and stays refused.
    expect(chemQuantityDisagreesWithRate(line({ quantity: '0.1000', rate_per_acre: '0.0501' }), '2')).toBe(0.1002);
  });

  it('compares the canonical numeric values the chemical payload sends', () => {
    // buildJobChemicalsPayload sends parseFloat(rate_per_acre), not the raw input text.
    // The client mirror must therefore compare 0.0501 here, exactly as PostgreSQL does.
    expect(chemQuantityDisagreesWithRate(line({ quantity: '0.1001', rate_per_acre: '0.0501 trailing' }), '2')).toBeNull();
  });

  it('matches SQL at the boundary when total acres come from multiple decimal fields', () => {
    const fields = [{ acres_to_treat: '0.1' }, { acres_to_treat: '0.2' }];
    const acres = sumAcres(fields);
    const exactAcres = sumAcresExact(fields);
    expect(acres).toBe(0.3);
    expect(exactAcres).toBe('0.3');
    if (exactAcres == null) throw new Error('Expected a finite exact acreage total');
    expect(chemQuantityDisagreesWithRate(
      line({ quantity: '0.01493', rate_per_acre: '0.0501' }),
      exactAcres,
    )).toBeNull();
  });

  it('uses exact acreage at the lower boundary, rejecting restoration of float comparison', () => {
    // This deliberately synthetic acreage exercises distinct exact and floating-point
    // outcomes around the cap; real field totals are much smaller, but the schema has no
    // precision ceiling.
    const fields = [
      { acres_to_treat: '1000000000000000.1' },
      { acres_to_treat: '0.2' },
    ];
    const acres = sumAcres(fields);
    const exactAcres = sumAcresExact(fields);
    expect(String(acres)).not.toBe('1000000000000000.3');
    expect(exactAcres).toBe('1000000000000000.3');
    if (exactAcres == null) throw new Error('Expected a finite exact acreage total');
    expect(chemQuantityDisagreesWithRate(
      line({ quantity: '999999999.9000003', rate_per_acre: '0.000001' }),
      exactAcres,
    )).toBeNull();
    expect(chemQuantityDisagreesWithRate(
      line({ quantity: '999999999.9000002', rate_per_acre: '0.000001' }),
      exactAcres,
    )).toBe(Number('1000000000.0000003'));
  });

  it('uses exact acreage at the upper boundary, rejecting dropped exactAcres wiring', () => {
    // The complementary lower-bound test kills old Math.abs float comparison. This
    // upper side detects a caller that drops exactAcres because the Number-collapsed
    // field total moves its difference outside the 0.1 cap.
    const fields = [
      { acres_to_treat: '1000000000000000.1' },
      { acres_to_treat: '0.2' },
    ];
    const acres = sumAcres(fields);
    const exactAcres = sumAcresExact(fields);
    expect(String(acres)).not.toBe(exactAcres);
    expect(exactAcres).toBe('1000000000000000.3');
    if (exactAcres == null) throw new Error('Expected a finite exact acreage total');
    expect(chemQuantityDisagreesWithRate(
      line({ quantity: '1000000000.1000003', rate_per_acre: '0.000001' }),
      exactAcres,
    )).toBeNull();
  });

  it('uses exact acreage when the display total overflows Number', () => {
    const fields = [
      { acres_to_treat: '1e308' },
      { acres_to_treat: '1e308' },
    ];
    const acres = sumAcres(fields);
    const exactAcres = sumAcresExact(fields);
    expect(acres).toBe(Number.POSITIVE_INFINITY);
    expect(exactAcres).toBe(`2${'0'.repeat(308)}`);
    if (exactAcres == null) throw new Error('Expected a finite exact acreage total');
    expect(chemQuantityDisagreesWithRate(
      line({ quantity: '20', rate_per_acre: '1e-307' }),
      exactAcres,
    )).toBeNull();
    expect(chemQuantityDisagreesWithRate(
      line({ quantity: '1', rate_per_acre: '1e-307' }),
      exactAcres,
    )).toBe(20);
  });

  it('compares units after normalisation, so a per-acre suffix or a spelling does not hide the equal path', () => {
    expect(chemQuantityDisagreesWithRate(line({ rate_unit: 'PT/acre', unit: 'Pt' }), '200')).toBe(300);
    expect(chemQuantityDisagreesWithRate(line({ rate_unit: 'pt per acre', unit: 'pt' }), '200')).toBe(300);
  });

  it('stays silent when the units DIFFER — that path belongs to chemLineBillingHazard', () => {
    // 32 oz/ac over 100 acres = 3200 fl oz = 25 gal: correct, and NOT this helper's call.
    expect(chemQuantityDisagreesWithRate(line({ quantity: '25', rate_per_acre: '32', rate_unit: 'oz/ac', unit: 'gal' }), '100')).toBeNull();
  });

  it('stays silent when either unit is blank or unrecognised — chemUnitUnspecifiedSides owns that', () => {
    expect(chemQuantityDisagreesWithRate(line({ unit: '' }), '200')).toBeNull();
    expect(chemQuantityDisagreesWithRate(line({ rate_unit: '' }), '200')).toBeNull();
    expect(chemQuantityDisagreesWithRate(line({ rate_unit: '/ac' }), '200')).toBeNull();
  });

  it('stays silent with no usable rate or acreage (the server takes a different exit there)', () => {
    expect(chemQuantityDisagreesWithRate(line({ rate_per_acre: '' }), '200')).toBeNull();
    expect(chemQuantityDisagreesWithRate(line({ rate_per_acre: '0' }), '200')).toBeNull();
    expect(chemQuantityDisagreesWithRate(line({ rate_per_acre: 'abc' }), '200')).toBeNull();
    expect(chemQuantityDisagreesWithRate(line(), '0')).toBeNull();
    expect(chemQuantityDisagreesWithRate(line(), 'Infinity')).toBeNull();
    expect(chemQuantityDisagreesWithRate(line(), 'NaN')).toBeNull();
  });

  it('stays silent on a zero quantity — that is the ZERO_BUT_EXPECTED shape, mirrored separately', () => {
    expect(chemQuantityDisagreesWithRate(line({ quantity: '0' }), '200')).toBeNull();
  });

  it('does not gate on price or customer_supplied: the server checks every line on the equal path', () => {
    // The helper takes no price at all, so an unpriced stale line is still named.
    expect(chemQuantityDisagreesWithRate(line({ quantity: '150' }), '200')).toBe(300);
  });
});

describe('chemCalculator — F06: chemQuantityExpectedButZero mirrors CHEM_QUANTITY_ZERO_BUT_EXPECTED', () => {
  const zero = (over: Partial<{ quantity: string; rate_per_acre: string; price_per_unit_cents: string; customer_supplied: boolean }> = {}) => ({
    quantity: '0', rate_per_acre: '1.5', price_per_unit_cents: '3800', customer_supplied: false, ...over,
  });
  it('a priced line recording 0 where 150 was derivable is named', () => {
    expect(chemQuantityExpectedButZero(zero(), 100)).toBe(150);
  });
  it('exempt shapes stay silent: customer-supplied, unpriced, non-zero quantity', () => {
    expect(chemQuantityExpectedButZero(zero({ customer_supplied: true }), 100)).toBeNull();
    expect(chemQuantityExpectedButZero(zero({ price_per_unit_cents: '0' }), 100)).toBeNull();
    expect(chemQuantityExpectedButZero(zero({ price_per_unit_cents: '' }), 100)).toBeNull();
    expect(chemQuantityExpectedButZero(zero({ quantity: '150' }), 100)).toBeNull();
  });
  it("Mason's 2026-08-24 mid-entry shape (priced, acreage, NO rate yet, quantity 0) is accepted", () => {
    expect(chemQuantityExpectedButZero(zero({ rate_per_acre: '' }), 100)).toBeNull();
  });
  it('no acreage yet means nothing was expected', () => {
    expect(chemQuantityExpectedButZero(zero(), 0)).toBeNull();
  });
});

describe('chemCalculator — chemUnitUnspecifiedSides (blank units mirror CHEM_UNIT_UNSPECIFIED)', () => {
  it('flags a blank stock unit', () => {
    expect(chemUnitUnspecifiedSides('oz/ac', '')).toEqual({ stockBlank: true, rateBlank: false });
    expect(chemUnitUnspecifiedSides('oz/ac', '   ')).toEqual({ stockBlank: true, rateBlank: false });
    expect(chemUnitUnspecifiedSides('oz/ac', null)).toEqual({ stockBlank: true, rateBlank: false });
    expect(chemUnitUnspecifiedSides('oz/ac', undefined)).toEqual({ stockBlank: true, rateBlank: false });
  });

  it('flags a stock unit that is ONLY a per-acre denominator — it names nothing to price per', () => {
    for (const u of ['/ac', '/acre', '/acres', '/a', ' / ac ']) {
      expect(chemUnitUnspecifiedSides('oz/ac', u)).toEqual({ stockBlank: true, rateBlank: false });
    }
  });

  it('flags a rate whose numerator vanishes once the per-acre suffix is stripped', () => {
    expect(chemUnitUnspecifiedSides('', 'oz')).toEqual({ stockBlank: false, rateBlank: true });
    expect(chemUnitUnspecifiedSides(null, 'oz')).toEqual({ stockBlank: false, rateBlank: true });
    expect(chemUnitUnspecifiedSides('/ac', 'oz')).toEqual({ stockBlank: false, rateBlank: true });
  });

  it('flags the v4 shapes: a rate that is ONLY a denominator with no unit before it', () => {
    for (const r of ['per acre', 'per-acre', 'per ac', ' per acres', '-per acre']) {
      expect(chemUnitUnspecifiedSides(r, 'oz')).toEqual({ stockBlank: false, rateBlank: true });
    }
  });

  it('flags both sides at once', () => {
    expect(chemUnitUnspecifiedSides('', '')).toEqual({ stockBlank: true, rateBlank: true });
  });

  it('stays silent when both sides name a unit — even an UNRECOGNISED one', () => {
    expect(chemUnitUnspecifiedSides('oz/ac', 'oz')).toBeNull();
    expect(chemUnitUnspecifiedSides('oz per acre', 'lb')).toBeNull();
    expect(chemUnitUnspecifiedSides('pt/ac', 'Pt')).toBeNull();
    // Consistency, not plausibility: a PRESENT-but-unknown unit is not "blank".
    expect(chemUnitUnspecifiedSides('MG/ac', 'MG')).toBeNull();
  });

  it('does NOT treat a real unit with a per-acre suffix as blank', () => {
    expect(chemUnitUnspecifiedSides('oz per acre', 'oz')).toBeNull();
    expect(chemUnitUnspecifiedSides('fl oz/ac', 'fl oz')).toBeNull();
  });
});

describe('unitHasCharacterSaveJobRefuses (mirror of save_job, KI-16)', () => {
  it('passes plain units and the characters save_job folds, flags the ones it does not', () => {
    for (const ok of ['oz', 'pt/ac', 'fl. oz', 'Gal', `o${String.fromCharCode(0x200b)}z`, `fl${String.fromCharCode(0x00a0)}oz`, '', null]) {
      expect(unitHasCharacterSaveJobRefuses(ok)).toBe(false);
    }
    for (const bad of [`o${String.fromCharCode(0x00ad)}z/ac`, `fl${String.fromCharCode(0x2007)}oz`, `o${String.fromCharCode(0x2060)}z`, `oz${String.fromCharCode(0x2215)}cwt`, 'oz	ac']) {
      expect(unitHasCharacterSaveJobRefuses(bad)).toBe(true);
    }
  });
});

describe('a total with more than 4 decimals and a new line unit', () => {
  const typed = (quantity: string, unit: string) => ({ rate_per_acre: '', rate_unit: '', quantity, unit, driver: 'qty' as const });
  it('MONEY: is cleared when the new unit would round it, never quietly made valid', () => {
    expect(applyChemUnitEdit(typed('1.00015', 'qt'), 'unit', 'Gal', '40', 'liquid')).toMatchObject({ quantity: '', driver: undefined });
  });
  it('is kept when the new unit holds it exactly, and 4 decimals or fewer still convert', () => {
    expect(applyChemUnitEdit(typed('0.00395', 'Gal'), 'unit', 'fl oz', '40', 'liquid').quantity).toBe('0.5056');
    expect(applyChemUnitEdit(typed('1.00020', 'qt'), 'unit', 'Gal', '40', 'liquid').quantity).toBe('0.2501');
  });
});

describe('chemCalculator — job lines counted in the stock unit (contract 2026-12-22)', () => {
  it('only says a total was counted in the rate unit when it is rate × acres in that unit', () => {
    const line = (quantity: string, acres: number) => chemLineBillingHazard({ quantity, rate_per_acre: '32', rate_unit: 'fl oz', unit: 'Gal' }, acres, 'liquid');
    expect(line('2560', 80)).toMatchObject({ hazard: true, reason: 'rate_unit' });
    // 20 Gal was right for 80 acres. On 40 acres it does not match, but it was never counted in ounces.
    expect(line('20', 80).hazard).toBe(false);
    expect(line('20', 40)).toMatchObject({ hazard: true, reason: 'mismatch' });
    // A small number near rate × acres is still not rate × acres.
    expect(chemLineBillingHazard({ quantity: '0.05', rate_per_acre: '0.1', rate_unit: 'fl oz', unit: 'Gal' }, 1, 'liquid'))
      .toMatchObject({ hazard: true, reason: 'mismatch' });
    // Large acreage does not widen it without limit.
    expect(chemLineBillingHazard({ quantity: '5000.2', rate_per_acre: '1', rate_unit: 'fl oz', unit: 'Gal' }, 5000, 'liquid'))
      .toMatchObject({ hazard: true, reason: 'mismatch' });
  });

  it('STOCK: a total too small for the new line unit goes blank, never 0', () => {
    const tiny = row({ rate_unit: 'fl oz/ac', unit: 'fl oz', quantity: '0.0001', rate_per_acre: '0.0001', driver: 'qty' });
    expect(applyChemUnitEdit(tiny, 'unit', 'Gal', '1', 'liquid')).toMatchObject({ quantity: '', rate_per_acre: '' });
    expect(applyChemUnitEdit({ ...tiny, driver: undefined }, 'unit', 'Gal', '1', 'liquid').quantity).toBe('');
    expect(applyChemUnitEdit({ ...tiny, quantity: '0' }, 'unit', 'Gal', '1', 'liquid').quantity).toBe('0');
  });

  it('refuses a unit the invoice could not convert to the stock unit, with or without a product form', () => {
    expect(stockUnitDefect('Ea', { inventory_unit: 'Unit' }, null)).toMatch(/cannot be converted to Unit/);
    expect(stockUnitDefect('MG', { inventory_unit: 'Lb' }, 'dry')).toMatch(/cannot be converted to Lb/);
    expect(stockUnitDefect('Unit', { inventory_unit: 'Unit' }, null)).toBeNull();
    expect(stockUnitDefect('fl oz', { inventory_unit: 'Gal' }, null)).toBeNull();
    expect(stockUnitDefect('Dry oz', { inventory_unit: 'Lb' }, 'dry')).toBeNull();
    expect(stockUnitDefect('Gal', undefined, 'liquid')).toBeNull();
    expect(stockUnitDefect('Gal', { inventory_unit: null }, 'liquid')).toMatch(/no Inventory Unit/);
  });

  it('says to add the fields, not that the total is wrong, when the job has no acres', () => {
    const hazard = chemLineBillingHazard({ quantity: '20', rate_per_acre: '32', rate_unit: 'fl oz', unit: 'Gal' }, 0, 'liquid');
    expect(hazard).toMatchObject({ hazard: true, reason: 'no_acres' });
    expect(chemHazardText(hazard, '20', 'Gal')).toMatch(/no acres\. Add the fields treated/);
    expect(chemHazardText(hazard, '20', 'Gal')).not.toMatch(/does not match|too much/);
  });
  it('STOCK: fewer acres name the amount the rate calls for, and never offer the old total as a plain fix', () => {
    // A quote-made 10 Gal at 1 pt/ac on 80 acres, cut to 20 acres: the rate now calls for 2.5 Gal.
    const hazard = chemLineBillingHazard({ quantity: '10', rate_per_acre: '1', rate_unit: 'pt/ac', unit: 'Gal' }, '20', 'liquid');
    expect(hazard).toMatchObject({ hazard: true, reason: 'mismatch', rateTotal: '2.5' });
    const text = chemHazardText(hazard, '10', 'Gal');
    expect(text).toMatch(/does not match its rate on these acres, which calls for 2\.5 Gal\./);
    expect(text).toMatch(/Re-type the rate per acre/);
    expect(text).toMatch(/Re-type the total only if 10 Gal is what will really be applied, because that changes the rate per acre\./);
  });
  it.each([
    ['ounces billed as gallons', '2560', '32', 'fl oz/ac', '80'],
    ['a quote-made 10 Gal cut to 10 acres, where 1 pt/ac also reads 10', '10', '1', 'pt/ac', '10'],
  ])('MONEY: a total that reads as the rate\'s own unit is never told to re-type the total: %s', (_case, quantity, rate_per_acre, rate_unit, acres) => {
    const hazard = chemLineBillingHazard({ quantity, rate_per_acre, rate_unit, unit: 'Gal' }, acres, 'liquid');
    expect(hazard).toMatchObject({ hazard: true, reason: 'rate_unit' });
    expect(chemHazardText(hazard, quantity, 'Gal')).toMatch(/Re-type the rate per acre/);
    expect(chemHazardText(hazard, quantity, 'Gal')).not.toMatch(/re-type the total/i);
  });
  it('a dry product in fluid ounces is told to use weights, not to re-type the same units', () => {
    const hazard = chemLineBillingHazard({ quantity: '20', rate_per_acre: '32', rate_unit: 'fl oz', unit: 'Lb' }, 0, 'dry');
    expect(hazard).toMatchObject({ hazard: true, billedRatio: null, reason: 'fluid_on_dry' });
    expect(chemHazardText(hazard, '20', 'Lb')).toMatch(/dry product.*Pick weights/);
    expect(chemHazardText(hazard, '20', 'Lb')).not.toMatch(/counted in|Re-type/);
  });
  it.each(['fl oz/ac', 'fl oz per ac', 'fl oz per acre', 'fl oz per acres', 'fl oz per a', 'fl oz-per-acre'])('converts every per-acre spelling save_job accepts: %s', (unit) => {
    expect(chemUnitSizes(unit, 'Gal', 'liquid')).toEqual({ from: 1, to: 128 });
    expect(chemUnitSizes('oz per cwt', 'Gal', 'liquid')).toBeNull();
  });

  it('does not convert a dry ounce on a product that is not dry, even on both sides', () => {
    expect(chemUnitSizes('Dry oz/ac', 'Dry oz', 'liquid')).toBeNull();
    expect(chemUnitSizes('Dry oz/ac', 'Lb', 'liquid')).toBeNull();
    expect(chemUnitSizes('Dry oz/ac', 'Dry oz', 'dry')).toEqual({ from: 1, to: 1 });
  });

  const gal = (over: Partial<ChemCalcRow> = {}): ChemCalcRow => row({ rate_unit: 'fl oz/ac', unit: 'Gal', ...over });

  it('carries a typed rate into gallons and a typed total back into the rate', () => {
    expect(applyChemEdit(gal({ rate_per_acre: '32' }), 'rate_per_acre', '32', '80', 'liquid'))
      .toMatchObject({ quantity: '20', driver: 'rate' });
    expect(applyChemEdit(gal({ quantity: '20' }), 'quantity', '20', '80', 'liquid'))
      .toMatchObject({ rate_per_acre: '32', driver: 'qty' });
    expect(applyChemEdit(row({ rate_per_acre: '32', rate_unit: 'Dry oz/ac', unit: 'Lb' }), 'rate_per_acre', '32', '100', 'dry').quantity)
      .toBe('200');
  });
  it('follows the acres in the line unit, holding a typed total', () => {
    expect(recomputeChemRowForAcres(gal({ rate_per_acre: '32', quantity: '20', driver: 'rate' }), '160', 'liquid').quantity).toBe('40');
    expect(recomputeChemRowForAcres(gal({ rate_per_acre: '32', quantity: '20', driver: 'qty' }), '160', 'liquid'))
      .toMatchObject({ quantity: '20', rate_per_acre: '16' });
  });
  it('rounds a tie like PostgreSQL, which floating point does not', () => {
    // 1.005 × 0.01 = 0.01005 exactly, so numeric rounds up.
    expect(applyChemEdit(row({ rate_per_acre: '1.005' }), 'rate_per_acre', '1.005', '0.01').quantity).toBe('0.0101');
    // The acres are the exact sum of the fields: 0.5 × 0.3 = 0.15.
    expect(applyChemEdit(row({ rate_per_acre: '0.5' }), 'rate_per_acre', '0.5', sumAcresExact([{ acres_to_treat: '0.1' }, { acres_to_treat: '0.2' }])!).quantity).toBe('0.15');
  });
  it('clearing the typed side clears the side worked out from it', () => {
    expect(applyChemEdit(gal({ rate_per_acre: '', quantity: '20', driver: 'rate' }), 'rate_per_acre', '', '80', 'liquid'))
      .toMatchObject({ quantity: '', driver: undefined });
    expect(applyChemEdit(gal({ rate_per_acre: '32', quantity: '', driver: 'qty' }), 'quantity', '', '80', 'liquid'))
      .toMatchObject({ rate_per_acre: '', driver: undefined });
  });
  it('leaves the worked-out side blank when the units do not convert', () => {
    for (const [rateUnit, unit, form] of [
      ['lb/ac', 'Gal', 'liquid'], ['Dry oz/ac', 'Gal', 'liquid'], ['fl oz/ac', 'Lb', 'dry'], ['fl oz/ac', 'fl oz', 'dry'],
      ['', 'Gal', 'liquid'], ['fl oz/ac', '', 'liquid'], ['pt/ac', 'Gal', null], ['oz/ac', 'Lb', 'seed'],
      ['constructor', 'Gal', 'liquid'], ['oz/100 gal', 'Gal', 'liquid'], ['oz/ac', 'Gal/ac', 'liquid'],
    ] as const) {
      expect(chemUnitSizes(rateUnit, unit, form)).toBeNull();
      expect(applyChemEdit(row({ rate_per_acre: '32', quantity: '20', rate_unit: rateUnit, unit }), 'rate_per_acre', '32', '80', form).quantity).toBe('');
    }
    expect(chemUnitSizes('Bag', 'Bag', 'seed')).toEqual({ from: 1, to: 1 });
  });

  describe('changing a unit never re-labels a number', () => {
    const typedRate = gal({ rate_per_acre: '32', quantity: '20', driver: 'rate' });
    const typedTotal = gal({ rate_per_acre: '32', quantity: '20', driver: 'qty' });
    const unknown = gal({ rate_per_acre: '32', quantity: '20' });
    it('rate unit: a typed rate clears with its total', () => {
      expect(applyChemUnitEdit(typedRate, 'rate_unit', 'pt/ac', '80', 'liquid'))
        .toMatchObject({ rate_unit: 'pt/ac', rate_per_acre: '', quantity: '', driver: undefined });
    });
    it('rate unit: a typed total stays and gives the rate again', () => {
      expect(applyChemUnitEdit(typedTotal, 'rate_unit', 'pt/ac', '80', 'liquid')).toMatchObject({ rate_per_acre: '2', quantity: '20', driver: 'qty' });
      expect(applyChemUnitEdit(typedTotal, 'rate_unit', 'pt/ac', '0', 'liquid')).toMatchObject({ rate_per_acre: '', quantity: '20', driver: 'qty' });
    });
    it('rate unit: with no known side the total stays and the rate clears', () => {
      expect(applyChemUnitEdit(unknown, 'rate_unit', 'pt/ac', '80', 'liquid')).toMatchObject({ rate_per_acre: '', quantity: '20' });
    });
    it('another spelling of the same measure changes only the label', () => {
      expect(applyChemUnitEdit(typedRate, 'rate_unit', 'oz/ac', '80', 'liquid')).toEqual({ ...typedRate, rate_unit: 'oz/ac' });
      expect(applyChemUnitEdit(typedRate, 'unit', 'gallon', '80', 'liquid')).toEqual({ ...typedRate, unit: 'gallon' });
    });
    it('naming a blank rate unit keeps the rate and works out the total', () => {
      expect(applyChemUnitEdit(gal({ rate_unit: '', rate_per_acre: '32', quantity: '', driver: 'rate' }), 'rate_unit', 'fl oz/ac', '40', 'liquid'))
        .toMatchObject({ rate_per_acre: '32', quantity: '10', driver: 'rate' });
    });
    it('choosing blank clears the number that unit described', () => {
      expect(applyChemUnitEdit(typedRate, 'rate_unit', '', '80', 'liquid')).toMatchObject({ rate_per_acre: '', quantity: '' });
      expect(applyChemUnitEdit(typedTotal, 'unit', '', '80', 'liquid')).toMatchObject({ rate_per_acre: '', quantity: '' });
    });
    it('line unit: a typed rate gives the total again; any other total is converted', () => {
      expect(applyChemUnitEdit(typedRate, 'unit', 'Qt', '80', 'liquid')).toMatchObject({ rate_per_acre: '32', quantity: '80' });
      expect(applyChemUnitEdit(typedTotal, 'unit', 'Qt', '80', 'liquid')).toMatchObject({ rate_per_acre: '32', quantity: '80', driver: 'qty' });
      expect(applyChemUnitEdit(unknown, 'unit', 'Qt', '80', 'liquid')).toMatchObject({ rate_per_acre: '32', quantity: '80' });
      expect(applyChemUnitEdit(gal({ unit: 'fl oz', quantity: '1', driver: 'qty' }), 'unit', 'Gal', '80', 'liquid').quantity).toBe('0.0078');
      expect(applyChemUnitEdit(typedTotal, 'unit', 'Lb', '80', 'liquid')).toMatchObject({ rate_per_acre: '', quantity: '' });
    });
  });

  // Read from PostgreSQL 2026-12-23: round(field_app_priced_quantity(rate * acres, from, to, form), 4); '' = NULL.
  // Columns: 0.5 on 78.31 ac, 1.005 on 0.1 ac, 22 on 33 ac, 9.6 on 5,000 ac.
  it.each([
    ['liquid', 'fl oz', 'Gal', ['0.3059', '0.0008', '5.6719', '375']],
    ['liquid', 'pt', 'Gal', ['4.8944', '0.0126', '90.75', '6000']],
    ['liquid', 'qt', 'Gal', ['9.7888', '0.0251', '181.5', '12000']],
    ['liquid', 'Gal', 'fl oz', ['5011.84', '12.864', '92928', '6144000']],
    ['liquid', 'Dry oz', 'Gal', ['', '', '', '']],
    ['dry', 'Dry oz', 'Lb', ['2.4472', '0.0063', '45.375', '3000']],
    ['dry', 'oz', 'Lb', ['2.4472', '0.0063', '45.375', '3000']],
    ['dry', 'Lb', 'ton', ['0.0196', '0.0001', '0.363', '24']],
    ['dry', 'fl oz', 'Lb', ['', '', '', '']],
    ['dry', 'g', 'Lb', ['', '', '', '']],
    ['dry', 'Lb', 'g', ['', '', '', '']],
    ['dry', 'g', 'g', ['39.155', '0.1005', '726', '48000']],
    ['seed', 'Unit', 'Unit', ['39.155', '0.1005', '726', '48000']],
    ['seed', 'Bag', 'Unit', ['', '', '', '']],
    ['each', 'ea', 'ea', ['39.155', '0.1005', '726', '48000']],
  ] as const)('gives the total PostgreSQL gives: %s %s to %s', (form, from, to, want) => {
    const got = ([['0.5', '78.31'], ['1.005', '0.1'], ['22', '33'], ['9.6', '5000']] as const).map(([rate, acres]) =>
      applyChemEdit(row({ rate_per_acre: rate, rate_unit: from, unit: to }), 'rate_per_acre', rate, acres, form).quantity);
    expect(got).toEqual([...want]);
  });

  it('rounds like exact integer arithmetic over every unit pair, and a typed total survives', () => {
    const units = { liquid: ['fl oz', 'pt', 'qt', 'Gal'], dry: ['Dry oz', 'oz', 'Lb', 'ton'] } as const;
    const size: Record<string, bigint> = { 'fl oz': 1n, pt: 16n, qt: 32n, Gal: 128n, 'Dry oz': 1n, oz: 1n, Lb: 16n, ton: 32000n };
    // A second, integer-only formula; the values PostgreSQL itself gives are pinned in the test above.
    const scaled = (text: string) => BigInt(Math.round(Number(text) * 10000));
    for (const form of ['liquid', 'dry'] as const) {
      for (const from of units[form]) for (const to of units[form]) {
        for (const rate of ['0.5', '1.005', '9.6', '32', '128']) for (const acres of ['0.1', '78.31', '80', '5000']) {
          const top = scaled(rate) * scaled(acres) * size[from];
          const bottom = 10000n * size[to];
          const want = Number((2n * top + bottom) / (2n * bottom)) / 10000;
          const got = applyChemEdit(row({ rate_per_acre: rate, rate_unit: from, unit: to }), 'rate_per_acre', rate, acres, form);
          expect(Number(got.quantity), `${rate} ${from} x ${acres} -> ${to}`).toBe(want);
          // The same total typed instead: it stays, and the rate worked out from it is one the save accepts.
          const typed = applyChemEdit({ ...got, rate_per_acre: '', quantity: got.quantity }, 'quantity', got.quantity, acres, form);
          expect(typed.quantity).toBe(got.quantity);
          if (Number(typed.rate_per_acre) > 0 && Number(acres) <= 2000) {
            const priced = { ...typed, price_per_unit_cents: '100', cost_per_unit_cents: '0' };
            expect(chemLineBillingHazard(priced, Number(acres), form).hazard, `${got.quantity} ${to} typed over ${acres} at ${from}`).toBe(false);
            expect(chemQuantityDisagreesWithRate(typed, acres)).toBeNull();
          }
        }
      }
    }
  });

  describe('chemLineEntryDefect', () => {
    const line = (over: object = {}) => ({ ...gal({ rate_per_acre: '32', quantity: '20', driver: 'rate' }), price_per_unit_cents: '2700', ...over });
    const defect = (over: object, acres = '80') => chemLineEntryDefect(line(over), acres, 'liquid', 'fl oz/ac');
    it('accepts a good line, one with no fields yet, and a customer-supplied one', () => {
      expect(defect({})).toBeNull();
      expect(defect({ quantity: '0' }, '0')).toBeNull();
      expect(defect({ quantity: '0.0001', price_per_unit_cents: '1', customer_supplied: true })).toBeNull();
    });
    it('a priced line the customer supplied still needs a rate and acres, as the save does', () => {
      expect(defect({ rate_per_acre: '', driver: 'qty', customer_supplied: true })).toMatch(/no rate per acre/);
      expect(defect({ customer_supplied: true }, '0')).toMatch(/no acres.*or clear the price/);
      expect(defect({}, '0')).toMatch(/Add the fields treated$/);
      expect(defect({ price_per_unit_cents: '', customer_supplied: true }, '0')).toBeNull();
    });
    it('names a rate with no unit, showing the number and the usual unit', () => {
      expect(defect({ rate_unit: '', quantity: '' })).toMatch(/rate of 32 has no unit.*usually uses fl oz\/ac/);
      expect(defect({ rate_unit: '', quantity: '', customer_supplied: true })).toMatch(/has no unit/);
    });
    it('refuses what the line cannot hold', () => {
      expect(defect({ rate_unit: 'lb/ac', quantity: '' })).toMatch(/cannot be converted/);
      expect(defect({ rate_per_acre: '0.00001' })).toMatch(/rate has more than 4/);
      expect(defect({ quantity: '20.00001' })).toMatch(/quantity has more than 4/);
      expect(defect({ rate_per_acre: '32.50000' })).toBeNull();
      expect(defect({ rate_per_acre: '0.0001', quantity: '0' })).toMatch(/too small to record in Gal/);
      expect(defect({ driver: 'qty', rate_per_acre: '0', quantity: '1' })).toMatch(/too small to record in fl oz/);
      expect(defect({ quantity: '0.0001', price_per_unit_cents: '2700' })).toMatch(/\$0\.00/);
      expect(defect({ quantity: '0.0002', price_per_unit_cents: '2500' })).toBeNull(); // exactly half a cent bills 1¢
    });
    it('refuses a priced total the server has nothing to check against', () => {
      expect(defect({ driver: undefined, rate_per_acre: '' })).toMatch(/no rate per acre/);
      expect(defect({ driver: 'qty', rate_per_acre: '' }, '0')).toMatch(/no acres/);
      expect(defect({ driver: undefined, rate_per_acre: '', price_per_unit_cents: '0' })).toBeNull();
    });
    it('a typed exponent cannot freeze the page', () => {
      expect(defect({ rate_per_acre: '1e-9999999' })).toMatch(/no rate per acre/);
      expect(applyChemEdit(gal({ rate_per_acre: '1e-9999999' }), 'rate_per_acre', '1e-9999999', '80', 'liquid')).toBeDefined();
    });
  });

  it('with no fields yet, a rate cleared and typed again has a total of 0, not blank, and fills in later', () => {
    const cleared = applyChemEdit(gal({ rate_per_acre: '', quantity: '0', driver: 'rate' }), 'rate_per_acre', '', '0', 'liquid');
    const again = applyChemEdit({ ...cleared, rate_per_acre: '24' }, 'rate_per_acre', '24', '0', 'liquid');
    expect(again).toMatchObject({ quantity: '0', driver: 'rate' });
    expect(recomputeChemRowForAcres(again, '80', 'liquid').quantity).toBe('15');
    const newUnit = applyChemUnitEdit(gal({ rate_per_acre: '32', quantity: '0', driver: 'rate' }), 'rate_unit', 'pt/ac', '0', 'liquid');
    expect(applyChemEdit({ ...newUnit, rate_per_acre: '2' }, 'rate_per_acre', '2', '0', 'liquid').quantity).toBe('0');
  });

  it('a total whose Unit was cleared is refused, also on a line the customer supplied', () => {
    const row = gal({ rate_per_acre: '', quantity: '20', unit: '', driver: 'qty' });
    expect(chemLineEntryDefect({ ...row, customer_supplied: true }, '80', 'liquid')).toMatch(/its total of 20 has no unit/);
    expect(chemLineEntryDefect({ ...row, quantity: '0', customer_supplied: true }, '80', 'liquid')).toBeNull();
  });

  describe('invoiceRoundingDefect', () => {
    // 0.0162 and 0.004 fl oz at 31 cents are refused by _job_transfer_line_price itself (JOB_LINE_ROUNDING); 0.5 at 4 cents bills.
    const ounces = (quantity: string, price: string) => invoiceRoundingDefect({ unit: 'fl oz', quantity, price_per_unit_cents: price }, 'Gal', 'liquid');
    it('MONEY: refuses a line worth a cent here and nothing once the invoice converts it', () => {
      expect(zeroAmountDefect('31', '0.0162')).toBeNull(); // 0.5022 cents as typed
      expect(ounces('0.0162', '31')).toMatch(/bills it as 0\.0001 Gal, which comes to \$0\.00/);
      expect(ounces('0.5', '1')).toMatch(/bills it as 0\.0039 Gal, which comes to \$0\.00/);
      expect(ounces('0.004', '31')).toMatch(/under 0\.0001 Gal/);
      expect(ounces('0.004', '0')).toMatch(/under 0\.0001 Gal/);
    });
    it('MONEY: refuses a price that whole cents per stock unit would move by over 50 cents', () => {
      const quarts = (price: string, quantity = '100') => invoiceRoundingDefect({ unit: 'Gal', quantity, price_per_unit_cents: price }, 'qt', 'liquid');
      expect(quarts('2701')).toMatch(/change this line by more than \$0\.50\. Set the Unit to qt/); // $2,701 becomes $2,700
      expect(quarts('2700')).toBeNull();
      expect(quarts('2701', '50')).toBeNull(); // exactly 50 cents is allowed
      expect(quarts('2701', '50.01')).toMatch(/more than \$0\.50/); // 50.01 cents, which is 50 once rounded
    });
    it('MONEY: a product with no form is judged as the liquid the database takes it for', () => {
      expect(invoiceRoundingDefect({ unit: 'fl oz', quantity: '0.5', price_per_unit_cents: '1' }, 'Gal', null)).toMatch(/comes to \$0\.00/);
      expect(chemLineCostNotice({ unit: 'fl oz', quantity: '100', price_per_unit_cents: '1', customer_supplied: false },
        { current_cost: 30, inventory_unit: 'Gal', product_form: null })).toBe('below_cost');
      expect(chemLineCostNotice({ unit: 'Dry oz', quantity: '10', price_per_unit_cents: '1', customer_supplied: false },
        { current_cost: 2, inventory_unit: 'Dry oz', product_form: null })).toBe('below_cost');
    });
    it('MONEY: a stock unit is accepted only in a spelling the invoice reads', () => {
      const ok = (unit: string, stock: string, form: 'liquid' | 'dry' | 'seed' | 'each') => stockUnitDefect(unit, { inventory_unit: stock }, form) === null;
      for (const [unit, form] of [['Gal', 'liquid'], ['qt', 'liquid'], ['Lb', 'dry'], ['oz', 'dry'], ['Dry oz', 'dry'], ['g', 'dry'], ['Unit', 'seed'], ['ea', 'each']] as const) {
        expect(ok(unit, unit, form), unit).toBe(true);
      }
      expect(ok('fl. oz', 'Gal', 'liquid')).toBe(true);
      expect(ok('gallons', 'Gal', 'liquid')).toBe(true);
      expect(stockUnitDefect('Grams', { inventory_unit: 'Grams' }, 'dry')).toMatch(/cannot read its product's Inventory Unit, Grams/);
    });
    it('MONEY: refuses a saved line already in the stock unit that the invoice rounds to nothing', () => {
      const gallons = (quantity: string, price = '20000') => invoiceRoundingDefect({ unit: 'Gal', quantity, price_per_unit_cents: price }, 'Gal', 'liquid');
      expect(zeroAmountDefect('20000', '0.00004')).toBeNull(); // 0.8 cents as saved
      expect(gallons('0.00004')).toMatch(/under 0\.0001 Gal/);
      expect(gallons('0.00014', '4000')).toMatch(/bills it as 0\.0001 Gal, which comes to \$0\.00/);
      expect(gallons('5.123456')).toBeNull();
    });
    it('leaves alone what the invoice can bill, and what other checks own', () => {
      expect(ounces('0.5', '4')).toBeNull();
      expect(ounces('2560', '21')).toBeNull();
      expect(ounces('2560', '0')).toBeNull();
      expect(invoiceRoundingDefect({ unit: 'Gal', quantity: '0.0001', price_per_unit_cents: '1' }, 'gallon', 'liquid')).toBeNull();
      expect(invoiceRoundingDefect({ unit: 'Lb', quantity: '1', price_per_unit_cents: '1' }, 'Gal', 'liquid')).toBeNull();
    });
  });

  describe('chemLineCostNotice', () => {
    const product = { current_cost: 1, inventory_unit: 'Dry oz', product_form: 'dry' as const, no_cost_item: false };
    const lb = (price: string) => ({ unit: 'Lb', price_per_unit_cents: price, customer_supplied: false });
    it('compares exactly, in the stock unit', () => {
      expect(chemLineCostNotice(lb('1599'), product)).toBe('below_cost');
      expect(chemLineCostNotice(lb('1600'), product)).toBeNull();
    });
    it('says nothing while the line has no amount, which the invoice skips', () => {
      expect(chemLineCostNotice({ ...lb('1'), quantity: '0' }, product)).toBeNull();
      expect(chemLineCostNotice({ ...lb('1'), quantity: '2' }, product)).toBe('below_cost');
    });
    it('names a cost the invoice refuses', () => {
      for (const current_cost of [null, -1, 1.005, 0]) {
        expect(chemLineCostNotice(lb('1600'), { ...product, current_cost })).toBe('no_usable_cost');
      }
      expect(chemLineCostNotice(lb('1600'), { ...product, current_cost: 0, no_cost_item: true })).toBeNull();
    });
    it('says nothing for a customer-supplied line, an unread cost, or a blank price', () => {
      expect(chemLineCostNotice({ ...lb('1'), customer_supplied: true }, product)).toBeNull();
      expect(chemLineCostNotice(lb('1'), { ...product, current_cost: undefined })).toBeNull();
      expect(chemLineCostNotice(lb(''), product)).toBeNull();
      expect(chemLineCostNotice(lb('1'), undefined)).toBeNull();
    });
  });

  it('the stock unit is the inventory unit, then the pack unit', () => {
    expect(productStockUnit({ inventory_unit: 'Gal', unit_size: 'pt' })).toBe('Gal');
    expect(productStockUnit({ inventory_unit: ' ', unit_size: 'pt' })).toBe('pt');
    expect(productStockUnit(undefined)).toBe('');
  });
});
