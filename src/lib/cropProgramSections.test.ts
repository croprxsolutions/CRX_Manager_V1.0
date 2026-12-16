import { describe, expect, it } from 'vitest';
import { programItems, programSections } from './cropProgramSections';

const item = (section_name: string, product_id: string) => ({ product_id, product_name: product_id, rate: 1, rate_unit: 'gal', section_name, notes: '' });

describe('crop program sections', () => {
  it('groups saved items by section in first-seen order and saves them back flat under each section name', () => {
    const saved = [item('Burndown', 'a'), item('Pre-emerge corn', 'b'), item('Burndown', 'c')];
    const sections = programSections(saved);
    expect(sections.map((s) => [s.name, s.items.map((i) => i.product_id)])).toEqual([['Burndown', ['a', 'c']], ['Pre-emerge corn', ['b']]]);
    // Renaming a section renames every item in it; names are trimmed.
    sections[0].name = '  Burndown early ';
    expect(programItems(sections).map((i) => [i.section_name, i.product_id])).toEqual([
      ['Burndown early', 'a'], ['Burndown early', 'c'], ['Pre-emerge corn', 'b'],
    ]);
  });

  it('starts an empty program with one blank section', () => {
    expect(programSections([])).toEqual([expect.objectContaining({ name: '', items: [] })]);
  });
});
