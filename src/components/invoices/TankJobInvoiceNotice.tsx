// On a tank-stock job's invoice: why it cannot be changed or posted here, and the way to the job, where it is sent back.
import { Link } from 'react-router-dom';
import { useHasPage } from '../../hooks/useHasPage';
import type { TankJobPosting } from './tankJobPosting';

export default function TankJobInvoiceNotice({ jobId, open, own, posting }: {
  jobId: string | null | undefined;
  /** Not posted yet. */
  open: boolean;
  /** This person may save it. */
  own: boolean; posting: TankJobPosting;
}) {
  const hasPage = useHasPage();
  return (
    <div className="mx-5 mb-3 space-y-1 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
      {open && !own && <p>This invoice is under another sales rep’s name, so you cannot change or post it.</p>}
      {/* Who can post is the whole set's answer: one invoice of it does not tell. */}
      {open && posting.why && <p>{posting.why}</p>}
      {open && own && (
        <p>These lines are billed from a field job and can&apos;t be changed here: to fix one, send the set back, fix the job and bill again.</p>
      )}
      {jobId && (hasPage('/jobs')
        ? <p><Link to={`/jobs/${jobId}?tab=billing`} className="inline-flex min-h-11 items-center font-medium underline">Open the job&apos;s billing</Link></p>
        : <p>The job&apos;s billing is on the Jobs page, which is turned off for you.</p>)}
    </div>
  );
}
