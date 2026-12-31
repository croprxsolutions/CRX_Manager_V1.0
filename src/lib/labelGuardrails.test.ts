import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  normalizeRateUnit,
  compareMixToMaxRates,
  compareToMaxRate,
  overLabelRateText,
  phiHarvestWarning,
  formatRei,
  formatPhi,
  needsOverride,
} from './labelGuardrails';

describe('normalizeRateUnit', () => {
  it('folds invisible characters as the SQL normalize_rate_unit does (KI-16)', () => {
    const c = (n: number) => String.fromCharCode(n);
    expect(normalizeRateUnit(`oz${c(0x200b)}`)).toBe('oz');
    expect(normalizeRateUnit(`${c(0xfeff)}Gal${c(0x00a0)}`)).toBe('gal');
    expect(normalizeRateUnit(`fl${c(0x00a0)}oz`)).toBe('oz');
    expect(normalizeRateUnit(`l${c(0x00ad)}b${c(0x2060)}/ac`)).toBe('lb');
    expect(normalizeRateUnit(`fl${c(0x202f)}oz`)).toBe('oz');
    expect(normalizeRateUnit(c(0x200c) + c(0x200d))).toBeNull();
    // A non-acre denominator is still kept whole.
    expect(normalizeRateUnit(`oz/${c(0x200b)}cwt`)).toBe('oz/cwt');
  });

  it('folds tabs and line breaks as a space and maps dotted fl. oz to fl oz, as the SQL does (KI-16)', () => {
    expect(normalizeRateUnit('fl\toz/ac')).toBe('oz');
    expect(normalizeRateUnit('pt\r\n/ac')).toBe('pt');
    expect(normalizeRateUnit('\t\n')).toBeNull();
    for (const dotted of ['fl. oz', 'fl.oz', 'fl oz.', 'fl. oz.', 'fl.oz.', 'floz.', 'FL. OZ/ac', 'fl. oz per acre']) {
      expect(normalizeRateUnit(dotted)).toBe('fl oz');
    }
    // Undotted spellings keep their existing output.
    expect(normalizeRateUnit('fl oz')).toBe('oz');
    expect(normalizeRateUnit('floz')).toBe('oz');
    expect(normalizeRateUnit('fl. oz/cwt')).toBe('fl. oz/cwt');
  });

  it('folds every character JS trim() treats as whitespace, anywhere in the unit, as the SQL fold does (KI-16)', () => {
    // The same 23 codes 20270101000000's unit_fold_invisible maps to a space (its postflight checks each one).
    const codes = [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005,
      0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000];
    for (const code of codes) {
      const c = String.fromCharCode(code);
      expect(normalizeRateUnit(`${c}pt${c}/ac${c}`)).toBe('pt');
      expect(normalizeRateUnit(`fl${c}oz`)).toBe('oz');
      expect(normalizeRateUnit(`oz/${c}cwt`)).toBe('oz/ cwt');
      expect(normalizeRateUnit(c)).toBeNull();
    }
  });

  it('lowercases, trims, and strips a per-acre suffix', () => {
    expect(normalizeRateUnit('OZ/acre')).toBe('oz');
    expect(normalizeRateUnit('  pt/ac ')).toBe('pt');
    expect(normalizeRateUnit('gal per acre')).toBe('gal');
    expect(normalizeRateUnit('lb/a')).toBe('lb');
  });
  it('canonicalizes synonyms so equivalent spellings match', () => {
    expect(normalizeRateUnit('ounce')).toBe('oz');
    expect(normalizeRateUnit('fl oz')).toBe('oz');
    expect(normalizeRateUnit('gallons')).toBe('gal');
    expect(normalizeRateUnit('pounds')).toBe('lb');
  });
  it('returns null for blank/empty input', () => {
    expect(normalizeRateUnit('')).toBeNull();
    expect(normalizeRateUnit('   ')).toBeNull();
    expect(normalizeRateUnit(null)).toBeNull();
    expect(normalizeRateUnit(undefined)).toBeNull();
  });
  it('keeps an unknown token as-is (so two identical unknowns still match)', () => {
    expect(normalizeRateUnit('widgets')).toBe('widgets');
    expect(normalizeRateUnit('WIDGETS/acre')).toBe('widgets');
  });
  it('keeps a NON-acre denominator whole so it never collapses to a bare unit', () => {
    // 'L/ha' must NOT normalize to 'l' (which would falsely match a per-acre 'l' rate).
    expect(normalizeRateUnit('L/ha')).toBe('l/ha');
    expect(normalizeRateUnit('fl oz/100 gal')).toBe('fl oz/100 gal');
    expect(normalizeRateUnit('oz/1000 sq ft')).toBe('oz/1000 sq ft');
  });
});

describe('compareToMaxRate — non-acre denominator safety', () => {
  it('does NOT compare a per-acre rate against a per-hectare max (cannot_compare)', () => {
    // rate is 5 oz/acre, max is 2 L/ha — different denominators, must not flag.
    expect(compareToMaxRate(5, 'oz/acre', 2, 'L/ha').status).toBe('cannot_compare');
    // and a per-hectare rate vs a per-hectare max DOES compare (same whole token).
    expect(compareToMaxRate(5, 'L/ha', 2, 'L/ha').status).toBe('over');
  });
});

describe('compareToMaxRate', () => {
  it('flags an over-label rate when units match (the headline case)', () => {
    const r = compareToMaxRate(5, 'oz/acre', 2, 'oz/acre');
    expect(r.status).toBe('over');
    expect(r.rate).toBe(5);
    expect(r.maxRate).toBe(2);
    expect(r.comparedUnit).toBe('oz');
  });
  it('does NOT flag a within-label rate', () => {
    expect(compareToMaxRate(2, 'oz/acre', 2, 'oz/acre').status).toBe('within'); // at the max = within
    expect(compareToMaxRate(1, 'oz', 2, 'oz').status).toBe('within');
  });
  it('returns no_label_max when the product has no max on file (graceful, never blocks)', () => {
    expect(compareToMaxRate(5, 'oz/acre', null, null).status).toBe('no_label_max');
    expect(compareToMaxRate(5, 'oz/acre', 0, 'oz/acre').status).toBe('no_label_max');
    expect(compareToMaxRate(5, 'oz/acre', undefined, undefined).status).toBe('no_label_max');
  });
  it('UNIT SAFETY: never flags over-rate when units differ (no false positive)', () => {
    // 5 oz/acre vs a 2 pt/acre max — numerically 5 > 2 but the units differ, so we must NOT flag.
    const r = compareToMaxRate(5, 'oz/acre', 2, 'pt/acre');
    expect(r.status).toBe('cannot_compare');
  });
  it('UNIT SAFETY: cannot_compare when either unit is missing', () => {
    expect(compareToMaxRate(5, '', 2, 'oz').status).toBe('cannot_compare');
    expect(compareToMaxRate(5, 'oz', 2, null).status).toBe('cannot_compare');
    expect(compareToMaxRate(5, null, 2, 'oz').status).toBe('cannot_compare');
  });
  it('compares equal across synonym/suffix spellings (oz vs OUNCE/acre)', () => {
    expect(compareToMaxRate(5, 'oz', 2, 'OUNCE/acre').status).toBe('over');
    expect(compareToMaxRate(1, 'gallons', 2, 'gal/acre').status).toBe('within');
  });
  it('MONEY: checks a rate in every per-acre spelling the calculator accepts', () => {
    for (const unit of ['fl oz-per-acre', 'FL OZ - per - ac', 'fl oz per a', 'fl. oz-per-acres']) {
      expect(compareToMaxRate(32, unit, 16, 'fl oz/ac', 'liquid').status, unit).toBe('over');
      expect(compareToMaxRate(1, 'pt/ac', 15, unit, 'liquid').status, unit).toBe('over');
    }
    expect(compareToMaxRate(3, 'Unit-per-acre', 2, 'unit/ac', 'seed').status).toBe('over');
    // Only one per-acre ending is dropped: what is left is not a rate per acre.
    expect(compareToMaxRate(5, 'oz/cwt-per-acre', 2, 'oz/ac', 'liquid').status).toBe('cannot_compare');
  });
  it('returns no_rate when no rate is entered', () => {
    expect(compareToMaxRate(null, 'oz', 2, 'oz').status).toBe('no_rate');
    expect(compareToMaxRate(0, 'oz', 2, 'oz').status).toBe('no_rate');
    expect(compareToMaxRate(undefined, 'oz', 2, 'oz').status).toBe('no_rate');
  });
  it('treats non-finite inputs defensively without throwing', () => {
    expect(compareToMaxRate(NaN, 'oz', 2, 'oz').status).toBe('no_rate');
    expect(compareToMaxRate(Infinity, 'oz', 2, 'oz').status).toBe('no_rate');
    expect(compareToMaxRate(5, 'oz', NaN, 'oz').status).toBe('no_label_max');
  });
});

describe('phiHarvestWarning', () => {
  it('warns when harvest falls inside the PHI window', () => {
    // applied 2026-06-01, 14-day PHI => earliest harvest 2026-06-15. Harvest 2026-06-10 is too soon.
    const r = phiHarvestWarning(14, '2026-06-10', '2026-06-01');
    expect(r.status).toBe('inside_window');
    expect(r.earliestHarvest).toBe('2026-06-15');
    expect(r.harvestDate).toBe('2026-06-10');
    expect(r.phiDays).toBe(14);
  });
  it('is clear when harvest is on/after the earliest safe harvest', () => {
    expect(phiHarvestWarning(14, '2026-06-15', '2026-06-01').status).toBe('clear'); // exactly earliest = clear
    expect(phiHarvestWarning(14, '2026-07-01', '2026-06-01').status).toBe('clear');
  });
  it('is unknown (no warning) when PHI is missing/zero', () => {
    expect(phiHarvestWarning(null, '2026-06-10', '2026-06-01').status).toBe('unknown');
    expect(phiHarvestWarning(0, '2026-06-10', '2026-06-01').status).toBe('unknown');
    expect(phiHarvestWarning(undefined, '2026-06-10', '2026-06-01').status).toBe('unknown');
  });
  it('is unknown (no warning) when there is no harvest date — graceful degrade', () => {
    expect(phiHarvestWarning(14, null, '2026-06-01').status).toBe('unknown');
    expect(phiHarvestWarning(14, '', '2026-06-01').status).toBe('unknown');
    expect(phiHarvestWarning(14, 'not-a-date', '2026-06-01').status).toBe('unknown');
  });
  it('accepts an ISO datetime harvest/application string (date-only is used)', () => {
    const r = phiHarvestWarning(7, '2026-06-05T00:00:00Z', '2026-06-01T12:00:00Z');
    expect(r.earliestHarvest).toBe('2026-06-08');
    expect(r.status).toBe('inside_window'); // harvest 06-05 < earliest 06-08
  });
});

describe('formatRei / formatPhi', () => {
  it('formats present values and dashes for missing', () => {
    expect(formatRei(12)).toBe('12 hr');
    expect(formatRei(null)).toBe('—');
    expect(formatRei(0)).toBe('—');
    expect(formatPhi(7)).toBe('7 d');
    expect(formatPhi(null)).toBe('—');
    expect(formatPhi(0)).toBe('—');
  });
});

describe('needsOverride', () => {
  it('NEVER gates a save in warn mode (the safety default)', () => {
    expect(needsOverride('warn', [{ status: 'over' }, { status: 'over' }])).toBe(false);
  });
  it('gates in block mode only when a line is over-label', () => {
    expect(needsOverride('block', [{ status: 'over' }])).toBe(true);
    expect(needsOverride('block', [{ status: 'within' }, { status: 'no_label_max' }])).toBe(false);
    expect(needsOverride('block', [{ status: 'cannot_compare' }])).toBe(false);
    expect(needsOverride('block', [])).toBe(false);
  });
});

// KI-18: with no application date, "today" is the Chicago date, not the UTC date.
describe('phiHarvestWarning with no application date', () => {
  afterEach(() => { vi.useRealTimers(); });
  it('uses the Chicago date at 8:30 PM CDT on Sep 30 (Oct 1 in UTC)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-01T01:30:00Z'));
    const r = phiHarvestWarning(30, '2026-10-30', null);
    expect(r.earliestHarvest).toBe('2026-10-30'); // Sep 30 + 30 days; UTC would give Oct 31
    expect(r.status).toBe('clear');
  });
});

describe('compareToMaxRate across units of the same kind', () => {
  it('dry: a Dry oz rate is checked against an oz or lb maximum', () => {
    expect(compareToMaxRate(5, 'Dry oz', 4, 'oz/A', 'dry')).toMatchObject({ status: 'over', rate: 5, maxRate: 4 });
    expect(compareToMaxRate(4, 'Dry oz', 4, 'oz/A', 'dry').status).toBe('within');
    expect(compareToMaxRate(33, 'Dry oz', 2, 'lb/A', 'dry').status).toBe('over');
    expect(compareToMaxRate(32, 'Dry oz', 2, 'lb/A', 'dry').status).toBe('within');
    expect(compareToMaxRate(3, 'Lb', 40, 'oz/A', 'dry').status).toBe('over');
    expect(compareToMaxRate(114, 'g', 4, 'oz/A', 'dry').status).toBe('over');
    expect(compareToMaxRate(113, 'g', 4, 'oz/A', 'dry').status).toBe('within');
    expect(compareToMaxRate(113000, 'MG', 4, 'oz/A', 'dry').status).toBe('within');
    expect(compareToMaxRate(30, 'g', 28000, 'milligrams/A', 'dry').status).toBe('over');
  });

  it('liquid: an oz rate is checked against a pt, qt or gal maximum', () => {
    for (const [unit, size] of [['pt/A', 16], ['qt/A', 32], ['gal/A', 128]] as const) {
      for (const oz of ['oz', 'fl oz', 'Fl. Oz']) {
        expect(compareToMaxRate(size + 0.01, oz, 1, unit, 'liquid').status).toBe('over');
        expect(compareToMaxRate(size, oz, 1, unit, 'liquid').status).toBe('within');
      }
    }
    expect(compareToMaxRate(3, 'Pt', 1, 'qt/A', 'liquid').status).toBe('over');
    expect(compareToMaxRate(1, 'Gal', 128, 'fl oz/A', 'liquid').status).toBe('within');
  });

  it('a rate exactly at a fractional maximum never warns', () => {
    for (let hundredths = 1; hundredths <= 1000; hundredths++) {
      const max = hundredths / 100;
      const oz = Number((max * 16).toFixed(2)); // 16 oz per lb and per pt, always exact at two decimals
      expect(compareToMaxRate(oz, 'Dry oz', max, 'lb/A', 'dry').status).toBe('within');
      expect(compareToMaxRate(oz, 'oz', max, 'pt/A', 'liquid').status).toBe('within');
      expect(compareToMaxRate(max, 'lb', oz, 'oz/A', 'dry').status).toBe('within');
    }
  });

  it('reads every per-acre spelling a saved rate can have', () => {
    for (const unit of ['Qt per ac', 'qt per acre', 'Qt / ac', 'qt/A']) {
      expect(compareToMaxRate(2, unit, 1, 'qt/A', 'liquid').status).toBe('over');
      expect(compareToMaxRate(2, unit, 4, 'pt/A', 'liquid').status).toBe('within');
    }
  });

  it('a rate a hair over the maximum still warns', () => {
    expect(compareToMaxRate(16, 'oz', 0.9999999999995, 'pt/A', 'liquid').status).toBe('over');
    expect(compareToMaxRate(1.0000000000005, 'oz', 1, 'oz/A', 'liquid').status).toBe('over');
    // 1.35 lb is exactly 612.3496995 g.
    expect(compareToMaxRate(612.3496, 'g', 1.35, 'lb/A', 'dry').status).toBe('within');
    expect(compareToMaxRate(612.3497, 'g', 1.35, 'lb/A', 'dry').status).toBe('over');
  });

  it('never compares weight with volume', () => {
    expect(compareToMaxRate(50, 'oz', 1, 'lb/A', 'liquid').status).toBe('cannot_compare');
    expect(compareToMaxRate(50, 'Dry oz', 1, 'qt/A', 'dry').status).toBe('cannot_compare');
    expect(compareToMaxRate(50, 'oz', 1, 'pt/A', 'dry').status).toBe('cannot_compare');
    expect(compareToMaxRate(50, 'oz', 1, 'fl oz/A', 'dry').status).toBe('cannot_compare');
    expect(compareToMaxRate(50, 'Dry oz', 1, 'oz/A', 'liquid').status).toBe('cannot_compare');
    expect(compareToMaxRate(50, 'lb', 1, 'gal/A').status).toBe('cannot_compare');
  });

  it('a bare oz is converted only when the product is dry or liquid', () => {
    for (const form of [null, undefined, 'seed', 'each'] as const) {
      expect(compareToMaxRate(50, 'oz', 1, 'lb/A', form).status).toBe('cannot_compare');
      expect(compareToMaxRate(50, 'oz', 1, 'pt/A', form).status).toBe('cannot_compare');
      expect(compareToMaxRate(5, 'oz', 2, 'oz/A', form).status).toBe('over');
    }
    expect(compareToMaxRate(50, 'fl oz', 1, 'pt/A').status).toBe('over');
  });

  it('other denominators and unknown units stay unchecked', () => {
    for (const max of ['fl oz/cwt', 'fl oz/1000 linear ft', 'fl oz/100 gal', 'qt/100 gal', 'L/A', 'fl oz/100 lb seed']) {
      expect(compareToMaxRate(500, 'oz', 1, max, 'liquid').status).toBe('cannot_compare');
    }
    expect(compareToMaxRate(500, 'Dry oz', 1, 'oz/1000 ft row', 'dry').status).toBe('cannot_compare');
    expect(compareToMaxRate(500, 'Ea', 1, 'fl oz/A', 'each').status).toBe('cannot_compare');
  });
});

describe('compareMixToMaxRates', () => {
  const line = (product_id: string | null, rate_per_acre: number | null, rate_unit: string, max_label_rate: number | null = 1) =>
    ({ product_id, rate_per_acre, rate_unit, max_label_rate, max_label_rate_unit: 'qt/A', product_form: 'liquid' as const });
  const statuses = (lines: Parameters<typeof compareMixToMaxRates>[0]) => compareMixToMaxRates(lines).map((c) => c.status);

  it('adds up the lines of one product, in any unit, against its maximum', () => {
    const lines = [line('p1', 24, 'oz'), line('p1', 1.5, 'Pt'), line('p2', 24, 'oz')];
    const result = compareMixToMaxRates(lines);
    expect(result.map((c) => c.status)).toEqual(['over', 'over', 'within']);
    expect(overLabelRateText(result[0], lines[0])).toBe("1.5 qt/A with this product's other lines > 1 qt/A");
    expect(statuses([line('p1', 20, 'oz'), line('p1', 20, 'oz')])).toEqual(['over', 'over']);
  });

  it('stays quiet when the lines together are at or under the maximum', () => {
    expect(statuses([line('p1', 16, 'oz'), line('p1', 1, 'Pt')])).toEqual(['within', 'within']);
    expect(statuses([line('p1', 0.1, 'Qt', 0.3), line('p1', 0.2, 'Qt', 0.3)])).toEqual(['within', 'within']);
  });

  it('measures the total against each line\'s own maximum when one line holds an older label', () => {
    const older = { ...line('p1', 8, 'oz', 32), max_label_rate_unit: 'fl oz/A' };
    expect(statuses([older, line('p1', 8, 'oz')])).toEqual(['within', 'within']);
    expect(statuses([{ ...older, rate_per_acre: 20 }, line('p1', 20, 'oz')])).toEqual(['over', 'over']);
  });

  it('does not add up rates that are not per acre', () => {
    for (const unit of ['oz/100 gal', 'oz per 100 gal', 'oz/cwt']) {
      const each = { ...line('p1', 0.8, unit), max_label_rate_unit: unit };
      expect(statuses([each, each])).toEqual(['within', 'within']);
    }
  });

  it('a total just over the maximum never reads as equal to it', () => {
    const lines = [line('p1', 0.5, 'Qt'), line('p1', 0.50000001, 'Qt')];
    expect(overLabelRateText(compareMixToMaxRates(lines)[0], lines[0])).toBe("1.00000001 qt/A with this product's other lines > 1 qt/A");
  });

  it('a line over on its own shows its own rate', () => {
    const lines = [line('p1', 40, 'oz'), line('p1', 1, 'oz')];
    const result = compareMixToMaxRates(lines);
    expect(result.map((c) => c.status)).toEqual(['over', 'over']);
    expect(overLabelRateText(result[0], lines[0])).toBe('40 oz > 1 qt/A');
  });

  it('leaves lines without a product, a rate, a maximum or a comparable unit out of the total', () => {
    expect(statuses([
      line(null, 24, 'oz'), line(null, 24, 'oz'), line('p1', 24, 'oz'), line('p1', null, 'oz'), line('p1', 24, 'lb'), line('p2', 24, 'oz', null),
    ])).toEqual(['within', 'within', 'within', 'no_rate', 'cannot_compare', 'no_label_max']);
  });

  it("reads a bare oz from the product's current form when the saved line has none", () => {
    expect(statuses([{ ...line('p1', 40, 'oz'), product_form: null }])).toEqual(['cannot_compare']);
    expect(statuses([{ ...line('p1', 40, 'oz'), product_form: null, label_product_form: 'liquid' }])).toEqual(['over']);
  });
});
