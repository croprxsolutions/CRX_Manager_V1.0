import { useCallback, useEffect, useState } from 'react';
import { readFieldPayers, type FieldPayers } from '../../lib/jobFieldPayers';
import { Sentry } from '../../lib/sentry';

const NONE: ReadonlyMap<string, FieldPayers> = new Map();

/** Each field's answer from the read that started last, whichever arrived first. */
function newest(known: ReadonlyMap<string, FieldPayers>, answers: Iterable<[string, FieldPayers]>): ReadonlyMap<string, FieldPayers> {
  const next = new Map(known);
  for (const [fieldId, answer] of answers) if (answer.order > (next.get(fieldId)?.order ?? 0)) next.set(fieldId, answer);
  return next;
}

/**
 * What Field Setup says now, for information only (useFieldPayerReads is the read a save waits for). A slow or failed
 * read, or a field it leaves out, just has no entry here: nothing is said, filled in or blocked because of it.
 * `learn` takes a field's answer from one of the page's other reads, unless it is older than the one here.
 */
export function useFieldSetupSplits(fieldIds: string[], wanted: boolean, loadNumber: number) {
  const [splits, setSplits] = useState(NONE);
  const learn = useCallback((fieldId: string, payers: FieldPayers) => setSplits((known) => newest(known, [[fieldId, payers]])), []);
  const wantedIds = wanted ? [...new Set(fieldIds.filter(Boolean))].sort().join(',') : '';
  useEffect(() => {
    let current = true;
    if (wantedIds) void readFieldPayers(wantedIds.split(',')).then(({ payers, error }) => {
      if (!current) return;
      if (error) Sentry.captureException(error, { level: 'warning', tags: { source: 'fetch', page: 'job-detail', context: 'field_setup_splits' } });
      setSplits((known) => newest(known, payers));
    });
    // An older answer goes while a new one is on its way.
    return () => { current = false; setSplits(NONE); };
  }, [wantedIds, loadNumber]);
  return { splits: wantedIds ? splits : NONE, learn };
}
