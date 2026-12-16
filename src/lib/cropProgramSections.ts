import type { ProgramItem } from './cropProgramHelpers';

/** One section of a program while editing; saved flat as items carrying section_name. */
export interface ProgramFormSection {
  key: string;
  name: string;
  items: ProgramItem[];
}

export const emptyProgramSection = (): ProgramFormSection => ({ key: crypto.randomUUID(), name: '', items: [] });

/** Saved items to sections, in the order each section first appears. */
export function programSections(items: ProgramItem[]): ProgramFormSection[] {
  const byName = new Map<string, ProgramFormSection>();
  for (const item of items) {
    const section = byName.get(item.section_name) ?? { key: crypto.randomUUID(), name: item.section_name, items: [] };
    section.items.push({ ...item });
    byName.set(item.section_name, section);
  }
  return byName.size ? [...byName.values()] : [emptyProgramSection()];
}

/** Sections back to the saved flat item list; every item takes its section's (trimmed) name. */
export const programItems = (sections: ProgramFormSection[]): ProgramItem[] =>
  sections.flatMap((section) => section.items.map((item) => ({ ...item, section_name: section.name.trim() })));

