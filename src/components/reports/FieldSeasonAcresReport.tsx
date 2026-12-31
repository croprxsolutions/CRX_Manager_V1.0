import type { ReactNode } from 'react';
import { AlertTriangle, Sprout } from 'lucide-react';
import Dropdown from '../ui/Dropdown';
import SectionCard from '../ui/SectionCard';
import { useLoad } from '../../hooks/useLoad';
import { entriesOf, leftOutCsv, leftOutGroups, type LeftOutGroup } from '../../lib/fieldSeasonLeftOut';
import { loadSeasonAcresReport, NO_TOTALS, type SeasonAcresRow, type ServiceOf } from '../../lib/fieldSeasonReportsApi';
import {
  acresText, exactAcres, fieldText, groupAcres, nameText, reportDate, RECORD_PRODUCT_LABEL, seasonAcresColumns, serviceKey, serviceText, tankProductsText, totalAcresText,
  type AcresTotal,
} from '../../lib/fieldSeasonReportFormatting';
import FieldReportFrame from './FieldReportFrame';

const NOTES = [
  'Only finished jobs are in the totals. Acres on open jobs, jobs being corrected and possible repeats are listed under "Not in the totals" with the reason.',
  'Totals are by the service picked on the job (a CRX sprayer or an outside applicator), not by the rig or person who sprayed.',
  'A line "From Complete Job" is acres the job was finished with that no counted crew entry shows. It has the day the job was finished with; a crew entry keeps the day the crew logged.',
  'When a job was finished with fewer acres on a field than the crew logged, the totals use the acres it was finished with.',
  'A field split between growers has one line for each grower, with that grower\'s share of the acres. The shares add up to the whole pass.',
  'Growers are who pays for the field. A field the crew added follows its own split in Field Setup on the day it was sprayed. When the split for that day is not known it says "check who pays": its acres are in the service and report totals and in no grower\'s total.',
  'A field on the job with no split counts for the job\'s customer. Create Invoice still asks for a split first.',
  '"Billed by CRX" is the setting saved on the job. It does not say an invoice was made.',
  'If a field\'s payer changes in Field Setup, past acres on jobs with no saved split move to the new payer and can differ from an invoice already made.',
  'Product amounts are for the whole pass and repeat on every line of that pass, so do not add them up.',
  'Product amounts are the ones on the spray record, which can differ from the tank amounts on the job when the gallons per acre do not match the tank.',
  '"No tank record" means the pass was logged without a mixed load. Its acres still count. The products of a job finished with Complete Job are in the Record Book, not here.',
  'Acres show two decimals, so shares of a split field can look 0.01 off the total. The spreadsheet has the exact acres.',
  'Cancelled jobs, acres closed without spraying, and entries the office removed are left out.',
];

const EMPTY = {
  title: 'No finished acres for this season',
  description: 'Acres show here once the office finishes that season\'s spray jobs.',
};

interface TotalLine {
  key: string;
  label: string;
  acres: number;
}

function TotalsList({ idPrefix, title, help, totals }: { idPrefix: string; title: string; help?: string; totals: TotalLine[] }) {
  return (
    <SectionCard id={`${idPrefix}acres-${title.toLowerCase().replaceAll(' ', '-')}`} icon={<Sprout className="h-5 w-5" />} title={title}>
      {help && <p className="px-4 pt-4 text-sm text-secondary sm:px-5">{help}</p>}
      <dl className="divide-y divide-gray-100 px-4 py-2 text-sm sm:px-5">
        {totals.map((t) => (
          <div key={t.key} className="flex items-baseline justify-between gap-4 py-2">
            <dt className="min-w-0 break-words text-nav-dark">{t.label}</dt>
            <dd className="shrink-0 font-semibold tabular-nums text-nav-dark">{acresText(t.acres)} ac</dd>
          </div>
        ))}
      </dl>
    </SectionCard>
  );
}

function NotInTotals({ idPrefix, groups }: { idPrefix: string; groups: LeftOutGroup[] }) {
  const waiting = entriesOf(groups, 'waiting');
  const maybe = entriesOf(groups, 'maybe');
  const replaced = entriesOf(groups, 'replaced');
  return (
    <SectionCard id={`${idPrefix}acres-not-in-totals`} icon={<AlertTriangle className="h-5 w-5" />} title="Not in the totals">
      <div className="space-y-4 p-4 text-sm text-nav-dark sm:p-5">
        <div className="font-semibold">
          {waiting.length > 0 && <p>{totalAcresText(waiting)} acres are not in the totals.</p>}
          {maybe.length > 0 && <p>{totalAcresText(maybe)} acres may already be in the totals another way. The records do not say.</p>}
          {replaced.length > 0 && <p>{totalAcresText(replaced)} acres logged by the crew are not used: the jobs were finished with fewer acres on those fields.</p>}
        </div>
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
      <p className="min-w-0 break-words font-semibold text-nav-dark">{nameText(row.grower_name)}</p>
      <p className="shrink-0 font-semibold tabular-nums text-nav-dark">{acresText(row.acres)} ac</p>
    </div>
    <p className="break-words text-nav-dark">{fieldText(row)}</p>
    <p className="text-secondary">{reportDate(row.application_date)} · {row.job_number}</p>
    <p className="break-words text-secondary">{serviceText(row)} · {row.billed_by_crx ? 'Billed by CRX' : 'Not billed by CRX'}</p>
    <p className="break-words text-secondary">{RECORD_PRODUCT_LABEL}: {tankProductsText(row)}</p>
  </div>
);

export type PickedService = Pick<AcresTotal<SeasonAcresRow>, 'key' | 'label'>;

const NOTHING = { rows: [], held: [], blendOnly: [], totals: NO_TOTALS, byService: [] };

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
  // Every total is the database's own. The rows only tell apart two growers, or two companies, with the same name.
  const byService = report.byService.filter(inService);
  const totals = service ? byService[0] ?? NO_TOTALS : report.totals;
  const serviceTotals: TotalLine[] = byService
    .map((t) => ({ key: serviceKey(t), label: services.find((s) => s.key === serviceKey(t))?.label ?? serviceText(t), acres: t.acres }));
  const growers = groupAcres(rows, (r) => r.grower_id ?? '', (r) => nameText(r.grower_name));
  const growerTotals: TotalLine[] = totals.totals_by_grower
    .map((t) => ({ key: t.grower_id, label: growers.find((g) => g.key === t.grower_id)?.label ?? nameText(t.grower_name), acres: t.acres }));
  const payerNotKnown: TotalLine[] = totals.payer_not_known.map((t) => ({ key: t.reason, label: t.reason, acres: t.acres }));

  return (
    <FieldReportFrame
      title="Season acres"
      icon={<Sprout className="h-5 w-5" />}
      controls={<>
        {seasonPicker}
        <div className="w-full sm:w-72">
          <Dropdown label="Service" noHelperRow value={service?.key ?? ''} onChange={(key) => onPick(services.find((s) => s.key === key) ?? null)} disabled={services.length === 0}
            options={[{ value: '', label: 'All services' }, ...services.map((s) => ({ value: s.key, label: inSeason.includes(s) ? s.label : `${s.label} (none this season)` }))]} />
        </div>
      </>}
      state={state}
      onRetry={() => void reload()}
      rows={rows}
      columns={seasonAcresColumns}
      phoneRow={phoneRow}
      summary={`${acresText(totals.acres)} acres on ${rows.length} ${rows.length === 1 ? 'line' : 'lines'}`}
      scope={`Season ${season} · ${service?.label ?? 'All services'}`}
      leftOut={leftOut.length > 0 ? (idPrefix) => <NotInTotals idPrefix={idPrefix} groups={leftOut} /> : undefined}
      totals={(idPrefix) => (
        <div className="grid gap-4 lg:grid-cols-2 print:grid-cols-2">
          <TotalsList idPrefix={idPrefix} title="Acres by service" totals={[...serviceTotals, { key: 'report', label: 'Report total', acres: totals.acres }]} />
          {growerTotals.length > 0 && <TotalsList idPrefix={idPrefix} title="Acres by grower" totals={growerTotals} />}
          {payerNotKnown.length > 0 && <TotalsList idPrefix={idPrefix} title="Check who pays" totals={payerNotKnown}
            help="These acres are in the service totals and the report total, and in no grower's total." />}
        </div>
      )}
      notes={NOTES}
      empty={service ? { title: 'No finished acres for this service in this season', description: 'Pick another season, or All services.' } : EMPTY}
      csvExtraLines={[
        ...serviceTotals.map((t) => ({ date: 'Service total', service: t.label, total: exactAcres(t.acres) })),
        ...growerTotals.map((t) => ({ date: 'Grower total', grower: t.label, total: exactAcres(t.acres) })),
        ...payerNotKnown.map((t) => ({ date: 'In no grower total', field: t.label, total: exactAcres(t.acres) })),
        { date: 'Report total', total: exactAcres(totals.acres) },
        ...leftOutCsv(leftOut),
      ]}
    />
  );
}
