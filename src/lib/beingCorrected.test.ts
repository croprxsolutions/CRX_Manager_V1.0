import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BEING_CORRECTED_LABEL, correctionStatusColumn, markedRecordNumber } from './beingCorrected';

const SRC = path.resolve(__dirname, '..');
/** Every way the app reads filed spray records. The database side is proof case 39 of field-25-lite-proof-cases.mjs. */
const READS = /from\((['"`])application_records\1\)|(['"`])(get_logbook_by_\w+|get_logbook_faa|get_field_dashboard|get_lot_application_trace|get_field_spray_record)\2/;
/** Files that read them but show no figure from them, and why. */
const EXEMPT: Record<string, string> = {
  'lib/lotRpc.ts': 'passes the rows to LotTrace, which shows the mark',
  'pages/BlendTicketDetail.tsx': 'asks only whether a blend ticket has a record',
  'pages/BlendTickets.tsx': 'asks only whether a blend ticket has a record',
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !full.endsWith(path.join('types', 'supabase.ts')) ? [full] : [];
  });
}

describe('the being-corrected mark', () => {
  it('is handled by every file that reads filed spray records, or the file is exempt with a reason', () => {
    const readers = sourceFiles(SRC)
      .map((file) => ({ file: path.relative(SRC, file).split(path.sep).join('/'), text: readFileSync(file, 'utf8') }))
      .filter(({ text }) => READS.test(text));
    expect(readers.length).toBeGreaterThanOrEqual(8);
    const unmarked = readers.filter(({ file, text }) => !(file in EXEMPT) && !/being_corrected|RecordNumber/.test(text));
    expect(unmarked.map(({ file }) => file)).toEqual([]);
    expect(Object.keys(EXEMPT).filter((file) => !readers.some((reader) => reader.file === file))).toEqual([]);
  });

  it('prints only on a marked record', () => {
    expect(correctionStatusColumn.format(true)).toBe(BEING_CORRECTED_LABEL);
    expect(correctionStatusColumn.format(false)).toBe('');
    expect(correctionStatusColumn.format(undefined)).toBe('');
    expect(markedRecordNumber({ record_number: 'AR-1', being_corrected: true })).toBe('AR-1 (being corrected)');
    expect(markedRecordNumber({ record_number: 'AR-1' })).toBe('AR-1');
  });
});
