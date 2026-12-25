// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { buildInMemoryQuery } from '../test-utils/inMemoryQuery';
import {
  DEFAULT_APPLICATOR_PRINT_OPTIONS,
  loadApplicatorPrintOptions,
  serializeApplicatorPrintOptions,
  type ApplicatorMapPages,
} from './applicatorPrintOptions';

const { mockFrom } = vi.hoisted(() => ({ mockFrom: vi.fn() }));

vi.mock('./db', async () => {
  const actual = await vi.importActual<typeof import('./db')>('./db');
  return { ...actual, supabase: { from: mockFrom } };
});

function savedSetting(raw: string) {
  mockFrom.mockImplementation((table: string) => buildInMemoryQuery(table === 'app_settings' ? [
    { setting_key: 'unrelated_setting', setting_value: '{"mapPages":"none"}' },
    { setting_key: 'applicator_print_options', setting_value: raw },
  ] : []));
}

describe('applicator print options', () => {
  it('uses defaults for malformed saved JSON', async () => {
    savedSetting('{"mapPages":"none",');

    await expect(loadApplicatorPrintOptions('admin')).resolves.toEqual(DEFAULT_APPLICATOR_PRINT_OPTIONS);
  });

  it.each([
    { case: 'clamps at the lower limits', history: -2, blanks: -1, expectedHistory: 1, expectedBlanks: 0 },
    { case: 'clamps at the upper limits', history: 8, blanks: 9, expectedHistory: 5, expectedBlanks: 5 },
    { case: 'rounds fractional values', history: 2.5, blanks: 3.4, expectedHistory: 3, expectedBlanks: 3 },
  ])('$case when loading and serializing', async ({ history, blanks, expectedHistory, expectedBlanks }) => {
    const counts = { previousApplicationsPerField: history, blankSections: blanks };
    const expected = { previousApplicationsPerField: expectedHistory, blankSections: expectedBlanks };
    savedSetting(JSON.stringify(counts));

    await expect(loadApplicatorPrintOptions('admin')).resolves.toMatchObject(expected);
    expect(JSON.parse(serializeApplicatorPrintOptions({ ...DEFAULT_APPLICATOR_PRINT_OPTIONS, ...counts })))
      .toMatchObject(expected);
  });

  it.each([
    { previousApplicationsPerField: '4', blankSections: '3' },
    { previousApplicationsPerField: false, blankSections: null },
  ])('falls back for saved non-numeric counts (%j)', async (counts) => {
    savedSetting(JSON.stringify(counts));

    await expect(loadApplicatorPrintOptions('admin')).resolves.toMatchObject({
      previousApplicationsPerField: 3,
      blankSections: 0,
    });
  });

  const mapPagesValues: ApplicatorMapPages[] = ['none', 'overview', 'per-field', 'both'];
  it.each(mapPagesValues)('round-trips the %s map pages setting', async (mapPages) => {
    const options = { ...DEFAULT_APPLICATOR_PRINT_OPTIONS, mapPages, includePreviousApplications: true };
    savedSetting(serializeApplicatorPrintOptions(options));

    await expect(loadApplicatorPrintOptions('admin')).resolves.toEqual(options);
  });

  it('round-trips every on/off choice set opposite to its default', async () => {
    const options = {
      ...DEFAULT_APPLICATOR_PRINT_OPTIONS,
      includePreviousApplications: !DEFAULT_APPLICATOR_PRINT_OPTIONS.includePreviousApplications,
      includeBillingSplits: !DEFAULT_APPLICATOR_PRINT_OPTIONS.includeBillingSplits,
      showBanner: !DEFAULT_APPLICATOR_PRINT_OPTIONS.showBanner,
      includeSafetySheet: !DEFAULT_APPLICATOR_PRINT_OPTIONS.includeSafetySheet,
    };
    savedSetting(serializeApplicatorPrintOptions(options));

    await expect(loadApplicatorPrintOptions('admin')).resolves.toEqual(options);
  });
});
