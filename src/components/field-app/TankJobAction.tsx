import { ClipboardList, WifiOff } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { hasPageAccess } from '../../lib/pagePermissions';

/** My Day's action for a tank-stock job, in place of Start and Complete: the database refuses both. */
export default function TankJobAction({ jobId, canRecord, className }: {
  jobId: string;
  /** The signed-in applicator has this job, or is still sent to it; /applicator-phone lists those jobs and records only an applicator's work. */
  canRecord: boolean;
  className: string;
}) {
  const { role, deniedPages } = useAuth();
  const isOnline = useOnlineStatus();
  const mayOpen = (page: string) => !!role && hasPageAccess(role, deniedPages, page);
  if (canRecord && mayOpen('applicator-phone')) {
    // That page keeps no copy on the phone, and leaving My Day without signal loses its buttons.
    if (!isOnline) {
      return (
        <p className="flex items-center gap-1.5 text-sm text-amber-800">
          <WifiOff className="w-4 h-4" aria-hidden="true" /> Connect to the internet to record field work.
        </p>
      );
    }
    return (
      <Link to={`/applicator-phone?job=${jobId}`} className={className}>
        <ClipboardList className="w-5 h-5" aria-hidden="true" /> Record Field Work
      </Link>
    );
  }
  if (role === 'applicator') {
    return <p className="text-sm text-secondary">Your part of this job is finished, or the job is no longer with you. Ask the office if you sprayed more.</p>;
  }
  return (
    <p className="text-sm text-secondary">
      The applicator records the spraying in My Field Work, and the office closes the job.
      {mayOpen('jobs') && <> <Link to={`/jobs/${jobId}`} className="font-medium text-crx-green underline">Open the job</Link></>}
    </p>
  );
}
