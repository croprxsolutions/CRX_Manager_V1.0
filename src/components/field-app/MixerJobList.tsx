import { Sprout } from 'lucide-react';
import Button from '../ui/Button';
import EmptyState from '../ui/EmptyState';
import { acresText, perAcre } from './mixerLoadDraft';
import type { MixableJob } from './mixerTabletApi';

interface MixerJobListProps {
  jobs: MixableJob[];
  selected: Set<string>;
  onToggle: (jobId: string) => void;
  onOpenLoad: (loadId: string) => void;
  onListLoads: (job: MixableJob) => void;
  busy: boolean;
}

const acres = (value: number) => `${acresText(value)} ac`;

/** Open jobs to mix for. Tick one, or several that share a tank, then mix. */
export default function MixerJobList({ jobs, selected, onToggle, onOpenLoad, onListLoads, busy }: MixerJobListProps) {
  if (jobs.length === 0) {
    return (
      <EmptyState
        icon={<Sprout className="h-6 w-6" />}
        title="No jobs to mix"
        description="Jobs show here once the office schedules them for field loading."
      />
    );
  }
  return (
    <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
      {jobs.map((job) => {
        const checked = selected.has(job.job_id);
        const lastLoad = job.rig_last_load;
        // A rate reads per acre. A product with no rate, such as one added at the tank, or corrected to 0 shows what went in.
        const mix = job.latest_mix.map((m) => {
          if (m.rate_per_acre == null || m.amount === 0) return `${m.product_name} ${m.amount} ${m.unit} mixed`;
          const unit = m.rate_unit?.trim();
          return `${m.product_name} ${unit ? perAcre(m.rate_per_acre, unit) : `${m.rate_per_acre}/ac`}`;
        });
        return (
          <li key={job.job_id} className={`p-4 ${checked ? 'bg-crx-green-light' : ''}`}>
            <label className="flex min-h-11 cursor-pointer items-start gap-4">
              <input
                type="checkbox"
                checked={checked}
                onChange={() => onToggle(job.job_id)}
                disabled={busy}
                className="mt-1 h-6 w-6 shrink-0 accent-crx-green"
                aria-label={`Mix for ${job.job_number}`}
              />
              <span className="min-w-0 flex-1 space-y-1">
                <span className="block font-heading text-xl font-bold text-nav-dark">
                  {job.job_number} · {job.customer_name}
                </span>
                <span className="block text-base text-nav-dark">{job.field_names.join(', ') || 'No fields listed'}</span>
                <span className="block text-sm text-gray-600 tabular-nums">
                  Rig: {job.rig_name ?? 'not set'} · {acres(job.acres_left)} left of {acres(job.planned_acres)}
                  {job.carried_leftover_gallons ? ` · ${job.carried_leftover_gallons} gal carried on the rig (the tank form shows the current figure)` : ''}
                </span>
                {mix.length > 0 && <span className="block text-sm text-gray-600">Last mix: {mix.join(', ')}</span>}
              </span>
            </label>
            <div className="mt-2 flex flex-wrap gap-2 pl-10">
              {lastLoad && (
                <Button variant="secondary" size="lg" disabled={busy} onClick={() => onOpenLoad(lastLoad.load_id)}>
                  Latest load
                </Button>
              )}
              <Button variant="ghost" size="lg" disabled={busy} onClick={() => onListLoads(job)}>
                All loads
              </Button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
