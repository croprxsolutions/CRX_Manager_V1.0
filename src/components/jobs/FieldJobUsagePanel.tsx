// Planned vs actual for a batch field job: what each product bills, the office's choice on a flagged product, the
// no-charge confirmation, and why the job is not ready to bill yet. Contract: docs/plans/2026-12-21-field-25-lite-CONTRACT.md.
import { useState, type ReactNode } from 'react';
import { CheckCircle2 } from 'lucide-react';
import Badge from '../ui/Badge';
import Button from '../ui/Button';
import DataTable, { type Column } from '../ui/DataTable';
import Dropdown from '../ui/Dropdown';
import Input from '../ui/Input';
import Modal from '../ui/Modal';
import ReasonModal from '../ui/ReasonModal';
import { assertRpcResult, supabaseUntyped } from '../../lib/db';
import {
  decisionText, differenceText, productKey, quantity, readyReasonText, typedQuantityProblem,
  type DecisionChoice, type FieldJobUsage, type UsageProduct,
} from './fieldJobUsageModel';
import type { Names } from './fieldWorkReviewModel';
import { replyOf, type Ok, type Send } from './useFieldWork';

interface PanelProps { usage: FieldJobUsage; names: Names; closed: boolean; canDecide: boolean; busy: boolean; send: Send }
type Ask = { kind: 'decide' | 'free'; key: string; state: string };

/** The amount billed and why: the plan, the office's choice, or what is still missing. */
function BillsCell({ product: p, waitingText }: { product: UsageProduct; waitingText: string }) {
  if (p.customer_supplied) return <span className="text-secondary">Not billed: customer's own product</span>;
  const waiting = p.flagged && p.billable === null;
  return (
    <div className="space-y-1">
      {waiting
        ? <Badge variant="warning" normalCase>{waitingText}</Badge>
        : <span className="font-medium tabular-nums text-nav-dark">{quantity(p.billable, p.unit)}</span>}
      {p.decision?.current && <p className="text-secondary">{decisionText(p.decision)}</p>}
      {p.decision && !p.decision.current && p.flagged && <p className="text-nav-dark">The amounts changed after the last choice. Choose again.</p>}
      {Number(p.billable) > 0 && !p.has_price && (
        <p className={p.zero_price_confirmed ? 'text-secondary' : 'text-nav-dark'}>{p.zero_price_confirmed ? 'No charge' : 'No price on this job'}</p>
      )}
    </div>
  );
}

function Difference({ product: p }: { product: UsageProduct }) {
  const text = differenceText(p);
  return p.flagged ? <Badge variant="warning" normalCase>{text}</Badge> : <span className="tabular-nums">{text}</span>;
}

function ProductName({ product: p }: { product: UsageProduct }) {
  return (
    <span className="font-medium text-nav-dark">
      {p.product_name}{p.customer_supplied && <span className="font-normal text-secondary"> (customer's own)</span>}
    </span>
  );
}

const needsPrice = (p: UsageProduct) => !p.customer_supplied && Number(p.billable) > 0 && !p.has_price && !p.zero_price_confirmed;

function RowActions({ product: p, busy, onAsk }: { product: UsageProduct; busy: boolean; onAsk: (ask: Ask) => void }) {
  const ask = (kind: Ask['kind']) => onAsk({ kind, key: productKey(p), state: p.state });
  return (
    <div className="flex flex-wrap gap-2">
      {p.flagged && (
        <Button size="sm" variant="secondary" className="min-h-11 whitespace-nowrap" disabled={busy} aria-label={`Choose the amount to bill for ${p.product_name}`} onClick={() => ask('decide')}>
          {p.decision?.current ? 'Change amount' : 'Choose amount'}
        </Button>
      )}
      {needsPrice(p) && (
        <Button size="sm" variant="secondary" className="min-h-11 whitespace-nowrap" disabled={busy} aria-label={`Confirm ${p.product_name} is free of charge`} onClick={() => ask('free')}>Confirm no charge</Button>
      )}
    </div>
  );
}

function PhoneRow({ product: p, waitingText, actions }: { product: UsageProduct; waitingText: string; actions: ReactNode }) {
  return (
    <div className="space-y-2 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2"><ProductName product={p} /><Difference product={p} /></div>
      <dl className="grid grid-cols-2 gap-2">
        <div><dt className="text-secondary">Planned</dt><dd className="tabular-nums text-nav-dark">{quantity(p.planned, p.unit)}</dd></div>
        <div><dt className="text-secondary">From the tanks</dt><dd className="tabular-nums text-nav-dark">{quantity(p.actual, p.unit)}</dd></div>
        <div className="col-span-2"><dt className="text-secondary">Bills</dt><dd><BillsCell product={p} waitingText={waitingText} /></dd></div>
      </dl>
      {actions}
    </div>
  );
}

function DecisionDialog({ usage, product: p, names, busy, send, onClose }: {
  usage: FieldJobUsage; product: UsageProduct; names: Names; busy: boolean; send: Send; onClose: () => void;
}) {
  const current = p.decision?.current ? p.decision : null;
  const [choice, setChoice] = useState<DecisionChoice | null>(current?.choice ?? null);
  const [typed, setTyped] = useState(current?.choice === 'typed' ? String(current.quantity) : '');
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const typedProblem = choice === 'typed' ? typedQuantityProblem(typed) : null;
  const reasonProblem = choice === 'typed' && reason.trim() === '' ? 'A typed amount needs a reason.' : null;
  const byField = usage.fields.filter((f) => productKey(f) === productKey(p));
  const save = () => {
    setTried(true);
    if (!choice || typedProblem || reasonProblem) return;
    // Sent as typed: a JavaScript number would lose the last decimals of a very large amount.
    const amount = choice === 'typed' ? typed.trim() : null;
    const why = reason.trim() || null;
    void send('decide_field_job_product', async (key) => { const r = await supabaseUntyped.rpc('decide_field_job_product',
      { p_job_id: usage.job_id, p_product_id: p.product_id, p_choice: choice, p_state: p.state, p_quantity: amount, p_reason: why, p_idempotency_key: key }); replyOf(r); return assertRpcResult<Ok>(r.data, 'decide_field_job_product'); },
      ['decide_field_job_product', usage.job_id, p.product_id, p.state, choice, amount, why], 'Amount to bill saved.').then((ok) => { if (ok) onClose(); });
  };
  return (
    <Modal open onClose={onClose} closeDisabled={busy} title={`Amount to bill: ${p.product_name}`}
      footer={(
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={busy} loading={busy} onClick={save}>Save</Button>
        </div>
      )}>
      <div className="space-y-4">
        <p className="text-sm text-secondary">
          Planned is the job's rate on the acres sprayed. From the tanks is this job's share of what was mixed, so it is only a guide.
        </p>
        <Dropdown label="Bill" value={choice} disabled={busy} onChange={(value) => setChoice(value as DecisionChoice)} placeholder="Choose an amount"
          error={tried && !choice ? 'Choose the amount to bill.' : undefined}
          options={[
            { value: 'planned', label: `Planned: ${quantity(p.planned, p.unit)}`, disabled: p.planned === null },
            { value: 'actual', label: `From the tanks: ${quantity(p.actual, p.unit)}`, disabled: p.actual === null },
            { value: 'typed', label: 'Type an amount' },
          ]} />
        {choice === 'typed' && (
          <Input id="usage-typed-amount" label={`Amount${p.unit ? ` (${p.unit})` : ''}`} inputMode="decimal" value={typed} disabled={busy} required
            error={tried ? typedProblem ?? undefined : undefined} onChange={(e) => setTyped(e.target.value)} />
        )}
        <Input id="usage-reason" label={choice === 'typed' ? 'Reason' : 'Reason (optional)'} value={reason} disabled={busy} required={choice === 'typed'}
          error={tried ? reasonProblem ?? undefined : undefined} onChange={(e) => setReason(e.target.value)} />
        {byField.length > 1 && (
          <div className="text-sm">
            <p className="font-medium text-nav-dark">By field</p>
            <ul className="mt-1 space-y-1 text-secondary">
              {byField.map((f) => (
                <li key={f.field_id}>{names(f.field_id, f.field_name ?? 'Field')}: planned {quantity(f.planned, p.unit)}, from the tanks {quantity(f.actual, p.unit)}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Modal>
  );
}

function ReadyToBill({ usage }: { usage: FieldJobUsage }) {
  if (usage.ready_reasons.length === 0) {
    return (
      <p className="flex items-center gap-2 text-sm font-medium text-nav-dark">
        <CheckCircle2 className="h-4 w-4 text-crx-green" aria-hidden="true" />Ready to bill
      </p>
    );
  }
  if (usage.invoiced) return <p className="text-sm font-medium text-nav-dark">Already invoiced. The invoice does not change when this job is corrected.</p>;
  return (
    <div className="rounded-lg border border-gray-200 p-3 text-sm">
      <p className="font-medium text-nav-dark">Not ready to bill</p>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-nav-dark">
        {/* A product can have one question twice, for the customer's own supply and for ours: said once. */}
        {[...new Map(usage.ready_reasons.map((reason) => [`${reason.code}:${reason.product_id ?? reason.field_id ?? ''}`, readyReasonText(reason)]))]
          .map(([key, text]) => <li key={key}>{text}</li>)}
      </ul>
    </div>
  );
}

export default function FieldJobUsagePanel({ usage, names, closed, canDecide, busy, send }: PanelProps) {
  const [ask, setAsk] = useState<Ask | null>(null);
  // Amounts that moved while a dialog was open withdraw it: saving against the older state is refused anyway.
  const asked = ask ? usage.products.find((p) => productKey(p) === ask.key && p.state === ask.state) : undefined;
  const actions = (p: UsageProduct) => (canDecide && !p.customer_supplied ? <RowActions product={p} busy={busy} onAsk={setAsk} /> : null);
  // An invoiced job, or a reader, cannot choose here: say what is missing without asking for it.
  const decidable = canDecide ? 'Choose an amount' : 'Not decided';
  const waitingText = closed ? decidable : 'Choose after closing';
  const columns: Column<UsageProduct>[] = [
    { key: 'product_name', header: 'Product', render: (p) => <ProductName product={p} /> },
    { key: 'planned', header: 'Planned', className: 'text-right whitespace-nowrap tabular-nums', render: (p) => quantity(p.planned, p.unit) },
    { key: 'actual', header: 'From the tanks', className: 'text-right whitespace-nowrap tabular-nums', render: (p) => quantity(p.actual, p.unit) },
    { key: 'difference', header: 'Difference', className: 'text-right whitespace-nowrap', render: (p) => <Difference product={p} /> },
    { key: 'billable', header: 'Bills', render: (p) => <BillsCell product={p} waitingText={waitingText} /> },
    ...(canDecide ? [{ key: 'actions', header: <span className="sr-only">Actions</span>, render: actions }] : []),
  ];
  const confirmFree = (p: UsageProduct, reason: string) => {
    void send('confirm_field_job_zero_price', async (key) => { const r = await supabaseUntyped.rpc('confirm_field_job_zero_price',
      { p_job_id: usage.job_id, p_product_id: p.product_id, p_state: p.state, p_reason: reason, p_idempotency_key: key }); replyOf(r); return assertRpcResult<Ok>(r.data, 'confirm_field_job_zero_price'); },
      ['confirm_field_job_zero_price', usage.job_id, p.product_id, p.state, reason], 'Confirmed free of charge.').then((ok) => { if (ok) setAsk(null); });
  };
  return (
    <div className="space-y-3">
      <div>
        <h4 className="font-medium text-nav-dark">Planned and actual product</h4>
        <p className="text-sm text-secondary">
          The job bills its rate on the acres sprayed. A product more than 5% off plan needs an amount chosen by the office
          {closed ? '.' : ' after the job closes.'}
        </p>
      </div>
      <DataTable data={usage.products} columns={columns} emptyTitle="No product to compare yet"
        mobileRow={(p) => <PhoneRow product={p} waitingText={waitingText} actions={actions(p)} />} />
      {closed && <ReadyToBill usage={usage} />}
      {ask?.kind === 'decide' && asked && (
        <DecisionDialog key={asked.state} usage={usage} product={asked} names={names} busy={busy} send={send} onClose={() => { if (!busy) setAsk(null); }} />
      )}
      <ReasonModal
        open={ask?.kind === 'free' && asked !== undefined}
        onClose={() => { if (!busy) setAsk(null); }}
        onConfirm={(reason) => { if (asked) confirmFree(asked, reason); }}
        title="Confirm no charge?"
        message={asked ? `${asked.product_name} has no price on this job. This records that ${quantity(asked.billable, asked.unit)} goes to the customer free of charge.` : ''}
        confirmLabel="Confirm no charge"
        variant="info"
        loading={busy}
      />
    </div>
  );
}
