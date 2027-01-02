import { useCallback, useRef, useState } from 'react';
import { useLatestRef } from '../../hooks/useLatestRef';
import { readFieldPayers, type FieldPayers } from '../../lib/jobFieldPayers';
import { Sentry } from '../../lib/sentry';

type ReadState = 'loading' | 'failed';

/**
 * Reads who pays for the job's fields, field by field. A reply counts only for the read a field is still waiting for:
 * removing or replacing the field, a customer change and a reload of the job all end that wait, so an old reply
 * neither fills in a payer nor touches a newer read's state.
 */
export function useFieldPayerReads(onRead: (fieldId: string, payers: FieldPayers) => void, startedJobId?: string) {
  const [states, setStates] = useState<ReadonlyMap<string, ReadState>>(new Map());
  const waitingFor = useRef(new Map<string, symbol>());
  const onReadRef = useLatestRef(onRead);
  const startedJobIdRef = useLatestRef(startedJobId);

  const read = useCallback(async (fieldIds: string[]) => {
    if (fieldIds.length === 0) return;
    const ticket = Symbol('field payer read');
    fieldIds.forEach((id) => waitingFor.current.set(id, ticket));
    setStates((prev) => new Map([...prev, ...fieldIds.map((id) => [id, 'loading'] as const)]));
    const { payers, error } = await readFieldPayers(fieldIds, startedJobIdRef.current);
    if (error) Sentry.captureException(error, { tags: { source: 'fetch', page: 'job-detail', context: 'field_payers' } });
    const current = fieldIds.filter((id) => waitingFor.current.get(id) === ticket);
    if (current.length === 0) return;
    current.forEach((id) => waitingFor.current.delete(id));
    setStates((prev) => {
      const next = new Map(prev);
      for (const id of current) {
        if (payers.has(id)) next.delete(id);
        else next.set(id, 'failed');
      }
      return next;
    });
    for (const id of current) {
      const answer = payers.get(id);
      if (answer) onReadRef.current(id, answer);
    }
  }, [onReadRef, startedJobIdRef]);

  /** The field left the job, or its row now holds another field. */
  const forget = useCallback((fieldId: string) => {
    waitingFor.current.delete(fieldId);
    setStates((prev) => {
      if (!prev.has(fieldId)) return prev;
      const next = new Map(prev);
      next.delete(fieldId);
      return next;
    });
  }, []);

  /** Starts over with the fields the job's own load could not read. */
  const restart = useCallback((unreadFieldIds: string[]) => {
    waitingFor.current.clear();
    setStates(new Map(unreadFieldIds.map((id) => [id, 'failed'] as const)));
  }, []);

  /** A reload began. A read it cut off is unanswered, so its field stays blocked until the reload answers for it. */
  const stop = useCallback(() => {
    waitingFor.current.clear();
    setStates((prev) => (prev.size === 0 ? prev : new Map([...prev.keys()].map((id) => [id, 'failed'] as const))));
  }, []);

  return { states, read, forget, restart, stop };
}
