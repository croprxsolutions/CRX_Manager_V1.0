// The tanks mixed for a batch field job, as the office sees them: the ones needing a look first, with why. Warnings only;
// none of them stops the job from closing or billing.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import Badge from '../ui/Badge';
import Button from '../ui/Button';
import { LEFTOVER_LABELS } from '../field-app/mixerLoadDraft';
import { tankCode } from '../field-app/tankCode';
import { quantity, tankFlagText, tankRateText, when, type UsageFlag, type UsageTank } from './fieldJobUsageModel';
import { acres } from './fieldWorkReviewModel';
import type { UsageReading } from './useFieldWork';

const gallons = (value: number | null) => `${Number(value ?? 0).toLocaleString('en-US', { maximumFractionDigits: 2 })} gal`;

function TankCard({ tank, flags, rates, rig, product, fixTo }: {
  tank: UsageTank; flags: UsageFlag[]; rates: { key: string; text: string }[]; rig: string | null; product: (id: string) => { name: string; unit: string | null }; fixTo: string | null;
}) {
  const used = tank.contents.map((c) => {
    const { name, unit } = product(c.product_id);
    return `${name}${c.customer_supplied ? " (customer's own)" : ''} ${quantity(c.used, unit)}`;
  });
  const carried = Number(tank.carried_in_gallons ?? 0);
  return (
    <li className={`rounded-lg border p-3 text-sm ${flags.length > 0 ? 'border-amber-200 bg-amber-50' : 'border-gray-200'}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-nav-dark">{tankCode(tank.load_id)}{rig ? ` · ${rig}` : ''} · mixed {when(tank.confirmed_at)}</span>
        {flags.length > 0 && <Badge variant="warning" normalCase>Needs a look</Badge>}
      </div>
      {flags.map((flag) => <p key={flag.code} className="mt-1 text-nav-dark">{tankFlagText(flag)}</p>)}
      {rates.length > 0 && (
        <>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-nav-dark">{rates.map((rate) => <li key={rate.key}>{rate.text}</li>)}</ul>
          <p className="mt-1 text-nav-dark">Check the gallons per acre.</p>
        </>
      )}
      <p className="mt-1 text-secondary">
        {gallons(tank.finished_gallons)} mixed{tank.mixed_by_name ? ` by ${tank.mixed_by_name}` : ''}{carried > 0 ? `, ${gallons(carried)} carried in` : ''}.
        {' '}Leftover: {tank.leftover_disposition ? `${LEFTOVER_LABELS[tank.leftover_disposition]}${Number(tank.leftover_gallons) > 0 ? `, ${gallons(tank.leftover_gallons)}` : ''}` : 'not recorded'}.
      </p>
      <p className="text-secondary">Used: {used.length > 0 ? used.join(', ') : 'no product'}</p>
      <p className="text-secondary">Sprayed: {tank.acres_by_job.length > 0 ? tank.acres_by_job.map((j) => `${acres(j.acres)} on ${j.job_number}`).join(', ') : 'no passes'}</p>
      {fixTo && <Link to={fixTo} aria-label={`Correct ${tankCode(tank.load_id)}`} className="mt-2 inline-flex min-h-11 items-center font-medium text-crx-green underline">Correct this tank</Link>}
    </li>
  );
}

export default function FieldJobTankLog({ reading, rigName, passNumber, canCorrect }: {
  reading: UsageReading; rigName: (id: string | null) => string | null; passNumber: (recordId: string) => number;
  /** The person may correct a tank now; the database checks again. */
  canCorrect: boolean;
}) {
  const [all, setAll] = useState(false);
  const { usage, otherProducts } = reading;
  if (usage.tanks.length === 0) return null;
  const flagsOf = (tank: UsageTank) => usage.flags.filter((flag) => flag.load_id === tank.load_id);
  const ratesOf = (tank: UsageTank) => (usage.tank_rates ?? []).filter((rate) => rate.load_id === tank.load_id)
    .map((rate) => ({ rate, pass: passNumber(rate.record_id) }))
    .sort((a, b) => a.rate.product_name.localeCompare(b.rate.product_name) || a.pass - b.pass)
    .map(({ rate, pass }) => ({ key: `${rate.record_id}:${rate.product_id}`, text: tankRateText(usage, rate, pass) }));
  const flagged = usage.tanks.filter((tank) => flagsOf(tank).length > 0);
  const shown = all ? [...flagged, ...usage.tanks.filter((tank) => !flagged.includes(tank))] : flagged;
  const listed = new Map(usage.products.map((p) => [p.product_id, { name: p.product_name, unit: p.unit }]));
  const product = (id: string) => listed.get(id) ?? otherProducts.get(id) ?? { name: 'Another product', unit: null };
  const rest = usage.tanks.length - flagged.length;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-medium text-nav-dark">Tanks ({usage.tanks.length})</h4>
        {rest > 0 && (
          <Button size="sm" variant="ghost" className="min-h-11" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? (flagged.length > 0 ? 'Show only tanks needing a look' : 'Hide tanks') : 'Show all tanks'}
          </Button>
        )}
      </div>
      <p className="text-sm text-secondary">
        {flagged.length === 0 ? 'No tank needs a look.' : `${flagged.length} need${flagged.length === 1 ? 's' : ''} a look. This does not stop closing or billing.`}
      </p>
      {shown.length > 0 && (
        <ul className="space-y-2">
          {shown.map((tank) => (
            <TankCard key={tank.load_id} tank={tank} flags={flagsOf(tank)} rates={ratesOf(tank)} rig={rigName(tank.vehicle_id)} product={product}
              fixTo={canCorrect ? `/mixer?load=${tank.load_id}&job=${usage.job_id}` : null} />
          ))}
        </ul>
      )}
    </div>
  );
}
