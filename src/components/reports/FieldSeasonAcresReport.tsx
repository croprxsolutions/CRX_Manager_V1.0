import { useState, type ReactNode } from 'react';
import { AlertTriangle, Sprout } from 'lucide-react';
import Dropdown from '../ui/Dropdown';
import SectionCard from '../ui/SectionCard';
import { useLoad } from '../../hooks/useLoad';
import type { UncountedJob } from '../../lib/fieldSeasonAcresChecks';
import { loadSeasonAcresReport, type SeasonAcresRow } from '../../lib/fieldSeasonReportsApi';
import {
  acresText, exactAcres, exactTotalAcres, fieldText, groupAcres, reportDate, seasonAcresColumns, serviceKey, serviceText, tankProductsText, totalAcresText,
  type AcresTotal,
} from '../../lib/fieldSeasonReportFormatting';
import FieldReportFrame from './FieldReportFrame';

const NOTES = [
  'Totals are by the service picked on the job (a CRX sprayer or an outside applicator), not by the rig or person who sprayed.',
  'If the service is changed on an open job, acres already sprayed on that job move to the new service.',
  'A field split between growers has one line for each grower, with that grower\'s share of the acres.',
  'Growers are who pays for the field. A field the crew added is listed under the payer saved with it, or the job\'s customer if none was saved.',
  'Product amounts are for the whole pass and repeat on every line of that pass, so do not add them up.',
  '"No tank record" means the pass was logged without a mixed load. Its acres still count.',
  'Acres show two decimals, so shares of a split field can look 0.01 off the total. The spreadsheet has the exact acres.',
  'Cancelled jobs, acres closed without spraying, and entries the office removed are left out.',
];

const EMPTY = {
  title: 'No sprayed acres for this season',
  description: 'Acres show here once crews log field work on that season\'s spray jobs.',
};

function TotalsList({ title, totals }: { title: string; totals: AcresTotal[] }) {
  return (
    <SectionCard id={`acres-${title.toLowerCase().replaceAll(' ', '-')}`} icon={<Sprout className="h-5 w-5" />} title={title}>
      <dl className="divide-y divide-gray-100 px-4 py-2 text-sm sm:px-5">
        {totals.map((t) => (
          <div key={t.key} className="flex items-baseline justify-between gap-4 py-2">
            <dt className="min-w-0 break-words text-nav-dark">{t.label}</dt>
            <dd className="shrink-0 font-semibold tabular-nums text-nav-dark">{totalAcresText(t.rows)} ac</dd>
          </div>
        ))}
      </dl>
    </SectionCard>
  );
}

const notCounted = (jobs: UncountedJob[]) =>
  `${totalAcresText(jobs)} acres on ${jobs.length} finished ${jobs.length === 1 ? 'job are' : 'jobs are'} not in this report`;

/** Finished with Complete Job, so the acres are on the spray record but no crew entry has them. */
function UncountedJobs({ jobs }: { jobs: UncountedJob[] }) {
  return (
    <SectionCard id="acres-not-counted" icon={<AlertTriangle className="h-5 w-5" />} title="Acres not counted">
      <div className="space-y-2 p-4 text-sm text-nav-dark sm:p-5">
        <p className="font-semibold">{notCounted(jobs)}.</p>
        <p>These jobs were finished with Complete Job and have no crew entry for these acres. Add them yourself before you bill or pay from the totals.</p>
        <ul className="divide-y divide-gray-100">
          {jobs.map((job) => (
            <li key={job.job_number} className="flex items-baseline justify-between gap-4 py-2">
              <span className="min-w-0 break-words">{job.job_number} · {job.grower_name} · {serviceText(job)}</span>
              <span className="shrink-0 font-semibold tabular-nums">{acresText(job.acres)} ac</span>
            </li>
          ))}
        </ul>
      </div>
    </SectionCard>
  );
}

const uncountedLine = (job: UncountedJob) => ({
  date: 'Not in the total', job: job.job_number, grower: job.grower_name, field: 'Finished with no crew entry for these acres',
  acres: exactAcres(job.acres), service: serviceText(job),
});

const phoneRow = (row: SeasonAcresRow): ReactNode => (
  <div className="space-y-1 p-4 text-sm">
    <div className="flex items-baseline justify-between gap-3">
      <p className="min-w-0 break-words font-semibold text-nav-dark">{row.grower_name}</p>
      <p className="shrink-0 font-semibold tabular-nums text-nav-dark">{acresText(row.acres)} ac</p>
    </div>
    <p className="break-words text-nav-dark">{fieldText(row)}</p>
    <p className="text-secondary">{reportDate(row.application_date)} · {row.job_number}</p>
    <p className="break-words text-secondary">{serviceText(row)} · {row.billed_by_crx ? 'Billed by CRX' : 'Not billed by CRX'}</p>
    <p className="break-words text-secondary">Tank (whole pass): {tankProductsText(row)}</p>
  </div>
);

export default function FieldSeasonAcresReport({ season, seasonPicker }: { season: number; seasonPicker: ReactNode }) {
  const [picked, setPicked] = useState('');
  const { reload, ...state } = useLoad(`season-acres:${season}`, () => loadSeasonAcresReport(season), {
    report: { tags: { source: 'fetch', action: 'load_field_season_acres_report' } },
  });
  const all = state.status === 'loaded' ? state.data.rows : [];
  const allUncounted = state.status === 'loaded' ? state.data.uncounted : [];
  const services = groupAcres([...all, ...allUncounted], serviceKey, serviceText);
  // A service that has no acres in the newly picked season falls back to all services.
  const service = services.find((s) => s.key === picked);
  const inService = (row: SeasonAcresRow | UncountedJob) => !service || serviceKey(row) === service.key;
  const rows = all.filter(inService);
  const uncounted = allUncounted.filter(inService);
  const serviceTotals = groupAcres(rows, serviceKey, serviceText);
  const scope = `Season ${season} · ${service?.label ?? 'All services'}`;

  return (
    <FieldReportFrame
      title="Season acres"
      icon={<Sprout className="h-5 w-5" />}
      controls={<>
        {seasonPicker}
        <div className="w-full sm:w-72">
          <Dropdown label="Service" noHelperRow value={service?.key ?? ''} onChange={setPicked} disabled={services.length === 0}
            options={[{ value: '', label: 'All services' }, ...services.map((s) => ({ value: s.key, label: s.label }))]} />
        </div>
      </>}
      state={state}
      onRetry={() => void reload()}
      rows={rows}
      columns={seasonAcresColumns}
      phoneRow={phoneRow}
      summary={`${totalAcresText(rows)} acres on ${rows.length} ${rows.length === 1 ? 'line' : 'lines'}`}
      scope={scope}
      warning={uncounted.length > 0 && <UncountedJobs jobs={uncounted} />}
      totals={
        <div className="grid gap-4 lg:grid-cols-2 print:grid-cols-2">
          <TotalsList title="Acres by service" totals={serviceTotals.map((t) => ({ ...t, label: services.find((s) => s.key === t.key)?.label ?? t.label }))} />
          <TotalsList title="Acres by grower" totals={groupAcres(rows, (r) => r.grower_id, (r) => r.grower_name)} />
        </div>
      }
      notes={NOTES}
      empty={EMPTY}
      csv={{ filename: `season_acres_${season}`, extraLines: [{ date: 'Total', acres: exactTotalAcres(rows) }, ...uncounted.map(uncountedLine)] }}
    />
  );
}
