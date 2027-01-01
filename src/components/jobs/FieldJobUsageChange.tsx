// "Usage changed" on a billed job: what each payer was billed and what the job would bill now. The invoices never change by themselves.
import { formatCents } from '../../lib/money';
import type { FieldJobUsageChange as UsageChange } from '../../types';
import { cannotCompareText } from './fieldJobBillingModel';
import { quantity } from './fieldJobUsageModel';
import { day, type Names } from './fieldWorkReviewModel';

type Payer = UsageChange['payers'][number];

const signedCents = (value: number) => `${value > 0 ? '+' : ''}${formatCents(value)}`;
const change = (was: string, now: string) => (was === now ? was : `${was} → ${now}`);
const exactAcres = (value: number) => quantity(value, 'ac');

function lineText(line: Payer['lines'][number]): string {
  const name = `${line.name}${line.customer_supplied ? " (customer's own)" : ''}`;
  const money = line.customer_supplied ? '' : `, ${change(formatCents(line.amount_billed_cents), formatCents(line.amount_now_cents))}`;
  return `${name}: ${change(quantity(line.quantity_billed, line.unit), quantity(line.quantity_now, line.unit))}${money}`;
}

function fieldText(f: Payer['fields'][number], names: Names): string {
  const products = change(exactAcres(f.product_acres_billed), exactAcres(f.product_acres_now));
  const application = change(exactAcres(f.application_acres_billed), exactAcres(f.application_acres_now));
  const name = names(f.field_id, f.field_name);
  if (products === application) return `${name}: ${products}`;
  return `${name}: ${products} of product, ${application} of application`;
}

/** When something cannot be compared it is left out of both amounts, so they are no bill. Else $0 on one side is no invoice there: only who owes something gets one. */
function payerText(payer: Payer, comparable: boolean): string {
  const billed = formatCents(payer.billed_cents);
  const now = formatCents(payer.now_cents);
  const same = payer.difference_cents === 0;
  if (!comparable) return `${payer.name}: what can be compared was ${billed}, ${same ? 'and is the same now' : `is ${now} now (${signedCents(payer.difference_cents)})`}`;
  if (same) return `${payer.name}: ${billed}, the same total`;
  if (payer.billed_cents === 0) return `${payer.name}: got no invoice, would be billed ${now} now`;
  if (payer.now_cents === 0) return `${payer.name}: billed ${billed}, would get no invoice now`;
  return `${payer.name}: billed ${billed}, would be ${now} now (${signedCents(payer.difference_cents)})`;
}

export default function FieldJobUsageChange({ usage, names }: { usage: UsageChange; names: Names }) {
  if (!usage.changed) return null;
  const dayMoved = usage.first_spray_day_now !== usage.first_spray_day_billed;
  return (
    <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-nav-dark">
      <p className="font-medium">Usage changed since these were billed</p>
      {dayMoved && (
        <p>First sprayed {day(usage.first_spray_day_billed)} when it was billed, {usage.first_spray_day_now ? `${day(usage.first_spray_day_now)} now` : 'not sprayed now'}.</p>
      )}
      {usage.payers.map((payer) => (
        <div key={payer.customer_id}>
          <p className="font-medium">{payerText(payer, usage.unknown.length === 0)}</p>
          <ul className="list-disc pl-5">
            {payer.lines.map((line) => <li key={`${line.kind}:${line.product_id}:${line.customer_supplied}`}>{lineText(line)}</li>)}
            {payer.fields.map((f) => <li key={f.field_id}>{fieldText(f, names)}</li>)}
          </ul>
        </div>
      ))}
      {usage.unknown.length > 0 && (
        <ul className="list-disc pl-5">
          {usage.unknown.map((item) => <li key={`${item.product_id}:${item.customer_supplied}:${item.why}`}>{cannotCompareText(item)}</li>)}
          <li>Until then, the field changes shown here may not be complete.</li>
        </ul>
      )}
      {usage.needs_pick.length > 0 && (
        <p>{usage.needs_pick.map((p) => p.name).join(', ')}: more than 5% off plan now, so an amount has to be chosen to bill again.</p>
      )}
      <p>The invoices do not change by themselves. To bill the job as it is now, send them back and make them again.</p>
    </div>
  );
}
