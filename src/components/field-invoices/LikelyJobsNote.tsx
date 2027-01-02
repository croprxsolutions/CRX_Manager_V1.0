// The note on a field invoice being typed by hand. Kept apart from HandMadeBillNotes, which loads the app's page list.
import { useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { CHECKING, jobName, NOT_CHECKED, readLikelyJobs, useLookup } from './handMadeBills';

export function Note({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p>{children}</p>
    </div>
  );
}

/** Says that a check is still running, but only once it is slow: a quick one would only flash. */
export function SlowCheck() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 2000);
    return () => clearTimeout(timer);
  }, []);
  return slow ? <Note>{CHECKING}</Note> : null;
}

/** On an invoice being typed by hand: the jobs that may be the same work. Works before the first Save. */
export function LikelyJobsNote({ on, fieldIds, productIds, invoiceDate }: {
  on: boolean; fieldIds: string[]; productIds: (string | null)[]; invoiceDate: string;
}) {
  const fields = [...new Set(fieldIds)].sort();
  const products = [...new Set(productIds.filter((p): p is string => p !== null))].sort();
  // A year still being typed is a real date such as 0202: wait for the rest of it.
  const lookup = useLookup(on && fields.length > 0 && invoiceDate >= '2000' ? JSON.stringify([fields, products, invoiceDate]) : null,
    () => readLikelyJobs(fields, products, invoiceDate));
  if (lookup.state === 'checking') return <SlowCheck />;
  if (lookup.state === 'failed') return <Note>{NOT_CHECKED}</Note>;
  if (lookup.state !== 'done' || lookup.rows.length === 0) return null;
  return <Note>A spray job may cover this same work: {lookup.rows.map(jobName).join(', ')}. Make sure it is billed only once.</Note>;
}
