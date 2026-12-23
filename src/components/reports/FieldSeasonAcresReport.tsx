import { useState, type ReactNode } from 'react';
import { Sprout } from 'lucide-react';
import Dropdown from '../ui/Dropdown';
import SectionCard from '../ui/SectionCard';
import { useLoad } from '../../hooks/useLoad';
import { loadSeasonAcresReport, type SeasonAcresRow } from '../../lib/fieldSeasonReportsApi';
import {
  acresText, exactTotalAcres, fieldText, groupAcres, reportDate, seasonAcresColumns, serviceKey, serviceText, tankProductsText, totalAcresText,
  type AcresTotal,
} from '../../lib/fieldSeasonReportFormatting';
import FieldReportFrame from './FieldReportFrame';

const NOTES = [
  'Totals are by the service picked on the job (a CRX sprayer or an outside applicator), not by the rig or person who sprayed.',
  'If the service is changed on an open job, acres already sprayed on that job move to the new service.',
  'A field split between growers has one line for each grower, with that grower\'s share of the acres.',
  'Growers are who pays for the field. A field the crew added that was not on the job is listed under the job\'s customer.',
  'Product amounts are for the whole pass and repeat on every line of that pass, so do not add them up.',
  '"No tank record" means the pass was logged without a mixed load. Its acres still count.',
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
  const services = groupAcres(all, serviceKey, serviceText);
  // A service that has no acres in the newly picked season falls back to all services.
  const service = services.find((s) => s.key === picked);
  const rows = service?.rows ?? all;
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
      totals={
        <div className="grid gap-4 lg:grid-cols-2 print:grid-cols-2">
          <TotalsList title="Acres by service" totals={service ? [service] : services} />
          <TotalsList title="Acres by grower" totals={groupAcres(rows, (r) => r.grower_id, (r) => r.grower_name)} />
        </div>
      }
      notes={NOTES}
      empty={EMPTY}
      csv={{ filename: `season_acres_${season}`, totalRow: { date: 'Total', acres: exactTotalAcres(rows) } }}
    />
  );
}
