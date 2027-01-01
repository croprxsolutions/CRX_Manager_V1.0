// Make invoices: one confirmation with every payer and total, and a reason when a price is below cost.
import Button from '../ui/Button';
import { useToast } from '../ui/Toast';
import { formatCents } from '../../lib/money';
import { belowCostLines, madeText, makeFieldJobInvoices, noChargeReason } from './fieldJobBillingModel';
import type { BillPreviewProps } from './FieldJobBillPreview';
import FieldJobWriteDialog from './FieldJobWriteDialog';
import { UnsavedJobEdits } from './ReloadJob';
import { isProblem } from './useFieldJobBilling';
import { useWriteDialog } from './useWriteDialog';

export default function FieldJobMakeInvoices({ blocked, ...props }: BillPreviewProps & { blocked: boolean }) {
  const { jobId, preview, usage, usageWaiting, hasUnsavedEdits, waiting, send, onWritten } = props;
  const { toast } = useToast();
  const dialog = useWriteDialog('invoice_field_job', preview.state, props, noChargeReason(preview));
  const below = belowCostLines(preview).map((line) => line.name);
  const invoices = preview.payers.filter((payer) => payer.gets_invoice).length;
  const many = invoices !== 1;
  const label = many ? `Make ${invoices} invoices` : 'Make invoice';
  const under = preview.invoices_under_name ? `${preview.invoices_under_name}'s` : 'your';

  const canPress = !(blocked || waiting || usageWaiting || hasUnsavedEdits);

  const make = async (reason: string | null) => {
    const answer = await send('invoice_field_job', [preview.state, reason], async (key) => {
      const made = await makeFieldJobInvoices(jobId, preview.state, reason, key);
      onWritten(jobId, made.sent_back ? 'completed' : 'invoiced');
      return made;
    }, { typed: reason, of: preview.state });
    if (isProblem(answer)) return answer;
    const { kind, text } = madeText(answer);
    toast(kind, text);
    return null;
  };
  return (
    <div className="space-y-2">

      {usage?.flags.some((flag) => flag.code === 'SHARED_TANK_OPEN') && (
        <p className="text-sm text-nav-dark">Shared tank still in use: another job on one of these tanks is still open, so the tank amounts can still change. Invoices already made do not change with them.</p>
      )}
      {!usage && canPress && (
        <p className="text-sm text-nav-dark">It could not be checked whether another open job still uses one of these tanks. You can still make the invoices.</p>
      )}
      {hasUnsavedEdits && <UnsavedJobEdits />}
      <div className="flex flex-wrap items-center gap-3">
        <Button className="min-h-11" disabled={!canPress} onClick={dialog.start}>{blocked ? 'Make invoices' : label}</Button>
        <span className="text-sm text-secondary">Made under {under} name.</span>
      </div>
      <FieldJobWriteDialog dialog={dialog} held={hasUnsavedEdits} title={`${label}?`} confirmLabel={label} waiting={waiting}
        reasonId={below.length > 0 ? 'billing-below-cost-reason' : null} onConfirm={make}>
        <ul className="divide-y divide-gray-100">
          {preview.payers.map((payer) => (
            <li key={payer.customer_id} className="flex justify-between gap-3 py-2"><span>{payer.name}</span>
              <span className="font-medium tabular-nums">{formatCents(payer.total_cents)}{payer.gets_invoice === false && ', no invoice'}</span></li>
          ))}
          {preview.payers.length > 1 && <li className="flex justify-between gap-3 py-2 font-medium"><span>Total</span><span className="tabular-nums">{formatCents(preview.total_cents)}</span></li>}
        </ul>
        <p className="text-secondary">{many ? 'They start' : 'It starts'} unposted, under {under} name. Nothing is posted or sent to a customer.</p>
        {below.length > 0 && <p>The price is below cost for {below.join(', ')}. Billing it needs a reason, kept with your name.</p>}
      </FieldJobWriteDialog>
    </div>
  );
}
