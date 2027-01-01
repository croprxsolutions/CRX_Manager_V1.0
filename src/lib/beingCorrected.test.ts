import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BEING_CORRECTED_LABEL, correctionStatusColumn, markedRecordNumber } from './beingCorrected';

const SRC = path.resolve(__dirname, '..');
/** Every way the app reads filed spray records. The database side is proof case 39 of field-25-lite-proof-cases.mjs. */
const READS = /from\((['"`])application_records\1\)|(['"`])(get_logbook_by_\w+|get_logbook_faa|get_field_dashboard|get_lot_application_trace|get_field_spray_record)\2/;
/** Files that read them but have no mark to show, and why. */
const EXEMPT: Record<string, string> = {
  'components/field-invoices/sprayedForSplit.ts': 'reads only records without a field-work pass, which a correction never marks (start_field_job_correction)',
  'lib/lotRpc.ts': 'passes the rows to LotTrace, which shows the mark',
  'lib/recordFarms.ts': 'reads only the fields and owners of records LotTrace already shows with the mark',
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

/**
 * Every place a screen shows a record without its mark. A file with two layouts can mark one and forget the other
 * (Sol r8: the field dashboard's phone list), so naming the mark once is not enough: each use of a record's number, and
 * each phone layout showing a record's products or acres, must have the mark beside it.
 */
function unmarkedPlaces(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const near = (i: number) => lines.slice(Math.max(0, i - 2), i + 3).join('\n');
  const numbers = lines.flatMap((line, i) => (/\w\??\.record_number\b/.test(line) && !/being_corrected|RecordNumber/.test(near(i)) ? [`line ${i + 1}: record number`] : []));
  const layouts = [...text.matchAll(/<(ul|ol|div|section)\b[^>]*\b(?:sm|md|lg):hidden[\s\S]*?<\/\1>|mobileRow=\{[\s\S]*?\n\s*\}\}?/g)]
    .filter(([block]) => /\.(record_number|product_data|total_acres)\b/.test(block) && !/being_corrected|RecordNumber/.test(block))
    .map((match) => `line ${text.slice(0, match.index).split('\n').length}: phone layout`);
  return [...numbers, ...layouts];
}

describe('the being-corrected mark', () => {
  it('cannot be on a record Split Billing reads: a correction marks only records of a field-work pass', () => {
    const read = readFileSync(path.join(SRC, 'components/field-invoices/sprayedForSplit.ts'), 'utf8');
    expect(read).toContain(".is('job_applied_record_id', null)");
    const migrations = path.resolve(SRC, '../supabase/migrations');
    const marks = readdirSync(migrations).filter((file) => file.endsWith('.sql')).flatMap((file) =>
      readFileSync(path.join(migrations, file), 'utf8').match(/SET\s+being_corrected\s*=\s*true[^;]*;/gi) ?? []);
    expect(marks.length).toBeGreaterThan(0);
    for (const mark of marks) expect(mark).toContain('job_applied_record_id IS NOT NULL');
  });

  it('is handled by every file that reads filed spray records, or the file is exempt with a reason', () => {
    const readers = sourceFiles(SRC)
      .map((file) => ({ file: path.relative(SRC, file).split(path.sep).join('/'), text: readFileSync(file, 'utf8') }))
      .filter(({ text }) => READS.test(text));
    expect(readers.length).toBeGreaterThanOrEqual(8);
    const unmarked = readers.filter(({ file, text }) => !(file in EXEMPT) && !/being_corrected|RecordNumber/.test(text));
    expect(unmarked.map(({ file }) => file)).toEqual([]);
    expect(Object.keys(EXEMPT).filter((file) => !readers.some((reader) => reader.file === file))).toEqual([]);
  });

  it('is beside the record in every layout of a screen, phone lists included', () => {
    const screens = sourceFiles(SRC).filter((file) => file.endsWith('.tsx'))
      .map((file) => ({ file: path.relative(SRC, file).split(path.sep).join('/'), text: readFileSync(file, 'utf8') }))
      .filter(({ file, text }) => READS.test(text) && !(file in EXEMPT) || file === 'pages/LotTrace.tsx');
    expect(screens.length).toBeGreaterThanOrEqual(5);
    expect(screens.flatMap(({ file, text }) => unmarkedPlaces(text).map((place) => `${file} ${place}`))).toEqual([]);
  });

  it('catches a phone list that leaves the mark out while the table has it', () => {
    const table = "render: (r) => <RecordNumber record={r} className=\"\" />,\n\n\n\n";
    const phone = (inside: string) => `${table}<ul className="divide-y md:hidden">\n{records.map((r) => (\n<li>\n\n\n${inside}\n\n\n</li>))}\n</ul>`;
    expect(unmarkedPlaces(phone('{[r.record_number, r.applicator_name].join()}'))).toHaveLength(2);
    expect(unmarkedPlaces(phone('{r.total_acres} ac'))).toHaveLength(1);
    expect(unmarkedPlaces(phone('<RecordNumber record={r} className="" /> {r.total_acres} ac'))).toEqual([]);
  });

  it('prints only on a marked record', () => {
    expect(correctionStatusColumn.format(true)).toBe(BEING_CORRECTED_LABEL);
    expect(correctionStatusColumn.format(false)).toBe('');
    expect(correctionStatusColumn.format(undefined)).toBe('');
    expect(markedRecordNumber({ record_number: 'AR-1', being_corrected: true })).toBe('AR-1 (being corrected)');
    expect(markedRecordNumber({ record_number: 'AR-1' })).toBe('AR-1');
  });
});
