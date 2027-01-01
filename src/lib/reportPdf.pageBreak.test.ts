import { describe, expect, it, vi } from 'vitest';
import { generateReportPdf } from './reportPdf';

vi.mock('./companyInfoForPdf', () => ({ loadCompanyInfoForPdf: async () => ({ name: 'Prairie Ag Co', phone: '', email: '', address: '' }) }));

// Drawn with the real PDF library: where a page ends depends on the real row heights.
describe('report table rows at the end of a page', () => {
  // One-line rows first move the tall rows down, so in some of these the page ends inside a tall row.
  it.each([0, 1, 2, 3, 4])('keeps every line of a tall row on one page, after %i short rows', async (short) => {
    const tall = Array.from({ length: 40 }, (_, i) => ({ record: `START${i}x\n(being corrected)\nEND${i}x`, field: 'North Eighty' }));
    const data = [...Array.from({ length: short }, () => ({ record: 'APP', field: 'South Forty' })), ...tall];
    const doc = await generateReportPdf({
      title: 'Logbook', fileName: 'logbook.pdf', data,
      columns: [{ header: 'Record #', key: 'record' }, { header: 'Field', key: 'field' }],
    });
    const pages = (doc.internal as unknown as { pages: string[][] }).pages.slice(1).map((page) => page.join('\n'));
    expect(pages.length).toBeGreaterThan(1);
    for (let i = 0; i < tall.length; i += 1) {
      const at = pages.findIndex((page) => page.includes(`START${i}x`));
      expect(at).toBeGreaterThanOrEqual(0);
      expect(pages[at]).toContain(`END${i}x`);
    }
  });
});
