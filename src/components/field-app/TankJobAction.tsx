import { ClipboardList } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { hasPageAccess } from '../../lib/pagePermissions';

/** My Day's action for a tank-stock job, in place of Start and Complete: the database refuses both. */
export default function TankJobAction({ jobId, canRecord, className }: {
  jobId: string;
  /** The signed-in person is the job's applicator, or an applicator still sent to it; /applicator-phone lists those jobs. */
  canRecord: boolean;
  className: string;
}) {
  const { role, deniedPages } = useAuth();
  const mayOpen = (page: string) => !!role && hasPageAccess(role, deniedPages, page);
  if (canRecord && mayOpen('applicator-phone')) {
    return (
      <Link to={`/applicator-phone?job=${jobId}`} className={className}>
        <ClipboardList className="w-5 h-5" aria-hidden="true" /> Record Field Work
      </Link>
    );
  }
  return (
    <p className="text-sm text-secondary">
      The applicator records the spraying in My Field Work, and the office closes the job.
      {role !== 'applicator' && mayOpen('jobs') && <> <Link to={`/jobs/${jobId}`} className="font-medium text-crx-green underline">Open the job</Link></>}
    </p>
  );
}
