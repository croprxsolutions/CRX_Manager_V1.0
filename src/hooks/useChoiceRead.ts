import { useEffect, useState } from 'react';

export interface ChoiceRead<R> {
  /** 'none': nothing chosen. 'failed' is never the same as an answer that found nothing. */
  status: 'none' | 'loading' | 'failed' | 'ready';
  read: R | null;
  retry: () => void;
}

/**
 * Reads something about the record chosen on a form. An answer counts only for the choice that asked for it:
 * choosing again, even the same record, asks again. `load` must be a stable function that reports its own failure.
 */
export function useChoiceRead<R extends { available: boolean }>(
  id: string | null,
  load: (id: string) => Promise<R>,
): ChoiceRead<R> {
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{ id: string; read: R } | null>(null);

  useEffect(() => {
    if (!id) return;
    let current = true;
    void load(id).then((read) => {
      if (current) setAnswer({ id, read });
    });
    return () => {
      current = false;
      setAnswer(null);
    };
  }, [id, attempt, load]);

  const retry = () => setAttempt((n) => n + 1);
  if (!id) return { status: 'none', read: null, retry };
  const read = answer?.id === id ? answer.read : null;
  if (!read) return { status: 'loading', read, retry };
  return { status: read.available ? 'ready' : 'failed', read, retry };
}
