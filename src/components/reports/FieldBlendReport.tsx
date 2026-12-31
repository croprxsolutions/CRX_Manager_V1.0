import type { ReactNode } from 'react';
import { Beaker } from 'lucide-react';
import Badge from '../ui/Badge';
import DatePicker from '../ui/DatePicker';
import { useLoad } from '../../hooks/useLoad';
import { loadBlendReport, type BlendReportRow } from '../../lib/fieldSeasonReportsApi';
import {
  blendAmountText, blendColumns, blendGrowersText, blendJobsText, blendLoadText, blendSourceText, blendWorkText, NO_WORK, reportDate,
} from '../../lib/fieldSeasonReportFormatting';
import FieldReportFrame from './FieldReportFrame';

const NOTES = [
  'One line for each product and source in each mixed load. Lines with the same Load code came from one fill. "Customer supplied" is product the grower brought.',
  'From and To go by the day a load was mixed or entered, not the day it was sprayed.',
  'Only loads mixed on the Mixer Tablet or entered by the office as field loads are listed, not blend tickets.',
  '"Sprayed on" is what the crew logged. The office may still be checking or correcting it, and a pass logged twice shows twice, so do not bill or pay from those acres.',
  'Growers are the customers on the load\'s jobs, not each grower who shares a field.',
  'A load shared by jobs in two seasons shows its full amount in both seasons, so do not add seasons together.',
  'Product left in the tank and carried into the next load counts on the load it was first mixed in. The fields sprayed with it from the next load are not listed for it.',
  'A product corrected to zero is not listed, unless the load has nothing else in it: then the load stays, with the product at 0.',
  'Products and companies show the name they have now, also on loads mixed before a rename.',
];

const workCell = (row: BlendReportRow) => (row.work.length === 0 ? <Badge variant="warning" normalCase>{NO_WORK}</Badge> : blendWorkText(row));
const sourceCell = (row: BlendReportRow) => (row.customer_supplied ? <Badge variant="info" normalCase>{blendSourceText(row)}</Badge> : blendSourceText(row));

const phoneRow = (row: BlendReportRow): ReactNode => (
  <div className="space-y-1 p-4 text-sm">
    <div className="flex items-baseline justify-between gap-3">
      <p className="min-w-0 break-words font-semibold text-nav-dark">{row.product_name}</p>
      <p className="shrink-0 font-semibold tabular-nums text-nav-dark">{blendAmountText(row)}</p>
    </div>
    <p>{sourceCell(row)}</p>
    <p className="text-secondary">{reportDate(row.load_date)} · {row.vehicle_name} · Load {blendLoadText(row)}</p>
    <p className="break-words text-secondary">{blendGrowersText(row)} · {blendJobsText(row)}</p>
    <div className="break-words text-secondary">{workCell(row)}</div>
  </div>
);

function blendSummary(rows: BlendReportRow[]): string {
  const loads = new Set(rows.map((r) => r.load_id)).size;
  const noWork = new Set(rows.filter((r) => r.work.length === 0).map((r) => r.load_id)).size;
  const text = `${rows.length} product ${rows.length === 1 ? 'line' : 'lines'} from ${loads} ${loads === 1 ? 'load' : 'loads'}`;
  return noWork === 0 ? text : `${text}; ${noWork} ${noWork === 1 ? 'load has' : 'loads have'} no spraying logged`;
}

function dateScope(from: string | null, to: string | null): string {
  if (from && to) return `${reportDate(from)} to ${reportDate(to)}`;
  if (from) return `from ${reportDate(from)}`;
  return to ? `up to ${reportDate(to)}` : 'All dates';
}

export interface BlendDates {
  from: string | null;
  to: string | null;
}

export default function FieldBlendReport({ season, seasonPicker, dates, onDates }: {
  season: number;
  seasonPicker: ReactNode;
  dates: BlendDates;
  onDates: (dates: BlendDates) => void;
}) {
  const { from, to } = dates;
  const datesCrossed = from !== null && to !== null && from > to;
  const { reload, ...state } = useLoad(datesCrossed ? null : `field-blend:${season}:${from}:${to}`, () => loadBlendReport(season, from, to), {
    report: { tags: { source: 'fetch', action: 'load_field_blend_report' } },
  });
  const rows = state.status === 'loaded' ? state.data.rows : [];

  return (
    <FieldReportFrame
      title="Blend report"
      icon={<Beaker className="h-5 w-5" />}
      controls={<>
        {seasonPicker}
        <div className="w-full sm:w-48"><DatePicker label="From" value={from} onChange={(day) => onDates({ from: day, to })} /></div>
        <div className="w-full sm:w-48">
          <DatePicker label="To" value={to} onChange={(day) => onDates({ from, to: day })} error={datesCrossed ? 'To must be on or after From.' : undefined} />
        </div>
      </>}
      state={state}
      onRetry={() => void reload()}
      rows={rows}
      columns={blendColumns}
      renderers={{ work: workCell, source: sourceCell }}
      phoneRow={phoneRow}
      summary={blendSummary(rows)}
      scope={`Season ${season} · ${dateScope(from, to)}`}
      notes={NOTES}
      empty={{
        title: 'No field loads found',
        description: from || to ? 'No confirmed loads for this season in these dates. Try a wider date range.' : 'Loads show here once they are mixed on the Mixer Tablet or entered by the office.',
      }}
    />
  );
}
