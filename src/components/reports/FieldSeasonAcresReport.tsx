import type { ReactNode } from 'react';
import { AlertTriangle, Sprout } from 'lucide-react';
import Dropdown from '../ui/Dropdown';
import SectionCard from '../ui/SectionCard';
import { useLoad } from '../../hooks/useLoad';
import { leftOutCsv, leftOutGroups, missingAcres, type LeftOutGroup } from '../../lib/fieldSeasonLeftOut';
import { loadSeasonAcresReport, type SeasonAcresRow, type ServiceOf } from '../../lib/fieldSeasonReportsApi';
import {
  acresText, exactTotalAcres, fieldText, groupAcres, reportDate, seasonAcresColumns, serviceKey, serviceText, tankProductsText, totalAcresText,
  type AcresTotal,
} from '../../lib/fieldSeasonReportFormatting';
import FieldReportFrame from './FieldReportFrame';

const NOTES = [
  'Only finished jobs are in the totals. Acres on open jobs, jobs being corrected and possible repeats are listed under "Not in the totals" until the office settles them.',
  'Totals are by the service picked on the job (a CRX sprayer or an outside applicator), not by the rig or person who sprayed.',
  'A line "From Complete Job" is acres the job was finished with that no crew entry shows.',
  'A field split between growers has one line for each grower, with that grower\'s share of the acres. The shares add up to the whole pass.',
  'Growers are who pays for the field. A field the crew added follows its own split in Field Setup on the day it was sprayed. With no split it says "check who pays", and its acres are in no grower\'s total.',
  'If a field\'s payer changes in Field Setup, past acres on jobs with no saved split move to the new payer and can differ from an invoice already made.',
  'Product amounts are for the whole pass and repeat on every line of that pass, so do not add them up.',
  '"No tank record" means the pass was logged without a mixed load. Its acres still count.',
  'Acres show two decimals, so shares of a split field can look 0.01 off the total. The spreadsheet has the exact acres.',
  'Cancelled jobs, acres closed without spraying, and entries the office removed are left out.',
];

const EMPTY = {
  title: 'No finished acres for this season',
  description: 'Acres show here once the office finishes that season\'s spray jobs.',
};

function TotalsList({ title, totals }: { title: string; totals: AcresTotal<SeasonAcresRow>[] }) {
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

function NotInTotals({ groups }: { groups: LeftOutGroup[] }) {
  const missing = missingAcres(groups);
  return (
    <SectionCard id="acres-not-in-totals" icon={<AlertTriangle className="h-5 w-5" />} title="Not in the totals">
      <div className="space-y-4 p-4 text-sm text-nav-dark sm:p-5">
        <p className="font-semibold">{missing.length > 0 ? `${totalAcresText(missing)} acres are waiting and are not in the totals.` : 'No acres are waiting.'}</p>
        {groups.map((group) => (
          <div key={group.title}>
            <div className="flex items-baseline justify-between gap-4">
              <h3 className="min-w-0 font-semibold">{group.title}</h3>
              <span className="shrink-0 font-semibold tabular-nums">{totalAcresText(group.entries)} ac</span>
            </div>
            <p className="text-secondary">{group.help}</p>
            <ul className="divide-y divide-gray-100">
              {group.lines.map((line, i) => (
                <li key={i} className="flex items-baseline justify-between gap-4 py-2">
                  <span className="min-w-0 break-words">{line.text}</span>
                  <span className="shrink-0 tabular-nums">{acresText(line.acres)} ac</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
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

export type PickedService = Pick<AcresTotal<SeasonAcresRow>, 'key' | 'label'>;

const NOTHING = { rows: [], held: [], blendOnly: [] };

export default function FieldSeasonAcresReport({ season, seasonPicker, picked, onPick }: {
  season: number;
  seasonPicker: ReactNode;
  picked: PickedService | null;
  onPick: (service: PickedService | null) => void;
}) {
  const { reload, ...state } = useLoad(`season-acres:${season}`, () => loadSeasonAcresReport(season), {
    report: { tags: { source: 'fetch', action: 'load_field_season_acres_report' } },
  });
  const report = state.status === 'loaded' ? state.data : NOTHING;
  const named = (row: ServiceOf & { job_number: string | null }) => ({ ...row, job_number: row.job_number ?? 'none' });
  const inSeason: PickedService[] = groupAcres([...report.rows, ...report.held, ...report.blendOnly].map(named), serviceKey, serviceText);
  // A picked service with no acres in this season stays picked and shows none: never another applicator's lines.
  const service = inSeason.find((s) => s.key === picked?.key) ?? picked;
  const services = service && !inSeason.includes(service) ? [...inSeason, service] : inSeason;
  const inService = (row: ServiceOf) => !service || serviceKey(row) === service.key;
  const rows = report.rows.filter(inService);
  const leftOut = leftOutGroups(report.held.filter(inService), report.blendOnly.filter(inService));
  const serviceTotals = groupAcres(rows, serviceKey, serviceText)
    .map((t) => ({ ...t, label: services.find((s) => s.key === t.key)?.label ?? t.label }));
  const growerTotals = groupAcres(rows, (r) => r.grower_id ?? r.grower_name, (r) => r.grower_name);

  return (
    <FieldReportFrame
      title="Season acres"
      icon={<Sprout className="h-5 w-5" />}
      controls={<>
        {seasonPicker}
        <div className="w-full sm:w-72">
          <Dropdown label="Service" noHelperRow value={service?.key ?? ''} onChange={(key) => onPick(services.find((s) => s.key === key) ?? null)} disabled={services.length === 0}
            options={[{ value: '', label: 'All services' }, ...services.map((s) => ({ value: s.key, label: s.label }))]} />
        </div>
      </>}
      state={state}
      onRetry={() => void reload()}
      rows={rows}
      columns={seasonAcresColumns}
      phoneRow={phoneRow}
      summary={`${totalAcresText(rows)} acres on ${rows.length} ${rows.length === 1 ? 'line' : 'lines'}`}
      scope={`Season ${season} · ${service?.label ?? 'All services'}`}
      leftOut={leftOut.length > 0 && <NotInTotals groups={leftOut} />}
      totals={
        <div className="grid gap-4 lg:grid-cols-2 print:grid-cols-2">
          <TotalsList title="Acres by service" totals={serviceTotals} />
          <TotalsList title="Acres by grower" totals={growerTotals} />
        </div>
      }
      notes={NOTES}
      empty={service ? { title: 'No finished acres for this service in this season', description: 'Pick another season, or All services.' } : EMPTY}
      csvExtraLines={[
        ...serviceTotals.map((t) => ({ date: 'Service total', service: t.label, total: exactTotalAcres(t.rows) })),
        ...growerTotals.map((t) => ({ date: 'Grower total', grower: t.label, total: exactTotalAcres(t.rows) })),
        { date: 'Report total', total: exactTotalAcres(rows) },
        ...leftOutCsv(leftOut),
      ]}
    />
  );
}
