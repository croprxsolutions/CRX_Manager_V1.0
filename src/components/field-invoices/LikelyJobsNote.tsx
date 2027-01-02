// The note on a field invoice being typed by hand. Kept apart from HandMadeBillNotes, which loads the app's page list.
import type { ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { jobName, listed, NOT_CHECKED, readLikelyJobs, useLookup } from './handMadeBills';

export function Note({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p>{children}</p>
    </div>
  );
}

/** On an invoice being typed by hand: the jobs that may be the same work. Works before the first Save. */
export function LikelyJobsNote({ on, fieldIds, productIds, invoiceDate }: {
  on: boolean; fieldIds: string[]; productIds: (string | null)[]; invoiceDate: string;
}) {
  const fields = [...new Set(fieldIds)].sort();
  const products = [...new Set(productIds.filter((p): p is string => p !== null))].sort();
  const lookup = useLookup(on && fields.length > 0 && invoiceDate ? JSON.stringify([fields, products, invoiceDate]) : null,
    () => readLikelyJobs(fields, products, invoiceDate));
  if (lookup.state === 'failed') return <Note>{NOT_CHECKED}</Note>;
  if (lookup.state !== 'done' || lookup.rows.length === 0) return null;
  return <Note>A spray job may cover this same work: {listed(lookup.rows.map(jobName))}. Make sure it is billed only once.</Note>;
}
