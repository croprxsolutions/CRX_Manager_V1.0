import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { hasPageAccess } from '../../lib/pagePermissions';
import { jobSearchLabel } from '../../lib/recordLabels';
import JobSearchPicker, { type JobSearchResult } from '../jobs/JobSearchPicker';

/** Split Billing's source job. A tank-stock job is not taken: it is never billed here, and this says so when it is picked. */
export default function SplitSourceJobPicker({ value, selectedLabel, onPick }: {
  value: string;
  selectedLabel: string;
  onPick: (id: string, label: string) => void;
}) {
  const { role, deniedPages } = useAuth();
  const [tankJob, setTankJob] = useState<JobSearchResult | null>(null);
  return (
    <>
      {/* #E (Codex round-2): only COMPLETED, not-yet-invoiced jobs can be billed. An 'invoiced'
          job is already billed (via split or the normal flow); offering it would invite a
          double-bill that the save RPC hard-refuses anyway. */}
      <JobSearchPicker
        value={value}
        selectedLabel={selectedLabel}
        onSelect={(job) => {
          const isTankJob = job?.stock_path === 'batch';
          setTankJob(isTankJob ? job : null);
          if (isTankJob) return false;
          onPick(job?.id ?? '', job ? jobSearchLabel(job) : '');
        }}
        statuses={['completed']}
        placeholder="No source job. Search completed jobs..."
        ariaLabel="Source job"
        clearLabel="Clear source job"
        className="mt-1"
      />
      {tankJob && (
        <p role="status" className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Job {tankJob.job_number} takes its stock from the tank, so it is not billed here and was not picked.
          {role && hasPageAccess(role, deniedPages, 'jobs') && <> <Link to={`/jobs/${tankJob.id}?tab=billing`} className="font-medium underline">Open job {tankJob.job_number}</Link></>}
        </p>
      )}
    </>
  );
}
