// The Billing part of a tank-stock job, once it is closed: what it would bill, or the invoices it has.
// Contract: docs/plans/field-application/CONTRACT-field-billing.md.
import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import Button from '../ui/Button';
import Skeleton from '../ui/Skeleton';
import FieldJobBilledSet from './FieldJobBilledSet';
import FieldJobBillPreview from './FieldJobBillPreview';
import { BillingRefusal } from './FieldJobWriteDialog';
import type { JobStatus } from '../../types';
import type { FieldJobUsage } from './fieldJobUsageModel';
import type { Names } from './fieldWorkReviewModel';
import { useFieldJobBilling, type BillingHost } from './useFieldJobBilling';
import type { Send } from './useFieldWork';

type BillingProps = BillingHost & { jobId: string; onWritten: (jobId: string, status: JobStatus) => void; usage: FieldJobUsage | null; names: Names; isAdmin: boolean; hasUnsavedEdits: boolean; sendWork: Send;
  /** Usage has not been read with this work yet. */
  usageWaiting: boolean;
  /** Times the page's Billing button was pressed. */
  goTo?: number;
};

/** Nothing until the job is closed. Whether usage could be read does not matter here: only choosing an amount needs it. */
export default function FieldJobBilling({ usage, ...props }: BillingProps) {
  const { status } = props.work;
  // Work and usage are two reads: usage of another status is not used.
  return status === 'completed' || status === 'invoiced' ? <Billing {...props} usage={usage?.status === status ? usage : null} /> : null;
}

function Billing({ jobId, usage, usageWaiting, names, isAdmin, hasUnsavedEdits, sendWork, onWritten, goTo = 0, ...host }: BillingProps) {
  const { reading, waiting, recheck, send, saving, savePrices } = useFieldJobBilling(jobId, host);
  const { refusal, setRefusal } = host;

  const section = useRef<HTMLElement>(null);
  // ?tab=billing (the unbilled list, an invoice) and the page's Billing button land here once there is something to land on.
  const wanted = useSearchParams()[0].get('tab') === 'billing' || goTo > 0;
  const ready = reading !== null;
  useEffect(() => {
    if (wanted && ready && typeof section.current?.scrollIntoView === 'function') section.current.scrollIntoView({ block: 'start' });
  }, [wanted, goTo, ready]);

  const shared = { jobId, onWritten, names, isAdmin, hasUnsavedEdits, waiting, send, recheck, refusal, forget: () => setRefusal(null) };

  return (
    <section id="job-billing" ref={section} aria-labelledby="job-billing-heading" aria-busy={waiting} className="scroll-mt-32 space-y-4 border-t border-gray-200 pt-4">
      <h4 id="job-billing-heading" className="font-heading text-lg font-semibold text-nav-dark">Billing</h4>
      {!reading && <Skeleton className="h-24 w-full" />}
      {reading?.error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-red-700">
          <span>Billing could not load. {reading.error}</span>
          <Button size="sm" variant="secondary" className="min-h-11" disabled={waiting} onClick={() => { void recheck(); }}>Try again</Button>
        </div>
      )}
      {reading?.view && reading.preview && (
        <FieldJobBillPreview {...shared} preview={reading.preview} view={reading.view} usage={usage} usageWaiting={usageWaiting} sendWork={sendWork}
          saving={saving} savePrices={savePrices} />
      )}
      {reading?.view && <FieldJobBilledSet {...shared} view={reading.view} />}
      {!reading?.preview && <BillingRefusal refusal={refusal} />}
    </section>
  );
}
