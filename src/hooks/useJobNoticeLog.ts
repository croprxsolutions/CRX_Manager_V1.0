import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { READ_LIMIT_MS, readNoticeLog, within, type NoticeLogRow } from '../lib/jobPostNotice';
import { Sentry } from '../lib/sentry';
import { toSentryError } from '../lib/sentryError';

const NONE: NoticeLogRow[] = [];

export interface JobNoticeLog {
  rows: NoticeLogRow[];
  loading: boolean;
  /** Only a clean read makes the sent count safe to send off. */
  loaded: boolean;
  failed: boolean;
  /** quiet: the list on screen stays while it is read again. Null when it failed, or when a newer read or another job took over. */
  read: (quiet?: boolean) => Promise<NoticeLogRow[] | null>;
}

/** The customer notices of one job, before and after spraying. Null: nothing to read, or no right to (admins and sales reps only). */
export function useJobNoticeLog(jobId: string | null): JobNoticeLog {
  const [log, setLog] = useState<{ jobId: string | null; rows: NoticeLogRow[]; is: 'loading' | 'loaded' | 'failed' }>({ jobId: null, rows: NONE, is: 'loading' });
  const onScreen = useRef<string | null>(null);
  const turn = useRef(0);
  useLayoutEffect(() => {
    onScreen.current = jobId;
    return () => { onScreen.current = null; };
  }, [jobId]);

  const read = useCallback(async (quiet = false) => {
    if (!jobId || onScreen.current !== jobId) return null; // a send that finished after another job came on screen
    const mine = ++turn.current;
    const current = () => turn.current === mine && onScreen.current === jobId;
    if (!quiet) setLog({ jobId, rows: NONE, is: 'loading' });
    try {
      const rows = await within(READ_LIMIT_MS, readNoticeLog(jobId));
      if (!current()) return null;
      setLog({ jobId, rows, is: 'loaded' });
      return rows;
    } catch (error) {
      if (!current()) return null;
      Sentry.captureException(toSentryError(error), { extra: { context: 'load_job_notifications', jobId } });
      setLog({ jobId, rows: NONE, is: 'failed' });
      return null;
    }
  }, [jobId]);
  useEffect(() => { void read(); }, [read]);

  const mine = jobId !== null && log.jobId === jobId;
  return {
    rows: mine ? log.rows : NONE, loading: jobId !== null && (!mine || log.is === 'loading'),
    loaded: mine && log.is === 'loaded', failed: mine && log.is === 'failed', read,
  };
}
