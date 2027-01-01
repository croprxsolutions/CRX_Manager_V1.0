import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '../components/ui/Toast';
import { jobTakesNotice, noticeGroundOf, noticeJobOf, READ_LIMIT_MS, readNoticeInvoice, readNoticeJob, within, type NoticeGround, type NoticeJob } from '../lib/jobPostNotice';
import { describeInvoiceNoticeSend } from '../lib/postNotification';
import { Sentry } from '../lib/sentry';
import { toSentryError } from '../lib/sentryError';
import { useJobNoticeLog, type JobNoticeLog } from './useJobNoticeLog';
import { useJobPostNotice } from './useJobPostNotice';

type State = 'loading' | 'ready' | 'failed' | 'changed';
type Shown = { place: string; job: NoticeJob | null; is: 'read' | 'failed' | 'changed' };

function stateOf(shown: Shown | null, log: JobNoticeLog): State {
  if (shown?.is === 'changed') return 'changed';
  if (shown?.is === 'failed' || log.failed) return 'failed';
  return shown && log.loaded ? 'ready' : 'loading';
}

/**
 * The after-spraying notice of the job an invoice was made from. It lives in the page, not in its card: the card goes away while the
 * invoice reloads, and a running send and its retry key must not. Null when this invoice sends none.
 */
export function useInvoiceNotice({ invoiceId, invoice, allowed }: {
  invoiceId: string | undefined;
  invoice: Parameters<typeof noticeJobOf>[0] & { id?: string; invoice_number?: string | null };
  allowed: boolean;
}) {
  const { toast } = useToast();
  // While another invoice loads, the last one is still in the page's state.
  const jobId = allowed && invoiceId && invoice.id?.toLowerCase() === invoiceId.toLowerCase() ? noticeJobOf(invoice) : null;
  const place = JSON.stringify([invoiceId, jobId]);
  const [shown, setShown] = useState<Shown | null>(null);
  // Only the newest read counts, as in the log: an older answer, or one for a page that closed, changes nothing.
  const turn = useRef(0);
  const log = useJobNoticeLog(jobId);

  const readJob = useCallback(async () => {
    const mine = ++turn.current;
    if (!jobId) return;
    const show = (next: Shown) => { if (turn.current === mine) setShown(next); };
    try {
      show({ place, job: await within(READ_LIMIT_MS, readNoticeJob(jobId)), is: 'read' });
    } catch (error) {
      Sentry.captureException(toSentryError(error), { extra: { context: 'invoice_notice_job', jobId } });
      show({ place, job: null, is: 'failed' });
    }
  }, [jobId, place]);
  useEffect(() => {
    void readJob();
    return () => { turn.current += 1; };
  }, [readJob]);

  const readGround = async (): Promise<NoticeGround | ((quiet?: boolean) => void)> => {
    const mine = ++turn.current;
    const [job, now] = await Promise.all([readNoticeJob(jobId!), readNoticeInvoice(invoiceId!)]);
    if (!jobTakesNotice(job) || noticeJobOf(now) !== jobId) {
      return (quiet) => {
        setShown({ place, job, is: 'changed' });
        if (!quiet) toast('error', 'Nothing was sent. This invoice or its job changed while you had it open: reload the page.');
      };
    }
    if (turn.current === mine) setShown({ place, job, is: 'read' });
    const { customer_id: customerId, customer } = now!;
    const billed = customerId ? { customerId, name: customer?.farm_name ?? 'Customer', account: customer?.account_number ?? null } : undefined;
    return { ...noticeGroundOf(job, now!.status, billed), billed };
  };
  const notice = useJobPostNotice({ jobId, place, log, readGround, from: ` (from invoice ${invoice.invoice_number ?? ''})` });

  const mine = shown?.place === place ? shown : null;
  // No card for a job that takes no notice; one that changed under an open page says so instead.
  if (!jobId || (mine?.is === 'read' && !jobTakesNotice(mine.job))) return null;
  const jobNumber = mine?.job?.jobNumber ?? '';
  const words = describeInvoiceNoticeSend({ jobNumber, farms: notice.asking?.farms ?? [], billed: notice.asking?.billed, rows: notice.asking?.rows ?? log.rows, open: notice.open });
  return {
    ...notice, words, jobNumber, rows: log.rows,
    state: stateOf(mine, log),
    retry: () => { void readJob(); void log.read(); },
  };
}
export type InvoiceNotice = NonNullable<ReturnType<typeof useInvoiceNotice>>;
