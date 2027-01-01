// On a job's invoice: who was told the field was sprayed, and the button that tells them (Mason, 2026-12-29).
import { Bell } from 'lucide-react';
import type { InvoiceNotice } from '../../hooks/useInvoiceNotice';
import { customersTold, noticeDate, type ToldCustomer } from '../../lib/postNotification';
import Button from '../ui/Button';
import Card from '../ui/Card';
import ConfirmModal from '../ui/ConfirmModal';

const LATER = { failed: 'Failed', 'no email': 'No email on file' };
function lineOf({ sentAt, laterTry }: ToldCustomer) {
  if (!sentAt) return LATER[laterTry ?? 'failed'];
  return `Sent ${noticeDate(sentAt)}${laterTry ? `. A later try: ${LATER[laterTry].toLowerCase()}` : ''}`;
}

export default function InvoiceJobNotice({ notice, blocked, className = '' }: {
  notice: InvoiceNotice;
  /** Another action on the invoice is running. */
  blocked: boolean; className?: string;
}) {
  const { state, words, busy } = notice;
  const told = customersTold(notice.rows);
  return (
    <Card className={className}>
      <section aria-labelledby="invoice-job-notice-title">
        <h2 id="invoice-job-notice-title" className="font-heading text-xl font-semibold text-nav-dark">Spraying notice</h2>
        {state === 'loading' && <p role="status" className="mt-2 text-sm text-secondary">Checking previous notices…</p>}
        {state === 'failed' && (
          <div role="alert" className="mt-2">
            <p className="text-sm text-red-600">We couldn&apos;t check previous notices. Try again before sending.</p>
            <Button size="sm" variant="secondary" className="mt-3 min-h-11" onClick={notice.retry}>Try again</Button>
          </div>
        )}
        {state === 'changed' && <p role="alert" className="mt-2 text-sm text-amber-800">This invoice or its job changed. Reload the page to see whether its notice can be sent.</p>}
        {(state === 'failed' || state === 'changed') && notice.owes && (
          <div className="mt-3">
            <p className="text-sm text-secondary">An email went out but is not recorded yet.</p>
            <Button size="sm" variant="secondary" className="mt-2 min-h-11" onClick={() => void notice.recordSent()} disabled={busy || blocked}>Record the sent email</Button>
          </div>
        )}
        {state === 'ready' && (
          <>
            {told.length === 0
              ? <p className="mt-2 text-sm text-secondary">No spraying notice has been sent for job {notice.jobNumber} yet.</p>
              : (
                <>
                  <p className="mt-2 text-sm text-secondary">Job {notice.jobNumber}</p>
                  <ul className="mt-2 divide-y divide-gray-100 text-sm">
                    {told.map((customer, i) => (
                      <li key={`${customer.name}-${i}`} className="flex flex-wrap justify-between gap-x-3 py-2">
                        <span className="min-w-0 break-words font-medium text-nav-dark">{customer.name}</span>
                        <span className="text-secondary">{lineOf(customer)}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            {/* The invoice has one main button, in its action bar. */}
            <Button variant="secondary" className="mt-3 min-h-11 w-full" icon={<Bell className="h-4 w-4" />} showChevron={false}
              onClick={() => void notice.press()} loading={busy} disabled={busy || blocked}>
              {words.buttonLabel}
            </Button>
            <p className="mt-2 text-sm text-secondary">Goes to every farm sprayed on the job. This does not email the invoice.</p>
          </>
        )}
      </section>
    </Card>
  );
}

/** Its window. It belongs with the page's other windows: the side column is a layer of its own, and the main column would lie over it. */
export function InvoiceNoticeWindow({ notice }: { notice: InvoiceNotice }) {
  const { state, words, working, asking } = notice;
  return (
    <ConfirmModal
      open={working !== null || (asking !== null && state === 'ready')}
      loading={working !== null}
      onClose={notice.close}
      onConfirm={() => void notice.confirm()}
      title={words.confirmTitle}
      message={working ?? `${asking?.changed ?? ''}${words.confirmMessage}`}
      confirmLabel={words.confirmLabel}
      variant="warning"
    />
  );
}
