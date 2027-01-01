// What a closed tank-stock job would bill, before any invoice exists: what is still missing with the button that answers it,
// each line's price, who pays, and Make invoices.
import { useState, type ReactNode } from 'react';

import { Link } from 'react-router-dom';
import Badge from '../ui/Badge';
import Button from '../ui/Button';
import DataTable, { type Column } from '../ui/DataTable';
import { formatCents } from '../../lib/money';
import { formatSharePct } from '../../lib/statusLabel';
import type { FieldJobInvoicesView, JobStatus } from '../../types';
import {
  alwaysFree, belowCostLines, billingGate, chooseFieldJobBilling, gateText, jobPricePick, jobPriceSaved, lineKey, neverBilled, pickFacts, priceOptions, pricesToSave, priceText, reasonText, sourceText,
  type Asked, type Asking, type BillingPick, type BillingProblem, type BillPayer, type BillPreview, type BillReason, type BillSplit, type JobBillLine, type PickDraft, type PickFacts,
} from './fieldJobBillingModel';
import FieldJobMakeInvoices from './FieldJobMakeInvoices';
import FieldJobPickDialog, { type PickAnswer } from './FieldJobPickDialog';
import { quantity, when, type FieldJobUsage } from './fieldJobUsageModel';
import { DecisionDialog } from './FieldJobUsagePanel';
import { BillingRefusal } from './FieldJobWriteDialog';
import { day, type Names } from './fieldWorkReviewModel';
import PageLink from './PageLink';
import { isProblem, type Refusal, type SendBilling, type Typed } from './useFieldJobBilling';
import type { Send } from './useFieldWork';
import type { DialogHost } from './useWriteDialog';

export interface BillPreviewProps extends DialogHost {
  /** The status the job has from this person's own write. */
  onWritten: (jobId: string, status: JobStatus) => void;
  jobId: string; preview: BillPreview; view: FieldJobInvoicesView; usage: FieldJobUsage | null; names: Names;
  isAdmin: boolean; hasUnsavedEdits: boolean; waiting: boolean;
  /** Usage has not been read with this work yet. Choosing an amount and making invoices wait for it. */
  usageWaiting: boolean;
  /** Field work's own write, for the amount to bill. */
  sendWork: Send; send: SendBilling;
  /** Save all prices: the product it is at, of how many. */
  saving: [number, number] | null; savePrices: () => Promise<void>;
}

const factsOf = (preview: BillPreview, what: Asking) => (what.kind === 'amount' ? null : pickFacts(preview, what.kind === 'price' ? what.productId : null));

const smallButton = 'min-h-11 whitespace-nowrap';

function QuestionAction({ reason, usage, usageWaiting, waiting, onAsk }: Pick<BillPreviewProps, 'usage' | 'usageWaiting' | 'waiting'> & { reason: BillReason; onAsk: (asking: Asking) => void }) {
  const ask = (label: string, asking: Asking, name: string) => (
    <Button size="sm" variant="secondary" className={smallButton} disabled={waiting || (asking.kind === 'amount' && usageWaiting)} aria-label={`${label}: ${name}`} onClick={() => onAsk(asking)}>{label}</Button>
  );
  const { product_id: id, product_name: name } = reason;
  switch (reason.code) {
    case 'DECISION_NEEDED': return id && usage ? ask('Choose amount', { kind: 'amount', productId: id }, name ?? '') : null;
    case 'ZERO_PRICE': return id ? ask('Set price', { kind: 'price', productId: id }, name ?? '') : null;
    case 'PRICE_PICK_NEEDED': return id ? ask('Choose price', { kind: 'price', productId: id }, name ?? '') : null;
    case 'SERVICE_RATE_NEEDED': return ask('Set rate', { kind: 'rate' }, reason.service_name ?? 'application');
    case 'UNIT_CHANGED':
    case 'COST_MISSING': return id ? <PageLink to={`/products/${id}`}>Open product</PageLink> : null;
    case 'FIELD_PAYER_MISSING': return reason.field_id ? <PageLink to={`/fields/${reason.field_id}`}>Open field</PageLink> : null;
    default: return null;
  }
}

/** For two prices or more; one has its own button. */
function SaveAllPrices({ count, saving, waiting, onSave }: Pick<BillPreviewProps, 'saving' | 'waiting'> & { count: number; onSave: () => void }) {
  if (count < 2) return null;
  return <Button size="sm" className={smallButton} disabled={waiting} onClick={onSave}>{saving ? `Saving ${saving[0]} of ${saving[1]}` : 'Save all prices'}</Button>;
}

/** `open` is false when nothing here can be answered: the job is on an invoice, or nothing was sprayed. */
function Questions({ rows, open, all }: { rows: { key: string; text: string; action: ReactNode }[]; open: boolean; all: ReactNode }) {
  if (rows.length === 0) return null;
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-nav-dark">
      {open && (
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2"><p className="font-medium">Before this job can be billed</p>{all}</div>
      )}
      <ul className="divide-y divide-amber-200">
        {rows.map((row) => (
          <li key={row.key} className="flex flex-col items-start gap-2 py-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="min-w-0">{row.text}</span>{row.action}
          </li>
        ))}
      </ul>
    </div>
  );
}

const amountText = (line: { amount_cents: number | null; customer_supplied: boolean }) => (line.amount_cents === null ? 'Not settled' : formatCents(line.amount_cents));
const lineUnit = (line: { kind: string; unit: string | null }) => (line.kind === 'service' ? 'acre' : line.unit);
const linePrice = (line: { kind: string; unit: string | null; unit_price_cents: number | null; customer_supplied: boolean }) =>
  (line.customer_supplied ? 'No charge' : line.unit_price_cents === 0 ? 'No charge' : priceText(line.unit_price_cents, lineUnit(line)));

/** The job's line: with payers at prices of their own, no one price times the amount is its total. */
const jobLinePrice = (line: JobBillLine) => (line.one_price === false && line.amount_cents !== null ? 'By payer' : linePrice(line));

function LineName({ line, belowCost }: { line: { name: string; customer_supplied: boolean }; belowCost?: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="font-medium text-nav-dark">{line.name}{line.customer_supplied && <span className="font-normal text-secondary"> (customer&apos;s own)</span>}</span>
      {belowCost && <span className="whitespace-nowrap"><Badge variant="warning" normalCase>Below cost</Badge></span>}
    </span>
  );
}

/** Where a line's price came from, and who chose it when the office did. */
function PriceFrom({ line, preview }: { line: JobBillLine; preview: BillPreview }) {
  const priced = line.kind === 'service' ? preview.service : preview.prices.find((p) => p.product_id === line.product_id);
  if (line.customer_supplied || !priced) return null;
  // The spraying at one payer's own rate, when that payer is not the job's customer.
  const ownRate = line.kind === 'service' && line.price_source === null && line.unit_price_cents !== null;
  const source = ownRate ? "The payer's own or the standard rate" : sourceText(line.price_source, 'source_quote_number' in priced ? priced.source_quote_number : null, line.kind === 'service');
  return (
    <span className="text-sm text-secondary">
      {line.one_price === false && line.amount_cents !== null && <span className="block text-nav-dark">Each payer&apos;s own {line.kind === 'service' ? 'rate, or the standard one' : 'price'}, shown below.</span>}
      {source}
      {priced.pick && <>{source && '. '}Chosen by {priced.pick.by_name ?? 'the office'}, {when(priced.pick.at)}{priced.pick.reason ? `: ${priced.pick.reason}` : ''}</>}
      {priced.pick_lapsed && <span className="block text-nav-dark">An earlier choice no longer applies, because the job changed after it.</span>}
    </span>
  );
}

function JobLines({ preview, canPick, waiting, onAsk }: { preview: BillPreview; canPick: boolean; waiting: boolean; onAsk: (asking: Asking) => void }) {
  const below = new Set(belowCostLines(preview).map(lineKey));
  const action = (line: JobBillLine) => {
    const price = preview.prices.find((p) => p.product_id === line.product_id);
    if (!canPick || line.customer_supplied || (line.kind === 'product' && (price?.status !== 'ok' || alwaysFree(price)))) return null;
    if (line.kind === 'service' && preview.service?.rate_cents === null) return null;
    const what = line.kind === 'service' ? 'rate' : 'price';
    return (
      <Button size="sm" variant="ghost" className={smallButton} disabled={waiting} aria-label={`Change ${what}: ${line.name}`}
        onClick={() => onAsk(line.kind === 'service' ? { kind: 'rate' } : { kind: 'price', productId: line.product_id! })}>Change {what}</Button>
    );
  };
  const name = (line: JobBillLine) => <LineName line={line} belowCost={below.has(lineKey(line))} />;
  const columns: Column<JobBillLine>[] = [
    { key: 'name', header: 'Line', render: name },
    { key: 'quantity', header: 'Amount', className: 'text-right whitespace-nowrap tabular-nums', render: (l) => quantity(l.quantity, l.unit) },
    { key: 'price', header: 'Price', className: 'text-right whitespace-nowrap tabular-nums', render: jobLinePrice },
    { key: 'from', header: 'Price from', render: (l) => <PriceFrom line={l} preview={preview} /> },
    { key: 'total', header: 'Total', className: 'text-right whitespace-nowrap tabular-nums', render: amountText },
    ...(canPick ? [{ key: 'actions', header: <span className="sr-only">Actions</span>, render: action }] : []),
  ];
  return (
    <div className="space-y-2">
      <h5 className="text-sm font-medium text-nav-dark">What the job bills</h5>
      <DataTable data={preview.lines} columns={columns} emptyTitle="Nothing to bill"
        mobileRow={(l) => (
          <div className="space-y-1 p-3 text-sm">
            <div className="flex items-start justify-between gap-3">{name(l)}<span className="shrink-0 whitespace-nowrap font-medium tabular-nums text-nav-dark">{amountText(l)}</span></div>
            <p className="tabular-nums text-nav-dark">{quantity(l.quantity, l.unit)} · {jobLinePrice(l)}</p>
            <PriceFrom line={l} preview={preview} />
            <div>{action(l)}</div>
          </div>
        )} />
    </div>
  );
}

const shares = (parts: { name: string; percent: number }[]) => parts.map((p) => `${p.name} ${formatSharePct(Number(p.percent))}`).join(', ');
function setupText(split: BillSplit): string {
  const days = [...new Set(split.field_setup.map((s) => s.spray_day))];
  return days.map((date) => {
    const rows = split.field_setup.filter((s) => s.spray_day === date);
    const text = rows.every((s) => Number(s.product_percent) === Number(s.application_percent))
      ? shares(rows.map((s) => ({ name: s.name, percent: s.product_percent })))
      : rows.map((s) => `${s.name} ${formatSharePct(Number(s.product_percent))} of products and ${formatSharePct(Number(s.application_percent))} of the application`).join(', ');
    return days.length > 1 ? `${day(date)}: ${text}` : text;
  }).join('; ');
}
const totalsText = (totals: BillSplit['payer_totals']) => (totals ?? []).map((t) => `${t.name} ${formatCents(Number(t.total_cents ?? 0))}`).join(', ');

/** Fields whose split on the job is not Field Setup's: both, with each payer's dollars. */
function Splits({ preview, names, canPick, waiting, onPick }: {
  preview: BillPreview; names: Names; canPick: boolean; waiting: boolean; onPick: (fieldId: string, value: 'job_split' | 'auto') => void;
}) {
  if (preview.splits.length === 0) return null;
  return (
    <div className="space-y-2">
      <h5 className="text-sm font-medium text-nav-dark">Who pays, where the job and Field Setup differ</h5>
      {preview.splits.map((split) => {
        const onJob = split.using === 'job_split';
        const now = preview.complete ? totalsText(split.payer_totals) : '';
        const other = totalsText(split.payer_totals_other); // sent only when that split's bill is complete, also while the one in use is not
        const name = names(split.field_id, split.field_name);
        const row = (label: string, text: string, inUse: boolean, dollars: string) => (
          <div><dt className="font-medium text-nav-dark">{label}{inUse && <span className="font-normal text-secondary"> (used now)</span>}</dt>
            <dd className="text-nav-dark">{text}{dollars && <span className="block tabular-nums text-secondary">Job total: {dollars}</span>}</dd></div>
        );
        return (
          <div key={split.field_id} className="space-y-2 rounded-lg border border-gray-200 p-3 text-sm">
            <p className="font-medium text-nav-dark">{name}</p>
            <dl className="grid gap-2 sm:grid-cols-2">
              {row('Field Setup', setupText(split), !onJob, onJob ? other : now)}
              {split.job_split.length > 0 && row("The job's own split", shares(split.job_split), onJob, onJob ? now : other)}
            </dl>
            {split.pick_lapsed && <p className="text-nav-dark">The job&apos;s split was chosen before and then changed, so Field Setup&apos;s is used again.</p>}
            {canPick && onJob && <Button size="sm" variant="secondary" className={smallButton} disabled={waiting} aria-label={`Use Field Setup on ${name}`} onClick={() => onPick(split.field_id, 'auto')}>Use Field Setup</Button>}
            {canPick && !onJob && split.can_use_job_split && <Button size="sm" variant="secondary" className={smallButton} disabled={waiting} aria-label={`Use the job's split on ${name}`} onClick={() => onPick(split.field_id, 'job_split')}>Use the job&apos;s split</Button>}
          </div>
        );
      })}
    </div>
  );
}

function Payer({ payer, complete, names }: { payer: BillPayer; complete: boolean; names: Names }) {
  const fields = payer.fields ?? [];
  return (
    <li className="p-3 text-sm">
      <div className="flex items-start justify-between gap-3">
        <span className="font-medium text-nav-dark">{payer.name}</span>
        <span className="shrink-0 whitespace-nowrap font-medium tabular-nums text-nav-dark">{complete ? formatCents(payer.total_cents) : 'Not settled'}</span>
      </div>
      {fields.length > 0 && <p className="text-secondary">{fields.map((f) => `${names(f.field_id, f.field_name ?? 'Field')} ${quantity(f.acres, 'ac')}`).join(', ')}</p>}
      {payer.sales_rep_name && <p className="text-secondary">Sales rep: {payer.sales_rep_name}</p>}
      {payer.gets_invoice === false && <p className="text-nav-dark">Owes $0.00, so gets no invoice.</p>}
      <ul className="mt-1 divide-y divide-gray-100">
        {payer.lines.map((line) => (
          <li key={lineKey(line)} className="flex items-baseline justify-between gap-3 py-1">
            <span className="min-w-0"><LineName line={line} /> <span className="tabular-nums text-secondary">{quantity(line.quantity, line.unit)}{line.customer_supplied ? '' : ` · ${linePrice(line)}`}</span></span>
            <span className="shrink-0 whitespace-nowrap tabular-nums text-nav-dark">{amountText(line)}</span>
          </li>
        ))}
      </ul>
    </li>
  );
}

/** What a price dialog was refused, with what was filled in: for one application that is not a rate for another. */
const keptFor = (asked: Asked, now: PickFacts, refusal: Refusal | null) => (refusal?.pick?.asked === asked
  ? { refused: refusal.text, draft: asked.seen?.id === now.id ? refusal.pick.draft : undefined } : { refused: null });

/** The dialog a question or a line's button opened. */
function AskedDialog({ asked, preview, usage, usageWaiting, names, waiting, sendWork, refusal, onPick, onLooked, onClose }: Pick<BillPreviewProps, 'preview' | 'usage' | 'usageWaiting' | 'names' | 'waiting' | 'sendWork' | 'refusal'> & {
  asked: Asked; onPick: (target: Pick<BillingPick, 'kind' | 'target'>, answer: PickAnswer, draft: PickDraft) => Promise<BillingProblem | null>; onLooked: () => void; onClose: () => void;
}) {
  const { what, seen } = asked;
  if (what.kind === 'amount') {
    const product = usage?.products.find((p) => p.product_id === what.productId && !p.customer_supplied);
    return usage && product ? <DecisionDialog key={product.state} usage={usage} product={product} names={names} busy={waiting || usageWaiting} send={sendWork} onClose={onClose} /> : null;
  }
  const now = factsOf(preview, what);
  if (!seen || !now) return null;
  const shared = { seen, now, ...keptFor(asked, now, refusal), onLooked, busy: waiting, onClose };
  // A price or rate set here is one for the whole job, also for a payer with one of their own.
  const shareJob = preview.payers.length > 1;
  if (what.kind === 'price') {
    const price = preview.prices.find((p) => p.product_id === what.productId);
    return price ? (
      <FieldJobPickDialog {...shared} title={`Price${shareJob ? ' for everyone on the job' : ''}: ${price.product_name}`} unit={price.unit} {...priceOptions(price)} canGoBack={price.pick !== null}
        onSave={(answer, draft) => onPick({ kind: 'price', target: price.product_id }, answer, draft)} />
    ) : null;
  }
  const { service } = preview;
  if (!service) return null;
  const rate = service.stored_rate_cents;
  const everyone = shareJob || now.price === "Each payer's own";
  return (
    <FieldJobPickDialog key={service.service_id} {...shared} title={`Rate${everyone ? ' for everyone on the job' : ''}: ${service.name ?? 'application'}`} unit="acre" unusable={[]}
      options={rate ? [{ key: 'spray_day', cents: rate, source: 'spray_day', label: `${priceText(rate, 'acre')}: ${sourceText('spray_day', null, true)}` }] : []}
      canGoBack={service.pick !== null} onSave={(answer, draft) => onPick({ kind: 'service_rate', target: null }, answer, draft)} />
  );
}

function Gate({ code, isAdmin }: { code: string | null; isAdmin: boolean }) {
  if (code === null) return null;
  const start = isAdmin ? <> <Link to="/settings" className="font-medium text-crx-green underline">Set it in Settings</Link>, under Billing.</> : ' An admin sets it in Settings.';
  return <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-nav-dark">{gateText(code)}{code === 'NO_START_DATE' && start}</p>;
}

function Payers({ preview, names }: { preview: BillPreview; names: Names }) {
  const many = preview.payers.length > 1;
  return (
    <div className="space-y-2">
      <h5 className="text-sm font-medium text-nav-dark">{many ? 'Each payer' : 'Payer'}</h5>
      <ul className="divide-y divide-gray-200 rounded-lg border border-gray-200">
        {preview.payers.map((payer) => <Payer key={payer.customer_id} payer={payer} complete={preview.complete} names={names} />)}
        {many && preview.complete && (
          <li className="flex justify-between gap-3 bg-cream p-3 text-sm font-medium text-nav-dark"><span>All payers</span><span className="tabular-nums">{formatCents(preview.total_cents)}</span></li>
        )}
      </ul>
    </div>
  );
}

const NOT_BILLABLE = new Set(['ALREADY_INVOICED', 'ENDED_UNSPRAYED']);
/** An office answer as it was given, to show again if it was refused. */
const answerText = ({ value, source, reason }: BillingPick) => [source === null && /^\d+$/.test(value) ? formatCents(Number(value)) : null, reason].filter(Boolean).join(', ') || null;

/** A one-click choice whose answer never came; it has no dialog to say so in. A later reading that shows a price did get
 * saved ends its warning, because there is nothing left to press again. */
function useLostChoice(preview: BillPreview) {
  const [lost, setLost] = useState<{ text: string; sent: BillingPick } | null>(null);
  if (lost && jobPriceSaved(preview, lost.sent)) setLost(null);
  return [lost, setLost] as const;
}

export default function FieldJobBillPreview(props: BillPreviewProps) {
  const { jobId, preview, view, usage, usageWaiting, names, isAdmin, waiting, sendWork, send, saving, savePrices, recheck, refusal, forget } = props;
  // A price dialog that was refused comes back after a reload that took it off the screen.
  const [asked, setAsked] = useState<Asked | null>(refusal?.pick?.asked ?? null);
  const [lost, setLost] = useLostChoice(preview);
  const [unanswered, setUnanswered] = useState(false);
  const billable = preview.status === 'completed' && !preview.reasons.some((r) => NOT_BILLABLE.has(r.code));
  const gate = billable ? billingGate(view, preview) : view.blocked_by;
  // Nothing is asked about a job that CRX does not bill, only said why.
  const never = neverBilled(view, preview);
  const canPick = billable && !never;
  const ask = (what: Asking) => setAsked({ what, seen: factsOf(preview, what) });
  // The reload took the product or the application off the job, or found that it is never billed, and its dialog goes with it.
  const gone = (what: Asking) => (what.kind === 'amount' ? !usage?.products.some((p) => p.product_id === what.productId && !p.customer_supplied) : !factsOf(preview, what));
  if (asked && (never || gone(asked.what))) setAsked(null);

  const pick = async (choice: BillingPick, from?: Typed['pick']) => {
    setLost(null);
    const answer = await send('choose_field_job_billing', [preview.state, choice], (key) => chooseFieldJobBilling(jobId, preview.state, choice, key),
      { typed: answerText(choice), of: preview.state, pick: from });
    const failed = isProblem(answer) ? answer : null;
    setUnanswered(failed?.unanswered ?? false);
    return failed;
  };
  const pickHere = async (choice: BillingPick) => {
    const failed = await pick(choice);
    if (failed?.unanswered) setLost({ text: failed.text, sent: choice });
  };
  const pickInDialog = async (target: Pick<BillingPick, 'kind' | 'target'>, answer: PickAnswer, draft: PickDraft) => {
    const failed = await pick({ ...target, ...answer }, asked ? { asked, draft } : undefined);
    if (!failed) setAsked(null);
    return failed;
  };
  const close = () => {
    if (waiting) return;
    setAsked(null);
    forget();
    // A save whose answer never came may have gone through: show the job as it is now.
    if (unanswered) { setUnanswered(false); void recheck(); }
  };

  const keyOf = (reason: BillPreview['reasons'][number]) => `${reason.code}:${reason.product_id ?? reason.field_id ?? ''}`;
  const toSave = never ? [] : pricesToSave(preview, isAdmin);
  const rows = [
    // A product on the job as the customer's own and as ours can have the same question twice: it is asked once.
    ...preview.reasons.filter((reason, n, all) => (!never || reason.code === 'ENDED_UNSPRAYED') && all.findIndex((r) => keyOf(r) === keyOf(reason)) === n).map((reason) => ({
      key: keyOf(reason), text: reasonText(reason),
      action: <QuestionAction reason={reason} usage={usage} usageWaiting={usageWaiting} waiting={waiting} onAsk={ask} />,
    })),
    ...toSave.map((line) => ({
      key: `save:${line.product_id}`, text: `${line.name}: save the job's price, ${priceText(line.unit_price_cents, line.unit)}, as the price to bill.`,
      action: <Button size="sm" variant="secondary" className={smallButton} disabled={waiting} aria-label={`Save price: ${line.name}`}
        onClick={() => { void pickHere(jobPricePick(line)); }}>Save price</Button>,
    })),
  ];
  return (
    <div className="space-y-4">
      {lost && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-nav-dark">{lost.text}</p>}
      <Gate code={gate} isAdmin={isAdmin} />
      <Questions rows={rows} open={canPick} all={<SaveAllPrices count={toSave.length} saving={saving} waiting={waiting} onSave={() => { setLost(null); void savePrices(); }} />} />
      {preview.lines.length > 0 && (
        <>
          <JobLines preview={preview} canPick={canPick} waiting={waiting} onAsk={ask} />
          <Splits preview={preview} names={names} canPick={canPick} waiting={waiting}
            onPick={(target, value) => { void pickHere({ kind: 'split', target, value, reason: null, source: null }); }} />
          <Payers preview={preview} names={names} />
          <FieldJobMakeInvoices {...props} blocked={rows.length > 0 || !preview.ready || gate !== null} />
        </>
      )}
      {/* An open price dialog says itself what went wrong. */}
      {!asked?.seen && <BillingRefusal refusal={refusal} />}
      {asked && (
        <AskedDialog asked={asked} preview={preview} usage={usage} usageWaiting={usageWaiting} names={names} waiting={waiting} sendWork={sendWork} refusal={refusal} onPick={pickInDialog}
          onLooked={() => ask(asked.what)} onClose={close} />
      )}
    </div>
  );
}
