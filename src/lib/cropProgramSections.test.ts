import { describe, expect, it } from 'vitest';
import { duplicateSectionName, programItems, programSections } from './cropProgramSections';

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

  it('finds two product-holding sections that share a name, ignoring case and spaces', () => {
    const sections = programSections([item('Fungicide corn', 'a'), item('Pre-emerge', 'b')]);
    expect(duplicateSectionName(sections)).toBeNull();
    sections[1].name = ' fungicide CORN ';
    expect(duplicateSectionName(sections)).toBe('fungicide CORN');
    // An empty section is dropped on save, so it cannot merge anything.
    expect(duplicateSectionName([...programSections([item('Burndown', 'a')]), { key: 'k', name: 'Burndown', items: [] }])).toBeNull();
  });

  it('reads an older saved item with no section name as an unnamed section', () => {
    const legacy = [{ ...item('', 'a'), section_name: undefined as unknown as string }];
    expect(programSections(legacy).map((s) => [s.name, s.items[0].section_name])).toEqual([['', '']]);
  });
});
