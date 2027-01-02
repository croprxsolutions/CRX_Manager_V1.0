// The notes that warn when a hand-made field invoice and a spray job may bill the same work. They never stop anything.
import type { ComponentProps } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useHasPage } from '../../hooks/useHasPage';
import ConfirmModal from '../ui/ConfirmModal';
import { billingQuestionNote, billName, NOT_CHECKED, readHandMadeBills, useLookup } from './handMadeBills';
import { Note, SlowCheck } from './LikelyJobsNote';

/** A question that bills a job, with what the check found added to its own words. Each opening asks again. */
export function BillJobConfirmModal({ jobId, message, ...modal }: { jobId: string | null } & ComponentProps<typeof ConfirmModal>) {
  const key = modal.open ? jobId : null;
  const lookup = useLookup(key, () => readHandMadeBills(key!));
  return <ConfirmModal {...modal} message={`${message}${billingQuestionNote(lookup)}`} />;
}

/** On a job's page, for the office: the hand-made invoices that may already bill its work. Asks again each time the page loads the job (`loads`). */
export function HandMadeBillNote({ jobId, status, loads }: { jobId: string; status: string; loads: number }) {
  const { role } = useAuth();
  const hasPage = useHasPage();
  const asks = (role === 'admin' || role === 'sales_rep') && ['in_progress', 'completed', 'invoiced'].includes(status);
  const lookup = useLookup(asks ? `${jobId}:${status}:${loads}` : null, () => readHandMadeBills(jobId));
  if (lookup.state === 'checking') return <SlowCheck />;
  if (lookup.state === 'failed') return <Note>{NOT_CHECKED}</Note>;
  if (lookup.state !== 'done' || lookup.rows.length === 0) return null;
  return (
    <Note>
      This work may also be on a hand-made invoice:{' '}
      {lookup.rows.map((bill, i) => (
        <span key={bill.invoice_id ?? `hidden-${i}`}>
          {i > 0 && ', '}
          {bill.invoice_id && hasPage('/field-invoices')
            ? <Link className="font-medium underline" to={`/invoices/field-app/${bill.invoice_id}`}>{billName(bill)}</Link>
            : billName(bill)}
        </span>
      ))}
      . Make sure it is billed only once.
    </Note>
  );
}
