/**
 * Field 2.5: a filed spray record is marked `being_corrected` from the start of a correction to its Finish, while it may
 * still hold the numbers being corrected (Mason, 2026-12-21: mark it). The mark is a column on the record, so a list or
 * export that reads the record reads the mark with it. beingCorrected.test.ts fails when a new reader ignores it.
 */
export const BEING_CORRECTED_LABEL = 'Being corrected';

/** The CSV column every list of spray records carries. */
export const correctionStatusColumn = {
  key: 'being_corrected',
  header: 'Correction status',
  format: (value: unknown) => (value === true ? BEING_CORRECTED_LABEL : ''),
};

/** The record number with the mark, for a printed table with no room for another column. */
export function markedRecordNumber(record: { record_number?: unknown; being_corrected?: unknown }): string {
  const number = String(record.record_number ?? '');
  return record.being_corrected === true ? `${number} (${BEING_CORRECTED_LABEL.toLowerCase()})` : number;
}
