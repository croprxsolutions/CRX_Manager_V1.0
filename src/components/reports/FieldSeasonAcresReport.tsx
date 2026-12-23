import type { ReactNode } from 'react';
import { AlertTriangle, Sprout } from 'lucide-react';
import Dropdown from '../ui/Dropdown';
import SectionCard from '../ui/SectionCard';
import { useLoad } from '../../hooks/useLoad';
import type { UncountedField } from '../../lib/fieldSeasonAcresChecks';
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
  'Growers are who pays for the field. A field the crew added says "check who pays", and its acres are in no grower\'s total. Look up its split in Field Setup.',
  'If a field\'s payer changes in Field Setup, past acres on jobs with no saved split move to the new payer and can differ from an invoice already made.',
  'Product amounts are for the whole pass and repeat on every line of that pass, so do not add them up.',
  '"No tank record" means the pass was logged without a mixed load. Its acres still count.',
  'Acres show two decimals, so shares of a split field can look 0.01 off the total. The spreadsheet has the exact acres.',
  'Cancelled jobs, acres closed without spraying, and entries the office removed are left out.',
  'Acres filed only from a blend ticket are left out too, and are not listed under "Acres not counted".',
];

const EMPTY = {
  title: 'No sprayed acres for this season',
  description: 'Acres show here once crews log field work on that season\'s spray jobs. Acres filed only from a blend ticket are not counted.',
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

function notCounted(fields: UncountedField[]) {
  const jobs = new Set(fields.map((field) => field.job_number)).size;
  return `${totalAcresText(fields)} acres on ${jobs} finished ${jobs === 1 ? 'job' : 'jobs'} are not in this report`;
}

/** Finished with Complete Job, so the acres are on the spray record but no crew entry has them. */
function UncountedFields({ fields }: { fields: UncountedField[] }) {
  return (
    <SectionCard id="acres-not-counted" icon={<AlertTriangle className="h-5 w-5" />} title="Acres not counted">
      <div className="space-y-2 p-4 text-sm text-nav-dark sm:p-5">
        <p className="font-semibold">{notCounted(fields)}.</p>
        <p>These jobs were finished with Complete Job and have no crew entry for these acres. Before you bill or pay from the totals, open each job to see who pays for the field.</p>
        <ul className="divide-y divide-gray-100">
          {fields.map((field, i) => (
            <li key={i} className="flex items-baseline justify-between gap-4 py-2">
              <span className="min-w-0 break-words">{field.job_number} · {uncountedText(field)} · {serviceText(field)}</span>
              <span className="shrink-0 font-semibold tabular-nums">{acresText(field.acres)} ac</span>
            </li>
          ))}
        </ul>
      </div>
    </SectionCard>
  );
}

/** The field, and a warning when its acres may already be on a line with no field. */
const uncountedText = (field: UncountedField) =>
  `${fieldText(field)}${field.maybeCounted ? ' (may already be counted on this job\'s line with no field)' : ''}`;

const uncountedLine = (field: UncountedField) => ({
  date: 'Not counted, no crew entry', job: field.job_number, grower: 'See the job for who pays', field: uncountedText(field),
  service: serviceText(field), missing: exactAcres(field.acres),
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

export type PickedService = Pick<AcresTotal, 'key' | 'label'>;

export default function FieldSeasonAcresReport({ season, seasonPicker, picked, onPick }: {
  season: number;
  seasonPicker: ReactNode;
  picked: PickedService | null;
  onPick: (service: PickedService | null) => void;
}) {
  const { reload, ...state } = useLoad(`season-acres:${season}`, () => loadSeasonAcresReport(season), {
    report: { tags: { source: 'fetch', action: 'load_field_season_acres_report' } },
  });
  const all = state.status === 'loaded' ? state.data.rows : [];
  const allUncounted = state.status === 'loaded' ? state.data.uncounted : [];
  const inSeason: PickedService[] = groupAcres([...all, ...allUncounted], serviceKey, serviceText);
  // A picked service with no acres in this season stays picked and shows none: never another applicator's lines.
  const service = inSeason.find((s) => s.key === picked?.key) ?? picked;
  const services = service && !inSeason.includes(service) ? [...inSeason, service] : inSeason;
  const inService = (row: SeasonAcresRow | UncountedField) => !service || serviceKey(row) === service.key;
  const rows = all.filter(inService);
  const uncounted = allUncounted.filter(inService);
  const serviceTotals = groupAcres(rows, serviceKey, serviceText)
    .map((t) => ({ ...t, label: services.find((s) => s.key === t.key)?.label ?? t.label }));
  const growerTotals = groupAcres(rows, (r) => r.grower_id, (r) => r.grower_name);
  const scope = `Season ${season} · ${service?.label ?? 'All services'}`;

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
      scope={scope}
      warning={uncounted.length > 0 && <UncountedFields fields={uncounted} />}
      totals={
        <div className="grid gap-4 lg:grid-cols-2 print:grid-cols-2">
          <TotalsList title="Acres by service" totals={serviceTotals} />
          <TotalsList title="Acres by grower" totals={growerTotals} />
        </div>
      }
      notes={NOTES}
      empty={service ? { title: 'No acres for this service in this season', description: 'Pick another season, or All services.' } : EMPTY}
      csvExtraLines={[
        ...serviceTotals.map((t) => ({ date: 'Service total', service: t.label, total: exactTotalAcres(t.rows) })),
        ...growerTotals.map((t) => ({ date: 'Grower total', grower: t.label, total: exactTotalAcres(t.rows) })),
        { date: 'Report total', total: exactTotalAcres(rows) },
        ...uncounted.map(uncountedLine),
      ]}
    />
  );
}
